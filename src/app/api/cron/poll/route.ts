import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getRechargeStatus, getEngineStatus, getStatistics, getOdometer } from '@/lib/volvo-api';
import { processSnapshot } from '@/lib/charging-detector';
import { processTrip } from '@/lib/trip-detector';
import { arricchisciViaggiRecenti } from '@/lib/accoppiatore';
import { accessTokenValido } from '@/lib/rinnovo-token';
import {
  aggiungiVin,
  elencoVin,
  grantMorto,
  leggiStato,
  leggiToken,
  scriviStato,
  segnaGrantMorto,
  statoCaldoAttivo,
  type StatoCron,
} from '@/lib/stato-caldo';

// Soglie di età minima dell'ultimo giro pieno prima di ripollare Volvo per
// intero. Sotto la soglia risponde la sonda (una chiamata, nessuna scrittura).
//
// Spina inserita e auto ferma a lungo salgono a 40 minuti: sono gli stati in
// cui l'auto passa la notte, e ogni giro pieno sveglia Neon per almeno cinque
// minuti. La sonda gira comunque a ogni chiamata e fa scattare il giro pieno
// appena cambiano livello, carica o spina, quindi l'inizio di una ricarica o
// di un viaggio si vede come prima. 40 sta sotto i 45 di RACCOLTA_FERMA_MIN e
// di RaccoltaFerma.tsx: un'auto ferma non deve sembrare un guasto.
const MIN_AGE_MS = {
  charging: 2 * 60 * 1000,    // ricarica in corso: precisione curva
  moving: 2 * 60 * 1000,      // guida: precisione trip
  plugged: 40 * 60 * 1000,    // spina inserita, non carica: la sonda aspetta l'avvio
  idleRecent: 5 * 60 * 1000,  // fermo da poco
  idleLong: 40 * 60 * 1000,   // fermo da >30min
};
type Modo = keyof typeof MIN_AGE_MS;
const IDLE_LONG_MS = 30 * 60 * 1000;
const MIN_MOVE_KM = 0.2;

type Ultimo = { level: number; isCharging: boolean; isConnected: boolean };
type Cadenza = { ultimo: Ultimo | null; mode: Modo; minAge: number; ageMs: number };

/** La cadenza dallo stato caldo: nessuna query a Neon. */
function cadenzaDaStato(st: StatoCron): Cadenza {
  const ageMs = Date.now() - st.ultimoGiroPieno;
  const wasMoving =
    st.odometer !== null && st.prevOdometer !== null && st.odometer - st.prevOdometer >= MIN_MOVE_KM;
  let mode: Modo = 'idleRecent';
  if (st.isCharging) mode = 'charging';
  else if (wasMoving) mode = 'moving';
  else if (st.isConnected) mode = 'plugged';
  else {
    const fermaDaMs = st.ultimoMovimento ? Date.now() - st.ultimoMovimento : Number.POSITIVE_INFINITY;
    if (fermaDaMs > IDLE_LONG_MS) mode = 'idleLong';
  }
  return { ultimo: st, mode, minAge: MIN_AGE_MS[mode], ageMs };
}

/**
 * La cadenza da Neon, come si è sempre fatto. Serve quando Redis manca o non
 * ha ancora lo stato di questo VIN, e restituisce anche lo stato con cui
 * seminarlo.
 */
