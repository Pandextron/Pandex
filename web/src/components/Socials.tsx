import { t } from '../lib/i18n';

/** Official Pandex accounts. Empty = icon hidden. */
export const SOCIALS = {
  x: (import.meta.env.VITE_X_URL as string | undefined) || '',
  telegram: (import.meta.env.VITE_TG_URL as string | undefined) || '',
};

function XIcon({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.45-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117l11.966 15.644Z" />
    </svg>
  );
}

function TelegramIcon({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <path d="M21.94 4.6 18.9 19a1.1 1.1 0 0 1-1.63.7l-4.5-3.32-2.17 2.09a.57.57 0 0 1-.46.22l.32-4.6 8.37-7.56c.36-.32-.08-.5-.56-.18L7.92 12.86 3.47 11.47c-.97-.3-.99-.97.2-1.44l17.4-6.7c.8-.3 1.5.18 1.24 1.27Z" />
    </svg>
  );
}

/** Small X / Telegram icon links (only the configured ones). */
export function Socials({ size = 16 }: { size?: number }) {
  if (!SOCIALS.x && !SOCIALS.telegram) return null;
  return (
    <span className="socials">
      {SOCIALS.x && <a href={SOCIALS.x} target="_blank" rel="noreferrer noopener" aria-label={t('Pandex on X')} title={t('Pandex on X')}><XIcon size={size} /></a>}
      {SOCIALS.telegram && <a href={SOCIALS.telegram} target="_blank" rel="noreferrer noopener" aria-label={t('Pandex on Telegram')} title={t('Pandex on Telegram')}><TelegramIcon size={size} /></a>}
    </span>
  );
}
