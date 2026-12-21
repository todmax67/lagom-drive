/**
 * La coda dei campioni OBD sul telefono: IndexedDB, non RAM (bussola §5.2).
 *
 * Il 21 dicembre 2026 un viaggio di 48 km è sparito intero: la registrazione
 * è partita, il primo lotto è arrivato, poi la zona senza segnale. La coda di
 * allora viveva nella memoria della pagina e, a ogni invio fallito, teneva
 * solo gli ULTIMI 600 campioni buttando i più vecchi: dopo dieci minuti senza
 * rete l'inizio del viaggio era già perso, e alla chiusura della pagina se ne
 * andava anche il resto. Qui i campioni restano su disco finché il server non
 * li ha presi, chiunque sia a spedirli: il Registratore in marcia o, più
 * tardi, qualunque pagina dell'app aperta con la rete (SvuotaCodaObd).
 *
 * Niente scarto per età o per quantità: il server accetta fino a 30 giorni
 * indietro e deduplica su [deviceId, recordedAt], quindi rispedire è sempre
 * innocuo e tenere è sempre meglio che buttare. Un viaggio di un'ora a 1 Hz
 * sono ~3600 voci da poche centinaia di byte: IndexedDB non se ne accorge.
 */

import type { Campione } from '@/lib/obd-pids';

export type VoceCoda = { sid: string; contesto: string; c: Campione };

export type EsitoInvio = {
  inviati: number;
  duplicati: number;
  scartati: number;
  motivi: { malformati: number; orologio: number; senzaLetture: number };
  /** Il messaggio del primo intoppo, se l'invio si è fermato per strada. */
  errore: string | null;
  /** Quante voci restano in coda dopo questo giro. */
  rimasti: number;
};

const NOME_DB = 'lagom-obd';
const STORE = 'coda';
// Sotto il limite del server (500 per lotto): un 413 butterebbe proprio i
// campioni che la coda doveva salvare
const LOTTO_MAX = 450;

// --- Archivio ----------------------------------------------------------------

let dbPromessa: Promise<IDBDatabase | null> | null = null;

function apri(): Promise<IDBDatabase | null> {
  if (dbPromessa) return dbPromessa;
  dbPromessa = new Promise(risolvi => {
    if (typeof indexedDB === 'undefined') return risolvi(null);
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(NOME_DB, 1);
    } catch {
      return risolvi(null);
    }
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE, { autoIncrement: true });
      }
    };
    req.onsuccess = () => risolvi(req.result);
    req.onerror = () => risolvi(null);
    req.onblocked = () => risolvi(null);
  });
  return dbPromessa;
}

// Il ripiego senza IndexedDB (navigazione privata, quota negata): la stessa
// interfaccia in RAM. Non sopravvive alla pagina, ma almeno non scarta nulla.
const memoria = new Map<number, VoceCoda>();
let prossimaChiave = 1;

const fine = (tx: IDBTransaction) =>
  new Promise<void>((ok, ko) => {
    tx.oncomplete = () => ok();
    tx.onerror = () => ko(tx.error);
    tx.onabort = () => ko(tx.error);
  });

/** Mette le voci in coda. false se nemmeno il disco le ha prese. */
export async function accoda(voci: VoceCoda[]): Promise<boolean> {
  if (voci.length === 0) return true;
  const db = await apri();
  if (!db) {
    for (const v of voci) memoria.set(prossimaChiave++, v);
    return true;
  }
  try {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    for (const v of voci) store.add(v);
    await fine(tx);
    return true;
  } catch {
    return false;
  }
}

/** Le prime voci in ordine d'arrivo, tutte della stessa sessione. */
async function primaFetta(): Promise<{ chiavi: IDBValidKey[]; voci: VoceCoda[] }> {
  const db = await apri();
  const chiavi: IDBValidKey[] = [];
  const voci: VoceCoda[] = [];
  if (!db) {
    for (const [k, v] of memoria) {
      if (voci.length >= LOTTO_MAX || (voci.length > 0 && v.sid !== voci[0].sid)) break;
      chiavi.push(k);
      voci.push(v);
    }
    return { chiavi, voci };
  }
  const tx = db.transaction(STORE, 'readonly');
  await new Promise<void>((ok, ko) => {
    const req = tx.objectStore(STORE).openCursor();
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) return ok();
      const v = cur.value as VoceCoda;
      if (voci.length >= LOTTO_MAX || (voci.length > 0 && v.sid !== voci[0].sid)) return ok();
      chiavi.push(cur.key);
      voci.push(v);
      cur.continue();
    };
    req.onerror = () => ko(req.error);
  });
  return { chiavi, voci };
}

