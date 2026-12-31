/**
 * L'UNICO posto dove il refresh token Volvo viene speso.
 *
 * Gli attori che arrivano alla scadenza sono almeno tre — il cron (due
 * scheduler), la PWA sul telefono, il browser sul PC — e Volvo ruota il
 * refresh token a ogni uso: due rinnovi concorrenti bruciano il token, e al
 * riuso l'IdP può revocare l'intero grant. È successo tre volte, ogni volta
 * da una coppia diversa di attori. Le pezze per-attore non bastano: serve un
 * solo rinnovatore alla volta, e la riga UserSession è l'unico posto che
 * tutti vedono.
 *
 * La pretesa è un compare-and-swap: updateMany dove expiresAt vale ancora il
 * valore letto, spostandolo di un secondo. Chi aggiorna una riga ha vinto e
 * rinnova; chi ne aggiorna zero ha perso, aspetta e adotta i token freschi.
 * Se il vincitore muore a metà, il +1 resta e la pretesa si può rivincere al
 * giro dopo: nessun lucchetto da ripulire.
 */

import { prisma } from '@/lib/prisma';
import { rinnovoMorto, sessioneBreve, VOLVO_ID_TOKEN, volvoIdBasicAuth } from '@/lib/volvo-id';
import {
  aggiungiVin,
  leggiToken,
  prendiLucchettoRinnovo,
  rilasciaLucchettoRinnovo,
  scriviToken,
  segnaSessioneBreve,
  statoCaldoAttivo,
  type TokenCaldi,
} from '@/lib/stato-caldo';

const ANTICIPO_MS = 60_000;

export type EsitoRinnovo =
  | { ok: true; accessToken: string; refreshToken: string; expiresAt: number }
  | { ok: false; permanente: boolean };

export async function accessTokenValido(userId: string): Promise<EsitoRinnovo> {
  if (statoCaldoAttivo()) {
    try {
      return await accessTokenDaRedis(userId);
    } catch (err) {
      // Redis giù: si torna al percorso su Neon, che sveglia il database ma
      // funziona. Meglio qualche ora di calcolo in più che una raccolta ferma.
      console.error(`Rinnovo token: Redis non disponibile per ${userId}, uso Neon:`, err);
    }
  }
  return accessTokenDaNeon(userId);
}

/**
 * Il token si chiede a Volvo: stesso schema, chiunque sia il chiamante.
 * permanente dice se il grant è morto (invalid_grant) o se è un intoppo.
 */
async function chiediRinnovo(
  userId: string,
  refreshToken: string
): Promise<{ ok: true; tokens: TokenCaldi; breve: boolean | null } | { ok: false; permanente: boolean }> {
  let response: Response;
  try {
    response = await fetch(VOLVO_ID_TOKEN, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Authorization': volvoIdBasicAuth(),
      },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
    });
  } catch (err) {
    console.error(`Rinnovo token: errore di rete per ${userId}:`, err);
    return { ok: false, permanente: false };
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    let errore: unknown = null;
    try {
      errore = JSON.parse(detail)?.error;
    } catch {
      // Pagina HTML di un proxy, non una risposta dell'IdP
    }
    const permanente = rinnovoMorto(response.status, errore);
    console.error(
      `Rinnovo token fallito per ${userId}: HTTP ${response.status} (permanente=${permanente}) ${detail.slice(0, 300)}`
    );
    return { ok: false, permanente };
  }
  const t = await response.json();
  return {
    ok: true,
    breve: sessioneBreve(t.refresh_expires_in),
    tokens: {
      accessToken: t.access_token,
      refreshToken: t.refresh_token ?? refreshToken,
      expiresAt: Math.floor(Date.now() / 1000) + (t.expires_in ?? 1800),
    },
  };
}

/**
 * Il rinnovatore su Redis: stessa regola di quello su Neon (un solo rinnovo
 * alla volta, chi perde adotta), ma senza svegliare il database. La riga
 * UserSession resta la copia di riserva: la aggiorna il cron quando fa un giro
 * pieno, e serve a ripartire se Redis si svuota.
 */
