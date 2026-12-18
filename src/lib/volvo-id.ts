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
