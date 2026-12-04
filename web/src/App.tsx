import type React from 'react';
import { HashRouter, Route, Routes, useLocation } from 'react-router-dom';
import { Manage } from './pages/Manage';
import { Stats } from './pages/Stats';
import { Swap } from './pages/Swap';
import { Docs } from './pages/Docs';
import { Contracts } from './pages/Contracts';
import { Header, Footer } from './components/Header';
import { Board } from './pages/Board';
import { TokenPage } from './pages/TokenPage';
import { Create } from './pages/Create';
import { Profile } from './pages/Profile';
import { Terms } from './pages/Terms';
import { EntryGate } from './components/EntryGate';
import { Empty } from './components/ui';
import { ErrorBoundary } from './components/ErrorBoundary';

/** Hash routing so the static build works on GitHub Pages / any CDN without rewrites. */
export default function App() {
  return (
    <HashRouter>
      <EntryGate>
      <Header />
      <main>
        <RoutedBoundary>
        <Routes>
          <Route path="/" element={<Board />} />
          <Route path="/create" element={<Create />} />
          <Route path="/t/:address" element={<TokenPage />} />
          <Route path="/t/:address/manage" element={<Manage />} />
          <Route path="/u/:address" element={<Profile />} />
          <Route path="/terms" element={<Terms />} />
          <Route path="/stats" element={<Stats />} />
          <Route path="/swap" element={<Swap />} />
          <Route path="/docs" element={<Docs />} />
          <Route path="/contracts" element={<Contracts />} />
          <Route path="*" element={<div className="shell"><Empty title="Page not found" /></div>} />
        </Routes>
        </RoutedBoundary>
      </main>
      <Footer />
      </EntryGate>
    </HashRouter>
  );
}

/** Resets the error boundary on navigation so one broken page can't stick. */
function RoutedBoundary({ children }: { children: React.ReactNode }) {
  const loc = useLocation();
  return <ErrorBoundary key={loc.pathname}>{children}</ErrorBoundary>;
}
