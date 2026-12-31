import NextAuth from 'next-auth';
import type { NextAuthConfig } from 'next-auth';
import {
  rinnovoMorto,
  sessioneBreve,
  VOLVO_ID_AUTHORIZATION,
  VOLVO_ID_ISSUER,
  VOLVO_ID_SCOPES,
  VOLVO_ID_TOKEN,
  VOLVO_ID_USERINFO,
  volvoIdBasicAuth,
} from '@/lib/volvo-id';

// Funzione che chiama Volvo per ottenere un nuovo access token.
// Volvo ID vuole le credenziali in Basic auth, non nel body: è lo stesso
// schema usato da /api/volvo-token e dal cron di polling.
//
// Un fallimento del refresh non è una cosa sola. invalid_grant significa
// refresh token scaduto, revocato o già consumato: permanente, si cura solo rifacendo il login.
// Un 5xx di Volvo ID, un timeout o una risposta non-JSON sono intoppi che
// passano da soli. Prima confluivano tutti nello stesso RefreshTokenError, e
// un blip di trenta secondi dell'IdP buttava fuori l'utente con una
// credenziale perfettamente valida in mano.
type RefreshEsito =
  | { ok: true; accessToken: string; refreshToken: string; expiresAt: number }
  | { ok: false; permanente: boolean };

async function refreshAccessToken(refreshToken: string): Promise<RefreshEsito> {
  let response: Response;
  try {
    response = await fetch(VOLVO_ID_TOKEN, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Authorization': volvoIdBasicAuth(),
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
    });
  } catch (error) {
    console.error('Refresh token: errore di rete (transitorio):', error);
    return { ok: false, permanente: false };
  }

  let tokens: { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  try {
    tokens = await response.json();
  } catch {
    console.error(`Refresh token: risposta non-JSON con status ${response.status}`);
    return { ok: false, permanente: false };
  }

  if (!response.ok || !tokens.access_token) {
    const permanente = rinnovoMorto(response.status, tokens.error);
    console.error(`Refresh token fallito (${response.status}, permanente=${permanente}):`, tokens);
    return { ok: false, permanente };
  }

  return {
    ok: true,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token ?? refreshToken,
    expiresAt: Math.floor(Date.now() / 1000) + (tokens.expires_in ?? 1800),
  };
}

// Il VIN identifica la riga UserSession che il cron usa per chiamare Volvo.
// Recuperarlo può fallire (l'API veicoli ha i suoi 5xx), e in quel caso si
// riproverà: mai memorizzare un fallimento come identità.
async function recuperaVin(accessToken: string): Promise<string | null> {
  try {
    const risposta = await fetch('https://api.volvocars.com/connected-vehicle/v2/vehicles', {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'vcc-api-key': process.env.VOLVO_API_KEY!,
      },
    });
    const dati = await risposta.json();
    return dati?.data?.[0]?.vin ?? null;
  } catch {
    console.error('Errore recupero VIN');
    return null;
  }
}

