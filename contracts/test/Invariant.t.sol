// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {PythStructs} from "@pythnetwork/pyth-sdk-solidity/PythStructs.sol";

import {Base} from "./Base.t.sol";
import {OddsBook} from "../src/OddsBook.sol";
import {IOddsBook} from "../src/interfaces/IOddsBook.sol";
import {PythAtTimeSource} from "../src/sources/PythAtTimeSource.sol";
import {MockUSDC} from "./mocks/Mocks.sol";

/// @dev Drives the book with random offers, partial takes, cancels, expiries, side bets, settlements (yes, no,
/// tie, no data), blocked recipients and claims.
contract Handler is Test {
    bytes32 constant ETH = 0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace;
    uint256 constant USD = 1e6;

    OddsBook immutable book;
    MockUSDC immutable usdc;
    PythAtTimeSource immutable src;
    address[] public actors;
    uint256[] public offerIds;
    uint256[] public betIds;
    uint256 public now_;
    mapping(bytes32 => uint256) public calls;

    constructor(OddsBook book_, MockUSDC usdc_, PythAtTimeSource src_, address[] memory actors_) {
        book = book_;
        usdc = usdc_;
        src = src_;
        actors = actors_;
        now_ = block.timestamp;
    }

    modifier tick() {
        vm.warp(now_);
        _;
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function offerCount() external view returns (uint256) {
        return offerIds.length;
    }

    function betCount() external view returns (uint256) {
        return betIds.length;
    }

    function _actor(uint256 s) internal view returns (address) {
        return actors[s % actors.length];
    }

    function post(uint256 who, uint256 o, uint256 t, uint256 dur) external tick {
        o = bound(o, USD / 2, 40 * USD);
        t = bound(t, USD / 2, 40 * USD);
        dur = bound(dur, 60, 3600);
        IOddsBook.OfferInput memory i = IOddsBook.OfferInput({
            source: address(src),
            params: abi.encode(ETH, uint8(0), int256(1400e18), int256(0)),
            offererStake: o,
            takerStake: t,
            expiresAt: uint64(block.timestamp + 600),
            deadline: 0,
            duration: uint64(dur),
            challengeTo: address(0)
        });
        vm.prank(_actor(who));
        offerIds.push(book.postOffer(i));
        calls["post"]++;
    }

    function take(uint256 who, uint256 idx, uint256 amount) external tick {
        if (offerIds.length == 0) return;
        uint256 id = offerIds[idx % offerIds.length];
        IOddsBook.Offer memory o = book.getOffer(id);
        if (!o.open) return;
        amount = bound(amount, 1, o.takerRemaining);
        address a = _actor(who);
        if (a == o.offerer) a = _actor(who + 1);
        vm.prank(a);
        try book.take(id, amount) returns (uint256 betId) {
            betIds.push(betId);
            calls["take"]++;
        } catch {}
    }

    function cancel(uint256 idx) external tick {
        if (offerIds.length == 0) return;
        uint256 id = offerIds[idx % offerIds.length];
        IOddsBook.Offer memory o = book.getOffer(id);
        if (!o.open) return;
        vm.prank(o.offerer);
        book.cancelOffer(id);
        calls["cancel"]++;
    }

    function expire(uint256 idx) external tick {
        if (offerIds.length == 0) return;
        uint256 id = offerIds[idx % offerIds.length];
        try book.expireOffer(id) {
            calls["expire"]++;
        } catch {}
    }

    function side(uint256 who, uint256 idx, bool onYes, uint256 amount) external tick {
        if (betIds.length == 0) return;
        amount = bound(amount, 1, 30 * USD);
        vm.prank(_actor(who));
        try book.sideBet(betIds[idx % betIds.length], onYes, amount) {
            calls["side"]++;
        } catch {}
    }

    function settle(uint256 idx, uint256 mode) external tick {
        if (betIds.length == 0) return;
        uint256 id = betIds[idx % betIds.length];
        IOddsBook.Bet memory b = book.getBet(id);
        if (b.status != IOddsBook.BetStatus.Live || block.timestamp < b.deadline) return;
        mode = mode % 4;
        bytes memory proof;
        if (mode < 3) {
            int64 price = mode == 0 ? int64(1401e8) : mode == 1 ? int64(1399e8) : int64(1400e8);
            PythStructs.PriceFeed memory f;
            f.id = ETH;
            f.price = PythStructs.Price(price, 1, -8, b.deadline);
            f.emaPrice = f.price;
            bytes[] memory end = new bytes[](1);
            end[0] = abi.encode(f, b.deadline - 1);
            proof = abi.encode(new bytes[](0), end);
        } else if (block.timestamp <= uint256(b.deadline) + src.NO_DATA_DELAY()) {
            return;
        }
        book.settle(id, proof);
        calls["settle"]++;
    }

    function claimSide(uint256 who, uint256 idx) external tick {
        if (betIds.length == 0) return;
        vm.prank(_actor(who));
        try book.claimSide(betIds[idx % betIds.length]) {
            calls["claimSide"]++;
        } catch {}
    }

    function claim(uint256 who) external tick {
        vm.prank(_actor(who));
        try book.claim() {
            calls["claim"]++;
        } catch {}
    }

    function setBlocked(uint256 who, bool b) external tick {
        usdc.setBlocked(_actor(who), b);
    }

    function warp(uint256 secs) external {
        now_ += bound(secs, 1, 7 hours);
        vm.warp(now_);
    }
}

contract InvariantTest is Base {
    Handler handler;
    address[] actors;

    function setUp() public override {
        super.setUp();
        actors = [offerer, taker, taker2, alice, bob, carol];
        for (uint256 i; i < actors.length; i++) {
            usdc.mint(actors[i], 1_000_000 * USD);
        }
        handler = new Handler(book, usdc, atTime, actors);
        for (uint256 i; i < actors.length; i++) {
            vm.prank(actors[i]);
            usdc.approve(address(book), type(uint256).max);
        }
        targetContract(address(handler));
    }

    /// @notice USDC held = unmatched offer stakes + live bet pots + side pools still held + claimable credits.
    function invariant_escrowEqualsOpenStakes() public view {
        uint256 sum;
        for (uint256 i = 1; i < book.nextOfferId(); i++) {
            sum += book.getOffer(i).offererRemaining;
        }
        for (uint256 i = 1; i < book.nextBetId(); i++) {
            IOddsBook.Bet memory b = book.getBet(i);
            if (b.status == IOddsBook.BetStatus.Live) sum += uint256(b.offererStake) + b.takerStake;
            sum += b.sideLeft;
        }
        for (uint256 i; i < actors.length; i++) {
            sum += book.claimable(actors[i]);
        }
        sum += book.claimable(treasury);
        assertEq(usdc.balanceOf(address(book)), sum);
    }

    /// @notice Closed offers hold nothing; side pools never hold more than was staked.
    function invariant_closedOffersEmptyAndSidesBounded() public view {
        for (uint256 i = 1; i < book.nextOfferId(); i++) {
            IOddsBook.Offer memory o = book.getOffer(i);
            if (!o.open) assertEq(o.offererRemaining, 0);
        }
        for (uint256 i = 1; i < book.nextBetId(); i++) {
            IOddsBook.Bet memory b = book.getBet(i);
            assertLe(b.sideLeft, uint256(b.sideYes) + b.sideNo);
        }
    }

    /// @notice The handler really reaches every money path (a fixed walk through it, then the invariant).
    function test_handlerWalk() public {
        handler.post(0, 30 * USD, 10 * USD, 600);
        handler.post(1, 7 * USD, 3 * USD, 600);
        handler.take(2, 0, 4 * USD);
        handler.take(3, 0, 6 * USD);
        handler.take(0, 1, 1 * USD);
        handler.side(3, 0, true, 5 * USD);
        handler.side(4, 0, false, 2 * USD);
        handler.side(5, 1, false, 1 * USD);
        handler.setBlocked(0, true);
        handler.warp(7 hours);
        handler.settle(0, 0); // Yes, offerer blocked -> claimable
        handler.settle(1, 1); // No
        handler.settle(2, 3); // no data after grace -> refund
        handler.claimSide(3, 0);
        handler.claimSide(5, 1);
        handler.expire(1);
        handler.setBlocked(0, false);
        handler.claim(0);
        assertEq(handler.calls("take"), 3);
        assertEq(handler.calls("settle"), 3);
        assertEq(handler.calls("claimSide"), 2);
        assertEq(handler.calls("expire"), 1);
        assertEq(handler.calls("claim"), 1);
        invariant_escrowEqualsOpenStakes();
    }
}
