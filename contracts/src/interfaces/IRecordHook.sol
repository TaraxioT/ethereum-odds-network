// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Outcome} from "./ISettlementSource.sol";

/// @title IRecordHook
/// @notice Called by the OddsBook after a bet is paid out, inside the same transaction.
interface IRecordHook {
    /// @notice Everything about a settled bet the hook needs (OddsBook v2).
    struct Settlement {
        uint256 betId;
        address offerer;
        address taker;
        Outcome outcome; // Yes (offerer won), No (taker won) or Refund
        uint256 offererStake;
        uint256 takerStake;
        uint256 fee; // 0 on a refund
        address challengeTo; // the offer's directed taker (0 for an open offer)
        bytes32 title; // labelhash of the title the bet was flagged with (0 for none)
        address source;
        bytes params;
    }

    /// @notice OddsBook v2 calls this. Writes the offerer's record, marks the loser of a callout and
    /// reports the result to the titles.
    /// @return written True if the offerer's record text was written to its ENS name.
    function onBetSettled(Settlement calldata s) external returns (bool written);

    /// @notice The first OddsBook calls this (it was deployed before `onBetSettled`), so bets still open
    /// there keep writing records after the hook is replaced.
    function onSettled(
        uint256 betId,
        address offerer,
        Outcome outcome,
        uint256 offererStake,
        uint256 takerStake,
        uint256 fee
    ) external returns (bool written);
}
