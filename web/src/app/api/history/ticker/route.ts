import { NextResponse } from 'next/server';
import { getD1Database } from '@/lib/d1';
import { readTickerFromD1, syncAllHistoryToD1 } from '@/lib/d1Indexer';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const limitParam = Number(url.searchParams.get('limit') ?? '28');
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.floor(limitParam), 5), 60) : 28;

    const db = await getD1Database();
    if (!db) {
      return NextResponse.json({ persisted: false, items: [] });
    }

    let items = await readTickerFromD1(db, limit);
    if (items.length === 0) {
      await syncAllHistoryToD1(db, { force: true }).catch(() => {});
      items = await readTickerFromD1(db, limit);
    }

    return NextResponse.json(
      { persisted: true, items },
      {
        headers: {
          'Cache-Control': 'public, max-age=5, stale-while-revalidate=15',
        },
      }
    );
  } catch (err) {
    return NextResponse.json(
      { persisted: false, items: [], error: err instanceof Error ? err.message : 'Ticker query failed' },
      { status: 500 }
    );
  }
}
