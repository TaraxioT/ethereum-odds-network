// The wallet layer's money-path pieces (decision D50): the Privy authorization signature,
// the per-kind policies, readable refusals, and recognising a sponsored transaction.

import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, encodeErrorResult, type Hex } from 'viem';
import { oddsBookAbi } from '../core/abi';
import { SEPOLIA } from '../core/chain';
import { sentBy, userOpEventAbi } from '../core/userop';
import { policyRules, STAKE_CAP, type Rule } from '../worker/wallets/policies';
import { authorizationSignature, authPublicKey, canonicalize, generateAuthorizationKey, PrivyError, rawSigToDer } from '../worker/wallets/privy';
import { privyReason } from '../worker/wallets/send';

const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** DER ECDSA signature -> raw r||s (64 bytes), for WebCrypto verify. */
function derToRaw(der: Uint8Array): Uint8Array {
  const out = new Uint8Array(64);
  let i = 2;
  for (const off of [0, 32]) {
    const len = der[i + 1]!;
    let v = der.slice(i + 2, i + 2 + len);
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    out.set(v, off + 32 - v.length);
    i += 2 + len;
  }
  return out;
}

describe('Privy authorization signature', () => {
  it('canonicalises JSON with sorted keys and no whitespace (RFC 8785)', () => {
    expect(canonicalize({ b: 1, a: { d: [true, null, 'x'], c: 2 } })).toBe('{"a":{"c":2,"d":[true,null,"x"]},"b":1}');
    expect(canonicalize({ z: undefined, y: 'é' })).toBe('{"y":"é"}');
  });

  it('encodes raw r||s as DER, adding a zero byte when the high bit is set', () => {
    const raw = new Uint8Array(64);
    raw[0] = 0x80;
    raw[63] = 0x01;
    const der = rawSigToDer(raw);
    expect(der[0]).toBe(0x30);
    expect(der[2]).toBe(0x02);
    expect(der[3]).toBe(33); // r gets a leading zero
    expect(der[4]).toBe(0x00);
    expect(Array.from(der.slice(-3))).toEqual([0x02, 0x01, 0x01]); // s is minimal
  });

  it('signs { version, method, url, body, headers } so the public key verifies it', async () => {
    const creds = { PRIVY_APP_ID: 'app-123', PRIVY_APP_SECRET: 'unused', PRIVY_AUTHORIZATION_KEY: await generateAuthorizationKey() };
    expect(creds.PRIVY_AUTHORIZATION_KEY.startsWith('wallet-auth:')).toBe(true);
    const req = { method: 'POST', url: 'https://api.privy.io/v1/wallets/w1/rpc', body: { method: 'personal_sign', params: { message: 'hi' } }, idempotencyKey: 'k1' };
    const sig = await authorizationSignature(creds, req);
    const payload = canonicalize({ version: 1, method: 'POST', url: req.url, body: req.body, headers: { 'privy-app-id': 'app-123', 'privy-idempotency-key': 'k1' } });
    const pub = await crypto.subtle.importKey('spki', unb64(await authPublicKey(creds)), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, derToRaw(unb64(sig)), new TextEncoder().encode(payload));
    expect(ok).toBe(true);
  });
});

const txRules = (rules: Rule[]) => rules.filter((r) => r.method === 'eth_sendTransaction' || r.method === 'wallet_sendCalls');
const cond = (r: Rule, field: string) => r.conditions.find((c) => c.field === field);

