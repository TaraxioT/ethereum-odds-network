// Stand-in for @hashgraph/sdk in tests (vitest.config.ts aliases it here). The real SDK is about 3 MB, and sending
// it to a workerd test isolate overflows the test pool's WebSocket (1009, message too large) and kills the run.
// Anything that reaches it in a test fails loudly; the live checks under /admin/hedera exercise the real SDK.
const missing = (name: string) =>
  new Proxy(function () {}, {
    get: () => { throw new Error(`@hashgraph/sdk.${name} is not available in tests`); },
    construct: () => { throw new Error(`@hashgraph/sdk.${name} is not available in tests`); },
    apply: () => { throw new Error(`@hashgraph/sdk.${name} is not available in tests`); },
  });
export const AccountId = missing('AccountId');
export const Client = missing('Client');
export const Hbar = missing('Hbar');
export const PrivateKey = missing('PrivateKey');
export const TopicMessageSubmitTransaction = missing('TopicMessageSubmitTransaction');
export const TransactionId = missing('TransactionId');
export const TransferTransaction = missing('TransferTransaction');
