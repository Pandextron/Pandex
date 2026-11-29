// Smoke test for the PRODUCTION build (what GitHub Pages serves): the app must render, with no load-time errors.
//   npm run build && npx vite preview --base /Pandex/ --port 4173 &  node e2e/prod-smoke.cjs http://localhost:4173/Pandex/
const { chromium } = require('playwright');
(async () => {
  const url = process.argv[2] || 'http://localhost:4173/Pandex/';
  const b = await chromium.launch();
  const p = await b.newPage();
  await p.addInitScript(() => { try { localStorage.setItem('pandex.terms.v1', 'yes'); } catch {} });
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(url);
  await p.waitForSelector('text=RED MEANS UP', { timeout: 15000 }).catch(() => {});
  const text = await p.innerText('body');
  await b.close();
  if (errors.length || !/PANDEX/.test(text)) {
    console.error('FAIL', errors.join(' | ') || 'app did not render');
    process.exit(1);
  }
  console.log('✓ production build renders');
})();
