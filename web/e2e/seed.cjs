// Seed a local stack with realistic tokens/trades through the real API + contracts (for UI work).
//   node e2e/seed.cjs <deployments/local.json> <imageDir>
const fs = require('node:fs');
const path = require('node:path');
const { TronWeb } = require(path.join(__dirname, '../node_modules/tronweb'));

const NODE = 'http://127.0.0.1:9090';
const API = 'http://127.0.0.1:8787';
const dep = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const imgDir = process.argv[3];
const TOKEN_ABI = JSON.parse(fs.readFileSync(path.join(__dirname, '../../contracts/build/PandexToken.json'), 'utf8')).abi;
const SUN = 1_000_000;
const ZERO = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'; // zero address (no holder rewards)
const dl = () => Math.floor(Date.now() / 1000) + 600;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TOKENS = [
  { name: 'Red Panda', symbol: 'RPANDA', description: 'The original. Red means up.', buys: [8000, 12000, 3000, 25000, 9000, 15000, 22000], sells: 2 },
  { name: 'Bamboo Moon', symbol: 'BAMBOO', description: 'From bamboo to the moon. Community-run.', buys: [2000, 4000, 1500, 6000], sells: 1 },
  { name: 'Kung Fu Bear', symbol: 'KUNGFU', description: 'Black belt in diamond hands.', buys: [500, 900, 1200], sells: 1 },
  { name: 'Lucky Koi', symbol: 'KOI', description: '转发锦鲤 — repost for luck.', buys: [3000, 2500, 7000, 1000], sells: 2 },
  { name: 'Justin Banana', symbol: 'NANA', description: 'Duct-taped to the chart.', buys: [800, 400], sells: 0 },
  { name: 'Dragon Energy', symbol: 'QI', description: 'Powered by TRON energy. 气', buys: [1500, 3500, 2200], sells: 1 },
  { name: 'Panda Express Pass', symbol: 'PASS', description: 'Graduated. Liquidity locked forever.', buys: [], fill: true },
  { name: 'Sleepy Cub', symbol: 'CUB', description: '', buys: [150], sells: 0 },
];

async function tx(tw, p) {
  const id = await p;
  for (let i = 0; i < 60; i++) {
    const info = await tw.trx.getTransactionInfo(id);
    if (info && info.id) {
      if (info.receipt && info.receipt.result && info.receipt.result !== 'SUCCESS') throw new Error('tx failed ' + info.receipt.result);
      return info;
    }
    await sleep(300);
  }
  throw new Error('timeout');
}

(async () => {
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  const wallets = keys.slice(1, 10).map((k) => new TronWeb({ fullHost: NODE, privateKey: k }));
  const topic = wallets[0].sha3('TokenCreated(address,address,string,string,bytes32)').slice(2);

  for (let i = 0; i < TOKENS.length; i++) {
    const t = TOKENS[i];
    const creator = wallets[i % wallets.length];
    const address = creator.defaultAddress.base58;
    // sign in
    const n = await (await fetch(API + '/auth/nonce', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address }) })).json();
    const signature = await creator.trx.signMessageV2(n.message);
    const { token } = await (await fetch(API + '/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address, nonce: n.nonce, signature }) })).json();
    // metadata
    const fd = new FormData();
    fd.set('name', t.name); fd.set('symbol', t.symbol); fd.set('description', t.description);
    fd.set('twitter', 'https://x.com/pandex'); fd.set('website', 'https://pandex.fun');
    fd.set('image', new Blob([fs.readFileSync(path.join(imgDir, `${i % 8}.png`))]), 'p.png');
    const meta = await (await fetch(API + '/metadata', { method: 'POST', body: fd, headers: { authorization: 'Bearer ' + token } })).json();
    if (!meta.metadataHash) throw new Error('metadata: ' + JSON.stringify(meta));
    // launch (token 1 routes fees: 70% creator, 10% partner, 20% burn)
    const pad = await creator.contract().at(dep.launchpad);
    const routing = i === 1 ? [[address, wallets[8].defaultAddress.base58], [7000, 1000], 2000] : [[], [], 0];
    const info = await tx(creator, pad.createToken(t.name, t.symbol, meta.metadataHash, ...routing, 0, ZERO, 0, 0, dl()).send({ callValue: 20 * SUN + 500 * SUN, feeLimit: 1e9 }));
    const tokenAddr = creator.address.fromHex('41' + info.log.find((l) => l.topics[0] === topic).topics[1].slice(24));
    console.log(`${t.symbol} ${tokenAddr}`);

    for (let b = 0; b < (t.buys || []).length; b++) {
      const w = wallets[(i + b + 1) % wallets.length];
      const p = await w.contract().at(dep.launchpad);
      await tx(w, p.buy(tokenAddr, 0, dl()).send({ callValue: t.buys[b] * SUN, feeLimit: 1e9 }));
    }
    for (let s = 0; s < (t.sells || 0); s++) {
      const w = wallets[(i + s + 1) % wallets.length];
      const tk = w.contract(TOKEN_ABI, tokenAddr);
      const bal = BigInt((await tk.balanceOf(w.defaultAddress.base58).call()).toString());
      if (bal > 0n) {
        const p = await w.contract().at(dep.launchpad);
        await tx(w, p.sell(tokenAddr, (bal / 3n).toString(), 0, dl()).send({ feeLimit: 1e9 }));
      }
    }
    if (i === 1) { const p = await creator.contract().at(dep.launchpad); await tx(creator, p.distributeCreatorFees(tokenAddr).send({ feeLimit: 1e9 })); }
    if (t.fill) {
      const w = wallets[7];
      const p = await w.contract().at(dep.launchpad);
      await tx(w, p.buy(tokenAddr, 0, dl()).send({ callValue: 110_000 * SUN, feeLimit: 1e9 }));
      const mig = await w.contract().at(dep.migrator);
      await tx(w, mig.createPool(tokenAddr).send({ feeLimit: 1e9 }));
      await tx(w, p.graduate(tokenAddr).send({ feeLimit: 1e9 }));
      console.log('  graduated to V3');
    }
  }
})().catch((e) => { console.error(e); process.exit(1); });
