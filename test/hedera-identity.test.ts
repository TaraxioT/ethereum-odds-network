// D87: the Hedera agents' identity: names, the HCS-14 id, the ERC-8004 registration file.
import { describe, expect, it } from 'vitest';
import {
  HEDERA_AGENTS,
  HEDERA_DEPT_NAME,
  canonicalJson,
  hederaRegistrationFile,
  hederaUaid,
  registeredOf,
  uaidAid,
} from '../core/hedera-identity';
import { labelsBelowParent } from '../worker/names/tree';

describe('Hedera agent names (D87)', () => {
  it('sit in the fifth department under the desk agent', () => {
    expect(HEDERA_DEPT_NAME).toBe('hedera.agent.oddsdesk.eth');
    expect(HEDERA_AGENTS.quoter.name).toBe('hbar-formula.hedera.agent.oddsdesk.eth');
    expect(HEDERA_AGENTS.aiAgent.name).toBe('hbar-thinker.hedera.agent.oddsdesk.eth');
    expect(labelsBelowParent(HEDERA_AGENTS.aiAgent.name)).toEqual(['agent', 'hedera', 'hbar-thinker']);
  });
});

describe('HCS-14 uaid:aid', () => {
  // Same canonical form and hash as @hashgraphonline/standards-sdk 0.1.192 createUaid(); the hash was
  // also recomputed independently (Python hashlib SHA-384 + base58) for this vector.
  const d = { registry: 'HOL', name: ' Support Agent ', version: '1.0.0', protocol: 'HCS-10', nativeId: 'hedera:testnet:0.0.123456', skills: [2, 0] };
  it('normalizes and orders the fields', () => {
    expect(canonicalJson(d)).toBe('{"skills":[0,2],"name":"Support Agent","nativeId":"hedera:testnet:0.0.123456","protocol":"hcs-10","registry":"hol","version":"1.0.0"}');
  });
  it('hashes to the known id', () => {
    expect(uaidAid(d)).toBe('uaid:aid:31fK4VLbysmmDi529P7fX9hoeXDkrCMJWTZL9xjxHZVLykuMSqRrq1aShdzqYrgLKt;uid=0;registry=hol;nativeId=hedera:testnet:0.0.123456');
  });
  it('the recorded ids match the agents they name', () => {
    for (const role of ['quoter', 'aiAgent'] as const) {
      const reg = registeredOf(role);
      if (!reg) continue;
      expect(reg.uaid).toBe(hederaUaid(HEDERA_AGENTS[role], reg.agentId));
      expect(reg.uaid).toContain(`nativeId=hedera:testnet:${HEDERA_AGENTS[role].accountId}`);
    }
  });
});

describe('ERC-8004 registration file', () => {
  it('points back at the entry on chain 296', () => {
    const reg = { agentId: 618, tx: '0x', uaid: 'uaid:aid:x' };
    const f = hederaRegistrationFile(HEDERA_AGENTS.quoter, reg) as { registrations: Array<{ agentRegistry: string }>; services: Array<{ name: string; endpoint: string }> };
    expect(f.registrations[0]!.agentRegistry).toBe('eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e');
    expect(f.services.find((s) => s.name === 'HCS-14')?.endpoint).toBe('uaid:aid:x');
    expect(f.services.find((s) => s.name === 'hederaAccount')?.endpoint).toBe('hedera:testnet:0.0.11747061');
  });
});

describe('Hedera ENS records (worker/hedera/names.ts)', async () => {
  const { generatePrivateKey, privateKeyToAccount } = await import('viem/accounts');
  const { recoverTypedDataAddress, decodeAbiParameters } = await import('viem');
  const { records, plans } = await import('../worker/hedera/names');
  const { consentTypedData } = await import('../worker/agents/records');
  const key = generatePrivateKey();
  const address = privateKeyToAccount(key).address;
  const p = { label: 'hbar-thinker.hedera.agent', name: 'hbar-thinker.hedera.agent.oddsdesk.eth', address, key, parent: HEDERA_DEPT_NAME, context: 'x', registration: { agentId: 619 } };

  it('carry ENSIP-25, ENSIP-26 and an ENSIP-28 consent the Hedera key signed, and no odds-record', async () => {
    const r = await records(p);
    expect(r.texts['agent-registration[0x00010000020128148004a818bfb912233c491871b3d84c89a494bd9e][619]']).toBe('1');
    expect(r.texts['agent-endpoint[web]']).toBe('https://oddsdesk.mathew.workers.dev/hedera');
    expect(r.texts['odds-record']).toBeUndefined();
    const consent = r.data[`accounts[296][${address.toLowerCase()}]`]!;
    const [expiresAt, signature] = decodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }], consent);
    const signer = await recoverTypedDataAddress({ ...consentTypedData(p.name, 11155111, 296, address, expiresAt), signature });
    expect(signer).toBe(address);
    expect(r.data['accounts[296]']).toBe(`0x${address.slice(2).toLowerCase().padStart(64, '0')}`);
  });

  it('refuse a key that is not the agent\'s', async () => {
    await expect(records({ ...p, key: generatePrivateKey() })).rejects.toThrow(/signs as/);
  });

  it('issue the department first, then the two agents', () => {
    expect(plans({} as Env).map((x) => x.label)).toEqual(['hedera.agent', 'hbar-formula.hedera.agent', 'hbar-thinker.hedera.agent']);
  });
});
