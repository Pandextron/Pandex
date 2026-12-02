// The trading router through the real UI (local stack, see e2e/start-local.sh):
//  1. launch a TRX token whose holders are paid in BTC (TRX -> USDT -> BTC via the vault)
//  2. buy paying USDT (USDT -> TRX -> curve), sell receiving USDT (curve -> TRX -> USDT)
//  3. keeper distributes and converts: holders can claim BTC
//  4. the curve fills, the keeper graduates it, and the same box trades through the locked pool; the chart continues
//  5. a BTC-paired launch bought with TRX (TRX -> USDT -> BTC -> curve)
//   node e2e/router-e2e.cjs <imagePath> <shotsDir>
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const { TronWeb } = require(path.join(__dirname, '../node_modules/tronweb'));
const NODE = 'http://127.0.0.1:9090';
const API = 'http://127.0.0.1:8787';
const APP = process.env.APP || 'http://localhost:5173/';
const [IMAGE, SHOTS] = process.argv.slice(2);
const DEP = JSON.parse(fs.readFileSync(path.join(__dirname, '../../contracts/deployments/local.json'), 'utf8'));
const ABI = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, `../../contracts/build/${n}.json`), 'utf8')).abi;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const check = (ok, msg) => { console.log((ok ? '✓ ' : '✗ ') + msg); if (!ok) fails++; };

async function walletPage(browser, user, viewport = { width: 1440, height: 1000 }) {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.exposeFunction('__signMsg', (m) => user.trx.signMessageV2(m));
  await page.exposeFunction('__signTx', (tx) => user.trx.sign(tx));
  await page.addInitScript(() => { try { localStorage.setItem('pandex.terms.v1', 'yes'); } catch {} });
  await page.addInitScript(({ address, hex, node }) => {
    const tronWeb = { ready: true, defaultAddress: { base58: address, hex }, fullNode: { host: node }, solidityNode: { host: node }, eventServer: { host: node }, trx: { sign: (tx) => window.__signTx(tx), signMessageV2: (m) => window.__signMsg(m) } };
    window.tron = { isTronLink: true, tronWeb, request: async ({ method }) => (/requestAccounts/.test(method) ? [address] : method.includes('chainId') ? '0xcd8690dc' : null), on: () => {}, removeListener: () => {} };
  }, { address: user.defaultAddress.base58, hex: user.defaultAddress.hex, node: NODE });
  return page;
}
async function connect(page, url) {
  await page.goto(url);
  await page.getByRole('button', { name: /select wallet/i }).click();
  await page.getByText('TronLink', { exact: false }).first().click();
  for (let i = 0; i < 20; i++) {
    if (/^T\w+\.\.\./.test(((await page.locator('header button').last().textContent()) || '').trim())) break;
    await page.waitForTimeout(500);
  }
}
const panel = (page, title) => page.locator('section.panel', { has: page.locator('h2', { hasText: title }) });
const tokenInfo = async (a) => (await fetch(`${API}/tokens/${a}`)).json();

