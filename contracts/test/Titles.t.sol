// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {Base} from "./Base.t.sol";
import {OddsBook} from "../src/OddsBook.sol";
import {IOddsBook} from "../src/interfaces/IOddsBook.sol";
import {Outcome} from "../src/interfaces/ISettlementSource.sol";
import {EnsRecordHook, IPriorRecords} from "../src/hooks/EnsRecordHook.sol";
import {IRecordHook} from "../src/interfaces/IRecordHook.sol";
import {Titles, ITitlesPrior} from "../src/titles/Titles.sol";
import {IEnsRegistryV2, IEnsResolverV2} from "../src/interfaces/IEnsV2.sol";
import {MockResolver, MockEnsRegistry, MockAddrResolver} from "./mocks/Mocks.sol";

contract FixedPrior is IPriorRecords {
    function records(address) external pure returns (uint32, uint32, uint32, uint32, int128) {
        return (10, 6, 3, 1, int128(4_500_000));
    }

    function linkOf(address) external pure returns (address, bytes memory) {
        return (address(0), "");
    }
}

/// @notice Directed offers, marks, titles and the Hall (OddsBook v2 + EnsRecordHook v2 + Titles).
contract TitlesTest is Base {
    bytes constant TAKER_DNS = hex"0574616b65720b6f6464732d7a7a637667680365746800"; // taker.odds-zzcvgh.eth
    string constant HOUSE = "house.odds-zzcvgh.eth";
    string constant TAKER = "taker.odds-zzcvgh.eth";
    // eth-close.title.odds-zzcvgh.eth and eth-close-1.hall.odds-zzcvgh.eth in DNS wire format
    bytes constant TITLE_DNS = hex"096574682d636c6f7365057469746c650b6f6464732d7a7a637667680365746800";
    bytes constant HALL_DNS = hex"0b6574682d636c6f73652d310468616c6c0b6f6464732d7a7a637667680365746800";

    MockResolver takerResolver;
    MockEnsRegistry titleReg;
    MockEnsRegistry hallReg;
    MockAddrResolver titleRes;
    MockAddrResolver hallRes;
    Titles titles;
    bytes32 id;

    function setUp() public override {
        super.setUp();
        takerResolver = new MockResolver();
        takerResolver.allow(address(hook), true);
        titleReg = new MockEnsRegistry();
        hallReg = new MockEnsRegistry();
        titleRes = new MockAddrResolver();
        hallRes = new MockAddrResolver();
        titles = new Titles(
            owner,
            IEnsRegistryV2(address(titleReg)),
            IEnsResolverV2(address(titleRes)),
            IEnsRegistryV2(address(hallReg)),
            IEnsResolverV2(address(hallRes)),
            "title.odds-zzcvgh.eth",
            "hall.odds-zzcvgh.eth",
            ITitlesPrior(address(0))
        );
        titleReg.setRoot(address(titles), true);
        hallReg.setRoot(address(titles), true);
        titleRes.allow(address(titles), true);
        hallRes.allow(address(titles), true);

        vm.startPrank(owner);
        hook.link(taker, address(takerResolver), TAKER_DNS);
        titles.setHook(address(hook));
        hook.setTitles(titles);
        id = titles.createTitle("eth-close", "Best on where ETH closes", address(atTime), ETH, 1 days, 2);
        vm.stopPrank();
    }

    // ------------------------------------------------------------- helpers

    /// @dev `from` calls out `to` on "ETH above $level", 1:1 for `stake`; `to` takes it. Returns the bet.
    function callout(address from, address to, int256 level, bytes32 title)
        internal
        returns (uint256 betId, IOddsBook.Bet memory b)
    {
        IOddsBook.OfferInput memory i = input(address(atTime), aboveParams(level), 5 * USD, 5 * USD, 120);
        i.challengeTo = to;
        vm.prank(from);
        uint256 offerId = book.postDirectedOffer(i, 0, title);
        betId = takeAs(to, offerId, 5 * USD);
        b = book.getBet(betId);
    }

    function settleAt(uint256 betId, IOddsBook.Bet memory b, int256 price) internal {
        vm.warp(b.deadline + 1);
        book.settle(betId, endProof(usd8(price), b.deadline));
    }

    /// @dev A plain bet the offerer (house) wins or loses.
    function plainBet(bool offererWins) internal {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 5 * USD);
        settleAt(betId, b, offererWins ? int256(1401) : int256(1399));
    }

    function holder() internal view returns (address h) {
        (h,,) = titles.status(id);
    }

    // ------------------------------------------------------- directed offers

    function test_directed_onlyTargetUntilWindowCloses() public {
        IOddsBook.OfferInput memory i = input(address(atTime), aboveParams(1400), USD, USD, 120);
        i.challengeTo = taker;
        uint64 until = uint64(block.timestamp + 60);
        vm.prank(offerer);
        vm.expectEmit(address(book));
        emit IOddsBook.OfferTerms(1, taker, until, bytes32(0));
        uint256 offerId = book.postDirectedOffer(i, until, bytes32(0));

        vm.prank(taker2);
        vm.expectRevert(OddsBook.NotChallenged.selector);
        book.take(offerId, USD);

        vm.warp(until + 1);
        takeAs(taker2, offerId, USD); // window closed: anyone may take
        (uint64 ex, bytes32 t) = book.offerTerms(offerId);
        assertEq(ex, until);
        assertEq(t, bytes32(0));
    }

    function test_directed_zeroWindowIsExclusiveForLife() public {
        IOddsBook.OfferInput memory i = input(address(atTime), aboveParams(1400), USD, USD, 120);
        i.challengeTo = taker;
        vm.prank(offerer);
        uint256 offerId = book.postDirectedOffer(i, 0, bytes32(0));
        vm.warp(block.timestamp + 299);
        vm.prank(taker2);
        vm.expectRevert(OddsBook.NotChallenged.selector);
        book.take(offerId, USD);
        takeAs(taker, offerId, USD);
    }

    function test_directed_needsATarget() public {
        vm.prank(offerer);
        vm.expectRevert(OddsBook.NotDirected.selector);
        book.postDirectedOffer(input(address(atTime), aboveParams(1400), USD, USD, 120), 0, id);
    }

    function test_firstId_offsetsOfferAndBetIds() public {
        OddsBook b2 = new OddsBook(IERC20(address(usdc)), owner, treasury, 100, 100 * USD, HOOK_GAS, 1_000_000);
        assertEq(b2.nextOfferId(), 1_000_000);
        assertEq(b2.nextBetId(), 1_000_000);
    }

    // ------------------------------------------------------------------ marks

    function test_mark_winnerWrittenOnLoser() public {
        // House calls out the taker and wins: "marked-by" on the taker's own name is the house's name.
        (uint256 betId, IOddsBook.Bet memory b) = callout(offerer, taker, 1400, bytes32(0));
        vm.expectEmit(address(hook));
        emit EnsRecordHook.MarkWritten(betId, taker, offerer, HOUSE, true);
        settleAt(betId, b, 1401);
        assertEq(takerResolver.text(TAKER_DNS, "marked-by"), HOUSE);
        assertEq(resolver.text(HOUSE_DNS, "marked-by"), "");
    }

    function test_mark_loserCanBeTheCaller() public {
        (uint256 betId, IOddsBook.Bet memory b) = callout(offerer, taker, 1400, bytes32(0));
        settleAt(betId, b, 1399); // the target wins
        assertEq(resolver.text(HOUSE_DNS, "marked-by"), TAKER);
    }

    function test_mark_noneOnOpenOffers() public {
        plainBet(true);
        assertEq(takerResolver.text(TAKER_DNS, "marked-by"), "");
    }

    // ----------------------------------------------------------------- titles

    function test_title_vacantGoesToNextWinnerInTopic() public {
        plainBet(true);
        assertEq(holder(), offerer);
        assertEq(titleReg.getExpiry(uint256(id)), block.timestamp + 1 days);
        assertEq(titleReg.getOwner(uint256(id)), address(titles)); // the network holds the token
        assertEq(titleRes.text(TITLE_DNS, "holder"), HOUSE);
        assertEq(titleRes.text(TITLE_DNS, "defences"), "0");
        assertEq(titleRes.text(TITLE_DNS, "topic"), "Best on where ETH closes");
        assertEq(titleRes.addr(TITLE_DNS, 60), abi.encodePacked(offerer));
    }

    function test_title_heldTitleIgnoresPlainBets() public {
        plainBet(true);
        plainBet(false); // the taker wins an unflagged bet: no title change
        assertEq(holder(), offerer);
    }

    function test_title_defenceRenewsAndCrownsAtThreshold() public {
        plainBet(true); // house holds
        (uint256 betId, IOddsBook.Bet memory b) = callout(taker, offerer, 1400, id);
        settleAt(betId, b, 1399); // challenger (offerer of this bet) loses: defended
        assertEq(titleRes.text(TITLE_DNS, "defences"), "1");
        assertEq(titleReg.getExpiry(uint256(id)), block.timestamp + 1 days);
        assertEq(hallReg.getExpiry(uint256(keccak256("eth-close-1"))), 0);

        (betId, b) = callout(taker, offerer, 1400, id);
        settleAt(betId, b, 1399); // second straight defence: crowned
        assertEq(titleRes.text(TITLE_DNS, "defences"), "2");
        assertEq(hallReg.getExpiry(uint256(keccak256("eth-close-1"))), type(uint64).max);
        assertEq(hallReg.getOwner(uint256(keccak256("eth-close-1"))), address(titles));
        assertEq(hallRes.text(HALL_DNS, "holder"), HOUSE);
        assertEq(hallRes.text(HALL_DNS, "class"), "Champion");
        assertEq(
            hallRes.text(HALL_DNS, "citation"),
            "house.odds-zzcvgh.eth: 2 straight defences of eth-close.title.odds-zzcvgh.eth"
        );
        assertEq(hallRes.addr(HALL_DNS, 60), abi.encodePacked(offerer));

        // A third defence does not crown the same reign twice.
        (betId, b) = callout(taker, offerer, 1400, id);
        settleAt(betId, b, 1399);
        assertEq(titles.getTitle(id).champions, 1);
        vm.warp(block.timestamp + 3650 days);
        assertEq(hallReg.getResolver("eth-close-1"), address(hallRes)); // never lapses
    }

    function test_title_challengerWinsTakesTheTitle() public {
        plainBet(true);
        (uint256 betId, IOddsBook.Bet memory b) = callout(taker, offerer, 1400, id);
        vm.expectEmit(address(titles));
        emit Titles.TitleWon(id, betId, taker, offerer, uint64(b.deadline + 1 + 1 days));
        settleAt(betId, b, 1401);
        assertEq(holder(), taker);
        assertEq(titleRes.text(TITLE_DNS, "holder"), TAKER);
        assertEq(titleRes.text(TITLE_DNS, "defences"), "0");
    }

    function test_title_lapsesUndefendedThenIsReclaimed() public {
        plainBet(true);
        uint64 exp = titleReg.getExpiry(uint256(id));
        vm.expectRevert(Titles.NotLapsed.selector);
        titles.vacate(id);

        vm.warp(exp); // expiry reached: the ENS name stops resolving, no grace
        assertEq(titleReg.getResolver("eth-close"), address(0));
        (address h,, bool held) = titles.status(id);
        assertEq(h, address(0));
        assertFalse(held);
        vm.expectEmit(address(titles));
        emit Titles.TitleLapsed(id, offerer, 0, exp);
        titles.vacate(id);

        plainBet(false); // the next winner in the topic claims it (revived by renew)
        assertEq(holder(), taker);
        assertEq(titleReg.getResolver("eth-close"), address(titleRes));
        assertEq(titleRes.text(TITLE_DNS, "holder"), TAKER);
    }

    function test_title_matchWithoutTheHolderIsIgnored() public {
        plainBet(true); // house holds
        IOddsBook.OfferInput memory i = input(address(atTime), aboveParams(1400), USD, USD, 120);
        i.challengeTo = bob;
        vm.prank(alice);
        uint256 offerId = book.postDirectedOffer(i, 0, id);
        uint256 betId = takeAs(bob, offerId, USD);
        IOddsBook.Bet memory b = book.getBet(betId);
        vm.expectEmit(address(titles));
        emit Titles.TitleMatchIgnored(id, betId, "the holder is not in this match");
        settleAt(betId, b, 1401);
        assertEq(holder(), offerer);
    }

    function test_title_flagOutsideTopicIsIgnored() public {
        plainBet(true);
        IOddsBook.OfferInput memory i =
            input(address(atTime), abi.encode(BTC, uint8(0), int256(1400) * WAD, int256(0)), USD, USD, 120);
        i.challengeTo = offerer;
        vm.prank(taker);
        uint256 offerId = book.postDirectedOffer(i, 0, id);
        uint256 betId = takeAs(offerer, offerId, USD);
        IOddsBook.Bet memory b = book.getBet(betId);
        vm.warp(b.deadline + 1);
        vm.expectEmit(address(titles));
        emit Titles.TitleMatchIgnored(id, betId, "bet is outside the title's topic");
        book.settle(betId, proof(none(), one(upd(BTC, usd8(1401), b.deadline))));
        assertEq(holder(), offerer);
    }

    function test_title_onlyHookReports() public {
        vm.expectRevert(Titles.OnlyHook.selector);
        titles.onBet(id, 1, offerer, taker, Outcome.Yes, address(atTime), aboveParams(1400));
    }

    function test_title_onlyOwnerCreatesAndTopicsAreUnique() public {
        vm.expectRevert();
        titles.createTitle("x", "x", address(atTime), BTC, 1 days, 5);
        vm.startPrank(owner);
        vm.expectRevert(Titles.TopicTaken.selector);
        titles.createTitle("eth-close-2", "dup", address(atTime), ETH, 1 days, 5);
        vm.expectRevert(Titles.BadLabel.selector);
        titles.createTitle("Bad.Label", "x", address(atTime), BTC, 1 days, 5);
        vm.expectRevert(Titles.ZeroAddress.selector);
        titles.setHook(address(0));
        vm.stopPrank();
        // D84: the owner can hand the hook over (a new record hook replaces the old one); nobody else can.
        vm.expectRevert();
        titles.setHook(address(1));
        vm.prank(owner);
        titles.setHook(address(1));
        assertEq(titles.hook(), address(1));
    }

    function test_title_failureNeverBlocksTheRecord() public {
        titleRes.setBroken(true);
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, 5 * USD);
        vm.expectEmit(address(hook));
        emit EnsRecordHook.TitlesCallFailed(betId);
        settleAt(betId, b, 1401);
        assertEq(resolver.text(HOUSE_DNS, "odds-record"), "v1 bets=1 won=1 lost=0 net=+4.90");
        assertEq(holder(), address(0));
    }

    // ------------------------------------------------------------ the hook

    function test_hook_carriesPriorRecordsAndServesLegacyBook() public {
        address legacy = makeAddr("legacyBook");
        EnsRecordHook h2 = new EnsRecordHook(address(book), legacy, new FixedPrior(), owner);
        (uint32 bets,,,, int128 net) = h2.records(offerer);
        assertEq(bets, 10);
        assertEq(net, 4_500_000);

        vm.expectRevert(EnsRecordHook.OnlyBook.selector);
        h2.onSettled(1, offerer, Outcome.Yes, USD, USD, 0);

        vm.prank(legacy);
        h2.onSettled(1, offerer, Outcome.No, 2 * USD, USD, 0);
        assertEq(h2.recordText(offerer), "v1 bets=11 won=6 lost=4 net=+2.50");

        vm.prank(legacy);
        vm.expectRevert(EnsRecordHook.OnlyBook.selector);
        h2.onBetSettled(
            IRecordHook.Settlement(1, offerer, taker, Outcome.Yes, USD, USD, 0, address(0), bytes32(0), address(0), "")
        );
    }

    function test_hook_nameOf() public view {
        assertEq(hook.nameOf(offerer), HOUSE);
        assertEq(hook.nameOf(taker), TAKER);
        assertEq(hook.nameOf(alice), "");
    }

    // ------------------------------------------------- D77: a department holds

    /// @notice D77: when the house holds a title, its department holds it. A department's wallet is a Privy
    /// server wallet: an account with code (EIP-7702 delegation to a smart account) that sends through a user
    /// operation, so `msg.sender` at the book is the wallet's own address. Titles needs no change for it: the
    /// holder is just an address, the name token stays with Titles, and nothing ever calls the holder. Here the
    /// department's code is INVALID, so any call to it (a callback, a token hook) would revert the test.
    function test_title_departmentWalletWithCodeHoldsDefendsAndRetakes() public {
        address dept = makeAddr("closing.agent");
        vm.etch(dept, hex"fe");
        MockResolver deptResolver = new MockResolver();
        deptResolver.allow(address(hook), true);
        // closing.agent.oddsdesk.eth
        bytes memory deptDns = hex"07636c6f73696e67056167656e74086f6464736465736b0365746800";
        vm.prank(owner);
        hook.link(dept, address(deptResolver), deptDns);
        usdc.mint(dept, 100 * USD);
        vm.prank(dept);
        usdc.approve(address(book), type(uint256).max);

        // Vacant: the department wins a plain bet in the topic and claims it.
        vm.prank(dept);
        uint256 offerId = book.postOffer(input(address(atTime), aboveParams(1400), 5 * USD, 5 * USD, 120));
        uint256 betId = takeAs(taker, offerId, 5 * USD);
        settleAt(betId, book.getBet(betId), 1401);
        assertEq(holder(), dept);
        assertEq(titleRes.text(TITLE_DNS, "holder"), "closing.agent.oddsdesk.eth");
        assertEq(titleRes.addr(TITLE_DNS, 60), abi.encodePacked(dept));

        // Defended as the taker of a person's challenge.
        IOddsBook.Bet memory b;
        (betId, b) = callout(taker, dept, 1400, id);
        settleAt(betId, b, 1399);
        assertEq(holder(), dept);
        assertEq(titleRes.text(TITLE_DNS, "defences"), "1");

        // A person beats the department in a title match and takes the title...
        (betId, b) = callout(taker, dept, 1400, id);
        settleAt(betId, b, 1401);
        assertEq(holder(), taker);

        // ...and the department challenges them back as the offerer and wins it back.
        (betId, b) = callout(dept, taker, 1400, id);
        settleAt(betId, b, 1401);
        assertEq(holder(), dept);
        assertEq(titleRes.text(TITLE_DNS, "holder"), "closing.agent.oddsdesk.eth");
        assertEq(titleRes.text(TITLE_DNS, "defences"), "0");
        // Three wins and one loss of $5 against $5 at a 1% fee, pushed straight to the wallet.
        assertEq(usdc.balanceOf(dept), 100 * USD + 3 * (5 * USD - 100_000) - 5 * USD);
    }
}
