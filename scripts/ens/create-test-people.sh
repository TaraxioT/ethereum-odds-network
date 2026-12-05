#!/usr/bin/env bash
# One-time: give the seed-derived test users 1001-1004 their people names under the parent
# (maya, leo, priya, noor; the same names as the fixtures and /dev/login), each with its own resolver,
# class=Person, the hook's `odds-record` setter role, and a hook link (sent from sepolia-relayer, the hook owner).
# Safe to re-run: every step checks first.
# Usage: scripts/ens/create-test-people.sh        (needs .env: SEPOLIA_RPC_URL, AGENT_MNEMONIC)

. "$(dirname "$0")/lib.sh"

PARENT=odds-zzcvgh.eth
export ENS_PARENT_REGISTRY=0xA1D318a2C62E08901631041699Ffe64c9B027D70
HOOK=0xD04d463B34ad8edcf60D2b064718B3d22b8CC21e
LABELS=(maya leo priya noor)
lc() { echo "$1" | tr A-F a-f; }

for i in 0 1 2 3; do
  LABEL=${LABELS[$i]}
  INDEX=$((1001 + i))
  NAME="$LABEL.$PARENT"
  DNS=$(dns_encode "$NAME")
  OWNER=$(cast wallet address --mnemonic "$AGENT_MNEMONIC" --mnemonic-index "$INDEX")
  ENS_CLASS=Person "$ENS_DIR/create-agent.sh" "$PARENT" "$LABEL" "$OWNER" 365 \
    "$LABEL is a person on Ethereum Odds Network (Sepolia test user $INDEX). Results are in odds-record." > /dev/null
  RESOLVER=$(cast call "$ENS_PARENT_REGISTRY" 'getResolver(string)(address)' "$LABEL" --rpc-url "$RPC")

  # The hook may set `odds-record` on this resolver (ROLE_SET_TEXT = 16 on resource keccak("odds-record")).
  HAS=$(cast call "$RESOLVER" 'roles(uint256,address)(uint256)' "$(cast keccak odds-record)" "$HOOK" --rpc-url "$RPC" | awk '{print $1}')
  if [ $(( HAS & 16 )) -eq 0 ]; then
    SETTER=$(cast calldata 'setText(bytes,string,string)' "$DNS" odds-record "")
    send "$LABEL:grantSetterRoles(odds-record,hook)" "$RESOLVER" 'grantSetterRoles(bytes,address)' "$SETTER" "$HOOK" > /dev/null
  fi

  # Link the account to its name in the hook, from the hook owner (sepolia-relayer).
  LINK=$(cast call "$HOOK" 'linkOf(address)(address,bytes)' "$OWNER" --rpc-url "$RPC" | head -1)
  if [ "$(lc "$LINK")" != "$(lc "$RESOLVER")" ]; then
    SIGN=(--account sepolia-relayer --password '')
    send "$LABEL:hook.link" "$HOOK" 'link(address,address,bytes)' "$OWNER" "$RESOLVER" "$DNS" > /dev/null
    SIGN=(--account "$ACCOUNT" --password '')
  fi
  log "$NAME owner=$OWNER resolver=$RESOLVER class=$(ur_text "$NAME" class) hookRole=$(cast call "$RESOLVER" 'roles(uint256,address)(uint256)' "$(cast keccak odds-record)" "$HOOK" --rpc-url "$RPC" | awk '{print $1}') link=$(cast call "$HOOK" 'linkOf(address)(address,bytes)' "$OWNER" --rpc-url "$RPC" | head -1)"
done
