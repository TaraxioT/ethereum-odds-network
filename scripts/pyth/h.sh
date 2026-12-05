#!/bin/sh
# usage: h.sh <path-and-query>  -> Hermes GET with auth, retries on 429. Prints body; status to stderr.
. /Users/george/Workspace/ethereum-odds-network/.env
for i in 1 2 3 4 5 6 7 8 9 10; do
  out=$(curl -s -w '\n%{http_code}' -H "Authorization: Bearer $PYTH_API_KEY" "https://hermes.pyth.network$1")
  code=$(printf '%s' "$out" | tail -n1)
  if [ "$code" != "429" ]; then printf '%s\n' "$out" | sed '$d'; echo "[HTTP $code]" >&2; exit 0; fi
  echo "[429, waiting]" >&2; sleep 15
done