export const config: NextAuthConfig = {
  providers: [
      {
      id: 'volvo',
      name: 'Volvo',
      type: 'oauth',
      issuer: VOLVO_ID_ISSUER,
      authorization: {
        url: VOLVO_ID_AUTHORIZATION,
        params: { scope: VOLVO_ID_SCOPES },
      },
      // Keycloak esige PKCE nel flusso authorization code
      checks: ['pkce', 'state'],
      token: `${process.env.AUTH_URL}/api/volvo-token`,
      // L'identityservice di api.volvocars.com era legato al vecchio IdP:
      // l'userinfo standard di Keycloak dà sub, name, given_name ed email
      userinfo: VOLVO_ID_USERINFO,
      profile(profile) {
        return {
          id: profile.sub ?? 'unknown',
          name: profile.name ?? profile.given_name ?? 'Utente Volvo',
          email: profile.email ?? '',
        };
      },
      clientId: process.env.VOLVO_CLIENT_ID,
      clientSecret: process.env.VOLVO_CLIENT_SECRET,
    },
  ],

  secret: process.env.AUTH_SECRET,
  debug: false, // era true, ora false

  // PWA personale: sessione lunga e rolling, così non si rifà il login di continuo
  session: {
    strategy: 'jwt',
    maxAge: 90 * 24 * 60 * 60,
  },

  callbacks: {
    async jwt({ token, account }) {
      // Primo login — salviamo i token e recuperiamo il VIN
      if (account) {
        const vin = await recuperaVin(account.access_token as string);

        // Il login non deve dipendere dal database: con Neon fermo (quota
        // esaurita) l'upsert falliva e Auth.js rispondeva CallbackRouteError,
        // chiudendo fuori l'utente anche dalle schermate servite da Volvo.
        // Redis e Neon si aggiornano ognuno per conto suo, e un guasto di uno
        // non ferma né l'altro né il login.
        if (vin) {
          const tokens = {
            accessToken: account.access_token as string,
            refreshToken: account.refresh_token as string,
            expiresAt: account.expires_at as number,
          };
          const caldo = await import('@/lib/stato-caldo');
          // Il login porta token nuovi: Redis, se c'è, va riallineato subito,
          // altrimenti il cron continuerebbe a spendere quelli del grant vecchio
          if (caldo.statoCaldoAttivo()) {
            const breve = sessioneBreve(account.refresh_expires_in);
            await Promise.all([
              caldo.scriviToken(vin, tokens),
              caldo.aggiungiVin(vin),
              caldo.cancellaGrantMorto(vin),
              ...(breve === null ? [] : [caldo.segnaSessioneBreve(vin, breve)]),
            ]).catch(err => console.error('Login: Redis non aggiornato:', err));
          }
          // Sessione nel database per il cron job
          try {
            const { prisma } = await import('@/lib/prisma');
            await prisma.userSession.upsert({
              where: { userId: vin },
              update: { ...tokens, lastSeen: new Date() },
              create: { userId: vin, ...tokens },
            });
          } catch (err) {
            console.error('Login: Neon non aggiornato, si prosegue con Redis:', err);
          }
        }

        return {
          ...token,
          accessToken: account.access_token,
          refreshToken: account.refresh_token,
          expiresAt: account.expires_at,
          error: null,
          sub: token.sub,
          vin,
        };
      }

      // Una sessione nata senza VIN (fetch fallito al login) resterebbe
      // chiavata sul sub OIDC per novanta giorni: il cron lo userebbe come VIN
      // negli URL Volvo e prenderebbe 404 a ogni giro. Il VIN non cambia mai,
      // quindi si ritenta a ogni richiesta finché non arriva.
      if (!token.vin && token.accessToken) {
        const vinRecuperato = await recuperaVin(token.accessToken as string);
        if (vinRecuperato) token.vin = vinRecuperato;
      }

      // Token ancora valido — lo restituiamo così com'è
      if (Date.now() < (token.expiresAt as number) * 1000 - 60_000) {
        return token;
      }

      // Token scaduto: il rinnovo passa dall'unico rinnovatore
      // (src/lib/rinnovo-token.ts). La pretesa atomica sulla riga garantisce
      // che cron, telefono e PC non spendano mai lo stesso refresh token in
      // due: e' la corsa che ha gia' revocato il grant tre volte, ogni volta
      // fra una coppia diversa di attori, buttando l'utente al login e
      // fermando la raccolta.
      const vin = token.vin as string | null;
      if (vin) {
        const { accessTokenValido } = await import('@/lib/rinnovo-token');
        const esito = await accessTokenValido(vin);
        if (esito.ok) {
          return {
            ...token,
            accessToken: esito.accessToken,
            refreshToken: esito.refreshToken,
            expiresAt: esito.expiresAt,
            error: null,
          };
        }
        // Permanente: grant morto, serve il login. Transitorio (corsa persa o
        // rete): si lascia tutto com'e' e si ritenta alla prossima richiesta.
        return esito.permanente ? { ...token, error: 'RefreshTokenError' } : token;
      }

      // Senza VIN non esiste la riga condivisa: rinnovo diretto, caso raro
      console.log('Token scaduto senza VIN, refresh diretto...');
      const refreshed = await refreshAccessToken(token.refreshToken as string);

      if (refreshed.ok) {
        return {
          ...token,
          accessToken: refreshed.accessToken,
          refreshToken: refreshed.refreshToken,
          expiresAt: refreshed.expiresAt,
          error: null,
        };
      }
      if (refreshed.permanente) {
        return { ...token, error: 'RefreshTokenError' };
      }
      return token;
    },

    async session({ session, token }) {
      session.accessToken = token.accessToken as string;
      (session as any).userId = (token as any).vin ?? token.sub;
      (session as any).refreshToken = token.refreshToken; // ← aggiungi
      (session as any).expiresAt = token.expiresAt;       // ← aggiungi
      // Il ponte ha bisogno dei due pezzi SEPARATI: fondere vin e sub in
      // userId avvelenerebbe l'auto-guarigione — un token coniato con
      // vin=sub (truthy ma sbagliato) non passerebbe mai dalla guardia
      // "!token.vin" e resterebbe chiavato sul sub per novanta giorni
      (session as any).vin = (token as any).vin ?? null;
      (session as any).sub = token.sub ?? null;
      if (token.error) {
        (session as any).error = token.error;
      }
      return session;
    },
  },
};

export const { handlers, signIn, signOut, auth } = NextAuth(config);