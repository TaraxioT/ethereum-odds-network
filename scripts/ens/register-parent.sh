#!/usr/bin/env bash
# Register a throwaway `.eth` parent on Sepolia ENSv2, with its own UserRegistry (for subnames)
# and PermissionedResolver, all controlled by the deployer. Safe to re-run: every step checks
# chain state first and skips what is already done.
#
# Usage: scripts/ens/register-parent.sh <label> [duration-seconds] [description]
#   e.g. scripts/ens/register-parent.sh odds-zzcvgh
# Output: scripts/ens/.state/<label>.eth.json (addresses, expiry) and txlog.tsv (step, hash, gas).
#
# Signatures used:
#   VerifiableFactory.deployProxy(address implementation, uint256 salt, bytes data) -> address
#   UserRegistry.initialize((address account, uint256 roleBitmap)[] grants)
#   PermissionedResolver.initialize((address,uint256)[] grants, bytes[] calls)
#   MockUSDC.mint(address,uint256), approve(address,uint256)
#   ETHRegistrar.makeCommitment(string,address,bytes32,address,address,uint64,bytes32) -> bytes32 (pure)
#   ETHRegistrar.commit(bytes32)
#   ETHRegistrar.register(string label,address owner,bytes32 secret,address subregistry,address resolver,uint64 duration,address paymentToken,bytes32 referrer)
#   UserRegistry.setParent(address parent, string label)   (canonical name for the subregistry)
#   PermissionedResolver.setText(bytes dnsName, string key, string value)

. "$(dirname "$0")/lib.sh"

LABEL="${1:?usage: register-parent.sh <label> [duration] [description]}"
DURATION="${2:-31536000}"
DESCRIPTION="${3:-Ethereum Odds Network test parent (Sepolia)}"
NAME="$LABEL.eth"
DNS=$(dns_encode "$NAME")
SECRET_FILE="$STATE_DIR/$NAME.secret"
REFERRER=0x0000000000000000000000000000000000000000000000000000000000000000

log "== $NAME  (deployer $DEPLOYER)"

# 1. Parent's UserRegistry proxy: deployer holds root registry roles + admins.
REG_INIT=$(cast calldata 'initialize((address,uint256)[])' "[($DEPLOYER,$REGISTRY_ROOT_ROLES)]")
REGISTRY=$(deploy_proxy "parent-registry:deployProxy" "$USER_REGISTRY_IMPL" "$(salt_for "$NAME" registry)" "$REG_INIT")
log "  registry  $REGISTRY"

# 2. Parent's PermissionedResolver proxy: deployer holds every setter role + admins.
RESOLVER=$(deploy_proxy "parent-resolver:deployProxy" "$PERMISSIONED_RESOLVER_IMPL" "$(salt_for "$NAME" resolver)" "$(resolver_init "$DEPLOYER")")
log "  resolver  $RESOLVER"

# 3. Register the .eth name (commit-reveal, paid in MockUSDC).
LABELHASH=$(cast keccak "$LABEL")
OWNER_NOW=$(cast call "$ETH_REGISTRY" 'getOwner(uint256)(address)' "$LABELHASH" --rpc-url "$RPC")
if [ "$(echo "$OWNER_NOW" | tr A-F a-f)" = "$(echo "$DEPLOYER" | tr A-F a-f)" ]; then
  log "  already registered to deployer"
