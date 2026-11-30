import { useCallback, useMemo } from 'react';
import { TronWeb } from 'tronweb';
import { useWallet } from '@tronweb3/tronwallet-adapter-react-hooks';
import { config } from '../config';

const SUN = 1_000_000;
const FEE_LIMIT = 300 * SUN; // max TRX the user can burn for energy on one call
const deadline = () => Math.floor(Date.now() / 1000) + 120;

/**
 * Builds launchpad transactions with TronWeb, has the connected wallet sign them, and broadcasts.
 * The wallet only ever signs; keys never touch the app.
 */
export function useLaunchpad() {
  const { address, signTransaction } = useWallet();
  const tw = useMemo(() => new TronWeb({ fullHost: config.tronNode }), []);

  const call = useCallback(
    async (fn: string, params: { type: string; value: unknown }[], callValueSun = 0) => {
      if (!address) throw new Error('Connect a wallet first');
      if (!config.launchpad) throw new Error('Launchpad address not configured');
      const { transaction, result } = await tw.transactionBuilder.triggerSmartContract(
        config.launchpad,
        fn,
        { feeLimit: FEE_LIMIT, callValue: callValueSun },
        params,
        address,
      );
      if (!result?.result) throw new Error('Could not build transaction');
      const signed = await signTransaction(transaction);
      const sent = await tw.trx.sendRawTransaction(signed);
      if (!sent.result) throw new Error('Broadcast failed: ' + (sent.code ?? 'unknown'));
      return sent.txid as string;
    },
    [address, signTransaction, tw],
  );

  /** Read-only quote straight from the contract (no wallet needed). */
  const quoteBuy = useCallback(
    async (token: string, trxIn: number) => {
      const r = await tw.transactionBuilder.triggerConstantContract(
        config.launchpad,
        'quoteBuy(address,uint256)',
        {},
        [
          { type: 'address', value: token },
          { type: 'uint256', value: Math.floor(trxIn * SUN) },
        ],
        config.launchpad,
      );
      const hex = r.constant_result?.[0];
      if (!hex || (r as { result?: { result?: boolean } }).result?.result === false) throw new Error(explainRevert(hex));
      return { tokensOut: BigInt('0x' + hex.slice(0, 64)), fee: BigInt('0x' + hex.slice(64, 128)), refund: BigInt('0x' + hex.slice(128, 192)) };
    },
    [tw],
  );

  const buy = useCallback(
    (token: string, trxIn: number, minTokensOut: bigint) =>
      call(
        'buy(address,uint256,uint256)',
        [
          { type: 'address', value: token },
          { type: 'uint256', value: minTokensOut.toString() },
          { type: 'uint256', value: deadline() },
        ],
        Math.floor(trxIn * SUN),
      ),
    [call],
  );

  const sell = useCallback(
    (token: string, tokenAmount: bigint, minTrxOut: bigint) =>
      call('sell(address,uint256,uint256,uint256)', [
        { type: 'address', value: token },
        { type: 'uint256', value: tokenAmount.toString() },
        { type: 'uint256', value: minTrxOut.toString() },
        { type: 'uint256', value: deadline() },
      ]),
    [call],
  );

  /**
   * Launch a token. `fees` routes the creator's share of every trade (immutable after launch):
   * up to 3 wallets plus an optional buyback-and-burn share; bps must add up to 10,000.
   * Omit `fees` to send 100% to the creator.
   */
  const createToken = useCallback(
    (name: string, symbol: string, metadataHash: string, createFeeTrx: number, initialBuyTrx = 0, fees?: FeeRouting) => {
      const f: FeeRouting = fees ?? { recipients: [], burnBps: 0 };
      validateFeeRouting(f);
      return call(
        'createToken(string,string,bytes32,address[],uint16[],uint16,uint16,address,uint256,uint256,uint256)',
        [
          { type: 'string', value: name },
          { type: 'string', value: symbol },
          { type: 'bytes32', value: metadataHash },
          { type: 'address[]', value: f.recipients.map((r) => r.address) },
          { type: 'uint16[]', value: f.recipients.map((r) => r.bps) },
          { type: 'uint16', value: f.burnBps },
          { type: 'uint16', value: f.holderBps ?? 0 },
          { type: 'address', value: f.rewardToken && f.rewardToken !== 'TRX' ? f.rewardToken : ZERO_ADDRESS },
          { type: 'uint256', value: ((BigInt(Math.floor(f.minHolderTokens ?? 0)) * 10n ** 18n)).toString() },
          { type: 'uint256', value: 0 },
          { type: 'uint256', value: deadline() },
        ],
        Math.floor((createFeeTrx + initialBuyTrx) * SUN),
      );
    },
    [call],
  );

  /** Anyone can push a token's accumulated creator fees out to its recipients (and run the buyback-burn). */
  const distributeCreatorFees = useCallback(
    (token: string) => call('distributeCreatorFees(address)', [{ type: 'address', value: token }]),
    [call],
  );

  const quoteSell = useCallback(
    async (token: string, tokenAmount: bigint) => {
      const r = await tw.transactionBuilder.triggerConstantContract(
        config.launchpad,
        'quoteSell(address,uint256)',
        {},
        [
          { type: 'address', value: token },
          { type: 'uint256', value: tokenAmount.toString() },
        ],
        config.launchpad,
      );
      const hex = r.constant_result?.[0];
      if (!hex || (r as { result?: { result?: boolean } }).result?.result === false) throw new Error(explainRevert(hex));
      return { trxOut: BigInt('0x' + hex.slice(0, 64)), fee: BigInt('0x' + hex.slice(64, 128)) };
    },
    [tw],
  );

  const tokenBalance = useCallback(
    async (token: string, owner: string) => {
      const r = await tw.transactionBuilder.triggerConstantContract(token, 'balanceOf(address)', {}, [{ type: 'address', value: owner }], owner);
      const hex = r.constant_result?.[0];
      return hex ? BigInt('0x' + hex) : 0n;
    },
    [tw],
  );

  const trxBalance = useCallback(async (owner: string) => BigInt(await tw.trx.getBalance(owner)), [tw]);

  /** Poll until the transaction is in a block; returns true on SUCCESS. */
  /**
   * Wait until the transaction is in a block (first confirmation, ~3 s on TRON) — not full finality (~1 min).
   * Reads the full node's view; falls back to the solidity node. Explains energy failures in plain words.
   */
  const waitTx = useCallback(
    async (txid: string, timeoutMs = 120_000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        const info =
          (await tw.trx.getUnconfirmedTransactionInfo(txid).catch(() => null)) ??
          (await tw.trx.getTransactionInfo(txid).catch(() => null));
        if (info && (info as { id?: string }).id) {
          const res = (info as { receipt?: { result?: string } }).receipt?.result;
          if (res === 'OUT_OF_ENERGY') throw new Error('Not enough TRX to pay the network fee (energy). The transaction was cancelled and its energy cost was burned.');
          if (res && res !== 'SUCCESS') throw new Error('Transaction failed: ' + res);
          return info as { log?: { topics: string[] }[] };
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      throw new Error('Still not confirmed after 2 minutes. Check the transaction on Tronscan.');
    },
    [tw],
  );

  /** Holder rewards waiting for `holder` (raw units of the reward token). */
  const claimable = useCallback(
    async (token: string, holder: string) => {
      const r = await tw.transactionBuilder.triggerConstantContract(token, 'claimable(address)', {}, [{ type: 'address', value: holder }], holder);
      const hex = r.constant_result?.[0];
      return hex ? BigInt('0x' + hex) : 0n;
    },
    [tw],
  );

  const claimRewards = useCallback(
    async (token: string) => {
      if (!address) throw new Error('Connect a wallet first');
      const { transaction, result } = await tw.transactionBuilder.triggerSmartContract(token, 'claim()', { feeLimit: FEE_LIMIT }, [], address);
      if (!result?.result) throw new Error('Could not build transaction');
      const signed = await signTransaction(transaction);
      const sent = await tw.trx.sendRawTransaction(signed);
      if (!sent.result) throw new Error('Broadcast failed');
      return sent.txid as string;
    },
    [address, signTransaction, tw],
  );

  /** TRX waiting in a token's creator pot (sun). */
  const creatorPot = useCallback(
    async (token: string) => {
      const r = await tw.transactionBuilder.triggerConstantContract(config.launchpad, 'creatorPot(address)', {}, [{ type: 'address', value: token }], config.launchpad);
      const hex = r.constant_result?.[0];
      return hex ? BigInt('0x' + hex) : 0n;
    },
    [tw],
  );

  return { quoteBuy, quoteSell, buy, sell, createToken, distributeCreatorFees, tokenBalance, trxBalance, waitTx, claimable, claimRewards, creatorPot, tw };
}

const ZERO_ADDRESS = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb';

export interface FeeRouting {
  recipients: { address: string; bps: number }[];
  burnBps: number;
  /** Share of creator fees paid to holders (bps). 0 = standard token. */
  holderBps?: number;
  /** 'TRX' or an allowlisted reward token address. */
  rewardToken?: string;
  /** Whole tokens a holder needs to earn rewards (max 10,000,000 = 1% of supply). */
  minHolderTokens?: number;
}

/** Mirrors the contract's checks so users see errors before signing. */
export function validateFeeRouting(f: FeeRouting) {
  if (f.recipients.length > 3) throw new Error('Up to 3 fee recipients');
  const seen = new Set<string>();
  const holderBps = f.holderBps ?? 0;
  if (holderBps < 0 || holderBps > 10_000) throw new Error('Holder rewards must be 0-100%');
  if (holderBps > 0 && (f.minHolderTokens ?? 0) > 10_000_000) throw new Error('Minimum holding can be at most 10,000,000 tokens (1%)');
  let sum = f.burnBps + holderBps;
  for (const r of f.recipients) {
    if (!TronWeb.isAddress(r.address)) throw new Error(`Invalid address: ${r.address}`);
    if (r.address === config.launchpad) throw new Error('Recipient cannot be the launchpad');
    if (seen.has(r.address)) throw new Error('Duplicate recipient');
    if (!(r.bps > 0)) throw new Error('Each recipient needs a share above 0%');
    seen.add(r.address);
    sum += r.bps;
  }
  if (f.recipients.length > 0 && sum !== 10_000) throw new Error('Fee shares must add up to 100%');
  if (f.recipients.length === 0 && (f.burnBps < 0 || f.burnBps + holderBps > 10_000)) throw new Error('Burn + holder shares must be 0-100%');
}

/** Apply slippage tolerance (e.g. 0.02 = 2%) to a quoted output. */
export function withSlippage(amount: bigint, tolerance: number): bigint {
  return (amount * BigInt(Math.floor((1 - tolerance) * 10_000))) / 10_000n;
}

/** Turn a contract revert into a message people understand. */
export function explainRevert(hex?: string): string {
  let reason = '';
  if (hex && hex.startsWith('08c379a0')) {
    try {
      const len = parseInt(hex.slice(8 + 64, 8 + 128), 16);
      const bytes = hex.slice(8 + 128, 8 + 128 + len * 2).match(/../g) ?? [];
      reason = decodeURIComponent(bytes.map((b) => '%' + b).join(''));
    } catch { /* ignore */ }
  }
  const map: Record<string, string> = {
    'unavailable': 'This token is not on the current Pandex launchpad (or its curve is complete).',
    'unknown token': 'This token is not on the current Pandex launchpad.',
    'curve complete': 'The bonding curve is complete. Trading moves to SunSwap after graduation.',
    'slippage': 'Price moved more than your max slippage. Try again or raise slippage.',
    'expired': 'The transaction took too long. Please try again.',
    'create fee': 'Not enough TRX for the launch fee.',
    'paused': 'New launches are temporarily paused.',
    'nothing to claim': 'Nothing to claim yet.',
  };
  return map[reason] ?? (reason ? `Transaction would fail: ${reason}` : 'Transaction would fail (the contract rejected it).');
}
