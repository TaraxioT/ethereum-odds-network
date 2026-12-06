// The one-hour trial (D86): does the x402.org facilitator accept a payment built by hand with @hashgraph/sdk?
// Pays 0.01 HBAR from the AI agent's account to the formula's, through /verify and /settle. Never prints keys.
//   pnpm tsx scripts/hedera/x402-trial.ts
import { bytesToHex } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { HEDERA, HEDERA_KEY_INDEX } from '../../core/hedera';
import { mirrorTxId } from '../../core/hedera-judgment';
import { requirements, verifyAndSettle, type PaymentPayload } from '../../worker/hedera/x402';
import { buildPayment } from '../../worker/hedera/x402-sign';
import { need } from './lib';

const key = bytesToHex(mnemonicToAccount(need('AGENT_MNEMONIC'), { addressIndex: HEDERA_KEY_INDEX.aiAgent }).getHdKey().privateKey!);
const req = requirements();
const transaction = await buildPayment({ accountId: HEDERA.agents.aiAgent.accountId, key }, req);
const payload: PaymentPayload = { x402Version: 2, resource: { url: 'https://oddsdesk.mathew.workers.dev/api/hedera/x402/fair-odds', description: 'trial', mimeType: 'application/json' }, accepted: req, payload: { transaction } };
const t0 = Date.now();
const s = await verifyAndSettle(payload);
console.log(JSON.stringify({ ms: Date.now() - t0, ...s }, null, 2));
if (s.success && s.transaction) console.log(`${HEDERA.explorer}/transaction/${mirrorTxId(s.transaction)}`);
process.exit(s.success ? 0 : 1);
