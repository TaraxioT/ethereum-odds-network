// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPyth} from "@pythnetwork/pyth-sdk-solidity/IPyth.sol";

import {Base} from "./Base.t.sol";
import {OddsBook} from "../src/OddsBook.sol";
import {IOddsBook} from "../src/interfaces/IOddsBook.sol";
import {IRecordHook} from "../src/interfaces/IRecordHook.sol";
import {PythAtTimeSource} from "../src/sources/PythAtTimeSource.sol";
import {EnsRecordHook, IPriorRecords} from "../src/hooks/EnsRecordHook.sol";
import {Titles, ITitlesPrior} from "../src/titles/Titles.sol";
import {IEnsRegistryV2, IEnsResolverV2} from "../src/interfaces/IEnsV2.sol";
import {MockResolver, MockEnsRegistry, MockAddrResolver, MockResolvingResolver} from "./mocks/Mocks.sol";

/// @dev The hook before D84 as the new one sees it: offerer-only stats and its links.
contract OffererOnlyPrior is IPriorRecords {
    mapping(address => uint32[4]) internal _counts;
    mapping(address => int128) internal _net;
    mapping(address => address) internal _resolver;
    mapping(address => bytes) internal _dns;

    function set(address a, uint32 bets, uint32 won, uint32 lost, uint32 refunded, int128 net) external {
        _counts[a] = [bets, won, lost, refunded];
        _net[a] = net;
    }

    function setLink(address a, address resolver, bytes calldata dns) external {
        _resolver[a] = resolver;
        _dns[a] = dns;
    }

    function records(address a) external view returns (uint32, uint32, uint32, uint32, int128) {
        uint32[4] memory c = _counts[a];
        return (c[0], c[1], c[2], c[3], _net[a]);
    }

    function linkOf(address a) external view returns (address, bytes memory) {
        return (_resolver[a], _dns[a]);
    }
}

