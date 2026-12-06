// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {EnsRecordHook, IPriorRecords} from "../../src/hooks/EnsRecordHook.sol";

interface IFactory {
    function deployProxy(address implementation, uint256 salt, bytes calldata data) external returns (address);
}

interface IRegistry {
    function register(string calldata, address, address, address, uint256, uint64) external returns (uint256);
    function setSubregistry(uint256 anyId, address registry) external;
}

interface IResolver {
    function grantSetterRoles(bytes calldata setter, address account) external returns (bool);
    function multicall(bytes[] calldata calls) external returns (bytes[] memory);
    function revokeRootRoles(uint256 roleBitmap, address account) external returns (bool);
    function roles(uint256 resource, address account) external view returns (uint256);
    function setText(bytes calldata name, string calldata key, string calldata value) external;
}

/// @notice SIMULATION ONLY: what the mainnet Worker's relayer spends to issue the desk tree (D62, D74), measured on a
/// mainnet fork. It replays EnsMainnet as the holder, then issues `agent.oddsdesk.eth` and one department
/// (`closing.agent.oddsdesk.eth`) with exactly the calls in worker/names/issue.ts and worker/names/tree.ts:
/// resolver (with addr, class and context), hook roles (odds-record, marked-by), register, hook link, the name
/// wallet's own setter roles, its endpoints, and the relayer revoking its own roles (D63).
/// Never broadcast this: it impersonates the holder and the relayer.
///   MAINNET_RELAYER=<relayer> forge script script/mainnet/EnsDeskTreeEstimate.s.sol --rpc-url "$MAINNET_RPC_URL"
contract EnsDeskTreeEstimate is Script {
    address constant HOLDER = 0xb47CFCf8181D36117142b83D31BBBF63B1b250fE;
    IFactory constant FACTORY = IFactory(0x77510ba162dfeA3d8989E3f0928a691B345730D2);
    address constant RESOLVER_IMPL = 0x565b0F456a04Ac9b48758190e90030623Cff57C5;
    address constant REGISTRY_IMPL = 0x3269b830b61b3186Dc6d2f57Cab118E2FBC3E2df;
    IRegistry constant PARENT = IRegistry(0xf83A8BaE4935e4545ce835c26aDFaA52Daf1922D); // EnsMainnet's registry

    struct Grant {
        address account;
        uint256 roleBitmap;
    }

    function run() external {
        address relayer = vm.envAddress("MAINNET_RELAYER");
        // The holder's steps from EnsMainnet: the parent registry (holder + relayer roles), attached to oddsdesk.eth.
        vm.startBroadcast(HOLDER);
        Grant[] memory g = new Grant[](2);
        g[0] = Grant(HOLDER, _childRoles() | (1 << 8) | (1 << 124) | (((1 << 8) | (1 << 124)) << 128));
        g[1] = Grant(relayer, (1 << 0) | (1 << 12) | (1 << 16) | (1 << 20) | (1 << 24));
        address parent = FACTORY.deployProxy(
            REGISTRY_IMPL, uint256(keccak256("eon:oddsdesk.eth:registry")), abi.encodeWithSignature("initialize((address,uint256)[])", g)
        );
        require(parent == address(PARENT), "registry address differs from EnsMainnet's");
        IRegistry(0xf60aba43E1f7F3DAB1186Ff03B561401C9Df85E2).setSubregistry(uint256(keccak256("oddsdesk")), parent);
        vm.stopBroadcast();

        vm.startBroadcast(relayer);
        EnsRecordHook hook = new EnsRecordHook(address(0xB00C), address(0), IPriorRecords(address(0)), relayer);
        address wallet = address(0xA11CE);
        uint256 g0 = gasleft();
        _issue(PARENT, "agent", hex"056167656e74086f6464736465736b0365746800", hook, wallet, relayer);
        uint256 top = g0 - gasleft();

        // A department lives in agent.oddsdesk.eth's own subregistry, created on first use.
        g0 = gasleft();
        address sub = FACTORY.deployProxy(
            REGISTRY_IMPL,
            uint256(keccak256("eon:agent.oddsdesk.eth:registry")),
            abi.encodeWithSignature("initialize((address,uint256)[])", _grant(relayer, _childRoles()))
        );
        PARENT.setSubregistry(uint256(keccak256("agent")), sub);
        uint256 subGas = g0 - gasleft();
        g0 = gasleft();
        _issue(
            IRegistry(sub),
            "closing",
            hex"07636c6f73696e67056167656e74086f6464736465736b0365746800",
            hook,
            address(0xB0B),
            relayer
        );
        uint256 dept = g0 - gasleft();
        vm.stopBroadcast();

        console2.log("execution gas, top-level name (agent.oddsdesk.eth)", top);
        console2.log("execution gas, agent.oddsdesk.eth subregistry (once)", subGas);
        console2.log("execution gas, nested name (closing.agent.oddsdesk.eth)", dept);
    }

    function _childRoles() internal pure returns (uint256 m) {
        m = (1 << 0) | (1 << 12) | (1 << 16) | (1 << 20) | (1 << 24);
        m |= m << 128;
    }

    function _grant(address a, uint256 roles) internal pure returns (Grant[] memory g) {
        g = new Grant[](1);
        g[0] = Grant(a, roles);
    }

    function _resolverRoles() internal pure returns (uint256 m) {
        for (uint256 b; b < 32; b += 4) {
            m |= 1 << b;
        }
        m |= m << 128;
    }

    function _issue(IRegistry registry, string memory label, bytes memory dns, EnsRecordHook hook, address wallet, address relayer)
        internal
    {
        bytes[] memory init = new bytes[](3);
        init[0] = abi.encodeWithSignature("setAddress(bytes,uint256,bytes)", dns, uint256(60), abi.encodePacked(wallet));
        init[1] = abi.encodeWithSignature("setText(bytes,string,string)", dns, "class", "Agent");
        init[2] = abi.encodeWithSignature(
            "setText(bytes,string,string)", dns, "agent-context", "Odds desk agent on Ethereum mainnet: quotes, takes and settles in USDC."
        );
        IResolver res = IResolver(
            FACTORY.deployProxy(
                RESOLVER_IMPL,
                uint256(keccak256(abi.encodePacked("eon:", label, ":resolver"))),
                abi.encodeWithSignature(
                    "initialize((address,uint256)[],bytes[])", _grant(relayer, _resolverRoles()), init
                )
            )
        );
        // role: the hook may write only odds-record and marked-by
        res.grantSetterRoles(abi.encodeWithSignature("setText(bytes,string,string)", dns, "odds-record", ""), address(hook));
        res.grantSetterRoles(abi.encodeWithSignature("setText(bytes,string,string)", dns, "marked-by", ""), address(hook));
        // register (the relayer keeps the token: Worker-held wallets can't receive it)
        registry.register(label, relayer, address(0), address(res), 0, uint64(block.timestamp + 365 days));
        // link
        hook.link(wallet, address(res), dns);
        // grants: the name's own wallet edits its context, endpoints and payment preference
        bytes[] memory calls = new bytes[](5);
        string[4] memory keys = ["agent-context", "agent-endpoint[mcp]", "agent-endpoint[a2a]", "agent-endpoint[web]"];
        for (uint256 i; i < 4; i++) {
            calls[i] = abi.encodeCall(
                IResolver.grantSetterRoles,
                (abi.encodeWithSignature("setText(bytes,string,string)", dns, keys[i], ""), wallet)
            );
        }
        calls[4] = abi.encodeCall(
            IResolver.grantSetterRoles,
            (abi.encodeWithSignature("setData(bytes,string,bytes)", dns, "payment-preference", bytes("")), wallet)
        );
        res.multicall(calls);
        // revoke: the relayer leaves (D63)
        res.revokeRootRoles(res.roles(0, relayer), relayer);
    }
}