async function rimuovi(chiavi: IDBValidKey[]): Promise<void> {
  const db = await apri();
  if (!db) {
    for (const k of chiavi) memoria.delete(k as number);
    return;
  }
  const tx = db.transaction(STORE, 'readwrite');
  const store = tx.objectStore(STORE);
  for (const k of chiavi) store.delete(k);
  await fine(tx);
}

export async function contaCoda(): Promise<number> {
  const db = await apri();
  if (!db) return memoria.size;
  const tx = db.transaction(STORE, 'readonly');
  return new Promise(ok => {
    const req = tx.objectStore(STORE).count();
    req.onsuccess = () => ok(req.result);
    req.onerror = () => ok(0);
  });
}

// --- Invio -------------------------------------------------------------------

const vuoto = (): EsitoInvio => ({
  inviati: 0,
  duplicati: 0,
  scartati: 0,
  motivi: { malformati: 0, orologio: 0, senzaLetture: 0 },
  errore: null,
  rimasti: 0,
});

// Un invio alla volta per tutta la pagina: Registratore e SvuotaCodaObd
// possono chiamare insieme, e due cursori sulla stessa testa spedirebbero lo
// stesso lotto due volte (innocuo per il dedupe, ma traffico sprecato).
let inVolo: Promise<EsitoInvio> | null = null;

/**
 * Spedisce la coda dalla testa finché c'è rete. Si ferma al primo intoppo
 * transitorio (rete assente, 5xx, 413) lasciando tutto dov'è: il prossimo
 * giro riparte da lì. Un 4xx deterministico (400/401) toglie il lotto, o un
 * lotto avvelenato bloccherebbe per sempre quelli dietro.
 */
export function inviaCoda(token: string, appVersion?: string): Promise<EsitoInvio> {
  if (inVolo) return inVolo;
  inVolo = (async () => {
    const esito = vuoto();
    if (!token) {
      esito.rimasti = await contaCoda().catch(() => 0);
      return esito;
    }
    for (;;) {
      let fetta: Awaited<ReturnType<typeof primaFetta>>;
      try {
        fetta = await primaFetta();
      } catch (err) {
        esito.errore = 'Coda illeggibile: ' + (err instanceof Error ? err.message : String(err));
        break;
      }
      if (fetta.voci.length === 0) break;
      const { sid, contesto } = fetta.voci[0];
      // Il contesto più alto del lotto: le voci di una sessione possono
      // averlo promosso a metà (libero → viaggio), e il server sa solo salire
      const contestoLotto = fetta.voci.some(v => v.contesto === 'carica')
        ? 'carica'
        : fetta.voci.some(v => v.contesto === 'viaggio')
          ? 'viaggio'
          : contesto;
      let r: Response;
      try {
        r = await fetch('/api/obd/ingest', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            samples: fetta.voci.map(v => v.c),
            sessionId: sid || undefined,
            context: contestoLotto,
            appVersion,
          }),
        });
      } catch (err) {
        esito.errore = 'Rete assente, campioni al sicuro in coda: ' + (err instanceof Error ? err.message : String(err));
        break;
      }
      const d = await r.json().catch(() => ({}) as Record<string, unknown>);
      if (!r.ok) {
        esito.errore = `Invio rifiutato (${r.status}): ${(d as { message?: string }).message ?? ''}`;
        if (r.status >= 500 || r.status === 413) break;
        // 401 è il token sbagliato o revocato: buttare la coda sarebbe
        // perdere dati che un token giusto può ancora salvare
        if (r.status === 401) break;
        await rimuovi(fetta.chiavi).catch(() => {});
        continue;
      }
      await rimuovi(fetta.chiavi).catch(() => {});
      const m = ((d as { rejectedReasons?: Partial<EsitoInvio['motivi']> }).rejectedReasons ?? {});
      esito.inviati += Number((d as { accepted?: number }).accepted ?? 0);
      esito.duplicati += Number((d as { duplicates?: number }).duplicates ?? 0);
      esito.scartati += Number((d as { rejected?: number }).rejected ?? 0);
      esito.motivi.malformati += m.malformati ?? 0;
      esito.motivi.orologio += m.orologio ?? 0;
      esito.motivi.senzaLetture += m.senzaLetture ?? 0;
    }
    esito.rimasti = await contaCoda().catch(() => 0);
    return esito;
  })().finally(() => {
    inVolo = null;
  });
  return inVolo;
}
