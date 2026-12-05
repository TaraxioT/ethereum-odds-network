// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IPyth} from "@pythnetwork/pyth-sdk-solidity/IPyth.sol";
import {PythStructs} from "@pythnetwork/pyth-sdk-solidity/PythStructs.sol";

import {Outcome} from "../interfaces/ISettlementSource.sol";
import {PythSourceBase} from "./PythSourceBase.sol";

/// @title PythHeadToHeadSource
/// @notice "A beats B": Yes if feed A's percentage change from the start to the deadline is larger than B's.
/// params = abi.encode(bytes32 feedA, bytes32 feedB)
/// proof  = abi.encode(bytes[] startUpdate, bytes[] endUpdate), each holding both feeds, or empty.
/// Start prices are the first updates at or after `startAt` (within GRACE); end prices the first at or after
/// `deadline` (within GRACE). Equal changes refund. No proof by `deadline + NO_DATA_DELAY` refunds.
contract PythHeadToHeadSource is PythSourceBase {
    constructor(IPyth pyth, address book, uint64 grace, uint64 noDataDelay)
        PythSourceBase(pyth, book, grace, noDataDelay)
    {}

    function checkParams(bytes calldata params) external pure {
        (bytes32 a, bytes32 b) = abi.decode(params, (bytes32, bytes32));
        if (a == bytes32(0) || b == bytes32(0) || a == b) revert BadParams();
    }

    function resolve(bytes calldata params, uint64 startAt, uint64 deadline, bytes calldata proof)
        external
        onlyBook
        returns (Outcome)
    {
        if (proof.length == 0) return _noData(deadline, Outcome.Refund);
        (bytes32 idA, bytes32 idB) = abi.decode(params, (bytes32, bytes32));
        (bytes[] memory startData, bytes[] memory endData) = _decodeProof(proof);

        (int256 sa, int256 sb) = _wadsAt(startData, idA, idB, startAt);
        (int256 ea, int256 eb) = _wadsAt(endData, idA, idB, deadline);
        if (sa <= 0 || sb <= 0) return Outcome.Refund;
        // a1/sa > b1/sb  <=>  a1*sb > b1*sa  (start prices positive)
        int256 lhs = ea * sb;
        int256 rhs = eb * sa;
        if (lhs == rhs) return Outcome.Refund;
        return lhs > rhs ? Outcome.Yes : Outcome.No;
    }

    function _wadsAt(bytes[] memory data, bytes32 idA, bytes32 idB, uint64 t) private returns (int256, int256) {
        (PythStructs.Price memory a, PythStructs.Price memory b) = _pricesAt(data, idA, idB, t, t + GRACE);
        return (_wad(a), _wad(b));
    }
}
