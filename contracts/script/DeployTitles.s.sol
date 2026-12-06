// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPyth} from "@pythnetwork/pyth-sdk-solidity/IPyth.sol";

import {OddsBook} from "../src/OddsBook.sol";
import {PythHeadToHeadSource} from "../src/sources/PythHeadToHeadSource.sol";
import {PythAtTimeSource} from "../src/sources/PythAtTimeSource.sol";
import {PythTouchSource} from "../src/sources/PythTouchSource.sol";
import {EnsRecordHook, IPriorRecords} from "../src/hooks/EnsRecordHook.sol";
import {IRecordHook} from "../src/interfaces/IRecordHook.sol";
import {Titles, ITitlesPrior} from "../src/titles/Titles.sol";
import {IEnsRegistryV2, IEnsResolverV2} from "../src/interfaces/IEnsV2.sol";

interface IVerifiableFactory {
    function deployProxy(address implementation, uint256 salt, bytes calldata data) external returns (address);
    function predictProxyAddress(address deployer, uint256 salt) external view returns (address);
}

interface IEac {
    function grantRootRoles(uint256 roleBitmap, address account) external returns (bool);
    function revokeRootRoles(uint256 roleBitmap, address account) external returns (bool);
}

interface IUserRegistryInit {
    struct Grant {
        address account;
        uint256 roleBitmap;
    }

    function initialize(Grant[] calldata grants) external;
}

interface IResolverInit {
    struct Grant {
        address account;
        uint256 roleBitmap;
    }

    function initialize(Grant[] calldata grants, bytes[] calldata calls) external;
    function grantSetterRoles(bytes calldata setter, address account) external returns (bool);
}

interface IOldBook {
    function setRecordHook(address hook) external;
}

