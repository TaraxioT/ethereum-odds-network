// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Base} from "./Base.t.sol";
import {OddsBook} from "../src/OddsBook.sol";
import {IOddsBook} from "../src/interfaces/IOddsBook.sol";
import {Outcome} from "../src/interfaces/ISettlementSource.sol";
import {ChainlinkAtTimeSource} from "../src/sources/ChainlinkAtTimeSource.sol";
import {ScheduledSettler} from "../src/hedera/ScheduledSettler.sol";
import {IRecordHook} from "../src/interfaces/IRecordHook.sol";
import {MockFeed} from "./mocks/Mocks.sol";

/// @dev Stand-in for Hedera's schedule service at 0x16b: records each scheduled call and runs it on request, the way
/// the network runs it at its second. Seconds can be marked full, and the next answer can be a failure code.
contract MockScheduleService {
    struct Call {
        address to;
        uint256 at;
        uint256 gas;
        bytes data;
    }

    Call[] public calls;
    mapping(uint256 => bool) public full;
    int64 public nextCode = 22;
    address public payer;

    function setFull(uint256 second, bool isFull) external {
        full[second] = isFull;
    }

    function setNextCode(int64 code) external {
        nextCode = code;
    }

    function hasScheduleCapacity(uint256 expirySecond, uint256) external view returns (bool) {
        return !full[expirySecond];
    }

    function scheduleCall(address to, uint256 expirySecond, uint256 gasLimit, uint64, bytes calldata callData)
        external
        returns (int64, address)
    {
        if (nextCode != 22) return (nextCode, address(0));
        payer = msg.sender;
        calls.push(Call(to, expirySecond, gasLimit, callData));
        return (22, address(uint160(0x5c4ed000 + calls.length)));
    }

    function count() external view returns (uint256) {
        return calls.length;
    }

    /// @dev Run scheduled call `i` now (the test warps to its second first). Returns whether it succeeded.
    function run(uint256 i) external returns (bool ok) {
        Call memory c = calls[i];
        (ok,) = c.to.call{gas: c.gas}(c.data);
    }
}

