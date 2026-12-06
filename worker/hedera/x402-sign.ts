// The buyer's signature for an x402 payment on Hedera. Kept apart from x402.ts because it loads the Hedera SDK,
// which test files must never import (see `buy` in x402.ts).
import { hexToBytes } from 'viem';
import { loadSdk, newClient, type Writer } from './hcs';
import { bytesToBase64, type PaymentRequirements } from './x402';

/**
 * Build and sign the payment: a transfer of `amount` tinybars from the buyer to `payTo`, whose transaction
 * id names the fee payer, so the fee payer's signature is still missing. Returns the transaction as Base64.
 */
export async function buildPayment(buyer: Writer, req: PaymentRequirements): Promise<string> {
  if (req.asset !== '0.0.0') throw new Error('only HBAR payments are built here');
  const { AccountId, Hbar, PrivateKey, TransactionId, TransferTransaction } = await loadSdk();
  const client = await newClient();
  try {
    const amount = Hbar.fromTinybars(req.amount);
    const tx = new TransferTransaction()
      .addHbarTransfer(AccountId.fromString(buyer.accountId), amount.negated())
      .addHbarTransfer(AccountId.fromString(req.payTo), amount)
      .setTransactionId(TransactionId.generate(AccountId.fromString(req.extra.feePayer)))
      .setTransactionMemo('x402 fair number')
      .freezeWith(client);
    await tx.sign(PrivateKey.fromBytesECDSA(hexToBytes(buyer.key)));
    return bytesToBase64(tx.toBytes());
  } finally {
    client.close();
  }
}
