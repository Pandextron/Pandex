import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { DB } from './db.js';
import { keccakUtf8 } from './chain.js';

export const MAX_IMAGE_BYTES = 1_000_000;

/** Detect image type from magic bytes; never trust the client's content-type or filename. */
export function sniffImage(buf: Buffer): { ext: string; mime: string } | null {
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: 'png', mime: 'image/png' };
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf.length > 12 && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  if (buf.length > 6 && (buf.subarray(0, 6).toString() === 'GIF87a' || buf.subarray(0, 6).toString() === 'GIF89a')) return { ext: 'gif', mime: 'image/gif' };
  return null; // SVG deliberately rejected (can carry scripts)
}

const httpsUrl = (hosts?: string[]) =>
  z
    .string()
    .max(200)
    .url()
    .refine((u) => {
      try {
        const url = new URL(u);
        if (url.protocol !== 'https:') return false;
        return !hosts || hosts.some((h) => url.hostname === h || url.hostname.endsWith('.' + h));
      } catch {
        return false;
      }
    }, 'must be an https URL' + (hosts ? ` on ${hosts.join(', ')}` : ''));

/**
 * Promise language is not allowed in token names or descriptions (Terms §4, §7): rewards are discretionary and
 * must never be presented as income or returns.
 */
export const PROMISE_PATTERN =
  /\b(dividends?|passive[\s-]*income|apy|apr|guarantee[ds]?|guaranteed|yield(?:s|ing)?|profit[\s-]*shar\w*|revenue[\s-]*shar\w*|returns?\s+on\s+investment|roi|risk[\s-]*free|\d+\s*x\s+guaranteed)\b/i;
const noPromises = (label: string) => (v: string) => !PROMISE_PATTERN.test(v) || `${label} must not promise income, yield or returns`;

export const metadataFields = z.object({
  name: z.string().trim().min(1).max(32),
  symbol: z.string().trim().min(1).max(10).regex(/^[A-Za-z0-9$._-]+$/, 'letters, digits, $ . _ - only'),
  description: z.string().trim().max(500).default(''),
  website: httpsUrl().optional().or(z.literal('').transform(() => undefined)),
  twitter: httpsUrl(['x.com', 'twitter.com']).optional().or(z.literal('').transform(() => undefined)),
  telegram: httpsUrl(['t.me']).optional().or(z.literal('').transform(() => undefined)),
}).superRefine((v, ctx) => {
  for (const key of ['name', 'symbol', 'description'] as const) {
    const msg = noPromises(key)(v[key] ?? '');
    if (msg !== true) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: msg });
  }
});
export type MetadataFields = z.infer<typeof metadataFields>;

/**
 * Canonical metadata document. Its keccak256 is passed to createToken() on-chain, so the
 * token's image/links/description can never be swapped later: anyone can re-hash and compare.
 */
export function buildDoc(fields: MetadataFields, creator: string, imageSha256: string, imageExt: string) {
  const doc = {
    v: 1,
    name: fields.name,
    symbol: fields.symbol,
    description: fields.description ?? '',
    image: `sha256:${imageSha256}.${imageExt}`,
    links: { website: fields.website ?? null, twitter: fields.twitter ?? null, telegram: fields.telegram ?? null },
    creator,
  };
  const json = JSON.stringify(doc); // fixed key order above = canonical form
  return { doc, json, hash: keccakUtf8(json).toLowerCase() };
}

export function saveMetadata(db: DB, uploadDir: string, creator: string, fields: MetadataFields, image: Buffer) {
  const kind = sniffImage(image);
  if (!kind) throw new HttpError(400, 'image must be PNG, JPEG, WEBP or GIF');
  if (image.length > MAX_IMAGE_BYTES) throw new HttpError(413, 'image too large (max 1 MB)');
  const sha = crypto.createHash('sha256').update(image).digest('hex');
  fs.mkdirSync(uploadDir, { recursive: true });
  const file = path.join(uploadDir, `${sha}.${kind.ext}`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, image, { flag: 'wx' });
  const { doc, json, hash } = buildDoc(fields, creator, sha, kind.ext);
  db.prepare('INSERT OR IGNORE INTO metadata(hash, creator, doc, image, created_at) VALUES (?, ?, ?, ?, ?)').run(hash, creator, json, `${sha}.${kind.ext}`, Date.now());
  return { hash, doc };
}

/** Metadata for a token, only if the on-chain hash matches AND the doc names the same creator. */
export function metadataForToken(db: DB, metadataHash: string, creator: string) {
  const row = db.prepare('SELECT doc, creator FROM metadata WHERE hash = ?').get(metadataHash.toLowerCase()) as { doc: string; creator: string } | undefined;
  if (!row || row.creator !== creator) return null;
  return JSON.parse(row.doc);
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
