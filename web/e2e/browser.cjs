// Browser e2e through the real UI with a simulated TronLink (keys stay in Node; the page only gets signing callbacks).
// Needs: local node (tronbox/tre), backend on :8787, vite dev server on :5173 configured for the local launchpad.
//   node e2e/browser.cjs <imagePath>
const { chromium } = require('playwright');
const path = require('node:path');
const { TronWeb } = require(path.join(__dirname, '../node_modules/tronweb'));

const NODE = 'http://127.0.0.1:9090';
const API = 'http://127.0.0.1:8787';
const APP = 'http://localhost:5173/';
const IMAGE = process.argv[2];

(async () => {
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  const user = new TronWeb({ fullHost: NODE, privateKey: keys[9] });
  const address = user.defaultAddress.base58;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text().slice(0, 500)); });
  await page.exposeFunction('__signMsg', (m) => user.trx.signMessageV2(m));
  await page.exposeFunction('__signTx', (tx) => user.trx.sign(tx));
  await page.addInitScript(() => { try { localStorage.setItem('pandex.terms.v1', 'yes'); } catch {} });
  await page.addInitScript(({ address, hex, node }) => {
    const tronWeb = { ready: true, defaultAddress: { base58: address, hex }, fullNode: { host: node }, solidityNode: { host: node }, eventServer: { host: node }, trx: { sign: (tx) => window.__signTx(tx), signMessageV2: (m) => window.__signMsg(m) } };
    window.tron = { isTronLink: true, tronWeb, request: async ({ method }) => (/requestAccounts/.test(method) ? [address] : method.includes('chainId') ? '0xcd8690dc' : null), on: () => {}, removeListener: () => {} };
  }, { address, hex: user.defaultAddress.hex, node: NODE });

  // 1. connect
  await page.goto(APP + '#/create');
  await page.getByRole('button', { name: /select wallet/i }).click();
  await page.getByText('TronLink', { exact: false }).first().click();
  await page.waitForFunction(() => !document.body.innerText.includes('Connect wallet to launch'), null, { timeout: 15000 });
  console.log('✓ wallet connected');

  // 2. launch through the Create page (sign-in, metadata upload, createToken with 20% buyback & burn + first buy)
  await page.locator('input[type=file]').setInputFiles(IMAGE);
  await page.getByPlaceholder('Red Panda').fill('UI Test Panda');
  await page.getByPlaceholder('RPANDA').fill('UITEST');
  await page.getByPlaceholder('What is it? Why will it go up?').fill('Launched by the browser e2e test');
  await page.getByPlaceholder('https://x.com/…').fill('https://x.com/pandex');
  await page.getByLabel('Buyback & burn share').fill('20');
  await page.getByPlaceholder('0', { exact: true }).fill('300');
  await page.getByRole('button', { name: /Launch for/ }).click();
  await page.waitForURL(/#\/t\/T/, { timeout: 60000 });
  const tokenAddr = page.url().split('/t/')[1];
  console.log('✓ launched via UI:', tokenAddr);

  // 3. buy through the trade panel
  await page.getByRole('button', { name: '500 TRX' }).click({ timeout: 15000 });
  await page.getByRole('button', { name: /^Buy \$UITEST/ }).click();
  await page.waitForSelector('text=Bought ✓', { timeout: 60000 });
  console.log('✓ bought via trade panel');

  // 4. backend sees it with metadata + fee routing
  let tok;
  for (let i = 0; i < 40; i++) {
    tok = await (await fetch(`${API}/tokens/${tokenAddr}`)).json();
    if (tok.trades >= 2) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!(tok.trades >= 2)) throw new Error('trades not indexed: ' + JSON.stringify(tok));
  if (tok.metadata?.description !== 'Launched by the browser e2e test') throw new Error('metadata missing');
  if (tok.feeConfig?.burnBps !== 2000) throw new Error('fee routing missing: ' + JSON.stringify(tok.feeConfig));
  console.log(`✓ indexed: trades=${tok.trades}, burn=${tok.feeConfig.burnBps / 100}%, mcap=$${tok.mcapUsd.toFixed(0)}`);
  await page.reload();
  await page.waitForTimeout(1500);
  require('node:fs').mkdirSync(path.join(__dirname, 'shots'), { recursive: true });
  await page.screenshot({ path: path.join(__dirname, 'shots', 'e2e-token.png'), fullPage: true });
  await browser.close();
})().catch(async (e) => { console.error('FAIL', e.message.split('\n')[0]); process.exit(1); });
