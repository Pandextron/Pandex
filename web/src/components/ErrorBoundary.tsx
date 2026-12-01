import { Component, type ReactNode } from 'react';
import { t } from '../lib/i18n';

export class ErrorBoundary extends Component<{ children: ReactNode; fallback?: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    console.error('[ui]', error.message, (info.componentStack ?? '').split('\n').slice(0, 6).join(' < '));
  }
  render() {
    if (this.state.error) return this.props.fallback ?? <div className="empty">{t('Something went wrong here.')} <button className="btn btn-sm" onClick={() => this.setState({ error: null })}>{t('Retry')}</button></div>;
    return this.props.children;
  }
}
