// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPyth} from "@pythnetwork/pyth-sdk-solidity/IPyth.sol";
import {PythStructs} from "@pythnetwork/pyth-sdk-solidity/PythStructs.sol";

import {OddsBookV3} from "../src/OddsBookV3.sol";
import {IOddsBook} from "../src/interfaces/IOddsBook.sol";
import {IOddsBookV3} from "../src/interfaces/IOddsBookV3.sol";
import {Outcome} from "../src/interfaces/ISettlementSource.sol";
import {PythAtTimeSource} from "../src/sources/PythAtTimeSource.sol";
import {EnsRecordHook, IPriorRecords} from "../src/hooks/EnsRecordHook.sol";
import {MockUSDC, MockPythStrict, MockResolver} from "./mocks/Mocks.sol";

/// @notice OddsBook v3 money paths: take with a signature, replay, cancel, caps, allowance lines, fee, settle,
/// refund and the record write with its gas floor.
contract OddsBookV3Test is Test {
    bytes32 constant ETH = 0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace;
    uint64 constant GRACE = 600;
    /// As on mainnet (DeployMainnet): hook v3 writes both sides' records, a mark and a title.
    uint256 constant HOOK_GAS = 1_500_000;
    uint256 constant USD = 1e6;
    int256 constant WAD = 1e18;
    bytes constant WORKER_DNS = hex"0d6574682d636c6f7365732d3107636c6f73696e67056167656e74076f6464736465736b0365746800";

    MockUSDC usdc;
    MockPythStrict pyth;
    OddsBookV3 book;
    PythAtTimeSource atTime;
    EnsRecordHook hook;
    MockResolver resolver;

    address owner = makeAddr("owner");
    address treasury = makeAddr("treasury");
    address taker = makeAddr("taker");
    address taker2 = makeAddr("taker2");
    address desk = makeAddr("desk"); // bankroll
    address dept = makeAddr("dept"); // department
    address stranger = makeAddr("stranger");
    address person;
    uint256 personKey;
    address worker;
    uint256 workerKey;

    function setUp() public {
        vm.warp(1_790_000_000);
        (person, personKey) = makeAddrAndKey("person");
        (worker, workerKey) = makeAddrAndKey("worker");
        usdc = new MockUSDC();
        pyth = new MockPythStrict(1);
        // Mainnet launch settings: 2% fee, bets $2-$20.
        book = new OddsBookV3(IERC20(address(usdc)), owner, treasury, 200, 2 * USD, 20 * USD, HOOK_GAS, 0);
        atTime = new PythAtTimeSource(IPyth(address(pyth)), address(book), GRACE);
        hook = new EnsRecordHook(address(book), address(0), IPriorRecords(address(0)), owner);
        resolver = new MockResolver();
        resolver.allow(address(hook), true);

        vm.startPrank(owner);
        book.setSource(address(atTime), true);
        book.setRecordHook(hook);
        hook.link(worker, address(resolver), WORKER_DNS);
        hook.link(person, address(resolver), WORKER_DNS);
        vm.stopPrank();
        atTime.fund{value: 1 ether}();

        address[7] memory people = [person, worker, taker, taker2, desk, dept, stranger];
        for (uint256 i; i < people.length; i++) {
            usdc.mint(people[i], 1_000 * USD);
            vm.prank(people[i]);
            usdc.approve(address(book), type(uint256).max);
        }
    }

    // ------------------------------------------------------------- helpers

    function aboveParams(int256 dollars) internal pure returns (bytes memory) {
        return abi.encode(ETH, uint8(0), dollars * WAD, int256(0));
    }

    function offerBy(address who, uint256 o, uint256 t) internal view returns (IOddsBookV3.SignedOffer memory) {
        return IOddsBookV3.SignedOffer({
            offerer: who,
            funder: who,
            source: address(atTime),
            params: aboveParams(1400),
            offererStake: o,
            takerStake: t,
            expiresAt: uint64(block.timestamp + 300),
            deadline: 0,
            duration: 120,
            challengeTo: address(0),
            exclusiveUntil: 0,
            title: bytes32(0),
            nonce: 0
        });
    }

    function sign(IOddsBookV3.SignedOffer memory o, uint256 key) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, book.hashOffer(o));
        return abi.encodePacked(r, s, v);
    }

    function takeAs(address who, IOddsBookV3.SignedOffer memory o, bytes memory sig, uint256 amount)
        internal
        returns (uint256 betId)
    {
        vm.prank(who);
        betId = book.take(o, sig, amount);
    }

    function upd(int256 priceUsd8, uint64 t) internal pure returns (bytes memory) {
        PythStructs.PriceFeed memory f;
        f.id = ETH;
        f.price = PythStructs.Price(int64(priceUsd8), 1, -8, t);
        f.emaPrice = f.price;
        return abi.encode(f, t - 1);
    }

    function endProof(int256 dollars, uint64 t) internal pure returns (bytes memory) {
        bytes[] memory none;
        bytes[] memory end = new bytes[](1);
        end[0] = upd(dollars * 1e8, t);
        return abi.encode(none, end);
    }

    function settleAt(uint256 betId, int256 dollars) internal {
        IOddsBook.Bet memory b = book.getBet(betId);
        vm.warp(b.deadline + 1);
        book.settle(betId, aboveParams(1400), endProof(dollars, b.deadline));
    }

    /// @dev desk -> dept -> worker, and a worker offer funded by the desk.
    function lines(uint256 deptAllowance, uint256 workerAllowance, uint256 deptLossLimit) internal {
        vm.prank(desk);
        book.setLine(dept, deptAllowance, deptLossLimit);
        vm.prank(dept);
        book.setLine(worker, workerAllowance, 0);
    }

    function workerOffer(uint256 o, uint256 t) internal view returns (IOddsBookV3.SignedOffer memory w) {
        w = offerBy(worker, o, t);
        w.funder = desk;
    }

    // ------------------------------------------------------- take with signature

    function test_takeWithSignatureMovesBothStakes() public {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 8 * USD, 2 * USD);
        bytes memory sig = sign(o, personKey);
        bytes32 h = book.hashOffer(o);

        vm.expectEmit(address(book));
        emit IOddsBookV3.OfferOpened(1, h, person, o);
        uint256 betId = takeAs(taker, o, sig, 2 * USD);

        IOddsBook.Bet memory b = book.getBet(betId);
        assertEq(b.offerer, person);
        assertEq(b.taker, taker);
        assertEq(b.offererStake, 8 * USD);
        assertEq(b.takerStake, 2 * USD);
        assertEq(b.feeBps, 200);
        assertEq(usdc.balanceOf(address(book)), 10 * USD);
        assertEq(usdc.balanceOf(person), 992 * USD);
        assertEq(usdc.balanceOf(taker), 998 * USD);
        IOddsBookV3.OfferState memory st = book.offerState(h);
        assertEq(st.offerId, 1);
        assertEq(st.takerFilled, 2 * USD);
        assertEq(book.offerInfo(1).paramsHash, keccak256(o.params));
    }

    function test_untakenOfferTouchesNothing() public view {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 8 * USD, 2 * USD);
        assertEq(book.offerState(book.hashOffer(o)).offerId, 0);
        assertEq(book.nextOfferId(), 1);
    }

    function test_badSignatureReverts() public {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 8 * USD, 2 * USD);
        bytes memory sig = sign(o, workerKey); // signed by someone else
        vm.prank(taker);
        vm.expectRevert(OddsBookV3.BadSignature.selector);
        book.take(o, sig, 2 * USD);
    }

    function test_tamperedOfferReverts() public {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 2 * USD, 2 * USD);
        bytes memory sig = sign(o, personKey);
        o.takerStake = 4 * USD; // a better price than the one signed
        vm.prank(taker);
        vm.expectRevert(OddsBookV3.BadSignature.selector);
        book.take(o, sig, 4 * USD);
    }

    function test_signatureForAnotherBookReverts() public {
        OddsBookV3 other = new OddsBookV3(IERC20(address(usdc)), owner, treasury, 200, 2 * USD, 20 * USD, HOOK_GAS, 0);
        vm.prank(owner);
        other.setSource(address(atTime), true);
        IOddsBookV3.SignedOffer memory o = offerBy(person, 2 * USD, 2 * USD);
        bytes memory sig = sign(o, personKey); // for `book`
        vm.prank(taker);
        vm.expectRevert(OddsBookV3.BadSignature.selector);
        other.take(o, sig, 2 * USD);
    }

    // ------------------------------------------------------------------- replay

    function test_replayAfterFullFillReverts() public {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 2 * USD, 2 * USD);
        bytes memory sig = sign(o, personKey);
        takeAs(taker, o, sig, 2 * USD);
        vm.prank(taker2);
        vm.expectRevert(OddsBookV3.BadAmount.selector);
        book.take(o, sig, 2 * USD);
    }

    function test_partialFillsNeverExceedSignedTotals() public {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 10 * USD, 7 * USD); // odd ratio
        bytes memory sig = sign(o, personKey);
        uint256 a = takeAs(taker, o, sig, 3 * USD);
        uint256 b = takeAs(taker2, o, sig, 4 * USD); // the rest
        assertEq(book.getBet(a).offererStake, (3 * USD * 10 * USD) / (7 * USD));
        assertEq(book.getBet(a).offererStake + book.getBet(b).offererStake, 10 * USD);
        assertEq(book.offerState(book.hashOffer(o)).offerId, 1); // one id across takes
        assertEq(book.getBet(b).offerId, 1);
        vm.prank(taker);
        vm.expectRevert(OddsBookV3.BadAmount.selector);
        book.take(o, sig, 2 * USD);
    }

    function test_selfTakeReverts() public {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 2 * USD, 2 * USD);
        bytes memory sig = sign(o, personKey);
        vm.prank(person);
        vm.expectRevert(OddsBookV3.SelfTake.selector);
        book.take(o, sig, 2 * USD);
    }

    function test_expiredReverts() public {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 2 * USD, 2 * USD);
        bytes memory sig = sign(o, personKey);
        vm.warp(o.expiresAt + 1);
        vm.prank(taker);
        vm.expectRevert(OddsBookV3.OfferExpiredErr.selector);
        book.take(o, sig, 2 * USD);
    }

    function test_directedOfferOnlyForTargetUntilWindowCloses() public {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 2 * USD, 2 * USD);
        o.challengeTo = taker;
        o.exclusiveUntil = uint64(block.timestamp + 60);
        bytes memory sig = sign(o, personKey);
        vm.prank(taker2);
        vm.expectRevert(OddsBookV3.NotChallenged.selector);
        book.take(o, sig, 2 * USD);
        vm.warp(block.timestamp + 61);
        takeAs(taker2, o, sig, 2 * USD);
    }

    function test_sourceMustBeAllowed() public {
        vm.prank(owner);
        book.setSource(address(atTime), false);
        IOddsBookV3.SignedOffer memory o = offerBy(person, 2 * USD, 2 * USD);
        bytes memory sig = sign(o, personKey);
        vm.prank(taker);
        vm.expectRevert(OddsBookV3.SourceNotAllowed.selector);
        book.take(o, sig, 2 * USD);
    }

    function test_pausedBlocksTakes() public {
        vm.prank(owner);
        book.setPaused(true);
        IOddsBookV3.SignedOffer memory o = offerBy(person, 2 * USD, 2 * USD);
        bytes memory sig = sign(o, personKey);
        vm.prank(taker);
        vm.expectRevert(OddsBookV3.Paused.selector);
        book.take(o, sig, 2 * USD);
    }

    // ------------------------------------------------------------------- cancel

    function test_cancelVoidsOffer() public {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 4 * USD, 4 * USD);
        bytes memory sig = sign(o, personKey);
        takeAs(taker, o, sig, 2 * USD); // half taken
        vm.prank(stranger);
        vm.expectRevert(OddsBookV3.NotOfferer.selector);
        book.cancel(o);
        vm.prank(person);
        book.cancel(o);
        vm.prank(taker2);
        vm.expectRevert(OddsBookV3.OfferCancelled.selector);
        book.take(o, sig, 2 * USD);
    }

    function test_cancelUpToVoidsLowerNonces() public {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 2 * USD, 2 * USD);
        o.nonce = 4;
        bytes memory sig = sign(o, personKey);
        vm.prank(person);
        book.cancelUpTo(5);
        vm.prank(taker);
        vm.expectRevert(OddsBookV3.OfferCancelled.selector);
        book.take(o, sig, 2 * USD);

        o.nonce = 5; // at the new floor: still good
        takeAs(taker, o, sign(o, personKey), 2 * USD);

        vm.prank(person);
        vm.expectRevert(OddsBookV3.NonceUsed.selector);
        book.cancelUpTo(5);
    }

    // --------------------------------------------------------------------- caps

    function test_minAndMaxBet() public {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 20 * USD, 21 * USD);
        bytes memory sig = sign(o, personKey);
        vm.startPrank(taker);
        vm.expectRevert(OddsBookV3.BetTooSmall.selector);
        book.take(o, sig, 2 * USD - 1);
        vm.expectRevert(OddsBookV3.BetTooLarge.selector);
        book.take(o, sig, 21 * USD); // taker side over $20
        vm.stopPrank();
        uint256 betId = takeAs(taker, o, sig, 20 * USD);
        assertEq(book.getBet(betId).takerStake, 20 * USD);
        // The last $1 is below the minimum, but it finishes the offer, so it may be taken.
        takeAs(taker2, o, sig, USD);
    }

    function test_offererSideOverMaxReverts() public {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 50 * USD, 5 * USD); // long shot: $5 to win $50
        bytes memory sig = sign(o, personKey);
        vm.prank(taker);
        vm.expectRevert(OddsBookV3.BetTooLarge.selector);
        book.take(o, sig, 5 * USD);
        takeAs(taker, o, sig, 2 * USD); // $2 against $20 fits
    }

    function test_sideBetLimits() public {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 2 * USD, 2 * USD);
        uint256 betId = takeAs(taker, o, sign(o, personKey), 2 * USD);
        vm.startPrank(stranger);
        vm.expectRevert(OddsBookV3.BetTooSmall.selector);
        book.sideBet(betId, true, USD);
        vm.expectRevert(OddsBookV3.BetTooLarge.selector);
        book.sideBet(betId, true, 21 * USD);
        book.sideBet(betId, true, 2 * USD);
        vm.stopPrank();
    }

    function test_ownerLimits() public {
        vm.startPrank(owner);
        vm.expectRevert(OddsBookV3.BadAmount.selector);
        book.setLimits(5 * USD, 4 * USD);
        book.setLimits(USD, 50 * USD);
        vm.stopPrank();
        assertEq(book.maxBet(), 50 * USD);
        vm.prank(stranger);
        vm.expectRevert();
        book.setLimits(USD, 1_000 * USD);
    }

    // ------------------------------------------------------------- fee & settle

    function test_offererWinsPaysFeeAndWritesRecord() public {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 10 * USD, 10 * USD);
        uint256 betId = takeAs(taker, o, sign(o, personKey), 10 * USD);
        vm.expectEmit(address(book));
        emit IOddsBookV3.RecordWritten(betId, person);
        settleAt(betId, 1401);
        // pot $20, 2% fee = $0.40
        assertEq(usdc.balanceOf(treasury), 400_000);
        assertEq(usdc.balanceOf(person), 1_000 * USD + 10 * USD - 400_000);
        assertEq(usdc.balanceOf(taker), 990 * USD);
        assertEq(usdc.balanceOf(address(book)), 0);
        assertEq(resolver.text(WORKER_DNS, "odds-record"), "v1 bets=1 won=1 lost=0 net=+9.60");
    }

    /// @notice Hook v3 (D84): the taker's record is written too, mirroring the offerer's.
    function test_bothSidesRecordsWritten() public {
        bytes memory takerDns = hex"0574616b6572086f6464736465736b0365746800"; // taker.oddsdesk.eth
        vm.prank(owner);
        hook.link(taker, address(resolver), takerDns);
        IOddsBookV3.SignedOffer memory o = offerBy(person, 8 * USD, 2 * USD);
        uint256 betId = takeAs(taker, o, sign(o, personKey), 2 * USD);
        settleAt(betId, 1399); // the taker wins $8 less the $0.20 fee
        assertEq(resolver.text(takerDns, "odds-record"), "v1 bets=1 won=1 lost=0 net=+7.80");
        assertEq(resolver.text(WORKER_DNS, "odds-record"), "v1 bets=1 won=0 lost=1 net=-8.00");
    }

    function test_takerWins() public {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 8 * USD, 2 * USD);
        uint256 betId = takeAs(taker, o, sign(o, personKey), 2 * USD);
        settleAt(betId, 1399);
        assertEq(usdc.balanceOf(taker), 998 * USD + 10 * USD - 200_000);
        assertEq(usdc.balanceOf(person), 992 * USD);
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.No));
    }

    function test_refundReturnsBothStakes() public {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 8 * USD, 2 * USD);
        uint256 betId = takeAs(taker, o, sign(o, personKey), 2 * USD);
        settleAt(betId, 1400); // exactly at the level: a draw refunds
        assertEq(usdc.balanceOf(person), 1_000 * USD);
        assertEq(usdc.balanceOf(taker), 1_000 * USD);
        assertEq(usdc.balanceOf(treasury), 0);
        assertEq(uint8(book.getBet(betId).status), uint8(IOddsBook.BetStatus.Refunded));
    }

    function test_settleNeedsTheSignedParams() public {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 2 * USD, 2 * USD);
        uint256 betId = takeAs(taker, o, sign(o, personKey), 2 * USD);
        IOddsBook.Bet memory b = book.getBet(betId);
        vm.warp(b.deadline + 1);
        vm.expectRevert(OddsBookV3.BadParams.selector);
        book.settle(betId, aboveParams(1300), endProof(1401, b.deadline));
        book.settle(betId, aboveParams(1400), endProof(1401, b.deadline));
        vm.expectRevert(OddsBookV3.BetNotLive.selector);
        book.settle(betId, aboveParams(1400), endProof(1401, b.deadline));
    }

    /// @notice With the gas floor, the smallest gas limit at which `settle` succeeds already writes the record.
    function test_gasFloor_minimumGasThatSucceedsAlsoWrites() public {
        resolver.setBurn(250_000);
        IOddsBookV3.SignedOffer memory o = offerBy(person, 2 * USD, 2 * USD);
        uint256 betId = takeAs(taker, o, sign(o, personKey), 2 * USD);
        IOddsBook.Bet memory b = book.getBet(betId);
        vm.warp(b.deadline + 1);
        bytes memory call = abi.encodeCall(OddsBookV3.settle, (betId, aboveParams(1400), endProof(1401, b.deadline)));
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
        uint256 snap2 = vm.snapshotState();
        (bool ok1,) = address(book).call{gas: hi}(call);
        assertTrue(ok1);
        assertEq(resolver.text(WORKER_DNS, "odds-record"), "v1 bets=1 won=1 lost=0 net=+1.92");
        vm.revertToState(snap2);
        (bool ok2, bytes memory ret) = address(book).call{gas: hi - 1}(call);
        assertFalse(ok2);
        if (ret.length >= 4) assertEq(bytes4(ret), OddsBookV3.HookGasTooLow.selector);
        emit log_named_uint("v3 settle min gas with a 250k-gas resolver write", hi);
    }

    function test_blockedWinnerGetsClaimable() public {
        IOddsBookV3.SignedOffer memory o = offerBy(person, 2 * USD, 2 * USD);
        uint256 betId = takeAs(taker, o, sign(o, personKey), 2 * USD);
        usdc.setBlocked(taker, true);
        settleAt(betId, 1399);
        assertEq(book.claimable(taker), 4 * USD - 80_000);
        usdc.setBlocked(taker, false);
        vm.prank(taker);
        book.claim();
        assertEq(usdc.balanceOf(taker), 1_002 * USD - 80_000);
    }

    // -------------------------------------------------------- allowance lines

    function test_workerOfferDrawsFromDeskBankroll() public {
        lines(15 * USD, 10 * USD, 0);
        IOddsBookV3.SignedOffer memory o = workerOffer(5 * USD, 5 * USD);
        uint256 betId = takeAs(taker, o, sign(o, workerKey), 5 * USD);
        assertEq(usdc.balanceOf(desk), 995 * USD);
        assertEq(usdc.balanceOf(worker), 1_000 * USD); // the worker's own wallet is untouched
        assertEq(book.lineOf(worker).atRisk, 5 * USD);
        assertEq(book.lineOf(dept).atRisk, 5 * USD);

        settleAt(betId, 1401); // the worker wins: the bankroll is paid, the worker's name gets the record
        assertEq(usdc.balanceOf(desk), 995 * USD + 10 * USD - 200_000);
        assertEq(book.lineOf(worker).atRisk, 0);
        assertEq(book.lineOf(dept).atRisk, 0);
        assertEq(resolver.text(WORKER_DNS, "odds-record"), "v1 bets=1 won=1 lost=0 net=+4.80");
    }

    function test_workerAllowanceCaps() public {
        lines(50 * USD, 6 * USD, 0);
        IOddsBookV3.SignedOffer memory o = workerOffer(12 * USD, 12 * USD);
        bytes memory sig = sign(o, workerKey);
        takeAs(taker, o, sig, 5 * USD);
        vm.prank(taker2);
        vm.expectRevert(abi.encodeWithSelector(OddsBookV3.OverAllowance.selector, worker));
        book.take(o, sig, 2 * USD); // 5 + 2 > 6
    }

    function test_departmentAllowanceCapsAllItsWorkers() public {
        lines(6 * USD, 20 * USD, 0);
        IOddsBookV3.SignedOffer memory o = workerOffer(12 * USD, 12 * USD);
        bytes memory sig = sign(o, workerKey);
        takeAs(taker, o, sig, 5 * USD);
        vm.prank(taker2);
        vm.expectRevert(abi.encodeWithSelector(OddsBookV3.OverAllowance.selector, dept));
        book.take(o, sig, 2 * USD);
    }

    function test_funderMustBeOnTheLine() public {
        lines(50 * USD, 20 * USD, 0);
        IOddsBookV3.SignedOffer memory o = workerOffer(2 * USD, 2 * USD);
        o.funder = stranger; // approved the book, but never opened a line
        bytes memory sig = sign(o, workerKey);
        vm.prank(taker);
        vm.expectRevert(OddsBookV3.NotFunded.selector);
        book.take(o, sig, 2 * USD);

        IOddsBookV3.SignedOffer memory p = offerBy(person, 2 * USD, 2 * USD);
        p.funder = desk; // a person with no line can't spend the bankroll
        bytes memory sig2 = sign(p, personKey);
        vm.prank(taker);
        vm.expectRevert(OddsBookV3.NotFunded.selector);
        book.take(p, sig2, 2 * USD);
    }

    function test_funderCantTakeItsOwnWorker() public {
        lines(50 * USD, 20 * USD, 0);
        IOddsBookV3.SignedOffer memory o = workerOffer(2 * USD, 2 * USD);
        bytes memory sig = sign(o, workerKey);
        vm.prank(desk);
        vm.expectRevert(OddsBookV3.SelfTake.selector);
        book.take(o, sig, 2 * USD);
    }

    function test_linesBelongToTheirParent() public {
        lines(50 * USD, 20 * USD, 0);
        vm.prank(stranger);
        vm.expectRevert(OddsBookV3.NotParent.selector);
        book.setLine(worker, 1_000 * USD, 0);
        vm.prank(worker);
        vm.expectRevert(OddsBookV3.BadLine.selector);
        book.setLine(desk, 1, 0); // desk sits above the worker: a loop
        vm.prank(stranger);
        vm.expectRevert(OddsBookV3.NotParent.selector);
        book.removeLine(worker);
    }

    function test_busyLineCantBeRemoved() public {
        lines(50 * USD, 20 * USD, 0);
        IOddsBookV3.SignedOffer memory o = workerOffer(2 * USD, 2 * USD);
        uint256 betId = takeAs(taker, o, sign(o, workerKey), 2 * USD);
        vm.prank(dept);
        vm.expectRevert(OddsBookV3.LineBusy.selector);
        book.removeLine(worker);
        settleAt(betId, 1399);
        vm.prank(dept);
        book.removeLine(worker);
        assertEq(book.lineOf(worker).parent, address(0));
    }

    function test_departmentPausesAtDailyLossLimit() public {
        lines(100 * USD, 100 * USD, 9 * USD); // dept stops after losing $9 in a day
        for (uint256 i; i < 2; i++) {
            IOddsBookV3.SignedOffer memory o = workerOffer(5 * USD, 5 * USD);
            o.nonce = i;
            uint256 betId = takeAs(taker, o, sign(o, workerKey), 5 * USD);
            if (i == 1) {
                vm.expectEmit(address(book));
                emit IOddsBookV3.LinePaused(dept, uint32((block.timestamp + 200) / 1 days), int96(int256(10 * USD)));
            }
            settleAt(betId, 1399); // the worker loses $5
        }
        assertTrue(book.linePaused(dept));
        assertEq(book.lineOf(dept).lossToday, int96(int256(10 * USD)));

        IOddsBookV3.SignedOffer memory n = workerOffer(5 * USD, 5 * USD);
        n.nonce = 9;
        n.expiresAt = uint64(block.timestamp + 2 days);
        bytes memory sig = sign(n, workerKey);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(OddsBookV3.LineIsPaused.selector, dept));
        book.take(n, sig, 5 * USD);

        vm.warp(block.timestamp + 1 days); // a new UTC day
        assertFalse(book.linePaused(dept));
        takeAs(taker, n, sig, 5 * USD);
    }

    function test_winsOffsetDailyLoss() public {
        lines(100 * USD, 100 * USD, 9 * USD);
        IOddsBookV3.SignedOffer memory a = workerOffer(5 * USD, 5 * USD);
        settleAt(takeAs(taker, a, sign(a, workerKey), 5 * USD), 1401); // +4.80
        IOddsBookV3.SignedOffer memory b = workerOffer(5 * USD, 5 * USD);
        b.nonce = 1;
        settleAt(takeAs(taker, b, sign(b, workerKey), 5 * USD), 1399); // -5
        IOddsBookV3.SignedOffer memory c = workerOffer(5 * USD, 5 * USD);
        c.nonce = 2;
        settleAt(takeAs(taker, c, sign(c, workerKey), 5 * USD), 1399); // -5: net loss 5.20 < 9
        assertFalse(book.linePaused(dept));
        assertEq(book.lineOf(dept).lossToday, int96(int256(10 * USD - 4_800_000)));
    }

    function test_refundReleasesLineWithoutLoss() public {
        lines(100 * USD, 100 * USD, 9 * USD);
        IOddsBookV3.SignedOffer memory o = workerOffer(5 * USD, 5 * USD);
        uint256 betId = takeAs(taker, o, sign(o, workerKey), 5 * USD);
        settleAt(betId, 1400);
        assertEq(usdc.balanceOf(desk), 1_000 * USD);
        assertEq(book.lineOf(dept).atRisk, 0);
        assertEq(book.lineOf(dept).lossToday, 0);
    }

    // ---------------------------------------------------------------- fuzz

    /// @notice Any sequence of partial takes moves exactly the signed totals and no more.
    function testFuzz_partialTakesConserveStakes(uint96 oStake, uint96 tStake, uint96 first) public {
        oStake = uint96(bound(oStake, 2 * USD, 20 * USD));
        tStake = uint96(bound(tStake, 4 * USD, 20 * USD));
        first = uint96(bound(first, 2 * USD, tStake - 2 * USD));
        IOddsBookV3.SignedOffer memory o = offerBy(person, oStake, tStake);
        bytes memory sig = sign(o, personKey);
        uint256 a = takeAs(taker, o, sig, first);
        uint256 b = takeAs(taker2, o, sig, tStake - first);
        assertEq(uint256(book.getBet(a).offererStake) + book.getBet(b).offererStake, oStake);
        assertEq(usdc.balanceOf(address(book)), uint256(oStake) + tStake);
    }
}

/// @notice A fixed offer, domain and hash that test/signed-offer.test.ts recomputes in TypeScript.
contract OddsBookV3HashVector is Test {
    function test_hashVector() public {
        vm.chainId(1);
        OddsBookV3 book = new OddsBookV3(IERC20(address(0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48)), address(1), address(1), 200, 2e6, 20e6, 1_500_000, 0);
        IOddsBookV3.SignedOffer memory o = IOddsBookV3.SignedOffer({
            offerer: address(0x1111111111111111111111111111111111111111),
            funder: address(0x2222222222222222222222222222222222222222),
            source: address(0x3333333333333333333333333333333333333333),
            params: hex"ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace00",
            offererStake: 8e6,
            takerStake: 2e6,
            expiresAt: 1_790_000_300,
            deadline: 0,
            duration: 3600,
            challengeTo: address(0),
            exclusiveUntil: 0,
            title: bytes32(0),
            nonce: 7
        });
        emit log_named_address("book", address(book));
        assertEq(address(book), 0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f);
        assertEq(book.hashOffer(o), 0x225fd29ecf44f0b09d6d678acf7d755407e902ef54efacb9a648b81dc97b6a4a);
    }
}
