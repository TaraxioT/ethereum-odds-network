// Lineage: a spawned child agent is a real nested ENS name in its parent's own subregistry, e.g.
// eth-dips.targets.agent.oddsdesk.eth, with its own resolver (decisions D57, D62). The tree walk itself
// (registryOf, ensureSubregistry) lives in tree.ts; fleet agents are issued by worker/agents/ens.ts.
//
//   1. subregistry  if the parent has none: VerifiableFactory.deployProxy(UserRegistryImpl, keccak("eon:<parent>:registry"),
//                     initialize([(relayer, REGISTRAR|UNREGISTER|RENEW|SET_SUBREGISTRY|SET_RESOLVER + admins)]))
//                   then <parent's registry>.setSubregistry(labelhash(parent label), registry)
//                   (the relayer holds root ROLE_SET_SUBREGISTRY on the network's registry; no ROLE_UPGRADE anywhere)
//   2. the child    the same steps as any name (worker/names/issue.ts): its own resolver with class=Agent,
//                   parent and thesis written at deploy, the hook's odds-record and marked-by roles, registered
//                   in the parent's subregistry, linked in the record hook.
//
// A child lives only as long as its parent: when the parent's lease lapses, the parent's subregistry stops
// resolving and so does every name under it (checked on Sepolia, docs/10-findings.md).
//

import type { LineageNode } from '../../core/grid';
import { parseOddsRecord } from '../live/decode';
import { ensAddress, ensText } from '../live/ens';
import { HOUSE_NAME } from '../agents/roster';
import { labelsBelowParent } from './tree';

export { CHILD_REGISTRY_ROLES, ensureSubregistry, labelsBelowParent, registryOf } from './tree';

/**
 * GET /api/lineage (live): every agent name the hook linked, with its parent (the `parent` record, or the next
 * name up for a nested name) and thesis, read through the Universal Resolver. A name that no longer resolves
 * (lease lapsed or unregistered) is shown as pruned.
 */
export async function readLineage(env: Env, agents: Array<{ address: string; name: string; record: string | null }>): Promise<LineageNode[]> {
  return Promise.all(
    agents.map(async (a): Promise<LineageNode> => {
      const nested = labelsBelowParent(a.name).length > 1;
      const [addr, parentRec, thesis] = await Promise.all([
        ensAddress(env, a.name),
        ensText(env, a.name, 'parent').then((r) => r.value || null).catch(() => null),
        ensText(env, a.name, 'thesis').then((r) => r.value || null).catch(() => null),
      ]);
      const parent = parentRec ?? (nested ? a.name.slice(a.name.indexOf('.') + 1) : a.name === HOUSE_NAME ? null : HOUSE_NAME);
      return { name: a.name, parent, ...(thesis ? { thesis } : {}), status: addr ? 'alive' : 'pruned', net: parseOddsRecord(a.record)?.net ?? '0' };
    }),
  );
}
