// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IPyth} from "@pythnetwork/pyth-sdk-solidity/IPyth.sol";

import {Outcome} from "../interfaces/ISettlementSource.sol";
import {PythSourceBase} from "./PythSourceBase.sol";

/// @title PythTouchSource
/// @notice "Touch" (wick) and "big move" questions: Yes as soon as anyone proves one price update between the
/// start and the deadline that crossed the line. No proof by `deadline + NO_DATA_DELAY` settles No.
/// Side bets are refused: a crossing decides the bet before the deadline, so a late side bet could be placed
/// after the answer is known.
/// params = abi.encode(bytes32 feed, uint8 kind, int256 x)
///   kind 0 TouchAbove:    Yes if some price >= x   (x = level, 18 decimals)
///   kind 1 TouchBelow:    Yes if some price <= x
///   kind 2 MoveEitherPct: Yes if some price moved at least x bps (either way) from the start price
/// proof  = abi.encode(bytes[] startUpdate, bytes[] touchUpdate); startUpdate only for MoveEitherPct (else empty).
/// The touch update may be any update with startAt <= publishTime <= deadline (so a stale price from before the
/// start can't count). The start price is the first update at or after `startAt` (within GRACE).
/// A proof that does not cross reverts; it never settles No.
contract PythTouchSource is PythSourceBase {
    uint8 public constant TOUCH_ABOVE = 0;
    uint8 public constant TOUCH_BELOW = 1;
    uint8 public constant MOVE_EITHER_PCT = 2;

    error NotTouched();

    constructor(IPyth pyth, address book, uint64 grace, uint64 noDataDelay)
        PythSourceBase(pyth, book, grace, noDataDelay)
    {}

    function checkParams(bytes calldata params) external pure {
        (bytes32 feed, uint8 kind, int256 x) = abi.decode(params, (bytes32, uint8, int256));
        if (feed == bytes32(0) || x <= 0 || kind > MOVE_EITHER_PCT) revert BadParams();
    }

    /// @notice No side pool: a crossing can settle the bet before the side pool would close.
    function sideBetsAllowed() external pure override returns (bool) {
        return false;
    }

    function resolve(bytes calldata params, uint64 startAt, uint64 deadline, bytes calldata proof)
        external
        onlyBook
        returns (Outcome)
    {
        if (proof.length == 0) return _noData(deadline, Outcome.No);
        (bytes32 feed, uint8 kind, int256 x) = abi.decode(params, (bytes32, uint8, int256));
        (bytes[] memory startData, bytes[] memory touchData) = _decodeProof(proof);

        int256 p = _wad(_priceWithin(touchData, feed, startAt, deadline));
        bool touched;
        if (kind == TOUCH_ABOVE) {
            touched = p >= x;
        } else if (kind == TOUCH_BELOW) {
            touched = p <= x;
        } else {
            int256 s = _wadAt(startData, feed, startAt);
            if (s <= 0) return Outcome.Refund;
            int256 move = p > s ? p - s : s - p;
            touched = move * 10_000 >= s * x;
        }
        if (!touched) revert NotTouched();
        return Outcome.Yes;
    }
}