/// @notice D84: both sides of every bet get an `odds-record`; stats and links carry on from the previous hook;
/// takers' bets settled before the hook are backfilled from the book; a new Titles imports its predecessor.
contract TakerRecordsTest is Base {
    bytes constant TAKER_DNS = hex"0574616b65720b6f6464732d7a7a637667680365746800"; // taker.odds-zzcvgh.eth
    bytes constant TITLE_DNS = hex"096574682d636c6f7365057469746c650b6f6464732d7a7a637667680365746800";
    bytes constant HALL_DNS = hex"0b6574682d636c6f73652d310468616c6c0b6f6464732d7a7a637667680365746800";
    string constant HALL_NAME = "eth-close-1.hall.odds-zzcvgh.eth";

    MockResolver takerResolver;

    function setUp() public override {
        super.setUp();
        takerResolver = new MockResolver();
        takerResolver.allow(address(hook), true);
        vm.prank(owner);
        hook.link(taker, address(takerResolver), TAKER_DNS);
    }

    // ------------------------------------------------------------- helpers

    function offererText() internal view returns (string memory) {
        return resolver.text(HOUSE_DNS, "odds-record");
    }

    function takerText() internal view returns (string memory) {
        return takerResolver.text(TAKER_DNS, "odds-record");
    }

    /// @dev Offerer bets ETH above $1400 at `o` against the taker's `t`; settles at `price` (1401 offerer wins,
    /// 1399 taker wins, 1400 refunds).
    function bet(address who, uint256 o, uint256 t, int256 price) internal returns (uint256 betId) {
        uint256 offerId = post(input(address(atTime), aboveParams(1400), o, t, 120));
        betId = takeAs(who, offerId, t);
        IOddsBook.Bet memory b = book.getBet(betId);
        vm.warp(b.deadline + 1);
        book.settle(betId, endProof(usd8(price), b.deadline));
    }

    function live(address who) internal returns (uint256 betId) {
        uint256 offerId = post(input(address(atTime), aboveParams(1400), USD, USD, 120));
        betId = takeAs(who, offerId, USD);
    }

    function stats(EnsRecordHook h, address a) internal view returns (bytes memory) {
        (uint32 b, uint32 w, uint32 l, uint32 r, int128 n) = h.records(a);
        return abi.encode(b, w, l, r, n);
    }

    function s(uint32 b, uint32 w, uint32 l, uint32 r, int128 n) internal pure returns (bytes memory) {
        return abi.encode(b, w, l, r, n);
    }

    // ---------------------------------------------------- both sides written

    function test_takerWin_bothRecordsWritten() public {
        uint256 betId = bet(taker, 10 * USD, 10 * USD, 1399); // taker wins the offerer's $10 less the $0.20 fee
        assertEq(takerText(), "v1 bets=1 won=1 lost=0 net=+9.80");
        assertEq(offererText(), "v1 bets=1 won=0 lost=1 net=-10.00");
        assertEq(stats(hook, taker), s(1, 1, 0, 0, 9_800_000));
        assertTrue(hook.takerCounted(betId));
    }

    function test_takerLoss_bothRecordsWritten() public {
        bet(taker, 10 * USD, 10 * USD, 1401);
        assertEq(takerText(), "v1 bets=1 won=0 lost=1 net=-10.00");
        assertEq(offererText(), "v1 bets=1 won=1 lost=0 net=+9.80");
    }

    function test_refund_countsForBoth() public {
        bet(taker, 10 * USD, 10 * USD, 1400);
        assertEq(takerText(), "v1 bets=1 won=0 lost=0 net=+0.00");
        assertEq(offererText(), "v1 bets=1 won=0 lost=0 net=+0.00");
        assertEq(stats(hook, taker), s(1, 0, 0, 1, 0));
    }

    /// @notice At uneven odds the taker's net mirrors the offerer's: the winner takes the loser's stake less the
    /// 1% fee on the pot ($30 against $10: pot $40, fee $0.40).
    function test_unevenOdds_netMirrors() public {
        bet(taker, 30 * USD, 10 * USD, 1399); // taker wins $30 - $0.40
        assertEq(takerText(), "v1 bets=1 won=1 lost=0 net=+29.60");
        assertEq(offererText(), "v1 bets=1 won=0 lost=1 net=-30.00");
        bet(taker, 30 * USD, 10 * USD, 1401); // offerer wins $10 - $0.40
        assertEq(takerText(), "v1 bets=2 won=1 lost=1 net=+19.60");
        assertEq(offererText(), "v1 bets=2 won=1 lost=1 net=-20.40");
    }

    function test_unlinkedTaker_countedNotWrittenThenSynced() public {
        uint256 offerId = post(input(address(atTime), aboveParams(1400), USD, USD, 120));
        uint256 betId = takeAs(taker2, offerId, USD);
        IOddsBook.Bet memory b = book.getBet(betId);
        vm.warp(b.deadline + 1);
        vm.expectEmit(address(hook));
        emit EnsRecordHook.RecordUpdated(taker2, "v1 bets=1 won=1 lost=0 net=+0.98", false);
        vm.expectEmit(address(book));
        emit IOddsBook.RecordWritten(betId, offerer); // the offerer's record still lands
        book.settle(betId, endProof(usd8(1399), b.deadline));
        assertEq(stats(hook, taker2), s(1, 1, 0, 0, 980_000));

        MockResolver r2 = new MockResolver();
        r2.allow(address(hook), true);
        vm.prank(owner);
        hook.link(taker2, address(r2), TAKER_DNS);
        assertTrue(hook.sync(taker2));
        assertEq(r2.text(TAKER_DNS, "odds-record"), "v1 bets=1 won=1 lost=0 net=+0.98");
    }

    // ----------------------------------------------------------- from PRIOR

    function test_statsAndLinksCarryOnFromPrior() public {
        OffererOnlyPrior prior = new OffererOnlyPrior();
        prior.set(taker, 10, 6, 3, 1, 4_500_000); // as an offerer, before D84
        prior.setLink(taker, address(takerResolver), TAKER_DNS);
        EnsRecordHook h = new EnsRecordHook(address(book), address(0), IPriorRecords(address(prior)), owner);
        takerResolver.allow(address(h), true);
        resolver.allow(address(h), true);
        vm.startPrank(owner);
        h.link(offerer, address(resolver), HOUSE_DNS);
        book.setRecordHook(h);
        vm.stopPrank();

        // Before any bet here: PRIOR's stats and name show through.
        assertEq(stats(h, taker), s(10, 6, 3, 1, 4_500_000));
        assertEq(h.nameOf(taker), "taker.odds-zzcvgh.eth");
        assertFalse(h.linkedHere(taker));

        bet(taker, 10 * USD, 10 * USD, 1399); // +9.80, written through PRIOR's link
        assertEq(takerText(), "v1 bets=11 won=7 lost=3 net=+14.30");
        assertEq(stats(h, taker), s(11, 7, 3, 1, 14_300_000));

        // A link here wins over PRIOR's; unlink stops writes even though PRIOR still has a link.
        MockResolver moved = new MockResolver();
        moved.allow(address(h), true);
        vm.prank(owner);
        h.link(taker, address(moved), TAKER_DNS);
        assertTrue(h.sync(taker));
        assertEq(moved.text(TAKER_DNS, "odds-record"), "v1 bets=11 won=7 lost=3 net=+14.30");
        vm.prank(owner);
        h.unlink(taker);
        (address res,) = h.linkOf(taker);
        assertEq(res, address(0));
        assertEq(h.nameOf(taker), "");
        assertFalse(h.sync(taker));
    }

    // ------------------------------------------------------------- backfill

    function test_backfillTakers_countsEachSettledBetOnce() public {
        // Settled while the book still reported to the old hook.
        uint256 won = bet(taker, 10 * USD, 10 * USD, 1399);
        uint256 refunded = bet(taker, 10 * USD, 10 * USD, 1400);
        uint256 pending = live(taker);

        EnsRecordHook h = new EnsRecordHook(address(book), address(0), IPriorRecords(address(0)), owner);
        takerResolver.allow(address(h), true);
        vm.startPrank(owner);
        h.link(taker, address(takerResolver), TAKER_DNS);
        book.setRecordHook(h);
        vm.stopPrank();

        // Settled through the new hook: counted at settlement, skipped by the backfill.
        uint256 lost = bet(taker, 10 * USD, 10 * USD, 1401);
        assertEq(stats(h, taker), s(1, 0, 1, 0, -10_000_000));

        uint256[] memory ids = new uint256[](3);
        (ids[0], ids[1], ids[2]) = (won, refunded, lost);
        vm.expectEmit(address(h));
        emit EnsRecordHook.TakerBackfilled(won, taker);
        h.backfillTakers(ids);
        assertEq(stats(h, taker), s(3, 1, 1, 1, -200_000));
        assertEq(takerText(), "v1 bets=3 won=1 lost=1 net=-0.20");

        h.backfillTakers(ids); // again: nothing changes
        assertEq(stats(h, taker), s(3, 1, 1, 1, -200_000));

        uint256[] memory open = new uint256[](1);
        open[0] = pending;
        vm.expectRevert(abi.encodeWithSelector(EnsRecordHook.NotSettled.selector, pending));
        h.backfillTakers(open);
    }

    // ----------------------------------------------------------- gas budget

    /// @notice The worst settlement on Sepolia fits the live book's HOOK_GAS (4,000,000): both `odds-record`
    /// writes, a `marked-by` write, and a title claimed with its first five records. Each resolver write here
    /// burns 300k gas, about twice a first `odds-record` write measured on Sepolia (≈157k, EIP-8037).
    function test_hookGas_bothWritesMarkAndTitleClaimFitIn4M() public {
        OddsBook big = new OddsBook(IERC20(address(usdc)), owner, treasury, 100, 100 * USD, 4_000_000, 0);
        PythAtTimeSource src = new PythAtTimeSource(IPyth(address(pyth)), address(big), GRACE);
        src.fund{value: 1 ether}();
        EnsRecordHook h = new EnsRecordHook(address(big), address(0), IPriorRecords(address(0)), owner);
        MockEnsRegistry titleReg = new MockEnsRegistry();
        MockEnsRegistry hallReg = new MockEnsRegistry();
        MockAddrResolver titleRes = new MockAddrResolver();
        MockAddrResolver hallRes = new MockAddrResolver();
        Titles t = new Titles(
            owner,
            IEnsRegistryV2(address(titleReg)),
            IEnsResolverV2(address(titleRes)),
            IEnsRegistryV2(address(hallReg)),
            IEnsResolverV2(address(hallRes)),
            "title.odds-zzcvgh.eth",
            "hall.odds-zzcvgh.eth",
            ITitlesPrior(address(0))
        );
        titleReg.setRoot(address(t), true);
        titleRes.allow(address(t), true);
        resolver.allow(address(h), true);
        takerResolver.allow(address(h), true);
        resolver.setBurn(300_000);
        takerResolver.setBurn(300_000);
        titleRes.setBurn(300_000);
        vm.startPrank(owner);
        big.setSource(address(src), true);
        big.setRecordHook(h);
        h.link(offerer, address(resolver), HOUSE_DNS);
        h.link(taker, address(takerResolver), TAKER_DNS);
        t.setHook(address(h));
        h.setTitles(t);
        bytes32 id = t.createTitle("eth-close", "Best on where ETH closes", address(src), ETH, 1 days, 5);
        vm.stopPrank();
        vm.prank(offerer);
        usdc.approve(address(big), type(uint256).max);
        vm.prank(taker);
        usdc.approve(address(big), type(uint256).max);

        // A callout flagged with the vacant title; the taker (its target) wins: records, mark and claim.
        IOddsBook.OfferInput memory i = input(address(src), aboveParams(1400), 5 * USD, 5 * USD, 120);
        i.challengeTo = taker;
        vm.prank(offerer);
        uint256 offerId = big.postDirectedOffer(i, 0, id);
        vm.prank(taker);
        uint256 betId = big.take(offerId, 5 * USD);
        IOddsBook.Bet memory b = big.getBet(betId);
        vm.warp(b.deadline + 1);
        vm.expectEmit(address(big));
        emit IOddsBook.RecordWritten(betId, offerer);
        uint256 before = gasleft();
        big.settle(betId, endProof(usd8(1399), b.deadline));
        emit log_named_uint("settle gas: two records, a mark, a title claim (300k per write)", before - gasleft());

        assertEq(takerText(), "v1 bets=1 won=1 lost=0 net=+4.90");
        assertEq(offererText(), "v1 bets=1 won=0 lost=1 net=-5.00");
        assertEq(resolver.text(HOUSE_DNS, "marked-by"), "taker.odds-zzcvgh.eth");
        (address holder,, bool held) = t.status(id);
        assertTrue(held);
        assertEq(holder, taker);
        assertEq(titleRes.text(TITLE_DNS, "holder"), "taker.odds-zzcvgh.eth");
    }

    // ------------------------------------------------------- Titles import

    MockResolvingResolver oldHallRes;
    MockEnsRegistry newHallReg;
    MockAddrResolver newTitleRes;
    MockAddrResolver newHallRes;

    /// @dev The Titles in service: eth-close held by the offerer after one defence, which crowned it (crownAt 1);
    /// btc-close vacant.
    function oldTitles() internal returns (Titles old, bytes32 id, bytes32 vacant) {
        MockEnsRegistry oldTitleReg = new MockEnsRegistry();
        MockEnsRegistry oldHallReg = new MockEnsRegistry();
        MockAddrResolver oldTitleRes = new MockAddrResolver();
        oldHallRes = new MockResolvingResolver();
        old = new Titles(
            owner,
            IEnsRegistryV2(address(oldTitleReg)),
            IEnsResolverV2(address(oldTitleRes)),
            IEnsRegistryV2(address(oldHallReg)),
            IEnsResolverV2(address(oldHallRes)),
            "title.odds-zzcvgh.eth",
            "hall.odds-zzcvgh.eth",
            ITitlesPrior(address(0))
        );
        oldTitleReg.setRoot(address(old), true);
        oldHallReg.setRoot(address(old), true);
        oldTitleRes.allow(address(old), true);
        oldHallRes.allow(address(old), true);
        oldHallRes.setNode(HALL_DNS, vm.ensNamehash(HALL_NAME));
        vm.startPrank(owner);
        old.setHook(address(hook));
        hook.setTitles(old);
        id = old.createTitle("eth-close", "Best on where ETH closes", address(atTime), ETH, 1 days, 1);
        vacant = old.createTitle("btc-close", "Best on where BTC closes", address(atTime), BTC, 1 days, 5);
        vm.stopPrank();

        bet(taker, 5 * USD, 5 * USD, 1401); // the offerer wins the vacant title
        // A title match: the offerer calls out the taker and defends.
        IOddsBook.OfferInput memory i = input(address(atTime), aboveParams(1400), 5 * USD, 5 * USD, 120);
        i.challengeTo = taker;
        vm.prank(offerer);
        uint256 offerId = book.postDirectedOffer(i, 0, id);
        uint256 betId = takeAs(taker, offerId, 5 * USD);
        IOddsBook.Bet memory b = book.getBet(betId);
        vm.warp(b.deadline + 1);
        book.settle(betId, endProof(usd8(1401), b.deadline));
    }

    function newTitles(Titles old) internal returns (Titles t) {
        MockEnsRegistry titleReg = new MockEnsRegistry();
        newHallReg = new MockEnsRegistry();
        newTitleRes = new MockAddrResolver();
        newHallRes = new MockAddrResolver();
        t = new Titles(
            owner,
            IEnsRegistryV2(address(titleReg)),
            IEnsResolverV2(address(newTitleRes)),
            IEnsRegistryV2(address(newHallReg)),
            IEnsResolverV2(address(newHallRes)),
            "title.odds-zzcvgh.eth",
            "hall.odds-zzcvgh.eth",
            ITitlesPrior(address(old))
        );
        titleReg.setRoot(address(t), true);
        newHallReg.setRoot(address(t), true);
        newTitleRes.allow(address(t), true);
        newHallRes.allow(address(t), true);
    }

    function test_titlesImport_holderLeaseDefencesAndHall() public {
        (Titles old, bytes32 id, bytes32 vacant) = oldTitles();
        (address oldHolder, uint64 oldExpiry, bool oldHeld) = old.status(id);
        assertTrue(oldHeld);
        assertEq(old.getTitle(id).champions, 1);

        Titles t = newTitles(old);
        assertEq(t.namehash(HALL_DNS), vm.ensNamehash(HALL_NAME));
        vm.expectRevert(); // owner only
        t.importTitles();
        vm.startPrank(owner);
        t.setHook(address(hook));
        assertEq(t.importTitles(), 2);
        vm.stopPrank();

        (address holder, uint64 expiry, bool held) = t.status(id);
        assertTrue(held);
        assertEq(holder, oldHolder);
        assertEq(holder, offerer);
        assertEq(expiry, oldExpiry);
        Titles.Title memory nt = t.getTitle(id);
        assertEq(nt.defences, 1);
        assertTrue(nt.crowned);
        assertEq(nt.champions, 1);
        assertEq(nt.lease, 1 days);
        assertEq(newTitleRes.text(TITLE_DNS, "holder"), "house.odds-zzcvgh.eth");
        assertEq(newTitleRes.text(TITLE_DNS, "defences"), "1");
        assertEq(newTitleRes.text(TITLE_DNS, "topic"), "Best on where ETH closes");
        assertEq(newTitleRes.addr(TITLE_DNS, 60), abi.encodePacked(offerer));
        // The Hall entry, copied from the old Hall resolver and registered for good.
        assertEq(newHallReg.getExpiry(uint256(keccak256("eth-close-1"))), type(uint64).max);
        assertEq(newHallRes.text(HALL_DNS, "citation"), oldHallRes.text(HALL_DNS, "citation"));
        assertGt(bytes(newHallRes.text(HALL_DNS, "citation")).length, 0);
        assertEq(newHallRes.text(HALL_DNS, "holder"), "house.odds-zzcvgh.eth");
        assertEq(newHallRes.addr(HALL_DNS, 60), abi.encodePacked(offerer));
        // The vacant title comes over vacant, with its terms.
        (address vh,, bool vheld) = t.status(vacant);
        assertFalse(vheld);
        assertEq(vh, address(0));
        assertEq(t.titleOfTopic(keccak256(abi.encode(address(atTime), BTC))), vacant);

        vm.prank(owner);
        assertEq(t.importTitles(), 0); // once only
    }
}