async function launch(c, name, ticker, { pair, holders, reward }) {
  await c.goto(APP + '#/create');
  await c.waitForTimeout(1500);
  if (await c.getByRole('button', { name: /select wallet/i }).count()) await connect(c, APP + '#/create');
  await c.locator('input[type=file]').setInputFiles(IMAGE);
  await c.getByPlaceholder('Red Panda').fill(name);
  await c.getByPlaceholder('RPANDA').fill(ticker);
  await c.waitForTimeout(2500); // pair support probe
  if (pair) await c.getByRole('radio', { name: `Pair with ${pair}` }).click();
  if (holders) {
    await c.getByLabel('Wallet 1 %').fill(String(100 - holders));
    await c.getByLabel('Holders %').fill(String(holders));
    if (reward) await panel(c, 'Creator fees').getByRole('radio', { name: reward, exact: true }).click();
    await c.locator('input[inputmode=numeric]').last().fill('1000');
    await c.getByText('I will not describe holder rewards').click();
  }
  await c.getByRole('button', { name: /Launch for/ }).click();
  await c.waitForURL(/#\/t\/T/, { timeout: 90000 });
  return c.url().split('/t/')[1];
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  const owner = new TronWeb({ fullHost: NODE, privateKey: keys[0] });
  const creator = new TronWeb({ fullHost: NODE, privateKey: keys[6] });
  const buyer = new TronWeb({ fullHost: NODE, privateKey: keys[7] });
  const whale = new TronWeb({ fullHost: NODE, privateKey: keys[5] });
  const tusd = owner.contract(ABI('TestToken'), DEP.testRewardToken);
  await tusd.mint(buyer.defaultAddress.base58, 2_000_000_000).send({ feeLimit: 100e6 });
  const browser = await chromium.launch();

  // 1. TRX token, 50% to holders paid in BTC
  const c = await walletPage(browser, creator);
  const token = await launch(c, 'Router Panda', 'ROUTE', { holders: 50, reward: 'BTC' });
  console.log('✓ launched', token, '(holders paid in BTC)');

  // 2. buy paying USDT, sell receiving USDT
  const b = await walletPage(browser, buyer);
  await connect(b, APP + '#/t/' + token);
  await b.waitForSelector('text=Pay with', { timeout: 30000 });
  await panel(b, 'Trade').getByRole('radio', { name: 'USDT' }).click();
  await b.locator('.quick button').nth(2).click();
  await b.waitForTimeout(1500);
  const routeBuy = (await panel(b, 'Trade').locator('text=Route:').textContent().catch(() => '')) || '';
  check(/USDT → TRX → curve/.test(routeBuy), 'route shown: ' + routeBuy.trim());
  await panel(b, 'Trade').screenshot({ path: path.join(SHOTS, 'router-pay-usdt.png') });
  await b.getByRole('button', { name: /^Buy \$ROUTE/ }).click();
  await b.waitForSelector('text=Bought ✓', { timeout: 120000 });
  console.log('✓ bought paying USDT (approve + USDT -> TRX -> curve)');
  await panel(b, 'Trade').getByRole('button', { name: 'Sell', exact: true }).click();
  await panel(b, 'Trade').getByRole('radio', { name: 'USDT' }).click();
  await b.getByRole('button', { name: '25%' }).click();
  await b.waitForTimeout(1500);
  const u0 = BigInt((await tusd.balanceOf(buyer.defaultAddress.base58).call()).toString());
  await panel(b, 'Trade').screenshot({ path: path.join(SHOTS, 'router-sell-usdt.png') });
  await b.getByRole('button', { name: /^Sell \$ROUTE/ }).click();
  await b.waitForSelector('text=Sold ✓', { timeout: 90000 });
  const u1 = BigInt((await tusd.balanceOf(buyer.defaultAddress.base58).call()).toString());
  check(u1 > u0, `sold for USDT (+${Number(u1 - u0) / 1e6} USDT), no approve needed`);

  // 3. keeper: distribute (TRX to the vault) and convert TRX -> USDT -> BTC
  const rt = buyer.contract(ABI('PandexRewardToken'), token);
  let claim = 0n;
  for (let i = 0; i < 40 && claim === 0n; i++) { await sleep(4000); claim = BigInt((await rt.claimable(buyer.defaultAddress.base58).call()).toString()); }
  check(claim > 0n, `keeper converted rewards; holder can claim ${Number(claim) / 1e6} BTC`);

  // 4. a whale fills the curve; the keeper graduates; trading continues through the pool
  const pad = whale.contract(ABI('PandexLaunchpad'), DEP.launchpad);
  await pad.buy(token, 0, Math.floor(Date.now() / 1000) + 600).send({ feeLimit: 1000e6, callValue: 150_000e6 });
  let info = await tokenInfo(token);
  for (let i = 0; i < 40 && !info.migrated; i++) { await sleep(4000); info = await tokenInfo(token); }
  check(Boolean(info.migrated), 'keeper graduated the full curve');
  const tradesBefore = info.trades;
  await b.reload();
  await b.waitForSelector('text=SunSwap pool', { timeout: 30000 });
  await panel(b, 'Trade').getByRole('button', { name: 'Buy', exact: true }).click();
  await panel(b, 'Trade').getByRole('radio', { name: 'TRX' }).click();
  await b.locator('.quick button').nth(1).click();
  await b.waitForTimeout(1500);
  await panel(b, 'Trade').screenshot({ path: path.join(SHOTS, 'router-graduated-buy.png') });
  await b.getByRole('button', { name: /^Buy \$ROUTE/ }).click();
  await b.waitForSelector('text=Bought ✓', { timeout: 120000 });
  console.log('✓ bought after graduation through the locked pool');
  let after = await tokenInfo(token);
  for (let i = 0; i < 15 && after.trades <= tradesBefore; i++) { await sleep(3000); after = await tokenInfo(token); }
  check(after.trades > tradesBefore, `pool trade indexed: trades ${tradesBefore} -> ${after.trades}, price ${after.priceTrx}`);
  await b.reload(); await b.waitForTimeout(3500);
  await b.screenshot({ path: path.join(SHOTS, 'router-graduated-page.png'), fullPage: true });

  // 5. BTC-paired launch, bought with TRX: TRX -> USDT -> BTC -> curve
  const t2 = await launch(c, 'Btc Pair Panda', 'BTCP', { pair: 'BTC' });
  await b.goto(APP + '#/t/' + t2);
  await b.waitForSelector('text=Pay with', { timeout: 30000 });
  await panel(b, 'Trade').getByRole('radio', { name: 'TRX' }).click();
  await b.locator('.quick button').nth(1).click();
  await b.waitForTimeout(1500);
  const route2 = (await panel(b, 'Trade').locator('text=Route:').textContent().catch(() => '')) || '';
  check(/TRX → USDT → BTC → curve/.test(route2), 'route shown: ' + route2.trim());
  await panel(b, 'Trade').screenshot({ path: path.join(SHOTS, 'router-btc-pair.png') });
  await b.getByRole('button', { name: /^Buy \$BTCP/ }).click();
  await b.waitForSelector('text=Bought ✓', { timeout: 120000 });
  console.log('✓ bought a BTC-paired token with TRX');

  await browser.close();
  console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
