#!/usr/bin/env bash
# Re-check the ENSv2 Sepolia addresses in lib.sh: bytecode present, key selectors present, and live reads.
# Usage: scripts/ens/verify-addresses.sh   (read-only; no transactions)
. "$(dirname "$0")/lib.sh"
sel_check() { local addr=$1; shift; local code; code=$(cast code "$addr" --rpc-url "$RPC"); local s sel
  for s in "$@"; do sel=$(cast sig "$s"); echo "$code" | grep -qi "63${sel#0x}" && echo "    ok   $s" || echo "    MISS $s"; done; }
for pair in RootRegistry:$ROOT_REGISTRY ETHRegistry:$ETH_REGISTRY ETHRegistrar:$ETH_REGISTRAR UniversalResolver:$UNIVERSAL_RESOLVER \
  VerifiableFactory:$VERIFIABLE_FACTORY PermissionedResolverImpl:$PERMISSIONED_RESOLVER_IMPL UserRegistryImpl:$USER_REGISTRY_IMPL \
  UniversalHelper:$UNIVERSAL_HELPER MockUSDC:$MOCK_USDC; do
  c=$(cast code "${pair#*:}" --rpc-url "$RPC"); echo "${pair%%:*} ${pair#*:} code=$(( (${#c}-2)/2 )) bytes"
done
echo "ETHRegistrar"; sel_check $ETH_REGISTRAR 'commit(bytes32)' 'register(string,address,bytes32,address,address,uint64,address,bytes32)' 'makeCommitment(string,address,bytes32,address,address,uint64,bytes32)' 'isAvailable(string)' 'getRegisterPrice(string,uint64,address)'
echo "UserRegistryImpl"; sel_check $USER_REGISTRY_IMPL 'initialize((address,uint256)[])' 'register(string,address,address,address,uint256,uint64)' 'renew(uint256,uint64)' 'setParent(address,string)' 'setResolver(uint256,address)'
echo "PermissionedResolverImpl"; sel_check $PERMISSIONED_RESOLVER_IMPL 'initialize((address,uint256)[],bytes[])' 'grantSetterRoles(bytes,address)' 'setText(bytes,string,string)' 'setData(bytes,string,bytes)' 'setAddress(bytes,uint256,bytes)' 'multicall(bytes[])'
echo "VerifiableFactory"; sel_check $VERIFIABLE_FACTORY 'deployProxy(address,uint256,bytes)' 'predictProxyAddress(address,uint256)'
echo "MockUSDC"; sel_check $MOCK_USDC 'mint(address,uint256)' 'approve(address,uint256)'
echo "reads"
echo "  ETHRegistrar.ETH_REGISTRY        $(cast call $ETH_REGISTRAR 'ETH_REGISTRY()(address)' --rpc-url $RPC)"
echo "  ETHRegistrar root roles on ETHRegistry $(cast call $ETH_REGISTRY 'roles(uint256,address)(uint256)' 0 $ETH_REGISTRAR --rpc-url $RPC)  (bit0 REGISTRAR, bit16 RENEW)"
echo "  MIN_REGISTER_DURATION            $(cast call $ETH_REGISTRAR 'MIN_REGISTER_DURATION()(uint64)' --rpc-url $RPC)"
echo "  MIN/MAX_COMMITMENT_AGE           $(cast call $ETH_REGISTRAR 'MIN_COMMITMENT_AGE()(uint64)' --rpc-url $RPC) / $(cast call $ETH_REGISTRAR 'MAX_COMMITMENT_AGE()(uint64)' --rpc-url $RPC)"
echo "  1y price (oddsnetwork, MockUSDC) $(cast call $ETH_REGISTRAR 'getRegisterPrice(string,uint64,address)(uint256,uint256)' oddsnetwork 31536000 $MOCK_USDC --rpc-url $RPC | tr '\n' ' ')"
echo "  UR isENSv2 / ROOT_REGISTRY       $(cast call $UNIVERSAL_RESOLVER 'isENSv2()(bool)' --rpc-url $RPC) / $(cast call $UNIVERSAL_RESOLVER 'ROOT_REGISTRY()(address)' --rpc-url $RPC)"
echo "  Root getSubregistry(eth)         $(cast call $ROOT_REGISTRY 'getSubregistry(string)(address)' eth --rpc-url $RPC)"
echo "  UniversalHelper canonical(ETHRegistry) $(cast call $UNIVERSAL_HELPER 'findCanonicalName(address)(bytes)' $ETH_REGISTRY --rpc-url $RPC)"
echo "  MockUSDC decimals                $(cast call $MOCK_USDC 'decimals()(uint8)' --rpc-url $RPC)"
