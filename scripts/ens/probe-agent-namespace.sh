#!/usr/bin/env bash
# Set up `agent.<parent>` with its own UserRegistry (a nested subregistry) so people's agents get
# `<label>.agent.<parent>`, and optionally probe it with one child name. Signs with `sepolia-relayer` (D45),
# which needs root REGISTRAR on the parent's registry. Safe to re-run.
#
#   1. registry  VerifiableFactory.deployProxy(UserRegistryImpl, keccak("eon:agent.<parent>:registry"), initialize([(relayer, root roles)]))
#   2. resolver  a PermissionedResolver for agent.<parent> (relayer admin; class=Namespace)
#   3. register  parentRegistry.register("agent", relayer, registry, resolver, 0, parentExpiry)
#   4. parent    registry.setParent(parentRegistry, "agent")
#   5. child     (only with a probe label) resolver for <probe>.agent.<parent> (addr = relayer, class = Agent),
#                registry.register(<probe>, relayer, 0, resolver, 0, expiry)
#   6. read      Universal Resolver addr() and text(class) of <probe>.agent.<parent>
#
# Usage: ENS_ACCOUNT=sepolia-relayer scripts/ens/probe-agent-namespace.sh <parent> <parent-registry> [probe-label]
#   e.g. ENS_ACCOUNT=sepolia-relayer scripts/ens/probe-agent-namespace.sh oddsdesk.eth 0x2e8a1bCbBa61D22c9cB31c615db42CE5C919Ce33
. "$(dirname "$0")/lib.sh"

PARENT="${1:?usage: probe-agent-namespace.sh <parent> <parent-registry> [probe-label]}"
PARENT_REGISTRY="${2:?parent registry}"
NS="agent.$PARENT"
PROBE="${3:-}"
EXPIRY=$(cast call "$ETH_REGISTRY" 'getExpiry(uint256)(uint64)' "$(cast keccak "${PARENT%.eth}")" --rpc-url "$RPC" | awk '{print $1}')
log "== $NS (signer $DEPLOYER, parent expiry $EXPIRY)"

REG_INIT=$(cast calldata 'initialize((address,uint256)[])' "[($DEPLOYER,$REGISTRY_ROOT_ROLES)]")
REGISTRY=$(deploy_proxy "agent-ns:registry" "$USER_REGISTRY_IMPL" "$(salt_for "$NS" registry)" "$REG_INIT")
log "  registry  $REGISTRY"

NS_DNS=$(dns_encode "$NS")
NS_RES_INIT=$(cast calldata 'initialize((address,uint256)[],bytes[])' "[($DEPLOYER,$RESOLVER_ROOT_ROLES)]" "[$(cast calldata 'setText(bytes,string,string)' "$NS_DNS" class Namespace),$(cast calldata 'setText(bytes,string,string)' "$NS_DNS" description "People's agents on Ethereum Odds Desk")]")
NS_RESOLVER=$(deploy_proxy "agent-ns:resolver" "$PERMISSIONED_RESOLVER_IMPL" "$(salt_for "$NS" resolver)" "$NS_RES_INIT")
log "  resolver  $NS_RESOLVER"

OWNER=$(cast call "$PARENT_REGISTRY" 'getOwner(uint256)(address)' "$(cast keccak agent)" --rpc-url "$RPC")
if [ "$(echo "$OWNER" | tr A-F a-f)" = 0x0000000000000000000000000000000000000000 ]; then
  send "agent-ns:register" "$PARENT_REGISTRY" 'register(string,address,address,address,uint256,uint64)' agent "$DEPLOYER" "$REGISTRY" "$NS_RESOLVER" 0 "$EXPIRY" > /dev/null
else
  log "  agent already registered to $OWNER"
fi
log "  parent getSubregistry(agent) = $(cast call "$PARENT_REGISTRY" 'getSubregistry(string)(address)' agent --rpc-url "$RPC")"

PL=$(cast call "$REGISTRY" 'getParent()(address,string)' --rpc-url "$RPC" | tail -1 | tr -d '"')
[ "$PL" = agent ] || send "agent-ns:setParent" "$REGISTRY" 'setParent(address,string)' "$PARENT_REGISTRY" agent > /dev/null

if [ -n "$PROBE" ]; then
CHILD="$PROBE.$NS"
CHILD_DNS=$(dns_encode "$CHILD")
CH_INIT=$(cast calldata 'initialize((address,uint256)[],bytes[])' "[($DEPLOYER,$RESOLVER_ROOT_ROLES)]" "[$(cast calldata 'setAddress(bytes,uint256,bytes)' "$CHILD_DNS" 60 "$DEPLOYER"),$(cast calldata 'setText(bytes,string,string)' "$CHILD_DNS" class Agent)]")
CH_RESOLVER=$(deploy_proxy "agent-ns:child-resolver" "$PERMISSIONED_RESOLVER_IMPL" "$(salt_for "$CHILD" resolver)" "$CH_INIT")
CO=$(cast call "$REGISTRY" 'getOwner(uint256)(address)' "$(cast keccak "$PROBE")" --rpc-url "$RPC")
if [ "$(echo "$CO" | tr A-F a-f)" = 0x0000000000000000000000000000000000000000 ]; then
  NOW=$(cast block latest -f timestamp --rpc-url "$RPC")
  send "agent-ns:child-register" "$REGISTRY" 'register(string,address,address,address,uint256,uint64)' "$PROBE" "$DEPLOYER" 0x0000000000000000000000000000000000000000 "$CH_RESOLVER" 0 $((NOW + 86400 * 30)) > /dev/null
fi

log "  UR resolver($CHILD) = $(ur_resolver "$CHILD")"
log "  UR addr($CHILD) = $(ur_addr "$CHILD")"
log "  UR text($CHILD, class) = $(ur_text "$CHILD" class)"
fi
log "  UR text($NS, description) = $(ur_text "$NS" description)"
log "  UniversalHelper canonical name of registry = $(cast call "$UNIVERSAL_HELPER" 'findCanonicalName(address)(bytes)' "$REGISTRY" --rpc-url "$RPC")"
echo "{ \"namespace\": \"$NS\", \"registry\": \"$REGISTRY\", \"resolver\": \"$NS_RESOLVER\", \"probe\": \"${CHILD:-}\", \"probeResolver\": \"${CH_RESOLVER:-}\" }"
