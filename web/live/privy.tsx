// Privy, loaded lazily by WalletProvider when GET /api/config has an app id.
// Sign-in: passkey, Google, X or a wallet; every person gets an embedded Ethereum
// wallet on Sepolia. After Privy sign-in, the access token goes to POST /api/session,
// which sets our HttpOnly session and reserves the person's ENS name.
// Live writes: the Worker answers { sign }; send() signs the approval (if any) and
// the call with the embedded wallet through a viem wallet client.

import { PrivyProvider, getEmbeddedConnectedWallet, useLogin, usePrivy, useWallets } from '@privy-io/react-auth';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPublicClient, createWalletClient, custom } from 'viem';
import { sepolia } from 'viem/chains';
import type { SessionResponse, SignRequest } from '../../core/api';
import type { Hex } from '../../core/types';
import { announce } from '../components/Announcer';
import { onSignOut, useSession } from '../lib/session';
import type { LoginMethod, WalletApi } from './wallet';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default function PrivyRoot({ appId, onApi }: { appId: string; onApi: (api: WalletApi | null) => void }) {
  return (
    <PrivyProvider
      appId={appId}
      config={{
        loginMethods: ['passkey', 'google', 'twitter', 'wallet'],
        embeddedWallets: { ethereum: { createOnLogin: 'all-users' } },
        supportedChains: [sepolia],
        defaultChain: sepolia,
        appearance: { theme: 'dark', accentColor: '#4fdff0', walletChainType: 'ethereum-only' },
      }}
    >
      <Bridge onApi={onApi} />
    </PrivyProvider>
  );
}

function Bridge({ onApi }: { onApi: (api: WalletApi | null) => void }) {
  const { ready, authenticated, getAccessToken, logout } = usePrivy();
  const { wallets } = useWallets();
  const { me, loading, refresh } = useSession();
  const [busy, setBusy] = useState(false);
  const walletsRef = useRef(wallets);
  walletsRef.current = wallets;
  const syncing = useRef(false);

  const { login } = useLogin({
    onError: (err) => {
      if (String(err) !== 'exited_auth_flow') announce(`Sign-in did not finish: ${String(err)}`, 'error');
    },
  });

  /** Privy is signed in: hand the access token to the Worker for our own session. */
  const sync = useCallback(async () => {
    if (syncing.current) return;
    syncing.current = true;
    setBusy(true);
    try {
      for (let attempt = 0; attempt < 30; attempt++) {
        const accessToken = await getAccessToken();
        if (!accessToken) throw new Error('Privy gave no access token');
        const res = await fetch('/api/session', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ accessToken }),
        });
        const body = (await res.json().catch(() => null)) as (SessionResponse & { error?: string }) | null;
        if (res.ok && body) {
          announce(
            body.name.status === 'ready'
              ? `Signed in as ${body.name.name}`
              : `Signed in. Your name ${body.name.name} is being written to ENS now.`,
          );
          await refresh();
          return;
        }
        // The embedded wallet is created just after sign-in; wait for it.
        if (res.status === 409 && body?.error === 'wallet-not-ready') {
          await sleep(1_000);
          continue;
        }
        throw new Error(body?.error ?? `sign-in failed (${res.status})`);
      }
      throw new Error('your wallet was not ready in time; try again');
    } catch (err) {
      announce(`Not signed in: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      syncing.current = false;
      setBusy(false);
    }
  }, [getAccessToken, refresh]);

  useEffect(() => {
    if (ready && authenticated && !loading && !me?.user) void sync();
  }, [ready, authenticated, loading, me?.user, sync]);

  const send = useCallback(async (req: SignRequest): Promise<Hex> => {
    const wallet = getEmbeddedConnectedWallet(walletsRef.current);
    if (!wallet) throw new Error('your wallet is not ready yet');
    await wallet.switchChain(req.chainId);
    const provider = await wallet.getEthereumProvider();
    const account = wallet.address as Hex;
    const wc = createWalletClient({ account, chain: sepolia, transport: custom(provider) });
    if (req.approve) {
      announce('Approving USDC for the odds book (once).', 'info');
      const approveHash = await wc.sendTransaction({ account, chain: sepolia, to: req.approve.to, data: req.approve.data });
      const pc = createPublicClient({ chain: sepolia, transport: custom(provider) });
      const receipt = await pc.waitForTransactionReceipt({ hash: approveHash, pollingInterval: 2_000 });
      if (receipt.status !== 'success') throw new Error('the USDC approval failed');
    }
    return wc.sendTransaction({ account, chain: sepolia, to: req.to, data: req.data });
  }, []);

  // Privy's login/logout change identity on every render; read them through refs so
  // the API handed to the app only changes when ready/busy change (no render loop).
  const loginRef = useRef(login);
  loginRef.current = login;
  const logoutRef = useRef(logout);
  logoutRef.current = logout;
  useEffect(() => {
    onApi({
      ready,
      busy,
      login: (method: LoginMethod) => loginRef.current({ loginMethods: [method] }),
      logout: () => logoutRef.current(),
      send,
    });
  }, [ready, busy, send, onApi]);

  useEffect(() => onSignOut(() => logoutRef.current()), []);
  useEffect(() => () => onApi(null), [onApi]);
  return null;
}
