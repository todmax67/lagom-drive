import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { leggiQuotaNeon } from '@/lib/quota-neon';

/** La quota mensile di Neon per l'avviso in dashboard; null se non configurata. */
export async function GET() {
  const session = await auth();
  if (!session?.accessToken) {
    return NextResponse.json({ message: 'Non autorizzato' }, { status: 401 });
  }
  const quota = await leggiQuotaNeon().catch(err => {
    console.error('Quota Neon:', err);
    return null;
  });
  return NextResponse.json({ quota });
}
