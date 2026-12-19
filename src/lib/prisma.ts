import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

/**
 * L'indirizzo del pooler di Supabase pronto per Prisma.
 *
 * In transaction mode (porta 6543) Prisma deve sapere che dietro c'è
 * PgBouncer, altrimenti usa prepared statement che il pooler non regge e le
 * query falliscono a caso con "prepared statement already exists". Il
 * pannello di Supabase dà la stringa senza il parametro: qui lo si aggiunge,
 * così incollarla così com'è su Vercel basta. connection_limit=1 perché ogni
 * funzione serverless è un processo a sé, e il pooler fa già da coda.
 */
export function urlPerPooler(grezzo: string | undefined): string | undefined {
  if (!grezzo) return grezzo;
  let url: URL;
  try {
    url = new URL(grezzo);
  } catch {
    return grezzo;
  }
  if (url.port !== '6543') return grezzo;
  if (!url.searchParams.has('pgbouncer')) url.searchParams.set('pgbouncer', 'true');
  if (!url.searchParams.has('connection_limit')) url.searchParams.set('connection_limit', '1');
  return url.toString();
}

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    datasourceUrl: urlPerPooler(process.env.SUPABASE_DATABASE_URL),
    log: process.env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
  });

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;
