import { NextResponse } from 'next/server';
import { isAddress, type Address } from 'viem';
import { getD1Database } from '@/lib/d1';
import { readZkStateFromD1, syncZkPoolToD1 } from '@/lib/d1Indexer';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const zkPoolParam = url.searchParams.get('zkPool');
    const force = url.searchParams.get('force') === '1';
    const zkPool = zkPoolParam && isAddress(zkPoolParam) ? (zkPoolParam as Address) : undefined;

    const db = await getD1Database();
    if (!db) {
      return NextResponse.json({ persisted: false, leaves: [], spentNullifiers: [], recentClaims: [], recentLeaves: [] });
    }

    await syncZkPoolToD1(db, { force }).catch(() => {});
    const data = await readZkStateFromD1(db, zkPool);

    return NextResponse.json(
      { persisted: true, ...data },
      {
        headers: {
          'Cache-Control': 'public, max-age=3, stale-while-revalidate=10',
        },
      }
    );
  } catch (err) {
    return NextResponse.json(
      { persisted: false, leaves: [], spentNullifiers: [], error: err instanceof Error ? err.message : 'ZK query failed' },
      { status: 500 }
    );
  }
}
