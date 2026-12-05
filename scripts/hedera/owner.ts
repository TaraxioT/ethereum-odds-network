// The person in charge of the AI agent. Each command writes one message to the HCS topic from the
// owner's Hedera account (HEDERA_PK); the agent obeys only messages paid for by that account.
//   pnpm hedera:approve [id]   say yes to a bet waiting for approval (the latest one if no id is given)
//   pnpm hedera:deny [id]      say no to it
//   pnpm hedera:halt           kill switch: the AI agent sends nothing until resumed
//   pnpm hedera:resume
import { hashscanTopic } from '../../core/hedera';
import { closeSdk, log, publish, readTopic } from './lib';

const [cmd, arg] = process.argv.slice(2);

if (cmd === 'halt' || cmd === 'resume') {
  await publish('owner', { t: 'halt', on: cmd === 'halt', ...(arg ? { note: arg.slice(0, 120) } : {}) });
  log(cmd === 'halt' ? 'kill switch ON: the AI agent will send nothing' : 'kill switch off: the AI agent may bet again');
} else if (cmd === 'approve' || cmd === 'deny') {
  const { state } = await readTopic();
  const waiting = state.decisions.filter((d) => d.status === 'needs_approval' && d.approval === undefined && !d.tx && !d.error);
  const dec = arg ? waiting.find((d) => d.id === arg) : waiting.at(-1);
  if (!dec) {
    log(arg ? `no bet with id ${arg} is waiting for approval` : 'no bet is waiting for approval');
    process.exitCode = 1;
  } else {
    await publish('owner', { t: 'approval', id: dec.id, ok: cmd === 'approve' });
    log(`${cmd === 'approve' ? 'approved' : 'denied'} ${dec.id}`);
  }
} else {
  log('usage: owner.ts approve [id] | deny [id] | halt | resume');
  process.exitCode = 1;
}
log(hashscanTopic());
closeSdk();