async function accessTokenDaRedis(userId: string): Promise<EsitoRinnovo> {
  let caldi = await leggiToken(userId);
  if (!caldi) {
    // Primo passaggio dopo l'attivazione, o Redis svuotato: si semina da Neon
    // Database irraggiungibile (quota Neon esaurita, sospensione) non è un
    // grant morto: transitorio, altrimenti l'utente verrebbe buttato al login
    const riga = await prisma.userSession.findUnique({ where: { userId } }).catch(err => {
      console.error(`Rinnovo token: Neon non risponde per ${userId}:`, err);
      return undefined;
    });
    if (riga === undefined) return { ok: false, permanente: false };
    if (!riga) return { ok: false, permanente: true };
    caldi = { accessToken: riga.accessToken, refreshToken: riga.refreshToken, expiresAt: riga.expiresAt };
    await scriviToken(userId, caldi);
    await aggiungiVin(userId);
  }

  if (Date.now() < caldi.expiresAt * 1000 - ANTICIPO_MS) return { ok: true, ...caldi };

  if (!(await prendiLucchettoRinnovo(userId))) {
    for (let i = 0; i < 4; i++) {
      await new Promise(r => setTimeout(r, 1500));
      const dopo = await leggiToken(userId);
      if (dopo && Date.now() < dopo.expiresAt * 1000 - ANTICIPO_MS) return { ok: true, ...dopo };
    }
    return { ok: false, permanente: false };
  }

  try {
    // Riletto sotto lucchetto: chi l'ha appena rilasciato può aver già rinnovato
    const attuali = (await leggiToken(userId)) ?? caldi;
    if (Date.now() < attuali.expiresAt * 1000 - ANTICIPO_MS) return { ok: true, ...attuali };

    const esito = await chiediRinnovo(userId, attuali.refreshToken);
    if (!esito.ok) return esito;
    // Da qui il vecchio refresh token è speso: i nuovi non vanno persi nemmeno
    // se Redis cade adesso, altrimenti il ripiego su Neon rispenderebbe quello
    // vecchio e Volvo revocherebbe il grant.
    await scriviToken(userId, esito.tokens).catch(async err => {
      console.error(`Rinnovo token: Redis non ha salvato i token di ${userId}, li salvo su Neon:`, err);
      await prisma.userSession.update({ where: { userId }, data: { ...esito.tokens, lastSeen: new Date() } });
    });
    if (esito.breve !== null) {
      await segnaSessioneBreve(userId, esito.breve).catch(() => undefined);
    }
    return { ok: true, ...esito.tokens };
  } finally {
    await rilasciaLucchettoRinnovo(userId);
  }
}

/** Il rinnovatore di prima, tutto su Neon: resta per quando Redis manca. */
async function accessTokenDaNeon(userId: string): Promise<EsitoRinnovo> {
  const riga = await prisma.userSession.findUnique({ where: { userId } }).catch(err => {
    console.error(`Rinnovo token: Neon non risponde per ${userId}:`, err);
    return undefined;
  });
  if (riga === undefined) return { ok: false, permanente: false };
  if (!riga) return { ok: false, permanente: true };

  if (Date.now() < riga.expiresAt * 1000 - ANTICIPO_MS) {
    return {
      ok: true,
      accessToken: riga.accessToken,
      refreshToken: riga.refreshToken,
      expiresAt: riga.expiresAt,
    };
  }

  // La pretesa: vince chi sposta expiresAt per primo
  const pretesa = await prisma.userSession
    .updateMany({
      where: { userId, expiresAt: riga.expiresAt },
      data: { expiresAt: riga.expiresAt + 1 },
    })
    .catch(() => ({ count: 0 }));

  if (pretesa.count === 0) {
    // Un altro attore sta rinnovando in questo istante: breve attesa e
    // adozione dei suoi token. Perdere la corsa non è un errore.
    for (let i = 0; i < 4; i++) {
      await new Promise(r => setTimeout(r, 1500));
      const dopo = await prisma.userSession.findUnique({ where: { userId } }).catch(() => null);
      if (dopo && Date.now() < dopo.expiresAt * 1000 - ANTICIPO_MS) {
        return {
          ok: true,
          accessToken: dopo.accessToken,
          refreshToken: dopo.refreshToken,
          expiresAt: dopo.expiresAt,
        };
      }
    }
    // Il vincitore non ha ancora scritto: transitorio, si ritenta al giro dopo
    return { ok: false, permanente: false };
  }

  const esito = await chiediRinnovo(userId, riga.refreshToken);
  if (!esito.ok) return esito;
  await prisma.userSession.update({
    where: { userId },
    data: { ...esito.tokens, lastSeen: new Date() },
  });
  return { ok: true, ...esito.tokens };
}
