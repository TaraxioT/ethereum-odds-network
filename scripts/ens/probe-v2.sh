#!/usr/bin/env bash
# ENSv2 probes on Sepolia for titles, the Hall and lineage (results go to docs/10-findings.md, F-ENS-T*).
# Uses a throwaway UserRegistry so no real name is touched, plus one nesting probe under the parent.
#
#   P1 max expiry        register a label with expiry 2^64-1
#   P2 renew scope       the token owner holding token-level ROLE_RENEW tries renew (eth_call)
#   P3 lapse             a 90 s lease: getResolver/status before and after expiry, and through the Universal Resolver
#   P4 role expiry       token-level roles granted at register: still held after the name lapses?
#   P5 revive            root ROLE_RENEW renews the lapsed name: resolver and token roles back?
#   P6 re-register       a lapsed name registered again by ROLE_REGISTRAR to a new owner
#   P7 nesting           <label>.probe-nest.<parent> resolved through a subregistry, via the Universal Resolver
#
# Usage: scripts/ens/probe-v2.sh   (signs with sepolia-deployer; eth_call as sepolia-relayer)

. "$(dirname "$0")/lib.sh"

PARENT=odds-zzcvgh.eth
PARENT_REGISTRY=0xA1D318a2C62E08901631041699Ffe64c9B027D70
RELAYER=$(cast wallet address --account sepolia-relayer --password '')
ZERO=0x0000000000000000000000000000000000000000
RUN="probe-$(date +%s)"
ROLE_RENEW=$((1 << 16))
ROLE_SET_RESOLVER=$((1 << 24))
now() { cast block latest -f timestamp --rpc-url "$RPC"; }
call_as() { local from="$1"; shift; cast call --from "$from" "$@" --rpc-url "$RPC" 2>&1 | tail -1; }

log "== run $RUN  $(date -u +%FT%TZ)"

# Throwaway registry: deployer holds every root role.
REG_INIT=$(cast calldata 'initialize((address,uint256)[])' "[($DEPLOYER,$REGISTRY_ROOT_ROLES)]")
REG=$(deploy_proxy "$RUN:registry" "$USER_REGISTRY_IMPL" "$(salt_for "$RUN" registry)" "$REG_INIT")
log "probe registry $REG"

# A resolver for probe names, records written at deploy.
NEST_NAME="kid.probe-nest.$PARENT"
SHORT_NAME="short.probe-nest.$PARENT"
INIT=$(cast calldata 'initialize((address,uint256)[],bytes[])' "[($DEPLOYER,$RESOLVER_ROOT_ROLES)]" \
  "[$(cast calldata 'setText(bytes,string,string)' "$(dns_encode "$NEST_NAME")" probe nested-ok),$(cast calldata 'setText(bytes,string,string)' "$(dns_encode "$SHORT_NAME")" probe short-ok)]")
RES=$(deploy_proxy "$RUN:resolver" "$PERMISSIONED_RESOLVER_IMPL" "$(salt_for "$RUN" resolver)" "$INIT")
log "probe resolver $RES"

# P1 max expiry
MAX=18446744073709551615
send "P1:register-max" "$REG" 'register(string,address,address,address,uint256,uint64)' maxexp "$DEPLOYER" "$ZERO" "$RES" 0 "$MAX" > /dev/null || true
log "P1 getExpiry(maxexp) = $(cast call "$REG" 'getExpiry(uint256)(uint64)' "$(cast keccak maxexp)" --rpc-url "$RPC")"

# P7 nesting: probe-nest.<parent> -> subregistry REG (deployer has root registrar on the parent registry)
LH=$(cast keccak probe-nest)
CUR=$(cast call "$PARENT_REGISTRY" 'getSubregistry(string)(address)' probe-nest --rpc-url "$RPC")
if [ "$(echo "$CUR" | tr A-F a-f)" = "$ZERO" ]; then
  send "P7:parent-register-probe-nest" "$PARENT_REGISTRY" 'register(string,address,address,address,uint256,uint64)' probe-nest "$DEPLOYER" "$REG" "$ZERO" 0 $(( $(now) + 86400 )) > /dev/null
else
  send "P7:parent-setSubregistry" "$PARENT_REGISTRY" 'setSubregistry(uint256,address)' "$LH" "$REG" > /dev/null
fi
send "P7:register-kid" "$REG" 'register(string,address,address,address,uint256,uint64)' kid "$DEPLOYER" "$ZERO" "$RES" 0 $(( $(now) + 86400 )) > /dev/null
log "P7 UR text($NEST_NAME, probe) = $(ur_text "$NEST_NAME" probe 2>&1 | tail -1)"
log "P7 UR resolver($NEST_NAME) = $(ur_resolver "$NEST_NAME" 2>&1 | tail -1)"

