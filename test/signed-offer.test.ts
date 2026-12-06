import { describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { recoverTypedDataAddress } from 'viem';
import { hashOffer, offerFromJson, offerToJson, offerTypedData, ZERO_ADDRESS, ZERO_BYTES32, type SignedOffer } from '../core/signed-offer';
import { CHAIN, NETWORK, BOOKS, bookFor } from '../core/chain';
import { defaultEvolution, MAINNET_REVIEW_MIN } from '../worker/agents/evolution';
import mainnet from '../deployments/mainnet.json';

// The vector from contracts/test/OddsBookV3.t.sol (OddsBookV3HashVector): the contract's own hashOffer.
const BOOK = '0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f';
const offer: SignedOffer = {
  offerer: '0x1111111111111111111111111111111111111111',
  funder: '0x2222222222222222222222222222222222222222',
  source: '0x3333333333333333333333333333333333333333',
  params: '0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace00',
  offererStake: 8_000_000n,
  takerStake: 2_000_000n,
  expiresAt: 1_790_000_300n,
  deadline: 0n,
  duration: 3600n,
  challengeTo: ZERO_ADDRESS,
  exclusiveUntil: 0n,
  title: ZERO_BYTES32,
  nonce: 7n,
};

describe('OddsBook v3 signed offers', () => {
  it('hashes exactly as the contract does', () => {
    expect(hashOffer(1, BOOK, offer)).toBe('0x225fd29ecf44f0b09d6d678acf7d755407e902ef54efacb9a648b81dc97b6a4a');
  });

  it('a different chain or book gives a different hash (no replay across deployments)', () => {
    expect(hashOffer(11155111, BOOK, offer)).not.toBe(hashOffer(1, BOOK, offer));
    expect(hashOffer(1, '0x0000000000000000000000000000000000000001', offer)).not.toBe(hashOffer(1, BOOK, offer));
  });

  it('a signature recovers the offerer', async () => {
    const acct = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
    const mine = { ...offer, offerer: acct.address, funder: acct.address };
    const signature = await acct.signTypedData(offerTypedData(1, BOOK, mine));
    expect(await recoverTypedDataAddress({ ...offerTypedData(1, BOOK, mine), signature })).toBe(acct.address);
  });

  it('round-trips through JSON', () => {
    expect(offerFromJson(offerToJson(offer))).toEqual(offer);
  });
});

describe('network split (D92)', () => {
  it('tests and the default build run on Sepolia, unchanged', () => {
    expect(NETWORK).toBe('sepolia');
    expect(CHAIN.chainId).toBe(11155111);
    expect(BOOKS.length).toBe(2);
    expect(bookFor(CHAIN.firstId)).toBe(CHAIN.oddsBook);
  });

  it('the mainnet deployment file has the mainnet chain, USDC and ENS contracts', () => {
    expect(mainnet.chainId).toBe(1);
    expect(mainnet.tokens.usdc).toBe('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
    expect(mainnet.ensParent.name).toBe('oddsdesk.eth');
    expect(mainnet.ens.ethRegistry.toLowerCase()).toBe('0xf60aba43e1f7f3dab1186ff03b561401c9df85e2');
    expect(mainnet.bookVersion).toBe(3);
  });

  it('mainnet reviews every 2 hours', () => {
    expect(MAINNET_REVIEW_MIN).toBe(120);
    expect(defaultEvolution(false, true).intervalMin).toBe(120);
    expect(defaultEvolution(true).intervalMin).toBe(15);
    expect(defaultEvolution(false).intervalMin).toBe(60);
  });
});
