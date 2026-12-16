export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run(): Promise<{ success: boolean; meta?: Record<string, unknown> }>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean; meta?: Record<string, unknown> }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<Array<{ results?: T[]; success: boolean }>>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

/**
 * Resolves the Cloudflare D1 binding (`env.DB`) when running inside Cloudflare Workers / workerd (`vinext`),
 * and cleanly returns `null` when running in plain local Node.js (`next dev`) so local dev always falls back
 * gracefully to direct BSC Testnet RPC without crashing.
 */
export async function getD1Database(): Promise<D1DatabaseLike | null> {
  try {
    const cf = await import('cloudflare:workers');
    const db = cf?.env?.DB as D1DatabaseLike | undefined;
    if (db && typeof db.prepare === 'function' && typeof db.batch === 'function') {
      return db;
    }
    return null;
  } catch {
    return null;
  }
}
