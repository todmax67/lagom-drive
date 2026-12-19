/**
 * Il costo per 100 km come PREZZO × CONSUMO, non come spesa ÷ chilometri.
 *
 * Il rapporto spesa ÷ km mette a confronto due finestre che non coincidono
 * mai: le ricariche del mese contro il contachilometri parziale dell'auto (che
 * copre migliaia di km), oppure contro i km di un mese in cui il pieno che li
 * ha alimentati era stato fatto il mese prima. Ne escono numeri come €0,42.
 *
 * Qui le due grandezze si misurano ciascuna dove è solida:
 * - il prezzo dell'energia (€ per kWh entrato nel pacco) dalle ricariche più
 *   recenti, fino a coprire FINESTRA_KWH: abbastanza da non oscillare per una
 *   colonnina, poco da seguire un cambio di tariffa in un paio di pieni;
 * - il consumo (kWh/100 km) da chi guida.
 *
 * Il prezzo è riferito ai kWh del pacco (energyAdded): dove c'è il contatore a
 * muro il costo include già le perdite AC e il prodotto le porta con sé.
 */

export const FINESTRA_KWH = 150;

export interface RicaricaCosto {
  startedAt: string;
  energyAdded: number | null;
  totalCost: number | null;
  isComplete: boolean;
  gruppoId?: string;
}

export interface PrezzoRecente {
  euroPerKwh: number;
  kwh: number;
  ricariche: number;
  /** La finestra non ha ancora raggiunto FINESTRA_KWH: stima provvisoria */
  provvisorio: boolean;
}

/**
 * Prezzo medio ponderato (Σ€ ÷ ΣkWh) delle ricariche più recenti.
 * Gli spezzoni della stessa ricarica (gruppoId) contano come una: la
 * contabilità del gruppo vive su uno spezzone solo, l'energia su tutti.
 */
export function prezzoRecente(sessioni: RicaricaCosto[]): PrezzoRecente | null {
  const gruppi = new Map<string, { inizio: number; kwh: number; costo: number | null }>();
  for (const s of sessioni) {
    if (!s.isComplete) continue;
    const id = s.gruppoId ?? s.startedAt;
    const g = gruppi.get(id) ?? { inizio: 0, kwh: 0, costo: null };
    g.inizio = Math.max(g.inizio, new Date(s.startedAt).getTime());
    g.kwh += s.energyAdded ?? 0;
    if (s.totalCost != null) g.costo = (g.costo ?? 0) + s.totalCost;
    gruppi.set(id, g);
  }

  const recenti = [...gruppi.values()]
    .filter(g => g.costo != null && g.kwh > 0)
    .sort((a, b) => b.inizio - a.inizio);

  let kwh = 0;
  let euro = 0;
  let ricariche = 0;
  for (const g of recenti) {
    if (kwh >= FINESTRA_KWH) break;
    kwh += g.kwh;
    euro += g.costo!;
    ricariche += 1;
  }
  if (ricariche === 0) return null;

  return { euroPerKwh: euro / kwh, kwh, ricariche, provvisorio: kwh < FINESTRA_KWH };
}

/** €/100 km = €/kWh × kWh/100 km; null se manca uno dei due fattori */
export function euroPer100Km(euroPerKwh: number | null, consumo: number | null): number | null {
  if (euroPerKwh == null || consumo == null || consumo <= 0) return null;
  return euroPerKwh * consumo;
}