else
  [ "$(cast call "$ETH_REGISTRAR" 'isAvailable(string)(bool)' "$LABEL" --rpc-url "$RPC")" = true ] || { log "  $NAME is not available (owner $OWNER_NOW)"; exit 1; }
  PRICE=$(cast call "$ETH_REGISTRAR" 'getRegisterPrice(string,uint64,address)(uint256,uint256)' "$LABEL" "$DURATION" "$MOCK_USDC" --rpc-url "$RPC" | awk '{print $1}' | paste -sd+ - | bc)
  log "  price $PRICE (6 decimals)"
  BAL=$(cast call "$MOCK_USDC" 'balanceOf(address)(uint256)' "$DEPLOYER" --rpc-url "$RPC" | awk '{print $1}')
  if [ "$(echo "$BAL < $PRICE" | bc)" = 1 ]; then
    send "usdc:mint" "$MOCK_USDC" 'mint(address,uint256)' "$DEPLOYER" 100000000 > /dev/null
  fi
  ALLOW=$(cast call "$MOCK_USDC" 'allowance(address,address)(uint256)' "$DEPLOYER" "$ETH_REGISTRAR" --rpc-url "$RPC" | awk '{print $1}')
  if [ "$(echo "$ALLOW < $PRICE" | bc)" = 1 ]; then
    send "usdc:approve" "$MOCK_USDC" 'approve(address,uint256)' "$ETH_REGISTRAR" "$PRICE" > /dev/null
  fi
  [ -s "$SECRET_FILE" ] || cast keccak "$(openssl rand -hex 32)" > "$SECRET_FILE"
  SECRET=$(cat "$SECRET_FILE")
  COMMITMENT=$(cast call "$ETH_REGISTRAR" 'makeCommitment(string,address,bytes32,address,address,uint64,bytes32)(bytes32)' \
    "$LABEL" "$DEPLOYER" "$SECRET" "$REGISTRY" "$RESOLVER" "$DURATION" "$REFERRER" --rpc-url "$RPC")
  AT=$(cast call "$ETH_REGISTRAR" 'commitmentAt(bytes32)(uint64)' "$COMMITMENT" --rpc-url "$RPC" | awk '{print $1}')
  NOW=$(cast block latest -f timestamp --rpc-url "$RPC")
  MAXAGE=$(cast call "$ETH_REGISTRAR" 'MAX_COMMITMENT_AGE()(uint64)' --rpc-url "$RPC" | awk '{print $1}')
  if [ "$AT" = 0 ] || [ $((NOW - AT)) -ge "$MAXAGE" ]; then
    send "registrar:commit" "$ETH_REGISTRAR" 'commit(bytes32)' "$COMMITMENT" > /dev/null
    AT=$(cast call "$ETH_REGISTRAR" 'commitmentAt(bytes32)(uint64)' "$COMMITMENT" --rpc-url "$RPC" | awk '{print $1}')
  fi
  MINAGE=$(cast call "$ETH_REGISTRAR" 'MIN_COMMITMENT_AGE()(uint64)' --rpc-url "$RPC" | awk '{print $1}')
  while :; do
    NOW=$(cast block latest -f timestamp --rpc-url "$RPC")
    [ $((NOW - AT)) -gt "$MINAGE" ] && break
    log "  waiting for commitment age ($((NOW - AT))s of >${MINAGE}s)"; sleep 15
  done
  send "registrar:register" "$ETH_REGISTRAR" 'register(string,address,bytes32,address,address,uint64,address,bytes32)' \
    "$LABEL" "$DEPLOYER" "$SECRET" "$REGISTRY" "$RESOLVER" "$DURATION" "$MOCK_USDC" "$REFERRER" > /dev/null
fi

# 4. Point the UserRegistry back at its parent (canonical name; used by UniversalHelper/explorers).
PARENT_LABEL=$(cast call "$REGISTRY" 'getParent()(address,string)' --rpc-url "$RPC" | tail -1 | tr -d '"')
if [ "$PARENT_LABEL" != "$LABEL" ]; then
  send "parent-registry:setParent" "$REGISTRY" 'setParent(address,string)' "$ETH_REGISTRY" "$LABEL" > /dev/null
fi

# 5. description text record on the parent.
CUR=$(ur_text "$NAME" description)   # PermissionedResolver has no text(bytes32,string); reads go through resolve()
if [ "$CUR" != "\"$DESCRIPTION\"" ]; then
  send "parent-resolver:setText(description)" "$RESOLVER" 'setText(bytes,string,string)' "$DNS" description "$DESCRIPTION" > /dev/null
fi

# 6. Read back.
EXPIRY=$(cast call "$ETH_REGISTRY" 'getExpiry(uint256)(uint64)' "$LABELHASH" --rpc-url "$RPC" | awk '{print $1}')
log "  ETHRegistry: owner=$(cast call "$ETH_REGISTRY" 'getOwner(uint256)(address)' "$LABELHASH" --rpc-url "$RPC") subregistry=$(cast call "$ETH_REGISTRY" 'getSubregistry(string)(address)' "$LABEL" --rpc-url "$RPC") resolver=$(cast call "$ETH_REGISTRY" 'getResolver(string)(address)' "$LABEL" --rpc-url "$RPC") expiry=$EXPIRY"
log "  UniversalResolver text(description) = $(ur_text "$NAME" description)"
log "  UniversalHelper canonical name of registry = $(cast call "$UNIVERSAL_HELPER" 'findCanonicalName(address)(bytes)' "$REGISTRY" --rpc-url "$RPC")"

cat > "$STATE_DIR/$NAME.json" <<EOF
{ "name": "$NAME", "registry": "$REGISTRY", "resolver": "$RESOLVER", "expiry": $EXPIRY, "owner": "$DEPLOYER" }
EOF
cat "$STATE_DIR/$NAME.json"
