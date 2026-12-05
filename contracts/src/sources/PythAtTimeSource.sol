// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IPyth} from "@pythnetwork/pyth-sdk-solidity/IPyth.sol";
import {PythStructs} from "@pythnetwork/pyth-sdk-solidity/PythStructs.sol";

import {Outcome} from "../interfaces/ISettlementSource.sol";
import {PythSourceBase} from "./PythSourceBase.sol";

/// @title PythAtTimeSource
/// @notice The price at the bell: above/below a level, inside a range, or up/down by a percentage from the start.
/// params = abi.encode(bytes32 feed, uint8 kind, int256 a, int256 b)
///   kind 0 Above:   Yes if price > a          (a = level, 18 decimals; b unused)
///   kind 1 Below:   Yes if price < a
///   kind 2 Between: Yes if a < price < b      (a < b, both 18 decimals)
///   kind 3 UpPct:   Yes if price rose more than a bps from the start price      (b unused)
///   kind 4 DownPct: Yes if price fell more than a bps from the start price (a < 10000)
/// proof  = abi.encode(bytes[] startUpdate, bytes[] endUpdate); startUpdate only for UpPct/DownPct (else empty).
/// The end price is the first update at or after `deadline` (within GRACE); the start price the first at or
/// after `startAt` (within GRACE). Exactly on a line refunds. No proof by `deadline + NO_DATA_DELAY` refunds.
contract PythAtTimeSource is PythSourceBase {
    uint8 public constant ABOVE = 0;
    uint8 public constant BELOW = 1;
    uint8 public constant BETWEEN = 2;
    uint8 public constant UP_PCT = 3;
    uint8 public constant DOWN_PCT = 4;

    struct Q {
        bytes32 feed;
        uint8 kind;
        int256 a;
        int256 b;
    }

    constructor(IPyth pyth, address book, uint64 grace, uint64 noDataDelay)
        PythSourceBase(pyth, book, grace, noDataDelay)
    {}

    function checkParams(bytes calldata params) external pure {
        (bytes32 feed, uint8 kind, int256 a, int256 b) = abi.decode(params, (bytes32, uint8, int256, int256));
        if (feed == bytes32(0) || a <= 0) revert BadParams();
        if (kind == BETWEEN) {
            if (b <= a) revert BadParams();
        } else if (kind == DOWN_PCT) {
            if (a >= 10_000) revert BadParams();
        } else if (kind > DOWN_PCT) {
            revert BadParams();
        }
    }

    function resolve(bytes calldata params, uint64 startAt, uint64 deadline, bytes calldata proof)
        external
        onlyBook
        returns (Outcome)
    {
        if (proof.length == 0) return _noData(deadline, Outcome.Refund);
        Q memory q = abi.decode(params, (Q)); // same encoding as (bytes32, uint8, int256, int256)
        (bytes[] memory startData, bytes[] memory endData) = _decodeProof(proof);

        int256 p = _wadAt(endData, q.feed, deadline);
        if (q.kind == ABOVE) return _cmp(p, q.a);
        if (q.kind == BELOW) return _cmp(q.a, p);
        if (q.kind == BETWEEN) {
            if (p == q.a || p == q.b) return Outcome.Refund;
            return (p > q.a && p < q.b) ? Outcome.Yes : Outcome.No;
        }

        int256 s = _wadAt(startData, q.feed, startAt);
        if (s <= 0) return Outcome.Refund;
        // Up:   p/s > 1 + a/1e4  <=>  p*1e4 > s*(1e4 + a)
        // Down: p/s < 1 - a/1e4  <=>  s*(1e4 - a) > p*1e4
        if (q.kind == UP_PCT) return _cmp(p * 10_000, s * (10_000 + q.a));
        return _cmp(s * (10_000 - q.a), p * 10_000);
    }

    /// @dev Yes if x > y, No if x < y, Refund if equal.
    function _cmp(int256 x, int256 y) private pure returns (Outcome) {
        if (x == y) return Outcome.Refund;
        return x > y ? Outcome.Yes : Outcome.No;
    }
}