# P3/P4 a 90 s lease, owner = relayer with token-level RENEW + SET_RESOLVER
EXP=$(( $(now) + 90 ))
send "P3:register-short" "$REG" 'register(string,address,address,address,uint256,uint64)' short "$RELAYER" "$ZERO" "$RES" $((ROLE_RENEW | ROLE_SET_RESOLVER)) "$EXP" > /dev/null
SID=$(cast keccak short)
RESOURCE=$(cast call "$REG" 'getResource(uint256)(uint256)' "$SID" --rpc-url "$RPC" | awk '{print $1}')
log "P3 expiry=$EXP status=$(cast call "$REG" 'getStatus(uint256)(uint8)' "$SID" --rpc-url "$RPC") resolver=$(cast call "$REG" 'getResolver(string)(address)' short --rpc-url "$RPC")"
log "P3 UR text before lapse = $(ur_text "$SHORT_NAME" probe 2>&1 | tail -1)"
log "P4 relayer roles on token resource before lapse = $(cast call "$REG" 'roles(uint256,address)(uint256)' "$RESOURCE" "$RELAYER" --rpc-url "$RPC")"
log "P4 hasRoles(SET_RESOLVER) before = $(cast call "$REG" 'hasRoles(uint256,uint256,address)(bool)' "$RESOURCE" $ROLE_SET_RESOLVER "$RELAYER" --rpc-url "$RPC")"

# P2 renew scope: token owner with token-level ROLE_RENEW
log "P2 owner renew (token ROLE_RENEW) eth_call: $(call_as "$RELAYER" "$REG" 'renew(uint256,uint64)' "$SID" $((EXP + 60)))"
log "P2 owner setResolver (token ROLE_SET_RESOLVER) eth_call: $(call_as "$RELAYER" "$REG" 'setResolver(uint256,address)' "$SID" "$RES")"

log "waiting for the lease to lapse..."
while [ "$(now)" -le "$EXP" ]; do sleep 6; done
sleep 13
log "P3 after lapse t=$(now): status=$(cast call "$REG" 'getStatus(uint256)(uint8)' "$SID" --rpc-url "$RPC") resolver=$(cast call "$REG" 'getResolver(string)(address)' short --rpc-url "$RPC") owner=$(cast call "$REG" 'getOwner(uint256)(address)' "$SID" --rpc-url "$RPC")"
log "P3 UR text after lapse = $(ur_text "$SHORT_NAME" probe 2>&1 | tail -1)"
RESOURCE2=$(cast call "$REG" 'getResource(uint256)(uint256)' "$SID" --rpc-url "$RPC" | awk '{print $1}')
log "P4 resource before=$RESOURCE after=$RESOURCE2; hasRoles(SET_RESOLVER) after = $(cast call "$REG" 'hasRoles(uint256,uint256,address)(bool)' "$RESOURCE2" $ROLE_SET_RESOLVER "$RELAYER" --rpc-url "$RPC")"
log "P4 owner setResolver after lapse eth_call: $(call_as "$RELAYER" "$REG" 'setResolver(uint256,address)' "$SID" "$RES")"

# P5 revive with root ROLE_RENEW
send "P5:revive" "$REG" 'renew(uint256,uint64)' "$SID" $(( $(now) + 120 )) > /dev/null
log "P5 after revive: status=$(cast call "$REG" 'getStatus(uint256)(uint8)' "$SID" --rpc-url "$RPC") resolver=$(cast call "$REG" 'getResolver(string)(address)' short --rpc-url "$RPC") owner=$(cast call "$REG" 'getOwner(uint256)(address)' "$SID" --rpc-url "$RPC")"
RESOURCE3=$(cast call "$REG" 'getResource(uint256)(uint256)' "$SID" --rpc-url "$RPC" | awk '{print $1}')
log "P5 hasRoles(SET_RESOLVER) after revive = $(cast call "$REG" 'hasRoles(uint256,uint256,address)(bool)' "$RESOURCE3" $ROLE_SET_RESOLVER "$RELAYER" --rpc-url "$RPC")"
log "P5 UR text after revive = $(ur_text "$SHORT_NAME" probe 2>&1 | tail -1)"

# P6 a lapsed name registered again to a new owner (needs it to lapse again: use a fresh 30 s label)
EXP6=$(( $(now) + 30 ))
send "P6:register-temp" "$REG" 'register(string,address,address,address,uint256,uint64)' temp "$RELAYER" "$ZERO" "$RES" 0 "$EXP6" > /dev/null
while [ "$(now)" -le "$EXP6" ]; do sleep 6; done
sleep 13
send "P6:re-register" "$REG" 'register(string,address,address,address,uint256,uint64)' temp "$DEPLOYER" "$ZERO" "$RES" 0 $(( $(now) + 600 )) > /dev/null || true
log "P6 owner after re-register = $(cast call "$REG" 'getOwner(uint256)(address)' "$(cast keccak temp)" --rpc-url "$RPC")"

log "== done $RUN"
