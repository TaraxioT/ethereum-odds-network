// Sponsored transactions (EIP-7702 + ERC-4337, decision D50) reach the chain inside a
// bundler's transaction to the EntryPoint: the receipt's `from` is the bundler and its
// `to` is the EntryPoint. Who acted is the UserOperationEvent's `sender`.

import { parseEventLogs, parseAbi, type TransactionReceipt } from 'viem';

export const ENTRY_POINT_V07 = '0x0000000071727De22E5E9d8BAf0edAc6f37da032';

export const userOpEventAbi = parseAbi([
  'event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)',
]);

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The user operations in a receipt: who sent each, whether it succeeded, and what its gas cost the paymaster. */
export function userOps(receipt: Pick<TransactionReceipt, 'logs'>): Array<{ sender: string; success: boolean; userOpHash: string; paymaster: string; actualGasCost: bigint }> {
  return parseEventLogs({ abi: userOpEventAbi, logs: receipt.logs, eventName: 'UserOperationEvent' }).map((l) => ({
    sender: l.args.sender,
    success: l.args.success,
    userOpHash: l.args.userOpHash,
    paymaster: l.args.paymaster,
    actualGasCost: l.args.actualGasCost,
  }));
}

/** Did `who` send this transaction, directly or as a successful user operation inside it? */
export function sentBy(receipt: Pick<TransactionReceipt, 'from' | 'logs'>, who: string): boolean {
  if (same(receipt.from, who)) return true;
  return userOps(receipt).some((op) => same(op.sender, who) && op.success);
}

/** True when the receipt carries user operations (a sponsored transaction). */
export const isUserOpTx = (receipt: Pick<TransactionReceipt, 'logs'>): boolean => userOps(receipt).length > 0;
