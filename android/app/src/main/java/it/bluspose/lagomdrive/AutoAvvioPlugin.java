package it.bluspose.lagomdrive;

import android.app.Activity;
import android.companion.AssociationInfo;
import android.companion.AssociationRequest;
import android.companion.BluetoothDeviceFilter;
import android.companion.CompanionDeviceManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentSender;
import android.net.MacAddress;
import android.os.Build;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.RequiresApi;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.List;
import java.util.concurrent.Executor;

/**
 * Il ponte dell'avvio automatico: la pagina OBD associa l'auto (una volta,
 * col dialogo di sistema) e da allora AutoAvvioService apre il guscio a ogni
 * accensione. Serve Android 13: è da lì che l'associazione dichiara il suo
 * esito con una callback e che il sistema segnala l'arrivo dei dispositivi
 * Bluetooth classici, come l'impianto dell'auto.
 *
 * Ogni esito torna DICHIARATO alla pagina, come nel Presidio: un'associazione
 * che non osserva niente sembrerebbe a posto e non partirebbe mai.
 */
@CapacitorPlugin(name = "AutoAvvio", requestCodes = { AutoAvvioPlugin.CODICE_ASSOCIAZIONE })
public class AutoAvvioPlugin extends Plugin {

    static final int CODICE_ASSOCIAZIONE = 4712;
    /** La richiesta in volo: il dialogo annullato non chiama nessuna callback
     *  del gestore, e senza questa la pagina resterebbe in attesa per sempre */
    @Nullable
    private PluginCall inAttesa;

    private void chiudi(@Nullable JSObject esito, @Nullable String errore) {
        PluginCall call = inAttesa;
        inAttesa = null;
        if (call == null) return;
        if (errore != null) call.reject(errore);
        else call.resolve(esito);
    }

    @Override
    protected void handleOnActivityResult(int requestCode, int resultCode, Intent data) {
        super.handleOnActivityResult(requestCode, resultCode, data);
        // Con RESULT_OK l'esito arriva da onAssociationCreated; qui solo il "no"
        if (requestCode == CODICE_ASSOCIAZIONE && resultCode != Activity.RESULT_OK) {
            chiudi(null, "Associazione annullata");
        }
    }

    private boolean supportato() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU;
    }

    @Nullable
    private CompanionDeviceManager gestore() {
        return (CompanionDeviceManager) getContext().getSystemService(Context.COMPANION_DEVICE_SERVICE);
    }

    @PluginMethod
    public void stato(PluginCall call) {
        JSObject esito = new JSObject();
        esito.put("supportato", supportato());
        if (!supportato() || gestore() == null) {
            esito.put("associata", false);
            call.resolve(esito);
            return;
        }
        descrivi(esito);
        call.resolve(esito);
    }

    @RequiresApi(api = Build.VERSION_CODES.TIRAMISU)
    private void descrivi(JSObject esito) {
        List<AssociationInfo> associazioni = gestore().getMyAssociations();
        esito.put("associata", !associazioni.isEmpty());
        if (!associazioni.isEmpty()) {
            AssociationInfo a = associazioni.get(0);
            CharSequence nome = a.getDisplayName();
            esito.put("nome", nome != null ? nome.toString() : null);
        }
    }

    /** Apre il dialogo di sistema con i dispositivi Bluetooth: si sceglie l'auto */
    @PluginMethod
    public void associa(PluginCall call) {
        if (!supportato()) {
            call.reject("Serve Android 13 o successivo");
            return;
        }
        CompanionDeviceManager cdm = gestore();
        if (cdm == null || getActivity() == null) {
            call.reject("Gestore dei dispositivi compagni non disponibile");
            return;
        }
        // Una richiesta vecchia rimasta appesa si chiude prima di aprirne un'altra
        chiudi(null, "Sostituita da una nuova richiesta");
        inAttesa = call;
        associaSu(cdm);
    }

    @RequiresApi(api = Build.VERSION_CODES.TIRAMISU)
    private void associaSu(CompanionDeviceManager cdm) {
        // Nessun filtro sul nome: l'impianto Volvo si presenta con il nome
        // che gli ha dato l'utente, e il dialogo mostra anche i già abbinati
        AssociationRequest richiesta = new AssociationRequest.Builder()
                .addDeviceFilter(new BluetoothDeviceFilter.Builder().build())
                .setSingleDevice(false)
                .build();
        Executor principale = getContext().getMainExecutor();
        cdm.associate(richiesta, principale, new CompanionDeviceManager.Callback() {
            @Override
            public void onAssociationPending(@NonNull IntentSender dialogo) {
                try {
                    getActivity().startIntentSenderForResult(
                            dialogo, CODICE_ASSOCIAZIONE, null, 0, 0, 0);
                } catch (IntentSender.SendIntentException e) {
                    chiudi(null, "Dialogo di associazione non apribile: " + e.getMessage());
                }
            }

            @Override
            public void onAssociationCreated(@NonNull AssociationInfo associazione) {
                JSObject esito = new JSObject();
                MacAddress indirizzo = associazione.getDeviceMacAddress();
                if (indirizzo == null) {
                    chiudi(null, "Associazione senza indirizzo: non c'è niente da osservare");
                    return;
                }
                try {
                    osserva(cdm, indirizzo.toString());
                } catch (Exception e) {
                    chiudi(null, "Auto associata ma non osservata: " + e.getMessage());
                    return;
                }
                CharSequence nome = associazione.getDisplayName();
                esito.put("associata", true);
                esito.put("nome", nome != null ? nome.toString() : null);
                chiudi(esito, null);
            }

            @Override
            public void onFailure(@Nullable CharSequence errore) {
                chiudi(null, errore != null ? errore.toString() : "Associazione annullata");
            }
        });
    }

    @SuppressWarnings("deprecation")
    @RequiresApi(api = Build.VERSION_CODES.TIRAMISU)
    private void osserva(CompanionDeviceManager cdm, String indirizzo) {
        cdm.startObservingDevicePresence(indirizzo);
    }

    /** Toglie l'associazione: l'auto non apre più il guscio */
    @PluginMethod
    public void dissocia(PluginCall call) {
        if (!supportato() || gestore() == null) {
            call.resolve();
            return;
        }
        dissociaTutte(gestore());
        call.resolve();
    }

    @SuppressWarnings("deprecation")
    @RequiresApi(api = Build.VERSION_CODES.TIRAMISU)
    private void dissociaTutte(CompanionDeviceManager cdm) {
        for (AssociationInfo a : cdm.getMyAssociations()) {
            MacAddress indirizzo = a.getDeviceMacAddress();
            if (indirizzo != null) {
                try {
                    cdm.stopObservingDevicePresence(indirizzo.toString());
                } catch (Exception ignorata) {
                    // Già non osservata: la dissociazione va fatta comunque
                }
            }
            cdm.disassociate(a.getId());
        }
    }
}
