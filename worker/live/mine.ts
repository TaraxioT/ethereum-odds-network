// GET /api/bets/:id/mine: what the signed-in viewer is owed on one bet, read from OddsBook.
// The bet page uses it to offer a side bettor their payout or refund (claimSide) and to hide
// "Claim USDC" from a winner who was already paid at settlement (nothing held in `claimable`).

import type { BetMineResponse } from '../../core/api';
import { oddsBookAbi } from '../../core/abi';
import { bookFor } from '../../core/chain';
import { error, json } from '../http';
import { sessionUser } from '../session';
import { publicClient } from './clients';
import { chainId } from './params';

/** The parts of an OddsBook Bet that decide a side bettor's claim. */
export interface SideBook {
  /** 0 none, 1 live, 2 settled, 3 refunded. */
  status: number;
  /** 1 yes (offerer), 2 no (taker). */
  outcome: number;
  sideYes: bigint;
  sideNo: bigint;
  sideLeft: bigint;
  sideWinLeft: bigint;
}

/** What claimSide would pay this bettor now (the contract's own arithmetic), 0n when nothing. */
export function sideOwed(b: SideBook, yes: bigint, no: bigint): bigint {
  if (b.status !== 2 && b.status !== 3) return 0n;
  if (yes + no === 0n) return 0n;
  if (b.status === 3 || b.sideYes === 0n || b.sideNo === 0n) return yes + no;
  const winStake = b.outcome === 1 ? yes : no;
  if (winStake === 0n || b.sideWinLeft === 0n) return 0n;
  return (winStake * b.sideLeft) / b.sideWinLeft;
}

const NOTHING: BetMineResponse = { side: { yes: '0', no: '0', owed: '0' }, claimable: '0' };

export async function betMine(request: Request, env: Env, id: string): Promise<Response> {
  const user = sessionUser(request, env);
  if (!user) return json({ ...NOTHING, signedIn: false });
  if (env.DATA !== 'live') return json(NOTHING);
  const betId = chainId(id, 'b');
  if (betId === null) return error(404, `no bet ${id}`);
  const pc = publicClient(env);
  const book = bookFor(betId);
  const [b, [yes, no], claimable] = await Promise.all([
    pc.readContract({ address: book, abi: oddsBookAbi, functionName: 'getBet', args: [betId] }),
    pc.readContract({ address: book, abi: oddsBookAbi, functionName: 'sideStakeOf', args: [betId, user.address] }),
    pc.readContract({ address: book, abi: oddsBookAbi, functionName: 'claimable', args: [user.address] }),
  ]);
  const owed = sideOwed(
    { status: Number(b.status), outcome: Number(b.outcome), sideYes: BigInt(b.sideYes), sideNo: BigInt(b.sideNo), sideLeft: BigInt(b.sideLeft), sideWinLeft: BigInt(b.sideWinLeft) },
    yes,
    no,
  );
  const body: BetMineResponse = { side: { yes: yes.toString(), no: no.toString(), owed: owed.toString() }, claimable: claimable.toString() };
  return json(body);
}
