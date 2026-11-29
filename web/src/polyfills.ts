// Some wallet adapters (Ledger, WalletConnect) expect Node's Buffer/global in the browser.
// Must be imported before anything that loads wallet code.
import { Buffer } from 'buffer';

const g = globalThis as unknown as { Buffer?: typeof Buffer; global?: typeof globalThis };
if (!g.Buffer) g.Buffer = Buffer;
if (!g.global) g.global = globalThis;
