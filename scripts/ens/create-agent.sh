#!/usr/bin/env bash
# Create an agent subname <label>.<parent> on Sepolia ENSv2:
#   its own PermissionedResolver (admin = deployer), a lease in the parent's UserRegistry owned by
#   the agent, the agent's setter role for ONE text key (agent-context), and the starting records
#   class=Agent, agent-context, addr(60)=owner. Safe to re-run: skips steps already done.
#
# Usage: [ENS_CLASS=Person] scripts/ens/create-agent.sh <parent.eth> <label> <owner> [lease-days] [agent-context]
#   e.g. scripts/ens/create-agent.sh odds-zzcvgh.eth house 0x09bFC6Ad4E4E8aE04c8624797163581AE92F4d8C
# Needs scripts/ens/.state/<parent>.json from register-parent.sh (or ENS_PARENT_REGISTRY set).
#
# Signatures used:
#   VerifiableFactory.deployProxy(address,uint256,bytes)
#   PermissionedResolver.initialize((address,uint256)[] grants, bytes[] calls)
#   UserRegistry.register(string label,address owner,address registry,address resolver,uint256 roleBitmap,uint64 expiry)
#   PermissionedResolver.grantSetterRoles(bytes setter,address account)   setter = setText(dnsName,key,"") calldata
#   PermissionedResolver.setText(bytes,string,string)
#   PermissionedResolver.setAddress(bytes dnsName,uint256 coinType,bytes addressBytes)

. "$(dirname "$0")/lib.sh"

PARENT="${1:?usage: create-agent.sh <parent.eth> <label> <owner> [lease-days] [agent-context]}"
LABEL="${2:?label}"
OWNER="${3:?owner address}"
DAYS="${4:-30}"
CONTEXT="${5:-$LABEL is an agent on Ethereum Odds Network (Sepolia test). It offers odds on ETH/USD price questions. Results are in odds-record.}"
AGENT_KEYS=(agent-context)   # text keys the agent's own key may edit
CLASS="${ENS_CLASS:-Agent}"   # ENS_CLASS=Person for people's names

NAME="$LABEL.$PARENT"
DNS=$(dns_encode "$NAME")
PARENT_REGISTRY="${ENS_PARENT_REGISTRY:-$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["registry"])' "$STATE_DIR/$PARENT.json")}"
lc() { echo "$1" | tr A-F a-f; }

log "== $NAME  owner $OWNER  (parent registry $PARENT_REGISTRY)"

# 1. Agent's own resolver.
RESOLVER=$(deploy_proxy "$LABEL-resolver:deployProxy" "$PERMISSIONED_RESOLVER_IMPL" "$(salt_for "$NAME" resolver)" "$(resolver_init "$DEPLOYER")")
log "  resolver  $RESOLVER"

# 2. Lease the subname to the agent. roleBitmap 0: the agent holds the token only; the network keeps
#    resolver, renew and unregister rights (ROLE_RENEW is root-only anyway), and with no
#    CAN_TRANSFER role the token cannot be moved.
LABELHASH=$(cast keccak "$LABEL")
CUR_OWNER=$(cast call "$PARENT_REGISTRY" 'getOwner(uint256)(address)' "$LABELHASH" --rpc-url "$RPC")
if [ "$(lc "$CUR_OWNER")" = "$(lc "$OWNER")" ]; then
  log "  already leased to owner"
else
  EXPIRY=$(( $(cast block latest -f timestamp --rpc-url "$RPC") + DAYS * 86400 ))
  send "$LABEL:registry.register" "$PARENT_REGISTRY" 'register(string,address,address,address,uint256,uint64)' \
    "$LABEL" "$OWNER" 0x0000000000000000000000000000000000000000 "$RESOLVER" 0 "$EXPIRY" > /dev/null
fi
CUR_RES=$(cast call "$PARENT_REGISTRY" 'getResolver(string)(address)' "$LABEL" --rpc-url "$RPC")
if [ "$(lc "$CUR_RES")" != "$(lc "$RESOLVER")" ]; then
  send "$LABEL:registry.setResolver" "$PARENT_REGISTRY" 'setResolver(uint256,address)' "$LABELHASH" "$RESOLVER" > /dev/null
fi

# 3. Grant the agent the setter role for its own keys only (ROLE_SET_TEXT = 1<<4 on resource keccak(key)).
for KEY in "${AGENT_KEYS[@]}"; do
  RES=$(cast keccak "$KEY")
  HAS=$(cast call "$RESOLVER" 'roles(uint256,address)(uint256)' "$RES" "$OWNER" --rpc-url "$RPC" | awk '{print $1}')
  if [ $(( HAS & 16 )) -eq 0 ]; then
    SETTER=$(cast calldata 'setText(bytes,string,string)' "$DNS" "$KEY" "")
    send "$LABEL:grantSetterRoles($KEY)" "$RESOLVER" 'grantSetterRoles(bytes,address)' "$SETTER" "$OWNER" > /dev/null
  fi
done

# 4. Starting records, written by the deployer as resolver admin.
set_text() {  # set_text key value
  [ "$(ur_text "$NAME" "$1")" = "\"$2\"" ] && { log "  text $1 already set"; return; }
  send "$LABEL:setText($1)" "$RESOLVER" 'setText(bytes,string,string)' "$DNS" "$1" "$2" > /dev/null
}
set_text class "$CLASS"
set_text agent-context "$CONTEXT"
if [ "$(lc "$(ur_addr "$NAME")")" != "$(lc "$OWNER")" ]; then
  send "$LABEL:setAddress(60)" "$RESOLVER" 'setAddress(bytes,uint256,bytes)' "$DNS" 60 "$OWNER" > /dev/null
fi

# 5. Read back through the Universal Resolver, and simulate the agent's own writes (eth_call, no tx).
EXP=$(cast call "$PARENT_REGISTRY" 'getExpiry(uint256)(uint64)' "$LABELHASH" --rpc-url "$RPC" | awk '{print $1}')
log "  registry: owner=$(cast call "$PARENT_REGISTRY" 'getOwner(uint256)(address)' "$LABELHASH" --rpc-url "$RPC") resolver=$CUR_RES expiry=$EXP"
log "  UR findResolver        = $(ur_resolver "$NAME")"
log "  UR text(class)         = $(ur_text "$NAME" class)"
log "  UR text(agent-context) = $(ur_text "$NAME" agent-context)"
log "  UR addr(60)            = $(ur_addr "$NAME")"
sim() { cast call "$RESOLVER" 'setText(bytes,string,string)' "$DNS" "$1" "x" --from "$OWNER" --rpc-url "$RPC" >/dev/null 2>&1 && echo allowed || echo reverted; }
log "  owner may write agent-context: $(sim agent-context); odds-record: $(sim odds-record); class: $(sim class)"

cat > "$STATE_DIR/$NAME.json" <<EOF
{ "name": "$NAME", "owner": "$OWNER", "resolver": "$RESOLVER", "expiry": $EXP }
EOF
cat "$STATE_DIR/$NAME.json"
