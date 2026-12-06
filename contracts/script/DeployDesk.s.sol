// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";

import {EnsRecordHook, IPriorRecords} from "../src/hooks/EnsRecordHook.sol";
import {Titles, ITitlesPrior} from "../src/titles/Titles.sol";
import {IEnsRegistryV2, IEnsResolverV2} from "../src/interfaces/IEnsV2.sol";

interface IDeskFactory {
    function deployProxy(address implementation, uint256 salt, bytes calldata data) external returns (address);
    function predictProxyAddress(address deployer, uint256 salt) external view returns (address);
}

interface IDeskEac {
    function grantRootRoles(uint256 roleBitmap, address account) external returns (bool);
    function revokeRootRoles(uint256 roleBitmap, address account) external returns (bool);
}

interface IDeskRegistryInit {
    struct Grant {
        address account;
        uint256 roleBitmap;
    }

    function initialize(Grant[] calldata grants) external;
}

interface IDeskResolverInit {
    struct Grant {
        address account;
        uint256 roleBitmap;
    }

    function initialize(Grant[] calldata grants, bytes[] calldata calls) external;
    function grantSetterRoles(bytes calldata setter, address account) external returns (bool);
}

/// @notice Sepolia, the move to a fresh parent (D60): titles, the Hall and a new record hook under a new `.eth`
/// parent, for the OddsBook v2 already deployed. Does NOT deploy a book: OddsBook v2 and its sources stay.
///   1. EnsRecordHook with PRIOR = address(0): every record starts from zero under the new names.
///   2. `title.<parent>` and `hall.<parent>`: a UserRegistry and a PermissionedResolver each. Titles gets root
///      ROLE_REGISTRAR + ROLE_RENEW on the title registry, root ROLE_REGISTRAR on the hall registry and per-key
///      setter roles on both resolvers; the deployer then revokes every role it held there.
///   3. `title` and `hall` registered under the parent, pointing at the PARENT's resolver (see the lapsed-title
///      finding in docs/10-findings.md), never expiring (the parent's own expiry still bounds them).
///   4. Titles wired to the hook (setTitles, once) and the starting titles.
/// Not here: OddsBook.setRecordHook(newHook) (the cut-over itself) and the hand-over of the hook and Titles
/// to the relayer (two-step ownership).
///
/// PARENT=oddsdesk.eth PARENT_REGISTRY=0x… PARENT_RESOLVER=0x… \
///   forge script script/DeployDesk.s.sol --rpc-url $SEPOLIA_RPC_URL --account sepolia-deployer --password '' --broadcast --slow
contract DeployDesk is Script {
    address constant BOOK = 0x04dbB47B440659090c217B4DDbebBE203188c3DD; // OddsBook v2
    address constant LEGACY_BOOK = 0x2380608aA1fCDDEd3d3e35b1Be7d4Ed47793a363; // OddsBook v1
    address constant H2H = 0x1DB7974D05F9A0b5ae0F98E8311B85EC9491Cfff;
    address constant AT_TIME = 0x8B481a35E266C40A98ec57cD2B022140e4E07C9D;
    address constant TOUCH = 0x49e5669AA21Ca61F86d1Fe54c4F5e68aC08E372f;

    IDeskFactory constant FACTORY = IDeskFactory(0xDa70306C98E97eCe36F997a21368e53298572991);
    address constant RESOLVER_IMPL = 0x115eb53F0c60696633855F90b138178Fb40b2b2C;
    address constant REGISTRY_IMPL = 0x0822d199699f0a9D378617817a1439663234a126;

    bytes32 constant ETH = 0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace;
    bytes32 constant BTC = 0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43;
    bytes32 constant SOL = 0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d;

    uint64 constant FOREVER = type(uint64).max;

    // Registry roles (RegistryRolesLib); admin = bit << 128.
    uint256 constant REG_REGISTRAR = 1 << 0;
    uint256 constant REG_RENEW = 1 << 16;
    uint256 constant REG_TEMP = REG_REGISTRAR | REG_RENEW | (REG_REGISTRAR << 128) | (REG_RENEW << 128);
    // Resolver: every setter role (bits 0..28 step 4) plus admins, as the other resolvers are initialised.
    uint256 constant RES_ROOT = (uint256(0x11111111) << 128) | 0x11111111;

    function run() external {
        string memory parent = vm.envString("PARENT");
        IEnsRegistryV2 parentRegistry = IEnsRegistryV2(vm.envAddress("PARENT_REGISTRY"));
        IEnsResolverV2 parentResolver = IEnsResolverV2(vm.envAddress("PARENT_RESOLVER"));

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();

        // 1. Hook: records start from zero.
        EnsRecordHook hook = new EnsRecordHook(BOOK, LEGACY_BOOK, IPriorRecords(address(0)), deployer);

        // 2. ENS registries and resolvers
        string memory titleSuffix = string.concat("title.", parent);
        string memory hallSuffix = string.concat("hall.", parent);
        address titleReg = _registry(deployer, titleSuffix);
        address hallReg = _registry(deployer, hallSuffix);
        address titleRes = _resolver(deployer, titleSuffix);
        address hallRes = _resolver(deployer, hallSuffix);

        Titles titles = new Titles(
            deployer,
            IEnsRegistryV2(titleReg),
            IEnsResolverV2(titleRes),
            IEnsRegistryV2(hallReg),
            IEnsResolverV2(hallRes),
            titleSuffix,
            hallSuffix,
            ITitlesPrior(address(0))
        );
        IDeskEac(titleReg).grantRootRoles(REG_REGISTRAR | REG_RENEW, address(titles));
        IDeskEac(titleReg).revokeRootRoles(REG_TEMP, deployer);
        IDeskEac(hallReg).grantRootRoles(REG_REGISTRAR, address(titles));
        IDeskEac(hallReg).revokeRootRoles(REG_TEMP, deployer);
        _grantKeys(titleRes, address(titles), titleSuffix, true);
        _grantKeys(hallRes, address(titles), hallSuffix, false);
        IDeskEac(titleRes).revokeRootRoles(RES_ROOT, deployer);
        IDeskEac(hallRes).revokeRootRoles(RES_ROOT, deployer);

        // 3. The two names under the parent.
        _registerUnderParent(parentRegistry, parentResolver, "title", deployer, titleReg);
        _registerUnderParent(parentRegistry, parentResolver, "hall", deployer, hallReg);
        parentResolver.setText(
            _dns(titleSuffix),
            "description",
            "Titles: leased names that lapse unless their holder defends them. Ethereum Odds Desk."
        );
        parentResolver.setText(
            _dns(hallSuffix), "description", "The Hall: champions of Ethereum Odds Desk. Names here never expire."
        );

        // 4. Titles and the hook, wired once.
        titles.setHook(address(hook));
        hook.setTitles(titles);
        titles.createTitle("eth-touch", "Best on ETH touches", TOUCH, ETH, 1 days, 5);
        titles.createTitle("eth-close", "Best on where ETH closes", AT_TIME, ETH, 1 days, 5);
        titles.createTitle("btc-close", "Best on where BTC closes", AT_TIME, BTC, 1 days, 5);
        titles.createTitle("eth-btc", "Best on ETH against BTC", H2H, ETH, 1 days, 5);
        titles.createTitle("sol-sprint", "Best on where SOL closes (ten-minute lease)", AT_TIME, SOL, 10 minutes, 2);

        vm.stopBroadcast();

        console2.log("ensRecordHook", address(hook));
        console2.log("titles", address(titles));
        console2.log("titleRegistry", titleReg);
        console2.log("titleResolver", titleRes);
        console2.log("hallRegistry", hallReg);
        console2.log("hallResolver", hallRes);
    }

    function _salt(string memory name, string memory what) internal pure returns (uint256) {
        return uint256(keccak256(bytes(string.concat("eon:", name, ":", what))));
    }

    function _registry(address deployer, string memory name) internal returns (address reg) {
        uint256 salt = _salt(name, "registry");
        reg = FACTORY.predictProxyAddress(deployer, salt);
        if (reg.code.length != 0) return reg;
        IDeskRegistryInit.Grant[] memory g = new IDeskRegistryInit.Grant[](1);
        g[0] = IDeskRegistryInit.Grant(deployer, REG_TEMP);
        FACTORY.deployProxy(REGISTRY_IMPL, salt, abi.encodeCall(IDeskRegistryInit.initialize, (g)));
    }

    function _resolver(address deployer, string memory name) internal returns (address res) {
        uint256 salt = _salt(name, "resolver");
        res = FACTORY.predictProxyAddress(deployer, salt);
        if (res.code.length != 0) return res;
        IDeskResolverInit.Grant[] memory g = new IDeskResolverInit.Grant[](1);
        g[0] = IDeskResolverInit.Grant(deployer, RES_ROOT);
        FACTORY.deployProxy(RESOLVER_IMPL, salt, abi.encodeCall(IDeskResolverInit.initialize, (g, new bytes[](0))));
    }

    /// @dev Per-key setter roles for Titles: addr(60), holder, class, and defences+topic (titles) or citation (hall).
    function _grantKeys(address res, address titles, string memory anyName, bool isTitle) internal {
        bytes memory n = _dns(anyName);
        IDeskResolverInit r = IDeskResolverInit(res);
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

    function _registerUnderParent(
        IEnsRegistryV2 parentRegistry,
        IEnsResolverV2 parentResolver,
        string memory label,
        address owner,
        address registry
    ) internal {
        if (parentRegistry.getOwner(uint256(keccak256(bytes(label)))) != address(0)) return;
        parentRegistry.register(label, owner, registry, address(parentResolver), 0, FOREVER);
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
