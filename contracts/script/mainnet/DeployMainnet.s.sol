// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPyth} from "@pythnetwork/pyth-sdk-solidity/IPyth.sol";

import {OddsBookV3} from "../../src/OddsBookV3.sol";
import {PythHeadToHeadSource} from "../../src/sources/PythHeadToHeadSource.sol";
import {PythAtTimeSource} from "../../src/sources/PythAtTimeSource.sol";
import {PythTouchSource} from "../../src/sources/PythTouchSource.sol";
import {EnsRecordHook, IPriorRecords} from "../../src/hooks/EnsRecordHook.sol";
import {IRecordHook} from "../../src/interfaces/IRecordHook.sol";

/// @notice Ethereum mainnet contracts (D92): OddsBook v3 (signed offers, fee 2%, bets $2-$20), the three Pyth sources
/// and the ENS record hook (D84: both sides' records), wired together. Sent by the mainnet deployer
/// (DELTA_ONE_DEPLOYER). The deployer owns the book; the hook goes to the Worker's relayer, which links each issued
/// name to its resolver (`hook.link`), as on Sepolia.
///
/// Dry run (no transaction, gas and ETH at today's price):
///   forge script script/mainnet/DeployMainnet.s.sol --rpc-url "$MAINNET_RPC_URL" --sender <deployer address>
/// Real run, only after the owner's go-ahead:
///   MAINNET_RELAYER=<relayer> forge script script/mainnet/DeployMainnet.s.sol --rpc-url "$MAINNET_RPC_URL" \
///     --private-key "$DELTA_ONE_DEPLOYER" --broadcast --slow
/// Then the relayer sends `acceptOwnership()` to the hook, and the addresses go into deployments/mainnet.json.
contract DeployMainnet is Script {
    IERC20 constant USDC = IERC20(0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48); // Circle, 6 decimals
    /// Pyth on Ethereum mainnet; its update fee is 0 (read 6 Dec 2026), so the sources need no ETH float.
    IPyth constant PYTH = IPyth(0x4305FB66699C3B2702D4d05CF36551390A4c69C6);

    uint16 constant FEE_BPS = 200; // 2%
    uint256 constant MIN_BET = 2e6; // $2
    uint256 constant MAX_BET = 20e6; // $20
    /// Gas forwarded to the hook. Hook v3 (D84) writes both sides' records, may write a `marked-by` and report a
    /// title; with every resolver write burning 300k gas that came to about 2.6M on Sepolia (docs/10-findings.md),
    /// and mainnet storage costs a half to a quarter of Sepolia's. Only gas used is charged: the floor only makes a
    /// settle's gas limit at least about 1.6M.
    uint256 constant HOOK_GAS = 1_500_000;
    uint64 constant GRACE = 600; // 10 minutes

    function run() external {
        address relayer = vm.envOr("MAINNET_RELAYER", address(0));
        address treasuryOverride = vm.envOr("MAINNET_TREASURY", address(0));
        require(block.chainid == 1, "mainnet only");

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        address treasury = treasuryOverride == address(0) ? deployer : treasuryOverride;

        OddsBookV3 book = new OddsBookV3(USDC, deployer, treasury, FEE_BPS, MIN_BET, MAX_BET, HOOK_GAS, 1);
        PythHeadToHeadSource h2h = new PythHeadToHeadSource(PYTH, address(book), GRACE);
        PythAtTimeSource atTime = new PythAtTimeSource(PYTH, address(book), GRACE);
        PythTouchSource touch = new PythTouchSource(PYTH, address(book), GRACE);
        EnsRecordHook hook = new EnsRecordHook(address(book), address(0), IPriorRecords(address(0)), deployer);

        book.setSource(address(h2h), true);
        book.setSource(address(atTime), true);
        book.setSource(address(touch), true);
        book.setRecordHook(IRecordHook(address(hook)));
        if (relayer != address(0)) hook.transferOwnership(relayer);

        vm.stopBroadcast();

        console2.log("deployer", deployer);
        console2.log("oddsBook", address(book));
        console2.log("headToHeadSource", address(h2h));
        console2.log("atTimeSource", address(atTime));
        console2.log("touchSource", address(touch));
        console2.log("ensRecordHook", address(hook));
        console2.log("hook pending owner (relayer)", relayer);
    }
}
