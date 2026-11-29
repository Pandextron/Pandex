// Holder rewards through the real UI: launch with 50% holder rewards paid in TUSD (min 1,000 tokens),
// another wallet buys, the backend keeper distributes + converts, the holder clicks Claim.
//   node e2e/rewards-e2e.cjs <imagePath>   (needs dev-stack, backend with keeper, vite dev server)
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const { TronWeb } = require(path.join(__dirname, '../node_modules/tronweb'));

const NODE = 'http://127.0.0.1:9090';
const API = 'http://127.0.0.1:8787';
const APP = 'http://localhost:5173/';
const IMAGE = process.argv[2];

async function walletPage(browser, user) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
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
  await page.waitForTimeout(1500);
}

(async () => {
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  const creator = new TronWeb({ fullHost: NODE, privateKey: keys[6] });
  const holder = new TronWeb({ fullHost: NODE, privateKey: keys[7] });
  const browser = await chromium.launch();

  // 1. creator launches with holder rewards in TUSD
  const c = await walletPage(browser, creator);
  await connect(c, APP + '#/create');
  await c.locator('input[type=file]').setInputFiles(IMAGE);
  await c.getByPlaceholder('Red Panda').fill('Reward Panda');
  await c.getByPlaceholder('RPANDA').fill('DIVP');
  await c.getByLabel('Holder rewards share').fill('50');
  await c.locator('select').selectOption({ label: 'TUSD' });
  await c.locator('input[inputmode=numeric]').fill('1000');
  await c.getByText('I will not describe holder rewards').click(); // creator pledge
  await c.getByRole('button', { name: /Launch for/ }).click();
  await c.waitForURL(/#\/t\/T/, { timeout: 60000 });
  const token = c.url().split('/t/')[1];
  console.log('✓ launched reward token:', token);

  // 2. holder buys 2,000 TRX through the UI
  const h = await walletPage(browser, holder);
  await connect(h, APP + '#/t/' + token);
  await h.getByRole('button', { name: '1000 TRX' }).click();
  await h.getByRole('button', { name: /^Buy \$DIVP/ }).click();
  await h.waitForSelector('text=Bought ✓', { timeout: 60000 });
  await h.getByRole('button', { name: '1000 TRX' }).click();
  await h.getByRole('button', { name: /^Buy \$DIVP/ }).click();
  await h.waitForSelector('text=Bought ✓', { timeout: 60000 });
  console.log('✓ holder bought 2,000 TRX');

  // 3. wait for keeper: distribute creator fees, convert TRX -> TUSD
  let claimable = 0n;
  const tc = holder.contract([{ type: 'function', name: 'claimable', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] }], token);
  for (let i = 0; i < 60 && claimable === 0n; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    claimable = BigInt((await tc.claimable(holder.defaultAddress.base58).call()).toString());
  }
  if (claimable === 0n) throw new Error('keeper did not fund rewards');
  console.log(`✓ keeper distributed + converted: holder can claim ${Number(claimable) / 1e6} TUSD`);

  // 4. holder claims in the UI
  await h.reload();
  await h.waitForSelector('text=Holder rewards', { timeout: 15000 });
  await h.waitForTimeout(2000);
  await h.getByRole('button', { name: /^Claim TUSD/ }).click();
  await h.waitForSelector('text=Claimed ✓', { timeout: 60000 });
  const dep = JSON.parse(fs.readFileSync('/tmp/local.json', 'utf8'));
  const tusd = holder.contract([{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] }], dep.testRewardToken);
  const bal = BigInt((await tusd.balanceOf(holder.defaultAddress.base58).call()).toString());
  if (bal < claimable) throw new Error('TUSD not received');
  console.log(`✓ claimed in UI: holder TUSD balance ${Number(bal) / 1e6}`);
  fs.mkdirSync(path.join(__dirname, 'shots'), { recursive: true });
  await h.screenshot({ path: path.join(__dirname, 'shots', 'rewards-token.png'), fullPage: true });
  await browser.close();
})().catch((e) => { console.error('FAIL', e.message.split('\n')[0]); process.exit(1); });
