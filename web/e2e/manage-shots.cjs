// Screenshots of the creator-fees UI: Create legend, token page panel, Manage page.
//   node e2e/manage-shots.cjs <imagePath> <shotsDir>
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const { TronWeb } = require(path.join(__dirname, '../node_modules/tronweb'));
const NODE = 'http://127.0.0.1:9090';
const APP = process.env.APP || 'http://localhost:5173/';
const [IMAGE, SHOTS] = process.argv.slice(2);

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
const panel = (page, title) => page.locator('section.panel', { has: page.locator('h2', { hasText: title }) });

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  const creator = new TronWeb({ fullHost: NODE, privateKey: keys[6] });
  const browser = await chromium.launch();
  const c = await walletPage(browser, creator);
  await c.goto(APP + '#/create');
  await c.getByRole('button', { name: /select wallet/i }).click();
  await c.getByText('TronLink', { exact: false }).first().click();
  await c.waitForTimeout(1500);
  await c.locator('input[type=file]').setInputFiles(IMAGE);
  await c.getByPlaceholder('Red Panda').fill('Legend Panda');
  await c.getByPlaceholder('RPANDA').fill('LGND');
  await c.getByLabel('Holder rewards share').fill('40');
  await c.getByLabel('Buyback & burn share').fill('40');
  await c.locator('input[inputmode=numeric]').fill('1000');
  await c.getByText('I will not describe holder rewards').click();
  await panel(c, 'Creator fees').screenshot({ path: path.join(SHOTS, 'create-fees.png') });
  await c.getByRole('button', { name: /Launch for/ }).click();
  await c.waitForTimeout(8000); await c.screenshot({ path: path.join(SHOTS, 'launch-debug.png'), fullPage: true });
  await c.waitForURL(/#\/t\/T/, { timeout: 90000 });
  const token = c.url().split('/t/')[1];
  await c.getByRole('button', { name: '1000 TRX' }).click();
  await c.getByRole('button', { name: /^Buy \$LGND/ }).click();
  await c.waitForSelector('text=Bought ✓', { timeout: 90000 });
  await c.reload(); await c.waitForTimeout(3500);
  await panel(c, 'Creator fees').screenshot({ path: path.join(SHOTS, 'token-fees.png') });
  await c.getByRole('link', { name: /Manage fees/ }).click();
  await c.waitForSelector('text=1 · Where fees go');
  await c.getByText('Save up, burn when I choose').click();
  await c.waitForSelector('text=Burns are saved up ✓', { timeout: 60000 });
  await c.getByRole('button', { name: 'Pay out now' }).click();
  await c.waitForSelector('text=Paid out ✓', { timeout: 60000 });
  await c.waitForTimeout(1500);
  await c.screenshot({ path: path.join(SHOTS, 'manage.png'), fullPage: true });
  const m = await walletPage(browser, creator, { width: 390, height: 844 });
  await m.goto(APP + '#/t/' + token);
  await m.waitForTimeout(3000);
  await panel(m, 'Creator fees').screenshot({ path: path.join(SHOTS, 'token-fees-phone.png') });
  await browser.close();
  console.log('ok', token);
})().catch((e) => { console.error(e); process.exit(1); });
