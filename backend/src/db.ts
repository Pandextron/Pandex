import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

/** Big integers are stored as decimal TEXT; derived floats (price, mcap) as REAL for sorting/charts. */
const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS tokens (
  address        TEXT PRIMARY KEY,
  creator        TEXT NOT NULL,
  name           TEXT NOT NULL,
  symbol         TEXT NOT NULL,
  metadata_hash  TEXT NOT NULL,
  created_block  INTEGER NOT NULL,
  created_at     INTEGER NOT NULL,
  create_tx      TEXT NOT NULL,
  v_trx          TEXT NOT NULL,
  v_token        TEXT NOT NULL,
  sold           TEXT NOT NULL DEFAULT '0',
  real_trx       TEXT NOT NULL DEFAULT '0',
  price_trx      REAL NOT NULL DEFAULT 0,
  mcap_trx       REAL NOT NULL DEFAULT 0,
  progress       REAL NOT NULL DEFAULT 0,
  volume_trx     REAL NOT NULL DEFAULT 0,
  trades         INTEGER NOT NULL DEFAULT 0,
  last_trade_at  INTEGER,
  complete       INTEGER NOT NULL DEFAULT 0,
  migrated       INTEGER NOT NULL DEFAULT 0,
  pool           TEXT,
  fee_config     TEXT,
  burned         TEXT NOT NULL DEFAULT '0',
  creator_fees_paid_trx REAL NOT NULL DEFAULT 0,
  holder_bps     INTEGER NOT NULL DEFAULT 0,
  reward_token   TEXT,
  min_holder_balance TEXT,
  rewards_funded_trx REAL NOT NULL DEFAULT 0,
  fee_admin      TEXT,
  pending_fee_config TEXT,
  manual_burn    INTEGER NOT NULL DEFAULT 0,
  hidden         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS tokens_created ON tokens(created_at DESC);
CREATE INDEX IF NOT EXISTS tokens_mcap ON tokens(mcap_trx DESC);
CREATE INDEX IF NOT EXISTS tokens_last_trade ON tokens(last_trade_at DESC);
CREATE INDEX IF NOT EXISTS tokens_creator ON tokens(creator);

CREATE TABLE IF NOT EXISTS trades (
  tx_id       TEXT NOT NULL,
  log_index   INTEGER NOT NULL,
  token       TEXT NOT NULL REFERENCES tokens(address),
  trader      TEXT NOT NULL,
  is_buy      INTEGER NOT NULL,
  trx_amount  TEXT NOT NULL,
  token_amount TEXT NOT NULL,
  fee         TEXT NOT NULL,
  price_trx   REAL NOT NULL,
  block       INTEGER NOT NULL,
  ts          INTEGER NOT NULL,
  PRIMARY KEY (tx_id, log_index)
);
CREATE INDEX IF NOT EXISTS trades_token_ts ON trades(token, ts DESC);
CREATE INDEX IF NOT EXISTS trades_trader ON trades(trader, ts DESC);

CREATE TABLE IF NOT EXISTS balances (
  token   TEXT NOT NULL REFERENCES tokens(address),
  holder  TEXT NOT NULL,
  amount  TEXT NOT NULL,
  PRIMARY KEY (token, holder)
);

CREATE TABLE IF NOT EXISTS metadata (
  hash        TEXT PRIMARY KEY,
  creator     TEXT NOT NULL,
  doc         TEXT NOT NULL,
  image       TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_nonces (
  nonce       TEXT PRIMARY KEY,
  address     TEXT NOT NULL,
  message     TEXT NOT NULL,
  expires_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS fee_labels (
  token      TEXT NOT NULL,
  address    TEXT NOT NULL,
  label      TEXT NOT NULL,
  set_by     TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (token, address)
);

CREATE TABLE IF NOT EXISTS reports (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  token     TEXT NOT NULL,
  reporter  TEXT NOT NULL,
  reason    TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (token, reporter)
);
`;

export type DB = DatabaseSync;

export function openDb(file: string): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  // Additive migrations for databases created by earlier versions.
  const cols = new Set((db.prepare('PRAGMA table_info(tokens)').all() as { name: string }[]).map((c) => c.name));
  for (const [name, type] of [['completed_at', 'INTEGER'], ['migrated_at', 'INTEGER'], ['fee_admin', 'TEXT'], ['pending_fee_config', 'TEXT'], ['manual_burn', 'INTEGER NOT NULL DEFAULT 0'], ['quote', 'TEXT'], ['price_quote', 'REAL'], ['pool_token0', 'INTEGER']]) {
    if (!cols.has(name)) db.exec(`ALTER TABLE tokens ADD COLUMN ${name} ${type}`);
  }
  // Paired tokens trade in a quote token: keep the TRX value of each trade (and its fee) at trade time.
  const tcols = new Set((db.prepare('PRAGMA table_info(trades)').all() as { name: string }[]).map((c) => c.name));
  for (const name of ['trx_equiv', 'fee_equiv']) if (!tcols.has(name)) db.exec(`ALTER TABLE trades ADD COLUMN ${name} TEXT`);
  db.exec('CREATE INDEX IF NOT EXISTS trades_ts ON trades(ts)');
  return db;
}

export function getMeta(db: DB, k: string): string | undefined {
  const row = db.prepare('SELECT v FROM meta WHERE k = ?').get(k) as { v: string } | undefined;
  return row?.v;
}

export function setMeta(db: DB, k: string, v: string) {
  db.prepare('INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v);
}

/** Run fn inside a transaction (all-or-nothing per indexed block). */
export function tx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
