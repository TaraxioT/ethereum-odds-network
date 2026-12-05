#!/usr/bin/env bash
# Shared helpers for the ENSv2 scripts on Ethereum Sepolia.
# Source it: `. scripts/ens/lib.sh`. Needs foundry's `cast` and the repo `.env` (SEPOLIA_RPC_URL).
# Signs with the cast keystore `sepolia-deployer` (empty password) unless ENS_ACCOUNT is set.
# Never prints the RPC URL or any key.

set -euo pipefail

ENS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$ENS_DIR/../.." && pwd)"
STATE_DIR="${ENS_STATE_DIR:-$ENS_DIR/.state}"
mkdir -p "$STATE_DIR"
TXLOG="$STATE_DIR/txlog.tsv"

if [ -z "${SEPOLIA_RPC_URL:-}" ]; then
  set -a; . "$REPO_DIR/.env"; set +a
fi
RPC="${ENS_RPC_URL:-$SEPOLIA_RPC_URL}"
ACCOUNT="${ENS_ACCOUNT:-sepolia-deployer}"
SIGN=(--account "$ACCOUNT" --password '')
DEPLOYER="$(cast wallet address "${SIGN[@]}")"

# ENSv2 Sepolia (contracts-v2 post-audit-2, contracts/deployments/sepolia/addresses.md; re-checked 5 Dec 2026)
ROOT_REGISTRY=0xb458d6a3a77919449d03e7a6903c26827c1ec43f
ETH_REGISTRY=0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4
ETH_REGISTRAR=0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3
UNIVERSAL_RESOLVER=0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe
VERIFIABLE_FACTORY=0xda70306c98e97ece36f997a21368e53298572991
PERMISSIONED_RESOLVER_IMPL=0x115eb53f0c60696633855f90b138178fb40b2b2c
USER_REGISTRY_IMPL=0x0822d199699f0a9d378617817a1439663234a126
UNIVERSAL_HELPER=0xd453e5bdb62cc3bea84341b1e306319c8ffd7dfe
MOCK_USDC=0x240b0316df57887dbbe58b586508b19e633a14aa

# Registry role bits (RegistryRolesLib). Admin role = bit << 128.
# Deployer's root roles on a parent's UserRegistry:
# REGISTRAR(0) SET_PARENT(8) UNREGISTER(12) RENEW(16) SET_SUBREGISTRY(20) SET_RESOLVER(24) UPGRADE(124), each with its admin.
REGISTRY_ROOT_ROLES=$(python3 -c 'b=[0,8,12,16,20,24,124];m=sum(1<<i for i in b);print(hex(m|(m<<128)))')
# Resolver root roles (PermissionedResolverLib): every setter role 0,4,8,...,28 plus admins. No UPGRADE: nobody can swap resolver code.
RESOLVER_ROOT_ROLES=$(python3 -c 'b=range(0,32,4);m=sum(1<<i for i in b);print(hex(m|(m<<128)))')

log() { printf '%s\n' "$*" >&2; }

# DNS wire format: each label prefixed by its length, then 0x00. dns_encode "house.odds-abc.eth"
dns_encode() {
  local name="$1" out="0x" label
  IFS='.' read -ra parts <<< "$name"
  for label in "${parts[@]}"; do
    out+=$(printf '%02x' "${#label}")
    out+=$(printf '%s' "$label" | xxd -p | tr -d '\n')
  done
  printf '%s00' "$out"
}

has_code() { local c; c=$(cast code "$1" --rpc-url "$RPC"); [ "$c" != "0x" ]; }

