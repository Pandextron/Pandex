// v3 through the real UI: launch with holders + burn + creator wallet, pay with USDT (USDT labelled USDT),
// keeper distributes and auto-pays holders, the fee admin holds burns / schedules a routing change /
// hands the role over, and the new admin accepts.
//   node e2e/v3-e2e.cjs <imagePath> <shotsDir>   (needs dev-stack, backend with keeper + ZAP_ADDRESS, vite dev server)
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const { TronWeb } = require(path.join(__dirname, '../node_modules/tronweb'));

const NODE = 'http://127.0.0.1:9090';
const APP = 'http://localhost:5173/';
const IMAGE = process.argv[2];
const SHOTS = process.argv[3] || path.join(__dirname, 'shots');
const DEP = JSON.parse(fs.readFileSync(path.join(__dirname, '../../contracts/deployments/local.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function walletPage(browser, user) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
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

const panel = (page, title) => page.locator('section.panel', { has: page.locator('h2', { hasText: title }) });

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  const owner = new TronWeb({ fullHost: NODE, privateKey: keys[0] });
  const creator = new TronWeb({ fullHost: NODE, privateKey: keys[6] });
  const holder = new TronWeb({ fullHost: NODE, privateKey: keys[7] });
  const tusd = await owner.contract().at(DEP.testRewardToken);
  await tusd.mint(holder.defaultAddress.base58, 500_000_000).send({ feeLimit: 100e6 });
  const browser = await chromium.launch();

  // 1. launch: 40% holders (TRX, min 1,000), 20% burn, 40% creator wallet
  const c = await walletPage(browser, creator);
  await connect(c, APP + '#/create');
  await c.locator('input[type=file]').setInputFiles(IMAGE);
  await c.getByPlaceholder('Red Panda').fill('Admin Panda');
  await c.getByPlaceholder('RPANDA').fill('ADMN');
  await c.getByLabel('Wallet 1 %').fill('40');
  await c.getByLabel('Holders %').fill('40');
  await c.getByLabel('Burn %').fill('20');
  await c.locator('input[inputmode=numeric]').last().fill('1000');
  await c.getByText('I will not describe holder rewards').click();
  await c.getByRole('button', { name: /Launch for/ }).click();
  await c.waitForURL(/#\/t\/T/, { timeout: 90000 });
  const token = c.url().split('/t/')[1];
  console.log('✓ launched', token);

  // 2. holder pays with USDT (approve + zap buy), then buys with TRX
  const h = await walletPage(browser, holder);
  await connect(h, APP + '#/t/' + token);
  await h.waitForSelector('text=Pay with', { timeout: 30000 });
  await panel(h, 'Trade').getByRole('radio', { name: 'USDT' }).click();
  await h.locator('.quick button').nth(1).click();
  await h.waitForTimeout(800);
  await panel(h, 'Trade').screenshot({ path: path.join(SHOTS, 'v3-pay-usdt.png') });
  await h.getByRole('button', { name: /^Buy \$ADMN/ }).click();
  await h.waitForSelector('text=Bought ✓', { timeout: 90000 });
  console.log('✓ bought with USDT');
  await panel(h, 'Trade').getByRole('radio', { name: 'TRX' }).click();
  await h.getByRole('button', { name: '1,000 TRX' }).click();
  await h.getByRole('button', { name: /^Buy \$ADMN/ }).click();
  await h.waitForSelector('text=Bought ✓', { timeout: 90000 });
  await h.getByRole('button', { name: '1,000 TRX' }).click();
  await h.getByRole('button', { name: /^Buy \$ADMN/ }).click();
  await h.waitForTimeout(6000);
  console.log('✓ bought with TRX');

  // 3. keeper distributes (min 1 TRX) and then auto-pays the holder (min 2 TRX)
  const RT_ABI = JSON.parse(fs.readFileSync(path.join(__dirname, '../../contracts/build/PandexRewardToken.json'), 'utf8')).abi;
  const rt = holder.contract(RT_ABI, token);
  let paid = false;
  for (let i = 0; i < 40 && !paid; i++) {
    await sleep(5000);
    const w = BigInt((await rt.withdrawn(holder.defaultAddress.base58).call()).toString());
    paid = w > 0n;
  }
  console.log(paid ? '✓ keeper auto-paid holder rewards' : '✗ no automatic payout seen');
  await h.reload();
  await h.waitForTimeout(3000);
  await panel(h, 'Holder rewards').screenshot({ path: path.join(SHOTS, 'v3-rewards.png') });

  // 4. fee manager (Manage page): save burns, schedule a change (burn -> holders), offer handover
  await c.reload();
  await c.waitForTimeout(3000);
  await c.getByRole('link', { name: /Manage fees/ }).click();
  await c.waitForSelector('text=1 · Where fees go');
  await c.getByText('Save up, burn when I choose').click();
  await c.waitForSelector('text=Burns are saved up ✓', { timeout: 60000 });
  await c.getByLabel('Holders %').fill('60');
  await c.getByLabel('Burn %').fill('0');
  await c.getByRole('button', { name: 'Save change' }).click();
  await c.waitForSelector('text=Change scheduled ✓', { timeout: 60000 });
  console.log('✓ routing change scheduled (burn -> holders, 24h)');
  await c.getByLabel('Holders %').fill('30');
  await c.getByLabel('Burn %').fill('0');
  const saveDisabled = await c.getByRole('button', { name: 'Save change' }).isDisabled();
  console.log(saveDisabled ? '✓ lowering burn + holders is blocked in the UI' : '✗ lowering was allowed');
  await c.getByPlaceholder('New manager wallet (T…)').fill(holder.defaultAddress.base58);
  await c.getByRole('button', { name: 'Offer' }).click();
  await c.waitForSelector('text=Handover offered ✓', { timeout: 60000 });
  await c.waitForTimeout(1500);
  await c.screenshot({ path: path.join(SHOTS, 'v3-admin.png'), fullPage: true });

  // 5. new admin accepts
  await h.reload();
  await h.getByRole('button', { name: /Accept: become this token/ }).click();
  await h.waitForSelector('text=You now manage this token ✓', { timeout: 60000 });
  await h.waitForTimeout(2000);
  const adminNow = TronWeb.address.fromHex((await holder.contract(JSON.parse(fs.readFileSync(path.join(__dirname, '../../contracts/build/PandexLaunchpad.json'), 'utf8')).abi, DEP.launchpad).feeAdmin(token).call()));
  console.log(adminNow === holder.defaultAddress.base58 ? '✓ handover accepted' : '✗ admin is ' + adminNow);
  await panel(h, 'Creator fees').screenshot({ path: path.join(SHOTS, 'v3-new-admin.png') });

  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
