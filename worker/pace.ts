// The demo pace (PACE=demo, a Worker var): agents wake, quote and review on a minutes scale so a
// recording sees offers, takes, settlements and family reviews within one sitting. Normal pace is
// for a desk left running. Bet length floors (2 minutes) are the same at both paces.

export const demoPace = (env: unknown): boolean => (env as { PACE?: string }).PACE === 'demo';
