import { useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { t } from '../lib/i18n';

const BASE = import.meta.env.BASE_URL;

export function TokenImage({ src, alt, size = 'md' }: { src: string | null; alt: string; size?: 'md' | 'lg' }) {
  const [broken, setBroken] = useState(false);
  const url = !broken ? api.imageUrl(src) : null;
  return (
    <img
      className={'token-img' + (size === 'lg' ? ' lg' : '')}
      src={url ?? `${BASE}panda-head-128.png`}
      alt={alt}
      loading="lazy"
      onError={() => setBroken(true)}
      style={url ? undefined : { opacity: 0.35, padding: 10 }}
    />
  );
}

export function Progress({ value, done }: { value: number; done?: boolean }) {
  return (
    <div className={'progress' + (done ? ' done' : '')} role="progressbar" aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100}>
      <i style={{ width: `${Math.min(100, Math.max(0, value * 100))}%` }} />
    </div>
  );
}

export function Panel({ title, children, right, className = '' }: { title?: string; children: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <section className={'facet panel ' + className}>
      {title && (
        <div className="row" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
          <h2 className="panel-title" style={{ margin: 0 }}>{title}</h2>
          <div className="spacer" />
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <img src={`${BASE}panda-head-128.png`} alt="" />
      <div style={{ fontFamily: 'var(--font-display)', fontSize: 16, color: 'var(--text)' }}>{title}</div>
      {children && <div style={{ marginTop: 6 }}>{children}</div>}
    </div>
  );
}

export function Copy({ text, label }: { text: string; label?: ReactNode }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      className="chip"
      style={{ cursor: 'pointer', background: 'none' }}
      onClick={() => {
        navigator.clipboard?.writeText(text).then(() => {
          setOk(true);
          setTimeout(() => setOk(false), 1200);
        });
      }}
      title={t('Copy')}
    >
      {label ?? text} <span className={ok ? 'ok' : 'dim'}>{ok ? '✓' : '⧉'}</span>
    </button>
  );
}
