import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { TronWeb } from 'tronweb';
import { useWallet } from '@tronweb3/tronwallet-adapter-react-hooks';
import { api } from '../lib/api';
import { useQuery } from '../lib/hooks';
import { useSession } from '../wallet/session';
import { Donut, SPLIT_COLORS, splitParts } from '../components/FeeSplit';
import { PairPicker, TokenPicker } from '../components/TokenPicker';
import { useLaunchpad, validateFeeRouting, type FeeRouting } from '../wallet/launchpad';
import { Panel } from '../components/ui';
import { toRaw, tronscan } from '../lib/format';
import { config } from '../config';
import { t } from '../lib/i18n';

const CREATE_FEE_TRX = 20;
const MAX_IMAGE = 1_000_000;

type Step = 'idle' | 'signin' | 'upload' | 'sign' | 'confirm' | 'done';

export function Create() {
  const nav = useNavigate();
  const { address, connected } = useWallet();
  const { session, signIn, signOut } = useSession();
  const lp = useLaunchpad();
  const fileRef = useRef<HTMLInputElement>(null);

  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [symbol, setSymbol] = useState('');
  const [description, setDescription] = useState('');
  const [website, setWebsite] = useState('');
  const [twitter, setTwitter] = useState('');
  const [telegram, setTelegram] = useState('');
  const [initialBuy, setInitialBuy] = useState('');
  const [recipients, setRecipients] = useState<{ address: string; pct: string; label?: string }[]>([{ address: '', pct: '100', label: '' }]);
  const [burnPct, setBurnPct] = useState(0);
  const [holderPct, setHolderPct] = useState(0);
  const [rewardToken, setRewardToken] = useState('TRX');
  const [minHolder, setMinHolder] = useState('100000');
  const appConfig = useQuery((s) => api.config(s), []);
  const rewardTokens = appConfig.data?.rewardTokens ?? [{ symbol: 'TRX', address: 'TRX', decimals: 6, group: 'Native' }];
  const [step, setStep] = useState<Step>('idle');
  const [pledge, setPledge] = useState(false);
  const [lockFees, setLockFees] = useState(false);
  // Older launchpads have no createTokenLocked: probe once (a supported call reverts with "create fee" at 0 TRX).
  const [canLock, setCanLock] = useState(false);
  const [canPair, setCanPair] = useState(false);
  const [pair, setPair] = useState('TRX');
  const pairTokens = canPair ? appConfig.data?.pairTokens ?? [] : [];
  const pairInfo = pairTokens.find((p) => p.address === pair) ?? null; // null = TRX
  const unit = pairInfo?.symbol ?? 'TRX';
  // Reward coins: for a paired token its pair coin comes first (paid directly, no swap), then every allowed coin.
  const rewardChoices = pairInfo
    ? [{ ...pairInfo, group: t('Pair coin · no swap') }, ...rewardTokens.filter((r) => r.address !== pairInfo.address)]
    : rewardTokens;
  useEffect(() => {
    const L = config.launchpad;
    if (!L) return;
    // Raw node API: TronWeb hides revert reasons. A supported function reverts WITH a reason ("create fee").
    const param = lp.tw.utils.abi.encodeParams(
      ['string', 'string', 'bytes32', 'address[]', 'uint16[]', 'uint16', 'uint16', 'address', 'uint256', 'uint256', 'uint256'],
      ['x', 'X', '0x' + '00'.repeat(32), [], [], 0, 0, '0x0000000000000000000000000000000000000000', 0, 0, Math.floor(Date.now() / 1000) + 600],
    ).slice(2);
    fetch(config.tronNode + '/wallet/triggerconstantcontract', {
      method: 'POST',
      body: JSON.stringify({ owner_address: L, contract_address: L, function_selector: 'createTokenLocked(string,string,bytes32,address[],uint16[],uint16,uint16,address,uint256,uint256,uint256)', parameter: param, visible: true }),
    })
      .then((r) => r.json())
      .then((r: { constant_result?: string[] }) => setCanLock(/^08c379a0/.test(r.constant_result?.[0] ?? '')))
      .catch(() => setCanLock(false));
    const pparam = lp.tw.utils.abi.encodeParams(
      ['string', 'string', 'bytes32', 'address[]', 'uint16[]', 'uint16', 'uint16', 'address', 'uint256', 'address', 'uint256', 'uint256', 'uint256', 'bool'],
      ['x', 'X', '0x' + '00'.repeat(32), [], [], 0, 0, '0x0000000000000000000000000000000000000000', 0, '0x0000000000000000000000000000000000000000', 0, 0, Math.floor(Date.now() / 1000) + 600, false],
    ).slice(2);
    fetch(config.tronNode + '/wallet/triggerconstantcontract', {
      method: 'POST',
      body: JSON.stringify({ owner_address: L, contract_address: L, function_selector: 'createTokenPaired(string,string,bytes32,address[],uint16[],uint16,uint16,address,uint256,address,uint256,uint256,uint256,bool)', parameter: pparam, visible: true }),
    })
      .then((r) => r.json())
      .then((r: { constant_result?: string[] }) => setCanPair(/^08c379a0/.test(r.constant_result?.[0] ?? '')))
      .catch(() => setCanPair(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [txid, setTxid] = useState<string | null>(null);
  const [stepStarted, setStepStarted] = useState(Date.now());
  const [, setNow] = useState(0);
  useEffect(() => { setStepStarted(Date.now()); }, [step]);
  useEffect(() => {
    if (step === 'idle' || step === 'done') return;
    const id = setInterval(() => setNow((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [step]);
  const [error, setError] = useState<string | null>(null);

  // The first wallet defaults to the connected one until the creator types another address.
  useEffect(() => {
    if (address) setRecipients((rs) => (rs[0] && !rs[0].address ? [{ ...rs[0], address }, ...rs.slice(1)] : rs));
  }, [address]);
  // Creator share split: wallets (shares above 0), burn and holders; must add up to 100%.
  const routing: FeeRouting = useMemo(() => ({
    recipients: recipients.filter((r) => Number(r.pct) > 0).map((r) => ({ address: r.address.trim(), bps: Math.round(Number(r.pct) * 100) })),
    burnBps: Math.round(burnPct * 100), holderBps: Math.round(holderPct * 100), rewardToken, minHolderTokens: Number(minHolder) || 0,
  }), [recipients, burnPct, holderPct, rewardToken, minHolder]);
  const routingError = useMemo(() => {
    try { validateFeeRouting(routing); return null; } catch (e) { return (e as Error).message; }
  }, [routing]);
  const walletsTotal = recipients.reduce((s, r) => s + (Number(r.pct) || 0), 0);
  const allocated = Math.round((walletsTotal + burnPct + holderPct) * 100) / 100;
  const unallocated = Math.round((100 - allocated) * 100) / 100;
  const allocParts = splitParts(
    recipients.map((r, i) => ({ address: r.address, bps: Math.round((Number(r.pct) || 0) * 100), label: r.label?.trim() || (i === 0 ? t('Creator wallet') : undefined) })),
    holderPct * 100, burnPct * 100,
    { me: address, rewardSymbol: rewardChoices.find((x) => x.address === rewardToken)?.symbol ?? 'TRX' },
  ).filter((p) => p.pct > 0);
  const resetAlloc = () => { setRecipients([{ address: address ?? '', pct: '100', label: '' }]); setBurnPct(0); setHolderPct(0); };

  const onFile = (f: File | undefined) => {
    setError(null);
    if (!f) return;
    if (!/^image\/(png|jpeg|webp|gif)$/.test(f.type)) return setError(t('Image must be PNG, JPEG, WEBP or GIF'));
    if (f.size > MAX_IMAGE) return setError(t('Image must be 1 MB or smaller'));
    setFile(f);
    setPreview(URL.createObjectURL(f));
  };

  const formError =
    !file ? t('Add an image') :
    !name.trim() ? t('Add a name') :
    !/^[A-Za-z0-9$._-]{1,10}$/.test(symbol) ? t('Ticker: 1-10 letters/digits') :
    allocated !== 100 ? t('Total allocation must be 100%') :
    holderPct > 0 && !pledge ? t('Confirm the holder-rewards rules') :
    routingError;

  // Network fee of the launch, shown before signing (refreshed when the settings change).
  const [launchNetFee, setLaunchNetFee] = useState<number | null>(null);
  const trxUsd = appConfig.data?.trxUsd ?? 0;
  useEffect(() => {
    setLaunchNetFee(null);
    if (!address || routingError) return;
    const id = setTimeout(() => {
      lp.estimateLaunch(CREATE_FEE_TRX, pairInfo?.address ?? null, routing, lockFees && canLock, Number(initialBuy) > 0)
        .then((v) => setLaunchNetFee(v === null ? null : Number(v) / 1e6))
        .catch(() => setLaunchNetFee(null));
    }, 600);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, routing, routingError, pairInfo?.address, lockFees, canLock, initialBuy]);

  const launch = async () => {
    setError(null);
    try {
      let token: string | null | undefined = session?.token;
      if (!token) {
        setStep('signin');
        token = await signIn();
        if (!token) throw new Error(t('Sign-in was cancelled'));
      }
      setStep('upload');
      const fd = new FormData();
      fd.set('name', name.trim());
      fd.set('symbol', symbol.trim());
      fd.set('description', description.trim());
      if (website) fd.set('website', website.trim());
      if (twitter) fd.set('twitter', twitter.trim());
      if (telegram) fd.set('telegram', telegram.trim());
      fd.set('image', file!);
      let metadataHash: string;
      try {
        ({ metadataHash } = await api.uploadMetadata(token, fd));
      } catch (e) {
        // A stored sign-in can expire (e.g. the backend restarted). Sign in again once and retry.
        if ((e as { status?: number }).status !== 401) throw e;
        signOut();
        setStep('signin');
        token = await signIn();
        if (!token) throw new Error(t('Sign-in was cancelled'));
        setStep('upload');
        ({ metadataHash } = await api.uploadMetadata(token, fd));
      }

      setStep('sign');
      setTxid(null);
      const sentId = pairInfo
        ? await lp.createTokenPaired(name.trim(), symbol.trim(), metadataHash, CREATE_FEE_TRX, pairInfo.address, toRaw(initialBuy, pairInfo.decimals), routing, lockFees && canLock)
        : await lp.createToken(name.trim(), symbol.trim(), metadataHash, CREATE_FEE_TRX, Number(initialBuy) || 0, routing, lockFees && canLock);
      setTxid(sentId);
      setStep('confirm');
      const info = await lp.waitTx(sentId);
      const topic = TronWeb.sha3('TokenCreated(address,address,string,string,bytes32)').slice(2);
      const ev = info.log?.find((l) => l.topics[0] === topic);
      setStep('done');
      if (ev) {
        const tokenAddr = TronWeb.address.fromHex('41' + ev.topics[1].slice(24));
        const labels = recipients.filter((r) => Number(r.pct) > 0 && r.address.trim() && (r.label ?? '').trim()).map((r) => ({ address: r.address.trim(), label: (r.label ?? '').trim() }));
        if (labels.length && token) void api.saveLabelsWhenIndexed(token, tokenAddr, labels).catch(() => { /* labels can be set later on the Manage page */ });
        nav(`/t/${tokenAddr}`);
      }
    } catch (e) {
      setStep('idle');
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const busy = step !== 'idle' && step !== 'done';
  const stepLabel: Record<Step, string> = {
    idle: pairInfo && Number(initialBuy) > 0
      ? t('Launch for {n} TRX + {q} {s}', { n: CREATE_FEE_TRX, q: initialBuy, s: unit })
      : t('Launch for {n} TRX', { n: CREATE_FEE_TRX + (pairInfo ? 0 : Number(initialBuy) || 0) }),
    signin: t('Sign in with your wallet…'),
    upload: t('Uploading image & details…'),
    sign: t('Confirm the launch in your wallet…'),
    confirm: t('Waiting for the block…'),
    done: t('Launched ✓'),
  };

  return (
    <div className="shell" style={{ maxWidth: 920 }}>
      <h1 style={{ font: '700 32px var(--font-display)', letterSpacing: '0.04em', textTransform: 'uppercase', margin: '28px 0 4px' }}>
        {t('Launch a')} <span className="brand">{t('token')}</span>
      </h1>
      <p className="muted" style={{ marginTop: 0 }}>{t('Fair launch on a bonding curve. No presale, no team tokens. Graduates to SunSwap V3 with liquidity locked forever.')}</p>

      {appConfig.error && !appConfig.data && (
        <p className="notice" style={{ marginTop: 0 }}>{t("Can't reach the Pandex server right now, so launching is unavailable and only TRX is listed. Please try again in a moment.")}</p>
      )}
      <Panel title={t('Basics')}>
        <div className="create-layout">
          <div>
            <div className="dropzone" onClick={() => fileRef.current?.click()} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); onFile(e.dataTransfer.files[0]); }}>
              {preview ? <img src={preview} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <div className="muted" style={{ fontSize: 12 }}>{t('Drop image')}<br />{t('or click')}<br /><span className="dim">PNG · JPG · WEBP · GIF ≤ 1 MB</span></div>}
            </div>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => onFile(e.target.files?.[0])} />
          </div>
          <div>
            <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
              <div className="field" style={{ flex: 2 }}>
                <label>{t('Name')}</label>
                <input className="input" maxLength={32} value={name} onChange={(e) => setName(e.target.value)} placeholder="Red Panda" />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label>{t('Ticker')}</label>
                <input className="input mono" maxLength={10} value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} placeholder="RPANDA" />
              </div>
            </div>
            <div className="field">
              <label>{t('Description')}</label>
              <textarea className="textarea" maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('What is it? Why will it go up?')} />
            </div>
            <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
              <div className="field" style={{ flex: 1, minWidth: 180 }}><label>{t('Website')}</label><input className="input" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://" /></div>
              <div className="field" style={{ flex: 1, minWidth: 180 }}><label>X</label><input className="input" value={twitter} onChange={(e) => setTwitter(e.target.value)} placeholder="https://x.com/…" /></div>
              <div className="field" style={{ flex: 1, minWidth: 180 }}><label>Telegram</label><input className="input" value={telegram} onChange={(e) => setTelegram(e.target.value)} placeholder="https://t.me/…" /></div>
            </div>
          </div>
        </div>
      </Panel>

      <div style={{ height: 16 }} />
      {(
        <>
          <Panel title={t('Trading pair')} right={<span className="chip">{t('What your token trades against')}</span>}>
            <PairPicker pairs={pairTokens} value={pair} onChange={(a) => { setPair(a); setInitialBuy(''); setRewardToken(a); }} />
            <p className="dim" style={{ fontSize: 12, margin: '10px 0 0' }}>
              {pairInfo
                ? t('Paired with {s}: price, trading fees, burns and holder rewards are all in {s}. Buyers can still pay with TRX: it is swapped to {s} automatically.', { s: unit })
                : t('TRX is the default: no swap needed and the lowest network fees for traders.')}
            </p>
          </Panel>
          <div style={{ height: 16 }} />
        </>
      )}
      <Panel title={t('Creator fees')} right={<span className="chip">{t('0.5% of every trade')}</span>}>
        <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>{t('Split your creator share between wallets (you, marketing, team), buyback & burn and holder rewards. It must add up to 100%. You can change it later with a 24-hour public delay, or lock it forever.')}</p>
        <div className="alloc">
          <div className="alloc-chart">
            <Donut parts={[...allocParts, ...(unallocated > 0 ? [{ kind: 'empty' as const, label: t('Unallocated'), pct: unallocated, color: SPLIT_COLORS.empty }] : [])]} center={`${allocated}%`} />
            <ul className="alloc-legend">
              {allocParts.map((p, i) => <li key={i}><span className="swatch" style={{ background: p.color }} />{p.label}<b className="mono">{p.pct}%</b></li>)}
              {unallocated > 0 && <li className="err"><span className="swatch" style={{ background: SPLIT_COLORS.empty }} />{t('Unallocated')}<b className="mono">{unallocated}%</b></li>}
            </ul>
          </div>
          <div className="alloc-rows">
            <div className="row" style={{ gap: 8, marginBottom: 6 }}>
              <span className={'chip mono' + (allocated === 100 ? '' : ' chip-red')}>{t('Total')}: {allocated}% · {t('Unallocated')}: {Math.max(0, unallocated)}%</span>
              <div className="spacer" />
              <button type="button" className="btn btn-sm btn-ghost" onClick={resetAlloc}>{t('Reset')}</button>
            </div>
            {allocated !== 100 && <div className="alloc-warn">⚠ {t('Total allocation must be 100%')}</div>}
            {recipients.map((r, i) => (
              <div key={i} className="alloc-row">
                <div className="alloc-head">
                  <span className="swatch" style={{ background: SPLIT_COLORS.wallets[i] }} />
                  <input className="alloc-label" maxLength={24} placeholder={i === 0 ? t('Creator wallet') : t('Label, e.g. Marketing')} value={r.label ?? ''} onChange={(e) => setRecipients(recipients.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} aria-label={`Wallet ${i + 1} label`} />
                  {i > 0 && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setRecipients(recipients.filter((_, j) => j !== i))} aria-label="Remove">✕</button>}
                  <PctBox value={Number(r.pct) || 0} onChange={(v) => setRecipients(recipients.map((x, j) => (j === i ? { ...x, pct: String(v) } : x)))} label={`Wallet ${i + 1} %`} />
                </div>
                <input className="slider" style={{ accentColor: SPLIT_COLORS.wallets[i] }} type="range" min={0} max={100} step={1} value={Number(r.pct) || 0} onChange={(e) => setRecipients(recipients.map((x, j) => (j === i ? { ...x, pct: e.target.value } : x)))} aria-label={`Wallet ${i + 1} share`} />
                <input className="input mono alloc-addr" value={r.address} placeholder={t('T… wallet address')} onChange={(e) => setRecipients(recipients.map((x, j) => (j === i ? { ...x, address: e.target.value } : x)))} aria-label={`Wallet ${i + 1} address`} />
              </div>
            ))}
            {recipients.length < 3 && <button type="button" className="btn btn-sm" style={{ marginBottom: 12 }} onClick={() => setRecipients([...recipients, { address: '', pct: '0', label: recipients.length === 1 ? t('Marketing') : '' }])}>{t('+ Add wallet')}</button>}
            <div className="alloc-row">
              <div className="alloc-head">
                <span className="swatch" style={{ background: SPLIT_COLORS.burn }} />
                <span className="alloc-name">🔥 {t('Buyback & burn')} <small className="dim">{t('(reduces supply)')}</small></span>
                <PctBox value={burnPct} onChange={setBurnPct} label="Burn %" />
              </div>
              <input className="slider" style={{ accentColor: SPLIT_COLORS.burn }} type="range" min={0} max={100} step={1} value={burnPct} onChange={(e) => setBurnPct(Number(e.target.value))} aria-label="Buyback & burn share" />
            </div>
            <div className="alloc-row">
              <div className="alloc-head">
                <span className="swatch" style={{ background: SPLIT_COLORS.holders }} />
                <span className="alloc-name">💎 {t('Holder rewards')} <small className="dim">{t('(shared by holders)')}</small></span>
                <PctBox value={holderPct} onChange={setHolderPct} label="Holders %" />
              </div>
              <input className="slider" style={{ accentColor: SPLIT_COLORS.holders }} type="range" min={0} max={100} step={1} value={holderPct} onChange={(e) => setHolderPct(Number(e.target.value))} aria-label="Holder rewards share" />
            </div>
          </div>
        </div>
        {holderPct > 0 && (
          <div className="row" style={{ marginTop: 14, gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div className="field" style={{ marginBottom: 0, flexBasis: '100%' }}>
              <label>{t('Rewards paid in')}</label>
              <TokenPicker tokens={rewardChoices} value={rewardToken} onChange={setRewardToken} />
              {pairInfo && rewardToken !== pairInfo.address && <p className="dim" style={{ fontSize: 11, margin: '6px 0 0' }}>{t('Fees arrive in {p}; Pandex swaps the holder share to {r} on SunSwap before paying holders (small pool fees).', { p: unit, r: rewardTokens.find((x) => x.address === rewardToken)?.symbol ?? 'TRX' })}</p>}
            </div>
            <div className="field" style={{ marginBottom: 0, flex: 1, minWidth: 200 }}>
              <label>{t('Minimum holding to earn (tokens)')}</label>
              <input className="input mono" inputMode="numeric" value={minHolder} onChange={(e) => setMinHolder(e.target.value.replace(/[^0-9]/g, ''))} />
            </div>
            <p className="dim" style={{ fontSize: 11, margin: 0, flexBasis: '100%' }}>
              {t('Holders with at least {n} tokens get a share and claim it with one click. Rewards are discretionary, depend on trading activity and can be zero.', { n: Number(minHolder || 0).toLocaleString('en-US') })}
            </p>
            <label className="row" style={{ alignItems: 'flex-start', gap: 8, fontSize: 12, flexBasis: '100%', cursor: 'pointer' }}>
              <input type="checkbox" checked={pledge} onChange={(e) => setPledge(e.target.checked)} style={{ accentColor: 'var(--red)', marginTop: 2 }} />
              <span>{t('I will not describe holder rewards as income, yield, APY, dividends, profit sharing or guaranteed, anywhere. Tokens that do may be hidden.')}</span>
            </label>
          </div>
        )}
        {canLock && <label className={'choice' + (lockFees ? ' on' : '')} style={{ marginTop: 14 }}>
          <input type="checkbox" checked={lockFees} onChange={(e) => setLockFees(e.target.checked)} />
          <span><b>🔒 {t('Lock this split forever')}</b><br />{t('Nobody, including you, can ever change it. Your token shows a "Fees locked" badge. Unticked, you can change it later with a 24-hour public delay; the burn + holder share can then only go up, never down.')}</span>
        </label>}
      </Panel>

      <div style={{ height: 16 }} />
      <Panel title={t('First buy (optional)')}>
        <div className="amount-box" style={{ maxWidth: 320 }}>
          <input inputMode="decimal" placeholder="0" value={initialBuy} onChange={(e) => setInitialBuy(e.target.value.replace(/[^0-9.]/g, ''))} />
          <span>{unit}</span>
        </div>
        <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>
          {t('Buying in the launch transaction means nobody can snipe ahead of you.')}
          {pairInfo ? ' ' + t('Paid in {s} from your wallet (approve once). You can also buy with TRX right after launch.', { s: unit }) : ''}
        </p>
      </Panel>

      <div style={{ height: 16 }} />
      <div className="facet panel row" style={{ flexWrap: 'wrap' }}>
        <div className="mono" style={{ fontSize: 13 }}>
          <div>{t('Launch fee')} <b>{CREATE_FEE_TRX} TRX</b>{Number(initialBuy) > 0 && <> + {t('first buy')} <b>{initialBuy} {unit}</b></>}</div>
          {launchNetFee !== null && (
            <div className="net-fee" style={{ margin: '2px 0 0', fontSize: 12 }}>
              + {t('Network fee')} ≈ <b>{launchNetFee.toFixed(0)} TRX</b>{trxUsd ? ` (~$${(launchNetFee * trxUsd).toFixed(2)})` : ''} <span className="dim">{t('(energy, paid to TRON; less if your wallet has staked energy)')}</span>
            </div>
          )}
          <div className="dim" style={{ fontSize: 11 }}>{t("Name and ticker can't be changed after launch.")}</div>
        </div>
        <div className="spacer" />
        <button className="btn btn-red" style={{ minWidth: 260 }} disabled={!connected || !!formError || busy} onClick={launch}>
          {!connected ? t('Connect wallet to launch') : formError && step === 'idle' ? formError : stepLabel[step]}
        </button>
      </div>
      {step !== 'idle' && (
        <div className="facet panel" style={{ marginTop: 12 }} role="status" aria-live="polite">
          <h2 className="panel-title">{t('Launching {s}', { s: '$' + (symbol || 'token') })}</h2>
          {(['signin', 'upload', 'sign', 'confirm', 'done'] as Step[]).map((k) => {
            const order = ['signin', 'upload', 'sign', 'confirm', 'done'];
            const cur = order.indexOf(step), me = order.indexOf(k);
            const label = { signin: t('Sign in (free message in your wallet)'), upload: t('Upload image & details'), sign: t('Approve the launch in your wallet'), confirm: t('Confirming on TRON (~3–10 s)'), done: t('Done — opening your token') }[k as Exclude<Step, 'idle'>];
            return (
              <div key={k} className="row mono" style={{ fontSize: 13, opacity: me > cur ? 0.4 : 1, margin: '4px 0' }}>
                <span style={{ width: 18 }} className={me < cur || step === 'done' ? 'ok' : 'up'}>{me < cur || step === 'done' ? '✓' : me === cur ? '●' : '○'}</span>
                <span>{label}</span>
                {me === cur && step !== 'done' && <span className="dim">{Math.floor((Date.now() - stepStarted) / 1000)}s</span>}
              </div>
            );
          })}
          {txid && <p style={{ fontSize: 12, marginBottom: 0 }}><a className="brand" href={tronscan(`transaction/${txid}`)} target="_blank" rel="noreferrer noopener">{t('View transaction on Tronscan ↗')}</a></p>}
          {step === 'sign' && Date.now() - stepStarted > 20_000 && <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{t('Waiting for your wallet. Check the TronLink pop-up (it can open behind the browser window).')}</p>}
        </div>
      )}
      {error && <p className="err">{error}</p>}
    </div>
  );
}

/** 0-100 number box next to a slider. */
function PctBox({ value, onChange, label }: { value: number; onChange: (v: number) => void; label: string }) {
  return (
    <span className="pct-box">
      <input className="mono" inputMode="numeric" value={value} aria-label={label}
        onChange={(e) => onChange(Math.min(100, Number(e.target.value.replace(/[^0-9]/g, '')) || 0))} />%
    </span>
  );
}
