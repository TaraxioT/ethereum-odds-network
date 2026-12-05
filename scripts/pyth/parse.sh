#!/bin/sh
# usage: parse.sh <unique|any> <minT> <maxT> <updateHex> <id1> [id2...]
. /Users/george/Workspace/ethereum-odds-network/.env
PYTH=0xDd24F84d36BF92C65F92307595335bdFab5Bbd21
mode=$1; min=$2; max=$3; upd=$4; shift 4
ids="[$(printf '0x%s,' "$@" | sed 's/,$//')]"
if [ "$mode" = unique ]; then fn=parsePriceFeedUpdatesUnique; else fn=parsePriceFeedUpdates; fi
SIG="$fn(bytes[],bytes32[],uint64,uint64)((bytes32,(int64,uint64,int32,uint256),(int64,uint64,int32,uint256))[])"
fee=$(cast call $PYTH "getUpdateFee(bytes[])(uint256)" "[0x$upd]" --rpc-url $SEPOLIA_RPC_URL)
echo "fee=$fee wei"
cast call $PYTH "$SIG" "[0x$upd]" "$ids" $min $max --value $fee --rpc-url $SEPOLIA_RPC_URL 2>&1 | head -c 700; echo
if [ -n "$GAS" ]; then printf "gas="; cast estimate $PYTH "$fn(bytes[],bytes32[],uint64,uint64)" "[0x$upd]" "$ids" $min $max --value $fee --rpc-url $SEPOLIA_RPC_URL 2>&1 | head -c 300; echo; fi
