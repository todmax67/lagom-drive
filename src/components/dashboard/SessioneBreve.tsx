'use client';

import { useEffect, useState } from 'react';
import { signOut } from 'next-auth/react';
import { Clock } from 'lucide-react';

/**
 * Avvisa PRIMA che la raccolta si fermi: la sessione Volvo in uso è di quelle
 * che scadono in poche ore, perché al login mancava «Ricordami» o perché quella
 * lunga è arrivata alla fine. RaccoltaFerma invece parla a danno fatto.
 */
export default function SessioneBreve() {
  const [breve, setBreve] = useState(false);
  const [stato, setStato] = useState<'pronto' | 'chiudo' | 'fallito'>('pronto');

  useEffect(() => {
    fetch('/api/sessione-volvo')
      .then(r => (r.ok ? r.json() : null))
      .then(d => setBreve(d?.breve === true))
      .catch(() => {});
  }, []);

  if (!breve) return null;

  const rifai = async () => {
    setStato('chiudo');
    const chiusa = await fetch('/api/sessione-volvo', { method: 'DELETE' })
      .then(r => (r.ok ? r.json() : null))
      .then(d => d?.chiusa === true)
      .catch(() => false);
    // Se Volvo non ha chiuso, un nuovo login erediterebbe la stessa scadenza:
    // meglio restare dentro e dirlo che fingere di aver risolto.
    if (chiusa) await signOut();
    else setStato('fallito');
  };

  return (
    <div className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4 flex items-start gap-3 mb-4">
      <Clock className="text-amber-400 mt-0.5 shrink-0" size={18} />
      <div>
        <p className="text-sm font-semibold text-amber-300">L&apos;accesso Volvo sta per scadere</p>
        <p className="text-sm text-gray-400 mt-1">
          Entro poche ore la raccolta si fermerà. Rifai l&apos;accesso e, nella
          pagina di Volvo, spunta «Ricordami».
        </p>
        {stato === 'fallito' ? (
          <p className="text-sm text-amber-200 mt-3">
            Volvo non ha chiuso la sessione attuale. Accedi a Lagom Drive da una
            finestra in incognito, spuntando «Ricordami».
          </p>
        ) : (
          <button
            onClick={rifai}
            disabled={stato === 'chiudo'}
            className="mt-3 px-4 py-2 rounded-xl text-sm font-semibold bg-amber-500/20 text-amber-200 hover:bg-amber-500/30 transition-all disabled:opacity-40"
          >
            {stato === 'chiudo' ? 'Chiudo la sessione…' : 'Rifai l\u2019accesso'}
          </button>
        )}
      </div>
    </div>
  );
}
