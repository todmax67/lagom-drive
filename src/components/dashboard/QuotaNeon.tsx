'use client';

import { useEffect, useState } from 'react';
import { Database } from 'lucide-react';
import type { QuotaNeon as Quota } from '@/lib/quota-neon';

/**
 * Avvisa quando il database ha speso gran parte delle ore del mese.
 *
 * Sotto il 70% tace: un numero sempre in vista diventa arredamento. Sopra, lo
 * dice con la data del rinnovo, perché la domanda vera è "arrivo alla fine
 * del mese?". Al 100% il database è fermo e la raccolta con lui.
 */
const SOGLIA = 0.7;

export default function QuotaNeon() {
  const [quota, setQuota] = useState<Quota | null>(null);

  useEffect(() => {
    fetch('/api/quota')
      .then(r => (r.ok ? r.json() : null))
      .then(d => setQuota(d?.quota ?? null))
      .catch(() => {});
  }, []);

  if (!quota || quota.oreLimite <= 0) return null;
  const quota01 = quota.oreUsate / quota.oreLimite;
  if (quota01 < SOGLIA) return null;

  const esaurita = quota01 >= 1;
  const rinnovo = quota.rinnovo
    ? new Date(quota.rinnovo).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', timeZone: 'Europe/Rome' })
    : null;

  return (
    <div
      className={`rounded-2xl border p-4 flex items-start gap-3 mb-4 ${
        esaurita ? 'border-red-500/30 bg-red-500/5' : 'border-amber-500/30 bg-amber-500/5'
      }`}
    >
      <Database className={`mt-0.5 shrink-0 ${esaurita ? 'text-red-400' : 'text-amber-400'}`} size={18} />
      <div>
        <p className={`text-sm font-semibold ${esaurita ? 'text-red-300' : 'text-amber-300'}`}>
          {esaurita ? 'Database fermo: ore del mese esaurite' : 'Ore del database quasi finite'}
        </p>
        <p className="text-sm text-gray-400 mt-1">
          Neon ha usato {quota.oreUsate.toFixed(1)} delle {quota.oreLimite} ore di calcolo del mese
          ({Math.round(quota01 * 100)}%){rinnovo ? `; il conteggio riparte il ${rinnovo}` : ''}.
          {esaurita
            ? ' Fino ad allora la raccolta non scrive.'
            : ' Se sale più di un paio d\u2019ore al giorno, qualcosa tiene sveglio il database.'}
        </p>
      </div>
    </div>
  );
}
