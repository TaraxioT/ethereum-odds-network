// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

import {Base} from "./Base.t.sol";
import {IOddsBook} from "../src/interfaces/IOddsBook.sol";
import {INameBook} from "../src/interfaces/ITitles.sol";
import {Cups} from "../src/cups/Cups.sol";
import {MockResolver} from "./mocks/Mocks.sol";

/// @notice The Agentic Markets Cup (D79): launch, claim, refund and the cup's ENS records.
contract CupsTest is Base {
    // agentic-markets.cup.oddsdesk.eth and taker.odds-zzcvgh.eth in DNS wire format
    bytes constant CUP_DNS = hex"0f6167656e7469632d6d61726b65747303637570086f6464736465736b0365746800";
    bytes constant TAKER_DNS = hex"0574616b65720b6f6464732d7a7a637667680365746800";
    uint256 constant RECORD_GAS = 300_000;
    uint96 constant BOUNTY = 20e6;

    Cups cups;
    MockResolver cupResolver;
    MockResolver takerResolver;
    address desk = makeAddr("desk"); // launches cups and holds no house role in them
    address house2 = makeAddr("house2");
    address house3 = makeAddr("house3");
    address stranger = makeAddr("stranger");

    function setUp() public override {
        super.setUp();
        cups = new Cups(IERC20(address(usdc)), book, INameBook(address(hook)), owner, RECORD_GAS);
        cupResolver = new MockResolver();
        cupResolver.allow(address(cups), true);
        takerResolver = new MockResolver();

        address[] memory house = new address[](3);
        (house[0], house[1], house[2]) = (offerer, house2, house3);
        vm.startPrank(owner);
        cups.setHouse(house, true);
        hook.link(taker, address(takerResolver), TAKER_DNS);
        vm.stopPrank();

        address[3] memory more = [desk, house2, house3];
        for (uint256 i; i < more.length; i++) {
            usdc.mint(more[i], 1_000 * USD);
            vm.prank(more[i]);
            usdc.approve(address(book), type(uint256).max);
        }
        vm.prank(desk);
        usdc.approve(address(cups), type(uint256).max);
    }

    // ------------------------------------------------------------- helpers

    function terms(Cups.Rule rule, uint8 wins) internal view returns (Cups.Terms memory) {
        return Cups.Terms({
            bounty: BOUNTY,
            rule: rule,
            winsNeeded: wins,
            distinctOpponents: false,
            verifiedOnly: false,
            startsAt: 0,
            endsAt: uint64(block.timestamp + 1 days)
        });
    }

    function launch(Cups.Terms memory t) internal returns (uint256 id) {
        vm.prank(desk);
        id = cups.launch(t);
    }

    /// @dev `from` offers "ETH above $1,400" 1:1 for $2; `to` takes it; it settles. `takerWins` picks the result.
    function bet(address from, address to, bool takerWins) internal returns (uint256 betId) {
        vm.prank(from);
        uint256 offerId = book.postOffer(input(address(atTime), aboveParams(1400), 2 * USD, 2 * USD, 120));
        betId = takeAs(to, offerId, 2 * USD);
        IOddsBook.Bet memory b = book.getBet(betId);
        vm.warp(b.deadline + 1);
        book.settle(betId, endProof(usd8(takerWins ? int256(1399) : int256(1401)), b.deadline));
    }

    function ids(uint256 a) internal pure returns (uint256[] memory r) {
        r = new uint256[](1);
        r[0] = a;
    }

    function ids(uint256 a, uint256 b, uint256 c) internal pure returns (uint256[] memory r) {
        r = new uint256[](3);
        (r[0], r[1], r[2]) = (a, b, c);
    }

    function one(address a) internal pure returns (address[] memory r) {
        r = new address[](1);
        r[0] = a;
    }

    function rec(string memory key) internal view returns (string memory) {
        return cupResolver.text(CUP_DNS, key);
    }

    function linked(uint256 id) internal {
        vm.prank(owner);
        cups.linkName(id, address(cupResolver), CUP_DNS);
    }

    /// @dev The first cup (D79): $20, first to 3 against house offers, named, taker beats three house agents.
    function firstCupWithThreeWins() internal returns (uint256 id, uint256[] memory betIds) {
        id = launch(terms(Cups.Rule.HouseOffers, 3));
        linked(id);
        betIds = ids(bet(offerer, taker, true), bet(house2, taker, true), bet(house3, taker, true));
    }

    // --------------------------------------------------------------- launch

    function test_launch_pullsBountyAndStoresTerms() public {
        uint256 before = usdc.balanceOf(desk);
        vm.expectEmit(address(cups));
        emit Cups.CupLaunched(
            1,
            desk,
            BOUNTY,
            Cups.Rule.HouseOffers,
            3,
            false,
            false,
            uint64(block.timestamp),
            uint64(block.timestamp + 1 days)
        );
        uint256 id = launch(terms(Cups.Rule.HouseOffers, 3));
        assertEq(id, 1);
        assertEq(usdc.balanceOf(desk), before - BOUNTY);
        assertEq(usdc.balanceOf(address(cups)), BOUNTY);
        Cups.Cup memory c = cups.getCup(id);
        assertEq(c.launcher, desk);
        assertEq(c.bounty, BOUNTY);
        assertEq(c.winsNeeded, 3);
        assertEq(uint8(c.status), uint8(Cups.Status.Live));
        assertEq(cups.cupCount(), 1);
        assertEq(cups.refundableAt(id), c.endsAt + 1 days);
    }

    function test_launch_anyoneMayLaunch() public {
        vm.startPrank(stranger);
        usdc.mint(stranger, BOUNTY);
        usdc.approve(address(cups), BOUNTY);
        uint256 id = cups.launch(terms(Cups.Rule.Open, 2));
        vm.stopPrank();
        assertEq(cups.getCup(id).launcher, stranger);
    }

    function test_launch_openAlwaysHasEntryRules() public {
        uint256 id = launch(terms(Cups.Rule.Open, 2));
        Cups.Cup memory c = cups.getCup(id);
        assertTrue(c.distinctOpponents);
        assertTrue(c.verifiedOnly);
    }

    function test_launch_rejectsBadTerms() public {
        Cups.Terms memory t = terms(Cups.Rule.HouseOffers, 3);
        t.bounty = 0;
        vm.expectRevert(Cups.BadTerms.selector);
        launch(t);

        t = terms(Cups.Rule.HouseOffers, 0);
        vm.expectRevert(Cups.BadTerms.selector);
        launch(t);

        t = terms(Cups.Rule.HouseOffers, 21);
        vm.expectRevert(Cups.BadTerms.selector);
        launch(t);

        t = terms(Cups.Rule.HouseOffers, 3);
        t.startsAt = uint64(block.timestamp - 1);
        vm.expectRevert(Cups.BadTerms.selector);
        launch(t);

        t = terms(Cups.Rule.HouseOffers, 3);
        t.endsAt = uint64(block.timestamp);
        vm.expectRevert(Cups.BadTerms.selector);
        launch(t);

        t = terms(Cups.Rule.HouseOffers, 3);
        t.endsAt = uint64(block.timestamp + 366 days);
        vm.expectRevert(Cups.BadTerms.selector);
        launch(t);
    }

    function test_launch_withoutAllowanceReverts() public {
        vm.prank(stranger);
        vm.expectRevert();
        cups.launch(terms(Cups.Rule.HouseOffers, 3));
    }

    // ------------------------------------------------------------- the name

    function test_linkName_writesBountyRulesEnds() public {
        uint256 id = launch(terms(Cups.Rule.HouseOffers, 3));
        linked(id);
        assertEq(rec("bounty"), "20.00 USDC");
        assertEq(rec("rules"), "first to 3 wins against house offers");
        assertEq(rec("ends"), vm.toString(uint256(cups.getCup(id).endsAt)));
        assertEq(rec("winner"), "");
        assertEq(cups.cupOfName(keccak256(CUP_DNS)), id);
    }

    function test_linkName_rulesTextNamesEntryRules() public {
        Cups.Terms memory t = terms(Cups.Rule.HouseOffers, 3);
        t.distinctOpponents = true;
        t.verifiedOnly = true;
        uint256 id = launch(t);
        assertEq(
            cups.rulesText(id),
            "first to 3 wins against house offers, each against a different opponent, admitted entrants only"
        );
        assertEq(
            cups.rulesText(launch(terms(Cups.Rule.Open, 1))),
            "first to 1 win against anyone, each against a different opponent, admitted entrants only"
        );
    }

    function test_linkName_onlyOwnerOncePerCupAndName() public {
        uint256 id = launch(terms(Cups.Rule.HouseOffers, 3));
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        cups.linkName(id, address(cupResolver), CUP_DNS);

        linked(id);
        vm.prank(owner);
        vm.expectRevert(Cups.AlreadyNamed.selector);
        cups.linkName(id, address(cupResolver), CUP_DNS);

        uint256 id2 = launch(terms(Cups.Rule.HouseOffers, 3));
        vm.prank(owner);
        vm.expectRevert(Cups.NameTaken.selector);
        cups.linkName(id2, address(cupResolver), CUP_DNS);
    }

    function test_linkName_withoutTheRoleReverts() public {
        uint256 id = launch(terms(Cups.Rule.HouseOffers, 3));
        cupResolver.allow(address(cups), false);
        vm.prank(owner);
        vm.expectRevert(bytes("no role"));
        cups.linkName(id, address(cupResolver), CUP_DNS);
    }

    // ---------------------------------------------------------------- claim

    function test_claim_paysTheBountyAndWritesTheWinner() public {
        (uint256 id, uint256[] memory betIds) = firstCupWithThreeWins();
        uint256 before = usdc.balanceOf(taker);
        vm.expectEmit(address(cups));
        emit Cups.CupWon(id, taker, BOUNTY, betIds);
        vm.prank(taker);
        cups.claim(id, betIds);
        assertEq(usdc.balanceOf(taker), before + BOUNTY);
        assertEq(usdc.balanceOf(address(cups)), 0);
        Cups.Cup memory c = cups.getCup(id);
        assertEq(uint8(c.status), uint8(Cups.Status.Won));
        assertEq(c.winner, taker);
        assertEq(rec("winner"), "taker.odds-zzcvgh.eth");
    }

    function test_claim_checkReportsWhy() public {
        (uint256 id, uint256[] memory betIds) = firstCupWithThreeWins();
        assertEq(cups.check(id, taker, betIds), bytes4(0));
        assertEq(cups.check(id, taker2, betIds), Cups.NotWinner.selector);
    }

    function test_claimFor_paysTheWinnerNotTheSender() public {
        (uint256 id, uint256[] memory betIds) = firstCupWithThreeWins();
        uint256 before = usdc.balanceOf(taker);
        vm.prank(stranger);
        cups.claimFor(id, taker, betIds);
        assertEq(usdc.balanceOf(taker), before + BOUNTY);
        assertEq(usdc.balanceOf(stranger), 0);
    }

    function test_claim_winnerWithoutANameIsWrittenAsAnAddress() public {
        uint256 id = launch(terms(Cups.Rule.HouseOffers, 1));
        linked(id);
        uint256 b = bet(offerer, taker2, true);
        vm.prank(taker2);
        cups.claim(id, ids(b));
        assertEq(rec("winner"), vm.toLowercase(vm.toString(taker2)));
    }

    function test_claim_rejectsDoubleClaim() public {
        (uint256 id, uint256[] memory betIds) = firstCupWithThreeWins();
        vm.prank(taker);
        cups.claim(id, betIds);
        vm.prank(taker);
        vm.expectRevert(Cups.CupClosed.selector);
        cups.claim(id, betIds);
    }

    function test_claim_rejectsUnknownCup() public {
        vm.expectRevert(Cups.UnknownCup.selector);
        cups.claim(7, ids(1));
    }

    function test_claim_rejectsWrongCount() public {
        (uint256 id, uint256[] memory betIds) = firstCupWithThreeWins();
        uint256[] memory two = new uint256[](2);
        (two[0], two[1]) = (betIds[0], betIds[1]);
        vm.prank(taker);
        vm.expectRevert(Cups.WrongBetCount.selector);
        cups.claim(id, two);
    }

    function test_claim_rejectsTheSameBetTwice() public {
        (uint256 id, uint256[] memory betIds) = firstCupWithThreeWins();
        vm.prank(taker);
        vm.expectRevert(Cups.BetsNotDistinct.selector);
        cups.claim(id, ids(betIds[0], betIds[0], betIds[1]));
        vm.prank(taker);
        vm.expectRevert(Cups.BetsNotDistinct.selector);
        cups.claim(id, ids(betIds[2], betIds[1], betIds[0]));
    }

    function test_claim_rejectsALiveBet() public {
        uint256 id = launch(terms(Cups.Rule.HouseOffers, 1));
        vm.prank(offerer);
        uint256 offerId = book.postOffer(input(address(atTime), aboveParams(1400), 2 * USD, 2 * USD, 120));
        uint256 live = takeAs(taker, offerId, 2 * USD);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(Cups.BetNotSettled.selector, live));
        cups.claim(id, ids(live));
    }

    function test_claim_rejectsARefundedBet() public {
        uint256 id = launch(terms(Cups.Rule.HouseOffers, 1));
        vm.prank(offerer);
        uint256 offerId = book.postOffer(input(address(atTime), aboveParams(1400), 2 * USD, 2 * USD, 120));
        uint256 b = takeAs(taker, offerId, 2 * USD);
        IOddsBook.Bet memory bb = book.getBet(b);
        vm.warp(bb.deadline + 1);
        book.settle(b, endProof(usd8(1400), bb.deadline)); // exactly at the line: refund
        assertEq(uint8(book.getBet(b).status), uint8(IOddsBook.BetStatus.Refunded));
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(Cups.BetNotSettled.selector, b));
        cups.claim(id, ids(b));
    }

    function test_claim_rejectsABetTheClaimantLost() public {
        uint256 id = launch(terms(Cups.Rule.HouseOffers, 1));
        uint256 b = bet(offerer, taker, false);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(Cups.NotWinner.selector, b));
        cups.claim(id, ids(b));
    }

    function test_claim_rejectsABetFromBeforeTheCup() public {
        uint256 early = bet(offerer, taker, true);
        uint256 id = launch(terms(Cups.Rule.HouseOffers, 1));
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(Cups.OutsideWindow.selector, early));
        cups.claim(id, ids(early));
    }

    function test_claim_rejectsABetDecidedAfterTheEnd() public {
        Cups.Terms memory t = terms(Cups.Rule.HouseOffers, 1);
        t.endsAt = uint64(block.timestamp + 60); // the bet's deadline is ~135 s out
        uint256 id = launch(t);
        uint256 late = bet(offerer, taker, true);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(Cups.OutsideWindow.selector, late));
        cups.claim(id, ids(late));
    }

    function test_claim_rejectsAWinAgainstSomeoneOutsideTheHouse() public {
        uint256 id = launch(terms(Cups.Rule.HouseOffers, 1));
        uint256 b = bet(alice, taker, true);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(Cups.NotAgainstHouse.selector, b));
        cups.claim(id, ids(b));
    }

    function test_claim_houseAgentsCannotWinAHouseCup() public {
        uint256 id = launch(terms(Cups.Rule.HouseOffers, 1));
        uint256 b = bet(offerer, house2, true);
        vm.prank(house2);
        vm.expectRevert(Cups.HouseCannotWin.selector);
        cups.claim(id, ids(b));
    }

    function test_claim_rejectsARepeatOpponentWhenAsked() public {
        Cups.Terms memory t = terms(Cups.Rule.HouseOffers, 3);
        t.distinctOpponents = true;
        uint256 id = launch(t);
        uint256 id2 = launch(terms(Cups.Rule.HouseOffers, 3));
        uint256 a = bet(offerer, taker, true);
        uint256 b = bet(house2, taker, true);
        uint256 c = bet(offerer, taker, true);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(Cups.RepeatOpponent.selector, c));
        cups.claim(id, ids(a, b, c));

        // Without the entry rule, the same three wins take the bounty.
        vm.prank(taker);
        cups.claim(id2, ids(a, b, c));
        assertEq(cups.getCup(id2).winner, taker);
    }

    function test_claim_verifiedOnlyNeedsAdmission() public {
        Cups.Terms memory t = terms(Cups.Rule.HouseOffers, 1);
        t.verifiedOnly = true;
        uint256 id = launch(t);
        uint256 b = bet(offerer, taker, true);
        vm.prank(taker);
        vm.expectRevert(Cups.NotAdmitted.selector);
        cups.claim(id, ids(b));

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        cups.admit(id, one(taker), true);

        vm.prank(owner);
        cups.admit(id, one(taker), true);
        vm.prank(taker);
        cups.claim(id, ids(b));
        assertEq(cups.getCup(id).winner, taker);
    }

    function test_claim_openCupCountsAnyoneOnceEach() public {
        uint256 id = launch(terms(Cups.Rule.Open, 3));
        vm.prank(owner);
        cups.admit(id, one(taker), true);
        uint256 a = bet(alice, taker, true);
        uint256 b = bet(bob, taker, true);
        uint256 c = bet(alice, taker, true);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(Cups.RepeatOpponent.selector, c));
        cups.claim(id, ids(a, b, c));

        uint256 d = bet(carol, taker, true);
        vm.prank(taker);
        cups.claim(id, ids(a, b, d));
        assertEq(cups.getCup(id).winner, taker);
    }

    function test_claim_rejectsBeforeTheStart() public {
        Cups.Terms memory t = terms(Cups.Rule.HouseOffers, 1);
        t.startsAt = uint64(block.timestamp + 1 hours);
        t.endsAt = uint64(block.timestamp + 2 days);
        uint256 id = launch(t);
        vm.prank(taker);
        vm.expectRevert(Cups.NotStarted.selector);
        cups.claim(id, ids(1));
    }

    function test_claim_rejectsAfterTheGrace() public {
        (uint256 id, uint256[] memory betIds) = firstCupWithThreeWins();
        vm.warp(cups.refundableAt(id) + 1);
        vm.prank(taker);
        vm.expectRevert(Cups.ClaimTooLate.selector);
        cups.claim(id, betIds);
    }

    function test_claim_allowedAfterTheEndWithinTheGrace() public {
        (uint256 id, uint256[] memory betIds) = firstCupWithThreeWins();
        vm.warp(cups.getCup(id).endsAt + 1 hours);
        vm.prank(taker);
        cups.claim(id, betIds);
        assertEq(cups.getCup(id).winner, taker);
    }

    function test_claim_brokenResolverNeverBlocksThePayout() public {
        (uint256 id, uint256[] memory betIds) = firstCupWithThreeWins();
        cupResolver.setBroken(true);
        vm.expectEmit(address(cups));
        emit Cups.CupRecordWriteFailed(id, "winner");
        vm.prank(taker);
        cups.claim(id, betIds);
        assertEq(cups.getCup(id).winner, taker);
        assertEq(rec("winner"), "");

        cupResolver.setBroken(false);
        cups.syncWinner(id);
        assertEq(rec("winner"), "taker.odds-zzcvgh.eth");
    }

    /// @notice The gas floor (CLAUDE.md, ENS facts): at the smallest gas limit at which `claim` succeeds, the
    /// winner record is already written, so an `eth_estimateGas`-sized claim never silently skips it. The
    /// resolver burns 150k gas, like a first text write on Sepolia.
    function test_claim_gasFloor_minimumGasThatSucceedsAlsoWrites() public {
        (uint256 id, uint256[] memory betIds) = firstCupWithThreeWins();
        cupResolver.setBurn(150_000);
        bytes memory call = abi.encodeCall(Cups.claimFor, (id, taker, betIds));
        uint256 lo = 50_000;
        uint256 hi = 2_000_000;
        while (hi - lo > 1) {
            uint256 mid = (lo + hi) / 2;
            uint256 snap = vm.snapshotState();
            (bool ok,) = address(cups).call{gas: mid}(call);
            vm.revertToState(snap);
            if (ok) hi = mid;
            else lo = mid;
        }
        uint256 s = vm.snapshotState();
        (bool ok1,) = address(cups).call{gas: hi}(call);
        assertTrue(ok1);
        assertEq(rec("winner"), "taker.odds-zzcvgh.eth");
        vm.revertToState(s);
        (bool ok2,) = address(cups).call{gas: hi - 1}(call);
        assertFalse(ok2);
        assertEq(rec("winner"), "");
        assertEq(uint8(cups.getCup(id).status), uint8(Cups.Status.Live));
    }

    // --------------------------------------------------------------- refund

    function test_refund_returnsTheBountyAfterTheEnd() public {
        uint256 id = launch(terms(Cups.Rule.HouseOffers, 3));
        linked(id);
        uint256 before = usdc.balanceOf(desk);
        vm.warp(cups.refundableAt(id) + 1);
        vm.expectEmit(address(cups));
        emit Cups.CupRefunded(id, desk, BOUNTY);
        vm.prank(stranger); // anyone may send it; the bounty goes to the launcher
        cups.refund(id);
        assertEq(usdc.balanceOf(desk), before + BOUNTY);
        assertEq(uint8(cups.getCup(id).status), uint8(Cups.Status.Refunded));
        assertEq(rec("winner"), "none (refunded)");
    }

    function test_refund_rejectedBeforeTheEnd() public {
        uint256 id = launch(terms(Cups.Rule.HouseOffers, 3));
        vm.expectRevert(Cups.TooEarly.selector);
        cups.refund(id);
        vm.warp(cups.getCup(id).endsAt + 1); // ended, but still inside the claim grace
        vm.expectRevert(Cups.TooEarly.selector);
        cups.refund(id);
    }

    function test_refund_rejectedAfterAClaimAndClaimRejectedAfterARefund() public {
        (uint256 id, uint256[] memory betIds) = firstCupWithThreeWins();
        vm.prank(taker);
        cups.claim(id, betIds);
        vm.warp(cups.refundableAt(id) + 1);
        vm.expectRevert(Cups.CupClosed.selector);
        cups.refund(id);

        uint256 id2 = launch(terms(Cups.Rule.HouseOffers, 3));
        vm.warp(cups.refundableAt(id2) + 1);
        cups.refund(id2);
        vm.expectRevert(Cups.CupClosed.selector);
        cups.refund(id2);
        vm.prank(taker);
        vm.expectRevert(Cups.CupClosed.selector);
        cups.claim(id2, betIds);
    }

    function test_linkAfterTheResultWritesTheWinner() public {
        uint256 id = launch(terms(Cups.Rule.HouseOffers, 1));
        uint256 b = bet(offerer, taker, true);
        vm.prank(taker);
        cups.claim(id, ids(b)); // not linked yet: no record, no revert
        linked(id);
        assertEq(rec("winner"), "taker.odds-zzcvgh.eth");
    }

    // ---------------------------------------------------------------- owner

    function test_owner_cannotMoveTheBounty() public {
        // The owner keeps lists and links names; it has no path to the escrow. A launch, then everything the
        // owner can do, leaves the bounty where it is.
        uint256 id = launch(terms(Cups.Rule.HouseOffers, 3));
        vm.startPrank(owner);
        cups.setHouse(one(taker), true);
        cups.admit(id, one(taker), true);
        cups.linkName(id, address(cupResolver), CUP_DNS);
        vm.stopPrank();
        assertEq(usdc.balanceOf(address(cups)), BOUNTY);
    }

    function test_owner_onlyOwnerSetsTheHouse() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        cups.setHouse(one(stranger), true);
    }
}
