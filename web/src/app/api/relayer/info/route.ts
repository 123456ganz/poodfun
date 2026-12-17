import { NextResponse } from 'next/server';
import { getRelayerStatus } from '@/lib/relayerServer';

export async function GET() {
  try {
    const status = await getRelayerStatus();
    return NextResponse.json(status, {
      headers: { 'Cache-Control': 'public, max-age=15' },
    });
  } catch (err) {
    return NextResponse.json(
      {
        enabled: false,
        relayerAddress: null,
        balanceTbnb: '0',
        feeBps: 50,
        maxFeeBps: 100,
        error: err instanceof Error ? err.message : 'Relayer unavailable',
      },
      { status: 200 }
    );
  }
}
