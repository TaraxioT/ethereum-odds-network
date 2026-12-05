#!/usr/bin/env bash
# Read a name's records through the ENSv2 Universal Resolver on Sepolia.
# Usage: scripts/ens/read-records.sh <name> [text keys...]   (defaults: class agent-context description odds-record)
# Data keys can be read with: DATA_KEYS="payment-preference" scripts/ens/read-records.sh <name>
. "$(dirname "$0")/lib.sh"
NAME="${1:?name}"; shift || true
KEYS=("$@"); [ ${#KEYS[@]} -gt 0 ] || KEYS=(class agent-context description odds-record)
echo "name      $NAME"
echo "resolver  $(ur_resolver "$NAME")"
echo "addr(60)  $(ur_addr "$NAME" 2>/dev/null || echo '-')"
for k in "${KEYS[@]}"; do echo "text $k = $(ur_text "$NAME" "$k" 2>/dev/null || echo '-')"; done
for k in ${DATA_KEYS:-}; do echo "data $k = $(ur_data "$NAME" "$k" 2>/dev/null || echo '-')"; done
