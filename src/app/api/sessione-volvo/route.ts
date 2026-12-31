import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { leggiSessioneBreve, leggiToken, statoCaldoAttivo } from '@/lib/stato-caldo';
import { VOLVO_ID_LOGOUT, volvoIdBasicAuth } from '@/lib/volvo-id';

const nonAutorizzato = () => NextResponse.json({ message: 'Non autorizzato' }, { status: 401 });

/** Se la sessione Volvo è di quelle che muoiono in poche ore; null = non si sa. */
export async function GET() {
  const session = await auth();
  if (!session?.accessToken) return nonAutorizzato();
  const vin = (session as { vin?: string | null }).vin;
  const breve =
    vin && statoCaldoAttivo()
      ? await leggiSessioneBreve(vin).catch(err => {
          console.error('Sessione Volvo:', err);
          return null;
        })
      : null;
  return NextResponse.json({ breve });
}

/**
 * Chiude la sessione su Volvo ID, prima di un nuovo accesso.
 *
 * Finché è viva, il login riusa quella che c'è senza mostrare la pagina con
 * «Ricordami», e la nuova sessione eredita la scadenza breve della vecchia.
 */
export async function DELETE() {
  const session = await auth();
  if (!session?.accessToken) return nonAutorizzato();
  const { vin, refreshToken: diSessione } = session as {
    vin?: string | null;
    refreshToken?: string;
  };
  // Il refresh token ruota a ogni rinnovo: quello fresco sta su Redis, non nel cookie
  const caldi = vin && statoCaldoAttivo() ? await leggiToken(vin).catch(() => null) : null;
  const refreshToken = caldi?.refreshToken ?? diSessione;
  if (!refreshToken) return NextResponse.json({ chiusa: false });

  try {
    const risposta = await fetch(VOLVO_ID_LOGOUT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Authorization': volvoIdBasicAuth(),
      },
      body: new URLSearchParams({ refresh_token: refreshToken }),
    });
    if (!risposta.ok) console.error(`Uscita da Volvo ID: HTTP ${risposta.status}`);
    return NextResponse.json({ chiusa: risposta.ok });
  } catch (err) {
    console.error('Uscita da Volvo ID: errore di rete:', err);
    return NextResponse.json({ chiusa: false });
  }
}
