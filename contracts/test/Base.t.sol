// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPyth} from "@pythnetwork/pyth-sdk-solidity/IPyth.sol";
import {PythStructs} from "@pythnetwork/pyth-sdk-solidity/PythStructs.sol";

import {OddsBook} from "../src/OddsBook.sol";
import {IOddsBook} from "../src/interfaces/IOddsBook.sol";
import {Outcome} from "../src/interfaces/ISettlementSource.sol";
import {PythHeadToHeadSource} from "../src/sources/PythHeadToHeadSource.sol";
import {PythAtTimeSource} from "../src/sources/PythAtTimeSource.sol";
import {PythTouchSource} from "../src/sources/PythTouchSource.sol";
import {EnsRecordHook, IPreviousRecords} from "../src/hooks/EnsRecordHook.sol";
import {MockUSDC, MockPythStrict, MockResolver} from "./mocks/Mocks.sol";

abstract contract Base is Test {
    bytes32 constant ETH = 0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace;
    bytes32 constant BTC = 0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43;
    uint64 constant GRACE = 600;
    uint64 constant NO_DATA_DELAY = 6 hours;
    uint256 constant MIN_TAKE = 500_000;
    uint256 constant HOOK_GAS = 350_000;
    uint256 constant USD = 1e6;
    int256 constant WAD = 1e18;
    bytes constant HOUSE_DNS = hex"05686f7573650b6f6464732d7a7a637667680365746800";

    MockUSDC usdc;
    MockPythStrict pyth;
    OddsBook book;
    PythHeadToHeadSource h2h;
    PythAtTimeSource atTime;
    PythTouchSource touch;
    EnsRecordHook hook;
    MockResolver resolver;

    address owner = makeAddr("owner");
    address treasury = makeAddr("treasury");
    address offerer = makeAddr("offerer");
    address taker = makeAddr("taker");
    address taker2 = makeAddr("taker2");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");

    function setUp() public virtual {
        vm.warp(1_790_000_000);
        usdc = new MockUSDC();
        pyth = new MockPythStrict(1);
        book = new OddsBook(IERC20(address(usdc)), owner, treasury, 100, 100 * USD, HOOK_GAS, MIN_TAKE);
        h2h = new PythHeadToHeadSource(IPyth(address(pyth)), address(book), GRACE, NO_DATA_DELAY);
        atTime = new PythAtTimeSource(IPyth(address(pyth)), address(book), GRACE, NO_DATA_DELAY);
        touch = new PythTouchSource(IPyth(address(pyth)), address(book), GRACE, NO_DATA_DELAY);
        hook = new EnsRecordHook(address(book), owner, IPreviousRecords(address(0)));
        resolver = new MockResolver();
        resolver.allow(address(hook), true);

        vm.startPrank(owner);
        book.setSource(address(h2h), true);
        book.setSource(address(atTime), true);
        book.setSource(address(touch), true);
        book.setRecordHook(hook);
        hook.link(offerer, address(resolver), HOUSE_DNS);
        vm.stopPrank();

        h2h.fund{value: 1 ether}();
        atTime.fund{value: 1 ether}();
        touch.fund{value: 1 ether}();

        address[7] memory people = [offerer, taker, taker2, alice, bob, carol, treasury];
        for (uint256 i; i < people.length; i++) {
            usdc.mint(people[i], 1_000 * USD);
            vm.prank(people[i]);
            usdc.approve(address(book), type(uint256).max);
        }
    }

    // ------------------------------------------------------------- helpers

    /// @dev A Pyth update for `id` at `t` (expo -8), whose previous update was one second earlier.
    function upd(bytes32 id, int256 priceUsd8, uint64 t) internal pure returns (bytes memory) {
        PythStructs.PriceFeed memory f;
        f.id = id;
        f.price = PythStructs.Price(int64(priceUsd8), 1, -8, t);
        f.emaPrice = f.price;
        return abi.encode(f, t - 1);
    }

    function one(bytes memory u) internal pure returns (bytes[] memory a) {
        a = new bytes[](1);
        a[0] = u;
    }

    function two(bytes memory u, bytes memory v) internal pure returns (bytes[] memory a) {
        a = new bytes[](2);
        a[0] = u;
        a[1] = v;
    }

    function none() internal pure returns (bytes[] memory a) {}

    function proof(bytes[] memory start, bytes[] memory end) internal pure returns (bytes memory) {
        return abi.encode(start, end);
    }

    /// @dev $ with 8 decimals, e.g. usd8(1378) = 1378_00000000.
    function usd8(int256 dollars) internal pure returns (int256) {
        return dollars * 1e8;
    }

    function aboveParams(int256 dollars) internal pure returns (bytes memory) {
        return abi.encode(ETH, uint8(0), dollars * WAD, int256(0));
    }

    function input(address source, bytes memory params, uint256 o, uint256 t, uint64 duration)
        internal
        view
        returns (IOddsBook.OfferInput memory)
    {
        return IOddsBook.OfferInput({
            source: source,
            params: params,
            offererStake: o,
            takerStake: t,
            expiresAt: uint64(block.timestamp + 300),
            deadline: 0,
            duration: duration,
            challengeTo: address(0)
        });
    }

    function post(IOddsBook.OfferInput memory i) internal returns (uint256 id) {
        vm.prank(offerer);
        id = book.postOffer(i);
    }

    function takeAs(address who, uint256 offerId, uint256 amount) internal returns (uint256 betId) {
        vm.prank(who);
        betId = book.take(offerId, amount);
    }

    /// @dev Offer "ETH above $level at the bell" 1:1 for `stake`, taken in full. Returns the bet.
    function aboveBet(int256 level, uint256 stake) internal returns (uint256 betId, IOddsBook.Bet memory b) {
        uint256 offerId = post(input(address(atTime), aboveParams(level), stake, stake, 120));
        betId = takeAs(taker, offerId, stake);
        b = book.getBet(betId);
    }

    function endProof(int256 priceUsd8, uint64 t) internal pure returns (bytes memory) {
        return proof(none(), one(upd(ETH, priceUsd8, t)));
    }
}
