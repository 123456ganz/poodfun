import handler from 'vinext/server/fetch-handler';
import { syncAllHistoryToD1 } from '../src/lib/d1Indexer';
import type { D1DatabaseLike } from '../src/lib/d1';

interface PoodfunWorkerEnv {
  DB?: D1DatabaseLike;
  [key: string]: unknown;
}

interface WorkerCtxLike {
  waitUntil(promise: Promise<unknown>): void;
}

const workerEntry = {
  async fetch(request: Request, env: PoodfunWorkerEnv, ctx: WorkerCtxLike): Promise<Response> {
    return (handler as { fetch: (r: Request, e: PoodfunWorkerEnv, c: WorkerCtxLike) => Promise<Response> }).fetch(
      request,
      env,
      ctx
    );
  },

  async scheduled(_controller: unknown, env: PoodfunWorkerEnv, ctx: WorkerCtxLike): Promise<void> {
    if (!env.DB) return;
    ctx.waitUntil(
      syncAllHistoryToD1(env.DB, { force: true }).catch((err) => {
        console.error('[poodfun-cron] D1 sync error:', err);
      })
    );
  },
};

export default workerEntry;
