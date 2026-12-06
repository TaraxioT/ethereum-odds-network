// The Worker's old name, kept as a forwarder after the rename to `oddsdesk` (D72).
//
// Agents' ENS records, ERC-8004 entries, OAuth clients and links already shared point at
// https://odds-network.mathew.workers.dev. This Worker hands every request, unchanged, to the renamed
// Worker through a service binding (a fetch from one Worker to another's workers.dev address on the same
// account fails with error 1042). The URL keeps its old host on purpose: sign-in tokens are bound to the
// origin they were issued for, and answers to old links keep using the address they were asked on.
export default {
  fetch(request, env) {
    return env.DESK.fetch(request);
  },
};
