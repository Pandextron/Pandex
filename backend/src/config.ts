import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(8787),
  HOST: z.string().default('127.0.0.1'),
  /** Full node HTTP API (TronGrid or own node). */
  TRON_NODE: z.string().url().default('http://127.0.0.1:9090'),
  /** Optional TronGrid API key (sent as TRON-PRO-API-KEY). */
  TRONGRID_API_KEY: z.string().optional(),
  LAUNCHPAD_ADDRESS: z.string().regex(/^T[1-9A-HJ-NP-Za-km-z]{33}$/, 'base58 TRON address'),
  /** First block to index (launchpad deployment block). */
  START_BLOCK: z.coerce.number().int().nonnegative().default(0),
  /** Only index blocks the network has solidified (irreversible). */
  INDEX_SOLIDIFIED_ONLY: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  POLL_MS: z.coerce.number().int().min(200).default(1500),
  /** Default: one database per launchpad address, so switching deployments never mixes data. */
  DB_PATH: z.string().optional(),
  UPLOAD_DIR: z.string().default('./data/uploads'),
  /** HMAC secret for session tokens. Must be long and random in production. */
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  SESSION_TTL_SEC: z.coerce.number().int().default(60 * 60 * 24),
  /** Comma-separated list of allowed browser origins. */
  CORS_ORIGINS: z.string().default('http://localhost:5173,https://pandex.meme,https://www.pandex.meme,https://pandextron.github.io'),
  /** ISO country codes blocked at the API (read from a trusted CDN header, e.g. CF-IPCountry). */
  BLOCKED_COUNTRIES: z.string().default('US,GB,CU,IR,KP,SY'),
  COUNTRY_HEADER: z.string().default('cf-ipcountry'),
  /** Optional file with one sanctioned TRON address per line. */
  SANCTIONS_FILE: z.string().optional(),
  /** Trust X-Forwarded-For only behind a known proxy/CDN. */
  TRUST_PROXY: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  TRX_USD: z.coerce.number().positive().default(0.2995),
  /** Team-only stats: /stats and /stats.csv need this key (x-stats-key header or ?key=). Unset = stats are off. */
  STATS_KEY: z.string().min(16, 'STATS_KEY must be at least 16 characters').optional(),
  /** Reward tokens offered in the create form (must also be allowlisted in PandexRewards): SYMBOL:address:decimals,... */
  REWARD_TOKENS: z.string().default(''),
  /** JSON list of reward tokens with names/logos/groups (e.g. ./reward-tokens.mainnet.json); merged with REWARD_TOKENS. */
  REWARD_TOKENS_FILE: z.string().optional(),
  /** Quote tokens new launches may pair with ("SYM:addr:dec,..."); entries with "pair": true in REWARD_TOKENS_FILE count too. */
  PAIR_TOKENS: z.string().default(''),
  // ---- keeper (optional): a hot key that can only trigger distributions, conversions and pool pre-creation
  KEEPER_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
  MIGRATOR_ADDRESS: z.string().optional(),
  /** Public URLs for link previews: where this API is reachable, and the website. */
  PUBLIC_API_URL: z.string().url().default('http://127.0.0.1:8787'),
  SITE_URL: z.string().url().default('https://pandex.meme/'),
  /** PandexZap (pay with USDT). Shown to the site via /config. */
  ZAP_ADDRESS: z.string().optional(),
  REWARDS_VAULT_ADDRESS: z.string().optional(),
  KEEPER_INTERVAL_MS: z.coerce.number().int().min(10_000).default(300_000),
  KEEPER_DISTRIBUTE_MIN_TRX: z.coerce.number().nonnegative().default(20),
  KEEPER_CONVERT_MIN_TRX: z.coerce.number().nonnegative().default(50),
  KEEPER_PRECREATE_PROGRESS: z.coerce.number().min(0).max(1).default(0.8),
  /** How often each token is checked for automatic holder payouts / DEX fee collection. */
  KEEPER_PAYOUT_EVERY_MS: z.coerce.number().int().min(60_000).default(3_600_000),
  KEEPER_COLLECT_EVERY_MS: z.coerce.number().int().min(60_000).default(6 * 3_600_000),
  KEEPER_BURN_MIN_TRX: z.coerce.number().nonnegative().default(5),
  /** Monitoring: alerts go to this Discord/Slack-style webhook (optional; always logged). */
  ALERT_WEBHOOK_URL: z.string().url().optional(),
  MONITOR_ENABLED: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  MONITOR_INTERVAL_MS: z.coerce.number().int().min(15_000).default(60_000),
  MONITOR_MAX_BEHIND: z.coerce.number().int().min(1).default(100),
  MONITOR_KEEPER_MIN_TRX: z.coerce.number().nonnegative().default(50),
});

export type Config = z.infer<typeof schema> & { DB_PATH: string };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error('Invalid configuration:\n' + msg);
  }
  return { ...parsed.data, DB_PATH: parsed.data.DB_PATH ?? `./data/pandex-${parsed.data.LAUNCHPAD_ADDRESS}.db` };
}
