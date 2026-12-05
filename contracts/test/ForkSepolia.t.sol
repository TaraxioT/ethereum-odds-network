// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPyth} from "@pythnetwork/pyth-sdk-solidity/IPyth.sol";

import {OddsBook} from "../src/OddsBook.sol";
import {IOddsBook} from "../src/interfaces/IOddsBook.sol";
import {Outcome} from "../src/interfaces/ISettlementSource.sol";
import {PythAtTimeSource} from "../src/sources/PythAtTimeSource.sol";
import {PythTouchSource} from "../src/sources/PythTouchSource.sol";
import {EnsRecordHook, IPreviousRecords} from "../src/hooks/EnsRecordHook.sol";
import {HermesFixtures as H} from "./fixtures/HermesFixtures.sol";

interface IUniversalResolver {
    function resolve(bytes calldata name, bytes calldata data) external view returns (bytes memory, address);
}

interface IPermissionedResolver {
    function grantSetterRoles(bytes calldata setter, address account) external;
    function setText(bytes calldata name, string calldata key, string calldata value) external;
}

interface ITextResolver {
    function text(bytes32 node, string calldata key) external view returns (string memory);
}

/// @notice Runs against a Sepolia fork: real Pyth (real Hermes updates), real USDC, the real house agent's
/// ENSv2 PermissionedResolver, and a read-back through the real Universal Resolver.
/// `forge test --fork-url $SEPOLIA_RPC_URL --match-contract Fork` (skipped when no RPC is configured).
contract ForkSepoliaTest is Test {
    IPyth constant PYTH = IPyth(0xDd24F84d36BF92C65F92307595335bdFab5Bbd21);
    IERC20 constant USDC = IERC20(0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238);
    IUniversalResolver constant UR = IUniversalResolver(0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe);
    address constant HOUSE_RESOLVER = 0x3a1699768416456870499294554da8654C824789;
    address constant HOUSE = 0x09bFC6Ad4E4E8aE04c8624797163581AE92F4d8C;
    address constant DEPLOYER = 0xB2b6B516Df4B159c0E4Eb1d6D7D65a5f2F04C30E; // resolver admin
    bytes constant HOUSE_DNS = hex"05686f7573650b6f6464732d7a7a637667680365746800"; // house.odds-zzcvgh.eth
    bytes32 constant HOUSE_NODE = 0x280b97b268ac22ee25ed6fba3bc0c840ef0ec6a561b650782a1315b432caee77;
    bytes32 constant ETH = 0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace;
    uint256 constant HOOK_GAS = 500_000;
    uint256 constant USD = 1e6;

    OddsBook book;
    PythAtTimeSource atTime;
    PythTouchSource touch;
    EnsRecordHook hook;
    address taker = makeAddr("taker");

    function setUp() public {
        string memory rpc = vm.envOr("SEPOLIA_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return;
        }
        if (block.chainid != 11155111) vm.createSelectFork(rpc);

        book = new OddsBook(USDC, DEPLOYER, DEPLOYER, 100, 100 * USD, HOOK_GAS, USD / 2);
        atTime = new PythAtTimeSource(PYTH, address(book), 600, 6 hours);
        touch = new PythTouchSource(PYTH, address(book), 600, 6 hours);
        hook = new EnsRecordHook(address(book), DEPLOYER, IPreviousRecords(address(0)));
        atTime.fund{value: 0.001 ether}();
        touch.fund{value: 0.001 ether}();

        vm.startPrank(DEPLOYER);
        book.setSource(address(atTime), true);
        book.setSource(address(touch), true);
        book.setRecordHook(hook);
        hook.link(HOUSE, HOUSE_RESOLVER, HOUSE_DNS);
        // The hook gets the setter role for the `odds-record` key only.
        IPermissionedResolver(HOUSE_RESOLVER)
            .grantSetterRoles(
                abi.encodeCall(IPermissionedResolver.setText, (HOUSE_DNS, "odds-record", "")), address(hook)
            );
        vm.stopPrank();

        deal(address(USDC), HOUSE, 50 * USD);
        deal(address(USDC), taker, 50 * USD);
        vm.prank(HOUSE);
        USDC.approve(address(book), type(uint256).max);
        vm.prank(taker);
        USDC.approve(address(book), type(uint256).max);
    }

    function _bet(address source, bytes memory params) internal returns (uint256 betId) {
        // Take 135 s before the fixture time: the bet starts 15 s later and runs 120 s, so deadline = END_TIME.
        vm.warp(H.END_TIME - 135);
        IOddsBook.OfferInput memory i = IOddsBook.OfferInput({
            source: source,
            params: params,
            offererStake: USD,
            takerStake: USD,
            expiresAt: uint64(block.timestamp + 60),
            deadline: 0,
            duration: 120,
            challengeTo: address(0)
        });
        vm.prank(HOUSE);
        uint256 offerId = book.postOffer(i);
        vm.prank(taker);
        betId = book.take(offerId, USD);
        assertEq(book.getBet(betId).deadline, H.END_TIME);
    }

    function _urText(string memory key) internal view returns (string memory) {
        (bytes memory res,) = UR.resolve(HOUSE_DNS, abi.encodeCall(ITextResolver.text, (HOUSE_NODE, key)));
        return abi.decode(res, (string));
    }

    function _proof(bytes memory start, bytes memory end) internal pure returns (bytes memory) {
        bytes[] memory s = new bytes[](start.length == 0 ? 0 : 1);
        if (start.length != 0) s[0] = start;
        bytes[] memory e = new bytes[](1);
        e[0] = end;
        return abi.encode(s, e);
    }

    /// @notice ETH above $1,300 at END_TIME, settled with a real Hermes update; the smallest gas limit at which
    /// `settle` succeeds (what eth_estimateGas returns) writes `odds-record` on the real house resolver, and the
    /// text reads back through the Universal Resolver.
    function test_fork_atTime_realHermes_writesOddsRecord() public {
        uint256 betId = _bet(address(atTime), abi.encode(ETH, uint8(0), int256(1300e18), int256(0)));
        vm.warp(H.END_TIME + 30);
        bytes memory call = abi.encodeCall(OddsBook.settle, (betId, _proof("", H.END_UPDATE)));

        uint256 lo = 100_000;
        uint256 hi = 3_000_000;
        while (hi - lo > 1) {
            uint256 mid = (lo + hi) / 2;
            uint256 snap = vm.snapshotState();
            (bool ok,) = address(book).call{gas: mid}(call);
            vm.revertToState(snap);
            if (ok) hi = mid;
            else lo = mid;
        }
        emit log_named_uint("settle: smallest succeeding gas limit (local gas schedule)", hi);

        vm.recordLogs();
        (bool success,) = address(book).call{gas: hi}(call);
        assertTrue(success);
        IOddsBook.Bet memory b = book.getBet(betId);
        assertEq(uint8(b.outcome), uint8(Outcome.Yes));
        assertEq(_urText("odds-record"), "v1 bets=1 won=1 lost=0 net=+0.98");
        assertEq(USDC.balanceOf(HOUSE), 50 * USD + USD - 20_000);
        bool written;
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] == IOddsBook.RecordWritten.selector) written = true;
        }
        assertTrue(written);
    }

    /// @notice The real Pyth contract rejects a price that is not the first at or after the deadline.
    function test_fork_atTime_rejectsWrongTimeUpdate() public {
        uint256 betId = _bet(address(atTime), abi.encode(ETH, uint8(0), int256(1300e18), int256(0)));
        vm.warp(H.END_TIME + 30);
        vm.expectRevert();
        book.settle(betId, _proof("", H.TOUCH_UPDATE)); // published 60 s before the deadline
    }

    /// @notice A touch proven with a real update inside the bet window (not `Unique`).
    function test_fork_touch_realHermes() public {
        uint256 betId = _bet(address(touch), abi.encode(ETH, uint8(0), int256(1365e18)));
        vm.warp(H.TOUCH_TIME + 5);
        book.settle(betId, _proof("", H.TOUCH_UPDATE)); // $1,365.65 >= $1,365
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.Yes));
    }
}
