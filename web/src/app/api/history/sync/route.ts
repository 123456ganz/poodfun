import { NextResponse } from 'next/server';
import { isAddress, type Address } from 'viem';
import { getD1Database } from '@/lib/d1';
import { syncAllHistoryToD1, syncPoolHistoryToD1, syncZkPoolToD1 } from '@/lib/d1Indexer';

export async function POST(request: Request) {
  try {
    const db = await getD1Database();
    if (!db) {
      return NextResponse.json({ persisted: false, skipped: true });
    }

    let body: { pool?: string; scope?: 'all' | 'pool' | 'zk'; force?: boolean } = {};
    try {
      body = (await request.json()) as typeof body;
    } catch {
      // empty body -> full sync
    }

    if (body.pool && isAddress(body.pool)) {
      const [poolRes, zkRes] = await Promise.all([
        syncPoolHistoryToD1(db, body.pool as Address, { force: true, syncHolders: true }),
        syncZkPoolToD1(db, { force: true }),
      ]);
      return NextResponse.json({ persisted: true, pool: poolRes, zk: zkRes });
    }

    if (body.scope === 'zk') {
      const zkRes = await syncZkPoolToD1(db, { force: true });
      return NextResponse.json({ persisted: true, zk: zkRes });
    }

    const res = await syncAllHistoryToD1(db, { force: Boolean(body.force) });
    return NextResponse.json({ persisted: true, ...res });
  } catch (err) {
    return NextResponse.json(
      { persisted: false, error: err instanceof Error ? err.message : 'Sync failed' },
      { status: 500 }
    );
  }
}
