import { NextResponse } from 'next/server';
import { executeGaslessRelayerClaim, type RelayerClaimRequest } from '@/lib/relayerServer';

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as RelayerClaimRequest;
    if (!body || typeof body !== 'object' || !('kind' in body)) {
      return NextResponse.json({ ok: false, error: 'Invalid relayer claim payload' }, { status: 400 });
    }
    const result = await executeGaslessRelayerClaim(body);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Relayer submission failed';
    return NextResponse.json({ ok: false, error: msg }, { status: 400 });
  }
}
