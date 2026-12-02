// Launch with two labelled fee wallets; labels appear on the token page after indexing.
//   node e2e/labels-e2e.cjs <imagePath> <shotsDir>
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const { TronWeb } = require(path.join(__dirname, '../node_modules/tronweb'));
const NODE = 'http://127.0.0.1:9090';
const APP = process.env.APP || 'http://localhost:5173/';
const [IMAGE, SHOTS] = process.argv.slice(2);

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  const user = new TronWeb({ fullHost: NODE, privateKey: keys[6] });
  const other = new TronWeb({ fullHost: NODE, privateKey: keys[4] }).defaultAddress.base58;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.exposeFunction('__signMsg', (m) => user.trx.signMessageV2(m));
  await page.exposeFunction('__signTx', (tx) => user.trx.sign(tx));
  await page.addInitScript(() => { try { localStorage.setItem('pandex.terms.v1', 'yes'); } catch {} });
  await page.addInitScript(({ address, hex, node }) => {
    const tronWeb = { ready: true, defaultAddress: { base58: address, hex }, fullNode: { host: node }, solidityNode: { host: node }, eventServer: { host: node }, trx: { sign: (tx) => window.__signTx(tx), signMessageV2: (m) => window.__signMsg(m) } };
    window.tron = { isTronLink: true, tronWeb, request: async ({ method }) => (/requestAccounts/.test(method) ? [address] : method.includes('chainId') ? '0xcd8690dc' : null), on: () => {}, removeListener: () => {} };
  }, { address: user.defaultAddress.base58, hex: user.defaultAddress.hex, node: NODE });
  await page.goto(APP + '#/create');
  await page.getByRole('button', { name: /select wallet/i }).click();
  await page.getByText('TronLink', { exact: false }).first().click();
  for (let i = 0; i < 30; i++) {
    const txt = await page.locator('header button').last().textContent();
    if (/^T\w+\.\.\./.test((txt || '').trim())) break;
    if (i % 5 === 0) console.log('wallet button:', txt);
    await page.waitForTimeout(1000);
  }
  await page.locator('input[type=file]').setInputFiles(IMAGE);
  await page.getByPlaceholder('Red Panda').fill('Label Panda');
  await page.getByPlaceholder('RPANDA').fill('LBL');
  await page.getByRole('button', { name: '+ Add wallet' }).click();
  await page.getByLabel('Wallet 2 label').fill('Marketing');
  await page.getByPlaceholder('T… wallet address').nth(1).fill(other);
  await page.locator('input[inputmode=decimal]').nth(0).fill('60');
  await page.locator('input[inputmode=decimal]').nth(1).fill('40');
  await page.screenshot({ path: path.join(SHOTS, 'pre.png'), fullPage: true });
  await page.getByRole('button', { name: /Launch for/ }).click();
  await page.waitForURL(/#\/t\/T/, { timeout: 90000 }).catch(async (e) => { await page.screenshot({ path: path.join(SHOTS, 'fail.png'), fullPage: true }); throw e; });
  let ok = false;
  for (let i = 0; i < 20 && !ok; i++) {
    await page.waitForTimeout(3000);
    await page.reload();
    await page.waitForTimeout(1500);
    ok = (await page.getByText('Marketing', { exact: true }).count()) > 0 && (await page.getByText('Dev', { exact: true }).count()) > 0;
  }
  await page.locator('section.panel', { has: page.locator('h2', { hasText: 'Creator fees' }) }).screenshot({ path: path.join(SHOTS, 'labels.png') });
  console.log(ok ? '✓ labels shown on the token page' : '✗ labels missing');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
