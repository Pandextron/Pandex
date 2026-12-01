import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { ZH } from './zh';

/**
 * Tiny i18n: English text is the key; `t('Buy {sym}', { sym })` looks it up in the Chinese dictionary
 * and falls back to English. Switching language re-mounts the app below the wallet provider,
 * so plain `t()` calls everywhere pick up the new language without hooks.
 */
export type Lang = 'en' | 'zh';
const KEY = 'pandex.lang';

function detect(): Lang {
  try {
    const s = localStorage.getItem(KEY);
    if (s === 'en' || s === 'zh') return s;
  } catch { /* private mode */ }
  return typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

let current: Lang = detect();

export function t(en: string, vars?: Record<string, string | number>): string {
  let s = current === 'zh' ? ZH[en] ?? en : en;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

export const getLang = () => current;
/** Number formatting locale for the current language. */
export const numLocale = () => (current === 'zh' ? 'zh-CN' : 'en-US');

const Ctx = createContext<{ lang: Lang; setLang: (l: Lang) => void }>({ lang: current, setLang: () => {} });

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setL] = useState<Lang>(current);
  useEffect(() => { document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'; }, [lang]);
  const setLang = (l: Lang) => {
    current = l;
    try { localStorage.setItem(KEY, l); } catch { /* session only */ }
    setL(l);
  };
  return (
    <Ctx.Provider value={{ lang, setLang }}>
      <div key={lang} style={{ display: 'contents' }}>{children}</div>
    </Ctx.Provider>
  );
}

export const useLang = () => useContext(Ctx);

export function LangSwitch() {
  const { lang, setLang } = useLang();
  return (
    <div className="lang-switch" role="group" aria-label="Language">
      <button className={lang === 'en' ? 'on' : ''} onClick={() => setLang('en')} aria-pressed={lang === 'en'}>EN</button>
      <button className={lang === 'zh' ? 'on' : ''} onClick={() => setLang('zh')} aria-pressed={lang === 'zh'}>中文</button>
    </div>
  );
}
