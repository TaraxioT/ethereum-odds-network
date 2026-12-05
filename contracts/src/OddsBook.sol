// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {IOddsBook} from "./interfaces/IOddsBook.sol";
import {ISettlementSource, Outcome} from "./interfaces/ISettlementSource.sol";
import {IRecordHook} from "./interfaces/IRecordHook.sol";

/// @title OddsBook
/// @notice Anyone offers odds on a question; anyone takes the other side at that price, in full or in part.
/// Each take is a bet decided by an allow-listed settlement source. Onlookers can join a pari-mutuel side pool.
/// After payout, the offerer's record is written to its ENS name through the record hook.
/// @dev No proxy, never payable. The owner can tune limits and the allow-list, but no function lets the owner
/// move escrowed USDC or change a result.
contract OddsBook is IOddsBook, Ownable2Step, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;
    using SafeCast for uint256;

    /// @notice A bet starts this many seconds after it is taken (latency guard against takers who see the price first).
    uint64 public constant START_DELAY = 15;
    /// @notice The fee can never be set above 3%.
    uint16 public constant MAX_FEE_BPS = 300;
    /// @notice Gas kept back for the work after the hook call, on top of `HOOK_GAS`.
    uint256 public constant HOOK_GAS_MARGIN = 30_000;

    /// @notice USDC (6 decimals). All stakes, pools and payouts.
    IERC20 public immutable USDC;
    /// @notice Gas forwarded to the record hook. `settle` reverts unless at least HOOK_GAS + HOOK_GAS_MARGIN
    /// is left before the hook call, so a gas estimate always covers a successful record write.
    uint256 public immutable HOOK_GAS;
    /// @notice Smallest take (USDC, 6 decimals), unless less than this is left; a partial take must also leave
    /// either nothing or at least this much. Offers need at least this on each side. Stops dust bets that would
    /// pad an offerer's record or split one position into many bets to settle one at a time.
    uint256 public immutable MIN_TAKE;

    mapping(address source => bool) public allowedSource;
    bool public paused;
    uint256 public maxPot;
    uint16 public feeBps;
    address public treasury;
    IRecordHook public recordHook;

    uint256 public nextOfferId = 1;
    uint256 public nextBetId = 1;

    mapping(uint256 => Offer) internal _offers;
    mapping(uint256 => Bet) internal _bets;
    mapping(uint256 betId => mapping(address => uint256)) internal _sideYesOf;
    mapping(uint256 betId => mapping(address => uint256)) internal _sideNoOf;
    /// @notice USDC owed to an account whose pushed payout failed; withdraw with `claim()`.
    mapping(address => uint256) public claimable;

    error Paused();
    error SourceNotAllowed();
    error BadAmount();
    error BadTimes();
    error PotTooLarge();
    error NotOfferer();
    error OfferClosed();
    error OfferExpiredErr();
    error OfferNotExpired();
    error NotChallenged();
    error SelfTake();
    error BetNotLive();
    error SidesClosed();
    error OutcomePending();
    error NotSettled();
    error NothingToClaim();
    error FeeTooHigh();
    error ZeroAddress();
    error HookGasTooLow();
    error TakeTooSmall();
    error StakeTooSmall();
    error NoSideBets();
    error MismatchedBets();

    constructor(
        IERC20 usdc,
        address owner_,
        address treasury_,
        uint16 feeBps_,
        uint256 maxPot_,
        uint256 hookGas,
        uint256 minTake
    ) Ownable(owner_) {
        if (address(usdc) == address(0) || treasury_ == address(0)) revert ZeroAddress();
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        USDC = usdc;
        HOOK_GAS = hookGas;
        MIN_TAKE = minTake;
        treasury = treasury_;
        feeBps = feeBps_;
        maxPot = maxPot_;
        emit FeeSet(feeBps_, treasury_);
        emit MaxPotSet(maxPot_);
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    // ---------------------------------------------------------------- offers

    /// @inheritdoc IOddsBook
    function postOffer(OfferInput calldata input) external nonReentrant whenNotPaused returns (uint256 offerId) {
        offerId = _post(input);
        USDC.safeTransferFrom(msg.sender, address(this), input.offererStake);
    }

    /// @inheritdoc IOddsBook
    function cancelOffer(uint256 offerId) external nonReentrant {
        uint256 refund = _close(offerId);
        emit OfferCancelled(offerId, refund);
        _pay(msg.sender, refund);
    }

    /// @inheritdoc IOddsBook
    /// @dev Cancel plus post in one transaction; only the difference in stake moves.
    function replaceOffer(uint256 offerId, OfferInput calldata input)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 newOfferId)
    {
        uint256 refund = _close(offerId);
        emit OfferCancelled(offerId, refund);
        newOfferId = _post(input);
        if (input.offererStake > refund) {
            USDC.safeTransferFrom(msg.sender, address(this), input.offererStake - refund);
        } else if (refund > input.offererStake) {
            _pay(msg.sender, refund - input.offererStake);
        }
    }

    /// @inheritdoc IOddsBook
    function expireOffer(uint256 offerId) external nonReentrant {
        Offer storage o = _offers[offerId];
        if (!o.open) revert OfferClosed();
        if (block.timestamp <= o.expiresAt) revert OfferNotExpired();
        uint256 refund = o.offererRemaining;
        address offerer = o.offerer;
        o.open = false;
        o.offererRemaining = 0;
        emit OfferExpired(offerId, refund);
        _pay(offerer, refund);
    }

    /// @inheritdoc IOddsBook
    function take(uint256 offerId, uint256 takerAmount) external nonReentrant whenNotPaused returns (uint256 betId) {
        Offer storage o = _offers[offerId];
        if (!o.open) revert OfferClosed();
        if (block.timestamp > o.expiresAt) revert OfferExpiredErr();
        if (o.challengeTo != address(0) && o.challengeTo != msg.sender) revert NotChallenged();
        if (msg.sender == o.offerer) revert SelfTake();

        uint256 takerRemaining = o.takerRemaining;
        uint256 offererRemaining = o.offererRemaining;
        if (takerAmount == 0 || takerAmount > takerRemaining) revert BadAmount();
        if (takerAmount < takerRemaining) {
            // A partial take: at least MIN_TAKE, and it must leave at least MIN_TAKE for the next taker.
            if (takerAmount < MIN_TAKE || takerRemaining - takerAmount < MIN_TAKE) revert TakeTooSmall();
        }
        // The offerer's slice is proportional to what is left, rounded down (in the offerer's favour).
        // A full fill takes everything left, so no stake is ever stranded.
        uint256 offererSlice =
            takerAmount == takerRemaining ? offererRemaining : (takerAmount * offererRemaining) / takerRemaining;
        if (offererSlice == 0) revert BadAmount();
        if (offererSlice + takerAmount > maxPot) revert PotTooLarge();

        o.takerRemaining = uint96(takerRemaining - takerAmount);
        o.offererRemaining = uint96(offererRemaining - offererSlice);
        if (takerAmount == takerRemaining) o.open = false;

        uint64 startAt = uint64(block.timestamp) + START_DELAY;
        uint64 deadline = o.deadline != 0 ? o.deadline : startAt + o.duration;
        uint64 sideCloseAt = startAt + (deadline - startAt) / 2;

        betId = nextBetId++;
        Bet storage b = _bets[betId];
        b.offerer = o.offerer;
        b.offererStake = uint96(offererSlice);
        b.taker = msg.sender;
        b.takerStake = uint96(takerAmount);
        b.source = o.source;
        b.startAt = startAt;
        b.feeBps = feeBps;
        b.status = BetStatus.Live;
        b.offerId = offerId.toUint64();
        b.deadline = deadline;
        b.sideCloseAt = sideCloseAt;

        emit OfferTaken(offerId, betId, msg.sender, offererSlice, takerAmount, startAt, deadline, sideCloseAt);
        USDC.safeTransferFrom(msg.sender, address(this), takerAmount);
    }

    // ------------------------------------------------------------- side bets

    /// @inheritdoc IOddsBook
    function sideBet(uint256 betId, bool onYes, uint256 amount) external nonReentrant whenNotPaused {
        Bet storage b = _bets[betId];
        if (b.status != BetStatus.Live) revert BetNotLive();
        if (block.timestamp >= b.sideCloseAt) revert SidesClosed();
        if (amount == 0) revert BadAmount();
        // A touch is decided the moment a crossing is proven, before the halfway close: no side pool.
        if (!ISettlementSource(b.source).sideBetsAllowed()) revert NoSideBets();
        uint96 amt = amount.toUint96();
        if (onYes) {
            b.sideYes += amt;
            _sideYesOf[betId][msg.sender] += amount;
        } else {
            b.sideNo += amt;
            _sideNoOf[betId][msg.sender] += amount;
        }
        b.sideLeft += amt;
        emit SideBet(betId, msg.sender, onYes, amount);
        USDC.safeTransferFrom(msg.sender, address(this), amount);
    }

    /// @inheritdoc IOddsBook
    /// @dev Refunded bet or a pool with an empty side: every side bettor gets their stake back.
    /// Otherwise winners share what is left pro rata; the last claimer receives the exact remainder.
    function claimSide(uint256 betId) external nonReentrant {
        Bet storage b = _bets[betId];
        BetStatus status = b.status;
        if (status != BetStatus.Settled && status != BetStatus.Refunded) revert NotSettled();
        uint256 yes = _sideYesOf[betId][msg.sender];
        uint256 no = _sideNoOf[betId][msg.sender];
        if (yes + no == 0) revert NothingToClaim();
        _sideYesOf[betId][msg.sender] = 0;
        _sideNoOf[betId][msg.sender] = 0;

        uint256 amount;
        if (status == BetStatus.Refunded || b.sideYes == 0 || b.sideNo == 0) {
            // Refund mode (bet refunded or one side of the pool empty).
            amount = yes + no;
        } else {
            uint256 winStake = b.outcome == Outcome.Yes ? yes : no;
            if (winStake == 0) revert NothingToClaim(); // a losing side bet; its stake was cleared above
            amount = (winStake * b.sideLeft) / b.sideWinLeft;
            b.sideWinLeft -= uint96(winStake);
        }
        b.sideLeft -= uint96(amount);
        emit SideClaimed(betId, msg.sender, amount);
        USDC.safeTransfer(msg.sender, amount);
    }

    // ------------------------------------------------------------ settlement

    /// @inheritdoc IOddsBook
    function settle(uint256 betId, bytes calldata proof) external nonReentrant {
        Bet storage b = _bets[betId];
        if (b.status != BetStatus.Live) revert BetNotLive();
        _finish(betId, b, _resolve(b, proof));
    }

    /// @inheritdoc IOddsBook
    /// @dev Every listed bet still live must share the first live bet's source, params, startAt and deadline,
    /// so one proof decides them all. Bets already settled are skipped (another settler got there first).
    /// Each bet gets its own payout, hook call and gas floor.
    function settleMany(uint256[] calldata betIds, bytes calldata proof)
        external
        nonReentrant
        returns (uint256 settled)
    {
        uint256 firstId = 0;
        Outcome outcome = Outcome.Pending;
        bytes32 paramsHash = bytes32(0);
        for (uint256 i; i < betIds.length; ++i) {
            uint256 betId = betIds[i];
            Bet storage b = _bets[betId];
            if (b.status != BetStatus.Live) continue;
            if (settled == 0) {
                firstId = betId;
                paramsHash = keccak256(_offers[b.offerId].params);
                outcome = _resolve(b, proof);
            } else {
                Bet storage f = _bets[firstId];
                if (
                    b.source != f.source || b.startAt != f.startAt || b.deadline != f.deadline
                        || (b.offerId != f.offerId && keccak256(_offers[b.offerId].params) != paramsHash)
                ) revert MismatchedBets();
            }
            _finish(betId, b, outcome);
            ++settled;
        }
        if (settled == 0) revert BetNotLive();
    }

    /// @inheritdoc IOddsBook
    function claim() external nonReentrant {
        uint256 amount = claimable[msg.sender];
        if (amount == 0) revert NothingToClaim();
        claimable[msg.sender] = 0;
        emit Claimed(msg.sender, amount);
        USDC.safeTransfer(msg.sender, amount);
    }

    // ----------------------------------------------------------------- owner

    function setSource(address source, bool allowed) external onlyOwner {
        if (source == address(0)) revert ZeroAddress();
        allowedSource[source] = allowed;
        emit SourceSet(source, allowed);
    }

    /// @notice Blocks new offers, takes and side bets. Never blocks cancels, expiries, settlement or claims.
    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit PausedSet(paused_);
    }

    function setMaxPot(uint256 maxPot_) external onlyOwner {
        maxPot = maxPot_;
        emit MaxPotSet(maxPot_);
    }

    /// @notice Applies to bets taken after the change; each bet keeps the fee rate it was made with.
    function setFee(uint16 feeBps_, address treasury_) external onlyOwner {
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        if (treasury_ == address(0)) revert ZeroAddress();
        feeBps = feeBps_;
        treasury = treasury_;
        emit FeeSet(feeBps_, treasury_);
    }

    function setRecordHook(IRecordHook hook) external onlyOwner {
        recordHook = hook;
        emit RecordHookSet(address(hook));
    }

    // ----------------------------------------------------------------- views

    function getOffer(uint256 offerId) external view returns (Offer memory) {
        return _offers[offerId];
    }

    function getBet(uint256 betId) external view returns (Bet memory) {
        return _bets[betId];
    }

    function sideStakeOf(uint256 betId, address bettor) external view returns (uint256 yes, uint256 no) {
        return (_sideYesOf[betId][bettor], _sideNoOf[betId][bettor]);
    }

    // -------------------------------------------------------------- internal

    function _post(OfferInput calldata input) internal returns (uint256 offerId) {
        if (!allowedSource[input.source]) revert SourceNotAllowed();
        if (input.offererStake == 0 || input.takerStake == 0) revert BadAmount();
        if (input.offererStake < MIN_TAKE || input.takerStake < MIN_TAKE) revert StakeTooSmall();
        if (input.offererStake + input.takerStake > maxPot) revert PotTooLarge();
        if (input.expiresAt <= block.timestamp) revert BadTimes();
        if (input.deadline != 0) {
            // A take at the last moment must still start before the deadline.
            if (input.deadline <= uint256(input.expiresAt) + START_DELAY) revert BadTimes();
        } else if (input.duration == 0) {
            revert BadTimes();
        }
        ISettlementSource(input.source).checkParams(input.params);

        offerId = nextOfferId++;
        Offer storage o = _offers[offerId];
        o.offerer = msg.sender;
        o.offererRemaining = input.offererStake.toUint96();
        o.source = input.source;
        o.takerRemaining = input.takerStake.toUint96();
        o.challengeTo = input.challengeTo;
        o.expiresAt = input.expiresAt;
        o.open = true;
        o.deadline = input.deadline;
        o.duration = input.duration;
        o.params = input.params;

        emit OfferPosted(
            offerId,
            msg.sender,
            input.source,
            input.params,
            input.offererStake,
            input.takerStake,
            input.expiresAt,
            input.deadline,
            input.duration,
            input.challengeTo
        );
    }

    /// @dev Closes an open offer of the caller and returns its unmatched stake (not yet paid).
    function _close(uint256 offerId) internal returns (uint256 refund) {
        Offer storage o = _offers[offerId];
        if (o.offerer != msg.sender) revert NotOfferer();
        if (!o.open) revert OfferClosed();
        refund = o.offererRemaining;
        o.open = false;
        o.offererRemaining = 0;
    }

    /// @dev Fixes the side pool at settlement. Both sides staked: take the fee from the losing side and
    /// leave the rest for the winners to claim. Otherwise every side bettor is refunded on claim.
    function _settleSides(Bet storage b, Outcome outcome) internal {
        uint256 yesPool = b.sideYes;
        uint256 noPool = b.sideNo;
        if (yesPool == 0 || noPool == 0) return; // refund mode: sideWinLeft stays 0
        (uint256 winPool, uint256 losePool) = outcome == Outcome.Yes ? (yesPool, noPool) : (noPool, yesPool);
        uint256 sideFee = (losePool * b.feeBps) / 10_000;
        b.sideWinLeft = uint96(winPool);
        if (sideFee != 0) {
            b.sideLeft -= uint96(sideFee);
            _pay(treasury, sideFee);
        }
    }

    /// @dev Asks the bet's source for the outcome. Reverts while it is still pending.
    function _resolve(Bet storage b, bytes calldata proof) internal returns (Outcome outcome) {
        // The source is an allow-listed plug-in and every state-changing function here is nonReentrant, so the
        // only re-entry possible is a read, which correctly sees the bet as still live.
        // slither-disable-next-line reentrancy-no-eth
        outcome = ISettlementSource(b.source).resolve(_offers[b.offerId].params, b.startAt, b.deadline, proof);
        if (outcome == Outcome.Pending) revert OutcomePending();
    }

    /// @dev Pays out one bet for `outcome`, fixes its side pool and calls the record hook under the gas floor.
    function _finish(uint256 betId, Bet storage b, Outcome outcome) internal {
        address offerer = b.offerer;
        uint256 oStake = b.offererStake;
        uint256 tStake = b.takerStake;
        uint256 fee = 0;
        b.outcome = outcome;

        if (outcome == Outcome.Refund) {
            b.status = BetStatus.Refunded;
            emit BetRefunded(betId);
            _pay(offerer, oStake);
            _pay(b.taker, tStake);
        } else {
            b.status = BetStatus.Settled;
            address winner = outcome == Outcome.Yes ? offerer : b.taker;
            uint256 pot = oStake + tStake;
            fee = (pot * b.feeBps) / 10_000;
            emit BetSettled(betId, outcome, winner, pot - fee, fee);
            _pay(winner, pot - fee);
            _settleSides(b, outcome);
            if (fee != 0) _pay(treasury, fee);
        }

        IRecordHook hook = recordHook;
        if (address(hook) != address(0)) {
            // Gas floor: without it a low gas estimate lets the try below run out of gas and silently skip
            // the record. With it, eth_estimateGas must size the transaction for a full write.
            if (gasleft() < HOOK_GAS + HOOK_GAS_MARGIN) revert HookGasTooLow();
            try hook.onSettled{gas: HOOK_GAS}(betId, offerer, outcome, oStake, tStake, fee) returns (bool written) {
                if (written) emit RecordWritten(betId, offerer);
                else emit RecordWriteFailed(betId, offerer);
            } catch {
                emit RecordWriteFailed(betId, offerer);
            }
        }
    }

    /// @dev Pushes USDC without reverting. If the transfer fails (for example a blocked recipient),
    /// the amount is credited to `claimable` instead.
    function _pay(address to, uint256 amount) internal {
        if (amount == 0) return;
        if (!USDC.trySafeTransfer(to, amount)) {
            claimable[to] += amount;
            emit PayoutClaimable(to, amount);
        }
    }
}
