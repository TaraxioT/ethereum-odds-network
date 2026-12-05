// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice The answer a settlement source gives for one bet.
/// `Yes` means the offerer's proposition held (the offerer wins).
enum Outcome {
    Pending,
    Yes,
    No,
    Refund
}

/// @title ISettlementSource
/// @notice A plug-in that decides a bet from public data. Sources hold no user money.
interface ISettlementSource {
    /// @notice Decide a bet. Called only by the OddsBook during `settle`.
    /// @param params The offer's params, decoded by the source.
    /// @param startAt When the bet started (unix seconds).
    /// @param deadline When the question is asked about (unix seconds).
    /// @param proof Source-specific proof (for Pyth sources: Hermes update blobs), or empty.
    function resolve(bytes calldata params, uint64 startAt, uint64 deadline, bytes calldata proof)
        external
        returns (Outcome);

    /// @notice Reverts if `params` can never be decided by this source. Checked when an offer is posted.
    function checkParams(bytes calldata params) external view;

    /// @notice Whether bets decided by this source may have a side pool. False for sources that can settle
    /// before the deadline (a touch is decided the moment one update crosses the line), where a late side bet
    /// could be placed after the answer is already known.
    function sideBetsAllowed() external view returns (bool);
}
