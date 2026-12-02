import './polyfills'; // must stay first: wallet adapters need Buffer at load time
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/chakra-petch/500.css';
import '@fontsource/chakra-petch/600.css';
import '@fontsource/chakra-petch/700.css';
import '@fontsource-variable/inter';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/600.css';
import './styles/app.css';
import App from './App';
import { WalletRoot } from './wallet/WalletRoot';
import { I18nProvider } from './lib/i18n';
import { resumeLabelQueue } from './lib/api';

void resumeLabelQueue(); // finish fee-wallet labels from a launch interrupted by a reload

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WalletRoot>
      <I18nProvider>
        <App />
      </I18nProvider>
    </WalletRoot>
  </StrictMode>,
);
