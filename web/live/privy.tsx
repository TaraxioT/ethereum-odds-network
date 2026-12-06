// Privy, loaded lazily by WalletProvider when GET /api/config has an app id.
// Sign-in: passkey, Google, X or a wallet; every person gets an embedded Ethereum
// wallet on Sepolia. After Privy sign-in, the access token goes to POST /api/session,
// which sets our HttpOnly session; a new person then picks and mints their ENS name.
// Live writes: the Worker answers { sign }; send() sends the steps (a Uniswap swap
// when the route is ETH), the approval (if any) and the call from the embedded
// wallet with Privy's sendTransaction, gas sponsored (`sponsor: true`) and with no
// wallet pop-up (`showWalletUIs: false`, decision D50). The person's own one-tap
// action on our button is the consent. Progress is reported as TxProgress phases.

import { PrivyProvider, getEmbeddedConnectedWallet, useLogin, usePrivy, useSendTransaction, useWallets } from '@privy-io/react-auth';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPublicClient, custom, http } from 'viem';
import { hederaTestnet, sepolia } from 'viem/chains';
import type { SessionResponse, SignRequest, SignStep } from '../../core/api';
import type { Hex } from '../../core/types';
import { sentBy, userOps } from '../../core/userop';
import { announce } from '../components/Announcer';
import { onSignOut, useSession } from '../lib/session';
import type { OnProgress, TxProgress } from './progress';
import { ACTION_STEP, type HederaSignStep, type LoginMethod, type WalletApi } from './wallet';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default function PrivyRoot({ appId, onApi }: { appId: string; onApi: (api: WalletApi | null) => void }) {
  return (
    <PrivyProvider
      appId={appId}
      config={{
        loginMethods: ['passkey', 'google', 'twitter', 'wallet'],
        // No wallet pop-ups: our own button is the consent, and gas is sponsored (D50).
        embeddedWallets: { ethereum: { createOnLogin: 'all-users' }, showWalletUIs: false },
        // Hedera testnet (D89) only for the bet button on /hedera; everything else stays on Sepolia.
        supportedChains: [sepolia, hederaTestnet],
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
            !body.name
              ? 'Signed in. Pick your name to start betting.'
              : body.name.status === 'ready'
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
    // A Privy session without a name yet (me.session === 'privy') is already synced.
    if (ready && authenticated && !loading && !me?.user && me?.session !== 'privy') void sync();
  }, [ready, authenticated, loading, me?.user, me?.session, sync]);

  /** The embedded wallet and a public client on the request's chain. */
  const walletFor = useCallback(async (chainId: number) => {
    const wallet = getEmbeddedConnectedWallet(walletsRef.current);
    if (!wallet) throw new Error('your wallet is not ready yet');
    await wallet.switchChain(chainId);
    const provider = await wallet.getEthereumProvider();
    const account = wallet.address as Hex;
    const pc = createPublicClient({ chain: sepolia, transport: custom(provider) });
    return { account, pc };
  }, []);

  const { sendTransaction } = useSendTransaction();
  const sendTxRef = useRef(sendTransaction);
  sendTxRef.current = sendTransaction;

  /**
   * One sponsored transaction, with its phases: preparing, signing, sponsoring (Privy's request in
   * flight), mining (the hash is known), confirmed with the block and the sponsor's gas from the
   * receipt (or failed). Privy does not expose the user operation before the hash here, so there is
   * no "submitted" phase on this path.
   */
  const sendOne = useCallback(
    async (chainId: number, step: Pick<SignStep, 'to' | 'data' | 'value' | 'label'>, n: number, total: number, onProgress?: OnProgress): Promise<Hex> => {
      const say = (phase: TxProgress['phase'], extra: Partial<TxProgress> = {}) => onProgress?.({ phase, step: n, total, label: step.label, ...extra });
      say('preparing');
      const { account, pc } = await walletFor(chainId);
      say('signing');
      let hash: Hex;
      try {
        const pending = sendTxRef.current(
          { to: step.to, data: step.data, chainId, ...(step.value ? { value: BigInt(step.value) } : {}) },
          { sponsor: true, address: account, uiOptions: { showWalletUIs: false } },
        );
        say('sponsoring');
        hash = (await pending).hash;
      } catch (err) {
        const error = readable(err);
        say('failed', { error });
        throw new Error(`${step.label}: ${error}`);
      }
      say('mining', { txHash: hash });
      const receipt = await pc.waitForTransactionReceipt({ hash, pollingInterval: 2_000 });
      if (receipt.status !== 'success' || !sentBy(receipt, account)) {
        say('failed', { txHash: hash, error: 'the transaction reverted' });
        throw new Error(`${step.label} failed (${hash})`);
      }
      const op = userOps(receipt).find((o) => o.sender.toLowerCase() === account.toLowerCase());
      say('confirmed', {
        txHash: hash,
        blockNumber: receipt.blockNumber.toString(),
        ...(op ? { gasPaid: op.actualGasCost.toString() } : {}),
        ...(op && !/^0x0{40}$/i.test(op.paymaster) ? { paymaster: op.paymaster as Hex } : {}),
      });
      return hash;
    },
    [walletFor],
  );

  /**
   * Send transactions one by one, waiting for each receipt (a later call's gas
   * estimate fails until the earlier one is mined).
   */
  const sendSteps = useCallback(
    async (chainId: number, steps: SignStep[], onProgress?: OnProgress, offset = 0, total = steps.length): Promise<Hex[]> => {
      const hashes: Hex[] = [];
      for (const [i, step] of steps.entries()) hashes.push(await sendOne(chainId, step, offset + i + 1, total, onProgress));
      return hashes;
    },
    [sendOne],
  );

  const send = useCallback(
    async (req: SignRequest, onProgress?: OnProgress): Promise<{ hash: Hex; stepHashes: Hex[] }> => {
      const before: SignStep[] = [
        ...(req.steps ?? []),
        ...(req.approve ? [{ kind: 'approve' as const, to: req.approve.to, data: req.approve.data, label: 'Approve USDC for the odds book (once)' }] : []),
      ];
      const total = before.length + 1;
      const stepHashes = await sendSteps(req.chainId, before, onProgress, 0, total);
      const hash = await sendOne(req.chainId, { to: req.to, data: req.data, label: ACTION_STEP[req.action] }, total, total, onProgress);
      return { hash, stepHashes: stepHashes.slice(0, req.steps?.length ?? 0) };
    },
    [sendSteps, sendOne],
  );

  /**
   * Hedera testnet (D89): plain transactions from the embedded wallet, paid in HBAR (no sponsor on Hedera), legacy
   * type with the gas limit the server set (Hedera bills at least 80% of the limit), one after another.
   */
  const sendHedera = useCallback(
    async (steps: HederaSignStep[], gasPrice: string, onStep?: (n: number, total: number, label: string) => void): Promise<Hex[]> => {
      const wallet = getEmbeddedConnectedWallet(walletsRef.current);
      if (!wallet) throw new Error('your wallet is not ready yet');
      await wallet.switchChain(hederaTestnet.id);
      const pc = createPublicClient({ chain: hederaTestnet, transport: http() });
      const hashes: Hex[] = [];
      for (const [i, step] of steps.entries()) {
        onStep?.(i + 1, steps.length, step.label);
        let hash: Hex;
        try {
          hash = (
            await sendTxRef.current(
              { to: step.to, data: step.data, chainId: hederaTestnet.id, gasLimit: BigInt(step.gas), gasPrice: BigInt(gasPrice), type: 0 },
              { address: wallet.address, uiOptions: { showWalletUIs: false } },
            )
          ).hash as Hex;
        } catch (err) {
          throw new Error(`${step.label}: ${readable(err)}`);
        }
        const receipt = await pc.waitForTransactionReceipt({ hash, pollingInterval: 2_000, timeout: 90_000 });
        if (receipt.status !== 'success') throw new Error(`${step.label} failed (${hash})`);
        hashes.push(hash);
      }
      return hashes;
    },
    [],
  );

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
      sendSteps: (chainId, steps, onProgress) => sendSteps(chainId, steps, onProgress),
      sendHedera,
    });
  }, [ready, busy, send, sendSteps, sendHedera, onApi]);

  useEffect(() => onSignOut(() => logoutRef.current()), []);
  useEffect(() => () => onApi(null), [onApi]);
  return null;
}

/** A short reason from a Privy or wallet error. */
function readable(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const reverted = /reverted with reason:?\s*([^.\n]+)/i.exec(msg);
  if (reverted) return reverted[1]!.trim();
  if (/user rejected|denied|cancel/i.test(msg)) return 'cancelled';
  if (/sponsor|paymaster/i.test(msg)) return `gas sponsorship refused (${msg.slice(0, 120)})`;
  return msg.split('\n')[0]!.slice(0, 160);
}
