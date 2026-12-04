import { useCallback, useMemo } from 'react';
import { TronWeb } from 'tronweb';
import { useWallet } from '@tronweb3/tronwallet-adapter-react-hooks';
import { config } from '../config';
import { t } from '../lib/i18n';

const SUN = 1_000_000;
const FEE_LIMIT = 300 * SUN; // fee cap when the energy could not be measured
const MAX_FEE_LIMIT = 2_000 * SUN; // never let one call burn more than this
const deadline = () => Math.floor(Date.now() / 1000) + 120;

/**
 * Builds launchpad transactions with TronWeb, has the connected wallet sign them, and broadcasts.
 * The wallet only ever signs; keys never touch the app.
 */
export function useLaunchpad() {
  const { address, signTransaction } = useWallet();
  const tw = useMemo(() => new TronWeb({ fullHost: config.tronNode }), []);

  /** Rehearse a call on the node. reverted: the contract would reject it (data = revert data, may carry a reason).
   *  null: the node could not be asked (network); the caller then proceeds without the rehearsal. */
  const dryRun = useCallback(
    async (contract: string, fn: string, params: { type: string; value: unknown }[], from: string, callValueSun = 0) => {
      try {
        const toHex = (a: unknown) => '0x' + TronWeb.address.toHex(String(a)).slice(2);
        const types = params.map((x) => x.type);
        const values = params.map((x) => (x.type === 'address' ? toHex(x.value) : x.type === 'address[]' ? (x.value as string[]).map(toHex) : x.value));
        const parameter = types.length ? tw.utils.abi.encodeParams(types, values).slice(2) : '';
        const r = await fetch(config.tronNode + '/wallet/triggerconstantcontract', {
          method: 'POST',
          body: JSON.stringify({ owner_address: from, contract_address: contract, function_selector: fn, parameter, call_value: callValueSun, visible: true }),
        }).then((x) => x.json()) as { result?: { result?: boolean; message?: string }; constant_result?: string[]; energy_used?: number; transaction?: { ret?: { ret?: string }[] } };
        const failed = r.result?.result === false || (r.transaction?.ret ?? []).some((x) => x.ret === 'FAILED');
        const msg = r.result?.message ? (() => { try { return decodeURIComponent((r.result!.message!.match(/../g) ?? []).map((b) => '%' + b).join('')); } catch { return r.result!.message!; } })() : '';
        const reverted = failed && (/REVERT/i.test(msg) || (r.constant_result?.[0] ?? '').startsWith('08c379a0') || (r.transaction?.ret ?? []).some((x) => x.ret === 'FAILED'));
        if (failed && !reverted) return null; // node-side problem, not the contract
        return { reverted, data: r.constant_result?.[0] ?? '', energy_used: r.energy_used ?? 0 };
      } catch {
        return null;
      }
    },
    [tw],
  );

  const callOn = useCallback(
    async (contract: string, fn: string, params: { type: string; value: unknown }[], callValueSun = 0) => {
      if (!address) throw new Error(t('Connect a wallet first'));
      if (!contract) throw new Error('Contract address not configured');
      // Dry-run first so a doomed transaction never costs the user anything.
      const [sim, bal, res, chain] = await Promise.all([
        dryRun(contract, fn, params, address, callValueSun),
        tw.trx.getBalance(address).then(Number).catch(() => Number.MAX_SAFE_INTEGER),
        tw.trx.getAccountResources(address).catch(() => ({} as Record<string, number>)),
        tw.trx.getChainParameters().catch(() => [] as { key: string; value?: number }[]),
      ]);
      // A rehearsal that reverts means the real transaction would fail: never send it (it would still cost a fee).
      if (sim?.reverted) throw new Error(explainRevert(sim.data));
      // The FULL cost up front: amount sent + network fee (measured energy +20%, minus the wallet's own energy) +
      // bandwidth. A transaction that runs out of energy fails and still burns its fee, so never send one the
      // wallet cannot pay for.
      const energy = Number(sim?.energy_used ?? 0);
      const price = (chain as { key: string; value?: number }[]).find((x) => x.key === 'getEnergyFee')?.value ?? 100;
      const r = res as Record<string, number>;
      const ownEnergy = Math.max(0, (r.EnergyLimit ?? 0) - (r.EnergyUsed ?? 0));
      const feeSun = Math.ceil(Math.max(0, energy * 1.2 - ownEnergy) * price) + 1 * SUN;
      if (bal < callValueSun + feeSun) {
        throw new Error(callValueSun > 0
          ? t('Not enough TRX: this needs {n} TRX plus about {f} TRX in network fees, and you have {b} TRX.', { n: (callValueSun / SUN).toFixed(2), f: (feeSun / SUN).toFixed(1), b: (bal / SUN).toFixed(2) })
          : t('Not enough TRX for the network fee: this needs about {f} TRX, and you have {b} TRX.', { f: (feeSun / SUN).toFixed(1), b: (bal / SUN).toFixed(2) }));
      }
      // Fee cap sized to this transaction (+30%), so expensive actions do not hit a fixed cap and fail half-way.
      const feeLimit = energy > 0 ? Math.min(Math.max(Math.ceil(energy * 1.3 * price), 20 * SUN), MAX_FEE_LIMIT) : FEE_LIMIT;
      const { transaction, result } = await tw.transactionBuilder.triggerSmartContract(
        contract,
        fn,
        { feeLimit, callValue: callValueSun },
        params,
        address,
      );
      if (!result?.result) throw new Error(t('Could not build transaction'));
      const signed = await signTransaction(transaction);
      const sent = await tw.trx.sendRawTransaction(signed);
      if (!sent.result) throw new Error(explainBroadcast(sent.code, sent.message));
      return sent.txid as string;
    },
    [address, dryRun, signTransaction, tw],
  );
  const call = useCallback(
    (fn: string, params: { type: string; value: unknown }[], callValueSun = 0) => callOn(config.launchpad, fn, params, callValueSun),
    [callOn],
  );

  /** Read-only call; returns the raw hex result ('' on failure). */
  const read = useCallback(
    async (contract: string, fn: string, params: { type: string; value: unknown }[] = [], from?: string) => {
      const r = await tw.transactionBuilder.triggerConstantContract(contract, fn, {}, params, from ?? contract);
      return r.constant_result?.[0] ?? '';
    },
    [tw],
  );

  /** Read-only quote straight from the contract (no wallet needed). */
  const quoteBuy = useCallback(
    /** trxIn: TRX as a number, or a raw amount (bigint) of the curve asset (pair token for paired tokens). */
    async (token: string, trxIn: number | bigint) => {
      const r = await tw.transactionBuilder.triggerConstantContract(
        config.launchpad,
        'quoteBuy(address,uint256)',
        {},
        [
          { type: 'address', value: token },
          { type: 'uint256', value: typeof trxIn === 'bigint' ? trxIn.toString() : Math.floor(trxIn * SUN) },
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
    (name: string, symbol: string, metadataHash: string, createFeeTrx: number, initialBuyTrx = 0, fees?: FeeRouting, lockFees = false) => {
      const f: FeeRouting = fees ?? { recipients: [], burnBps: 0 };
      validateFeeRouting(f);
      return call(
        (lockFees ? 'createTokenLocked' : 'createToken') + '(string,string,bytes32,address[],uint16[],uint16,uint16,address,uint256,uint256,uint256)',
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

  /** Move a full curve to its SunSwap pool (anyone may call it; Pandex's bot normally does). */
  const graduate = useCallback(
    (token: string) => call('graduate(address)', [{ type: 'address', value: token }]),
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
          if (res === 'OUT_OF_ENERGY') throw new Error(t('Not enough TRX to pay the network fee (energy). The transaction was cancelled and its energy cost was burned.'));
          if (res && res !== 'SUCCESS') throw new Error(t('Transaction failed: {r}', { r: res }));
          return info as { log?: { topics: string[] }[] };
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      throw new Error(t('Still not confirmed after 2 minutes. Check the transaction on Tronscan.'));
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
      if (!address) throw new Error(t('Connect a wallet first'));
      const { transaction, result } = await tw.transactionBuilder.triggerSmartContract(token, 'claim()', { feeLimit: FEE_LIMIT }, [], address);
      if (!result?.result) throw new Error(t('Could not build transaction'));
      const signed = await signTransaction(transaction);
      const sent = await tw.trx.sendRawTransaction(signed);
      if (!sent.result) throw new Error(explainBroadcast(sent.code, sent.message));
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

  // ---------------------------------------------------------------- fee admin (v3)
  const tok = (token: string) => [{ type: 'address', value: token }];
  const word = (hex: string, i: number) => hex.slice(i * 64, (i + 1) * 64);
  const asAddr = (w: string) => TronWeb.address.fromHex('41' + w.slice(-40));
  const adminState = useCallback(
    async (token: string): Promise<AdminState> => {
      const L = config.launchpad;
      const [admin, pendingAdmin, last, inactive, manual, vault, since, pend, maxHold, inact] = await Promise.all([
        read(L, 'feeAdmin(address)', tok(token)),
        read(L, 'pendingFeeAdmin(address)', tok(token)),
        read(L, 'lastActive(address)', tok(token)),
        read(L, 'isInactive(address)', tok(token)),
        read(L, 'manualBurn(address)', tok(token)),
        read(L, 'burnReserve(address)', tok(token)),
        read(L, 'burnSince(address)', tok(token)),
        read(L, 'pendingFeeConfig(address)', tok(token)),
        read(L, 'burnMaxHold()'),
        read(L, 'inactivityPeriod()'),
      ]);
      const n = (h: string) => (h ? BigInt('0x' + h) : 0n);
      const z = (a: string) => (a === ZERO_ADDRESS ? null : a);
      let pending: AdminState['pending'] = null;
      if (pend && n(word(pend, 8)) > 0n) {
        const recipients = [0, 1, 2].map((i) => ({ address: asAddr(word(pend, i)), bps: Number(n(word(pend, 3 + i))) })).filter((r) => r.address !== ZERO_ADDRESS);
        pending = { recipients, burnBps: Number(n(word(pend, 6))), holderBps: Number(n(word(pend, 7))), effectiveAt: Number(n(word(pend, 8))) * 1000 };
      }
      return {
        feeAdmin: admin ? z(asAddr(admin)) : null,
        pendingAdmin: pendingAdmin ? z(asAddr(pendingAdmin)) : null,
        lastActive: Number(n(last)) * 1000,
        inactive: n(inactive) === 1n,
        manualBurn: n(manual) === 1n,
        burnVault: n(vault),
        burnSince: Number(n(since)) * 1000,
        burnMaxHoldMs: Number(n(maxHold)) * 1000,
        inactivityMs: Number(n(inact)) * 1000,
        pending,
      };
    },
    [read],
  );
  const proposeFeeConfig = useCallback(
    (token: string, f: FeeRouting) => {
      validateFeeRouting(f);
      return call('proposeFeeConfig(address,address[],uint16[],uint16,uint16)', [
        { type: 'address', value: token },
        { type: 'address[]', value: f.recipients.map((r) => r.address) },
        { type: 'uint16[]', value: f.recipients.map((r) => r.bps) },
        { type: 'uint16', value: f.burnBps },
        { type: 'uint16', value: f.holderBps ?? 0 },
      ]);
    },
    [call],
  );
  const adminCall = useCallback((fn: string, token: string, extra: { type: string; value: unknown }[] = []) => call(fn, [...tok(token), ...extra]), [call]);

  /** Network fee the user would pay for a call, using their free energy/bandwidth first (sun). */
  const estimateFee = useCallback(
    async (contract: string, fn: string, params: { type: string; value: unknown }[], from: string, callValueSun = 0, fallbackEnergy = 0) => {
      const [sim, res, chain] = await Promise.all([
        tw.transactionBuilder.triggerConstantContract(contract, fn, callValueSun ? { callValue: callValueSun } : {}, params, from).catch(() => ({} as Record<string, unknown>)),
        tw.trx.getAccountResources(from).catch(() => ({} as Record<string, number>)),
        tw.trx.getChainParameters().catch(() => [] as { key: string; value?: number }[]),
      ]);
      // A dry run that cannot complete (e.g. the coin is not approved yet) falls back to a typical figure.
      const simOk = !((sim as { transaction?: { ret?: { ret?: string }[] } }).transaction?.ret ?? []).some((x) => x.ret === 'FAILED');
      const simEnergy = Number((sim as { energy_used?: number }).energy_used ?? 0);
      const energy = simOk && simEnergy > 0 ? simEnergy : fallbackEnergy;
      const r = res as Record<string, number>;
      const freeEnergy = Math.max(0, (r.EnergyLimit ?? 0) - (r.EnergyUsed ?? 0));
      const energyPrice = (chain as { key: string; value?: number }[]).find((p) => p.key === 'getEnergyFee')?.value ?? 100;
      const freeBw = Math.max(0, (r.freeNetLimit ?? 0) - (r.freeNetUsed ?? 0)) + Math.max(0, (r.NetLimit ?? 0) - (r.NetUsed ?? 0));
      const bwCost = freeBw >= 350 ? 0 : 350_000; // ~350 bytes x 1000 sun
      return BigInt(Math.max(0, energy - freeEnergy) * energyPrice + bwCost);
    },
    [tw],
  );

  /** Automatic payout terms for a reward token ('TRX' or address), from the rewards vault. */
  const payoutTerms = useCallback(
    async (rewardToken: string) => {
      const vaultHex = await read(config.launchpad, 'rewardsVault()');
      if (!vaultHex) return null;
      const vault = asAddr(vaultHex);
      if (vault === ZERO_ADDRESS) return null;
      const h = await read(vault, 'payoutTerms(address)', [{ type: 'address', value: rewardToken === 'TRX' ? ZERO_ADDRESS : rewardToken }]);
      if (!h) return null;
      const minPayout = BigInt('0x' + word(h, 0)), fee = BigInt('0x' + word(h, 1));
      return minPayout > 0n ? { minPayout, fee } : null;
    },
    [read],
  );

  // ---------------------------------------------------------------- pairing
  /** Make sure `spender` may pull `amount` of `token` from the wallet (one approval, max amount). */
  const ensureAllowance = useCallback(
    async (token: string, spender: string, amount: bigint, onStep?: (s: string) => void) => {
      if (!address) throw new Error(t('Connect a wallet first'));
      const cur = BigInt('0x' + ((await read(token, 'allowance(address,address)', [{ type: 'address', value: address }, { type: 'address', value: spender }], address)) || '0'));
      if (cur >= amount) return;
      onStep?.(t('Approve the token in your wallet (one time). If it asks for a spending cap, enter at least the amount you are trading, or more.'));
      // Ask for exactly the wallet's balance (at least this trade): wallets like TronLink turn an "unlimited" request
      // into a manual cap whose Max button can be rounded below the real balance. A concrete amount is shown
      // pre-filled and covers selling the whole bag.
      const held = BigInt('0x' + ((await read(token, 'balanceOf(address)', [{ type: 'address', value: address }], address)) || '0'));
      const cap = held > amount ? held : amount;
      const id = await callOn(token, 'approve(address,uint256)', [{ type: 'address', value: spender }, { type: 'uint256', value: cap.toString() }]);
      await waitTx(id);
      const after = BigInt('0x' + ((await read(token, 'allowance(address,address)', [{ type: 'address', value: address }, { type: 'address', value: spender }], address)) || '0'));
      if (after < amount) {
        const dec = Number(BigInt('0x' + ((await read(token, 'decimals()', [], address)) || '0')) || 18);
        const fmt = (v: bigint) => (Number(v) / 10 ** dec).toLocaleString('en-US', { maximumFractionDigits: 2 });
        throw new Error(t('Your wallet approved only {a}, but this trade needs {n}. Trade {a} or less, or approve again and type a cap of at least {n} (your wallet\'s Max button can show an outdated balance).', { a: fmt(after), n: fmt(amount) }));
      }
    },
    [address, callOn, read, waitTx],
  );

  /** Launch paired with `quote` (SUN, JST…). Launch fee in TRX; optional first buy of `quoteIn` raw quote units. */
  const createTokenPaired = useCallback(
    async (name: string, symbol: string, metadataHash: string, createFeeTrx: number, quote: string, quoteIn: bigint, fees: FeeRouting, lockFees: boolean, onStep?: (s: string) => void) => {
      validateFeeRouting(fees);
      if (quoteIn > 0n) await ensureAllowance(quote, config.launchpad, quoteIn, onStep);
      return call(
        'createTokenPaired(string,string,bytes32,address[],uint16[],uint16,uint16,address,uint256,address,uint256,uint256,uint256,bool)',
        [
          { type: 'string', value: name },
          { type: 'string', value: symbol },
          { type: 'bytes32', value: metadataHash },
          { type: 'address[]', value: fees.recipients.map((r) => r.address) },
          { type: 'uint16[]', value: fees.recipients.map((r) => r.bps) },
          { type: 'uint16', value: fees.burnBps },
          { type: 'uint16', value: fees.holderBps ?? 0 },
          // reward coin: the pair coin itself (default, no swap), TRX, or any allowlisted coin
          { type: 'address', value: !fees.rewardToken || fees.rewardToken === quote ? quote : fees.rewardToken === 'TRX' ? ZERO_ADDRESS : fees.rewardToken },
          { type: 'uint256', value: (BigInt(Math.floor(fees.minHolderTokens ?? 0)) * 10n ** 18n).toString() },
          { type: 'address', value: quote },
          { type: 'uint256', value: quoteIn.toString() },
          { type: 'uint256', value: 0 },
          { type: 'uint256', value: deadline() },
          { type: 'bool', value: lockFees },
        ],
        Math.floor(createFeeTrx * SUN),
      );
    },
    [call, ensureAllowance],
  );

  /** Network fee (sun) of a launch: dry run of the exact create call (first buy excluded, it may need an approve),
   *  plus a typical first-buy cost. Falls back to typical figures when the dry run cannot run. */
  const estimateLaunch = useCallback(
    async (createFeeTrx: number, quote: string | null, fees: FeeRouting, lockFees: boolean, withFirstBuy: boolean) => {
      if (!address) return null;
      const rewards = (fees.holderBps ?? 0) > 0;
      const typical = (rewards ? 1_700_000 : 800_000) + (withFirstBuy ? 120_000 : 0);
      const common = [
        { type: 'string', value: 'Estimate' },
        { type: 'string', value: 'EST' },
        { type: 'bytes32', value: '0x' + '11'.repeat(32) },
        { type: 'address[]', value: fees.recipients.map((r) => r.address) },
        { type: 'uint16[]', value: fees.recipients.map((r) => r.bps) },
        { type: 'uint16', value: fees.burnBps },
        { type: 'uint16', value: fees.holderBps ?? 0 },
      ];
      const dl = Math.floor(Date.now() / 1000) + 600;
      const minHold = (BigInt(Math.floor(fees.minHolderTokens ?? 0)) * 10n ** 18n).toString();
      const sun = quote
        ? await estimateFee(config.launchpad, 'createTokenPaired(string,string,bytes32,address[],uint16[],uint16,uint16,address,uint256,address,uint256,uint256,uint256,bool)', [
            ...common,
            { type: 'address', value: !fees.rewardToken || fees.rewardToken === quote ? quote : fees.rewardToken === 'TRX' ? ZERO_ADDRESS : fees.rewardToken },
            { type: 'uint256', value: minHold },
            { type: 'address', value: quote },
            { type: 'uint256', value: 0 },
            { type: 'uint256', value: 0 },
            { type: 'uint256', value: dl },
            { type: 'bool', value: lockFees },
          ], address, Math.floor(createFeeTrx * SUN), typical)
        : await estimateFee(config.launchpad, (lockFees ? 'createTokenLocked' : 'createToken') + '(string,string,bytes32,address[],uint16[],uint16,uint16,address,uint256,uint256,uint256)', [
            ...common,
            { type: 'address', value: fees.rewardToken && fees.rewardToken !== 'TRX' ? fees.rewardToken : ZERO_ADDRESS },
            { type: 'uint256', value: minHold },
            { type: 'uint256', value: 0 },
            { type: 'uint256', value: dl },
          ], address, Math.floor(createFeeTrx * SUN), typical);
      return withFirstBuy ? sun + 12_000_000n : sun; // first buy ~120k energy at 100 sun
    },
    [address, estimateFee],
  );

  /** Buy a paired token with its quote token (raw units). */
  const buyWithQuote = useCallback(
    async (token: string, quote: string, quoteIn: bigint, minTokensOut: bigint, onStep?: (s: string) => void) => {
      await ensureAllowance(quote, config.launchpad, quoteIn, onStep);
      onStep?.(t('Confirm the buy in your wallet…'));
      return call('buyWithQuote(address,uint256,uint256,uint256)', [
        { type: 'address', value: token },
        { type: 'uint256', value: quoteIn.toString() },
        { type: 'uint256', value: minTokensOut.toString() },
        { type: 'uint256', value: deadline() },
      ]);
    },
    [call, ensureAllowance],
  );

  // ---------------------------------------------------------------- router (any coin in / out, graduated tokens)
  const coinArg = (c: string) => (c === 'TRX' ? ZERO_ADDRESS : c);

  /** Spot estimate along the router's route (raw units in and out; 'TRX' for TRX). Before price impact. */
  const routerQuote = useCallback(
    async (router: string, coinIn: string, coinOut: string, amountIn: bigint) => {
      if (coinIn === coinOut) return amountIn;
      const h = await read(router, 'quote(address,address,uint256)', [{ type: 'address', value: coinArg(coinIn) }, { type: 'address', value: coinArg(coinOut) }, { type: 'uint256', value: amountIn.toString() }]);
      return BigInt('0x' + (h || '0'));
    },
    [read],
  );

  /** The coins a router trade passes through (WTRX shown as TRX by the caller). */
  const routerPath = useCallback(
    async (router: string, coinIn: string, coinOut: string) => {
      const h = await read(router, 'path(address,address)', [{ type: 'address', value: coinArg(coinIn) }, { type: 'address', value: coinArg(coinOut) }]);
      if (!h || h.length < 128) return [];
      const n = Number(BigInt('0x' + h.slice(64, 128)));
      return Array.from({ length: n }, (_, i) => asAddr(h.slice(128 + i * 64, 192 + i * 64)));
    },
    [read],
  );

  /** Buy `token` paying `amountRaw` of `payCoin` ('TRX' or an address; approve once for tokens). */
  const routerBuy = useCallback(
    async (router: string, token: string, payCoin: string, amountRaw: bigint, minTokensOut: bigint, onStep?: (s: string) => void) => {
      if (payCoin !== 'TRX') await ensureAllowance(payCoin, router, amountRaw, onStep);
      onStep?.(t('Confirm the buy in your wallet…'));
      return callOn(router, 'buy(address,address,uint256,uint256,uint256)', [
        { type: 'address', value: token },
        { type: 'address', value: coinArg(payCoin) },
        { type: 'uint256', value: payCoin === 'TRX' ? '0' : amountRaw.toString() },
        { type: 'uint256', value: minTokensOut.toString() },
        { type: 'uint256', value: deadline() },
      ], payCoin === 'TRX' ? Number(amountRaw) : 0);
    },
    [callOn, ensureAllowance],
  );

  /** Sell `amount` of `token` for `outCoin`. Before graduation no approve is needed; after, approve the router once. */
  const routerSell = useCallback(
    async (router: string, token: string, amount: bigint, outCoin: string, minOut: bigint, graduated: boolean, onStep?: (s: string) => void) => {
      if (graduated) await ensureAllowance(token, router, amount, onStep);
      onStep?.(t('Confirm the sale in your wallet…'));
      return callOn(router, 'sell(address,uint256,address,uint256,uint256)', [
        { type: 'address', value: token },
        { type: 'uint256', value: amount.toString() },
        { type: 'address', value: coinArg(outCoin) },
        { type: 'uint256', value: minOut.toString() },
        { type: 'uint256', value: deadline() },
      ]);
    },
    [callOn, ensureAllowance],
  );

  /** Swap page: router.swap(tokenIn, tokenOut, amountIn, minOut, to, deadline); TRX goes as call value. */
  const callRouterSwap = useCallback(
    (router: string, tokenIn: string, tokenOut: string, amountIn: bigint, minOut: bigint, to: string, dl: number, callValueSun: number) =>
      callOn(router, 'swap(address,address,uint256,uint256,address,uint256)', [
        { type: 'address', value: tokenIn },
        { type: 'address', value: tokenOut },
        { type: 'uint256', value: amountIn.toString() },
        { type: 'uint256', value: minOut.toString() },
        { type: 'address', value: to },
        { type: 'uint256', value: dl },
      ], callValueSun),
    [callOn],
  );

  /** Spot quote TRX -> token (fromTrx) or token -> TRX through the router. Raw units. */
  const zapQuote = useCallback(
    (router: string, token: string, amountIn: bigint, fromTrx: boolean) => routerQuote(router, fromTrx ? 'TRX' : token, fromTrx ? token : 'TRX', amountIn),
    [routerQuote],
  );

  return {
    createTokenPaired, estimateLaunch, buyWithQuote, zapQuote, ensureAllowance, routerQuote, routerPath, routerBuy, routerSell, callRouterSwap,
    quoteBuy, quoteSell, buy, sell, createToken, distributeCreatorFees, graduate, tokenBalance, trxBalance, waitTx, claimable, claimRewards, creatorPot, tw,
    adminState, proposeFeeConfig, adminCall, estimateFee, payoutTerms, read,
  };
}

const ZERO_ADDRESS = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb';

export interface AdminState {
  feeAdmin: string | null; // null = renounced
  pendingAdmin: string | null;
  lastActive: number; // ms
  inactive: boolean;
  manualBurn: boolean;
  burnVault: bigint; // sun
  burnSince: number; // ms, 0 = empty
  burnMaxHoldMs: number;
  inactivityMs: number;
  pending: { recipients: { address: string; bps: number }[]; burnBps: number; holderBps: number; effectiveAt: number } | null;
}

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
  if (f.recipients.length > 3) throw new Error(t('Up to 3 fee recipients'));
  const seen = new Set<string>();
  const holderBps = f.holderBps ?? 0;
  if (holderBps < 0 || holderBps > 10_000) throw new Error(t('Holder rewards must be 0-100%'));
  if (holderBps > 0 && (f.minHolderTokens ?? 0) > 10_000_000) throw new Error(t('Minimum holding can be at most 10,000,000 tokens (1%)'));
  let sum = f.burnBps + holderBps;
  for (const r of f.recipients) {
    if (!TronWeb.isAddress(r.address)) throw new Error(t('Invalid address: {a}', { a: r.address }));
    if (r.address === config.launchpad) throw new Error(t('Recipient cannot be the launchpad'));
    if (seen.has(r.address)) throw new Error(t('Duplicate recipient'));
    if (!(r.bps > 0)) throw new Error(t('Each recipient needs a share above 0%'));
    seen.add(r.address);
    sum += r.bps;
  }
  if (f.recipients.length > 0 && sum !== 10_000) throw new Error(t('Fee shares must add up to 100%'));
  if (f.recipients.length === 0 && (f.burnBps < 0 || f.burnBps + holderBps > 10_000)) throw new Error(t('Burn + holder shares must be 0-100%'));
}

/** Apply slippage tolerance (e.g. 0.02 = 2%) to a quoted output. */
export function withSlippage(amount: bigint, tolerance: number): bigint {
  return (amount * BigInt(Math.floor((1 - tolerance) * 10_000))) / 10_000n;
}

/** Turn a broadcast rejection into plain words. */
export function explainBroadcast(code?: string, message?: string): string {
  let detail = '';
  try { detail = message ? decodeURIComponent((message.match(/../g) ?? []).map((b) => '%' + b).join('')) : ''; } catch { detail = ''; }
  if (/balance is not sufficient|not enough|insufficient/i.test(detail) || code === 'CONTRACT_VALIDATE_ERROR') {
    return t('Not enough TRX in your wallet for this amount plus network fees (about 5–10 TRX). Top up and try again.');
  }
  if (code === 'TRANSACTION_EXPIRATION_ERROR') return t('The transaction expired before it was sent. Please try again.');
  if (code === 'DUP_TRANSACTION_ERROR') return t('This transaction was already sent.');
  return t('The network rejected the transaction') + (detail ? `: ${detail}` : code ? ` (${code})` : '') + '.';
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
    'fee admin': 'Only the token\'s fee manager can do this.',
    'holder share can only go up': 'The holder rewards share can only stay the same or go up.',
    'community share can only go up': 'Burn + holder rewards together can only stay the same or go up.',
    'no rewards on this token': 'This token was launched without holder rewards, so it can\'t add them.',
    'not due': 'The 24-hour waiting period is not over yet.',
    'held by fee admin': 'The fee manager is saving these burns (at most 7 days).',
    'vault empty': 'Nothing in the burn vault.',
    'graduating': 'The curve is complete. Burns resume on SunSwap after graduation.',
    'not pending': 'This wallet was not offered the fee manager role.',
    'nothing pending': 'No routing change is scheduled.',
    'trading paused': 'Trading is paused for safety. Please try again later.',
    "amount": "You don't have that many tokens to sell.",
    "token call": "The token transfer was refused: check your balance and that your wallet approved enough.",
    "pull": "The token transfer was refused: check your balance and that your wallet approved enough.",
    "transfer": "A token transfer failed. Please try again.",
    "liquidity": "The curve doesn't hold enough for this sale. Try a smaller amount.",
    "not enough liquidity": "Not enough liquidity on SunSwap for this size. Try a smaller amount.",
    "no liquidity": "Not enough liquidity on SunSwap for this size. Try a smaller amount.",
    "no route": "There is no swap route for this coin.",
    "no output": "This trade would return nothing. Try a larger amount.",
    "value": "The TRX amount doesn't match. Please try again.",
  };
  return map[reason] ? t(map[reason]) : reason ? t('Transaction would fail: {r}', { r: reason }) : t('Transaction would fail (the contract rejected it).');
}
