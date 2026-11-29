import type React from 'react';
import { HashRouter, Route, Routes, useLocation } from 'react-router-dom';
import { Header, Footer } from './components/Header';
import { Board } from './pages/Board';
import { TokenPage } from './pages/TokenPage';
import { Create } from './pages/Create';
import { Profile } from './pages/Profile';
import { Empty } from './components/ui';
import { ErrorBoundary } from './components/ErrorBoundary';

/** Hash routing so the static build works on GitHub Pages / any CDN without rewrites. */
export default function App() {
  return (
    <HashRouter>
      <Header />
      <main>
        <RoutedBoundary>
        <Routes>
          <Route path="/" element={<Board />} />
          <Route path="/create" element={<Create />} />
          <Route path="/t/:address" element={<TokenPage />} />
          <Route path="/u/:address" element={<Profile />} />
          <Route path="*" element={<div className="shell"><Empty title="Page not found" /></div>} />
        </Routes>
        </RoutedBoundary>
      </main>
      <Footer />
    </HashRouter>
  );
}

/** Resets the error boundary on navigation so one broken page can't stick. */
function RoutedBoundary({ children }: { children: React.ReactNode }) {
  const loc = useLocation();
  return <ErrorBoundary key={loc.pathname}>{children}</ErrorBoundary>;
}
