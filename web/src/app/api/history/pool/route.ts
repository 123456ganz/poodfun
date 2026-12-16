import { NextResponse } from 'next/server';
import { isAddress, type Address } from 'viem';
import { getD1Database } from '@/lib/d1';
import { readPoolHistoryFromD1, syncPoolHistoryToD1 } from '@/lib/d1Indexer';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const pool = url.searchParams.get('pool') ?? '';
    const force = url.searchParams.get('force') === '1';

    if (!isAddress(pool)) {
      return NextResponse.json({ persisted: false, error: 'Invalid pool address' }, { status: 400 });
    }

    const db = await getD1Database();
    if (!db) {
      return NextResponse.json({ persisted: false, swaps: [], candles: null, holders: [] });
    }

    // Incremental catch-up (throttled internally to 12s unless force=1 or first-time cold pool)
    await syncPoolHistoryToD1(db, pool as Address, { force }).catch(() => {});
    const data = await readPoolHistoryFromD1(db, pool, 300);

    return NextResponse.json(
      {
        persisted: true,
        ...data,
      },
      {
        headers: {
          'Cache-Control': 'public, max-age=3, stale-while-revalidate=10',
        },
      }
    );
  } catch (err) {
    return NextResponse.json(
      { persisted: false, error: err instanceof Error ? err.message : 'D1 read failed' },
      { status: 500 }
    );
  }
}
