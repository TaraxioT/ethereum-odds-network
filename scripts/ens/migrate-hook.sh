#!/usr/bin/env bash
# After contracts/script/DeployTitles.s.sol: move every name from the old EnsRecordHook to the new one.
#   1. For each name the old hook linked (its Linked events): link it in the new hook, grant the new hook the
#      `odds-record` and `marked-by` setter roles on the name's resolver, and revoke the old hook's
#      `odds-record` role (so a stale `sync` on the old hook can never overwrite a newer record).
#      The resolver admin is the relayer (names issued by the Worker) or the deployer (names made by scripts).
#   2. Grant the relayer root ROLE_SET_SUBREGISTRY on the parent registry (lineage: child names nest under an
#      agent's own subregistry).
#   3. Hand the new hook and Titles to the relayer (two-step ownership).
# Safe to re-run: every step reads the chain first.
#
# Usage: scripts/ens/migrate-hook.sh <newHook> <titles>

. "$(dirname "$0")/lib.sh"

NEW_HOOK="${1:?new hook}"
TITLES="${2:?titles}"
OLD_HOOK=0xD04d463B34ad8edcf60D2b064718B3d22b8CC21e
PARENT_REGISTRY=0xA1D318a2C62E08901631041699Ffe64c9B027D70
FROM_BLOCK=12273419
RELAYER=$(cast wallet address --account sepolia-relayer --password '')
RELAY=(--account sepolia-relayer --password '')
ROLE_SET_TEXT=16
ROLE_SET_SUBREGISTRY=$((1 << 20))
lc() { echo "$1" | tr A-F a-f; }

send_as() { # send_as <deployer|relayer> <step> <to> <sig> [args...]
  local who="$1"; shift
  if [ "$who" != relayer ]; then send "$@"; return; fi
  local saved=("${SIGN[@]}") rc=0
  SIGN=("${RELAY[@]}")
  send "$@" || rc=$?
  SIGN=("${saved[@]}")
  return $rc
}

log "== migrate names from $OLD_HOOK to $NEW_HOOK"
TOPIC=$(cast keccak 'Linked(address,address,bytes)')
LOGS=$(cast logs --from-block "$FROM_BLOCK" --to-block latest --address "$OLD_HOOK" "$TOPIC" --rpc-url "$RPC" --json)
printf '%s' "$LOGS" | python3 -c '
import json,sys
seen={}
for l in json.load(sys.stdin):
    acct="0x"+l["topics"][1][-40:]; res="0x"+l["topics"][2][-40:]
    data=bytes.fromhex(l["data"][2:]); n=int.from_bytes(data[32:64],"big"); dns="0x"+data[64:64+n].hex()
    seen[acct.lower()]=(acct,res,dns)
for a,r,d in seen.values(): print(a,r,d)
' > "$STATE_DIR/old-links.txt"
log "  $(wc -l < "$STATE_DIR/old-links.txt" | tr -d ' ') linked names"

while read -r ACCT RES DNS; do
  [ -n "$ACCT" ] || continue
  CUR=$(cast call "$OLD_HOOK" 'linkOf(address)(address,bytes)' "$ACCT" --rpc-url "$RPC" | head -1)
  [ "$(lc "$CUR")" = "$(lc "$RES")" ] || { log "  $ACCT: unlinked in the old hook, skipped"; continue; }
  # Who administers this resolver?
  # (the account holding the ROLE_SET_TEXT admin bit, 16 << 128, at the resolver root)
  is_admin() { python3 -c 'import sys; sys.exit(0 if int(sys.argv[1]) >> 132 & 1 else 1)' "$(cast call "$RES" 'roles(uint256,address)(uint256)' 0 "$1" --rpc-url "$RPC" | awk '{print $1}')"; }
  if is_admin "$RELAYER"; then ADMIN=relayer; elif is_admin "$DEPLOYER"; then ADMIN=deployer; else log "  $ACCT: no admin we hold on $RES, skipped"; continue; fi
  for KEY in odds-record marked-by; do
    HAS=$(cast call "$RES" 'roles(uint256,address)(uint256)' "$(cast keccak "$KEY")" "$NEW_HOOK" --rpc-url "$RPC" | awk '{print $1}')
    if [ $((HAS & ROLE_SET_TEXT)) = 0 ]; then
      send_as "$ADMIN" "$ACCT:grant:$KEY" "$RES" 'grantSetterRoles(bytes,address)' \
        "$(cast calldata 'setText(bytes,string,string)' "$DNS" "$KEY" '')" "$NEW_HOOK" > /dev/null
    fi
  done
  OLDHAS=$(cast call "$RES" 'roles(uint256,address)(uint256)' "$(cast keccak odds-record)" "$OLD_HOOK" --rpc-url "$RPC" | awk '{print $1}')
  if [ $((OLDHAS & ROLE_SET_TEXT)) != 0 ]; then
    send_as "$ADMIN" "$ACCT:revoke-old" "$RES" 'revokeRoles(uint256,uint256,address)' "$(cast keccak odds-record)" $ROLE_SET_TEXT "$OLD_HOOK" > /dev/null || true
  fi
  LINKED=$(cast call "$NEW_HOOK" 'linkOf(address)(address,bytes)' "$ACCT" --rpc-url "$RPC" | head -1)
  if [ "$(lc "$LINKED")" != "$(lc "$RES")" ]; then
    OWNER=$(cast call "$NEW_HOOK" 'owner()(address)' --rpc-url "$RPC")
    if [ "$(lc "$OWNER")" = "$(lc "$RELAYER")" ]; then W=relayer; else W=deployer; fi
    send_as "$W" "$ACCT:link" "$NEW_HOOK" 'link(address,address,bytes)' "$ACCT" "$RES" "$DNS" > /dev/null
  fi
  log "  $ACCT ok (resolver $RES, admin $ADMIN)"
done < "$STATE_DIR/old-links.txt"

# 2. Lineage: relayer may set an agent's subregistry.
R=$(cast call "$PARENT_REGISTRY" 'roles(uint256,address)(uint256)' 0 "$RELAYER" --rpc-url "$RPC" | awk '{print $1}')
if [ $((R & ROLE_SET_SUBREGISTRY)) = 0 ]; then
  send "relayer:grant-set-subregistry" "$PARENT_REGISTRY" 'grantRootRoles(uint256,address)' $ROLE_SET_SUBREGISTRY "$RELAYER" > /dev/null
fi

# 3. Ownership to the relayer.
for C in "$NEW_HOOK" "$TITLES"; do
  OWNER=$(cast call "$C" 'owner()(address)' --rpc-url "$RPC")
  if [ "$(lc "$OWNER")" != "$(lc "$RELAYER")" ]; then
    PENDING=$(cast call "$C" 'pendingOwner()(address)' --rpc-url "$RPC")
    [ "$(lc "$PENDING")" = "$(lc "$RELAYER")" ] || send "$C:transferOwnership" "$C" 'transferOwnership(address)' "$RELAYER" > /dev/null
    send_as relayer "$C:acceptOwnership" "$C" 'acceptOwnership()' > /dev/null
  fi
  log "  owner of $C: $(cast call "$C" 'owner()(address)' --rpc-url "$RPC")"
done
log "== done"
