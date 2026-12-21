'use client';

import { useEffect } from 'react';
import { inviaCoda } from '@/lib/coda-obd';
import { leggiToken } from '@/lib/token-dispositivo';

// Ogni quanto ritentare finché la pagina è aperta: la rete torna senza
// avvisare (l'evento online non scatta quando il segnale passa da debole a
// buono), e un minuto è poco rispetto a un viaggio ma niente per la batteria
const RIPROVA_MS = 60_000;

/**
 * Il postino della coda OBD, montato in tutte le pagine: i campioni rimasti
 * sul telefono dopo una zona senza segnale partono appena l'app è aperta con
 * la rete, anche se è la dashboard e non la pagina del Registratore. Non
 * disegna niente.
 */
export default function SvuotaCodaObd() {
  useEffect(() => {
    const prova = () => {
      const token = leggiToken();
      if (token) void inviaCoda(token, process.env.NEXT_PUBLIC_APP_SHA).catch(() => {});
    };
    prova();
    const timer = setInterval(prova, RIPROVA_MS);
    window.addEventListener('online', prova);
    const visibile = () => {
      if (document.visibilityState === 'visible') prova();
    };
    document.addEventListener('visibilitychange', visibile);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', prova);
      document.removeEventListener('visibilitychange', visibile);
    };
  }, []);
  return null;
}
