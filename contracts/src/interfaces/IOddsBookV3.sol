// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Outcome} from "./ISettlementSource.sol";
import {IOddsBook} from "./IOddsBook.sol";

/// @title IOddsBookV3
/// @notice Signed off-chain offers (D80, D92). An offerer signs an EIP-712 `SignedOffer` and publishes it anywhere;
/// nothing touches the chain until someone takes it, so an untaken offer costs no gas. The taker sends the offer and
/// its signature with the take; both stakes move in that transaction.
/// Bets, side pools, settlement and claims work as on OddsBook v2, and `getBet` returns the same `Bet` struct.
interface IOddsBookV3 {
    /// @notice What an offerer signs. Stakes are totals; their ratio is the price.
    struct SignedOffer {
        address offerer; // signs it; its ENS record gets the result
        address funder; // pays the offerer's stake and gets its winnings: the offerer itself, or an ancestor on its
            // allowance line (desk bankroll -> department -> worker)
        address source; // allow-listed settlement source
        bytes params; // decoded by the source
        uint256 offererStake; // USDC (6 decimals) on the offerer's side, in total
        uint256 takerStake; // USDC wanted from takers, in total
        uint64 expiresAt; // no takes after this time
        uint64 deadline; // absolute deadline, or 0 to use `duration`
        uint64 duration; // when deadline is 0: the bet runs this many seconds from its start
        address challengeTo; // 0 = anyone may take; otherwise only this address (until exclusiveUntil, if set)
        uint64 exclusiveUntil; // a directed offer opens to anyone after this time (0 = never)
        bytes32 title; // labelhash of the title this is a match for (0 = none)
        uint256 nonce; // any value at or above the offerer's minNonce; `cancelUpTo` voids every lower nonce
    }

    /// @notice Per offer hash: its id once taken, how much is taken so far, and whether it was cancelled.
    struct OfferState {
        uint64 offerId; // 0 until the first take
        uint96 takerFilled;
        uint96 offererFilled;
        bool cancelled;
    }

    /// @notice What settlement needs about a taken offer (stored at its first take).
    struct OfferInfo {
        bytes32 offerHash;
        bytes32 paramsHash; // keccak256(params): `settle` takes the params as calldata and checks them against this
        bytes32 title;
        address funder;
        address challengeTo;
    }

    /// @notice An allowance line: `parent` lets `agent` (and everyone under it) have up to `allowance` USDC at risk in
    /// live bets at once, drawn from the funder at the top of the line. A line with a daily loss limit pauses itself
    /// for the rest of the UTC day once its net loss that day reaches the limit.
    struct Line {
        address parent; // 0 = no line
        uint96 allowance;
        uint96 atRisk; // offerer stake in live bets under this line
        uint96 dailyLossLimit; // 0 = none
        uint32 day; // UTC day (timestamp / 1 days) that lossToday counts
        int96 lossToday; // net loss that day: + when losing, - when winning
    }

    event OfferOpened(uint256 indexed offerId, bytes32 indexed offerHash, address indexed offerer, SignedOffer offer);
    event OfferTaken(
        uint256 indexed offerId,
        uint256 indexed betId,
        address indexed taker,
        uint256 offererStake,
        uint256 takerStake,
        uint64 startAt,
        uint64 deadline,
        uint64 sideCloseAt
    );
    event SignedOfferCancelled(bytes32 indexed offerHash, address indexed offerer, uint256 offerId);
    event NoncesCancelled(address indexed offerer, uint256 minNonce);
    event SideBet(uint256 indexed betId, address indexed bettor, bool onYes, uint256 amount);
    event BetSettled(uint256 indexed betId, Outcome outcome, address indexed winner, uint256 payout, uint256 fee);
    event BetRefunded(uint256 indexed betId);
    event PayoutClaimable(address indexed account, uint256 amount);
    event Claimed(address indexed account, uint256 amount);
    event SideClaimed(uint256 indexed betId, address indexed bettor, uint256 amount);
    event RecordWritten(uint256 indexed betId, address indexed account);
    event RecordWriteFailed(uint256 indexed betId, address indexed account);

    event LineSet(address indexed parent, address indexed agent, uint256 allowance, uint256 dailyLossLimit);
    event LineRemoved(address indexed parent, address indexed agent);
    /// @notice `agent`'s net loss today reached its daily limit: offers on its line can't be taken until tomorrow (UTC).
    event LinePaused(address indexed agent, uint32 day, int256 lossToday);

    event SourceSet(address indexed source, bool allowed);
    event PausedSet(bool paused);
    event LimitsSet(uint256 minBet, uint256 maxBet);
    event FeeSet(uint16 feeBps, address indexed treasury);
    event RecordHookSet(address indexed hook);

    /// @notice Take `takerAmount` of a signed offer. The first take checks the signature and the offer's terms.
    function take(SignedOffer calldata offer, bytes calldata signature, uint256 takerAmount)
        external
        returns (uint256 betId);
    /// @notice The offerer voids one signed offer (its untaken part).
    function cancel(SignedOffer calldata offer) external;
    /// @notice The caller voids every offer it signed with a nonce below `minNonce`.
    function cancelUpTo(uint256 minNonce) external;
    function sideBet(uint256 betId, bool onYes, uint256 amount) external;
    /// @notice Settle a live bet. `params` are the offer's params (from `OfferOpened`), checked against its hash.
    function settle(uint256 betId, bytes calldata params, bytes calldata proof) external;
    function claim() external;
    function claimSide(uint256 betId) external;

    /// @notice A parent opens or updates the line of `agent` under it. It can't take over another parent's line.
    function setLine(address agent, uint256 allowance, uint256 dailyLossLimit) external;
    /// @notice A parent closes the line of `agent` (only with nothing at risk under it).
    function removeLine(address agent) external;

    function hashOffer(SignedOffer calldata offer) external view returns (bytes32);
    function offerState(bytes32 offerHash) external view returns (OfferState memory);
    function offerInfo(uint256 offerId) external view returns (OfferInfo memory);
    function getBet(uint256 betId) external view returns (IOddsBook.Bet memory);
    function lineOf(address agent) external view returns (Line memory);
    function linePaused(address agent) external view returns (bool);
    function minNonce(address offerer) external view returns (uint256);
    function sideStakeOf(uint256 betId, address bettor) external view returns (uint256 yes, uint256 no);
    function claimable(address account) external view returns (uint256);
}
