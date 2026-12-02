import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { Resvg } from '@resvg/resvg-js';
import { z } from 'zod';
import type { Config } from './config.js';
import type { DB } from './db.js';
import { metadataForToken } from './metadata.js';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const FONT_DIR = path.dirname(require.resolve('@expo-google-fonts/chakra-petch/package.json'));
const FONTS = ['500Medium/ChakraPetch_500Medium.ttf', '700Bold/ChakraPetch_700Bold.ttf'].map((f) => path.join(FONT_DIR, f));
const PANDA = fs.readFileSync(path.resolve(here, '../assets/panda-head-128.png')).toString('base64');
const TRON_ADDR = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const usd = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}K` : `$${n.toFixed(0)}`);
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

interface Card { address: string; name: string; symbol: string; mcapUsd: number; progress: number; migrated: boolean; image: { mime: string; b64: string } | null; description: string }

/**
 * Link previews for X / Telegram / Discord. The site uses hash routes (#/t/...) that crawlers never see,
 * so a shared link points at /share/<token> here: it serves Open Graph + Twitter Card tags with a
 * generated 1200x630 image, then forwards people to the token page on the site.
 */
export function registerShare(app: FastifyInstance, db: DB, config: Config) {
  const load = (address: string): Card | null => {
    const r = db.prepare('SELECT address, name, symbol, creator, metadata_hash, mcap_trx, progress, migrated FROM tokens WHERE address = ? AND hidden = 0').get(address) as Record<string, unknown> | undefined;
    if (!r) return null;
    const meta = metadataForToken(db, String(r.metadata_hash), String(r.creator)) as { image?: string; description?: string } | null;
    let image: Card['image'] = null;
    if (meta?.image) {
      const file = path.join(config.UPLOAD_DIR, String(meta.image).replace(/^sha256:/, ''));
      const ext = file.split('.').pop()!;
      // resvg embeds PNG / JPEG; other formats fall back to the Pandex mark
      if ((ext === 'png' || ext === 'jpg') && fs.existsSync(file)) image = { mime: ext === 'png' ? 'image/png' : 'image/jpeg', b64: fs.readFileSync(file).toString('base64') };
    }
    return {
      address, name: String(r.name), symbol: String(r.symbol),
      mcapUsd: Number(r.mcap_trx) * config.TRX_USD, progress: Number(r.progress), migrated: Boolean(r.migrated),
      image, description: meta?.description ?? '',
    };
  };

  const svg = (c: Card) => {
    const pct = Math.round((c.migrated ? 1 : Math.min(1, c.progress)) * 100);
    const img = c.image ? `data:${c.image.mime};base64,${c.image.b64}` : `data:image/png;base64,${PANDA}`;
    return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0c0c0f"/><stop offset="1" stop-color="#050506"/></linearGradient>
    <clipPath id="ic"><rect x="80" y="150" width="300" height="300" rx="20"/></clipPath>
    <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0H0V40" fill="none" stroke="#ff2338" stroke-opacity="0.06"/></pattern>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect width="1200" height="630" fill="url(#grid)"/>
  <rect x="0" y="0" width="1200" height="6" fill="#ff2338"/>
  <image x="80" y="150" width="300" height="300" clip-path="url(#ic)" preserveAspectRatio="xMidYMid slice" xlink:href="${img}"/>
  <rect x="80" y="150" width="300" height="300" rx="20" fill="none" stroke="#2c2c36" stroke-width="2"/>
  <text x="430" y="215" font-family="Chakra Petch" font-weight="700" font-size="64" fill="#f4f4f6">${esc(clip(c.name, 22))}</text>
  <text x="430" y="275" font-family="Chakra Petch" font-weight="500" font-size="40" fill="#ff4a5c">$${esc(clip(c.symbol, 12))}</text>
  <text x="430" y="355" font-family="Chakra Petch" font-weight="500" font-size="26" fill="#a8a8b4" letter-spacing="3">MARKET CAP</text>
  <text x="430" y="405" font-family="Chakra Petch" font-weight="700" font-size="52" fill="#f4f4f6">${usd(c.mcapUsd)}</text>
  <text x="1120" y="355" text-anchor="end" font-family="Chakra Petch" font-weight="500" font-size="26" fill="#a8a8b4" letter-spacing="3">${c.migrated ? 'GRADUATED' : 'BONDING CURVE'}</text>
  <text x="1120" y="405" text-anchor="end" font-family="Chakra Petch" font-weight="700" font-size="52" fill="#ff2338">${pct}%</text>
  <rect x="430" y="430" width="690" height="14" rx="4" fill="#18181f"/>
  <rect x="430" y="430" width="${Math.max(8, 6.9 * pct)}" height="14" rx="4" fill="#ff2338"/>
  <image x="80" y="520" width="56" height="56" xlink:href="data:image/png;base64,${PANDA}"/>
  <text x="150" y="560" font-family="Chakra Petch" font-weight="700" font-size="34" fill="#ff2338" letter-spacing="4">PANDEX</text>
  <text x="1120" y="560" text-anchor="end" font-family="Chakra Petch" font-weight="500" font-size="26" fill="#a8a8b4">Launch on TRON · Red means up</text>
</svg>`;
  };

  const cache = new Map<string, { at: number; png: Buffer }>();
  app.get('/og/:file', async (req, reply) => {
    const { file } = z.object({ file: z.string().regex(/^T[1-9A-HJ-NP-Za-km-z]{33}\.png$/) }).parse(req.params);
    const address = file.slice(0, -4);
    const hit = cache.get(address);
    let png = hit && Date.now() - hit.at < 5 * 60_000 ? hit.png : null;
    if (!png) {
      const c = load(address);
      if (!c) return reply.code(404).send({ error: 'not found' });
      png = new Resvg(svg(c), { font: { fontFiles: FONTS, loadSystemFonts: true, defaultFontFamily: 'Chakra Petch' }, fitTo: { mode: 'width', value: 1200 } }).render().asPng();
      cache.set(address, { at: Date.now(), png });
      if (cache.size > 500) cache.delete(cache.keys().next().value!);
    }
    reply.header('cache-control', 'public, max-age=300');
    return reply.type('image/png').send(png);
  });

  app.get('/share/:address', async (req, reply) => {
    const { address } = z.object({ address: z.string().regex(TRON_ADDR) }).parse(req.params);
    const c = load(address);
    const site = config.SITE_URL.replace(/\/?$/, '/');
    const target = `${site}#/t/${address}`;
    if (!c) return reply.redirect(target);
    const api = config.PUBLIC_API_URL.replace(/\/$/, '');
    const title = `${c.name} ($${c.symbol}) on Pandex`;
    const desc = `${usd(c.mcapUsd)} market cap · ${c.migrated ? 'graduated to SunSwap' : `${Math.round(c.progress * 100)}% to graduation`}${c.description ? ' · ' + clip(c.description, 120) : ''}`;
    const image = `${api}/og/${address}.png`;
    reply.header('cache-control', 'public, max-age=300');
    reply.header('content-security-policy', "default-src 'none'; img-src *; style-src 'unsafe-inline'");
    return reply.type('text/html; charset=utf-8').send(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta property="og:type" content="website"><meta property="og:site_name" content="Pandex">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${esc(image)}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta property="og:url" content="${esc(api)}/share/${address}">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}"><meta name="twitter:image" content="${esc(image)}">
<meta http-equiv="refresh" content="0; url=${esc(target)}">
</head><body style="background:#050506;color:#f4f4f6;font-family:sans-serif"><a href="${esc(target)}" style="color:#ff2338">Open ${esc(title)}</a></body></html>`);
  });
}
