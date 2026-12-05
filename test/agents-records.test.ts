import { decodeAbiParameters, keccak256, recoverTypedDataAddress, toBytes } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import {
  accountsKey,
  accountsValue,
  agentRecords,
  agentRegistrationKey,
  consentDomainSeparator,
  consentKey,
  consentTypedData,
  consentValue,
  erc7930,
  formatSettings,
  parseSettings,
  paymentPreference,
} from '../worker/agents/records';

// Anvil's well-known first test key (public; never funded on any real chain).
const TEST_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as const;
const TEST_ADDR = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as const;

describe('ERC-7930', () => {
  it('matches the ENSIP-25 and ENSIP-31 examples', () => {
    expect(erc7930(1, '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432')).toBe('0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432');
    expect(erc7930(1, '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48')).toBe('0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48');
    expect(erc7930(8453, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913')).toBe('0x0001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda02913');
    expect(erc7930(1, null)).toBe('0x00010000010100');
  });

  it('encodes the Sepolia ERC-8004 IdentityRegistry (docs/10-findings.md)', () => {
    expect(erc7930(11155111, '0x8004A818BFB912233c491871b3d84c89A494BD9e')).toBe('0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e');
  });

  it('ENSIP-31: entries are joined end to end', () => {
    expect(
      paymentPreference([
        { chainId: 1, token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' },
        { chainId: 8453, token: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' },
        { chainId: 1, token: null },
      ]),
    ).toBe('0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' + '0001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda02913' + '00010000010100');
  });
});

describe('ENSIP-25 key', () => {
  it('matches the spec example and our Sepolia key', () => {
    expect(agentRegistrationKey(1, '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432', 167)).toBe(
      'agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][167]',
    );
    expect(agentRegistrationKey(11155111, '0x8004A818BFB912233c491871b3d84c89A494BD9e', 42n)).toBe(
      'agent-registration[0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e][42]',
    );
    expect(() => agentRegistrationKey(1, '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432', '1]')).toThrow();
  });
});

describe('ENSIP-28 consent', () => {
  it('uses the spec type hash and Sepolia domain separator', () => {
    expect(keccak256(toBytes('Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)'))).toBe(
      '0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d',
    );
    expect(consentDomainSeparator(11155111)).toBe('0x0e8de794261382cbb6e04b05bebc36d7e32e3461ee7f992d81fb7236a1419cd6');
    expect(consentDomainSeparator(1)).toBe('0xefbd5fd6831eeaf1b039217878898cb25c5afb12a1789321e1e4b870d56bdab0');
  });

  it('signs the same bytes as `cast wallet sign --data` (known vector)', async () => {
    const td = consentTypedData('pairs.odds-zzcvgh.eth', 11155111, 11155111, TEST_ADDR, 1_830_000_000n);
    const sig = await privateKeyToAccount(TEST_KEY).signTypedData(td);
    // cast wallet sign --private-key <anvil key 0> --data --from-file consent.json (same domain and message)
    expect(sig).toBe(
      '0xba3a82d6b5595f5eaeac7f7ffbabbc0b8345114303d399d5f7ea8ab2e598de760a1a4a90c115af6fa49a72882e6edae9e53414f17afbbb6043335cdd108a01ab1c',
    );
    expect(await recoverTypedDataAddress({ ...td, signature: sig })).toBe(TEST_ADDR);
  });

  it('record keys and values', () => {
    expect(accountsKey(11155111)).toBe('accounts[11155111]');
    expect(consentKey(11155111, TEST_ADDR)).toBe('accounts[11155111][0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266]');
    expect(accountsValue([TEST_ADDR])).toBe('0x000000000000000000000000f39fd6e51aad88f6f4ce6ab8827279cfffb92266');
    const v = consentValue(1_830_000_000n, '0x1234');
    expect(decodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }], v)).toEqual([1_830_000_000n, '0x1234']);
  });
});

describe('settings and the record set', () => {
  it('round-trips the settings line', () => {
    const s = { family: 'head-to-head' as const, margin: 0.04, maxPot: 20 };
    expect(formatSettings(s)).toBe('family=head-to-head; margin=4%; max pot=$20');
    expect(parseSettings(formatSettings(s))).toEqual(s);
    expect(parseSettings(formatSettings({ ...s, margin: 0.025 }))!.margin).toBeCloseTo(0.025, 9);
    expect(parseSettings('nonsense')).toBeNull();
  });

  it('lists every record with who writes it', () => {
    const recs = agentRecords({
      name: 'pairs.odds-zzcvgh.eth',
      address: TEST_ADDR,
      context: 'Pairs specialist.',
      settings: { family: 'head-to-head', margin: 0.04, maxPot: 20 },
      parent: 'house.odds-zzcvgh.eth',
      registration: { chainId: 11155111, registry: '0x8004A818BFB912233c491871b3d84c89A494BD9e', agentId: 7n },
      consent: { expiresAt: 1n, signature: '0x12' },
      usdc: { chainId: 11155111, token: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238' },
    });
    const keys = recs.map((r) => (r.kind === 'addr' ? 'addr(60)' : r.key));
    expect(keys).toEqual([
      'class',
      'schema',
      'addr(60)',
      'settings',
      'parent',
      'agent-registration[0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e][7]',
      'accounts[11155111]',
      `accounts[11155111][${TEST_ADDR.toLowerCase()}]`,
      'agent-context',
      'agent-endpoint[mcp]',
      'agent-endpoint[a2a]',
      'agent-endpoint[web]',
      'payment-preference',
    ]);
    expect(recs.filter((r) => r.writer === 'agent').map((r) => (r.kind === 'addr' ? '' : r.key))).toEqual([
      'agent-context',
      'agent-endpoint[mcp]',
      'agent-endpoint[a2a]',
      'agent-endpoint[web]',
      'payment-preference',
    ]);
    const pref = recs.find((r) => r.kind === 'data' && r.key === 'payment-preference')!;
    expect(pref.value).toBe('0x0001000003aa36a7141c7d4b196cb0c7b01d743fbc6116a902379c7238');
  });
});
