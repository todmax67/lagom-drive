/**
 * Quanto del mese di Neon è già stato speso.
 *
 * Il piano gratuito dà un monte di ore di calcolo al mese (100 CU-ore a
 * dicembre 2026) e, finito quello, il database si ferma fino al rinnovo: è
 * successo il 18 dicembre. Dopo lo stato caldo su Redis il consumo dovrebbe
 * stare intorno alle 30–40 ore, ma una regressione (una query rimessa nel giro
 * della sonda, un'altra app collegata) tornerebbe a mangiarle in silenzio.
 * L'avviso serve a vederlo arrivare con giorni di anticipo, non il giorno dopo.
 *
 * Legge l'API di Neon con NEON_API_KEY e NEON_PROJECT_ID; senza, tace. Il
 * risultato resta in Redis un'ora: la dashboard si apre spesso, il numero
 * cambia lentamente, e l'API di Neon non va chiamata a ogni visita.
 */

import { statoCaldoAttivo } from '@/lib/stato-caldo';

export type QuotaNeon = {
  oreUsate: number;
  oreLimite: number;
  /** ISO: quando il conteggio riparte da zero. */
  rinnovo: string | null;
};

const CHIAVE = 'lagom:quota-neon';
const DURATA_CACHE_S = 3600;

async function redis<T>(...args: string[]): Promise<T | null> {
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  const r = await fetch(url!, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
    cache: 'no-store',
  });
  const corpo = (await r.json()) as { result?: T };
  return corpo.result ?? null;
}

export async function leggiQuotaNeon(): Promise<QuotaNeon | null> {
  const chiave = process.env.NEON_API_KEY;
  const progetto = process.env.NEON_PROJECT_ID;
  if (!chiave || !progetto) return null;

  if (statoCaldoAttivo()) {
    const inCache = await redis<string>('GET', CHIAVE).catch(() => null);
    if (inCache) {
      try {
        return JSON.parse(inCache) as QuotaNeon;
      } catch {
        // cache illeggibile: si rilegge da Neon
      }
    }
  }

  const risposta = await fetch(`https://console.neon.tech/api/v2/projects/${progetto}`, {
    headers: { Authorization: `Bearer ${chiave}`, Accept: 'application/json' },
    cache: 'no-store',
  });
  if (!risposta.ok) {
    console.error(`Quota Neon: HTTP ${risposta.status}`);
    return null;
  }
  const { project } = (await risposta.json()) as {
    project?: { compute_time_seconds?: number };
  };
  if (typeof project?.compute_time_seconds !== 'number') return null;

  const quota: QuotaNeon = {
    // compute_time_seconds conta CU-secondi: 1 ora a 0,25 CU sono 900
    oreUsate: project.compute_time_seconds / 3600,
    oreLimite: Number(process.env.NEON_CU_ORE_MESE ?? 100),
    // Il piano gratuito riparte il primo del mese. Il consumption_period_end
    // dell'API non è garantito essere il ciclo di fatturazione: meglio una
    // data certa che una precisa a metà.
    rinnovo: primoDelMeseProssimo(),
  };
  if (statoCaldoAttivo()) {
    await redis('SET', CHIAVE, JSON.stringify(quota), 'EX', String(DURATA_CACHE_S)).catch(() => null);
  }
  return quota;
}

function primoDelMeseProssimo(): string {
  const oggi = new Date();
  return new Date(Date.UTC(oggi.getUTCFullYear(), oggi.getUTCMonth() + 1, 1)).toISOString();
}
