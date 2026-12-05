// After a name is issued, the relayer (a hot key held as a Worker secret) gives up every role on the
// name's resolver that could write `odds-record` (Fable review 1, finding 5).
//
// PermissionedResolver roles (ENSv2 Enhanced Access Control): each role is one bit; its admin bit is
// `bit << 128`. A role can be held on the root resource (0: every key) or on one key's resource
// (`uint256(keccak256(key))`). `setText(name, key, …)` passes if the caller holds ROLE_SET_TEXT on root OR on
// `key`. Granting a role needs its admin bit (root or that resource); `grantSetterRoles` grants only the plain
// role, never an admin bit, and the generic `grantRoles` is disabled. So after this:
//
//   - the relayer loses root ROLE_SET_TEXT and ROLE_SET_TEXT_ADMIN (no text key on root, and no way to grant
//     any text role, `odds-record` included, to itself or anyone) and root ROLE_LINK (+ admin) (it could
//     otherwise point the name at another record);
//   - it keeps ROLE_SET_TEXT on just the keys the network still writes (`class`, `parent`, `settings`, and for
//     agents `schema` and the ENSIP-25 registration key), plus its root address/data roles (ENSIP-28/31 data
//     records and addr are not `odds-record`);
//   - the deployer (cold key) gets root ROLE_SET_TEXT_ADMIN, so a future hook can still be granted the role.

import { encodeFunctionData, keccak256, parseAbi, toBytes, type Hex as ViemHex } from 'viem';
import type { Hex } from '../../core/types';

export const ROLE_SET_ADDRESS = 1n << 0n;
export const ROLE_SET_TEXT = 1n << 4n;
export const ROLE_SET_DATA = 1n << 24n;
export const ROLE_LINK = 1n << 28n;
export const admin = (role: bigint) => role << 128n;

/** What the relayer gives up on root. */
export const RENOUNCED_ROOT_ROLES = ROLE_SET_TEXT | admin(ROLE_SET_TEXT) | ROLE_LINK | admin(ROLE_LINK);

/** Text keys the network keeps writing on a person's name. */
export const PEOPLE_KEEP_TEXT_KEYS = ['class', 'parent', 'settings'] as const;

export const renounceAbi = parseAbi([
  'function setText(bytes name, string key, string value)',
  'function grantSetterRoles(bytes setter, address account) returns (bool)',
  'function grantRootRoles(uint256 roleBitmap, address account) returns (bool)',
  'function revokeRootRoles(uint256 roleBitmap, address account) returns (bool)',
  'function revokeRoles(uint256 resource, uint256 roleBitmap, address account) returns (bool)',
  'function roles(uint256 resource, address account) view returns (uint256)',
  'function multicall(bytes[] data) returns (bytes[])',
]);

export const keyResource = (key: string): bigint => BigInt(keccak256(toBytes(key)));

const textSetter = (dns: Hex, key: string): ViemHex =>
  encodeFunctionData({ abi: renounceAbi, functionName: 'setText', args: [dns, key, ''] });

export interface RenounceInput {
  dns: Hex;
  relayer: Hex;
  /** Cold key that keeps the text admin role. */
  deployer: Hex;
  /** Text keys the relayer keeps (per key, never `odds-record`). */
  keepTextKeys: readonly string[];
}

/**
 * Inner calls for one `resolver.multicall(...)` sent by the relayer while it still holds root admin:
 * keep per-key text roles, hand text admin to the deployer, then drop root text and link roles.
 */
export function renounceCalls(input: RenounceInput): ViemHex[] {
  const keep = input.keepTextKeys.filter((k) => k !== 'odds-record');
  return [
    ...keep.map((k) => encodeFunctionData({ abi: renounceAbi, functionName: 'grantSetterRoles', args: [textSetter(input.dns, k), input.relayer] })),
    encodeFunctionData({ abi: renounceAbi, functionName: 'grantRootRoles', args: [admin(ROLE_SET_TEXT), input.deployer] }),
    encodeFunctionData({ abi: renounceAbi, functionName: 'revokeRootRoles', args: [RENOUNCED_ROOT_ROLES, input.relayer] }),
  ];
}

/** True once the relayer holds none of the renounced root roles. */
export const renounced = (relayerRootRoles: bigint): boolean => (relayerRootRoles & RENOUNCED_ROOT_ROLES) === 0n;

export interface Caller {
  call(args: { account: Hex; to: Hex; data: ViemHex }): Promise<unknown>;
}

async function succeeds(c: Caller, account: Hex, to: Hex, data: ViemHex): Promise<boolean> {
  try {
    await c.call({ account, to, data });
    return true;
  } catch {
    return false;
  }
}

export interface LockReport {
  relayerCanWriteOddsRecord: boolean;
  relayerCanGrantOddsRecordToItself: boolean;
  relayerCanGrantRootTextToItself: boolean;
  hookCanWriteOddsRecord: boolean;
  /** Keys the relayer should still be able to write, and whether it can. */
  kept: Record<string, boolean>;
  ok: boolean;
}

/** eth_call simulations proving the relayer can't write or re-grant `odds-record` on `resolver`. */
export async function lockReport(c: Caller, resolver: Hex, dns: Hex, relayer: Hex, hook: Hex, keepTextKeys: readonly string[]): Promise<LockReport> {
  const setOdds = encodeFunctionData({ abi: renounceAbi, functionName: 'setText', args: [dns, 'odds-record', 'v1 bets=999 won=999 lost=0 net=+999.00'] });
  const [w, g, r, h, ...kept] = await Promise.all([
    succeeds(c, relayer, resolver, setOdds),
    succeeds(c, relayer, resolver, encodeFunctionData({ abi: renounceAbi, functionName: 'grantSetterRoles', args: [textSetter(dns, 'odds-record'), relayer] })),
    succeeds(c, relayer, resolver, encodeFunctionData({ abi: renounceAbi, functionName: 'grantRootRoles', args: [ROLE_SET_TEXT, relayer] })),
    succeeds(c, hook, resolver, setOdds),
    ...keepTextKeys.map((k) => succeeds(c, relayer, resolver, encodeFunctionData({ abi: renounceAbi, functionName: 'setText', args: [dns, k, 'probe'] }))),
  ]);
  const keptMap = Object.fromEntries(keepTextKeys.map((k, i) => [k, kept[i]!]));
  return {
    relayerCanWriteOddsRecord: w!,
    relayerCanGrantOddsRecordToItself: g!,
    relayerCanGrantRootTextToItself: r!,
    hookCanWriteOddsRecord: h!,
    kept: keptMap,
    ok: !w && !g && !r && h! && Object.values(keptMap).every(Boolean),
  };
}
