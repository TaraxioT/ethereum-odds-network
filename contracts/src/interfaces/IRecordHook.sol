// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Outcome} from "./ISettlementSource.sol";

/// @title IRecordHook
/// @notice Called by the OddsBook after a bet is paid out, inside the same transaction.
interface IRecordHook {
    /// @param betId The settled bet.
    /// @param offerer Whose record changes.
    /// @param outcome Yes (offerer won), No (offerer lost) or Refund.
    /// @param offererStake The offerer's stake in the bet (USDC, 6 decimals).
    /// @param takerStake The taker's stake in the bet.
    /// @param fee The fee taken from the pot (0 on a refund).
    /// @return written True if the record text was written to the offerer's ENS name.
    function onSettled(
        uint256 betId,
        address offerer,
        Outcome outcome,
        uint256 offererStake,
        uint256 takerStake,
        uint256 fee
    ) external returns (bool written);
}
