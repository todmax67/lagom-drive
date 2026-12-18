# Il guscio su Google Play (test interno)

Il guscio Android si distribuisce dal **test interno** di Google Play: niente
revisione, lo vedono solo gli indirizzi scelti, e il telefono si aggiorna da
solo. La GitHub Action `.github/workflows/guscio-android.yml` compila, firma e
carica a ogni merge che tocca la parte nativa. Le pagine web non passano di
qui: il guscio carica il deploy Vercel.

## Una tantum

### 1. La chiave di caricamento

Sul Mac, nel Terminale (le password le scegli tu e non finiscono da nessuna
parte se non nei secrets):

```sh
keytool -genkeypair -v -keystore lagom-upload.jks -alias lagom \
  -keyalg RSA -keysize 2048 -validity 10000
base64 -i lagom-upload.jks | pbcopy
```

Il secondo comando copia la chiave in base64 negli appunti. Conserva il file
`.jks` in un posto sicuro, fuori dal repository: con Play App Signing, se si
perde si può chiedere a Google di sostituirla, ma è una seccatura.

### 2. I secrets su GitHub

Repository → Settings → Secrets and variables → Actions → New repository secret:

| Nome | Valore |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | quello negli appunti |
| `ANDROID_KEYSTORE_PASSWORD` | la password del keystore |
| `ANDROID_KEY_ALIAS` | `lagom` |
| `ANDROID_KEY_PASSWORD` | la password della chiave |

### 3. L'app nella Play Console

1. Crea app → nome "Lagom Drive", app, gratuita.
2. Test → Test interno → crea un elenco di tester con il tuo indirizzo Google.
3. Il primo bundle va caricato **a mano** (è così che Play registra il nome
   di pacchetto `it.bluspose.lagomdrive`): Actions → "Guscio Android" → Run
   workflow sul ramo main; a fine run scarica l'artefatto
   `lagom-drive-1.0.N`, estrai `app-release.aab` e caricalo nella nuova
   release di test interno. Accetta Play App Signing.
4. Dalla pagina del test interno copia il link di partecipazione, aprilo dal
   telefono e installa da Play.

Prima di installare da Play **disinstalla l'APK fatto a mano**: la firma è
diversa e Android non sovrascrive. Dopo: login, aggancio del dongle,
restrizioni batteria, e "Associa l'auto" nella pagina OBD.

### 4. Caricamento automatico (facoltativo ma è lo scopo)

1. Google Cloud Console (lo stesso account) → IAM → Account di servizio →
   crea "lagom-play" → Chiavi → aggiungi chiave JSON. Abilita anche la
   "Google Play Android Developer API" nel progetto.
2. Play Console → Utenti e autorizzazioni → invita l'indirizzo
   dell'account di servizio, con accesso all'app Lagom Drive e i permessi di
   rilascio sui canali di test.
3. Secret `PLAY_SERVICE_ACCOUNT_JSON` = il contenuto del file JSON.

Da lì ogni merge che tocca `android/` arriva da solo sul telefono.

## Come si comporta l'Action

- Sulle PR compila e basta (anche senza chiave): è la prova che il nativo regge.
- Su main firma, conserva il bundle per 30 giorni nella run e, se c'è
  `PLAY_SERVICE_ACCOUNT_JSON`, lo pubblica sul test interno.
- `versionCode` = 100 + numero della run, sempre crescente.
