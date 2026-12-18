package it.bluspose.lagomdrive;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;

import android.webkit.CookieManager;
import android.webkit.WebView;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private static final int CODICE_NOTIFICHE = 4711;
    /** L'apertura viene dall'auto che si accende (AutoAvvioService) */
    static final String EXTRA_AUTO_AVVIO = "it.bluspose.lagomdrive.AUTO_AVVIO";
    private boolean giaChiesto = false;
    private boolean sopraBlocco = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // I plugin locali si registrano PRIMA del bridge
        registerPlugin(PresidioPlugin.class);
        registerPlugin(AutoAvvioPlugin.class);
        super.onCreate(savedInstanceState);
    }

    /**
     * L'auto si è accesa: la finestra va sulla pagina del presidio, che fa il
     * resto da sola. BridgeActivity passa di qui anche all'avvio a freddo
     * (load() richiama onNewIntent con l'intent di lancio).
     */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent == null || !intent.getBooleanExtra(EXTRA_AUTO_AVVIO, false)) return;
        // Consumato: una rotazione o un ritorno all'app non devono riaprirlo
        intent.removeExtra(EXTRA_AUTO_AVVIO);
        if (getBridge() == null) return;
        WebView vista = getBridge().getWebView();
        vista.post(() -> {
            // Se la pagina OBD è già aperta il presidio è già lì: ricaricarla
            // ucciderebbe una registrazione in corso (riaccensione dopo una
            // sosta breve, quando l'auto-stop non è ancora scattato)
            String attuale = vista.getUrl();
            if (attuale != null && Uri.parse(attuale).getPath() != null
                    && Uri.parse(attuale).getPath().startsWith("/obd")) {
                return;
            }
            String base = getBridge().getServerUrl();
            if (base == null || base.isEmpty()) return;
            vista.loadUrl(base.replaceAll("/+$", "") + "/obd?presidio=1");
        });
        // A schermo bloccato la finestra si mostra sopra il blocco e accende
        // lo schermo: la pagina deve caricarsi e agganciare il dongle, e chi
        // guida vede che la registrazione è partita. Solo per questa apertura:
        // il permesso si ritira alla prima pausa (onPause).
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
            sopraBlocco = true;
        }
    }

    /**
     * Il permesso notifiche si chiede a finestra VIVA, non dentro onCreate:
     * lì l'Activity non è ancora in stato di mostrare un dialogo e la
     * richiesta può essere inghiottita senza che compaia niente. Senza la
     * notifica persistente non esiste servizio in primo piano, e a schermo
     * spento Android congela la webview: la registrazione muore.
     */
    @Override
    public void onResume() {
        super.onResume();
        if (giaChiesto) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            giaChiesto = true;
            getWindow().getDecorView().post(() ->
                ActivityCompat.requestPermissions(
                    this,
                    new String[] { Manifest.permission.POST_NOTIFICATIONS },
                    CODICE_NOTIFICHE
                )
            );
        }
    }

    /**
     * Il cookie di sessione va SCRITTO SU DISCO quando l'app passa in secondo
     * piano. La WebView di Android tiene i cookie in memoria e li riversa da
     * sola solo ogni tanto: se il processo viene ucciso prima — e con il
     * presidio l'app sta in secondo piano quasi sempre, che è la condizione in
     * cui Android uccide per primo — il cookie non arriva mai al disco e al
     * lancio dopo la sessione non c'è più.
     *
     * Da fuori si vede come "devo rifare il login ogni volta", ed è per questo
     * che sembrava un problema di autenticazione: il grant Volvo era intatto
     * (i token si rinnovavano regolarmente lato server), spariva solo il
     * cookie di NextAuth, che di suo dura novanta giorni.
     */
    @Override
    public void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
        // Bloccato il telefono, la dashboard non resta visibile sopra il blocco
        if (sopraBlocco && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(false);
            setTurnScreenOn(false);
            sopraBlocco = false;
        }
    }
}
