/**
 * Volvo ID, l'identity provider di Volvo, dal 2026 vive su Keycloak.
 *
 * Il vecchio server (volvoid.eu.volvocars.com, endpoint /as/*.oauth2) si
 * spegne il 31 gennaio 2027 e le applicazioni create lì risultano "Inattive"
 * sul portale developer: servono una nuova applicazione (client id "vid-…",
 * nuovo segreto, nuova vcc-api-key) e un nuovo login. I token del vecchio
 * server non passano al nuovo.
 *
 * Tutti gli endpoint stanno qui, così che un'altra migrazione tocchi un file
 * solo: prima erano scritti a mano in quattro posti.
 */
export const VOLVO_ID_ISSUER = 'https://auth.volvocars.com/realms/volvocars';

const OIDC = `${VOLVO_ID_ISSUER}/protocol/openid-connect`;

export const VOLVO_ID_AUTHORIZATION = `${OIDC}/auth`;
export const VOLVO_ID_TOKEN = `${OIDC}/token`;
export const VOLVO_ID_USERINFO = `${OIDC}/userinfo`;
export const VOLVO_ID_LOGOUT = `${OIDC}/logout`;

/**
 * Un rinnovo rifiutato è definitivo solo se Keycloak dice invalid_grant: il
 * refresh token è scaduto o revocato e serve un login. Gli altri 4xx no: un 429
 * o un 403 del filtro davanti all'IdP passano da soli, e invalid_client è una
 * configurazione sbagliata che rifare il login non cura.
 */
export function rinnovoMorto(status: number, errore: unknown): boolean {
  return status >= 400 && status < 500 && errore === 'invalid_grant';
}

/**
 * Senza «Ricordami» Volvo dà una sessione che muore circa 12 ore dopo il login,
 * con refresh token da mezz'ora; con la casella spuntata ne dà uno da 90 giorni.
 * Sotto un giorno la sessione è quindi breve, o una lunga arrivata alla fine:
 * in entrambi i casi serve un nuovo accesso. Zero in Keycloak vuol dire "non
 * scade"; un valore assente non dice niente.
 */
export function sessioneBreve(refreshExpiresIn: unknown): boolean | null {
  if (refreshExpiresIn === undefined || refreshExpiresIn === null) return null;
  const s = Number(refreshExpiresIn);
  if (!Number.isFinite(s)) return null;
  return s > 0 && s < 24 * 60 * 60;
}

/**
 * Gli scope chiesti al login devono essere un sottoinsieme di quelli spuntati
 * sull'applicazione nel portale developer, altrimenti Keycloak rifiuta tutto
 * con invalid_scope senza dire quale manca. offline_access non compare fra le
 * caselle del portale e chiederlo fa fallire il login: resta fuori finché
 * Volvo non lo rende assegnabile. Senza, il refresh token segue la sessione
 * SSO; quanto duri davvero va osservato sul cron.
 *
 * VOLVO_SCOPES su Vercel sostituisce l'elenco senza toccare il codice: serve
 * a provare una combinazione diversa con un semplice redeploy.
 */
const SCOPES_PREDEFINITI = [
  'openid',
  'conve:vehicle_relation',
  'conve:battery_charge_level',
  'conve:engine_status',
  'conve:fuel_status',
  'conve:odometer_status',
  'conve:trip_statistics',
  'location:read',
  'energy:state:read',
].join(' ');

export const VOLVO_ID_SCOPES =
  process.env.VOLVO_SCOPES?.trim() || SCOPES_PREDEFINITI;

/** Volvo ID vuole le credenziali del client in Basic auth, non nel body. */
export function volvoIdBasicAuth(): string {
  return `Basic ${Buffer.from(
    `${process.env.VOLVO_CLIENT_ID}:${process.env.VOLVO_CLIENT_SECRET}`
  ).toString('base64')}`;
}
