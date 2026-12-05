// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Vm} from "forge-std/Vm.sol";

import {Base} from "./Base.t.sol";
import {OddsBook} from "../src/OddsBook.sol";
import {IOddsBook} from "../src/interfaces/IOddsBook.sol";
import {Outcome} from "../src/interfaces/ISettlementSource.sol";
import {PythSourceBase} from "../src/sources/PythSourceBase.sol";
import {PythTouchSource} from "../src/sources/PythTouchSource.sol";

contract OddsBookTest is Base {
    // ---------------------------------------------------------------- offers

    function test_postOffer_escrowsAndEmits() public {
        IOddsBook.OfferInput memory i = input(address(atTime), aboveParams(1400), 7 * USD, 3 * USD, 120);
        vm.expectEmit(address(book));
        emit IOddsBook.OfferPosted(
            1, offerer, address(atTime), i.params, 7 * USD, 3 * USD, i.expiresAt, 0, 120, address(0)
        );
        uint256 id = post(i);
        assertEq(id, 1);
        assertEq(usdc.balanceOf(address(book)), 7 * USD);
        IOddsBook.Offer memory o = book.getOffer(id);
        assertEq(o.offerer, offerer);
        assertEq(o.offererRemaining, 7 * USD);
        assertEq(o.takerRemaining, 3 * USD);
        assertTrue(o.open);
    }

    function test_postOffer_rejectsBadInput() public {
        IOddsBook.OfferInput memory i = input(address(atTime), aboveParams(1400), USD, USD, 120);
        i.source = address(0xdead);
        vm.prank(offerer);
        vm.expectRevert(OddsBook.SourceNotAllowed.selector);
        book.postOffer(i);

        i = input(address(atTime), abi.encode(ETH, uint8(9), WAD, int256(0)), USD, USD, 120);
        vm.prank(offerer);
        vm.expectRevert(PythSourceBase.BadParams.selector);
        book.postOffer(i);

        i = input(address(atTime), aboveParams(1400), USD, USD, 0);
        vm.prank(offerer);
        vm.expectRevert(OddsBook.BadTimes.selector);
        book.postOffer(i);

        i = input(address(atTime), aboveParams(1400), USD, USD, 120);
        i.deadline = i.expiresAt + 15; // a last-second take would start at the deadline
        vm.prank(offerer);
        vm.expectRevert(OddsBook.BadTimes.selector);
        book.postOffer(i);
    }

    function test_take_full() public {
        uint256 offerId = post(input(address(atTime), aboveParams(1400), 7 * USD, 3 * USD, 120));
        uint64 t0 = uint64(block.timestamp);
        vm.expectEmit(address(book));
        emit IOddsBook.OfferTaken(offerId, 1, taker, 7 * USD, 3 * USD, t0 + 15, t0 + 135, t0 + 75);
        uint256 betId = takeAs(taker, offerId, 3 * USD);
        IOddsBook.Bet memory b = book.getBet(betId);
        assertEq(b.offerer, offerer);
        assertEq(b.taker, taker);
        assertEq(b.offererStake, 7 * USD);
        assertEq(b.takerStake, 3 * USD);
        assertEq(b.startAt, t0 + 15);
        assertEq(b.deadline, t0 + 135);
        assertEq(b.sideCloseAt, t0 + 75);
        assertEq(b.feeBps, 100);
        assertEq(uint8(b.status), uint8(IOddsBook.BetStatus.Live));
        assertFalse(book.getOffer(offerId).open);
        assertEq(usdc.balanceOf(address(book)), 10 * USD);
    }

    function test_take_absoluteDeadline() public {
        IOddsBook.OfferInput memory i = input(address(atTime), aboveParams(1400), USD, USD, 0);
        i.deadline = uint64(block.timestamp + 1000);
        uint256 betId = takeAs(taker, post(i), USD);
        IOddsBook.Bet memory b = book.getBet(betId);
        assertEq(b.deadline, i.deadline);
        assertEq(b.sideCloseAt, b.startAt + (i.deadline - b.startAt) / 2);
    }

    function test_partialFill_roundsForOffererAndLeavesNoDust() public {
        uint256 offerId = post(input(address(atTime), aboveParams(1400), 10 * USD, 3 * USD, 120));
        uint256 b1 = takeAs(taker, offerId, USD); // floor(1*10/3) = 3.333333
        uint256 b2 = takeAs(taker2, offerId, USD); // floor(1*6.666667/2) = 3.333333
        assertTrue(book.getOffer(offerId).open);
        uint256 b3 = takeAs(alice, offerId, USD); // last fill takes all 3.333334 left
        assertEq(book.getBet(b1).offererStake, 3_333_333);
        assertEq(book.getBet(b2).offererStake, 3_333_333);
        assertEq(book.getBet(b3).offererStake, 3_333_334);
        IOddsBook.Offer memory o = book.getOffer(offerId);
        assertEq(o.offererRemaining, 0);
        assertEq(o.takerRemaining, 0);
        assertFalse(o.open);

        vm.expectRevert(OddsBook.OfferClosed.selector);
        takeAs(bob, offerId, USD);
    }

    function test_partialFill_thenCancelReturnsRest() public {
        uint256 offerId = post(input(address(atTime), aboveParams(1400), 30 * USD, 70 * USD, 120));
        takeAs(taker, offerId, 35 * USD);
        uint256 before = usdc.balanceOf(offerer);
        vm.prank(offerer);
        book.cancelOffer(offerId);
        assertEq(usdc.balanceOf(offerer) - before, 15 * USD);
        assertEq(usdc.balanceOf(address(book)), 50 * USD);
    }

    function test_take_rejects() public {
        uint256 offerId = post(input(address(atTime), aboveParams(1400), 2 * USD, 2 * USD, 120));
        vm.expectRevert(OddsBook.BadAmount.selector);
        takeAs(taker, offerId, 3 * USD);
        vm.expectRevert(OddsBook.BadAmount.selector);
        takeAs(taker, offerId, 0);
        vm.expectRevert(OddsBook.SelfTake.selector);
        takeAs(offerer, offerId, USD);
        vm.warp(block.timestamp + 301);
        vm.expectRevert(OddsBook.OfferExpiredErr.selector);
        takeAs(taker, offerId, USD);
    }

    function test_challengeOnlyTake() public {
        IOddsBook.OfferInput memory i = input(address(atTime), aboveParams(1400), USD, USD, 120);
        i.challengeTo = taker2;
        uint256 offerId = post(i);
        vm.expectRevert(OddsBook.NotChallenged.selector);
        takeAs(taker, offerId, USD);
        takeAs(taker2, offerId, USD);
    }

    function test_cancel() public {
        uint256 offerId = post(input(address(atTime), aboveParams(1400), 5 * USD, 5 * USD, 120));
        vm.expectRevert(OddsBook.NotOfferer.selector);
        vm.prank(taker);
        book.cancelOffer(offerId);

        vm.expectEmit(address(book));
        emit IOddsBook.OfferCancelled(offerId, 5 * USD);
        vm.prank(offerer);
        book.cancelOffer(offerId);
        assertEq(usdc.balanceOf(offerer), 1_000 * USD);
        assertEq(usdc.balanceOf(address(book)), 0);

        vm.expectRevert(OddsBook.OfferClosed.selector);
        vm.prank(offerer);
        book.cancelOffer(offerId);
    }

    function test_expire_byAnyoneAfterExpiry() public {
        uint256 offerId = post(input(address(atTime), aboveParams(1400), 5 * USD, 5 * USD, 120));
        vm.expectRevert(OddsBook.OfferNotExpired.selector);
        book.expireOffer(offerId);
        vm.warp(block.timestamp + 301);
        vm.expectEmit(address(book));
        emit IOddsBook.OfferExpired(offerId, 5 * USD);
        vm.prank(carol);
        book.expireOffer(offerId);
        assertEq(usdc.balanceOf(offerer), 1_000 * USD);
        vm.expectRevert(OddsBook.OfferClosed.selector);
        book.expireOffer(offerId);
    }

    function test_replace_movesOnlyTheDifference() public {
        uint256 offerId = post(input(address(atTime), aboveParams(1400), 5 * USD, 5 * USD, 120));
        vm.prank(offerer);
        uint256 id2 = book.replaceOffer(offerId, input(address(atTime), aboveParams(1410), 8 * USD, 4 * USD, 120));
        assertEq(usdc.balanceOf(address(book)), 8 * USD);
        assertFalse(book.getOffer(offerId).open);
        assertEq(book.getOffer(id2).offererRemaining, 8 * USD);

        vm.prank(offerer);
        uint256 id3 = book.replaceOffer(id2, input(address(atTime), aboveParams(1420), 2 * USD, 4 * USD, 120));
        assertEq(usdc.balanceOf(address(book)), 2 * USD);
        assertEq(usdc.balanceOf(offerer), 998 * USD);
        assertEq(id3, 3);
    }

    // ------------------------------------------------------------- side bets

    function test_sideBets_bothSides_winnersShareLosingPoolMinusFee() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 5 * USD);
        vm.prank(alice);
        book.sideBet(betId, true, 30 * USD);
        vm.prank(bob);
        book.sideBet(betId, true, 10 * USD);
        vm.prank(carol);
        book.sideBet(betId, false, 20 * USD);

        vm.warp(b.deadline + 1);
        book.settle(betId, endProof(usd8(1401), b.deadline)); // Yes
        // Losing pool 20, fee 1% = 0.2 to treasury; winners share 40 + 19.8 = 59.8 in a 30:10 ratio.
        uint256 a0 = usdc.balanceOf(alice);
        vm.prank(alice);
        book.claimSide(betId);
        assertEq(usdc.balanceOf(alice) - a0, 44_850_000);
        uint256 b0 = usdc.balanceOf(bob);
        vm.prank(bob);
        book.claimSide(betId);
        assertEq(usdc.balanceOf(bob) - b0, 14_950_000);

        vm.prank(carol);
        vm.expectRevert(OddsBook.NothingToClaim.selector);
        book.claimSide(betId);
        assertEq(book.getBet(betId).sideLeft, 0);
        assertEq(usdc.balanceOf(address(book)), 0);
    }

    function test_sideBets_lastClaimerGetsExactRemainder() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 5 * USD);
        vm.prank(alice);
        book.sideBet(betId, true, 1);
        vm.prank(bob);
        book.sideBet(betId, true, 2);
        vm.prank(carol);
        book.sideBet(betId, false, 7);
        vm.warp(b.deadline + 1);
        book.settle(betId, endProof(usd8(1401), b.deadline));
        vm.prank(alice);
        book.claimSide(betId); // 1 * 10 / 3 = 3
        vm.prank(bob);
        book.claimSide(betId); // remainder 7
        assertEq(book.getBet(betId).sideLeft, 0);
        assertEq(usdc.balanceOf(address(book)), 0);
    }

    function test_sideBets_emptySideRefunds() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 5 * USD);
        vm.prank(carol);
        book.sideBet(betId, true, 10 * USD); // nobody takes the No side of the pool
        vm.warp(b.deadline + 1);
        book.settle(betId, endProof(usd8(1399), b.deadline)); // No wins, but the pool has no No side
        uint256 c0 = usdc.balanceOf(carol);
        vm.prank(carol);
        book.claimSide(betId);
        assertEq(usdc.balanceOf(carol) - c0, 10 * USD);
        assertEq(usdc.balanceOf(address(book)), 0);
    }

    function test_sideBets_refundedBetRefundsSides() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 5 * USD);
        vm.prank(alice);
        book.sideBet(betId, true, 3 * USD);
        vm.prank(bob);
        book.sideBet(betId, false, 4 * USD);
        vm.warp(b.deadline + 1);
        book.settle(betId, endProof(usd8(1400), b.deadline)); // exactly on the line
        vm.prank(alice);
        book.claimSide(betId);
        vm.prank(bob);
        book.claimSide(betId);
        assertEq(usdc.balanceOf(alice), 1_000 * USD);
        assertEq(usdc.balanceOf(bob), 1_000 * USD);
    }

    function test_sideBets_closeHalfwayAndNeedLiveBet() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 5 * USD);
        vm.warp(b.sideCloseAt);
        vm.prank(alice);
        vm.expectRevert(OddsBook.SidesClosed.selector);
        book.sideBet(betId, true, USD);
        vm.prank(alice);
        vm.expectRevert(OddsBook.BetNotLive.selector);
        book.sideBet(99, true, USD);
        vm.prank(alice);
        vm.expectRevert(OddsBook.NotSettled.selector);
        book.claimSide(betId);
    }

    // ------------------------------------------------------------ settlement

    function test_settle_yes_paysOffererMinusFee() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 10 * USD);
        vm.warp(b.deadline + 5);
        vm.expectEmit(address(book));
        emit IOddsBook.BetSettled(betId, Outcome.Yes, offerer, 19_800_000, 200_000);
        book.settle(betId, endProof(usd8(1401), b.deadline));
        assertEq(usdc.balanceOf(offerer), 1_009_800_000);
        assertEq(usdc.balanceOf(taker), 990 * USD);
        assertEq(usdc.balanceOf(treasury), 1_000_200_000);
        assertEq(uint8(book.getBet(betId).status), uint8(IOddsBook.BetStatus.Settled));
        vm.expectRevert(OddsBook.BetNotLive.selector);
        book.settle(betId, endProof(usd8(1401), b.deadline));
    }

    function test_settle_no_paysTaker() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 10 * USD);
        vm.warp(b.deadline + 5);
        book.settle(betId, endProof(usd8(1378), b.deadline));
        assertEq(usdc.balanceOf(taker), 1_009_800_000);
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.No));
    }

    function test_settle_usesFirstUpdateAtDeadline_notALaterOne() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 10 * USD);
        vm.warp(b.deadline + 30);
        // An update 5 s after the deadline (its previous update is also after the deadline) is rejected.
        vm.expectRevert(MockPythStrictNotFound);
        book.settle(betId, endProof(usd8(1500), b.deadline + 5));
        // A price from before the deadline is rejected too.
        vm.expectRevert(MockPythStrictNotFound);
        book.settle(betId, endProof(usd8(1500), b.deadline - 1));
    }

    function test_refund_tie() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 10 * USD);
        vm.warp(b.deadline + 5);
        vm.expectEmit(address(book));
        emit IOddsBook.BetRefunded(betId);
        book.settle(betId, endProof(usd8(1400), b.deadline));
        assertEq(usdc.balanceOf(offerer), 1_000 * USD);
        assertEq(usdc.balanceOf(taker), 1_000 * USD);
        assertEq(usdc.balanceOf(treasury), 1_000 * USD);
    }

    function test_refund_noDataAfterNoDataDelay() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 10 * USD);
        vm.warp(b.deadline + NO_DATA_DELAY);
        vm.expectRevert(OddsBook.OutcomePending.selector);
        book.settle(betId, "");
        vm.warp(b.deadline + NO_DATA_DELAY + 1);
        book.settle(betId, "");
        assertEq(uint8(book.getBet(betId).status), uint8(IOddsBook.BetStatus.Refunded));
        assertEq(usdc.balanceOf(offerer), 1_000 * USD);
        assertEq(usdc.balanceOf(taker), 1_000 * USD);
    }

    function test_atTime_between_upPct_downPct() public {
        // Between $1,350 and $1,400 at the bell.
        bytes memory between = abi.encode(ETH, uint8(2), 1350 * WAD, 1400 * WAD);
        uint256 betId = takeAs(taker, post(input(address(atTime), between, USD, USD, 120)), USD);
        IOddsBook.Bet memory b = book.getBet(betId);
        vm.warp(b.deadline + 1);
        book.settle(betId, endProof(usd8(1378), b.deadline));
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.Yes));

        // Up more than 5% from the start: 1378 -> 1447 is +5.007%.
        bytes memory up = abi.encode(ETH, uint8(3), int256(500), int256(0));
        betId = takeAs(taker, post(input(address(atTime), up, USD, USD, 120)), USD);
        b = book.getBet(betId);
        vm.warp(b.deadline + 1);
        book.settle(betId, proof(one(upd(ETH, usd8(1378), b.startAt)), one(upd(ETH, usd8(1447), b.deadline))));
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.Yes));

        // Down more than 10%: 1000 -> 900 is exactly 10% -> refund.
        bytes memory down = abi.encode(ETH, uint8(4), int256(1000), int256(0));
        betId = takeAs(taker, post(input(address(atTime), down, USD, USD, 120)), USD);
        b = book.getBet(betId);
        vm.warp(b.deadline + 1);
        book.settle(betId, proof(one(upd(ETH, usd8(1000), b.startAt)), one(upd(ETH, usd8(900), b.deadline))));
        assertEq(uint8(book.getBet(betId).status), uint8(IOddsBook.BetStatus.Refunded));
    }

    function test_touch_proofSettlesYesEarly() public {
        bytes memory params = abi.encode(ETH, uint8(0), int256(1450) * WAD); // touch $1,450
        uint256 betId = takeAs(taker, post(input(address(touch), params, USD, 4 * USD, 3600)), 4 * USD);
        IOddsBook.Bet memory b = book.getBet(betId);
        vm.warp(b.startAt + 100);
        // A price that did not cross is not a proof of anything.
        vm.expectRevert(PythTouchSource.NotTouched.selector);
        book.settle(betId, proof(none(), one(upd(ETH, usd8(1449), b.startAt + 50))));
        // A crossing before the bet started doesn't count.
        vm.expectRevert(MockPythStrictNotFound);
        book.settle(betId, proof(none(), one(upd(ETH, usd8(1460), b.startAt - 1))));
        // No proof before the deadline is just pending.
        vm.expectRevert(OddsBook.OutcomePending.selector);
        book.settle(betId, "");

        book.settle(betId, proof(none(), one(upd(ETH, usd8(1450), b.startAt + 50))));
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.Yes));
        assertEq(usdc.balanceOf(offerer), 1_000 * USD + 4 * USD - 50_000);
    }

    function test_touch_noProofAfterNoDataDelayIsNo() public {
        bytes memory params = abi.encode(ETH, uint8(1), int256(1300) * WAD); // touch below $1,300
        uint256 betId = takeAs(taker, post(input(address(touch), params, USD, 4 * USD, 3600)), 4 * USD);
        IOddsBook.Bet memory b = book.getBet(betId);
        vm.warp(b.deadline + NO_DATA_DELAY + 1);
        book.settle(betId, "");
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.No));
        assertEq(usdc.balanceOf(taker), 1_000 * USD + USD - 50_000);
    }

    function test_bigMove_eitherWay() public {
        bytes memory params = abi.encode(ETH, uint8(2), int256(300)); // moves 3% either way
        uint256 betId = takeAs(taker, post(input(address(touch), params, USD, USD, 3600)), USD);
        IOddsBook.Bet memory b = book.getBet(betId);
        vm.warp(b.startAt + 600);
        bytes[] memory start = one(upd(ETH, usd8(1400), b.startAt));
        vm.expectRevert(PythTouchSource.NotTouched.selector);
        book.settle(betId, proof(start, one(upd(ETH, usd8(1359), b.startAt + 500)))); // -2.93%
        book.settle(betId, proof(start, one(upd(ETH, usd8(1358), b.startAt + 500)))); // -3.00%
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.Yes));
    }

    function test_headToHead() public {
        bytes memory params = abi.encode(BTC, ETH); // BTC beats ETH
        uint256 betId = takeAs(taker, post(input(address(h2h), params, USD, USD, 3600)), USD);
        IOddsBook.Bet memory b = book.getBet(betId);
        vm.warp(b.deadline + 1);
        bytes[] memory start = two(upd(BTC, usd8(43_800), b.startAt), upd(ETH, usd8(1378), b.startAt));
        // BTC +1.00%, ETH +1.02% -> No
        bytes[] memory end = two(upd(BTC, usd8(44_238), b.deadline), upd(ETH, usd8(1392), b.deadline));
        book.settle(betId, proof(start, end));
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.No));

        // Both +10% -> tie -> refund.
        betId = takeAs(taker, post(input(address(h2h), params, USD, USD, 3600)), USD);
        b = book.getBet(betId);
        vm.warp(b.deadline + 1);
        start = two(upd(BTC, usd8(40_000), b.startAt), upd(ETH, usd8(1000), b.startAt));
        end = two(upd(BTC, usd8(44_000), b.deadline), upd(ETH, usd8(1100), b.deadline));
        book.settle(betId, proof(start, end));
        assertEq(uint8(book.getBet(betId).status), uint8(IOddsBook.BetStatus.Refunded));
    }

    function test_sourcesOnlyAnswerTheBook() public {
        vm.expectRevert(PythSourceBase.OnlyBook.selector);
        atTime.resolve(aboveParams(1400), 1, 2, "");
    }

    // ------------------------------------------------------ limits and owner

    function test_maxPot() public {
        IOddsBook.OfferInput memory i = input(address(atTime), aboveParams(1400), 60 * USD, 41 * USD, 120);
        vm.prank(offerer);
        vm.expectRevert(OddsBook.PotTooLarge.selector);
        book.postOffer(i);

        uint256 offerId = post(input(address(atTime), aboveParams(1400), 60 * USD, 40 * USD, 120));
        vm.prank(owner);
        book.setMaxPot(50 * USD);
        vm.expectRevert(OddsBook.PotTooLarge.selector);
        takeAs(taker, offerId, 40 * USD);
        takeAs(taker, offerId, 20 * USD); // pot 30 + 20 = 50
    }

    function test_pause_blocksNewRiskButNotSettlementOrClaims() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 5 * USD);
        vm.prank(alice);
        book.sideBet(betId, true, USD);
        vm.prank(bob);
        book.sideBet(betId, false, USD);
        uint256 openOffer = post(input(address(atTime), aboveParams(1400), USD, USD, 120));

        vm.prank(owner);
        book.setPaused(true);

        IOddsBook.OfferInput memory i = input(address(atTime), aboveParams(1400), USD, USD, 120);
        vm.prank(offerer);
        vm.expectRevert(OddsBook.Paused.selector);
        book.postOffer(i);
        vm.expectRevert(OddsBook.Paused.selector);
        takeAs(taker, openOffer, USD);
        vm.prank(alice);
        vm.expectRevert(OddsBook.Paused.selector);
        book.sideBet(betId, true, USD);

        vm.prank(offerer);
        book.cancelOffer(openOffer);
        vm.warp(b.deadline + 1);
        book.settle(betId, endProof(usd8(1500), b.deadline));
        vm.prank(alice);
        book.claimSide(betId);
    }

    function test_ownerPowers() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this)));
        book.setPaused(true);
        vm.startPrank(owner);
        vm.expectRevert(OddsBook.FeeTooHigh.selector);
        book.setFee(301, treasury);
        book.setFee(300, treasury);
        vm.stopPrank();
    }

    function test_feeIsFixedWhenTheBetIsMade() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 10 * USD);
        vm.prank(owner);
        book.setFee(300, treasury);
        vm.warp(b.deadline + 1);
        book.settle(betId, endProof(usd8(1401), b.deadline));
        assertEq(usdc.balanceOf(treasury), 1_000 * USD + 200_000); // still 1%
    }

    function test_claimAfterFailedPayout() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 10 * USD);
        usdc.setBlocked(offerer, true);
        vm.warp(b.deadline + 1);
        vm.expectEmit(address(book));
        emit IOddsBook.PayoutClaimable(offerer, 19_800_000);
        book.settle(betId, endProof(usd8(1401), b.deadline));
        assertEq(book.claimable(offerer), 19_800_000);
        assertEq(usdc.balanceOf(address(book)), 19_800_000);

        vm.prank(offerer);
        vm.expectRevert(); // still blocked: the claim reverts and the credit stays
        book.claim();
        usdc.setBlocked(offerer, false);
        vm.expectEmit(address(book));
        emit IOddsBook.Claimed(offerer, 19_800_000);
        vm.prank(offerer);
        book.claim();
        assertEq(book.claimable(offerer), 0);
        assertEq(usdc.balanceOf(offerer), 1_009_800_000);
        vm.prank(offerer);
        vm.expectRevert(OddsBook.NothingToClaim.selector);
        book.claim();
    }

    function test_sourceRemovedFromAllowListStillSettles() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 10 * USD);
        vm.prank(owner);
        book.setSource(address(atTime), false);
        vm.warp(b.deadline + 1);
        book.settle(betId, endProof(usd8(1401), b.deadline));
    }

    function test_sourceWithoutEthFloatCannotSettleUntilFunded() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 10 * USD);
        vm.deal(address(atTime), 0);
        vm.warp(b.deadline + 1);
        vm.expectRevert();
        book.settle(betId, endProof(usd8(1401), b.deadline));
        atTime.fund{value: 1}();
        book.settle(betId, endProof(usd8(1401), b.deadline));
    }
}

/// @dev MockPythStrict.PriceFeedNotFoundWithinRange selector, for expectRevert.
bytes4 constant MockPythStrictNotFound = bytes4(keccak256("PriceFeedNotFoundWithinRange()"));
