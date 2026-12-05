// Checks core/chain.ts encoders against the deployed sources (checkParams). Run: npx tsx scripts/check-encoders.mts
import { createPublicClient, http } from 'viem';
import { sepolia } from 'viem/chains';
import { SEPOLIA, encodeAtTime, encodeHeadToHead, encodeTouch, AtTimeKind, TouchKind, price18, dnsEncode } from '../core/chain';
import { pythAtTimeSourceAbi, pythHeadToHeadSourceAbi, pythTouchSourceAbi } from '../core/abi';
const c = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) });
const r = async (p: Promise<unknown>, n: string) => { try { await p; console.log('ok', n); } catch (e) { console.log('FAIL', n, (e as Error).message.split('\n')[0]); } };
await r(c.readContract({ address: SEPOLIA.atTimeSource, abi: pythAtTimeSourceAbi, functionName: 'checkParams', args: [encodeAtTime('ETH', AtTimeKind.Above, price18(1400))] }), 'atTime above');
await r(c.readContract({ address: SEPOLIA.atTimeSource, abi: pythAtTimeSourceAbi, functionName: 'checkParams', args: [encodeAtTime('BTC', AtTimeKind.Between, price18(43000), price18(44000))] }), 'atTime between');
await r(c.readContract({ address: SEPOLIA.atTimeSource, abi: pythAtTimeSourceAbi, functionName: 'checkParams', args: [encodeAtTime('DOGE', AtTimeKind.UpPct, 1000n)] }), 'moonshot');
await r(c.readContract({ address: SEPOLIA.headToHeadSource, abi: pythHeadToHeadSourceAbi, functionName: 'checkParams', args: [encodeHeadToHead('SOL', 'ETH')] }), 'h2h');
await r(c.readContract({ address: SEPOLIA.touchSource, abi: pythTouchSourceAbi, functionName: 'checkParams', args: [encodeTouch('BTC', TouchKind.TouchAbove, price18(44500))] }), 'touch');
await r(c.readContract({ address: SEPOLIA.touchSource, abi: pythTouchSourceAbi, functionName: 'checkParams', args: [encodeTouch('ETH', TouchKind.MoveEitherPct, 200n)] }), 'bigmove');
console.log(dnsEncode('house.odds-zzcvgh.eth'));