async function cadenzaDaNeon(userId: string): Promise<Cadenza & { seme: StatoCron | null }> {
  // Solo campioni del cron: quelli della dashboard li scrive chi sta
  // guardando, e azzererebbero quest'orologio — con la PWA aperta il cron
  // salterebbe ogni giro, e un guasto al refresh resterebbe invisibile
  // proprio mentre qualcuno è lì a poterlo vedere. È successo: due ore e
  // mezza di refresh falliti mascherate da "skipped" a ogni apertura.
  const last2 = await prisma.batterySnapshot.findMany({
    where: { userId, odometer: { not: null }, source: 'cron' },
    orderBy: { createdAt: 'desc' },
    take: 2,
  });
  const lastSnap = last2[0];
  if (!lastSnap) {
    return { ultimo: null, mode: 'idleRecent', minAge: 0, ageMs: Number.POSITIVE_INFINITY, seme: null };
  }
  // Quanto è ferma l'auto va misurato sull'odometro, non sull'età
  // dell'ultimo snapshot: quella resta sempre sotto idleRecent perché
  // è il polling stesso a tenerla bassa, e idleLong non scatterebbe mai.
  const lastMove =
    lastSnap.odometer !== null
      ? await prisma.batterySnapshot.findFirst({
          where: { userId, odometer: { not: null, lt: lastSnap.odometer } },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        })
      : null;
  const seme: StatoCron = {
    level: lastSnap.level,
    isCharging: lastSnap.isCharging,
    isConnected: lastSnap.isConnected,
    odometer: lastSnap.odometer,
    prevOdometer: last2[1]?.odometer ?? null,
    ultimoGiroPieno: lastSnap.createdAt.getTime(),
    ultimoMovimento: lastMove ? lastMove.createdAt.getTime() : null,
  };
  return { ...cadenzaDaStato(seme), seme };
}

/** Lo stato dopo un giro pieno: quello che la sonda confronterà la prossima volta. */
function statoDopoGiro(
  prima: StatoCron | null,
  battery: Ultimo,
  odometer: number | null
): StatoCron {
  const adesso = Date.now();
  const odoPrima = prima?.odometer ?? null;
  const salito = odometer !== null && odoPrima !== null && odometer > odoPrima;
  return {
    level: battery.level,
    isCharging: battery.isCharging,
    isConnected: battery.isConnected,
    odometer: odometer ?? odoPrima,
    prevOdometer: odometer !== null ? odoPrima : (prima?.prevOdometer ?? null),
    ultimoGiroPieno: adesso,
    ultimoMovimento: salito ? adesso : (prima?.ultimoMovimento ?? null),
  };
}

/**
 * Il rinnovo passa dall'unico rinnovatore (src/lib/rinnovo-token.ts): la
 * pretesa atomica sulla riga fa sì che cron, telefono e PC non spendano mai
 * lo stesso refresh token in due. Qui resta solo la traduzione dell'esito.
 */
async function rinnovaToken(
  session: { userId: string }
): Promise<{ accessToken: string } | { accessToken: null; permanente: boolean }> {
  const esito = await accessTokenValido(session.userId);
  return esito.ok ? { accessToken: esito.accessToken } : { accessToken: null, permanente: esito.permanente };
}

