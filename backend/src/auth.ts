import crypto from 'node:crypto';
import type { DB } from './db.js';
import { verifyMessage } from './chain.js';

/**
 * Sign-in with TRON: the server issues a one-time message containing a random nonce, the wallet
 * signs it (signMessageV2 / TIP-191), the server verifies the recovered address and returns a
 * short-lived HMAC session token. No passwords, no accounts, no custody.
 */
const NONCE_TTL_MS = 5 * 60_000;

export function issueNonce(db: DB, address: string, domain: string) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const issuedAt = new Date().toISOString();
  const message =
    `${domain} wants you to sign in with your TRON account:\n${address}\n\n` +
    `Sign in to Pandex. This request will not trigger a transaction or cost any fees.\n\n` +
    `Nonce: ${nonce}\nIssued At: ${issuedAt}`;
  db.prepare('DELETE FROM auth_nonces WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO auth_nonces(nonce, address, message, expires_at) VALUES (?, ?, ?, ?)').run(nonce, address, message, Date.now() + NONCE_TTL_MS);
  return { nonce, message };
}

export async function verifySignIn(db: DB, node: string, address: string, nonce: string, signature: string): Promise<boolean> {
  const row = db.prepare('SELECT address, message, expires_at FROM auth_nonces WHERE nonce = ?').get(nonce) as
    | { address: string; message: string; expires_at: number }
    | undefined;
  // Single use: delete before verifying so a nonce can never be replayed.
  db.prepare('DELETE FROM auth_nonces WHERE nonce = ?').run(nonce);
  if (!row || row.address !== address || row.expires_at < Date.now()) return false;
  const recovered = await verifyMessage(node, row.message, signature);
  return recovered === address;
}

export function signSession(secret: string, address: string, ttlSec: number): string {
  const payload = Buffer.from(JSON.stringify({ sub: address, exp: Math.floor(Date.now() / 1000) + ttlSec })).toString('base64url');
  const mac = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${mac}`;
}

export function readSession(secret: string, token: string | undefined): string | null {
  if (!token) return null;
  const [payload, mac] = token.split('.');
  if (!payload || !mac) return null;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest();
  const given = Buffer.from(mac, 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const { sub, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (typeof sub !== 'string' || typeof exp !== 'number' || exp < Date.now() / 1000) return null;
    return sub;
  } catch {
    return null;
  }
}
