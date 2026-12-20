/**
 * L'energia di una GUIDA con la cascata di provenienza (docs/progetto-obd.md
 * §3): si usa la migliore fonte disponibile, l'una in alternativa all'altra.
 *
 *   1 · misurato — ∫V×I dei campioni OBD (trazione lorda − recupero lordo),
 *       quando la copertura della potenza regge il badge;
 *   3 · dedotto  — ΔSoC complessivo × capacità, dall'API Volvo.
 *
 * Mai le due sommate sulla stessa guida: per ogni guida vince una fonte sola.
 * È la stessa regola della card del viaggio (TripHistory), così la lista e gli
 * aggregati dicono lo stesso numero della stessa strada.
 */

// Sopra questa copertura di potenza il consumo è livello 1. Soglia indicativa
// della bussola (§4.2), da tarare: condivisa con la card.
export const COPERTURA_LIVELLO_1 = 0.95;

export interface RitaglioEnergia {
  startedAt: Date;
  endedAt: Date | null;
  distanceKm: number | null;
  startBattery: number;
  endBattery: number | null;
  energyUsedKwh: number | null;
  obd: {
    movingStart: Date | null;
    movingEnd: Date | null;
    powerCoverage: number | null;
    energyGrossKwh: number | null;
    energyRegenGrossKwh: number | null;
    distanceObdKm: number | null;
  } | null;
}

export type EnergiaGuida =
  | { fonte: 'misurato'; kwh: number; kmConsumo: number }
  | { fonte: 'dedotto'; kwh: number; kmConsumo: number }
  | null;

/**
 * I ritagli in ordine cronologico crescente, tutti della stessa guida.
 */
export function energiaGuida(ritagli: RitaglioEnergia[], capacita: number): EnergiaGuida {
  if (!ritagli.length) return null;

  // — Livello 1: copertura pesata sulla durata, e un ritaglio senza campioni
  // pesa con copertura zero (tempo di guida che nessuno ha misurato).
  const durataMs = (r: RitaglioEnergia) => {
    const a = r.obd?.movingStart ?? r.startedAt;
    const b = r.obd?.movingEnd ?? r.endedAt ?? r.startedAt;
    return Math.max(0, b.getTime() - a.getTime());
  };
  const durataTot = ritagli.reduce((s, r) => s + durataMs(r), 0);
  let pesata = 0;
  let lordo = 0;
  let recupero = 0;
  let kmObd = 0;
  let integraliCompleti = true;
  for (const r of ritagli) {
    pesata += (r.obd?.powerCoverage ?? 0) * durataMs(r);
    if (
      r.obd?.energyGrossKwh == null ||
      r.obd.energyRegenGrossKwh == null ||
      r.obd.distanceObdKm == null
    ) {
      integraliCompleti = false;
      continue;
    }
    lordo += r.obd.energyGrossKwh;
    recupero += r.obd.energyRegenGrossKwh;
    kmObd += r.obd.distanceObdKm;
  }
  const copertura = durataTot > 0 ? pesata / durataTot : 0;
  if (integraliCompleti && copertura >= COPERTURA_LIVELLO_1 && kmObd >= 1) {
    // Il denominatore è la distanza OBD, come nella card: la stessa finestra
    // dell'integrale, non i km dell'odometro che ne escono a gradini interi.
    return { fonte: 'misurato', kwh: Math.max(0, lordo - recupero), kmConsumo: kmObd };
  }

  // — Livello 3: ΔSoC complessivo della guida. Se il rilevatore ha rifiutato
  // l'energia anche a un solo ritaglio, il rifiuto vale per la guida intera.
  const primo = ritagli[0];
  const ultimo = ritagli[ritagli.length - 1];
  if (ritagli.some(r => r.energyUsedKwh == null) || ultimo.endBattery == null) return null;
  const km = ritagli.reduce((s, r) => s + (r.distanceKm ?? 0), 0);
  return {
    fonte: 'dedotto',
    kwh: Math.max(0, ((primo.startBattery - ultimo.endBattery) / 100) * capacita),
    kmConsumo: km,
  };
}

// "2 misurati OBD · 1 dedotto": la provenienza in chiaro, mai sottintesa
export function fonti(misurate: number, dedotte: number): string {
  const parti: string[] = [];
  if (misurate) parti.push(`${misurate} ${misurate === 1 ? 'viaggio misurato' : 'viaggi misurati'} OBD`);
  if (dedotte) parti.push(`${dedotte} ${dedotte === 1 ? 'dedotto' : 'dedotti'}`);
  return parti.length ? parti.join(' · ') : 'non disponibile';
}
