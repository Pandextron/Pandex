// End-to-end: local TRON node (tronbox/tre) -> contracts -> indexer -> API.
//   docker run -d --name tron -p 9090:9090 tronbox/tre
//   (cd ../contracts && npm run compile) && npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
// @ts-expect-error plain JS helper from the contracts package
import { compile, tronWeb, deploy, send } from '../../contracts/scripts/lib.mjs';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { Indexer } from '../src/indexer.js';
import { TronClient } from '../src/chain.js';
import { buildApp } from '../src/server.js';

const NODE = process.env.TRON_NODE || 'http://127.0.0.1:9090';
const SUN = 1_000_000n;
const ZERO = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'; // zero address
const E18 = 10n ** 18n;
const deadline = () => Math.floor(Date.now() / 1000) + 600;

// 1x1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let A: any, alice: any, bob: any, padAddr: string;
let app: FastifyInstance, indexer: Indexer, base: string, tmp: string;

async function syncIndexer() {
  for (let i = 0; i < 40; i++) {
    const head = await new TronClient(NODE).headBlock(true);
    await indexer.tick();
    if (indexer.cursor >= head) return;
    await new Promise((r) => setTimeout(r, 300));
  }
}

async function signIn(tw: any): Promise<string> {
  const address = tw.defaultAddress.base58;
  const n = await (await fetch(base + '/auth/nonce', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address }) })).json();
  const signature = await tw.trx.signMessageV2(n.message);
  const r = await fetch(base + '/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address, nonce: n.nonce, signature }) });
  assert.equal(r.status, 200);
  return (await r.json()).token;
}

before(async () => {
  A = compile();
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  const owner = tronWeb(NODE, keys[0]);
  alice = tronWeb(NODE, keys[1]);
  bob = tronWeb(NODE, keys[2]);
  const treasury = tronWeb(NODE, keys[3]).defaultAddress.base58;
  const d = await deploy(owner, A.PandexLaunchpad, [treasury, (35_000n * SUN).toString(), (1_073_000_000n * E18).toString(), 100, 50, (20n * SUN).toString(), (300n * SUN).toString(), ZERO, ZERO], { userFeePercentage: 1 });
  padAddr = d.address;

  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pandex-'));
  const config = loadConfig({
    NODE_ENV: 'test',
    TRON_NODE: NODE,
    LAUNCHPAD_ADDRESS: padAddr,
    START_BLOCK: String(d.receipt.blockNumber),
    SESSION_SECRET: 'x'.repeat(48),
    STATS_KEY: 'team-key-0123456789',
    DB_PATH: path.join(tmp, 'db.sqlite'),
    UPLOAD_DIR: path.join(tmp, 'uploads'),
    CORS_ORIGINS: 'http://localhost:5173',
  });
  const db = openDb(config.DB_PATH);
  indexer = new Indexer(db, new TronClient(NODE), {
    launchpad: padAddr, startBlock: config.START_BLOCK, solidifiedOnly: true, pollMs: 300,
    initialVTrx: 35_000n * SUN, initialVToken: 1_073_000_000n * E18,
  });
  app = await buildApp({ config, db, indexer, sanctioned: new Set([tronWeb(NODE, keys[4]).defaultAddress.base58]) });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const a = app.server.address() as { port: number };
  base = `http://127.0.0.1:${a.port}`;
});

after(async () => {
  await app?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('auth: sign-in works, nonce cannot be replayed, wrong signer rejected', async () => {
  const address = alice.defaultAddress.base58;
  const n = await (await fetch(base + '/auth/nonce', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address }) })).json();
  const badSig = await bob.trx.signMessageV2(n.message);
  let r = await fetch(base + '/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address, nonce: n.nonce, signature: badSig }) });
  assert.equal(r.status, 401, 'signature from another wallet is rejected');
  const goodSig = await alice.trx.signMessageV2(n.message);
  r = await fetch(base + '/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address, nonce: n.nonce, signature: goodSig }) });
  assert.equal(r.status, 401, 'nonce was consumed by the failed attempt; replay impossible');
  const token = await signIn(alice);
  const me = await (await fetch(base + '/me', { headers: { authorization: 'Bearer ' + token } })).json();
  assert.equal(me.address, address);
  r = await fetch(base + '/me', { headers: { authorization: 'Bearer ' + token.slice(0, -2) + 'xx' } });
  assert.equal(r.status, 401, 'tampered session rejected');
});

test('compliance: geoblocked country gets 451, sanctioned address cannot sign in', async () => {
  const r = await fetch(base + '/tokens', { headers: { 'cf-ipcountry': 'US' } });
  assert.equal(r.status, 451);
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  const s = tronWeb(NODE, keys[4]).defaultAddress.base58;
  const n = await fetch(base + '/auth/nonce', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: s }) });
  assert.equal(n.status, 403);
});