/// @notice Sepolia, OddsBook v2 (D40 redeploy) with titles, the Hall, marks and directed offers:
///   1. OddsBook v2 (ids from 1,000,000), its three Pyth sources, allow-listed and funded.
///   2. EnsRecordHook v2, serving the new book and the old one, carrying records on from the old hook.
///   3. ENS: `title.<parent>` and `hall.<parent>`, each a UserRegistry plus a shared PermissionedResolver.
///      Titles gets root ROLE_REGISTRAR + ROLE_RENEW on the title registry, root ROLE_REGISTRAR on the hall
///      registry and per-key setter roles on both resolvers; the deployer then revokes every role it held
///      there, so nobody else can register, renew, unregister, upgrade or write those records.
///   4. Titles, wired to the hook; the starting titles.
///   5. Both books point at the new hook.
/// Linking existing names to the new hook, its resolver roles and the hand-over to the relayer are
/// scripts/ens/migrate-hook.sh.
///
/// forge script script/DeployTitles.s.sol --rpc-url $SEPOLIA_RPC_URL --account sepolia-deployer --password '' --broadcast --slow
contract DeployTitles is Script {
    IERC20 constant USDC = IERC20(0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238);
    IPyth constant PYTH = IPyth(0xDd24F84d36BF92C65F92307595335bdFab5Bbd21);
    address constant OLD_BOOK = 0x2380608aA1fCDDEd3d3e35b1Be7d4Ed47793a363;
    address constant OLD_HOOK = 0xD04d463B34ad8edcf60D2b064718B3d22b8CC21e;

    IEnsRegistryV2 constant PARENT_REGISTRY = IEnsRegistryV2(0xA1D318a2C62E08901631041699Ffe64c9B027D70);
    /// The parent's own resolver (the deployer administers it). `title` and `hall` point here, never at the shared
    /// title/hall resolvers: a lapsed title falls back to its nearest ancestor's resolver in the Universal Resolver,
    /// and the shared title resolver still holds the lapsed name's records (found on Sepolia, docs/10-findings.md).
    IEnsResolverV2 constant PARENT_RESOLVER = IEnsResolverV2(0x4A832dfB395aD561Ae78E0dD9713c12B11056385);
    IVerifiableFactory constant FACTORY = IVerifiableFactory(0xDa70306C98E97eCe36F997a21368e53298572991);
    address constant RESOLVER_IMPL = 0x115eb53F0c60696633855F90b138178Fb40b2b2C;
    address constant REGISTRY_IMPL = 0x0822d199699f0a9D378617817a1439663234a126;
    string constant PARENT = "odds-zzcvgh.eth";

    bytes32 constant ETH = 0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace;
    bytes32 constant BTC = 0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43;
    bytes32 constant SOL = 0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d;

    uint16 constant FEE_BPS = 100;
    uint256 constant MAX_POT = 100e6;
    /// Worst case on Sepolia (EIP-8037 new-storage pricing): odds-record + marked-by + a title claim with its
    /// first records + a Hall crowning. Measured paths are in docs/10-findings.md; unused gas is not charged.
    uint256 constant HOOK_GAS = 4_000_000;
    uint256 constant FIRST_ID = 1_000_000;
    uint64 constant GRACE = 600;
    uint256 constant FLOAT = 0.001 ether;
    uint64 constant FOREVER = type(uint64).max;

    // Registry roles (RegistryRolesLib); admin = bit << 128.
    uint256 constant REG_REGISTRAR = 1 << 0;
    uint256 constant REG_RENEW = 1 << 16;
    uint256 constant REG_TEMP = REG_REGISTRAR | REG_RENEW | (REG_REGISTRAR << 128) | (REG_RENEW << 128);
    // Resolver: every setter role (bits 0..28 step 4) plus admins, as the other resolvers are initialised.
    uint256 constant RES_ROOT = (uint256(0x11111111) << 128) | 0x11111111;

    function run() external {
        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();

        // 1. Book and sources
        OddsBook book = new OddsBook(USDC, deployer, deployer, FEE_BPS, MAX_POT, HOOK_GAS, FIRST_ID);
        PythHeadToHeadSource h2h = new PythHeadToHeadSource(PYTH, address(book), GRACE);
        PythAtTimeSource atTime = new PythAtTimeSource(PYTH, address(book), GRACE);
        PythTouchSource touch = new PythTouchSource(PYTH, address(book), GRACE);
        book.setSource(address(h2h), true);
        book.setSource(address(atTime), true);
        book.setSource(address(touch), true);
        h2h.fund{value: FLOAT}();
        atTime.fund{value: FLOAT}();
        touch.fund{value: FLOAT}();

        // 2. Hook
        EnsRecordHook hook = new EnsRecordHook(address(book), OLD_BOOK, IPriorRecords(OLD_HOOK), deployer);

        // 3. ENS registries and resolvers
        string memory titleSuffix = string.concat("title.", PARENT);
        string memory hallSuffix = string.concat("hall.", PARENT);
        address titleReg = _registry(deployer, titleSuffix);
        address hallReg = _registry(deployer, hallSuffix);
        address titleRes = _resolver(deployer, titleSuffix);
        address hallRes = _resolver(deployer, hallSuffix);

        // 4. Titles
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
        IEac(titleReg).grantRootRoles(REG_REGISTRAR | REG_RENEW, address(titles));
        IEac(titleReg).revokeRootRoles(REG_TEMP, deployer);
        IEac(hallReg).grantRootRoles(REG_REGISTRAR, address(titles));
        IEac(hallReg).revokeRootRoles(REG_TEMP, deployer);
        _grantKeys(titleRes, address(titles), titleSuffix, true);
        _grantKeys(hallRes, address(titles), hallSuffix, false);
        IEac(titleRes).revokeRootRoles(RES_ROOT, deployer);
        IEac(hallRes).revokeRootRoles(RES_ROOT, deployer);

        // The two names under the parent, never expiring (the parent's own expiry still bounds them).
        _registerUnderParent("title", deployer, titleReg);
        _registerUnderParent("hall", deployer, hallReg);
        PARENT_RESOLVER.setText(
            _dns(titleSuffix),
            "description",
            "Titles: leased names that lapse unless their holder defends them. Ethereum Odds Network."
        );
        PARENT_RESOLVER.setText(
            _dns(hallSuffix), "description", "The Hall: champions of Ethereum Odds Network. Names here never expire."
        );

        titles.setHook(address(hook));
        hook.setTitles(titles);
        titles.createTitle("eth-touch", "Best on ETH touches", address(touch), ETH, 1 days, 5);
        titles.createTitle("eth-close", "Best on where ETH closes", address(atTime), ETH, 1 days, 5);
        titles.createTitle("btc-close", "Best on where BTC closes", address(atTime), BTC, 1 days, 5);
        titles.createTitle("eth-btc", "Best on ETH against BTC", address(h2h), ETH, 1 days, 5);
        // A sprint title: a ten-minute lease, so it is won, defended and lost within one sitting.
        titles.createTitle(
            "sol-sprint", "Best on where SOL closes (ten-minute lease)", address(atTime), SOL, 10 minutes, 2
        );

        // 5. Both books report to the new hook.
        book.setRecordHook(IRecordHook(address(hook)));
        IOldBook(OLD_BOOK).setRecordHook(address(hook));

        vm.stopBroadcast();

        console2.log("oddsBook", address(book));
        console2.log("headToHeadSource", address(h2h));
        console2.log("atTimeSource", address(atTime));
        console2.log("touchSource", address(touch));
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
        IUserRegistryInit.Grant[] memory g = new IUserRegistryInit.Grant[](1);
        g[0] = IUserRegistryInit.Grant(deployer, REG_TEMP);
        FACTORY.deployProxy(REGISTRY_IMPL, salt, abi.encodeCall(IUserRegistryInit.initialize, (g)));
    }

    function _resolver(address deployer, string memory name) internal returns (address res) {
        uint256 salt = _salt(name, "resolver");
        res = FACTORY.predictProxyAddress(deployer, salt);
        if (res.code.length != 0) return res;
        IResolverInit.Grant[] memory g = new IResolverInit.Grant[](1);
        g[0] = IResolverInit.Grant(deployer, RES_ROOT);
        FACTORY.deployProxy(RESOLVER_IMPL, salt, abi.encodeCall(IResolverInit.initialize, (g, new bytes[](0))));
    }

    /// @dev Per-key setter roles for Titles: addr(60), holder, class, and defences+topic (titles) or citation (hall).
    function _grantKeys(address res, address titles, string memory anyName, bool isTitle) internal {
        bytes memory n = _dns(anyName);
        IResolverInit r = IResolverInit(res);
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

    function _registerUnderParent(string memory label, address owner, address registry) internal {
        if (PARENT_REGISTRY.getOwner(uint256(keccak256(bytes(label)))) != address(0)) return;
        PARENT_REGISTRY.register(label, owner, registry, address(PARENT_RESOLVER), 0, FOREVER);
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
