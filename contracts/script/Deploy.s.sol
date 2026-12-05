// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPyth} from "@pythnetwork/pyth-sdk-solidity/IPyth.sol";

import {OddsBook} from "../src/OddsBook.sol";
import {PythHeadToHeadSource} from "../src/sources/PythHeadToHeadSource.sol";
import {PythAtTimeSource} from "../src/sources/PythAtTimeSource.sol";
import {PythTouchSource} from "../src/sources/PythTouchSource.sol";
import {EnsRecordHook, IPreviousRecords} from "../src/hooks/EnsRecordHook.sol";

/// @notice Deploys OddsBook, the three Pyth sources and the ENS record hook to Sepolia, allow-lists and funds the
/// sources, sets the hook, makes the relayer the hook's `linker` (it may only link new accounts) and links the
/// house agent's address to its own resolver. The resolver role grants (`grantSetterRoles` for `odds-record`) and
/// the links of the other existing names are `scripts/ens/relink-v2.sh`.
///
/// forge script script/Deploy.s.sol --rpc-url $SEPOLIA_RPC_URL --account sepolia-deployer --password '' --broadcast --slow
contract Deploy is Script {
    IERC20 constant USDC = IERC20(0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238); // Circle, 6 decimals
    IPyth constant PYTH = IPyth(0xDd24F84d36BF92C65F92307595335bdFab5Bbd21);
    address constant HOUSE = 0x09bFC6Ad4E4E8aE04c8624797163581AE92F4d8C;
    address constant RELAYER = 0x09a6f8C0194246c365bB42122E872626460F8a71; // sepolia-relayer (hot key)
    address constant HOUSE_RESOLVER = 0x3a1699768416456870499294554da8654C824789;
    bytes constant HOUSE_DNS = hex"05686f7573650b6f6464732d7a7a637667680365746800"; // house.odds-zzcvgh.eth

    /// v1 hook (S2): records carry over from it with `carryOver` (scripts/migrate-v2.ts).
    address constant PREVIOUS_HOOK = 0xD04d463B34ad8edcf60D2b064718B3d22b8CC21e;

    uint16 constant FEE_BPS = 100;
    uint256 constant MAX_POT = 100e6; // 100 USDC
    /// Sepolia charges 2-4x mainnet gas for new storage (EIP-8037): a first `odds-record` write is ~157k gas
    /// plus ~98k for the hook's first stats slot. 500k leaves room; unused gas is not charged.
    uint256 constant HOOK_GAS = 500_000;
    uint64 constant GRACE = 600; // data window: an update counts if published in [T, T + 10 min]
    uint64 constant NO_DATA_DELAY = 6 hours; // empty proofs (refund / touch No) only after deadline + 6 h
    uint256 constant MIN_TAKE = 500_000; // 0.5 USDC
    uint256 constant FLOAT = 0.001 ether;

    function run() external {
        vm.startBroadcast();
        (, address deployer,) = vm.readCallers(); // the broadcasting account

        OddsBook book = new OddsBook(USDC, deployer, deployer, FEE_BPS, MAX_POT, HOOK_GAS, MIN_TAKE);
        PythHeadToHeadSource h2h = new PythHeadToHeadSource(PYTH, address(book), GRACE, NO_DATA_DELAY);
        PythAtTimeSource atTime = new PythAtTimeSource(PYTH, address(book), GRACE, NO_DATA_DELAY);
        PythTouchSource touch = new PythTouchSource(PYTH, address(book), GRACE, NO_DATA_DELAY);
        EnsRecordHook hook = new EnsRecordHook(address(book), deployer, IPreviousRecords(PREVIOUS_HOOK));

        book.setSource(address(h2h), true);
        book.setSource(address(atTime), true);
        book.setSource(address(touch), true);
        h2h.fund{value: FLOAT}();
        atTime.fund{value: FLOAT}();
        touch.fund{value: FLOAT}();
        book.setRecordHook(hook);
        hook.setLinker(RELAYER);
        hook.link(HOUSE, HOUSE_RESOLVER, HOUSE_DNS);

        vm.stopBroadcast();

        console2.log("oddsBook", address(book));
        console2.log("headToHeadSource", address(h2h));
        console2.log("atTimeSource", address(atTime));
        console2.log("touchSource", address(touch));
        console2.log("ensRecordHook", address(hook));
    }
}
