// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

import {Base} from "./Base.t.sol";
import {OddsBook} from "../src/OddsBook.sol";
import {IOddsBook} from "../src/interfaces/IOddsBook.sol";
import {Outcome} from "../src/interfaces/ISettlementSource.sol";
import {EnsRecordHook, IPreviousRecords} from "../src/hooks/EnsRecordHook.sol";

/// @notice Regression tests for Fable review 1 (docs/plans/03-money-loop.md, "Fable review 1: actions").
/// Each `test_finding*` replays the reviewer's exploit and checks it no longer works.
contract HardeningTest is Base {
    // ------------------------------------------------- 1. late keeper / early empty proof

    /// Finding 1: the loser sent an empty proof at deadline + GRACE + 1 and refunded a decided bet.
    function test_finding1_loserCannotRefundAfterGrace() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 5 * USD);
        vm.warp(b.deadline + GRACE + 1);
        vm.prank(taker); // the loser
        vm.expectRevert(OddsBook.OutcomePending.selector);
        book.settle(betId, "");
        // A late keeper still proves the real answer.
        book.settle(betId, endProof(usd8(1450), b.deadline));
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.Yes));
    }

    function test_finding1_realProofStillWinsHoursLater() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 5 * USD);
        vm.warp(b.deadline + NO_DATA_DELAY); // last second before the no-data path opens
        vm.expectRevert(OddsBook.OutcomePending.selector);
        book.settle(betId, "");
        book.settle(betId, endProof(usd8(1450), b.deadline));
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.Yes));
    }

    function test_finding1_noDataRefundOnlyAfterDelay() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 5 * USD);
        vm.warp(b.deadline + NO_DATA_DELAY + 1);
        book.settle(betId, "");
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.Refund));
    }

    /// The data window stays GRACE: an update published after deadline + GRACE never counts.
    function test_finding1_dataWindowStillGrace() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 5 * USD);
        vm.warp(b.deadline + GRACE + 5);
        bytes memory late = proof(none(), one(upd(ETH, usd8(1450), b.deadline + GRACE + 1)));
        vm.expectRevert();
        book.settle(betId, late);
    }

    function test_sourcesExposeDelays() public view {
        assertEq(atTime.GRACE(), GRACE);
        assertEq(atTime.NO_DATA_DELAY(), NO_DATA_DELAY);
        assertEq(h2h.NO_DATA_DELAY(), NO_DATA_DELAY);
        assertEq(touch.NO_DATA_DELAY(), NO_DATA_DELAY);
        assertTrue(atTime.sideBetsAllowed());
        assertTrue(h2h.sideBetsAllowed());
        assertFalse(touch.sideBetsAllowed());
    }

    // ------------------------------------------------------- 2. split takes, settleMany

    /// Finding 2: one position split into many tiny bets, settled one at a time. Now takes have a floor and
    /// bets sharing a proof settle in one transaction.
    function test_finding2_tinyTakesRefused() public {
        uint256 offerId = post(input(address(atTime), aboveParams(1400), 10 * USD, 10 * USD, 120));
        vm.prank(taker);
        vm.expectRevert(OddsBook.TakeTooSmall.selector);
        book.take(offerId, MIN_TAKE - 1);
        // A partial take must leave either nothing or at least MIN_TAKE.
        vm.prank(taker);
        vm.expectRevert(OddsBook.TakeTooSmall.selector);
        book.take(offerId, 10 * USD - MIN_TAKE + 1);
        takeAs(taker, offerId, 10 * USD - MIN_TAKE); // leaves exactly MIN_TAKE
        takeAs(taker2, offerId, MIN_TAKE);
        assertFalse(book.getOffer(offerId).open);
    }

    function test_minTake_remainderBelowMinCanBeTakenWhole() public {
        // An offer can't be posted below MIN_TAKE, but a whole remainder is always takeable.
        uint256 offerId = post(input(address(atTime), aboveParams(1400), USD, USD, 120));
        takeAs(taker, offerId, USD / 2);
        takeAs(taker2, offerId, USD / 2);
        assertFalse(book.getOffer(offerId).open);
    }

    function test_minStake_offersRefused() public {
        IOddsBook.OfferInput memory i = input(address(atTime), aboveParams(1400), MIN_TAKE - 1, USD, 120);
        vm.prank(offerer);
        vm.expectRevert(OddsBook.StakeTooSmall.selector);
        book.postOffer(i);
        i = input(address(atTime), aboveParams(1400), USD, MIN_TAKE - 1, 120);
        vm.prank(offerer);
        vm.expectRevert(OddsBook.StakeTooSmall.selector);
        book.postOffer(i);
    }

    function _threeSplitBets() internal returns (uint256[] memory ids, IOddsBook.Bet memory b) {
        uint256 offerId = post(input(address(atTime), aboveParams(1400), 3 * USD, 3 * USD, 120));
        ids = new uint256[](3);
        ids[0] = takeAs(taker, offerId, USD);
        ids[1] = takeAs(taker, offerId, USD);
        ids[2] = takeAs(taker, offerId, USD);
        b = book.getBet(ids[0]);
    }

    function test_settleMany_oneProofSettlesEveryBet() public {
        (uint256[] memory ids, IOddsBook.Bet memory b) = _threeSplitBets();
        vm.warp(b.deadline + 1);
        uint256 before = usdc.balanceOf(offerer);
        vm.recordLogs();
        uint256 n = book.settleMany(ids, endProof(usd8(1401), b.deadline));
        assertEq(n, 3);
        for (uint256 i; i < 3; i++) {
            assertEq(uint8(book.getBet(ids[i]).outcome), uint8(Outcome.Yes));
        }
        // 3 pots of 2 USDC, 1% fee each.
        assertEq(usdc.balanceOf(offerer) - before, 3 * (2 * USD - 20_000));
        assertEq(usdc.balanceOf(address(book)), 0);
        assertEq(hook.recordText(offerer), "v1 bets=3 won=3 lost=0 net=+2.94");
    }

    function test_settleMany_skipsSettledBets() public {
        (uint256[] memory ids, IOddsBook.Bet memory b) = _threeSplitBets();
        vm.warp(b.deadline + 1);
        bytes memory p = endProof(usd8(1399), b.deadline);
        book.settle(ids[1], p);
        assertEq(book.settleMany(ids, p), 2);
        vm.expectRevert(OddsBook.BetNotLive.selector);
        book.settleMany(ids, p);
    }

    function test_settleMany_refusesMismatchedBets() public {
        (uint256[] memory ids, IOddsBook.Bet memory b) = _threeSplitBets();
        // A bet on a different line, taken in the same block: same times, different params.
        uint256 other = takeAs(taker, post(input(address(atTime), aboveParams(1500), USD, USD, 120)), USD);
        uint256[] memory mixed = new uint256[](2);
        mixed[0] = ids[0];
        mixed[1] = other;
        vm.warp(b.deadline + 1);
        bytes memory p = endProof(usd8(1450), b.deadline);
        vm.expectRevert(OddsBook.MismatchedBets.selector);
        book.settleMany(mixed, p);
    }

    /// Two offers on the same line, taken in the same block: one proof settles both.
    function test_settleMany_sameParamsAcrossOffers() public {
        uint256 a = takeAs(taker, post(input(address(atTime), aboveParams(1400), USD, USD, 120)), USD);
        uint256 c = takeAs(taker2, post(input(address(atTime), aboveParams(1400), 2 * USD, USD, 120)), USD);
        uint256[] memory ids = new uint256[](2);
        ids[0] = a;
        ids[1] = c;
        IOddsBook.Bet memory b = book.getBet(a);
        vm.warp(b.deadline + 1);
        assertEq(book.settleMany(ids, endProof(usd8(1399), b.deadline)), 2);
        assertEq(uint8(book.getBet(c).outcome), uint8(Outcome.No));
    }

    function test_settleMany_differentStartRefused() public {
        uint256 offerId = post(input(address(atTime), aboveParams(1400), 2 * USD, 2 * USD, 120));
        uint256 a = takeAs(taker, offerId, USD);
        vm.warp(block.timestamp + 12);
        uint256 c = takeAs(taker2, offerId, USD);
        uint256[] memory ids = new uint256[](2);
        ids[0] = a;
        ids[1] = c;
        vm.warp(book.getBet(c).deadline + 1);
        bytes memory p = endProof(usd8(1450), book.getBet(a).deadline);
        vm.expectRevert(OddsBook.MismatchedBets.selector);
        book.settleMany(ids, p);
    }

    function test_settleMany_gasFloorPerBet() public {
        resolver.setBurn(100_000);
        (uint256[] memory ids, IOddsBook.Bet memory b) = _threeSplitBets();
        vm.warp(b.deadline + 1);
        bytes memory call = abi.encodeCall(OddsBook.settleMany, (ids, endProof(usd8(1401), b.deadline)));
        uint256 lo = 100_000;
        uint256 hi = 5_000_000;
        while (hi - lo > 1) {
            uint256 mid = (lo + hi) / 2;
            uint256 snap = vm.snapshotState();
            (bool ok,) = address(book).call{gas: mid}(call);
            vm.revertToState(snap);
            if (ok) hi = mid;
            else lo = mid;
        }
        // At the smallest succeeding gas limit every bet's record is written.
        (bool ok2,) = address(book).call{gas: hi}(call);
        assertTrue(ok2);
        assertEq(hook.recordText(offerer), "v1 bets=3 won=3 lost=0 net=+2.94");
        assertEq(resolver.text(HOUSE_DNS, "odds-record"), "v1 bets=3 won=3 lost=0 net=+2.94");
    }

    // --------------------------------------------------- 3. touch side-bet snipe

    /// Finding 3: a side bet placed after a crossing was seen (sides stayed open until halfway).
    function test_finding3_touchSideBetsRefused() public {
        bytes memory params = abi.encode(ETH, uint8(0), int256(1500) * WAD);
        uint256 betId = takeAs(taker, post(input(address(touch), params, 5 * USD, 5 * USD, 3600)), 5 * USD);
        IOddsBook.Bet memory b = book.getBet(betId);
        vm.warp(b.startAt + 600 + 3);
        vm.prank(alice);
        vm.expectRevert(OddsBook.NoSideBets.selector);
        book.sideBet(betId, true, 999 * USD);
        vm.prank(carol);
        vm.expectRevert(OddsBook.NoSideBets.selector);
        book.sideBet(betId, false, 20 * USD);
    }

    function test_finding3_bigMoveSideBetsRefused() public {
        bytes memory params = abi.encode(ETH, uint8(2), int256(300));
        uint256 betId = takeAs(taker, post(input(address(touch), params, USD, USD, 3600)), USD);
        vm.prank(alice);
        vm.expectRevert(OddsBook.NoSideBets.selector);
        book.sideBet(betId, true, USD);
    }

    function test_atTimeSideBetsStillWork() public {
        (uint256 betId,) = aboveBet(1400, 5 * USD);
        vm.prank(alice);
        book.sideBet(betId, true, USD);
        assertEq(book.getBet(betId).sideYes, USD);
    }

    // ---------------------------------------------- 4. short wick, keeper settles No

    /// Finding 4: a wick the keeper missed. Contract side: an empty proof can no longer beat the crossing proof
    /// for NO_DATA_DELAY, and the crossing update stays valid after the deadline.
    function test_finding4_wickProvenAfterDeadlineBeatsNo() public {
        bytes memory params = abi.encode(ETH, uint8(0), int256(1500) * WAD);
        uint256 betId = takeAs(taker, post(input(address(touch), params, 5 * USD, 5 * USD, 3600)), 5 * USD);
        IOddsBook.Bet memory b = book.getBet(betId);
        uint64 wick = b.startAt + 1234;
        vm.warp(b.deadline + GRACE + 1);
        vm.prank(taker);
        vm.expectRevert(OddsBook.OutcomePending.selector);
        book.settle(betId, "");
        book.settle(betId, proof(none(), one(upd(ETH, usd8(1500), wick))));
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.Yes));
    }

    function test_touch_noOnlyAfterDelay() public {
        bytes memory params = abi.encode(ETH, uint8(0), int256(1500) * WAD);
        uint256 betId = takeAs(taker, post(input(address(touch), params, 5 * USD, 5 * USD, 3600)), 5 * USD);
        IOddsBook.Bet memory b = book.getBet(betId);
        vm.warp(b.deadline + NO_DATA_DELAY + 1);
        book.settle(betId, "");
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.No));
    }

    // -------------------------------------------- 5. relayer can't move records

    /// Finding 5: the hot relayer owned the hook and could relink any account. Now it is only the `linker`.
    function test_finding5_linkerOnlyLinksNewAccounts() public {
        address relayer = makeAddr("relayer");
        address resolver2 = makeAddr("resolver2");
        bytes memory dns2 = hex"046d6179610b6f6464732d7a7a637667680365746800"; // maya.odds-zzcvgh.eth
        vm.prank(owner);
        hook.setLinker(relayer);

        // A fresh account to a fresh name: allowed.
        vm.prank(relayer);
        hook.link(alice, resolver2, dns2);
        (address r,) = hook.linkOf(alice);
        assertEq(r, resolver2);
        assertEq(hook.accountOfName(keccak256(dns2)), alice);

        // Relink an existing account (offerer is linked in setUp): refused.
        vm.prank(relayer);
        vm.expectRevert(EnsRecordHook.AlreadyLinked.selector);
        hook.link(offerer, resolver2, dns2);

        // A fresh account onto someone else's name (to write a fake record there): refused.
        vm.prank(relayer);
        vm.expectRevert(EnsRecordHook.NameTaken.selector);
        hook.link(bob, address(resolver), HOUSE_DNS);

        // Unlink: owner only.
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, relayer));
        hook.unlink(offerer);

        // Anyone else: refused.
        vm.prank(carol);
        vm.expectRevert(EnsRecordHook.NotLinker.selector);
        hook.link(carol, resolver2, hex"05636172726f00");

        // The owner may relink, which frees the old name.
        vm.prank(owner);
        hook.link(alice, address(resolver), hex"05616c69636500");
        assertEq(hook.accountOfName(keccak256(dns2)), address(0));
        vm.prank(owner);
        hook.unlink(alice);
        (r,) = hook.linkOf(alice);
        assertEq(r, address(0));
    }

    function test_hook_ownerRelinkMovesName() public {
        bytes memory dns2 = hex"05616c69636500";
        vm.prank(owner);
        hook.link(alice, address(resolver), dns2);
        // The owner gives alice's name to bob: alice is unlinked.
        vm.prank(owner);
        hook.link(bob, address(resolver), dns2);
        (address r,) = hook.linkOf(alice);
        assertEq(r, address(0));
        assertEq(hook.accountOfName(keccak256(dns2)), bob);
    }

    function test_hook_setLinkerOwnerOnly() public {
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, carol));
        hook.setLinker(carol);
    }

    // -------------------------------------------------- 6. dust takes stuff records

    /// Finding 6: ten 1-micro-USDC takes made `bets=10`.
    function test_finding6_dustTakesRefused() public {
        uint256 offerId = post(input(address(atTime), aboveParams(1400), 50 * USD, 50 * USD, 120));
        for (uint256 i; i < 3; i++) {
            vm.prank(taker);
            vm.expectRevert(OddsBook.TakeTooSmall.selector);
            book.take(offerId, 1);
        }
        assertEq(book.nextBetId(), 1);
    }

    // ---------------------------------------------------- redeploy: records carry over

    function test_carryOver_addsOnlyTheDifference() public {
        settleAboveWin(); // offerer: bets=1 won=1 on the "previous" hook
        EnsRecordHook next = new EnsRecordHook(address(0xb00c), owner, IPreviousRecords(address(hook)));
        address[] memory who = new address[](1);
        who[0] = offerer;
        vm.prank(owner);
        next.carryOver(who);
        assertEq(next.recordText(offerer), "v1 bets=1 won=1 lost=0 net=+4.90");
        // Again with nothing new: no change.
        vm.prank(owner);
        next.carryOver(who);
        assertEq(next.recordText(offerer), "v1 bets=1 won=1 lost=0 net=+4.90");
        // One more settled on the previous book: only that one is added.
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 5 * USD);
        vm.warp(b.deadline + 1);
        book.settle(betId, endProof(usd8(1399), b.deadline));
        vm.prank(owner);
        next.carryOver(who);
        assertEq(next.recordText(offerer), "v1 bets=2 won=1 lost=1 net=-0.10");
        // Owner only.
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, carol));
        next.carryOver(who);
    }

    function settleAboveWin() internal {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 5 * USD);
        vm.warp(b.deadline + 1);
        book.settle(betId, endProof(usd8(1401), b.deadline));
    }
}
