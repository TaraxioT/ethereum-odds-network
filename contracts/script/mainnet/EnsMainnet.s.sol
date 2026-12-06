// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";

interface IEthRegistry {
    function getOwner(uint256 anyId) external view returns (address);
    function getSubregistry(string calldata label) external view returns (address);
    function getResolver(string calldata label) external view returns (address);
    function getExpiry(uint256 anyId) external view returns (uint64);
    function setSubregistry(uint256 anyId, address registry) external;
}

interface IVerifiableFactory {
    function deployProxy(address implementation, uint256 salt, bytes calldata data) external returns (address);
    function predictProxyAddress(address deployer, uint256 salt) external view returns (address);
}

interface IUserRegistry {
    function getParent() external view returns (address, string memory);
    function setParent(address parent, string calldata label) external;
    function roles(uint256 resource, address account) external view returns (uint256);
}

interface IPermissionedResolver {
    function setText(bytes calldata name, string calldata key, string calldata value) external;
    function roles(uint256 resource, address account) external view returns (uint256);
}

/// @notice ENS setup for `oddsdesk.eth` on Ethereum mainnet (ENSv2), sent by the wallet that holds the name
/// (ENS_HOLDER_KEY). Read from the chain on 6 Dec 2026: the holder owns `oddsdesk` on the ETHRegistry (expiry
/// 1828128287, 6 Dec 2027) with the SET_SUBREGISTRY and SET_RESOLVER roles, the name's resolver is a
/// PermissionedResolver on which the holder has every role, and no subregistry is set yet.
///
/// Steps (each skipped when the chain already shows it done, so a re-run resumes):
///   1. registry     deploy oddsdesk.eth's UserRegistry through the VerifiableFactory. The holder gets every root
///                   registry role; the Worker's relayer gets REGISTRAR, UNREGISTER, RENEW, SET_SUBREGISTRY and
///                   SET_RESOLVER (no admin bits, no UPGRADE), exactly what it holds on the Sepolia parent, so it can
///                   issue the desk tree and renew leases (ROLE_RENEW is root-only).
///   2. setParent    the registry's canonical name (ETHRegistry, "oddsdesk"), read by explorers and UniversalHelper.
///   3. subregistry  ETHRegistry.setSubregistry(oddsdesk, registry): subnames of oddsdesk.eth now resolve.
///   4. records      description and url on the parent's resolver.
///
/// Dry run:  MAINNET_RELAYER=<relayer> forge script script/mainnet/EnsMainnet.s.sol --rpc-url "$MAINNET_RPC_URL" \
///             --sender 0xb47CFCf8181D36117142b83D31BBBF63B1b250fE
/// Real run (after the go-ahead): add --private-key "$ENS_HOLDER_KEY" --broadcast --slow
contract EnsMainnet is Script {
    IEthRegistry constant ETH_REGISTRY = IEthRegistry(0xf60aba43E1f7F3DAB1186Ff03B561401C9Df85E2);
    IVerifiableFactory constant FACTORY = IVerifiableFactory(0x77510ba162dfeA3d8989E3f0928a691B345730D2);
    address constant USER_REGISTRY_IMPL = 0x3269b830b61b3186Dc6d2f57Cab118E2FBC3E2df;
    string constant LABEL = "oddsdesk";
    bytes constant DNS = hex"086f6464736465736b0365746800"; // oddsdesk.eth

    /// RegistryRolesLib: REGISTRAR(0) SET_PARENT(8) UNREGISTER(12) RENEW(16) SET_SUBREGISTRY(20) SET_RESOLVER(24)
    /// UPGRADE(124), each with its admin bit (<< 128): the holder's root roles, as on the Sepolia parent.
    uint256 constant HOLDER_ROLES = _HOLDER | (_HOLDER << 128);
    uint256 constant _HOLDER = (1 << 0) | (1 << 8) | (1 << 12) | (1 << 16) | (1 << 20) | (1 << 24) | (1 << 124);
    /// The relayer: REGISTRAR, UNREGISTER, RENEW, SET_SUBREGISTRY, SET_RESOLVER; no admin bits (= 0x1111001).
    uint256 constant RELAYER_ROLES = (1 << 0) | (1 << 12) | (1 << 16) | (1 << 20) | (1 << 24);

    string constant DESCRIPTION = "Ethereum Odds Desk: odds on anything, for people and AI agents, in USDC on Ethereum.";
    string constant URL = "https://oddsdesk-mainnet.mathew.workers.dev";

    struct Grant {
        address account;
        uint256 roleBitmap;
    }

    function run() external {
        address relayer = vm.envAddress("MAINNET_RELAYER");
        require(block.chainid == 1, "mainnet only");
        uint256 tokenId = uint256(keccak256(bytes(LABEL)));
        uint256 salt = uint256(keccak256("eon:oddsdesk.eth:registry"));

        vm.startBroadcast();
        (, address holder,) = vm.readCallers();
        require(ETH_REGISTRY.getOwner(tokenId) == holder, "caller does not hold oddsdesk.eth");
        address resolver = ETH_REGISTRY.getResolver(LABEL);
        require(resolver != address(0), "oddsdesk.eth has no resolver");

        // 1. registry
        address registry = FACTORY.predictProxyAddress(holder, salt);
        if (registry.code.length == 0) {
            Grant[] memory grants = new Grant[](2);
            grants[0] = Grant(holder, HOLDER_ROLES);
            grants[1] = Grant(relayer, RELAYER_ROLES);
            address made = FACTORY.deployProxy(
                USER_REGISTRY_IMPL, salt, abi.encodeWithSignature("initialize((address,uint256)[])", grants)
            );
            require(made == registry, "registry not at the predicted address");
        }

        // 2. setParent
        (, string memory parentLabel) = IUserRegistry(registry).getParent();
        if (keccak256(bytes(parentLabel)) != keccak256(bytes(LABEL))) {
            IUserRegistry(registry).setParent(address(ETH_REGISTRY), LABEL);
        }

        // 3. subregistry
        if (ETH_REGISTRY.getSubregistry(LABEL) != registry) ETH_REGISTRY.setSubregistry(tokenId, registry);

        // 4. records (the holder has every role on the parent's resolver)
        IPermissionedResolver(resolver).setText(DNS, "description", DESCRIPTION);
        IPermissionedResolver(resolver).setText(DNS, "url", URL);

        vm.stopBroadcast();

        console2.log("holder", holder);
        console2.log("registry (deployments/mainnet.json ensParent.registry)", registry);
        console2.log("resolver", resolver);
        console2.log("relayer root roles on registry", IUserRegistry(registry).roles(0, relayer));
        console2.log("subregistry now", ETH_REGISTRY.getSubregistry(LABEL));
    }
}