export async function GET(request: Request) {
  const authHeader = request.headers.get('authorization');
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ message: 'Non autorizzato' }, { status: 401 });
  }

  try {
  // Con lo stato caldo il giro tipico non tocca Neon: niente sveglia
  // preventiva, il database si connette da sé solo se serve un giro pieno.
  let caldo = statoCaldoAttivo();
  let sessions: { userId: string }[] = [];
  if (caldo) {
    try {
      let vin = await elencoVin();
      if (vin.length === 0) {
        // Prima chiamata dopo l'attivazione: l'elenco si semina da Neon una volta
        vin = (await prisma.userSession.findMany({ select: { userId: true } })).map(r => r.userId);
        await aggiungiVin(...vin);
      }
      sessions = vin.map(userId => ({ userId }));
    } catch (err) {
      console.error('Cron: Redis non disponibile, giro su Neon:', err);
      caldo = false;
    }
  }

  if (!caldo) {
  // Sveglia Neon con retry progressivo. Sta dentro il try: anche un $connect
  // che lancia deve uscire come 200 in allarme, non come 500 di Vercel.
  await prisma.$connect();
    let connected = false;
    for (let i = 0; i < 3; i++) {
      try {
        await prisma.$executeRaw`SELECT 1`;
        connected = true;
        break;
      } catch {
        console.log(`Neon ping tentativo ${i + 1} fallito, attendo...`);
        await new Promise(resolve => setTimeout(resolve, 3000 * (i + 1)));
      }
    }

    if (!connected) {
      // Un intoppo del database non deve spegnere lo scheduler: qui c'era un
      // 503, ed è lo stesso meccanismo dei due blackout — cron-job.org legge i
      // 5xx come "endpoint rotto" e si disabilita da solo. Il guasto viaggia
      // nel corpo come tutti gli altri, e ad allarmare pensano il workflow
      // GitHub e la dashboard.
      console.error('Cron: Neon non raggiungibile dopo 3 tentativi');
      return NextResponse.json({
        healthy: false,
        alert: 'db_irraggiungibile',
        processed: 0,
        failed: 0,
        lastDataMinutesAgo: null,
        results: [],
        timestamp: new Date().toISOString(),
      });
    }
    sessions = await prisma.userSession.findMany();
  }
  const results = [];
  // L'ultimo giro pieno di ogni VIN, per la salute della raccolta senza query
  const ultimiGiri: number[] = [];

  for (const session of sessions) {
    try {
      // Adaptive polling: decide la cadenza dallo stato precedente. Dallo
      // stato caldo se c'è, altrimenti da Neon (che poi lo semina).
      const statoPrima = caldo ? await leggiStato(session.userId).catch(() => null) : null;
      const daNeon = statoPrima ? null : await cadenzaDaNeon(session.userId);
      const base: StatoCron | null = statoPrima ?? daNeon?.seme ?? null;
      const { ultimo: lastSnap, mode, minAge, ageMs } = statoPrima
        ? cadenzaDaStato(statoPrima)
        : daNeon!;
      if (caldo && !statoPrima) {
        // Si semina sempre, anche un VIN senza snapshot del cron: altrimenti
        // ogni chiamata ripeterebbe le query e Neon non dormirebbe mai. Il
        // segnaposto ha un giro pieno all'epoca zero, quindi forza un giro
        // pieno al primo token valido e non fa mai rispondere la sonda.
        await scriviStato(
          session.userId,
          daNeon?.seme ?? {
            level: -1,
            isCharging: false,
            isConnected: false,
            odometer: null,
            prevOdometer: null,
            ultimoGiroPieno: 0,
            ultimoMovimento: null,
          }
        ).catch(() => undefined);
      }

      // Il token si rinnova attraverso rinnovaToken, che conosce la corsa fra
      // i due scheduler. null significa refresh davvero fallito.
      // Un grant già dichiarato morto non si ritenta a ogni giro: resta un
      // fallimento a tutti gli effetti (conta per l'allarme), ma senza
      // chiamare l'IdP finché il segno non scade o un login lo cancella.
      if (caldo && (await grantMorto(session.userId).catch(() => false))) {
        results.push({ userId: session.userId, status: 'refresh_failed', grant: 'morto' });
        continue;
      }
      const token = await rinnovaToken(session);
      if (token.accessToken === null) {
        if (caldo && token.permanente) {
          await segnaGrantMorto(session.userId).catch(() => undefined);
        }
        results.push({ userId: session.userId, status: 'refresh_failed' });
        continue;
      }
      const accessToken = token.accessToken;

      // LA SONDA LEGGERA. Dove prima si saltava a scatola chiusa, ora si spende
      // UNA sola chiamata per chiedere se è cambiato qualcosa.
      //
      // Il salto cieco costava caro proprio quando serviva precisione: ad auto
      // ferma il timer va a quindici minuti, quindi l'INIZIO di qualunque cosa
      // — una partenza, una spina inserita, una ricarica — veniva scoperto con
      // un quarto d'ora di ritardo. Il 27 agosto è costato l'avvio di una DC:
      // alle 17:02 l'auto era ferma al 37%, il giro dopo è arrivato alle 17:12
      // e l'ha trovata già al 48% e in carica. Undici punti persi, su una
      // ricarica che in tutto ne ha fatti 42.
      //
      // Lo stato di ricarica è una chiamata sola e porta i tre segnali che
      // contano (livello, in carica, spina). Se non è cambiato niente si esce
      // come prima; se è cambiato si prosegue col giro pieno SENZA aspettare
      // il timer, e la lettura appena fatta viene riusata invece di rifarla.
      let sonda: Awaited<ReturnType<typeof getRechargeStatus>> | null = null;
      if (lastSnap && ageMs < minAge) {
        sonda = await getRechargeStatus(accessToken, session.userId);
        const cambiato =
          sonda.level !== lastSnap.level ||
          sonda.isCharging !== lastSnap.isCharging ||
          sonda.isConnected !== lastSnap.isConnected;
        if (!cambiato) {
          console.log(`Sonda userId ${session.userId}: nulla di nuovo (mode=${mode}, ageMs=${ageMs})`);
          results.push({ userId: session.userId, status: 'sonda', mode });
          if (base) ultimiGiri.push(base.ultimoGiroPieno);
          continue;
        }
        console.log(
          `Sonda userId ${session.userId}: CAMBIATO (${lastSnap.level}%→${sonda.level}%, ` +
            `carica ${lastSnap.isCharging}→${sonda.isCharging}, spina ${lastSnap.isConnected}→${sonda.isConnected}) — giro pieno subito`
        );
      }

      // Recupera tutti i dati in parallelo. L'odometro fallisce a null, non a 0:
      // uno 0 finirebbe in DB indistinguibile da una lettura vera e il trip
      // detector lo leggerebbe come un salto di decine di migliaia di km.
      const [battery, isDriving, stats, odometer] = await Promise.all([
        sonda ?? getRechargeStatus(accessToken, session.userId),
        getEngineStatus(accessToken, session.userId).catch(() => false),
        getStatistics(accessToken, session.userId).catch(() => null),
        getOdometer(accessToken, session.userId).catch(() => null),
      ]);
      console.log(`userId: ${session.userId}, isDriving: ${isDriving}, odometer: ${odometer}, battery: ${battery.level}`);

      // Processa snapshot ricarica
      await processSnapshot(battery, session.userId, odometer ?? undefined, 'cron');

      ultimiGiri.push(Date.now());
      if (caldo) {
        await scriviStato(session.userId, statoDopoGiro(base, battery, odometer)).catch(err =>
          console.error('Cron: stato caldo non salvato:', err)
        );
        // Neon è già sveglio per lo snapshot: è il momento di allineare la
        // copia di riserva dei token, che il rinnovatore su Redis non tocca.
        const t = await leggiToken(session.userId).catch(() => null);
        if (t) {
          await prisma.userSession
            .update({ where: { userId: session.userId }, data: { ...t, lastSeen: new Date() } })
            .catch(err => console.error('Cron: copia token su Neon non riuscita:', err));
        }
      }

      // Senza odometro non si può calcolare nessun delta: saltare è l'unica
      // opzione corretta, il ciclo successivo riprende con un dato valido.
      if (odometer === null) {
        console.log(`Odometro non disponibile per userId ${session.userId}: processTrip saltato`);
        results.push({ userId: session.userId, status: 'ok', odometer: 'unavailable' });
        continue;
      }

      // Processa viaggio. Se le statistiche mancano si passa null: i campi che
      // ne dipendono restano vuoti invece di poggiare su un valore inventato.
      await processTrip({
        battery: battery.level,
        odometer,
        avgConsumption: stats?.avgConsumptionKwh ?? null,
        volvoTripMeterAuto: stats?.tripMeter2Km ?? null,
      }, session.userId).catch(err => console.error('Errore processTrip:', err));

      // Se processTrip ha appena chiuso un viaggio, i campioni OBD della guida
      // sono in tabella da prima che il viaggio esistesse: l'aggancio parte da
      // qui. Fa qualcosa solo per i viaggi recenti senza arricchimento.
      await arricchisciViaggiRecenti(session.userId).catch(err =>
        console.error('Accoppiatore su cron:', err)
      );

      results.push({ userId: session.userId, status: 'ok' });
    } catch (error) {
      console.error(`Errore cron per userId ${session.userId}:`, error);
      results.push({ userId: session.userId, status: 'error' });
    }
  }

  // Lo stato HTTP dice se la richiesta è stata gestita, NON se i dati sono sani.
  // Confondere le due cose ha ucciso lo scheduler due volte.
  //
  // La seconda è istruttiva: il refresh del token Volvo è fallito, la raccolta
  // era ferma da 97 minuti, questo endpoint ha risposto 503 — e cron-job.org,
  // che legge 503 come "endpoint rotto", ha disabilitato il job. Un intoppo di
  // autenticazione che si sarebbe risolto da solo al login successivo è
  // diventato un blackout di diciassette ore. La prima volta avevo alzato la
  // soglia; non serviva a niente, perché il problema non era quando segnalare
  // ma a chi, e attraverso cosa.
  //
  // Da qui in poi la risposta è sempre 200 se la richiesta è autenticata e
  // gestita. La salute viaggia nel corpo, in `healthy` e `alert`, e ad allarmare
  // pensa chi può farlo senza spegnersi: il workflow GitHub, che fallisce il
  // passo e manda una email ma resta pianificato, e l'avviso in dashboard.
  const failed = results.filter(r => r.status === 'error' || r.status === 'refresh_failed');

  // Solo i campioni scritti dal cron: quelli con source 'dashboard' li produce
  // chi sta guardando, e contarli qui maschererebbe proprio il guasto da
  // segnalare — con la PWA aperta su un tab, l'allarme non partirebbe mai.
  // Stessa scelta, e stessa ragione, di RaccoltaFerma.tsx.
  // Con lo stato caldo l'età dell'ultimo dato è già in mano, senza query; il
  // percorso su Neon resta per quando Redis manca.
  let ultimoCronMs: number | null =
    caldo && ultimiGiri.length > 0 ? Math.max(...ultimiGiri) : null;
  if (ultimoCronMs === null) {
    const ultimoSnapshot = await prisma.batterySnapshot.findFirst({
      where: { source: 'cron' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    ultimoCronMs = ultimoSnapshot ? ultimoSnapshot.createdAt.getTime() : null;
  }
  const fermoDaMin = ultimoCronMs !== null
    ? Math.round((Date.now() - ultimoCronMs) / 60000)
    : Infinity;

  // La soglia deve stare sopra l'intervallo più lungo del polling adattivo,
  // altrimenti un'auto ferma da giorni verrebbe scambiata per un guasto.
  const RACCOLTA_FERMA_MIN = 45;

  // Nessuna sessione da processare è un problema di configurazione, non un
  // intoppo: lì l'allarme è immediato, perché non si risolve da sé.
  const nessunaSessione = results.length === 0;
  const guastoPersistente = failed.length > 0 && fermoDaMin > RACCOLTA_FERMA_MIN;
  const allarme = nessunaSessione
    ? 'nessuna_sessione'
    : guastoPersistente
      ? 'raccolta_ferma'
      : null;

  if (failed.length > 0) {
    console.error(
      `Cron: ${failed.length} sessioni fallite su ${results.length}, ` +
        `ultimo dato ${fermoDaMin} min fa, allarme=${allarme ?? 'no'}`
    );
  }

  // Sempre 200: vedi sopra. Chi legge questo corpo sa cosa fare dell'allarme,
  // uno scheduler che vede un 5xx sa solo smettere di chiamare.
  return NextResponse.json({
    healthy: allarme === null,
    alert: allarme,
    processed: results.length,
    failed: failed.length,
    lastDataMinutesAgo: fermoDaMin === Infinity ? null : fermoDaMin,
    results,
    timestamp: new Date().toISOString(),
  });
  } catch (error) {
    // Senza questo catch un errore Prisma a metà handler uscirebbe come 500 di
    // Vercel: per lo scheduler è indistinguibile dal 503 che lo faceva
    // disabilitare. Autenticato e gestito significa 200, sempre.
    console.error('Cron: errore non gestito:', error);
    return NextResponse.json({
      healthy: false,
      alert: 'errore_interno',
      processed: 0,
      failed: 0,
      lastDataMinutesAgo: null,
      results: [],
      timestamp: new Date().toISOString(),
    });
  } finally {
    await prisma.$disconnect();
  }
}