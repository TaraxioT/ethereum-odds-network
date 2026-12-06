// A person's agent's ENSIP-26 endpoints, written by the agent's OWN wallet (its Privy server
// wallet `user-agent-<n>`), not by the relayer: agent-endpoint[mcp] = its own MCP server
// /mcp/<name>, [a2a] = its own A2A card, [web] = its page. Run as the `endpoints` issuing step
// (after `grants` gave the wallet its setter roles, before the relayer's `revoke`), and by
// POST /admin/names/endpoints for agents issued before. Reads first: nothing is sent when every
// record already says the right thing.

import { encodeFunctionData, parseAbi } from 'viem';
import { dnsEncode } from '../../core/chain';
import { agentCardUrl, agentMcpUrl } from '../../core/network';
import type { Hex } from '../../core/types';
import { webUrl } from '../agents/records';
import { ensText } from '../live/ens';
import { ensureWallet, sendFrom } from '../wallets';
const resolverAbi = parseAbi(['function setText(bytes name, string key, string value)', 'function multicall(bytes[] calls) returns (bytes[] results)']);

/** The three endpoint records a person's agent carries. */
export function agentEndpointTexts(name: string): Record<string, string> {
  return {
    'agent-endpoint[mcp]': agentMcpUrl(name),
    'agent-endpoint[a2a]': agentCardUrl(name),
    'agent-endpoint[web]': webUrl(name),
  };
}

export interface OwnEndpointsInput {
  name: string;
  /** The agent's address (addr(60)); its wallet must be this address. */
  address: Hex;
  /** Its Privy server wallet's label (tokens store row `wallet`). */
  wallet: string;
  resolver: Hex;
}

/** The agent's own wallet writes whichever endpoint records differ. Returns the transaction hashes. */
export async function writeOwnEndpoints(env: Env, s: OwnEndpointsInput): Promise<Hex[]> {
  const want = agentEndpointTexts(s.name);
  const keys = Object.keys(want);
  const have = await Promise.all(keys.map((k) => ensText(env, s.name, k).then((r) => r.value).catch(() => '')));
  const missing = keys.filter((k, i) => have[i] !== want[k]);
  if (missing.length === 0) return [];
  // Its policy must allow its own resolver (merged with the owner it was created with).
  const w = await ensureWallet(env, s.wallet, 'user-agent', { resolver: s.resolver });
  if (w.address.toLowerCase() !== s.address.toLowerCase()) throw new Error(`wallet ${s.wallet} is ${w.address}, not ${s.address}`);
  const dns = dnsEncode(s.name);
  const sent = await sendFrom(env, w, [
    {
      to: s.resolver,
      data: encodeFunctionData({
        abi: resolverAbi,
        functionName: 'multicall',
        args: [missing.map((k) => encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, k, want[k]!] }))],
      }),
      label: `${s.name}:endpoints(${missing.length})`,
    },
  ]);
  return sent.map((t) => t.hash);
}
