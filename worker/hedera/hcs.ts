// Writing to the Hedera Consensus Service (HCS) topic from the Worker (plan 07). Each agent writes from its
// own Hedera account, so the network itself records who wrote what. The Hedera SDK is large (about 3 MB),
// so it is loaded only when the first message is written. Never logs keys.
//
// The SDK retries a submission itself, with the same transaction id, so a retry can never write a message
// twice. Don't add retries around `publish`: a new transaction id could.
import { hexToBytes, type Hex } from 'viem';
import { HEDERA, type LogMsg } from '../../core/hedera';

type Sdk = typeof import('@hashgraph/sdk');
type Client = import('@hashgraph/sdk').Client;

let sdk: Promise<Sdk> | null = null;
export const loadSdk = () => (sdk ??= import('@hashgraph/sdk'));

/** A Hedera account that writes to the topic: its id ("0.0.123") and its ECDSA (secp256k1) private key. */
export interface Writer {
  accountId: string;
  key: Hex;
}

/** No address-book refresh: the SDK would otherwise set a 24-hour timer, which a Worker must not hold. */
export async function newClient(): Promise<Client> {
  const { Client } = await loadSdk();
  return new Client({ network: 'testnet', scheduleNetworkUpdate: false });
}

const clients = new Map<string, Promise<Client>>();
function clientFor(w: Writer): Promise<Client> {
  let c = clients.get(w.accountId);
  if (!c) {
    c = (async () => {
      const { AccountId, PrivateKey } = await loadSdk();
      const client = await newClient();
      client.setOperator(AccountId.fromString(w.accountId), PrivateKey.fromBytesECDSA(hexToBytes(w.key)));
      return client;
    })();
    clients.set(w.accountId, c);
    c.catch(() => clients.delete(w.accountId));
  }
  return c;
}

/**
 * Write one message to the topic, paid for (and so signed) by `w`. Returns its sequence number.
 *
 * `cosign` is for the desk account, which writes the owner's answers: the topic's submit key is fixed at
 * "any one of owner, quoter, AI agent" and has no admin key, so a new account can't be added to it. The
 * desk pays for the message (so the network records the desk as its author) and one of the three keys
 * signs it as the submit key. Signing as the submit key does not make that key the author.
 */
export async function publish(w: Writer, msg: LogMsg, cosign?: Hex): Promise<number> {
  if (!HEDERA.topic) throw new Error('no topic yet');
  const { PrivateKey, TopicMessageSubmitTransaction } = await loadSdk();
  const client = await clientFor(w);
  const tx = new TopicMessageSubmitTransaction().setTopicId(HEDERA.topic).setMessage(JSON.stringify(msg));
  if (cosign) {
    tx.freezeWith(client);
    await tx.sign(PrivateKey.fromBytesECDSA(hexToBytes(cosign)));
  }
  const res = await tx.execute(client);
  const receipt = await res.getReceipt(client);
  return Number(receipt.topicSequenceNumber ?? 0);
}

/**
 * A free end-to-end check that this Worker can reach Hedera and sign: submit a message signed by a random
 * key on `accountId`'s behalf. The network must answer INVALID_SIGNATURE (a failed precheck costs nothing
 * and writes nothing).
 */
export async function checkNetwork(accountId: string): Promise<{ ok: boolean; status: string }> {
  const { AccountId, PrivateKey, TopicMessageSubmitTransaction } = await loadSdk();
  const client = await newClient();
  client.setOperator(AccountId.fromString(accountId), PrivateKey.generateECDSA());
  try {
    await new TopicMessageSubmitTransaction().setTopicId(HEDERA.topic).setMessage('{}').execute(client);
    return { ok: false, status: 'accepted a message signed by the wrong key' };
  } catch (e) {
    const status = String((e as { status?: unknown }).status ?? (e as Error).message ?? e);
    return { ok: status === 'INVALID_SIGNATURE', status };
  } finally {
    client.close();
  }
}
