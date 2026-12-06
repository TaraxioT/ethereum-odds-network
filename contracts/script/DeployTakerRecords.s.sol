// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";

import {EnsRecordHook, IPriorRecords} from "../src/hooks/EnsRecordHook.sol";
import {Titles, ITitlesPrior} from "../src/titles/Titles.sol";
import {IEnsRegistryV2, IEnsResolverV2} from "../src/interfaces/IEnsV2.sol";

interface ITrFactory {
    function deployProxy(address implementation, uint256 salt, bytes calldata data) external returns (address);
    function predictProxyAddress(address deployer, uint256 salt) external view returns (address);
}

interface ITrEac {
    function grantRootRoles(uint256 roleBitmap, address account) external returns (bool);
    function revokeRootRoles(uint256 roleBitmap, address account) external returns (bool);
}

interface ITrRegistryInit {
    struct Grant {
        address account;
        uint256 roleBitmap;
    }

    function initialize(Grant[] calldata grants) external;
}

interface ITrResolverInit {
    struct Grant {
        address account;
        uint256 roleBitmap;
    }

    function initialize(Grant[] calldata grants, bytes[] calldata calls) external;
    function grantSetterRoles(bytes calldata setter, address account) external returns (bool);
}

/// @notice Sepolia, D84 step 1 of 2: the contracts for takers' records. Touches nothing live: the book, the
/// current hook, the current Titles and every ENS name keep working until the cut-over (CutOverTakerRecords).
///   1. EnsRecordHook v3: writes both sides' `odds-record`; PRIOR = the hook in service (stats and links carry on).
///   2. A new title registry and resolver and a new hall registry and resolver (salt generation 2, since the
///      first salts hold the ones in service). Titles gets root ROLE_REGISTRAR + ROLE_RENEW on the title registry,
///      root ROLE_REGISTRAR on the hall registry and per-key setter roles on both resolvers; the deployer then
///      revokes every role it held there (as DeployDesk did).
///   3. Titles v2: PRIOR = the Titles in service (imported at the cut-over); its hook can be handed over.
///   4. Wired to each other (Titles.setHook, hook.setTitles), and both handed to the relayer (two-step: the relayer
///      accepts after the cut-over, so the deployer can still run `importTitles` in step 2).
///
/// cd contracts && forge script script/DeployTakerRecords.s.sol --rpc-url $SEPOLIA_RPC_URL \
///   --account sepolia-deployer --password '' --broadcast --slow --gas-estimate-multiplier 2500
contract DeployTakerRecords is Script {
    address constant BOOK = 0x04dbB47B440659090c217B4DDbebBE203188c3DD; // OddsBook v2 (unchanged)
    address constant LEGACY_BOOK = 0x2380608aA1fCDDEd3d3e35b1Be7d4Ed47793a363; // OddsBook v1 (all bets settled)
    address constant OLD_HOOK = 0x8482df3f9d18fBE9C234CDBbF978156Ec8dcfe60; // the hook in service (D60)
    address constant OLD_TITLES = 0x36D0A98cc079E685697d634A5E5721335854D4c8; // the Titles in service (D60)
    address constant RELAYER = 0x09a6f8C0194246c365bB42122E872626460F8a71; // sepolia-relayer
    string constant PARENT = "oddsdesk.eth";

    ITrFactory constant FACTORY = ITrFactory(0xDa70306C98E97eCe36F997a21368e53298572991);
    address constant RESOLVER_IMPL = 0x115eb53F0c60696633855F90b138178Fb40b2b2C;
    address constant REGISTRY_IMPL = 0x0822d199699f0a9D378617817a1439663234a126;

    // Registry roles (RegistryRolesLib); admin = bit << 128.
    uint256 constant REG_REGISTRAR = 1 << 0;
    uint256 constant REG_RENEW = 1 << 16;
    uint256 constant REG_TEMP = REG_REGISTRAR | REG_RENEW | (REG_REGISTRAR << 128) | (REG_RENEW << 128);
    // Resolver: every setter role (bits 0..28 step 4) plus admins.
    uint256 constant RES_ROOT = (uint256(0x11111111) << 128) | 0x11111111;

    function run() external {
        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();

        // 1. Hook
        EnsRecordHook hook = new EnsRecordHook(BOOK, LEGACY_BOOK, IPriorRecords(OLD_HOOK), deployer);

        // 2. ENS registries and resolvers, generation 2
        string memory titleSuffix = string.concat("title.", PARENT);
        string memory hallSuffix = string.concat("hall.", PARENT);
        address titleReg = _registry(deployer, titleSuffix);
        address hallReg = _registry(deployer, hallSuffix);
        address titleRes = _resolver(deployer, titleSuffix);
        address hallRes = _resolver(deployer, hallSuffix);

        // 3. Titles
        Titles titles = new Titles(
            deployer,
            IEnsRegistryV2(titleReg),
            IEnsResolverV2(titleRes),
            IEnsRegistryV2(hallReg),
            IEnsResolverV2(hallRes),
            titleSuffix,
            hallSuffix,
            ITitlesPrior(OLD_TITLES)
        );
        ITrEac(titleReg).grantRootRoles(REG_REGISTRAR | REG_RENEW, address(titles));
        ITrEac(titleReg).revokeRootRoles(REG_TEMP, deployer);
        ITrEac(hallReg).grantRootRoles(REG_REGISTRAR, address(titles));
        ITrEac(hallReg).revokeRootRoles(REG_TEMP, deployer);
        _grantKeys(titleRes, address(titles), titleSuffix, true);
        _grantKeys(hallRes, address(titles), hallSuffix, false);
        ITrEac(titleRes).revokeRootRoles(RES_ROOT, deployer);
        ITrEac(hallRes).revokeRootRoles(RES_ROOT, deployer);

        // 4. Wiring and hand-over (pending until the relayer accepts)
        titles.setHook(address(hook));
        hook.setTitles(titles);
        hook.transferOwnership(RELAYER);
        titles.transferOwnership(RELAYER);

        vm.stopBroadcast();

        console2.log("ensRecordHook", address(hook));
        console2.log("titles", address(titles));
        console2.log("titleRegistry", titleReg);
        console2.log("titleResolver", titleRes);
        console2.log("hallRegistry", hallReg);
        console2.log("hallResolver", hallRes);
    }

    /// @dev Generation 2 of the name's salt (generation 1 is the plain salt, used by DeployDesk).
    function _salt(string memory name, string memory what) internal pure returns (uint256) {
        return uint256(keccak256(bytes(string.concat("eon:", name, ":", what, ":2"))));
    }

    function _registry(address deployer, string memory name) internal returns (address reg) {
        uint256 salt = _salt(name, "registry");
        reg = FACTORY.predictProxyAddress(deployer, salt);
        if (reg.code.length != 0) return reg;
        ITrRegistryInit.Grant[] memory g = new ITrRegistryInit.Grant[](1);
        g[0] = ITrRegistryInit.Grant(deployer, REG_TEMP);
        FACTORY.deployProxy(REGISTRY_IMPL, salt, abi.encodeCall(ITrRegistryInit.initialize, (g)));
    }

    function _resolver(address deployer, string memory name) internal returns (address res) {
        uint256 salt = _salt(name, "resolver");
        res = FACTORY.predictProxyAddress(deployer, salt);
        if (res.code.length != 0) return res;
        ITrResolverInit.Grant[] memory g = new ITrResolverInit.Grant[](1);
        g[0] = ITrResolverInit.Grant(deployer, RES_ROOT);
        FACTORY.deployProxy(RESOLVER_IMPL, salt, abi.encodeCall(ITrResolverInit.initialize, (g, new bytes[](0))));
    }

    /// @dev Per-key setter roles for Titles: addr(60), holder, class, and defences+topic (titles) or citation (hall).
    function _grantKeys(address res, address titles, string memory anyName, bool isTitle) internal {
        bytes memory n = _dns(anyName);
        ITrResolverInit r = ITrResolverInit(res);
        r.grantSetterRoles(abi.encodeCall(IEnsResolverV2.setAddress, (n, 60, "")), titles);
        r.grantSetterRoles(abi.encodeCall(IEnsResolverV2.setText, (n, "holder", "")), titles);
        r.grantSetterRoles(abi.encodeCall(IEnsResolverV2.setText, (n, "class", "")), titles);
        if (isTitle) {
            r.grantSetterRoles(abi.encodeCall(IEnsResolverV2.setText, (n, "defences", "")), titles);
            r.grantSetterRoles(abi.encodeCall(IEnsResolverV2.setText, (n, "topic", "")), titles);
        } else {
            r.grantSetterRoles(abi.encodeCall(IEnsResolverV2.setText, (n, "citation", "")), titles);
        }
    }

    function _dns(string memory name) internal pure returns (bytes memory out) {
        bytes memory s = bytes(name);
        out = new bytes(s.length + 2);
        uint256 start;
        for (uint256 i; i <= s.length; ++i) {
            if (i == s.length || s[i] == ".") {
                out[start] = bytes1(uint8(i - start));
                for (uint256 j = start; j < i; ++j) {
                    out[j + 1] = s[j];
                }
                start = i + 1;
            }
        }
        out[s.length + 1] = 0x00;
    }
}
