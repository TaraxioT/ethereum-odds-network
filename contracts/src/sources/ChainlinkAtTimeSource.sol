// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ISettlementSource, Outcome} from "../interfaces/ISettlementSource.sol";

/// @dev The part of a Chainlink price feed this source reads.
interface IAggregatorV3 {
    function decimals() external view returns (uint8);

    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);

    function getRoundData(uint80 roundId)
        external
        view
        returns (uint80 id, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/// @title ChainlinkAtTimeSource
/// @notice The price at the bell, read from a Chainlink feed: above/below a level, inside a range, or up/down by
/// a percentage from the start. Built for Hedera, where Chainlink is the on-chain price source.
///
/// params = abi.encode(address feed, uint8 kind, int256 a, int256 b), same kinds and units as PythAtTimeSource:
///   kind 0 Above:   Yes if price > a          (a = level, 18 decimals; b unused)
///   kind 1 Below:   Yes if price < a
///   kind 2 Between: Yes if a < price < b      (a < b, both 18 decimals)
///   kind 3 UpPct:   Yes if price rose more than a bps from the start price      (b unused)
///   kind 4 DownPct: Yes if price fell more than a bps from the start price (a < 10000)
///
/// The price at time T is the **price in force at T**: the answer of the round r with
/// `updatedAt(r) <= T` whose next round was published after T (or which is still the latest round).
/// Chainlink publishes only on a 0.5% move or once a day, so "the first price after T" could be hours late;
/// the price in force is what the feed said at the bell.
///
/// proof = empty, or abi.encode(uint80 startRound, uint80 endRound).
///   Empty: the source finds the rounds itself, walking back at most MAX_WALK rounds from the latest. This is
///   the normal case, and it is what lets a scheduled call (which can't carry a proof) settle a bet.
///   With round ids: anyone can settle late, however many rounds have passed. A zero id means "find it".
///
/// Refunds: exactly on a line; a price older than MAX_AGE at the bell (a dead feed); a non-positive answer;
/// or nobody could name the round by `deadline + GRACE`.
contract ChainlinkAtTimeSource is ISettlementSource {
    uint8 public constant ABOVE = 0;
    uint8 public constant BELOW = 1;
    uint8 public constant BETWEEN = 2;
    uint8 public constant UP_PCT = 3;
    uint8 public constant DOWN_PCT = 4;

    /// @notice How many rounds an empty proof walks back from the latest one.
    uint256 public constant MAX_WALK = 12;

    /// @notice The only caller of `resolve`.
    address public immutable BOOK;
    /// @notice After `deadline + GRACE`, a bet whose round nobody named refunds.
    uint64 public immutable GRACE;
    /// @notice A price older than this at the reference time refunds (one Chainlink heartbeat plus slack).
    uint64 public immutable MAX_AGE;

    /// @notice Feeds a question may use, fixed at deployment, so an offer can't name a made-up feed.
    mapping(address feed => bool) public feedAllowed;

    struct Q {
        address feed;
        uint8 kind;
        int256 a;
        int256 b;
    }

    error OnlyBook();
    error BadParams();
    error BadProof();
    error ZeroAddress();

    constructor(address book, address[] memory feeds, uint64 grace, uint64 maxAge) {
        if (book == address(0)) revert ZeroAddress();
        BOOK = book;
        GRACE = grace;
        MAX_AGE = maxAge;
        for (uint256 i; i < feeds.length; i++) {
            if (feeds[i] == address(0)) revert ZeroAddress();
            feedAllowed[feeds[i]] = true;
        }
    }

    function checkParams(bytes calldata params) external view {
        Q memory q = abi.decode(params, (Q));
        if (!feedAllowed[q.feed] || q.a <= 0) revert BadParams();
        if (q.kind == BETWEEN) {
            if (q.b <= q.a) revert BadParams();
        } else if (q.kind == DOWN_PCT) {
            if (q.a >= 10_000) revert BadParams();
        } else if (q.kind > DOWN_PCT) {
            revert BadParams();
        }
    }

    function resolve(bytes calldata params, uint64 startAt, uint64 deadline, bytes calldata proof)
        external
        view
        returns (Outcome)
    {
        if (msg.sender != BOOK) revert OnlyBook();
        // Strictly after the bell: any round published from now on is dated after the deadline, so the
        // round in force can no longer change.
        if (block.timestamp <= deadline) return Outcome.Pending;

        Q memory q = abi.decode(params, (Q));
        (uint80 startRound, uint80 endRound) = proof.length == 0 ? (0, 0) : abi.decode(proof, (uint80, uint80));
        IAggregatorV3 feed = IAggregatorV3(q.feed);

        (bool found, int256 p) = _inForce(feed, deadline, endRound);
        if (!found) return _late(deadline);
        if (p <= 0) return Outcome.Refund;

        if (q.kind == ABOVE) return _cmp(p, q.a);
        if (q.kind == BELOW) return _cmp(q.a, p);
        if (q.kind == BETWEEN) {
            if (p == q.a || p == q.b) return Outcome.Refund;
            return (p > q.a && p < q.b) ? Outcome.Yes : Outcome.No;
        }

        int256 s;
        (found, s) = _inForce(feed, startAt, startRound);
        if (!found) return _late(deadline);
        if (s <= 0) return Outcome.Refund;
        // Up:   p/s > 1 + a/1e4  <=>  p*1e4 > s*(1e4 + a)
        // Down: p/s < 1 - a/1e4  <=>  s*(1e4 - a) > p*1e4
        if (q.kind == UP_PCT) return _cmp(p * 10_000, s * (10_000 + q.a));
        return _cmp(s * (10_000 - q.a), p * 10_000);
    }

    /// @notice The price in force at `t` as an 18-decimal number, for anyone who wants to check a settlement.
    /// `hint` is the round id, or zero to search. `found` is false when the search ran out of rounds.
    function priceInForce(address feed, uint64 t, uint80 hint) external view returns (bool found, int256 wad) {
        if (!feedAllowed[feed] || block.timestamp <= t) return (false, 0);
        return _inForce(IAggregatorV3(feed), t, hint);
    }

    /// @dev `wad` is zero (which refunds) when the price in force was older than MAX_AGE or not positive.
    function _inForce(IAggregatorV3 feed, uint64 t, uint80 hint) private view returns (bool found, int256 wad) {
        (uint80 latest, int256 answer,, uint256 updatedAt,) = feed.latestRoundData();
        if (hint != 0) {
            bool ok;
            (ok, answer, updatedAt) = _round(feed, hint);
            if (!ok || updatedAt > t) revert BadProof();
            if (hint != latest) {
                // The next round must exist and be dated after `t`. Round ids are consecutive inside one
                // aggregator phase; across a phase change nobody can prove the round and the bet refunds.
                (bool okNext,, uint256 nextAt) = _round(feed, hint + 1);
                if (!okNext || nextAt <= t) revert BadProof();
            }
        } else {
            uint80 id = latest;
            for (uint256 i; updatedAt > t; i++) {
                if (i == MAX_WALK || uint64(id) <= 1) return (false, 0);
                bool ok;
                (ok, answer, updatedAt) = _round(feed, --id);
                if (!ok) return (false, 0);
            }
        }
        if (t - updatedAt > MAX_AGE || answer <= 0) return (true, 0);
        return (true, _wad(answer, feed.decimals()));
    }

    /// @dev A round that does not exist reverts on the feed or comes back with `updatedAt == 0`.
    function _round(IAggregatorV3 feed, uint80 id) private view returns (bool ok, int256 answer, uint256 updatedAt) {
        try feed.getRoundData(id) returns (uint80, int256 a, uint256, uint256 u, uint80) {
            return (u != 0, a, u);
        } catch {
            return (false, 0, 0);
        }
    }

    function _wad(int256 answer, uint8 decimals) private pure returns (int256) {
        if (decimals > 18) revert BadParams();
        return answer * int256(10 ** (18 - uint256(decimals)));
    }

    /// @dev The round could not be found: wait for someone to name it, then refund.
    function _late(uint64 deadline) private view returns (Outcome) {
        return block.timestamp > uint256(deadline) + GRACE ? Outcome.Refund : Outcome.Pending;
    }

    /// @dev Yes if x > y, No if x < y, Refund if equal.
    function _cmp(int256 x, int256 y) private pure returns (Outcome) {
        if (x == y) return Outcome.Refund;
        return x > y ? Outcome.Yes : Outcome.No;
    }
}
