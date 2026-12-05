// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Outcome} from "./ISettlementSource.sol";

/// @title IOddsBook
/// @notice Offers, takes (with partial fills), side bets and settlement in USDC.
interface IOddsBook {
    /// @notice What an offerer posts. Stakes are totals; their ratio is the price.
    struct OfferInput {
        address source; // allow-listed settlement source
        bytes params; // decoded by the source
        uint256 offererStake; // USDC (6 decimals) the offerer escrows
        uint256 takerStake; // USDC the takers put in, in total
        uint64 expiresAt; // no takes after this time
        uint64 deadline; // absolute deadline, or 0 to use `duration`
        uint64 duration; // when deadline is 0: the bet runs this many seconds from its start
        address challengeTo; // 0 = anyone may take; otherwise only this address
    }

    struct Offer {
        address offerer;
        uint96 offererRemaining; // unmatched offerer stake still escrowed
        address source;
        uint96 takerRemaining; // taker stake still wanted
        address challengeTo;
        uint64 expiresAt;
        bool open;
        uint64 deadline;
        uint64 duration;
        bytes params;
    }

    enum BetStatus {
        None,
        Live,
        Settled,
        Refunded
    }

    struct Bet {
        address offerer;
        uint96 offererStake;
        address taker;
        uint96 takerStake;
        address source;
        uint64 startAt;
        uint16 feeBps; // fee rate fixed when the bet was made
        BetStatus status;
        Outcome outcome;
        uint64 offerId;
        uint64 deadline;
        uint64 sideCloseAt;
        uint96 sideYes; // total side stake on Yes
        uint96 sideNo; // total side stake on No
        uint96 sideLeft; // USDC still held for side bettors
        uint96 sideWinLeft; // winning side stake not yet claimed (0 when side bets refund)
    }

    event OfferPosted(
        uint256 indexed offerId,
        address indexed offerer,
        address indexed source,
        bytes params,
        uint256 offererStake,
        uint256 takerStake,
        uint64 expiresAt,
        uint64 deadline,
        uint64 duration,
        address challengeTo
    );
    event OfferCancelled(uint256 indexed offerId, uint256 refund);
    event OfferExpired(uint256 indexed offerId, uint256 refund);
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
    event SideBet(uint256 indexed betId, address indexed bettor, bool onYes, uint256 amount);
    event BetSettled(uint256 indexed betId, Outcome outcome, address indexed winner, uint256 payout, uint256 fee);
    event BetRefunded(uint256 indexed betId);
    event PayoutClaimable(address indexed account, uint256 amount);
    event Claimed(address indexed account, uint256 amount);
    event SideClaimed(uint256 indexed betId, address indexed bettor, uint256 amount);
    event RecordWritten(uint256 indexed betId, address indexed account);
    event RecordWriteFailed(uint256 indexed betId, address indexed account);

    /// @notice A directed offer's extra terms: `challengeTo` alone may take it until `exclusiveUntil` (0 = for its
    /// whole life), then anyone may. `title` (a title's labelhash, or 0) makes it a title match.
    event OfferTerms(
        uint256 indexed offerId, address indexed challengeTo, uint64 exclusiveUntil, bytes32 indexed title
    );

    event SourceSet(address indexed source, bool allowed);
    event PausedSet(bool paused);
    event MaxPotSet(uint256 maxPot);
    event FeeSet(uint16 feeBps, address indexed treasury);
    event RecordHookSet(address indexed hook);

    function postOffer(OfferInput calldata input) external returns (uint256 offerId);
    /// @notice A callout: `input.challengeTo` (required) alone may take it until `exclusiveUntil` (0 = always),
    /// then anyone may. A non-zero `title` flags it as a title match (see Titles).
    function postDirectedOffer(OfferInput calldata input, uint64 exclusiveUntil, bytes32 title)
        external
        returns (uint256 offerId);
    function take(uint256 offerId, uint256 takerAmount) external returns (uint256 betId);
    function cancelOffer(uint256 offerId) external;
    function replaceOffer(uint256 offerId, OfferInput calldata input) external returns (uint256 newOfferId);
    function expireOffer(uint256 offerId) external;
    function sideBet(uint256 betId, bool onYes, uint256 amount) external;
    function settle(uint256 betId, bytes calldata proof) external;
    function claim() external;
    function claimSide(uint256 betId) external;

    function getOffer(uint256 offerId) external view returns (Offer memory);
    function getBet(uint256 betId) external view returns (Bet memory);
    function offerTerms(uint256 offerId) external view returns (uint64 exclusiveUntil, bytes32 title);
    function sideStakeOf(uint256 betId, address bettor) external view returns (uint256 yes, uint256 no);
    function claimable(address account) external view returns (uint256);
}
