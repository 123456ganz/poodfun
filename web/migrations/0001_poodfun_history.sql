-- Poodfun v3.1.0 Permanent On-Chain History & Multi-Timeframe OHLCV Candle Database (Cloudflare D1)
-- Strictly public blockchain data ONLY: zero user private keys, secrets, or nullifiers ever touch the backend.

CREATE TABLE IF NOT EXISTS sync_state (
  scope TEXT PRIMARY KEY,
  last_block INTEGER NOT NULL DEFAULT 0,
  last_synced_at INTEGER NOT NULL DEFAULT 0,
  meta TEXT
);

CREATE TABLE IF NOT EXISTS launches (
  launcher TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  pool TEXT NOT NULL,
  vault TEXT NOT NULL,
  creator TEXT NOT NULL,
  name TEXT NOT NULL,
  symbol TEXT NOT NULL,
  meta_raw TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  quote_token TEXT NOT NULL,
  quote_symbol TEXT NOT NULL,
  quote_price_usd REAL NOT NULL DEFAULT 1,
  target_raise_wei TEXT NOT NULL DEFAULT '0',
  open_price_quote REAL NOT NULL DEFAULT 0,
  launched_at INTEGER NOT NULL DEFAULT 0,
  created_block INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_launches_pool ON launches(pool);
CREATE INDEX IF NOT EXISTS idx_launches_token ON launches(token);

CREATE TABLE IF NOT EXISTS swaps (
  id TEXT PRIMARY KEY,               -- lowercase(tx_hash) || ':' || log_index
  pool TEXT NOT NULL,
  launcher TEXT NOT NULL,
  token TEXT NOT NULL,
  symbol TEXT NOT NULL,
  quote_symbol TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  trader TEXT NOT NULL,
  is_buy INTEGER NOT NULL,           -- 1 = buy, 0 = sell
  is_zk INTEGER NOT NULL DEFAULT 0,  -- 1 = Groth16 ZK Shielded Buy, 0 = Standard swap
  quote_delta TEXT NOT NULL,         -- exact wei string
  token_delta TEXT NOT NULL,         -- exact wei string
  tax_quote TEXT NOT NULL,           -- exact wei string
  new_reserve_token TEXT NOT NULL,   -- exact wei string
  new_reserve_quote TEXT NOT NULL,   -- exact wei string
  spot_price REAL NOT NULL,          -- quote per token
  price_usd REAL NOT NULL,
  volume_usd REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_swaps_pool_chrono ON swaps(pool, block_number ASC, log_index ASC);
CREATE INDEX IF NOT EXISTS idx_swaps_pool_ts ON swaps(pool, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_swaps_ts ON swaps(timestamp DESC);

CREATE TABLE IF NOT EXISTS candles (
  pool TEXT NOT NULL,
  timeframe TEXT NOT NULL,           -- '1m' | '5m' | '15m' | '1h' | '4h' | '1D'
  bucket_time INTEGER NOT NULL,      -- unix timestamp (seconds)
  open REAL NOT NULL,
  high REAL NOT NULL,
  low REAL NOT NULL,
  close REAL NOT NULL,
  volume_usd REAL NOT NULL DEFAULT 0,
  volume_quote REAL NOT NULL DEFAULT 0,
  trade_count INTEGER NOT NULL DEFAULT 0,
  buy_dom INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (pool, timeframe, bucket_time)
);

CREATE INDEX IF NOT EXISTS idx_candles_pool_tf_time ON candles(pool, timeframe, bucket_time ASC);

CREATE TABLE IF NOT EXISTS ticker_events (
  id TEXT PRIMARY KEY,               -- tx_hash || ':' || log_index || ':' || kind
  kind TEXT NOT NULL,                -- 'BUY' | 'SELL' | 'ZK_BUY' | 'LAUNCH'
  launcher TEXT NOT NULL,
  symbol TEXT NOT NULL,
  token_image TEXT NOT NULL DEFAULT '',
  quote_symbol TEXT NOT NULL,
  actor TEXT NOT NULL,
  amount_display TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ticker_ts ON ticker_events(timestamp DESC, block_number DESC);

CREATE TABLE IF NOT EXISTS holders (
  token TEXT NOT NULL,
  address TEXT NOT NULL,
  balance_wei TEXT NOT NULL,
  percent REAL NOT NULL,
  tag TEXT NOT NULL,                 -- 'V2_POOL' | 'ZK_POOL' | 'TOKEN_DOCK' | 'CREATOR' | 'VAULT' | 'HOLDER'
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (token, address)
);

CREATE INDEX IF NOT EXISTS idx_holders_token ON holders(token, percent DESC);

CREATE TABLE IF NOT EXISTS zk_leaves (
  zk_pool TEXT NOT NULL,
  leaf_index INTEGER NOT NULL,
  commitment TEXT NOT NULL,          -- decimal uint256 string
  synced_block INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (zk_pool, leaf_index)
);

CREATE TABLE IF NOT EXISTS zk_spent_nullifiers (
  zk_pool TEXT NOT NULL,
  nullifier_hash TEXT NOT NULL,      -- decimal uint256 string
  kind INTEGER NOT NULL DEFAULT 1,   -- 1 = token claim, 2 = reward claim
  tx_hash TEXT NOT NULL,
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  PRIMARY KEY (zk_pool, nullifier_hash)
);

CREATE INDEX IF NOT EXISTS idx_zk_nullifiers_pool ON zk_spent_nullifiers(zk_pool, block_number DESC);
