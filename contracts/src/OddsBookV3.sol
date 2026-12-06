// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

import {IOddsBook} from "./interfaces/IOddsBook.sol";
import {IOddsBookV3} from "./interfaces/IOddsBookV3.sol";
import {ISettlementSource, Outcome} from "./interfaces/ISettlementSource.sol";
import {IRecordHook} from "./interfaces/IRecordHook.sol";

/// @title OddsBookV3
/// @notice Odds on anything, with signed off-chain offers (D80, D92). An offerer signs an EIP-712 offer; a taker sends
/// it with the signature and takes all or part of it, and both stakes move in that one transaction. Each take is a bet
/// decided by an allow-listed settlement source; onlookers can join a side pool. After payout both sides' records are
/// written to their ENS names through the record hook.
///
/// Allowances down the ENS tree: a desk bankroll funds its departments, and each department its workers, through
/// allowance lines. A worker's offer names the bankroll as its `funder`: the take pulls the stake from the bankroll
/// only if every line between them has room, and winnings go back to the bankroll. A line with a daily loss limit
/// (a department) pauses itself for the rest of the UTC day once it has lost that much.
/// @dev No proxy, never payable. The owner can tune limits and the allow-list, but no function lets the owner move
/// escrowed USDC or change a result.
contract OddsBookV3 is IOddsBookV3, EIP712, Ownable2Step, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;
    using SafeCast for uint256;

    /// @notice A bet starts this many seconds after it is taken (latency guard against takers who see the price first).
    uint64 public constant START_DELAY = 15;
    /// @notice The fee can never be set above 3%.
    uint16 public constant MAX_FEE_BPS = 300;
    /// @notice Gas kept back for the work after the hook call, on top of `HOOK_GAS`.
    uint256 public constant HOOK_GAS_MARGIN = 30_000;
    /// @notice An allowance line is at most this many steps from an offerer to its funder.
    uint256 public constant MAX_LINE_DEPTH = 4;

    bytes32 public constant OFFER_TYPEHASH = keccak256(
        "SignedOffer(address offerer,address funder,address source,bytes params,uint256 offererStake,"
        "uint256 takerStake,uint64 expiresAt,uint64 deadline,uint64 duration,address challengeTo,"
        "uint64 exclusiveUntil,bytes32 title,uint256 nonce)"
    );

    /// @notice USDC (6 decimals). All stakes, pools and payouts.
    IERC20 public immutable USDC;
    /// @notice Gas forwarded to the record hook. `settle` reverts unless at least HOOK_GAS + HOOK_GAS_MARGIN is left
    /// before the hook call, so a gas estimate always covers a successful record write.
    uint256 public immutable HOOK_GAS;

    mapping(address source => bool) public allowedSource;
    bool public paused;
    /// @notice Smallest take, and smallest side bet (an offer's last piece may be smaller).
    uint256 public minBet;
    /// @notice Largest stake on either side of one bet, and largest side bet.
    uint256 public maxBet;
    uint16 public feeBps;
    address public treasury;
    IRecordHook public recordHook;

    uint256 public nextOfferId = 1;
    uint256 public nextBetId = 1;

    /// @notice Offers signed with a lower nonce are void (see `cancelUpTo`).
    mapping(address offerer => uint256) public minNonce;
    mapping(bytes32 offerHash => OfferState) internal _state;
    mapping(uint256 offerId => OfferInfo) internal _info;
    mapping(address agent => Line) internal _lines;
    mapping(uint256 => IOddsBook.Bet) internal _bets;
    mapping(uint256 betId => mapping(address => uint256)) internal _sideYesOf;
    mapping(uint256 betId => mapping(address => uint256)) internal _sideNoOf;
    /// @notice USDC owed to an account whose pushed payout failed; withdraw with `claim()`.
    mapping(address => uint256) public claimable;

    error Paused();
    error SourceNotAllowed();
    error BadAmount();
    error BadTimes();
    error BadSignature();
    error BadParams();
    error BetTooSmall();
    error BetTooLarge();
    error NotOfferer();
    error OfferCancelled();
    error OfferExpiredErr();
    error NonceUsed();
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
    error NotFunded();
    error NotParent();
    error BadLine();
    error LineBusy();
    error OverAllowance(address agent);
    error LineIsPaused(address agent);

    /// @param firstId First offer and bet id (0 = 1). A book beside another starts above its ids, so ids never
    /// collide and a client can tell which book holds an id.
    constructor(
        IERC20 usdc,
        address owner_,
        address treasury_,
        uint16 feeBps_,
        uint256 minBet_,
        uint256 maxBet_,
        uint256 hookGas,
        uint256 firstId
    ) EIP712("OddsBook", "3") Ownable(owner_) {
        if (address(usdc) == address(0) || treasury_ == address(0)) revert ZeroAddress();
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        if (minBet_ == 0 || minBet_ > maxBet_) revert BadAmount();
        USDC = usdc;
        HOOK_GAS = hookGas;
        treasury = treasury_;
        feeBps = feeBps_;
        minBet = minBet_;
        maxBet = maxBet_;
        if (firstId != 0) {
            nextOfferId = firstId;
            nextBetId = firstId;
        }
        emit FeeSet(feeBps_, treasury_);
        emit LimitsSet(minBet_, maxBet_);
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    // ------------------------------------------------------------------ take

    /// @inheritdoc IOddsBookV3
    function take(SignedOffer calldata o, bytes calldata signature, uint256 takerAmount)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 betId)
    {
        bytes32 offerHash = _hashTypedDataV4(_structHash(o));
        OfferState storage st = _state[offerHash];
        if (st.cancelled || o.nonce < minNonce[o.offerer]) revert OfferCancelled();
        if (block.timestamp > o.expiresAt) revert OfferExpiredErr();
        if (msg.sender == o.offerer || msg.sender == o.funder) revert SelfTake();
        if (o.challengeTo != address(0) && o.challengeTo != msg.sender) {
            // Directed: only the target, until the exclusive window (if any) closes.
            if (o.exclusiveUntil == 0 || block.timestamp <= o.exclusiveUntil) revert NotChallenged();
        }

        uint256 offerId = st.offerId;
        if (offerId == 0) offerId = _open(o, offerHash, signature, st);

        uint256 offererSlice = _fill(o, st, takerAmount);
        if (o.funder != o.offerer) _commit(o.offerer, o.funder, offererSlice);

        betId = _newBet(o, offerId, offererSlice, takerAmount);
        USDC.safeTransferFrom(o.funder, address(this), offererSlice);
        USDC.safeTransferFrom(msg.sender, address(this), takerAmount);
    }

    /// @inheritdoc IOddsBookV3
    function cancel(SignedOffer calldata o) external nonReentrant {
        if (msg.sender != o.offerer) revert NotOfferer();
        bytes32 offerHash = _hashTypedDataV4(_structHash(o));
        OfferState storage st = _state[offerHash];
        if (st.cancelled) revert OfferCancelled();
        st.cancelled = true;
        emit SignedOfferCancelled(offerHash, msg.sender, st.offerId);
    }

    /// @inheritdoc IOddsBookV3
    function cancelUpTo(uint256 minNonce_) external {
        if (minNonce_ <= minNonce[msg.sender]) revert NonceUsed();
        minNonce[msg.sender] = minNonce_;
        emit NoncesCancelled(msg.sender, minNonce_);
    }

    // ------------------------------------------------------------- side bets

    /// @inheritdoc IOddsBookV3
    function sideBet(uint256 betId, bool onYes, uint256 amount) external nonReentrant whenNotPaused {
        IOddsBook.Bet storage b = _bets[betId];
        if (b.status != IOddsBook.BetStatus.Live) revert BetNotLive();
        if (block.timestamp >= b.sideCloseAt) revert SidesClosed();
        if (amount < minBet) revert BetTooSmall();
        if (amount > maxBet) revert BetTooLarge();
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

    /// @inheritdoc IOddsBookV3
    /// @dev Refunded bet or a pool with an empty side: every side bettor gets their stake back.
    /// Otherwise winners share what is left pro rata; the last claimer receives the exact remainder.
    function claimSide(uint256 betId) external nonReentrant {
        IOddsBook.Bet storage b = _bets[betId];
        IOddsBook.BetStatus status = b.status;
        if (status != IOddsBook.BetStatus.Settled && status != IOddsBook.BetStatus.Refunded) revert NotSettled();
        uint256 yes = _sideYesOf[betId][msg.sender];
        uint256 no = _sideNoOf[betId][msg.sender];
        if (yes + no == 0) revert NothingToClaim();
        _sideYesOf[betId][msg.sender] = 0;
        _sideNoOf[betId][msg.sender] = 0;

        uint256 amount;
        if (status == IOddsBook.BetStatus.Refunded || b.sideYes == 0 || b.sideNo == 0) {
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

    /// @inheritdoc IOddsBookV3
    function settle(uint256 betId, bytes calldata params, bytes calldata proof) external nonReentrant {
        IOddsBook.Bet storage b = _bets[betId];
        if (b.status != IOddsBook.BetStatus.Live) revert BetNotLive();
        OfferInfo storage info = _info[b.offerId];
        if (keccak256(params) != info.paramsHash) revert BadParams();
        // The source is an allow-listed plug-in and every state-changing function here is nonReentrant, so the
        // only re-entry possible is a read, which correctly sees the bet as still live.
        // slither-disable-next-line reentrancy-no-eth
        Outcome outcome = ISettlementSource(b.source).resolve(params, b.startAt, b.deadline, proof);
        if (outcome == Outcome.Pending) revert OutcomePending();

        address funder = info.funder;
        uint256 oStake = b.offererStake;
        uint256 tStake = b.takerStake;
        uint256 fee = 0;
        b.outcome = outcome;

        if (outcome == Outcome.Refund) {
            b.status = IOddsBook.BetStatus.Refunded;
            emit BetRefunded(betId);
            if (funder != b.offerer) _release(b.offerer, funder, oStake, 0);
            _pay(funder, oStake);
            _pay(b.taker, tStake);
        } else {
            b.status = IOddsBook.BetStatus.Settled;
            uint256 pot = oStake + tStake;
            fee = (pot * b.feeBps) / 10_000;
            bool offererWon = outcome == Outcome.Yes;
            // `winner` names the side that won (the offerer's identity, not its funder); the payout goes to the
            // funder when the offerer won.
            emit BetSettled(betId, outcome, offererWon ? b.offerer : b.taker, pot - fee, fee);
            if (funder != b.offerer) {
                _release(b.offerer, funder, oStake, offererWon ? -int256(tStake - fee) : int256(oStake));
            }
            _pay(offererWon ? funder : b.taker, pot - fee);
            _settleSides(b, outcome);
            if (fee != 0) _pay(treasury, fee);
        }

        _callHook(betId, b, info, params, outcome, fee);
    }

    /// @inheritdoc IOddsBookV3
    function claim() external nonReentrant {
        uint256 amount = claimable[msg.sender];
        if (amount == 0) revert NothingToClaim();
        claimable[msg.sender] = 0;
        emit Claimed(msg.sender, amount);
        USDC.safeTransfer(msg.sender, amount);
    }

    // ------------------------------------------------------- allowance lines

    /// @inheritdoc IOddsBookV3
    function setLine(address agent, uint256 allowance, uint256 dailyLossLimit) external {
        if (agent == address(0)) revert ZeroAddress();
        Line storage l = _lines[agent];
        if (l.parent != address(0) && l.parent != msg.sender) revert NotParent();
        // No loops: the agent may not sit above the caller.
        address a = msg.sender;
        for (uint256 i; i <= MAX_LINE_DEPTH && a != address(0); ++i) {
            if (a == agent) revert BadLine();
            a = _lines[a].parent;
        }
        l.parent = msg.sender;
        l.allowance = allowance.toUint96();
        l.dailyLossLimit = dailyLossLimit.toUint96();
        emit LineSet(msg.sender, agent, allowance, dailyLossLimit);
    }

    /// @inheritdoc IOddsBookV3
    function removeLine(address agent) external {
        Line storage l = _lines[agent];
        if (l.parent != msg.sender) revert NotParent();
        if (l.atRisk != 0) revert LineBusy();
        delete _lines[agent];
        emit LineRemoved(msg.sender, agent);
    }

    // ----------------------------------------------------------------- owner

    function setSource(address source, bool allowed) external onlyOwner {
        if (source == address(0)) revert ZeroAddress();
        allowedSource[source] = allowed;
        emit SourceSet(source, allowed);
    }

    /// @notice Blocks takes and side bets. Never blocks cancels, settlement or claims.
    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit PausedSet(paused_);
    }

    function setLimits(uint256 minBet_, uint256 maxBet_) external onlyOwner {
        if (minBet_ == 0 || minBet_ > maxBet_) revert BadAmount();
        minBet = minBet_;
        maxBet = maxBet_;
        emit LimitsSet(minBet_, maxBet_);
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

    /// @inheritdoc IOddsBookV3
    function hashOffer(SignedOffer calldata o) external view returns (bytes32) {
        return _hashTypedDataV4(_structHash(o));
    }

    function offerState(bytes32 offerHash) external view returns (OfferState memory) {
        return _state[offerHash];
    }

    function offerInfo(uint256 offerId) external view returns (OfferInfo memory) {
        return _info[offerId];
    }

    function getBet(uint256 betId) external view returns (IOddsBook.Bet memory) {
        return _bets[betId];
    }

    function lineOf(address agent) external view returns (Line memory) {
        return _lines[agent];
    }

    function linePaused(address agent) external view returns (bool) {
        return _isPaused(_lines[agent], _today());
    }

    function sideStakeOf(uint256 betId, address bettor) external view returns (uint256 yes, uint256 no) {
        return (_sideYesOf[betId][bettor], _sideNoOf[betId][bettor]);
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // -------------------------------------------------------------- internal

    function _structHash(SignedOffer calldata o) internal pure returns (bytes32) {
        // Two halves keep the stack shallow; abi.encode of static words concatenates exactly.
        return keccak256(
            bytes.concat(
                abi.encode(
                    OFFER_TYPEHASH, o.offerer, o.funder, o.source, keccak256(o.params), o.offererStake, o.takerStake
                ),
                abi.encode(o.expiresAt, o.deadline, o.duration, o.challengeTo, o.exclusiveUntil, o.title, o.nonce)
            )
        );
    }

    /// @dev First take of an offer: check the signature and the terms, give it an id and keep what settlement needs.
    function _open(SignedOffer calldata o, bytes32 offerHash, bytes calldata signature, OfferState storage st)
        internal
        returns (uint256 offerId)
    {
        if (!SignatureChecker.isValidSignatureNowCalldata(o.offerer, offerHash, signature)) revert BadSignature();
        if (!allowedSource[o.source]) revert SourceNotAllowed();
        if (o.offerer == address(0) || o.funder == address(0)) revert ZeroAddress();
        if (o.offererStake == 0 || o.takerStake == 0) revert BadAmount();
        if (o.deadline != 0) {
            // A take at the last moment must still start before the deadline.
            if (o.deadline <= uint256(o.expiresAt) + START_DELAY) revert BadTimes();
        } else if (o.duration == 0) {
            revert BadTimes();
        }
        // Totals must fit the uint96 fill counters.
        o.offererStake.toUint96();
        o.takerStake.toUint96();
        ISettlementSource(o.source).checkParams(o.params);

        offerId = nextOfferId++;
        st.offerId = offerId.toUint64();
        _info[offerId] = OfferInfo({
            offerHash: offerHash,
            paramsHash: keccak256(o.params),
            title: o.title,
            funder: o.funder,
            challengeTo: o.challengeTo
        });
        emit OfferOpened(offerId, offerHash, o.offerer, o);
    }

    /// @dev Records a take of `takerAmount` and returns the offerer's matching slice. The slice follows the signed
    /// ratio, rounded down (in the offerer's favour); the take that fills the offer gets everything left, so no stake
    /// is ever stranded.
    function _fill(SignedOffer calldata o, OfferState storage st, uint256 takerAmount)
        internal
        returns (uint256 offererSlice)
    {
        uint256 takerFilled = st.takerFilled;
        uint256 remaining = o.takerStake - takerFilled;
        if (takerAmount == 0 || takerAmount > remaining) revert BadAmount();
        // Below the minimum only to finish an offer.
        if (takerAmount < minBet && takerAmount != remaining) revert BetTooSmall();
        bool full = takerAmount == remaining;
        offererSlice = full ? o.offererStake - st.offererFilled : (takerAmount * o.offererStake) / o.takerStake;
        if (offererSlice == 0) revert BadAmount();
        if (takerAmount > maxBet || offererSlice > maxBet) revert BetTooLarge();
        st.takerFilled = uint96(takerFilled + takerAmount);
        st.offererFilled += uint96(offererSlice);
    }

    function _newBet(SignedOffer calldata o, uint256 offerId, uint256 offererSlice, uint256 takerAmount)
        internal
        returns (uint256 betId)
    {
        uint64 startAt = uint64(block.timestamp) + START_DELAY;
        uint64 deadline = o.deadline != 0 ? o.deadline : startAt + o.duration;
        uint64 sideCloseAt = startAt + (deadline - startAt) / 2;

        betId = nextBetId++;
        IOddsBook.Bet storage b = _bets[betId];
        b.offerer = o.offerer;
        b.offererStake = uint96(offererSlice);
        b.taker = msg.sender;
        b.takerStake = uint96(takerAmount);
        b.source = o.source;
        b.startAt = startAt;
        b.feeBps = feeBps;
        b.status = IOddsBook.BetStatus.Live;
        b.offerId = offerId.toUint64();
        b.deadline = deadline;
        b.sideCloseAt = sideCloseAt;
        emit OfferTaken(offerId, betId, msg.sender, offererSlice, takerAmount, startAt, deadline, sideCloseAt);
    }

    function _today() internal view returns (uint32) {
        return uint32(block.timestamp / 1 days);
    }

    function _isPaused(Line storage l, uint32 today) internal view returns (bool) {
        uint256 limit = l.dailyLossLimit;
        return limit != 0 && l.day == today && l.lossToday >= int256(limit);
    }

    /// @dev Puts `stake` at risk on every line from `offerer` up to `funder`. Reverts unless the lines reach the
    /// funder (its consent: it opened the top line) and each has room and is not paused.
    function _commit(address offerer, address funder, uint256 stake) internal {
        uint32 today = _today();
        address a = offerer;
        for (uint256 i; i < MAX_LINE_DEPTH; ++i) {
            Line storage l = _lines[a];
            address p = l.parent;
            if (p == address(0)) revert NotFunded();
            if (_isPaused(l, today)) revert LineIsPaused(a);
            uint256 risk = uint256(l.atRisk) + stake;
            if (risk > l.allowance) revert OverAllowance(a);
            l.atRisk = uint96(risk);
            if (p == funder) return;
            a = p;
        }
        revert NotFunded();
    }

    /// @dev Takes `stake` off the lines `_commit` put it on and counts `loss` (negative for a win) toward each line's
    /// daily loss limit. Never reverts: a line can't move or close while stake is at risk under it.
    function _release(address offerer, address funder, uint256 stake, int256 loss) internal {
        uint32 today = _today();
        address a = offerer;
        for (uint256 i; i < MAX_LINE_DEPTH; ++i) {
            Line storage l = _lines[a];
            l.atRisk -= uint96(stake);
            uint256 limit = l.dailyLossLimit;
            if (loss != 0 && limit != 0) {
                if (l.day != today) {
                    l.day = today;
                    l.lossToday = 0;
                }
                bool was = l.lossToday >= int256(limit);
                int96 next = l.lossToday + int96(loss);
                l.lossToday = next;
                if (!was && next >= int256(limit)) emit LinePaused(a, today, next);
            }
            address p = l.parent;
            if (p == funder || p == address(0)) return;
            a = p;
        }
    }

    /// @dev Gas floor: without it a low gas estimate lets the try below run out of gas and silently skip the
    /// record. With it, eth_estimateGas must size the transaction so the hook gets all of HOOK_GAS (64/63 covers
    /// the gas a call keeps back).
    function _callHook(
        uint256 betId,
        IOddsBook.Bet storage b,
        OfferInfo storage info,
        bytes calldata params,
        Outcome outcome,
        uint256 fee
    ) internal {
        IRecordHook hook = recordHook;
        if (address(hook) == address(0)) return;
        IRecordHook.Settlement memory s = IRecordHook.Settlement({
            betId: betId,
            offerer: b.offerer,
            taker: b.taker,
            outcome: outcome,
            offererStake: b.offererStake,
            takerStake: b.takerStake,
            fee: fee,
            challengeTo: info.challengeTo,
            title: info.title,
            source: b.source,
            params: params
        });
        if (gasleft() < (HOOK_GAS * 64) / 63 + HOOK_GAS_MARGIN) revert HookGasTooLow();
        try hook.onBetSettled{gas: HOOK_GAS}(s) returns (bool written) {
            if (written) emit RecordWritten(betId, s.offerer);
            else emit RecordWriteFailed(betId, s.offerer);
        } catch {
            emit RecordWriteFailed(betId, s.offerer);
        }
    }

    /// @dev Fixes the side pool at settlement. Both sides staked: take the fee from the losing side and leave the
    /// rest for the winners to claim. Otherwise every side bettor is refunded on claim.
    function _settleSides(IOddsBook.Bet storage b, Outcome outcome) internal {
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

    /// @dev Pushes USDC without reverting. If the transfer fails (for example a blocked recipient), the amount is
    /// credited to `claimable` instead.
    function _pay(address to, uint256 amount) internal {
        if (amount == 0) return;
        if (!USDC.trySafeTransfer(to, amount)) {
            claimable[to] += amount;
            emit PayoutClaimable(to, amount);
        }
    }
}