test('metadata: requires auth, rejects SVG and bad links', async () => {
  const fd = () => { const f = new FormData(); f.set('name', 'Panda'); f.set('symbol', 'PNDA'); return f; };
  let f = fd(); f.set('image', new Blob([PNG]), 'a.png');
  assert.equal((await fetch(base + '/metadata', { method: 'POST', body: f })).status, 401);
  const token = await signIn(alice);
  f = fd(); f.set('image', new Blob([Buffer.from('<svg onload="alert(1)"/>')]), 'x.png');
  assert.equal((await fetch(base + '/metadata', { method: 'POST', body: f, headers: { authorization: 'Bearer ' + token } })).status, 400);
  f = fd(); f.set('image', new Blob([PNG]), 'a.png'); f.set('description', 'Guaranteed 20% APY passive income!');
  const promise = await fetch(base + '/metadata', { method: 'POST', body: f, headers: { authorization: 'Bearer ' + token } });
  assert.equal(promise.status, 400, 'promise language rejected');
  f = fd(); f.set('image', new Blob([PNG]), 'a.png'); f.set('twitter', 'https://evil.example/x');
  assert.equal((await fetch(base + '/metadata', { method: 'POST', body: f, headers: { authorization: 'Bearer ' + token } })).status, 400);
});

test('full flow: metadata -> createToken -> trades -> indexer -> API', async () => {
  // 1. creator uploads metadata, gets the hash
  const token = await signIn(alice);
  const f = new FormData();
  f.set('name', 'Pandex Test'); f.set('symbol', 'PTEST'); f.set('description', 'first panda');
  f.set('twitter', 'https://x.com/pandex'); f.set('image', new Blob([PNG]), 'p.png');
  const up = await fetch(base + '/metadata', { method: 'POST', body: f, headers: { authorization: 'Bearer ' + token } });
  assert.equal(up.status, 200);
  const { metadataHash } = await up.json();
  assert.match(metadataHash, /^0x[a-f0-9]{64}$/);
  const served = await (await fetch(base + '/metadata/' + metadataHash)).text();
  assert.equal(alice.sha3(served).toLowerCase(), metadataHash, 'served doc hashes to the on-chain value');

  // 2. creator launches with an initial buy; bob trades
  const pa = await alice.contract(A.PandexLaunchpad.abi, padAddr);
  const r = await send(alice, pa, 'createToken', ['Pandex Test', 'PTEST', metadataHash, [alice.defaultAddress.base58, bob.defaultAddress.base58], [7000, 2000], 1000, 0, ZERO, 0, 0, deadline()], { callValue: Number(120n * SUN) });
  const topic = alice.sha3('TokenCreated(address,address,string,string,bytes32)').slice(2);
  const ev = r.log.find((l: any) => l.topics[0] === topic);
  const tokenAddr = alice.address.fromHex('41' + ev.topics[1].slice(24));
  const pb = await bob.contract(A.PandexLaunchpad.abi, padAddr);
  await send(bob, pb, 'buy', [tokenAddr, 0, deadline()], { callValue: Number(500n * SUN) });
  const t = await bob.contract(A.PandexToken.abi, tokenAddr);
  const bobBal = BigInt((await t.balanceOf(bob.defaultAddress.base58).call()).toString());
  await send(bob, pb, 'sell', [tokenAddr, (bobBal / 3n).toString(), 0, deadline()]);
  await send(bob, pb, 'distributeCreatorFees', [tokenAddr]); // 70% alice, 20% bob, 10% buyback & burn

  // 3. indexer catches up on solidified blocks
  await syncIndexer();

  // 4. API reflects the chain
  const list = await (await fetch(base + '/tokens?sort=new')).json();
  const item = list.items.find((i: any) => i.address === tokenAddr);
  assert.ok(item, 'token listed');
  assert.equal(item.symbol, 'PTEST');
  assert.equal(item.metadata.description, 'first panda');
  assert.ok(item.image?.startsWith('/images/'));
  assert.equal(item.trades, 4, '3 user trades + 1 buyback');
  assert.deepEqual(item.feeConfig, { recipients: [{ address: alice.defaultAddress.base58, bps: 7000 }, { address: bob.defaultAddress.base58, bps: 2000 }], burnBps: 1000 });
  assert.ok(BigInt(item.burned) > 0n, 'buyback burn indexed');
  assert.ok(item.creatorFeesPaidTrx > 0);
  assert.ok(item.progress > 0 && item.progress < 1);

  const img = await fetch(base + item.image);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal(img.headers.get('x-content-type-options'), 'nosniff');

  const trades = await (await fetch(base + `/tokens/${tokenAddr}/trades`)).json();
  assert.equal(trades.items.length, 4);
  assert.deepEqual(trades.items.map((x: any) => x.isBuy), [true, false, true, true]);

  const candles = await (await fetch(base + `/tokens/${tokenAddr}/candles?interval=1m`)).json();
  assert.ok(candles.items.length >= 1 && candles.items[0].h >= candles.items[0].l);

  const holders = await (await fetch(base + `/tokens/${tokenAddr}/holders`)).json();
  for (const h of holders.items) {
    const onChain = BigInt((await t.balanceOf(h.holder).call()).toString());
    assert.equal(BigInt(h.amount), onChain, `indexed balance matches chain for ${h.holder}`);
  }
  const chainCurve = await pa.curves(tokenAddr).call();
  const apiTok = await (await fetch(base + `/tokens/${tokenAddr}`)).json();
  assert.equal(BigInt(apiTok.realTrx), BigInt(chainCurve.realTrx.toString()), 'indexed curve TRX matches chain');

  // search + escaping
  const s = await (await fetch(base + '/tokens?q=' + encodeURIComponent('PTE'))).json();
  assert.ok(s.items.some((i: any) => i.address === tokenAddr));
  const s2 = await (await fetch(base + '/tokens?q=' + encodeURIComponent('%'))).json();
  assert.equal(s2.items.length, 0, 'LIKE wildcards are escaped');

  // stats: buybacks are excluded from organic volume
  assert.equal((await fetch(base + '/stats')).status, 401, 'stats are team-only');
  assert.equal((await fetch(base + '/stats.csv?key=wrong-key-000000000')).status, 401);
  const st = await (await fetch(base + '/stats', { headers: { 'x-stats-key': 'team-key-0123456789' } })).json();
  assert.ok(st.totals.tokens >= 1 && st.totals.trades >= 3);
  assert.ok(st.totals.buybackTrx > 0 && st.totals.volumeTrx > 0);
  assert.ok(st.totals.revenue.tradeFeesTrx > 0);
  assert.ok(st.series.length >= 1);
  const csv = await (await fetch(base + '/stats.csv?key=team-key-0123456789')).text();
  assert.ok(csv.startsWith('date,launches,trades,organic_volume_trx'));

  // wallet labels: only the fee manager, only for fee wallets
  const lab = (who: string, labels: unknown) => fetch(base + `/tokens/${tokenAddr}/labels`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + who }, body: JSON.stringify({ labels }) });
  assert.equal((await lab(token, [{ address: bob.defaultAddress.base58, label: 'Marketing' }])).status, 200);
  assert.equal((await lab(token, [{ address: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE', label: 'Nope' }])).status, 400, 'not a fee wallet');
  assert.equal((await lab(token, [{ address: bob.defaultAddress.base58, label: 'Dividend wallet' }])).status, 400, 'promise words rejected');
  assert.equal((await lab(await signIn(bob), [{ address: bob.defaultAddress.base58, label: 'Mine' }])).status, 403, 'not the manager');
  const withLabels = await (await fetch(base + `/tokens/${tokenAddr}`)).json();
  assert.equal(withLabels.labels[bob.defaultAddress.base58], 'Marketing');
});

test('metadata is ignored if someone reuses another creator\'s hash', async () => {
  const token = await signIn(alice);
  const f = new FormData(); f.set('name', 'Original'); f.set('symbol', 'ORIG'); f.set('image', new Blob([PNG]), 'p.png');
  const { metadataHash } = await (await fetch(base + '/metadata', { method: 'POST', body: f, headers: { authorization: 'Bearer ' + token } })).json();
  const pb = await bob.contract(A.PandexLaunchpad.abi, padAddr);
  const r = await send(bob, pb, 'createToken', ['Copycat', 'COPY', metadataHash, [], [], 0, 0, ZERO, 0, 0, deadline()], { callValue: Number(20n * SUN) });
  const topic = bob.sha3('TokenCreated(address,address,string,string,bytes32)').slice(2);
  const ev = r.log.find((l: any) => l.topics[0] === topic);
  const tokenAddr = bob.address.fromHex('41' + ev.topics[1].slice(24));
  await syncIndexer();
  const apiTok = await (await fetch(base + `/tokens/${tokenAddr}`)).json();
  assert.equal(apiTok.metadata, null, 'copied hash does not attach someone else\'s image/links');
});
