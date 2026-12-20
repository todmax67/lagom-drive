'use client';

import { useState, useEffect } from 'react';
import {
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from 'recharts';
import { TrendingUp } from 'lucide-react';
import { euroPer100Km } from '@/lib/costo-km';
import { fonti } from '@/lib/consumo-guida';

/**
 * Consumi e ricariche mese per mese, sulla stessa scala di calendario
 * (Europe/Rome) dei due archivi: la guida dal rilevatore viaggi, il pieno dal
 * registro ricariche. L'energia dei viaggi è misurata dall'OBD quando c'è,
 * altrimenti dedotta (ΔSoC × capacità), una fonte sola per guida; quella delle
 * ricariche è dedotta. La calce lo dichiara, come vuole la provenienza (§3).
 *
 * Colore per significato (§3): corallo = energia che esce dal pacco, verde-acqua
 * = energia che entra. Niente doppio asse: consumo medio ed energia sono due
 * grafici separati.
 */

interface RigaViaggi {
  chiave: string; // YYYY-MM
  km: number;
  kwh: number | null;
  misurate: number;
  dedotte: number;
  consumo: number | null;
}

interface RigaRicariche {
  key: string; // YYYY-MM
  totalKwh: number;
  totalCost: number;
  sessions: number;
}

interface Mese {
  chiave: string;
  etichetta: string;
  km: number;
  consumo: number | null;
  usata: number | null;
  misurate: number;
  dedotte: number;
  ricaricata: number | null;
  costo: number | null;
}

const MESI_BREVI = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
const MAX_MESI = 12;

const USCITA = '#ea580c';
const ENTRATA = '#0d9488';

const it = (n: number, decimali = 1) =>
  n.toLocaleString('it-IT', {
    minimumFractionDigits: decimali,
    maximumFractionDigits: decimali,
  });

const meseCorrente = () =>
  new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' }).slice(0, 7);

function unisci(viaggi: RigaViaggi[], ricariche: RigaRicariche[]): Mese[] {
  const perViaggi = new Map(viaggi.map(v => [v.chiave, v]));
  const perRicariche = new Map(ricariche.map(r => [r.key, r]));
  const chiavi = [...new Set([...perViaggi.keys(), ...perRicariche.keys()])]
    .sort();
  return chiavi.map(chiave => {
    const v = perViaggi.get(chiave);
    const r = perRicariche.get(chiave);
    const [anno, mese] = chiave.split('-');
    return {
      chiave,
      etichetta: `${MESI_BREVI[Number(mese) - 1]} ${anno.slice(2)}`,
      km: v?.km ?? 0,
      consumo: v?.consumo ?? null,
      usata: v?.kwh ?? null,
      misurate: v?.misurate ?? 0,
      dedotte: v?.dedotte ?? 0,
      ricaricata: r ? r.totalKwh : null,
      costo: r && r.totalCost > 0 ? r.totalCost : null,
    };
  });
}

const stileTooltip = {
  contentStyle: { backgroundColor: '#111827', border: '1px solid #374151', borderRadius: '8px' },
  labelStyle: { color: '#9ca3af' },
  itemStyle: { color: '#e5e7eb' },
};

function Riquadro({ titolo, valore, nota }: { titolo: string; valore: string; nota?: string }) {
  return (
    <div className="rounded-xl bg-gray-900/60 p-3">
      <p className="text-xs text-gray-400">{titolo}</p>
      <p className="text-lg font-light text-white tabular-nums mt-1">{valore}</p>
      {nota && <p className="text-xs text-gray-500 mt-0.5">{nota}</p>}
    </div>
  );
}

export default function AndamentoMensile() {
  const [mesi, setMesi] = useState<Mese[] | null>(null);
  const [errore, setErrore] = useState(false);

  useEffect(() => {
    const json = (r: Response) => (r.ok ? r.json() : Promise.reject());
    Promise.all([fetch('/api/trips/aggregati').then(json), fetch('/api/charging/monthly').then(json)])
      .then(([viaggi, ricariche]: [{ mesi: RigaViaggi[] }, RigaRicariche[]]) =>
        setMesi(unisci(viaggi.mesi ?? [], ricariche ?? []))
      )
      .catch(() => setErrore(true));
  }, []);

  // Il guasto non si traveste da mese vuoto
  if (errore) {
    return (
      <div className="rounded-2xl border border-gray-700/50 bg-gray-800/50 p-6">
        <p className="text-sm text-gray-400">Andamento mensile non leggibile ora: la fonte non ha risposto.</p>
      </div>
    );
  }
  if (!mesi || mesi.length === 0) return null;

  const ora = meseCorrente();
  const questo = mesi.find(m => m.chiave === ora) ?? null;
  // Lo stesso mese di un anno fa: l'inverno si confronta con l'inverno
  const annoPrima = questo
    ? mesi.find(m => m.chiave === `${Number(ora.slice(0, 4)) - 1}${ora.slice(4)}`) ?? null
    : null;
  // Prezzo del mese × consumo del mese, non spesa ÷ km: un pieno fatto a fine
  // mese alimenta i km del mese dopo, e il rapporto diretto oscilla a vuoto
  const euroPer100 = (m: Mese | null) =>
    m && m.costo != null && m.ricaricata ? euroPer100Km(m.costo / m.ricaricata, m.consumo) : null;

  // I grafici mostrano un anno; il mese di un anno fa serve solo al confronto
  const recenti = mesi.slice(-MAX_MESI);
  const datiConsumo = recenti.filter(m => m.consumo != null);
  const datiEnergia = recenti.filter(m => m.usata != null || m.ricaricata != null);

  const eur = euroPer100(questo);

  return (
    <div className="rounded-2xl border border-gray-700/50 bg-gray-800/50 p-6 flex flex-col gap-5">
      <span className="text-xs font-semibold tracking-widest text-gray-400 uppercase flex items-center gap-2">
        <TrendingUp size={13} className="text-blue-400" />
        Andamento mensile
      </span>

      {questo && (
        <div className="grid grid-cols-3 gap-2">
          <Riquadro titolo="km questo mese" valore={it(questo.km, 0)} />
          <Riquadro
            titolo="kWh/100 km"
            valore={questo.consumo != null ? it(questo.consumo) : '—'}
            nota={
              annoPrima?.consumo != null ? `un anno fa ${it(annoPrima.consumo)}` : undefined
            }
          />
          <Riquadro
            titolo="€/100 km"
            valore={eur != null ? `€${it(eur, 2)}` : '—'}
            nota="€/kWh × consumo"
          />
        </div>
      )}

      {datiConsumo.length > 1 && (
        <div>
          <p className="text-xs text-gray-400 mb-3">Consumo medio (kWh/100 km)</p>
          <ResponsiveContainer width="100%" height={170}>
            <LineChart data={datiConsumo} margin={{ top: 5, right: 10, bottom: 5, left: -20 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#374151" vertical={false} />
              <XAxis dataKey="etichetta" tick={{ fill: '#9ca3af', fontSize: 11 }} />
              <YAxis
                tick={{ fill: '#9ca3af', fontSize: 11 }}
                domain={['dataMin - 2', 'dataMax + 2']}
                tickFormatter={v => it(Number(v), 0)}
              />
              <Tooltip
                {...stileTooltip}
                formatter={(v: unknown) => [`${it(Number(v))} kWh/100 km`, 'Consumo']}
              />
              <Line
                type="monotone"
                dataKey="consumo"
                stroke={USCITA}
                strokeWidth={2}
                dot={{ r: 4, fill: USCITA, stroke: '#1f2937', strokeWidth: 2 }}
                activeDot={{ r: 6 }}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      {datiEnergia.length > 0 && (
        <div>
          <p className="text-xs text-gray-400 mb-3">Energia del mese (kWh)</p>
          <ResponsiveContainer width="100%" height={190}>
            <BarChart
              data={datiEnergia}
              margin={{ top: 5, right: 5, bottom: 5, left: -20 }}
              barGap={2}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="#374151" vertical={false} />
              <XAxis dataKey="etichetta" tick={{ fill: '#9ca3af', fontSize: 11 }} />
              <YAxis tick={{ fill: '#9ca3af', fontSize: 11 }} />
              <Tooltip
                {...stileTooltip}
                cursor={{ fill: 'rgb(75 85 99 / 0.2)' }}
                formatter={(v: unknown, nome: unknown) => [
                  v == null ? '—' : `${it(Number(v))} kWh`,
                  String(nome),
                ]}
              />
              <Legend
                wrapperStyle={{ fontSize: '11px' }}
                formatter={(nome: unknown) => <span className="text-gray-400">{String(nome)}</span>}
              />
              <Bar dataKey="usata" name="Consumata nei viaggi" fill={USCITA} radius={[4, 4, 0, 0]} />
              <Bar dataKey="ricaricata" name="Ricaricata" fill={ENTRATA} radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      <p className="text-xs text-gray-500">
        {questo && (questo.misurate || questo.dedotte)
          ? `Viaggi del mese: ${fonti(questo.misurate, questo.dedotte)}. `
          : ''}
        Energia dei viaggi misurata dall&apos;OBD quando c&apos;è, altrimenti
        ΔSoC × capacità; ricariche da ΔSoC × capacità. La differenza
        fra le due barre comprende soste, clima a riposo e ricariche non
        registrate. Il dettaglio dei viaggi è nella tabella sotto, quello
        delle ricariche nella pagina Ricariche.
      </p>
    </div>
  );
}
