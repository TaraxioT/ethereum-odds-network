// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Outcome} from "./ISettlementSource.sol";

/// @title ITitles
/// @notice What the record hook tells the titles about each settled bet.
interface ITitles {
    /// @param title The title the bet was flagged with (labelhash), or 0.
    function onBet(
        bytes32 title,
        uint256 betId,
        address offerer,
        address taker,
        Outcome outcome,
        address source,
        bytes calldata params
    ) external;
}

/// @notice The hook's name lookup the titles use for the `holder` record.
interface INameBook {
    /// @return The ENS name linked to `account` (e.g. "kestrel.odds-zzcvgh.eth"), or "" when none is linked.
    function nameOf(address account) external view returns (string memory);
}