describe('wallet policies (one per kind, default deny, Sepolia only)', () => {
  it('pins every transaction rule to Sepolia and covers single sends and batches alike', () => {
    for (const kind of ['house', 'agent', 'user-agent', 'test-user'] as const) {
      const rules = txRules(policyRules(kind, { resolver: '0x0000000000000000000000000000000000000001', owner: '0x0000000000000000000000000000000000000002', house: '0x0000000000000000000000000000000000000003' }));
      for (const r of rules) expect(cond(r, 'chain_id')?.value).toBe(String(SEPOLIA.chainId));
      expect(rules.filter((r) => r.method === 'eth_sendTransaction').length).toBe(rules.filter((r) => r.method === 'wallet_sendCalls').length);
    }
  });

  it('denies takes and side bets over the per-bet cap', () => {
    const rules = policyRules('test-user');
    const deny = rules.filter((r) => r.action === 'DENY' && r.method === 'eth_sendTransaction');
    expect(deny.map((r) => cond(r, 'take.takerAmount') ?? cond(r, 'sideBet.amount')).map((c) => c?.value)).toEqual([STAKE_CAP.toString(), STAKE_CAP.toString()]);
  });

  it('lets USDC be approved only to the odds book or a Uniswap proxy / Permit2', () => {
    const approve = policyRules('agent').find((r) => r.name.startsWith('approve') && r.method === 'eth_sendTransaction')!;
    const spenders = cond(approve, 'approve.spender')!.value as string[];
    expect(spenders).toContain(SEPOLIA.oddsBook);
    expect(spenders).not.toContain(SEPOLIA.usdc);
  });

  it("people's agents may send USDC only to their owner; agents only back to the house", () => {
    const owner = '0x00000000000000000000000000000000000000aa' as Hex;
    const ua = policyRules('user-agent', { owner }).filter((r) => r.conditions.some((c) => String(c.field).startsWith('transfer.')));
    expect(ua.every((r) => cond(r, 'transfer.to')?.value === owner)).toBe(true);
    const house = '0x00000000000000000000000000000000000000bb' as Hex;
    const ag = policyRules('agent', { house }).filter((r) => r.conditions.some((c) => String(c.field).startsWith('transfer.')));
    expect(ag.length).toBeGreaterThan(0);
    expect(ag.every((r) => JSON.stringify(cond(r, 'transfer.to')?.value) === JSON.stringify([house]))).toBe(true);
    // Without an owner there is no transfer rule at all.
    expect(policyRules('user-agent').some((r) => r.conditions.some((c) => String(c.field).startsWith('transfer.')))).toBe(false);
  });

  it('agents bankroll only their own children (up to $10) and pay thinking only to the operator (up to $3)', () => {
    const child = '0x00000000000000000000000000000000000000dd' as Hex;
    const operator = '0x00000000000000000000000000000000000000ee' as Hex;
    const parent = '0x00000000000000000000000000000000000000ff' as Hex;
    const rules = policyRules('agent', { house: '0x00000000000000000000000000000000000000bb', parent, children: [child], operator }).filter((r) => r.method === 'eth_sendTransaction');
    const bank = rules.find((r) => r.name.startsWith('bankroll'))!;
    expect(cond(bank, 'transfer.to')?.value).toEqual([child]);
    expect(cond(bank, 'transfer.amount')?.value).toBe('10000000');
    const think = rules.find((r) => r.name.startsWith('pay for its own thinking'))!;
    expect(cond(think, 'transfer.to')?.value).toBe(operator);
    expect(cond(think, 'transfer.amount')?.value).toBe('3000000');
    const back = rules.find((r) => r.name.startsWith('return USDC'))!;
    expect(cond(back, 'transfer.to')?.value).toEqual(['0x00000000000000000000000000000000000000bb', parent]);
    // No children yet: no bankroll rule at all.
    expect(policyRules('agent', { operator }).some((r) => r.name.startsWith('bankroll'))).toBe(false);
  });

  it('allows writes to the wallet\'s own resolver only once it is known', () => {
    const resolver = '0x00000000000000000000000000000000000000cc' as Hex;
    expect(policyRules('agent').some((r) => r.name.startsWith('own ENS records'))).toBe(false);
    expect(policyRules('agent', { resolver }).filter((r) => r.name.startsWith('own ENS records')).every((r) => cond(r, 'to')?.value === resolver)).toBe(true);
  });
});

describe('readable refusals', () => {
  it('decodes an OddsBook custom error inside a Privy simulation failure', () => {
    const data = encodeErrorResult({ abi: oddsBookAbi, errorName: 'OfferClosed' } as never);
    const err = new PrivyError(400, '/v1/wallets/w/rpc', JSON.stringify({ error: `Execution reverted with data ${data}`, code: 'transaction_broadcast_failure' }));
    expect(privyReason(err)).toBe('OfferClosed');
  });
  it('keeps a revert string and names a policy refusal', () => {
    const msg = new PrivyError(400, '/x', JSON.stringify({ error: 'Execution reverted with reason: ERC20: transfer amount exceeds allowance. Details: ...', code: 'transaction_broadcast_failure' }));
    expect(privyReason(msg)).toBe('ERC20: transfer amount exceeds allowance');
    expect(privyReason(new PrivyError(400, '/x', JSON.stringify({ error: 'denied', code: 'policy_violation' })))).toBe("refused by the wallet's policy");
  });
});

describe('sponsored transactions', () => {
  it('attributes a user operation to its sender, not the bundler', () => {
    const sender = '0x4e16D4c517ce7f36ba1eDA00b494362327E510fE' as Hex;
    const topics = encodeEventTopics({ abi: userOpEventAbi, eventName: 'UserOperationEvent', args: { userOpHash: `0x${'11'.repeat(32)}`, sender, paymaster: `0x${'22'.repeat(20)}` } }) as Hex[];
    const log = (success: boolean) => ({
      address: '0x0000000071727De22E5E9d8BAf0edAc6f37da032' as Hex,
      topics: topics as [Hex, ...Hex[]],
      data: encodeAbiParameters([{ type: 'uint256' }, { type: 'bool' }, { type: 'uint256' }, { type: 'uint256' }], [0n, success, 1n, 1n]),
      blockHash: null, blockNumber: null, logIndex: null, transactionHash: null, transactionIndex: null, removed: false,
    });
    const bundler = '0x170f4967a427fe850b3e3f1c17b9a528e79f8807' as Hex;
    expect(sentBy({ from: bundler, logs: [log(true)] } as never, sender)).toBe(true);
    expect(sentBy({ from: bundler, logs: [log(false)] } as never, sender)).toBe(false);
    expect(sentBy({ from: bundler, logs: [log(true)] } as never, bundler)).toBe(true);
    expect(sentBy({ from: bundler, logs: [log(true)] } as never, '0x0000000000000000000000000000000000000009')).toBe(false);
  });
});
