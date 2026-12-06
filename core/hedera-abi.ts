// ABIs for the Hedera-only contracts (contracts/src/hedera). Written by hand, kept to what the app calls, so
// core/abi.ts (generated for the Sepolia contracts) does not change. Check against contracts/out after a change.

/** ScheduledSettler (D90): asks Hedera's schedule service (HIP-1215) to settle a bet just after its deadline. */
export const scheduledSettlerAbi = [
  {
    type: 'function',
    name: 'arm',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'betId', type: 'uint256' }],
    outputs: [
      { name: 'at', type: 'uint64' },
      { name: 'schedule', type: 'address' },
    ],
  },
  {
    type: 'function',
    name: 'armed',
    stateMutability: 'view',
    inputs: [{ name: 'betId', type: 'uint256' }],
    outputs: [
      { name: 'at', type: 'uint64' },
      { name: 'schedule', type: 'address' },
    ],
  },
  { type: 'function', name: 'isArmer', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ name: '', type: 'bool' }] },
  { type: 'function', name: 'owner', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'address' }] },
  { type: 'function', name: 'MIN_POT', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint256' }] },
  {
    type: 'function',
    name: 'setArmer',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'armer', type: 'address' },
      { name: 'allowed', type: 'bool' },
    ],
    outputs: [],
  },
  {
    type: 'event',
    name: 'BetArmed',
    anonymous: false,
    inputs: [
      { name: 'betId', type: 'uint256', indexed: true },
      { name: 'at', type: 'uint64', indexed: false },
      { name: 'schedule', type: 'address', indexed: false },
    ],
  },
  { type: 'error', name: 'NotArmer', inputs: [] },
  { type: 'error', name: 'AlreadyArmed', inputs: [] },
  { type: 'error', name: 'BetNotLive', inputs: [] },
  { type: 'error', name: 'PotTooSmall', inputs: [] },
  { type: 'error', name: 'DeadlinePassed', inputs: [] },
  { type: 'error', name: 'NoCapacity', inputs: [] },
  { type: 'error', name: 'ScheduleFailed', inputs: [{ name: 'responseCode', type: 'int64' }] },
] as const;

/** TestUSD on Hedera testnet: anyone may mint up to $1,000 a call. */
export const testUsdAbi = [
  {
    type: 'function',
    name: 'mint',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
] as const;
