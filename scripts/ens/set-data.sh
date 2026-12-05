#!/usr/bin/env bash
# Write an ENSIP-24 data record (raw bytes) with PermissionedResolver.setData(bytes dnsName, string key, bytes value).
# ensjs and ens-cli cannot write data records, so this calls setData directly. Skips if the value is already set.
# Usage: scripts/ens/set-data.sh <name> <resolver> <key> <0xhex>
#   e.g. ENSIP-31 payment preference = MockUSDC on Sepolia as ERC-7930
#        (version 0001, chainType 0000, chainRefLen 03, chainRef aa36a7, addrLen 14, address):
#   scripts/ens/set-data.sh house.odds-zzcvgh.eth 0x3a16...4789 payment-preference 0x0001000003aa36a714240b0316df57887dbbe58b586508b19e633a14aa
. "$(dirname "$0")/lib.sh"
NAME="${1:?name}"; RESOLVER="${2:?resolver}"; KEY="${3:?key}"; VALUE="${4:?0xhex}"
if [ "$(ur_data "$NAME" "$KEY" | tr A-F a-f)" = "$(echo "$VALUE" | tr A-F a-f)" ]; then
  log "  data $KEY already set"
else
  send "${NAME%%.*}:setData($KEY)" "$RESOLVER" 'setData(bytes,string,bytes)' "$(dns_encode "$NAME")" "$KEY" "$VALUE" > /dev/null
fi
log "  UR data($KEY) = $(ur_data "$NAME" "$KEY")"
