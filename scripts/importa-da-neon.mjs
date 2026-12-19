#!/usr/bin/env node
/**
 * Copia lo storico dal vecchio database Neon a Supabase.
 *
 * Il passaggio a Supabase (19/12/2026) è partito da un database vuoto perché
 * Neon era fermo per la quota fino al 1° gennaio. Quando Neon torna, questo
 * script porta su tutto quello che c'era. Si può rilanciare quante volte si
 * vuole: le righe già presenti non si toccano, tranne le eccezioni sotto.
 *
 *   NEON_URL=postgres://...neon.tech/...  SUPABASE_URL=postgres://...:5432/... \
 *     node scripts/importa-da-neon.mjs [--prova]
 *
 * NEON_URL: la connessione diretta di Neon (DATABASE_URL_UNPOOLED su Vercel).
 * SUPABASE_URL: il pooler in session mode (SUPABASE_DIRECT_URL su Vercel).
 * --prova conta le righe da copiare senza scrivere nulla.
 *
 * Regole per le righe che esistono già da entrambe le parti:
 * - Settings: vince Neon. Su Supabase c'è al più la riga coi valori di
 *   partenza, mentre su Neon c'è la capacità calibrata in mesi di misure.
 * - UserSession: vince Supabase. I token lì sono quelli vivi; quelli di Neon
 *   hanno settimane e il refresh token è già stato consumato.
 * - Tutto il resto: si aggiunge ciò che manca (stessa chiave = stessa riga).
 */
import { Prisma, PrismaClient } from '@prisma/client';

const NEON_URL = process.env.NEON_URL;
const SUPABASE_URL = process.env.SUPABASE_URL;
const PROVA = process.argv.includes('--prova');
const LOTTO = 1000;

if (!NEON_URL || !SUPABASE_URL) {
  console.error('Servono NEON_URL e SUPABASE_URL.');
  process.exit(1);
}

const neon = new PrismaClient({ datasourceUrl: NEON_URL });
const supabase = new PrismaClient({ datasourceUrl: SUPABASE_URL });

// Le tabelle non hanno chiavi esterne fra loro: l'ordine non conta.
const SEMPLICI = [
  'batterySnapshot',
  'chargingSession',
  'trip',
  'tripEnrichment',
  'obdDevice',
  'obdSession',
  'obdSample',
  'ponteSessione',
];

// Prisma non accetta null in un campo Json in scrittura: vuole DbNull.
const CAMPI_JSON = ['didRaw', 'gaps', 'claims'];
const perScrittura = riga => {
  const copia = { ...riga };
  for (const campo of CAMPI_JSON) if (copia[campo] === null) copia[campo] = Prisma.DbNull;
  return copia;
};

async function copiaAggiungendo(modello) {
  const chiave = modello === 'ponteSessione' ? 'codice' : 'id';
  let dopo;
  let lette = 0;
  let scritte = 0;
  for (;;) {
    const righe = await neon[modello].findMany({
      take: LOTTO,
      orderBy: { [chiave]: 'asc' },
      ...(dopo ? { cursor: { [chiave]: dopo }, skip: 1 } : {}),
    });
    if (righe.length === 0) break;
    lette += righe.length;
    if (!PROVA) {
      const { count } = await supabase[modello].createMany({
        data: righe.map(perScrittura),
        skipDuplicates: true,
      });
      scritte += count;
    }
    dopo = righe[righe.length - 1][chiave];
    process.stdout.write(`\r${modello}: ${lette} lette, ${scritte} nuove`);
  }
  process.stdout.write(`\r${modello}: ${lette} lette, ${scritte} nuove\n`);
}

async function copiaSettings() {
  const righe = await neon.settings.findMany();
  if (!PROVA) {
    for (const { id, userId, ...resto } of righe) {
      // userId è unico: una riga di partenza creata su Supabase con un altro
      // id va sostituita, non affiancata.
      await supabase.$transaction([
        supabase.settings.deleteMany({ where: { userId, NOT: { id } } }),
        supabase.settings.upsert({
          where: { id },
          create: { id, userId, ...resto },
          update: { userId, ...resto },
        }),
      ]);
    }
  }
  console.log(`settings: ${righe.length} da Neon${PROVA ? '' : ', sovrascritte'}`);
}

async function copiaUserSession() {
  const righe = await neon.userSession.findMany();
  let nuove = 0;
  if (!PROVA) {
    const presenti = new Set(
      (await supabase.userSession.findMany({ select: { userId: true } })).map(r => r.userId)
    );
    const daCopiare = righe.filter(r => !presenti.has(r.userId));
    ({ count: nuove } = await supabase.userSession.createMany({ data: daCopiare, skipDuplicates: true }));
  }
  console.log(`userSession: ${righe.length} su Neon, ${nuove} nuove (quelle già su Supabase restano)`);
}

try {
  if (PROVA) console.log('Prova: nessuna scrittura.');
  for (const modello of SEMPLICI) await copiaAggiungendo(modello);
  await copiaSettings();
  await copiaUserSession();
  console.log('Fatto.');
} catch (err) {
  console.error('\nImport interrotto:', err);
  process.exitCode = 1;
} finally {
  await neon.$disconnect();
  await supabase.$disconnect();
}
