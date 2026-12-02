// Paired launch through the real UI: pick a pair token on Create, buy with TRX (zap swaps to the pair token),
// buy with the pair token (approve + buy), sell (paid in the pair token), keeper distributes, holder rewards in
// the pair token.   node e2e/pair-e2e.cjs <imagePath> <shotsDir>
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const { TronWeb } = require(path.join(__dirname, '../node_modules/tronweb'));
const NODE = 'http://127.0.0.1:9090';
const APP = process.env.APP || 'http://localhost:5173/';
const [IMAGE, SHOTS] = process.argv.slice(2);
const DEP = JSON.parse(fs.readFileSync(path.join(__dirname, '../../contracts/deployments/local.json'), 'utf8'));
const ABI = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, `../../contracts/build/${n}.json`), 'utf8')).abi;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function walletPage(browser, user) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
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

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  const owner = new TronWeb({ fullHost: NODE, privateKey: keys[0] });
  const creator = new TronWeb({ fullHost: NODE, privateKey: keys[6] });
  const buyer = new TronWeb({ fullHost: NODE, privateKey: keys[7] });
  const tusd = owner.contract(ABI('TestToken'), DEP.testRewardToken);
  await tusd.mint(buyer.defaultAddress.base58, 2_000_000_000).send({ feeLimit: 100e6 });
  const browser = await chromium.launch();

  // 1. launch paired with USDT: 30% holders (paid in USDT automatically), 20% burn
  const c = await walletPage(browser, creator);
  await connect(c, APP + '#/create');
  await c.locator('input[type=file]').setInputFiles(IMAGE);
  await c.getByPlaceholder('Red Panda').fill('Pair Panda');
  await c.getByPlaceholder('RPANDA').fill('PAIRP');
  await c.getByRole('radio', { name: 'Pair with USDT' }).click();
  await c.getByLabel('Wallet 1 %').fill('50');
  await c.getByLabel('Holders %').fill('30');
  await c.getByLabel('Burn %').fill('20');
  await c.locator('input[inputmode=numeric]').last().fill('1000');
  await c.getByText('I will not describe holder rewards').click();
  await panel(c, 'Trading pair').screenshot({ path: path.join(SHOTS, 'pair-picker.png') });
  await panel(c, 'Creator fees').screenshot({ path: path.join(SHOTS, 'pair-fees.png') });
  await c.getByRole('button', { name: /Launch for/ }).click();
  await c.waitForURL(/#\/t\/T/, { timeout: 90000 });
  const token = c.url().split('/t/')[1];
  console.log('✓ launched paired token', token);

  // 2. buyer: pay with TRX (zap) then with USDT (approve + buy), then sell
  const b = await walletPage(browser, buyer);
  await connect(b, APP + '#/t/' + token);
  await b.waitForSelector('text=Pay with', { timeout: 30000 });
  await panel(b, 'Trade').getByRole('button', { name: '1,000 TRX' }).click();
  await b.waitForTimeout(1200);
  await panel(b, 'Trade').screenshot({ path: path.join(SHOTS, 'pair-trade-trx.png') });
  await b.getByRole('button', { name: /^Buy \$PAIRP/ }).click();
  await b.waitForSelector('text=Bought ✓', { timeout: 90000 });
  console.log('✓ bought with TRX (swapped to USDT)');
  await panel(b, 'Trade').getByRole('radio', { name: 'USDT' }).click();
  await b.locator('.quick button').nth(1).click();
  await b.waitForTimeout(1200);
  await b.getByRole('button', { name: /^Buy \$PAIRP/ }).click();
  await b.waitForSelector('text=Bought ✓', { timeout: 120000 });
  console.log('✓ bought with USDT (approve + buy)');
  await panel(b, 'Trade').getByRole('button', { name: 'Sell', exact: true }).click();
  await b.getByRole('button', { name: '25%' }).click();
  await b.waitForTimeout(1200);
  const sellQuote = await panel(b, 'Trade').locator('.mono').filter({ hasText: '≈' }).first().textContent().catch(() => '');
  await b.getByRole('button', { name: /^Sell \$PAIRP/ }).click();
  await b.waitForSelector('text=Sold ✓', { timeout: 90000 });
  console.log('✓ sold, quote was:', (sellQuote || '').trim());

  // 3. keeper distributes; holder rewards in USDT
  const rt = buyer.contract(ABI('PandexRewardToken'), token);
  let claim = 0n;
  for (let i = 0; i < 30 && claim === 0n; i++) { await sleep(4000); claim = BigInt((await rt.claimable(buyer.defaultAddress.base58).call()).toString()); }
  console.log(claim > 0n ? `✓ keeper distributed; holder can claim ${Number(claim) / 1e6} USDT` : '✗ no rewards yet');
  await b.reload(); await b.waitForTimeout(3500);
  await b.screenshot({ path: path.join(SHOTS, 'pair-token.png'), fullPage: true });
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
