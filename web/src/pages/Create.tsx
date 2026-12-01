import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { TronWeb } from 'tronweb';
import { useWallet } from '@tronweb3/tronwallet-adapter-react-hooks';
import { api } from '../lib/api';
import { useQuery } from '../lib/hooks';
import { useSession } from '../wallet/session';
import { FeeSplit, splitParts } from '../components/FeeSplit';
import { useLaunchpad, validateFeeRouting, type FeeRouting } from '../wallet/launchpad';
import { Panel } from '../components/ui';
import { tronscan } from '../lib/format';

const CREATE_FEE_TRX = 20;
const MAX_IMAGE = 1_000_000;
const COLORS = ['#ff2338', '#ff6b7a', '#ffa3ad'];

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
  const [recipients, setRecipients] = useState<{ address: string; pct: string }[]>([]);
  const [burnPct, setBurnPct] = useState(0);
  const [holderPct, setHolderPct] = useState(0);
  const [rewardToken, setRewardToken] = useState('TRX');
  const [minHolder, setMinHolder] = useState('100000');
  const appConfig = useQuery((s) => api.config(s), []);
  const rewardTokens = appConfig.data?.rewardTokens ?? [{ symbol: 'TRX', address: 'TRX', decimals: 6 }];
  const [step, setStep] = useState<Step>('idle');
  const [pledge, setPledge] = useState(false);
  const [lockFees, setLockFees] = useState(false);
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

  // Creator share split: wallets + burn. Default (no wallets) = 100% to you, minus burn.
  const routing: FeeRouting = useMemo(() => {
    const extra = { burnBps: Math.round(burnPct * 100), holderBps: Math.round(holderPct * 100), rewardToken, minHolderTokens: Number(minHolder) || 0 };
    if (recipients.length === 0) return { recipients: [], ...extra };
    return { recipients: recipients.map((r) => ({ address: r.address.trim(), bps: Math.round(Number(r.pct) * 100) })), ...extra };
  }, [recipients, burnPct, holderPct, rewardToken, minHolder]);
  const routingError = useMemo(() => {
    try { validateFeeRouting(routing); return null; } catch (e) { return (e as Error).message; }
  }, [routing]);
  const walletsTotal = recipients.reduce((s, r) => s + (Number(r.pct) || 0), 0);

  const onFile = (f: File | undefined) => {
    setError(null);
    if (!f) return;
    if (!/^image\/(png|jpeg|webp|gif)$/.test(f.type)) return setError('Image must be PNG, JPEG, WEBP or GIF');
    if (f.size > MAX_IMAGE) return setError('Image must be 1 MB or smaller');
    setFile(f);
    setPreview(URL.createObjectURL(f));
  };

  const formError =
    !file ? 'Add an image' :
    !name.trim() ? 'Add a name' :
    !/^[A-Za-z0-9$._-]{1,10}$/.test(symbol) ? 'Ticker: 1-10 letters/digits' :
    holderPct > 0 && !pledge ? 'Confirm the holder-rewards rules' :
    routingError;

  const launch = async () => {
    setError(null);
    try {
      let token: string | null | undefined = session?.token;
      if (!token) {
        setStep('signin');
        token = await signIn();
        if (!token) throw new Error('Sign-in was cancelled');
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
        if (!token) throw new Error('Sign-in was cancelled');
        setStep('upload');
        ({ metadataHash } = await api.uploadMetadata(token, fd));
      }

      setStep('sign');
      setTxid(null);
      const sentId = await lp.createToken(name.trim(), symbol.trim(), metadataHash, CREATE_FEE_TRX, Number(initialBuy) || 0, routing, lockFees);
      setTxid(sentId);
      setStep('confirm');
      const info = await lp.waitTx(sentId);
      const topic = TronWeb.sha3('TokenCreated(address,address,string,string,bytes32)').slice(2);
      const ev = info.log?.find((l) => l.topics[0] === topic);
      setStep('done');
      if (ev) nav(`/t/${TronWeb.address.fromHex('41' + ev.topics[1].slice(24))}`);
    } catch (e) {
      setStep('idle');
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const busy = step !== 'idle' && step !== 'done';
  const stepLabel: Record<Step, string> = {
    idle: `Launch for ${CREATE_FEE_TRX + (Number(initialBuy) || 0)} TRX`,
    signin: 'Sign in with your wallet…',
    upload: 'Uploading image & details…',
    sign: 'Confirm the launch in your wallet…',
    confirm: 'Waiting for the block…',
    done: 'Launched ✓',
  };

  return (
    <div className="shell" style={{ maxWidth: 920 }}>
      <h1 style={{ font: '700 32px var(--font-display)', letterSpacing: '0.04em', textTransform: 'uppercase', margin: '28px 0 4px' }}>
        Launch a <span className="up">token</span>
      </h1>
      <p className="muted" style={{ marginTop: 0 }}>Fair launch on a bonding curve. No presale, no team tokens. Graduates to SunSwap V3 with liquidity locked forever.</p>

      <Panel title="Basics">
        <div className="create-layout">
          <div>
            <div className="dropzone" onClick={() => fileRef.current?.click()} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); onFile(e.dataTransfer.files[0]); }}>
              {preview ? <img src={preview} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <div className="muted" style={{ fontSize: 12 }}>Drop image<br />or click<br /><span className="dim">PNG · JPG · WEBP · GIF ≤ 1 MB</span></div>}
            </div>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => onFile(e.target.files?.[0])} />
          </div>
          <div>
            <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
              <div className="field" style={{ flex: 2 }}>
                <label>Name</label>
                <input className="input" maxLength={32} value={name} onChange={(e) => setName(e.target.value)} placeholder="Red Panda" />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label>Ticker</label>
                <input className="input mono" maxLength={10} value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} placeholder="RPANDA" />
              </div>
            </div>
            <div className="field">
              <label>Description</label>
              <textarea className="textarea" maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What is it? Why will it go up?" />
            </div>
            <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
              <div className="field" style={{ flex: 1, minWidth: 180 }}><label>Website</label><input className="input" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://" /></div>
              <div className="field" style={{ flex: 1, minWidth: 180 }}><label>X</label><input className="input" value={twitter} onChange={(e) => setTwitter(e.target.value)} placeholder="https://x.com/…" /></div>
              <div className="field" style={{ flex: 1, minWidth: 180 }}><label>Telegram</label><input className="input" value={telegram} onChange={(e) => setTelegram(e.target.value)} placeholder="https://t.me/…" /></div>
            </div>
          </div>
        </div>
      </Panel>

      <div style={{ height: 16 }} />
      <Panel title="Creator fees" right={<span className="chip">0.5% of every trade</span>}>
        <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>Choose where your creator share goes: your wallet, a marketing or team wallet, buyback &amp; burn, holders. You stay the <b>fee admin</b>: you can change it later (24-hour public delay), hand it to a new team, or renounce it.</p>
        <FeeSplit parts={splitParts(
          recipients.length === 0
            ? [{ address: address ?? '', bps: Math.max(0, 100 - burnPct - holderPct) * 100 }]
            : recipients.map((r) => ({ address: r.address, bps: Math.round((Number(r.pct) || 0) * 100) })),
          holderPct * 100, burnPct * 100,
          { me: address, rewardSymbol: rewardTokens.find((x) => x.address === rewardToken)?.symbol },
        ).filter((p) => p.pct > 0 || p.kind === 'wallet')} />
        <div style={{ height: 14 }} />
        {recipients.length === 0 ? (
          <div className="muted" style={{ fontSize: 13 }}>Your wallet gets the rest. Add wallets to split it (e.g. marketing, team).</div>
        ) : (
          recipients.map((r, i) => (
            <div key={i} className="row" style={{ marginBottom: 8 }}>
              <span className="swatch" style={{ background: COLORS[i] }} />
              <input className="input mono" style={{ flex: 1 }} value={r.address} placeholder="T… wallet address" onChange={(e) => setRecipients(recipients.map((x, j) => (j === i ? { ...x, address: e.target.value } : x)))} />
              <input className="input mono" style={{ width: 80 }} value={r.pct} inputMode="decimal" onChange={(e) => setRecipients(recipients.map((x, j) => (j === i ? { ...x, pct: e.target.value.replace(/[^0-9.]/g, '') } : x)))} />
              <span className="muted">%</span>
              <button className="btn btn-sm btn-ghost" onClick={() => setRecipients(recipients.filter((_, j) => j !== i))} aria-label="Remove">✕</button>
            </div>
          ))
        )}
        <div className="row" style={{ marginTop: 10, flexWrap: 'wrap' }}>
          {recipients.length < 3 && (
            <button className="btn btn-sm" onClick={() => setRecipients(recipients.length === 0 ? [{ address: address ?? '', pct: String(100 - burnPct - holderPct) }, { address: '', pct: '0' }] : [...recipients, { address: '', pct: '0' }])}>+ Add wallet</button>
          )}
          <div className="spacer" />
          <span className="muted" style={{ fontSize: 12 }}>🔥 Buyback & burn</span>
          <input className="slider" style={{ width: 160 }} type="range" min={0} max={100} step={5} value={burnPct} onChange={(e) => setBurnPct(Number(e.target.value))} aria-label="Buyback & burn share" />
          <span className="mono" style={{ width: 44, textAlign: 'right' }}>{burnPct}%</span>
        </div>
        <div className="row" style={{ marginTop: 10, flexWrap: 'wrap' }}>
          <span className="muted" style={{ fontSize: 12 }}>💎 Holder rewards</span>
          <div className="spacer" />
          <input className="slider" style={{ width: 160 }} type="range" min={0} max={100} step={5} value={holderPct} onChange={(e) => setHolderPct(Number(e.target.value))} aria-label="Holder rewards share" />
          <span className="mono" style={{ width: 44, textAlign: 'right' }}>{holderPct}%</span>
        </div>
        {holderPct > 0 && (
          <div className="row" style={{ marginTop: 10, gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div className="field" style={{ marginBottom: 0, minWidth: 160 }}>
              <label>Paid in</label>
              <select className="input" value={rewardToken} onChange={(e) => setRewardToken(e.target.value)}>
                {rewardTokens.map((t) => <option key={t.address} value={t.address}>{t.symbol}</option>)}
              </select>
            </div>
            <div className="field" style={{ marginBottom: 0, flex: 1, minWidth: 200 }}>
              <label>Minimum holding to earn (tokens)</label>
              <input className="input mono" inputMode="numeric" value={minHolder} onChange={(e) => setMinHolder(e.target.value.replace(/[^0-9]/g, ''))} />
            </div>
            <p className="dim" style={{ fontSize: 11, margin: 0, flexBasis: '100%' }}>
              Holders with at least {Number(minHolder || 0).toLocaleString('en-US')} tokens get a share and claim it with one click. Rewards are discretionary, depend on trading activity and can be zero.
            </p>
            <label className="row" style={{ alignItems: 'flex-start', gap: 8, fontSize: 12, flexBasis: '100%', cursor: 'pointer' }}>
              <input type="checkbox" checked={pledge} onChange={(e) => setPledge(e.target.checked)} style={{ accentColor: 'var(--red)', marginTop: 2 }} />
              <span>I will not describe holder rewards as income, yield, APY, dividends, profit sharing or guaranteed, anywhere. Tokens that do may be hidden.</span>
            </label>
          </div>
        )}
        <label className={'choice' + (lockFees ? ' on' : '')} style={{ marginTop: 14 }}>
          <input type="checkbox" checked={lockFees} onChange={(e) => setLockFees(e.target.checked)} />
          <span><b>🔒 Lock this split forever</b><br />Nobody, including you, can ever change it. Your token shows a "Fees locked" badge. Unticked, you can change it later with a 24-hour public delay; the burn + holder share can then only go up, never down.</span>
        </label>
        {(recipients.length > 0 || burnPct + holderPct > 100) && (
          <p className={walletsTotal + burnPct + holderPct === 100 || (recipients.length === 0 && burnPct + holderPct <= 100) ? 'ok' : 'err'} style={{ marginBottom: 0 }}>
            Total: {(recipients.length ? walletsTotal : 100 - burnPct - holderPct) + burnPct + holderPct}% {walletsTotal + burnPct + holderPct === 100 || (recipients.length === 0 && burnPct + holderPct <= 100) ? '✓' : '(must be 100%)'}
          </p>
        )}
      </Panel>

      <div style={{ height: 16 }} />
      <Panel title="First buy (optional)">
        <div className="amount-box" style={{ maxWidth: 320 }}>
          <input inputMode="decimal" placeholder="0" value={initialBuy} onChange={(e) => setInitialBuy(e.target.value.replace(/[^0-9.]/g, ''))} />
          <span>TRX</span>
        </div>
        <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>Buying in the launch transaction means nobody can snipe ahead of you.</p>
      </Panel>

      <div style={{ height: 16 }} />
      <div className="facet panel row" style={{ flexWrap: 'wrap' }}>
        <div className="mono" style={{ fontSize: 13 }}>
          <div>Launch fee <b>{CREATE_FEE_TRX} TRX</b>{Number(initialBuy) > 0 && <> + first buy <b>{initialBuy} TRX</b></>}</div>
          <div className="dim" style={{ fontSize: 11 }}>Name and ticker can't be changed after launch.</div>
        </div>
        <div className="spacer" />
        <button className="btn btn-red" style={{ minWidth: 260 }} disabled={!connected || !!formError || busy} onClick={launch}>
          {!connected ? 'Connect wallet to launch' : formError && step === 'idle' ? formError : stepLabel[step]}
        </button>
      </div>
      {step !== 'idle' && (
        <div className="facet panel" style={{ marginTop: 12 }} role="status" aria-live="polite">
          <h2 className="panel-title">Launching ${symbol || 'token'}</h2>
          {(['signin', 'upload', 'sign', 'confirm', 'done'] as Step[]).map((k) => {
            const order = ['signin', 'upload', 'sign', 'confirm', 'done'];
            const cur = order.indexOf(step), me = order.indexOf(k);
            const label = { signin: 'Sign in (free message in your wallet)', upload: 'Upload image & details', sign: 'Approve the launch in your wallet', confirm: 'Confirming on TRON (~3–10 s)', done: 'Done — opening your token' }[k as Exclude<Step, 'idle'>];
            return (
              <div key={k} className="row mono" style={{ fontSize: 13, opacity: me > cur ? 0.4 : 1, margin: '4px 0' }}>
                <span style={{ width: 18 }} className={me < cur || step === 'done' ? 'ok' : 'up'}>{me < cur || step === 'done' ? '✓' : me === cur ? '●' : '○'}</span>
                <span>{label}</span>
                {me === cur && step !== 'done' && <span className="dim">{Math.floor((Date.now() - stepStarted) / 1000)}s</span>}
              </div>
            );
          })}
          {txid && <p style={{ fontSize: 12, marginBottom: 0 }}><a className="up" href={tronscan(`transaction/${txid}`)} target="_blank" rel="noreferrer noopener">View transaction on Tronscan ↗</a></p>}
          {step === 'sign' && Date.now() - stepStarted > 20_000 && <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>Waiting for your wallet. Check the TronLink pop-up (it can open behind the browser window).</p>}
        </div>
      )}
      {error && <p className="err">{error}</p>}
    </div>
  );
}
