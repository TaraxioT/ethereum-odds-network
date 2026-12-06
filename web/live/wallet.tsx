// The people's wallet layer. GET /api/config says whether Privy is configured;
// if it is, the Privy SDK is loaded lazily (its own chunk) and mounted beside
// the app, and exposes login, logout and "sign this" through WalletContext.
// Fixtures mode and test sign-in never load Privy unless it is configured.

import { createContext, lazy, Suspense, useContext, useEffect, useState, type ReactNode } from 'react';
import type { ConfigResponse, LiveAction, SignRequest, SignStep } from '../../core/api';
import type { Hex } from '../../core/types';
import { getJson } from '../lib/api';
import type { OnProgress } from './progress';
import './live.css';

export type LoginMethod = 'passkey' | 'google' | 'twitter' | 'wallet';

export type { OnProgress } from './progress';

/** The last step of each live write, as the UI names it. */
export const ACTION_STEP: Record<LiveAction, string> = {
  take: 'Take the bet',
  post: 'Post the offer',
  cancel: 'Cancel the offer',
  side: 'Place the side bet',
  claim: 'Collect the winnings',
};

export interface WalletApi {
  /** Privy has loaded and can open its sign-in. */
  ready: boolean;
  login: (method: LoginMethod) => void;
  logout: () => Promise<void>;
  /**
   * Send with the embedded wallet, gas sponsored and with no wallet pop-up, one
   * transaction after another: the steps (a Uniswap swap when the route is ETH),
   * the approval (if any), then the call. Returns the call's hash and the steps' hashes.
   */
  send: (req: SignRequest, onProgress?: OnProgress) => Promise<{ hash: Hex; stepHashes: Hex[] }>;
  /** Send transactions in order, waiting for each (payouts: approve, then the swap). */
  sendSteps: (chainId: number, steps: SignStep[], onProgress?: OnProgress) => Promise<Hex[]>;
  /** Signing in (Privy done, waiting for the wallet or the Worker session). */
  busy: boolean;
}

interface WalletState {
  config: ConfigResponse | null;
  api: WalletApi | null;
}

const WalletContext = createContext<WalletState>({ config: null, api: null });

let configPromise: Promise<ConfigResponse | null> | null = null;
export function loadConfig(): Promise<ConfigResponse | null> {
  configPromise ??= getJson<ConfigResponse>('/api/config').catch(() => null);
  return configPromise;
}

const PrivyRoot = lazy(() => import('./privy'));

export function WalletProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<ConfigResponse | null>(null);
  const [api, setApi] = useState<WalletApi | null>(null);
  useEffect(() => {
    void loadConfig().then(setConfig);
  }, []);
  return (
    <WalletContext.Provider value={{ config, api }}>
      {children}
      {config?.privyAppId && (
        <Suspense fallback={null}>
          <PrivyRoot appId={config.privyAppId} onApi={setApi} />
        </Suspense>
      )}
    </WalletContext.Provider>
  );
}

export function useWallet(): WalletState {
  return useContext(WalletContext);
}
