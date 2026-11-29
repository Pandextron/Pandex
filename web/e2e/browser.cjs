// Browser e2e with a simulated TronLink wallet (keys stay in Node; the page only gets signing callbacks).
// Needs: local node (tronbox/tre), backend on :8787, `vite` dev server on :5173 with VITE_LAUNCHPAD set.
//   node e2e/browser.cjs <launchpadAddress>
const { chromium } = require('playwright');
const path = require('node:path');
const { TronWeb } = require(path.join(__dirname, '../node_modules/tronweb'));

const NODE = 'http://127.0.0.1:9090';
const API = 'http://127.0.0.1:8787';
const APP = 'http://localhost:5173/';
const LAUNCHPAD = process.argv[2];

(async () => {
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  const user = new TronWeb({ fullHost: NODE, privateKey: keys[1] });
  const creator = new TronWeb({ fullHost: NODE, privateKey: keys[2] });
  const address = user.defaultAddress.base58;

  // Create a token to trade (as another account) directly on-chain.
  const pad = await creator.contract().at(LAUNCHPAD);
  const txid = await pad.createToken('Browser Panda', 'BPANDA', '0x' + '33'.repeat(32), 0, Math.floor(Date.now() / 1000) + 600).send({ callValue: 20_000_000, feeLimit: 1e9 });
  let info;
  for (let i = 0; i < 40 && !info?.id; i++) { info = await creator.trx.getTransactionInfo(txid); await new Promise((r) => setTimeout(r, 300)); }
  const topic = creator.sha3('TokenCreated(address,address,string,string,bytes32)').slice(2);
  const tokenAddr = creator.address.fromHex('41' + info.log.find((l) => l.topics[0] === topic).topics[1].slice(24));
  console.log('token for browser test:', tokenAddr);

  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1, viewport: { width: 1100, height: 900 } });
  page.on('console', (m) => { if (m.type() === 'error') console.log('[page error]', m.text()); });
  await page.exposeFunction('__signMsg', (m) => user.trx.signMessageV2(m));
  await page.exposeFunction('__signTx', (tx) => user.trx.sign(tx));
  await page.addInitScript(({ address, hex, node }) => {
    const tronWeb = {
      ready: true,
      defaultAddress: { base58: address, hex },
      fullNode: { host: node }, solidityNode: { host: node }, eventServer: { host: node },
      trx: { sign: (tx) => window.__signTx(tx), signMessageV2: (m) => window.__signMsg(m) },
    };
    const listeners = {};
    window.tron = {
      isTronLink: true,
      tronWeb,
      request: async ({ method }) => {
        if (method === 'eth_requestAccounts' || method === 'tron_requestAccounts') return [address];
        if (method === 'eth_chainId' || method === 'tron_chainId') return '0xcd8690dc';
        return null;
      },
      on: (e, f) => { (listeners[e] = listeners[e] || []).push(f); },
      removeListener: () => {},
    };
  }, { address, hex: user.defaultAddress.hex, node: NODE });

  await page.goto(APP);
  await page.getByRole('button', { name: /select wallet|connect/i }).first().click();
  await page.getByText('TronLink', { exact: false }).first().click();
  await page.waitForFunction((a) => document.body.innerText.includes(a), address, { timeout: 15000 });
  console.log('✓ wallet connected in UI:', address);

  await page.getByRole('button', { name: 'Sign in with wallet' }).click();
  await page.waitForSelector('text=Signed in as', { timeout: 15000 });
  console.log('✓ signed in (backend verified the wallet signature)');

  await page.getByPlaceholder('Token address (T…)').fill(tokenAddr);
  await page.getByPlaceholder('TRX').fill('25');
  await page.getByRole('button', { name: /Quote & buy/ }).click();
  await page.waitForSelector('text=buy sent:', { timeout: 20000 });
  console.log('✓ buy signed by wallet and broadcast');
  await page.screenshot({ path: path.join(__dirname, 'dev-panel.png') });

  // Backend should index the trade (solidified blocks).
  let tok;
  for (let i = 0; i < 40; i++) {
    tok = await (await fetch(`${API}/tokens/${tokenAddr}`)).json();
    if (tok.trades >= 1) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!(tok.trades >= 1)) throw new Error('trade not indexed: ' + JSON.stringify(tok));
  console.log(`✓ backend indexed the browser trade: trades=${tok.trades}, progress=${(tok.progress * 100).toFixed(3)}%, mcap=$${tok.mcapUsd.toFixed(0)}`);
  await browser.close();
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
