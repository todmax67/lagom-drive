package it.bluspose.lagomdrive;

import android.companion.AssociationInfo;
import android.companion.CompanionDeviceService;
import android.companion.DevicePresenceEvent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.util.Log;

import androidx.annotation.NonNull;

/**
 * L'avvio automatico (bussola §5.6): quando il telefono si aggancia al
 * Bluetooth dell'auto — cioè quando l'auto si accende — il sistema sveglia
 * questo servizio e lui apre il guscio sulla pagina del presidio. Da lì il
 * resto è già scritto: il presidio si aggancia al dongle salvato, il
 * Registratore parte da solo, l'auto-stop chiude quando il bus tace.
 *
 * Il segnale è l'AUTO, non il dongle: il dongle sta sempre inserito e sempre
 * acceso, in garage sarebbe "presente" giorno e notte.
 *
 * Perché CompanionDeviceManager e non un semplice ricevitore Bluetooth: da
 * Android 10 un'app in secondo piano non può aprire una finestra, e da
 * Android 12 non può avviare un servizio in primo piano. L'associazione con
 * un dispositivo compagno è l'eccezione prevista per entrambi i casi, e il
 * sistema stesso ci chiama quando il dispositivo compare.
 */
public class AutoAvvioService extends CompanionDeviceService {

    private static final String TAG = "LagomAutoAvvio";
    static final String PREFERENZE = "lagom-auto-avvio";
    private static final String ULTIMO_AVVIO = "ultimo-avvio";
    /** Un Bluetooth che balla (galleria, riaccensione al semaforo) non deve
     *  riaprire la finestra a raffica. */
    private static final long PAUSA_MS = 2 * 60 * 1000L;

    /** Android 16: gli eventi di presenza sostituiscono onDeviceAppeared */
    @Override
    public void onDevicePresenceEvent(@NonNull DevicePresenceEvent evento) {
        int tipo = evento.getEvent();
        if (tipo == DevicePresenceEvent.EVENT_BT_CONNECTED
                || tipo == DevicePresenceEvent.EVENT_BLE_APPEARED) {
            avvia(this);
        }
    }

    /** Android 13-15. Se il sistema chiama sia questo sia l'evento, la pausa
     *  di due minuti fa passare una sola apertura. */
    @Override
    @SuppressWarnings("deprecation")
    public void onDeviceAppeared(@NonNull AssociationInfo associazione) {
        avvia(this);
    }

    /** Android 12: la firma vecchia, con l'indirizzo al posto dell'associazione */
    @Override
    @SuppressWarnings("deprecation")
    public void onDeviceAppeared(@NonNull String indirizzo) {
        avvia(this);
    }

    static void avvia(Context contesto) {
        SharedPreferences prefs = contesto.getSharedPreferences(PREFERENZE, Context.MODE_PRIVATE);
        long ora = System.currentTimeMillis();
        if (ora - prefs.getLong(ULTIMO_AVVIO, 0) < PAUSA_MS) return;
        prefs.edit().putLong(ULTIMO_AVVIO, ora).apply();

        Intent apri = new Intent(contesto, MainActivity.class);
        apri.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        apri.putExtra(MainActivity.EXTRA_AUTO_AVVIO, true);
        try {
            contesto.startActivity(apri);
        } catch (Exception e) {
            // Senza finestra non c'è registrazione: lo si scrive nel log di
            // sistema, il giro dopo riproverà
            Log.w(TAG, "Guscio non aperto all'accensione dell'auto", e);
        }
    }
}
