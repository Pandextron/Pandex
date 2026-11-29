// Screenshots of the main pages (desktop + phone) with a simulated connected TronLink wallet.
//   node e2e/screens.cjs <tokenAddress> <outDir>
const { chromium, devices } = require('playwright');
const path = require('node:path');
const { TronWeb } = require(path.join(__dirname, '../node_modules/tronweb'));

const NODE = 'http://127.0.0.1:9090';
const APP = 'http://localhost:5173/';
const [token, out = path.join(__dirname, 'shots')] = process.argv.slice(2);

async function withWallet(page, user) {
  await page.exposeFunction('__signMsg', (m) => user.trx.signMessageV2(m));
  await page.exposeFunction('__signTx', (tx) => user.trx.sign(tx));
  await page.addInitScript(() => { try { localStorage.setItem('pandex.terms.v1', 'yes'); } catch {} });
  await page.addInitScript(({ address, hex, node }) => {
    const tronWeb = { ready: true, defaultAddress: { base58: address, hex }, fullNode: { host: node }, solidityNode: { host: node }, eventServer: { host: node }, trx: { sign: (tx) => window.__signTx(tx), signMessageV2: (m) => window.__signMsg(m) } };
    window.tron = { isTronLink: true, tronWeb, request: async ({ method }) => (/requestAccounts/.test(method) ? [address] : method.includes('chainId') ? '0xcd8690dc' : null), on: () => {}, removeListener: () => {} };
  }, { address: user.defaultAddress.base58, hex: user.defaultAddress.hex, node: NODE });
}

(async () => {
  require('node:fs').mkdirSync(out, { recursive: true });
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  const user = new TronWeb({ fullHost: NODE, privateKey: keys[4] });
  const browser = await chromium.launch();

  const desk = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  desk.on('pageerror', (e) => console.log('[pageerror]', e.message));
  desk.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text().slice(0, 200)); });
  await withWallet(desk, user);
  await desk.goto(APP);
  await desk.waitForSelector('.card', { timeout: 15000 });
  await desk.waitForTimeout(800);
  await desk.screenshot({ path: path.join(out, 'board-desktop.png'), fullPage: true });

  await desk.goto(APP + '#/t/' + token);
  await desk.waitForSelector('.chart-box', { timeout: 15000 });
  await desk.waitForTimeout(1200);
  await desk.screenshot({ path: path.join(out, 'token-desktop.png'), fullPage: true });

  await desk.goto(APP + '#/create');
  await desk.waitForTimeout(800);
  await desk.screenshot({ path: path.join(out, 'create-desktop.png'), fullPage: true });

  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const phone = await ctx.newPage();
  await phone.addInitScript(() => { try { localStorage.setItem('pandex.terms.v1', 'yes'); } catch {} });
  await phone.goto(APP);
  await phone.waitForSelector('.card', { timeout: 15000 });
  await phone.waitForTimeout(800);
  await phone.screenshot({ path: path.join(out, 'board-phone.png'), fullPage: false });
  await phone.goto(APP + '#/t/' + token);
  await phone.waitForSelector('.chart-box', { timeout: 15000 });
  await phone.waitForTimeout(1000);
  await phone.screenshot({ path: path.join(out, 'token-phone.png'), fullPage: false });
  await browser.close();
  console.log('saved to', out);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
