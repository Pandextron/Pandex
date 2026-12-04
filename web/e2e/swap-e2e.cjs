// Swap page through the real UI (local stack, see e2e/start-local.sh): TRX -> USDT and USDT -> BTC (approve once),
// Pandex fee (0.5%) to the treasury, fee and network fee shown before signing.
//   node e2e/swap-e2e.cjs <shotsDir>
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const { TronWeb } = require(path.join(__dirname, '../node_modules/tronweb'));
const NODE = 'http://127.0.0.1:9090';
const APP = process.env.APP || 'http://localhost:5173/';
const [SHOTS] = process.argv.slice(2);
const DEP = JSON.parse(fs.readFileSync(path.join(__dirname, '../../contracts/deployments/local.json'), 'utf8'));
const ABI = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, `../../contracts/build/${n}.json`), 'utf8')).abi;
let fails = 0;
const check = (ok, msg) => { console.log((ok ? '✓ ' : '✗ ') + msg); if (!ok) fails++; };

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  const user = new TronWeb({ fullHost: NODE, privateKey: keys[7] });
  const me = user.defaultAddress.base58;
  const usdt = user.contract(ABI('TestToken'), DEP.testRewardToken);
  const btc = user.contract(ABI('TestToken'), DEP.testBtc);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.exposeFunction('__signMsg', (m) => user.trx.signMessageV2(m));
  await page.exposeFunction('__signTx', (tx) => user.trx.sign(tx));
  await page.addInitScript(() => { try { localStorage.setItem('pandex.terms.v1', 'yes'); } catch {} });
  await page.addInitScript(({ address, hex, node }) => {
    const tronWeb = { ready: true, defaultAddress: { base58: address, hex }, fullNode: { host: node }, solidityNode: { host: node }, eventServer: { host: node }, trx: { sign: (tx) => window.__signTx(tx), signMessageV2: (m) => window.__signMsg(m) } };
    window.tron = { isTronLink: true, tronWeb, request: async ({ method }) => (/requestAccounts/.test(method) ? [address] : method.includes('chainId') ? '0xcd8690dc' : null), on: () => {}, removeListener: () => {} };
  }, { address: me, hex: user.defaultAddress.hex, node: NODE });
  await page.goto(APP + '#/swap');
  await page.getByRole('button', { name: /select wallet/i }).click();
  await page.getByText('TronLink', { exact: false }).first().click();
  await page.waitForTimeout(2000);

  // 1. TRX -> USDT
  const t0 = BigInt(await user.trx.getBalance(DEP.treasury));
  const u0 = BigInt((await usdt.balanceOf(me).call()).toString());
  await page.getByRole('radio', { name: 'To USDT' }).click();
  await page.locator('.amount-box input').fill('200');
  await page.waitForSelector('text=Network fee', { timeout: 30000 });
  await page.waitForTimeout(800);
  const facts = (await page.locator('.swap-facts').textContent()) || '';
  check(/Pandex fee: 0\.5% \(1 TRX\)/.test(facts), 'fee shown: ' + facts.replace(/\s+/g, ' ').trim());
  await page.locator('section.panel').screenshot({ path: path.join(SHOTS, 'swap-trx-usdt.png') });
  await page.getByRole('button', { name: /^Swap TRX for USDT/ }).click();
  await page.waitForSelector('text=Swapped ✓', { timeout: 90000 });
  const t1 = BigInt(await user.trx.getBalance(DEP.treasury));
  const u1 = BigInt((await usdt.balanceOf(me).call()).toString());
  check(t1 - t0 === 1_000_000n, `treasury got ${(Number(t1 - t0) / 1e6)} TRX (0.5% of 200)`);
  check(u1 > u0, `received ${Number(u1 - u0) / 1e6} USDT`);

  // 2. USDT -> BTC (approve first time, routed through the USDT hub)
  await page.getByRole('radio', { name: 'From USDT' }).click();
  await page.getByRole('radio', { name: 'To BTC' }).click();
  await page.locator('.amount-box input').fill('20');
  await page.waitForSelector('text=Route', { timeout: 30000 });
  await page.waitForTimeout(800);
  const b0 = BigInt((await btc.balanceOf(me).call()).toString());
  await page.getByRole('button', { name: /^Swap USDT for BTC/ }).click();
  await page.waitForSelector('text=Swapped ✓', { timeout: 120000 });
  const b1 = BigInt((await btc.balanceOf(me).call()).toString());
  check(b1 > b0, `received ${Number(b1 - b0) / 1e6} BTC (approve + swap)`);

  await browser.close();
  console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
