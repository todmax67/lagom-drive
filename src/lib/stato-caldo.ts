/**
 * Lo stato caldo: quello che il cron deve sapere a OGNI giro, tenuto fuori da
 * Neon perché Neon possa dormire.
 *
 * Il piano gratuito di Neon dà 100 ore di calcolo al mese e spegne il database
 * dopo cinque minuti senza query. Il cron però gira ogni due minuti e a ogni
 * giro interrogava il database prima ancora di sapere se c'era lavoro: Neon
 * restava acceso 24 ore su 24 e verso il 18 del mese finiva le ore, e l'app si
 * fermava fino al mese dopo.
 *
 * Qui stanno tre cose piccole, in Redis (Upstash, via l'integrazione Vercel):
 *   - l'elenco dei VIN da interrogare;
 *   - i token Volvo di ogni VIN, col lucchetto del rinnovo;
 *   - l'ultimo stato visto dal cron (livello, carica, spina, odometro, orari),
 *     che basta a decidere la cadenza e a far rispondere la sonda.
 * Neon resta la fonte di verità di tutto il resto, e si sveglia solo per un
 * giro pieno: quando la sonda vede un cambiamento o quando scade il battito.
 *
 * Senza le variabili di Upstash ogni funzione risponde "non configurato" e il
 * chiamante torna al percorso di prima, tutto su Neon: il deploy non si rompe
 * se l'integrazione manca.
 */

const URL_REST = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
const TOKEN_REST = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;

export function statoCaldoAttivo(): boolean {
  return Boolean(URL_REST && TOKEN_REST);
}

async function comando<T = unknown>(...args: (string | number)[]): Promise<T> {
  const risposta = await fetch(URL_REST!, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN_REST}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args.map(String)),
    cache: 'no-store',
  });
  const corpo = (await risposta.json()) as { result?: T; error?: string };
  if (!risposta.ok || corpo.error) {
    throw new Error(`Redis ${args[0]}: ${corpo.error ?? risposta.status}`);
  }
  return corpo.result as T;
}

async function leggiJson<T>(chiave: string): Promise<T | null> {
  const grezzo = await comando<string | null>('GET', chiave);
  if (!grezzo) return null;
  try {
    return JSON.parse(grezzo) as T;
  } catch {
    return null;
  }
}

async function scriviJson(chiave: string, valore: unknown): Promise<void> {
  await comando('SET', chiave, JSON.stringify(valore));
}

// --- Elenco dei VIN ---------------------------------------------------------

const CHIAVE_VIN = 'lagom:vin';

export async function elencoVin(): Promise<string[]> {
  return comando<string[]>('SMEMBERS', CHIAVE_VIN);
}

export async function aggiungiVin(...vin: string[]): Promise<void> {
  if (vin.length) await comando('SADD', CHIAVE_VIN, ...vin);
}

// --- Token ------------------------------------------------------------------

export type TokenCaldi = { accessToken: string; refreshToken: string; expiresAt: number };

export const leggiToken = (vin: string) => leggiJson<TokenCaldi>(`lagom:token:${vin}`);
export const scriviToken = (vin: string, t: TokenCaldi) => scriviJson(`lagom:token:${vin}`, t);

/**
 * Il lucchetto del rinnovo: vince chi crea la chiave. Scade da solo, così un
 * vincitore morto a metà non blocca nessuno oltre i suoi venti secondi.
 */
export async function prendiLucchettoRinnovo(vin: string): Promise<boolean> {
  const esito = await comando<string | null>('SET', `lagom:rinnovo:${vin}`, '1', 'NX', 'PX', 20_000);
  return esito === 'OK';
}

export async function rilasciaLucchettoRinnovo(vin: string): Promise<void> {
  await comando('DEL', `lagom:rinnovo:${vin}`).catch(() => undefined);
}

// --- Ultimo stato visto dal cron -------------------------------------------

export type StatoCron = {
  level: number;
  isCharging: boolean;
  isConnected: boolean;
  /** Ultimo odometro letto, e il precedente: dicono se l'auto si muove. */
  odometer: number | null;
  prevOdometer: number | null;
  /** Ms epoch dell'ultimo giro pieno del cron, cioè dell'ultimo snapshot scritto. */
  ultimoGiroPieno: number;
  /** Ms epoch dell'ultimo giro pieno che ha visto l'odometro salire. */
  ultimoMovimento: number | null;
};

export const leggiStato = (vin: string) => leggiJson<StatoCron>(`lagom:stato:${vin}`);
export const scriviStato = (vin: string, s: StatoCron) => scriviJson(`lagom:stato:${vin}`, s);

// --- Grant morti --------------------------------------------------------------

/**
 * Un VIN il cui refresh token Volvo ha risposto 4xx non guarisce da solo: serve
 * un login di chi possiede l'auto. Riprovare a ogni chiamata del cron (ogni due
 * minuti, da due scheduler) spende solo chiamate all'IdP e riempie i log di
 * errori identici. Il segno scade dopo un'ora, così un ritentativo all'ora
 * resta, e il login lo cancella subito.
 */
export async function segnaGrantMorto(vin: string): Promise<void> {
  await comando('SET', `lagom:grant-morto:${vin}`, String(Date.now()), 'EX', 3600);
}

export async function grantMorto(vin: string): Promise<boolean> {
  return (await comando<string | null>('GET', `lagom:grant-morto:${vin}`)) !== null;
}

export async function cancellaGrantMorto(vin: string): Promise<void> {
  await comando('DEL', `lagom:grant-morto:${vin}`);
}

// --- Durata della sessione Volvo ----------------------------------------------

/**
 * Se l'ultimo token di Volvo viene da una sessione breve (vedi sessioneBreve in
 * volvo-id.ts). Sta in una chiave sua e non fra i token, perché quelli il cron
 * li copia tali e quali sulla riga UserSession.
 */
export async function segnaSessioneBreve(vin: string, breve: boolean): Promise<void> {
  await comando('SET', `lagom:sessione-breve:${vin}`, breve ? '1' : '0');
}

/** null = Volvo non l'ha ancora detto. */
export async function leggiSessioneBreve(vin: string): Promise<boolean | null> {
  const v = await comando<string | number | null>('GET', `lagom:sessione-breve:${vin}`);
  return v === null ? null : String(v) === '1';
}
