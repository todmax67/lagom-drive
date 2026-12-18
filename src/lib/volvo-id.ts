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
 * offline_access è la novità che conta: senza, Keycloak lega il refresh token
 * alla sessione SSO del browser, che scade in ore o giorni, e il cron
 * resterebbe senza credenziali appena il telefono smette di usare l'app.
 */
export const VOLVO_ID_SCOPES = [
  'openid',
  'offline_access',
  'conve:vehicle_relation',
  'conve:battery_charge_level',
  'conve:engine_status',
  'conve:fuel_status',
  'conve:odometer_status',
  'conve:trip_statistics',
  'location:read',
  'energy:state:read',
].join(' ');

/** Volvo ID vuole le credenziali del client in Basic auth, non nel body. */
export function volvoIdBasicAuth(): string {
  return `Basic ${Buffer.from(
    `${process.env.VOLVO_CLIENT_ID}:${process.env.VOLVO_CLIENT_SECRET}`
  ).toString('base64')}`;
}
