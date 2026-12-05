// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Base} from "./Base.t.sol";
import {OddsBook} from "../src/OddsBook.sol";
import {IOddsBook} from "../src/interfaces/IOddsBook.sol";
import {Outcome} from "../src/interfaces/ISettlementSource.sol";
import {ChainlinkAtTimeSource} from "../src/sources/ChainlinkAtTimeSource.sol";
import {MockFeed} from "./mocks/Mocks.sol";

/// @dev HBAR/USD examples: the feed has 8 decimals, so $0.0443 is 4_430_000 and the level is 0.0443e18.
contract ChainlinkAtTimeSourceTest is Base {
    uint64 constant MAX_AGE = 25 hours;
    int256 constant CENT = 1e16; // $0.01 in 18 decimals

    ChainlinkAtTimeSource link;
    MockFeed hbar;

    function setUp() public override {
        super.setUp();
        hbar = new MockFeed();
        address[] memory feeds = new address[](1);
        feeds[0] = address(hbar);
        link = new ChainlinkAtTimeSource(address(book), feeds, GRACE, MAX_AGE);
        vm.prank(owner);
        book.setSource(address(link), true);
        hbar.push(4_430_000, block.timestamp - 60); // $0.0443, a minute ago
    }

    /// @dev "HBAR above $0.0450 at the bell", $10 a side, taken in full.
    function hbarBet(uint8 kind, int256 a, int256 b) internal returns (uint256 betId, IOddsBook.Bet memory bet) {
        bytes memory params = abi.encode(address(hbar), kind, a, b);
        betId = takeAs(taker, post(input(address(link), params, 10 * USD, 10 * USD, 120)), 10 * USD);
        bet = book.getBet(betId);
    }

    function test_settles_withNoProof_fromTheLatestRound() public {
        (uint256 betId, IOddsBook.Bet memory b) = hbarBet(0, 450 * CENT / 100, 0);
        hbar.push(4_520_000, b.deadline - 30); // $0.0452, 30 s before the bell
        vm.warp(b.deadline + 1);
        vm.expectEmit(address(book));
        emit IOddsBook.BetSettled(betId, Outcome.Yes, offerer, 19_800_000, 200_000);
        book.settle(betId, "");
        assertEq(usdc.balanceOf(offerer), 1_009_800_000);
    }

    function test_usesThePriceInForceAtTheBell_notALaterOne() public {
        (uint256 betId, IOddsBook.Bet memory b) = hbarBet(0, 450 * CENT / 100, 0);
        hbar.push(4_520_000, b.deadline - 30); // in force at the bell: above
        hbar.push(4_400_000, b.deadline + 20); // published after the bell: below
        hbar.push(4_390_000, b.deadline + 200);
        vm.warp(b.deadline + 300);
        book.settle(betId, "");
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.Yes));
    }

    function test_aRoundDatedExactlyAtTheBellCounts() public {
        (uint256 betId, IOddsBook.Bet memory b) = hbarBet(1, 450 * CENT / 100, 0); // below $0.0450
        hbar.push(4_520_000, b.deadline - 30);
        hbar.push(4_400_000, b.deadline);
        vm.warp(b.deadline + 1);
        book.settle(betId, "");
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.Yes));
    }

    function test_pendingUntilAfterTheBell() public {
        (uint256 betId, IOddsBook.Bet memory b) = hbarBet(0, 450 * CENT / 100, 0);
        vm.warp(b.deadline);
        vm.expectRevert(OddsBook.OutcomePending.selector);
        book.settle(betId, "");
    }

    function test_lateSettlement_needsTheRoundId_andChecksIt() public {
        (uint256 betId, IOddsBook.Bet memory b) = hbarBet(0, 450 * CENT / 100, 0);
        uint80 before = hbar.push(4_600_000, b.deadline - 300);
        uint80 inForce = hbar.push(4_520_000, b.deadline - 30);
        uint80 next = hbar.push(4_400_000, b.deadline + 20);
        for (uint256 i; i < link.MAX_WALK() + 1; i++) {
            hbar.push(4_300_000, b.deadline + 30 + i);
        }
        vm.warp(b.deadline + 120);

        // Too many rounds since the bell for the source to search: it waits for a round id.
        vm.expectRevert(OddsBook.OutcomePending.selector);
        book.settle(betId, "");
        // A round that was already replaced before the bell, and one published after it, are both rejected.
        vm.expectRevert(ChainlinkAtTimeSource.BadProof.selector);
        book.settle(betId, abi.encode(uint80(0), before));
        vm.expectRevert(ChainlinkAtTimeSource.BadProof.selector);
        book.settle(betId, abi.encode(uint80(0), next));
        vm.expectRevert(ChainlinkAtTimeSource.BadProof.selector);
        book.settle(betId, abi.encode(uint80(0), next + 100)); // no such round

        book.settle(betId, abi.encode(uint80(0), inForce));
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.Yes));
    }

    function test_refund_whenNobodyNamesTheRoundInTime() public {
        (uint256 betId, IOddsBook.Bet memory b) = hbarBet(0, 450 * CENT / 100, 0);
        for (uint256 i; i < link.MAX_WALK() + 1; i++) {
            hbar.push(4_300_000, b.deadline + 30 + i);
        }
        vm.warp(b.deadline + GRACE + 1);
        book.settle(betId, "");
        assertEq(uint8(book.getBet(betId).status), uint8(IOddsBook.BetStatus.Refunded));
        assertEq(usdc.balanceOf(offerer), 1_000 * USD);
        assertEq(usdc.balanceOf(taker), 1_000 * USD);
    }

    function test_refund_onTheLine_andOnADeadFeed() public {
        (uint256 betId, IOddsBook.Bet memory b) = hbarBet(0, 443 * CENT / 100, 0); // level == price in force
        vm.warp(b.deadline + 1);
        book.settle(betId, "");
        assertEq(uint8(book.getBet(betId).status), uint8(IOddsBook.BetStatus.Refunded));

        // The last price is more than MAX_AGE old at the bell.
        bytes memory params = abi.encode(address(hbar), uint8(0), 400 * CENT / 100, int256(0));
        IOddsBook.OfferInput memory i = input(address(link), params, USD, USD, 0);
        i.expiresAt = uint64(block.timestamp + 60);
        i.deadline = uint64(block.timestamp + MAX_AGE + 1 hours);
        betId = takeAs(taker, post(i), USD);
        vm.warp(i.deadline + 1);
        book.settle(betId, "");
        assertEq(uint8(book.getBet(betId).status), uint8(IOddsBook.BetStatus.Refunded));
    }

    function test_between_upPct_downPct() public {
        (uint256 betId, IOddsBook.Bet memory b) = hbarBet(2, 440 * CENT / 100, 450 * CENT / 100);
        vm.warp(b.deadline + 1);
        book.settle(betId, "");
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.Yes));

        // Up more than 2% from the start: $0.0443 -> $0.0452 is +2.03%.
        (betId, b) = hbarBet(3, 200, 0);
        hbar.push(4_520_000, b.deadline - 10);
        vm.warp(b.deadline + 1);
        book.settle(betId, "");
        assertEq(uint8(book.getBet(betId).outcome), uint8(Outcome.Yes));

        // Down more than 10%: $0.0500 -> $0.0450 is exactly 10% -> refund. Round ids given for both ends.
        uint80 startRound = hbar.push(5_000_000, block.timestamp);
        (betId, b) = hbarBet(4, 1000, 0);
        uint80 endRound = hbar.push(4_500_000, b.deadline - 10);
        vm.warp(b.deadline + 1);
        book.settle(betId, abi.encode(startRound, endRound));
        assertEq(uint8(book.getBet(betId).status), uint8(IOddsBook.BetStatus.Refunded));
    }

    function test_offersOnlyOnListedFeeds_andOnlyTheBookResolves() public {
        MockFeed fake = new MockFeed();
        bytes memory params = abi.encode(address(fake), uint8(0), CENT, int256(0));
        IOddsBook.OfferInput memory i = input(address(link), params, USD, USD, 120);
        vm.prank(offerer);
        vm.expectRevert(ChainlinkAtTimeSource.BadParams.selector);
        book.postOffer(i);

        vm.expectRevert(ChainlinkAtTimeSource.OnlyBook.selector);
        link.resolve(abi.encode(address(hbar), uint8(0), CENT, int256(0)), 0, 1, "");
    }

    function test_priceInForce_isReadableByAnyone() public {
        uint64 t = uint64(block.timestamp);
        vm.warp(t + 10);
        (bool found, int256 wad) = link.priceInForce(address(hbar), t, 0);
        assertTrue(found);
        assertEq(wad, 443 * CENT / 100);
    }
}
