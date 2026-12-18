import { VOLVO_ID_TOKEN, volvoIdBasicAuth } from '@/lib/volvo-id';

export async function POST(request: Request) {
  const body = await request.text();
  
  const response = await fetch(VOLVO_ID_TOKEN, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': volvoIdBasicAuth(),
    },
    body,
  });

  const data = await response.json();
  return Response.json(data, { status: response.status });
}