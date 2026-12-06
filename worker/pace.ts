// The demo pace (PACE=demo, a Worker var): agents wake, quote and review on a minutes scale so a
// recording sees offers, takes, settlements and family reviews within one sitting. Normal pace is
// for a desk left running. Bet length floors (2 minutes) are the same at both paces.
// PACE=mainnet (D92, the oddsdesk-mainnet Worker): normal pace, and the desk reviews its workers only every
// 2 hours, so evolution moves slowly where every birth and prune costs real gas.

export const demoPace = (env: unknown): boolean => (env as { PACE?: string }).PACE === 'demo';

/** D92: the slow mainnet pace (reviews every 2 hours). */
export const mainnetPace = (env: unknown): boolean => (env as { PACE?: string }).PACE === 'mainnet';