contract ScheduledSettlerTest is Base {
    address constant HSS = address(0x16b);
    uint256 constant SETTLE_GAS = 200_000;

    ChainlinkAtTimeSource link;
    MockFeed hbar;
    ScheduledSettler settler;
    MockScheduleService hss;
    address quoter = makeAddr("quoter");
    address stranger = makeAddr("stranger");

    function setUp() public override {
        super.setUp();
        hbar = new MockFeed();
        address[] memory feeds = new address[](1);
        feeds[0] = address(hbar);
        link = new ChainlinkAtTimeSource(address(book), feeds, GRACE, 25 hours);
        vm.startPrank(owner);
        book.setSource(address(link), true);
        // The Hedera book has no record hook (ENS records are a Sepolia thing), so settle fits in SETTLE_GAS.
        book.setRecordHook(IRecordHook(address(0)));
        vm.stopPrank();
        hbar.push(4_430_000, block.timestamp - 60); // $0.0443, a minute ago

        vm.etch(HSS, address(new MockScheduleService()).code);
        hss = MockScheduleService(HSS);
        hss.setNextCode(22); // etch copies code, not storage

        settler = new ScheduledSettler(IOddsBook(address(book)), owner, SETTLE_GAS);
        vm.prank(owner);
        settler.setArmer(quoter, true);
        vm.deal(address(settler), 100 ether);
    }

    /// @dev "HBAR above $0.0450 at the bell" with `stake` a side, taken in full.
    function hbarBet(uint256 stake) internal returns (uint256 betId, IOddsBook.Bet memory b) {
        bytes memory params = abi.encode(address(hbar), uint8(0), int256(450e14), int256(0));
        betId = takeAs(taker, post(input(address(link), params, stake, stake, 120)), stake);
        b = book.getBet(betId);
    }

    function test_arm_schedulesSettle_fiveSecondsAfterTheDeadline() public {
        (uint256 betId, IOddsBook.Bet memory b) = hbarBet(10 * USD);
        uint64 want = b.deadline + settler.DELAY();
        vm.expectEmit(address(settler));
        emit ScheduledSettler.BetArmed(betId, want, address(uint160(0x5c4ed001)));
        vm.prank(quoter);
        (uint64 at, address schedule) = settler.arm(betId);
        assertEq(at, want);
        assertEq(schedule, address(uint160(0x5c4ed001)));
        (uint64 storedAt, address storedSchedule) = settler.armed(betId);
        assertEq(storedAt, want);
        assertEq(storedSchedule, schedule);

        (address to, uint256 when, uint256 gas, bytes memory data) = hss.calls(0);
        assertEq(to, address(book));
        assertEq(when, want);
        assertEq(gas, SETTLE_GAS);
        assertEq(data, abi.encodeCall(IOddsBook.settle, (betId, "")));
        assertEq(hss.payer(), address(settler), "the settler pays for the schedule");
    }

    /// @dev The whole path with no server: arm, the bell, Hedera runs the call, the winner is paid.
    function test_theScheduledCall_paysTheWinner() public {
        (uint256 betId, IOddsBook.Bet memory b) = hbarBet(10 * USD);
        vm.prank(quoter);
        (uint64 at,) = settler.arm(betId);
        hbar.push(4_520_000, b.deadline - 30); // $0.0452 in force at the bell: above the line, the offerer wins

        vm.warp(at);
        uint256 before = usdc.balanceOf(offerer);
        assertTrue(hss.run(0), "the scheduled settle went through");
        IOddsBook.Bet memory after_ = book.getBet(betId);
        assertEq(uint8(after_.status), uint8(IOddsBook.BetStatus.Settled));
        assertEq(uint8(after_.outcome), uint8(Outcome.Yes));
        assertEq(usdc.balanceOf(offerer) - before, 19_800_000); // $20 pot less the 1% fee
    }

    /// @dev If the formula settled first (the call was late), the scheduled call fails harmlessly.
    function test_theScheduledCall_afterAManualSettle_changesNothing() public {
        (uint256 betId, IOddsBook.Bet memory b) = hbarBet(10 * USD);
        vm.prank(quoter);
        (uint64 at,) = settler.arm(betId);
        hbar.push(4_400_000, b.deadline - 30); // below: the taker wins
        vm.warp(at + 120);
        book.settle(betId, "");
        uint256 paid = usdc.balanceOf(taker);
        assertFalse(hss.run(0));
        assertEq(usdc.balanceOf(taker), paid);
    }

    function test_arm_skipsFullSeconds() public {
        (uint256 betId, IOddsBook.Bet memory b) = hbarBet(10 * USD);
        uint64 first = b.deadline + settler.DELAY();
        hss.setFull(first, true);
        hss.setFull(first + 1, true);
        vm.prank(quoter);
        (uint64 at,) = settler.arm(betId);
        assertEq(at, first + 2);
    }

    function test_arm_revertsWhenNoSecondIsFree() public {
        (uint256 betId, IOddsBook.Bet memory b) = hbarBet(10 * USD);
        uint64 first = b.deadline + settler.DELAY();
        for (uint64 i; i <= settler.SEARCH(); i++) {
            hss.setFull(first + i, true);
        }
        vm.prank(quoter);
        vm.expectRevert(ScheduledSettler.NoCapacity.selector);
        settler.arm(betId);
    }

    function test_arm_revertsOnAFailureCode() public {
        (uint256 betId,) = hbarBet(10 * USD);
        hss.setNextCode(7);
        vm.prank(quoter);
        vm.expectRevert(abi.encodeWithSelector(ScheduledSettler.ScheduleFailed.selector, int64(7)));
        settler.arm(betId);
        (uint64 at,) = settler.armed(betId);
        assertEq(at, 0);
    }

    function test_arm_onlyArmersOrTheOwner() public {
        (uint256 betId,) = hbarBet(10 * USD);
        vm.prank(stranger);
        vm.expectRevert(ScheduledSettler.NotArmer.selector);
        settler.arm(betId);
        vm.prank(owner);
        settler.arm(betId);
    }

    function test_arm_once() public {
        (uint256 betId,) = hbarBet(10 * USD);
        vm.prank(quoter);
        settler.arm(betId);
        vm.prank(quoter);
        vm.expectRevert(ScheduledSettler.AlreadyArmed.selector);
        settler.arm(betId);
        assertEq(hss.count(), 1);
    }

    function test_arm_notForBetsUnderOneDollar() public {
        (uint256 betId,) = hbarBet(USD / 2 - 1); // pot $0.999998
        vm.prank(quoter);
        vm.expectRevert(ScheduledSettler.PotTooSmall.selector);
        settler.arm(betId);
        (uint256 exactly,) = hbarBet(USD / 2); // pot exactly $1
        vm.prank(quoter);
        settler.arm(exactly);
    }

    function test_arm_notForUnknownOrSettledBets() public {
        vm.prank(quoter);
        vm.expectRevert(ScheduledSettler.BetNotLive.selector);
        settler.arm(999);

        (uint256 betId, IOddsBook.Bet memory b) = hbarBet(10 * USD);
        vm.warp(b.deadline + 1);
        book.settle(betId, "");
        vm.prank(quoter);
        vm.expectRevert(ScheduledSettler.BetNotLive.selector);
        settler.arm(betId);
    }

    function test_arm_notOnceTheDeadlineHasPassed() public {
        (uint256 betId, IOddsBook.Bet memory b) = hbarBet(10 * USD);
        vm.warp(b.deadline);
        vm.prank(quoter);
        vm.expectRevert(ScheduledSettler.DeadlinePassed.selector);
        settler.arm(betId);
    }

    function test_setArmer_andWithdraw_onlyTheOwner() public {
        vm.prank(stranger);
        vm.expectRevert();
        settler.setArmer(stranger, true);
        vm.prank(stranger);
        vm.expectRevert();
        settler.withdraw(payable(stranger), 1 ether);

        vm.prank(owner);
        settler.setArmer(quoter, false);
        assertFalse(settler.isArmer(quoter));

        uint256 before = owner.balance;
        vm.prank(owner);
        settler.withdraw(payable(owner), 1 ether);
        assertEq(owner.balance - before, 1 ether);
        assertEq(address(settler).balance, 99 ether);
    }

    function test_receivesHbar() public {
        vm.deal(stranger, 5 ether);
        vm.prank(stranger);
        (bool ok,) = address(settler).call{value: 5 ether}("");
        assertTrue(ok);
        assertEq(address(settler).balance, 105 ether);
    }
}
