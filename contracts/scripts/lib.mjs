// Shared helpers: compile with solc, connect TronWeb, deploy, wait for receipts.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import solc from 'solc';
import { TronWeb } from 'tronweb';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function compile() {
  const files = {};
  for (const dir of ['src', 'test']) {
    for (const f of fs.readdirSync(path.join(ROOT, dir))) {
      if (f.endsWith('.sol')) files[`${dir}/${f}`] = { content: fs.readFileSync(path.join(ROOT, dir, f), 'utf8') };
    }
  }
  const input = {
    language: 'Solidity',
    sources: files,
    settings: {
      optimizer: { enabled: true, runs: 200 },
      viaIR: true, // needed for createToken's fee-config params (stack depth)
      evmVersion: 'paris', // conservative for TVM
      outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
    },
  };
  const findImports = (p) => {
    const full = path.join(ROOT, p);
    return fs.existsSync(full) ? { contents: fs.readFileSync(full, 'utf8') } : { error: 'not found: ' + p };
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input), { import: findImports }));
  const errors = (out.errors || []).filter((e) => e.severity === 'error');
  if (errors.length) throw new Error(errors.map((e) => e.formattedMessage).join('\n'));
  const artifacts = {};
  for (const [file, cs] of Object.entries(out.contracts)) {
    for (const [name, c] of Object.entries(cs)) artifacts[name] = { abi: c.abi, bytecode: c.evm.bytecode.object, file };
  }
  fs.mkdirSync(path.join(ROOT, 'build'), { recursive: true });
  for (const [name, a] of Object.entries(artifacts)) {
    fs.writeFileSync(path.join(ROOT, 'build', `${name}.json`), JSON.stringify(a, null, 2));
  }
  return artifacts;
}

export function tronWeb(fullHost, privateKey) {
  return new TronWeb({ fullHost, privateKey });
}

export async function waitReceipt(tw, txid, tries = 240) {
  for (let i = 0; i < tries; i++) {
    const r = await tw.trx.getTransactionInfo(txid);
    if (r && r.id) return r;
    await new Promise((s) => setTimeout(s, 500));
  }
  throw new Error('no receipt for ' + txid);
}

/** Deploy a contract. userFeePercentage = share of energy paid by callers (TRON energy sharing). */
export async function deploy(tw, artifact, parameters, { userFeePercentage = 100, originEnergyLimit = 10_000_000, feeLimit = 1_000_000_000, callValue = 0 } = {}) {
  const tx = await tw.transactionBuilder.createSmartContract(
    { abi: artifact.abi, bytecode: artifact.bytecode, feeLimit, callValue, userFeePercentage, originEnergyLimit, parameters },
    tw.defaultAddress.hex,
  );
  const signed = await tw.trx.sign(tx);
  const sent = await tw.trx.sendRawTransaction(signed);
  if (!sent.result) throw new Error('deploy broadcast failed: ' + JSON.stringify(sent));
  const r = await waitReceipt(tw, sent.txid);
  if (r.receipt?.result && r.receipt.result !== 'SUCCESS') throw new Error('deploy failed: ' + r.receipt.result);
  return { address: tw.address.fromHex(r.contract_address), receipt: r };
}

/** Send a contract call and return its receipt; throws with the revert reason on failure. */
export async function send(tw, contract, method, args, opts = {}) {
  const txid = await contract[method](...args).send({ feeLimit: 1_000_000_000, shouldPollResponse: false, ...opts });
  const r = await waitReceipt(tw, txid);
  if (r.receipt?.result !== 'SUCCESS') {
    const reason = r.contractResult?.[0] ? decodeRevert(r.contractResult[0]) : r.resMessage ? Buffer.from(r.resMessage, 'hex').toString() : '';
    const err = new Error(`${method} failed: ${r.receipt?.result} ${reason}`);
    err.receipt = r;
    throw err;
  }
  return r;
}

export function decodeRevert(hex) {
  // Error(string) selector 0x08c379a0
  if (!hex || !hex.startsWith('08c379a0')) return hex || '';
  const len = parseInt(hex.slice(8 + 64, 8 + 128), 16);
  return Buffer.from(hex.slice(8 + 128, 8 + 128 + len * 2), 'hex').toString();
}