# send <step-label> <to> <sig> [args...]  -> prints tx hash; appends "step  hash  gasUsed  status" to TXLOG.
# Retries on nonce/replacement races (another project shares this deployer).
send() {
  local step="$1"; shift
  local attempt out hash gas status
  for attempt in 1 2 3 4 5; do
    if out=$(cast send "$@" "${SIGN[@]}" --rpc-url "$RPC" --json 2>&1); then
      hash=$(printf '%s' "$out" | python3 -c 'import sys,json;print(json.load(sys.stdin)["transactionHash"])')
      gas=$(printf '%s' "$out" | python3 -c 'import sys,json;print(int(json.load(sys.stdin)["gasUsed"],16))')
      status=$(printf '%s' "$out" | python3 -c 'import sys,json;print(int(json.load(sys.stdin)["status"],16))')
      printf '%s\t%s\t%s\t%s\n' "$step" "$hash" "$gas" "$status" >> "$TXLOG"
      log "  tx $step: $hash gas=$gas status=$status"
      [ "$status" = 1 ] || { log "  REVERTED: $step"; return 1; }
      printf '%s' "$hash"
      return 0
    fi
    if printf '%s' "$out" | grep -qiE 'nonce|replacement|underpriced|already known'; then
      log "  nonce race on $step (attempt $attempt), retrying"; sleep $((attempt * 3)); continue
    fi
    log "  FAILED $step: $(printf '%s' "$out" | tail -3)"
    return 1
  done
  return 1
}

# deploy_proxy <step> <impl> <salt> <initdata> -> prints proxy address; skips if already deployed.
deploy_proxy() {
  local step="$1" impl="$2" salt="$3" init="$4" addr
  addr=$(cast call "$VERIFIABLE_FACTORY" 'predictProxyAddress(address,uint256)(address)' "$DEPLOYER" "$salt" --rpc-url "$RPC")
  if has_code "$addr"; then
    log "  $step: already deployed at $addr"
  else
    send "$step" "$VERIFIABLE_FACTORY" 'deployProxy(address,uint256,bytes)' "$impl" "$salt" "$init" > /dev/null
    has_code "$addr" || { log "  $step: proxy missing at predicted $addr"; return 1; }
  fi
  printf '%s' "$addr"
}

# Deterministic salt for a deployment: keccak256("eon:<name>:<what>")
salt_for() { cast keccak "eon:$1:$2"; }

# resolver_init <admin> -> initialize((address,uint256)[],bytes[]) calldata granting admin every setter role
resolver_init() {
  cast calldata 'initialize((address,uint256)[],bytes[])' "[($1,$RESOLVER_ROOT_ROLES)]" '[]'
}

# Reads through the Universal Resolver ------------------------------------
# ur_text <name> <key> -> decoded string
ur_text() {
  local node data res
  node=$(cast namehash "$1")
  data=$(cast calldata 'text(bytes32,string)' "$node" "$2")
  res=$(cast call "$UNIVERSAL_RESOLVER" 'resolve(bytes,bytes)(bytes,address)' "$(dns_encode "$1")" "$data" --rpc-url "$RPC" | head -1)
  cast abi-decode 'f()(string)' "$res"
}
# ur_addr <name> -> address for coin type 60
ur_addr() {
  local node data res
  node=$(cast namehash "$1")
  data=$(cast calldata 'addr(bytes32)' "$node")
  res=$(cast call "$UNIVERSAL_RESOLVER" 'resolve(bytes,bytes)(bytes,address)' "$(dns_encode "$1")" "$data" --rpc-url "$RPC" | head -1)
  cast abi-decode 'f()(address)' "$res"
}
# ur_data <name> <key> -> raw bytes (ENSIP-24 data record)
ur_data() {
  local node data res
  node=$(cast namehash "$1")
  data=$(cast calldata 'data(bytes32,string)' "$node" "$2")
  res=$(cast call "$UNIVERSAL_RESOLVER" 'resolve(bytes,bytes)(bytes,address)' "$(dns_encode "$1")" "$data" --rpc-url "$RPC" | head -1)
  cast abi-decode 'f()(bytes)' "$res"
}
# ur_resolver <name> -> the resolver the Universal Resolver picks
ur_resolver() {
  cast call "$UNIVERSAL_RESOLVER" 'findResolver(bytes)(address,bytes32,uint256)' "$(dns_encode "$1")" --rpc-url "$RPC" | head -1
}
