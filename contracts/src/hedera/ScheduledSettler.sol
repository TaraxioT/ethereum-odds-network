// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

import {IOddsBook} from "../interfaces/IOddsBook.sol";

/// @notice Hedera's schedule service (HIP-1215), a system contract at 0x16b. Its calls return a response code
/// instead of reverting: 22 is success.
interface IHederaScheduleService {
    function scheduleCall(address to, uint256 expirySecond, uint256 gasLimit, uint64 value, bytes calldata callData)
        external
        returns (int64 responseCode, address scheduleAddress);

    function hasScheduleCapacity(uint256 expirySecond, uint256 gasLimit) external view returns (bool);
}

/// @title ScheduledSettler
/// @notice Hedera testnet only (D90). Asks Hedera to call `OddsBook.settle(betId, "")` a few seconds after a bet's
/// deadline, so the winner is paid with no server running. The empty proof works because ChainlinkAtTimeSource finds
/// the Chainlink round in force at the deadline by itself.
/// @dev OddsBook is not changed: `settle` is open to anyone, so the scheduled call simply calls it. Measured on testnet
/// (6 December 2026): Hedera charges the schedule's creation fee to the caller of `arm` as gas (about 1.49M gas, about
/// 2.5 HBAR), and the scheduled call's own gas is paid from this contract's HBAR balance when it runs, so it must be
/// funded. Only listed armers may arm. Bets under $1 (pot) are not worth a schedule. Inside a Hedera contract HBAR
/// amounts are in tinybars.
contract ScheduledSettler is Ownable2Step {
    IHederaScheduleService public constant HSS = IHederaScheduleService(address(0x16b));
    int64 public constant SUCCESS = 22;
    /// @notice Seconds after the deadline the call runs: a moment for the price in force at the deadline to be final.
    uint64 public constant DELAY = 5;
    /// @notice Seconds tried after the first choice when Hedera has no room left in that second.
    uint64 public constant SEARCH = 10;
    /// @notice The least pot (both stakes) a bet must hold to be armed: $1 in 6-decimal dollars.
    uint256 public constant MIN_POT = 1e6;

    IOddsBook public immutable BOOK;
    /// @notice Gas for the scheduled settle call. Settle used about 118k on Hedera testnet, and Hedera bills at least
    /// 80% of the limit, so it is not padded much.
    uint256 public immutable SETTLE_GAS;

    struct Armed {
        uint64 at; // when the call runs (unix seconds); 0 = not armed
        address schedule; // the schedule's address on Hedera
    }

    mapping(uint256 betId => Armed) public armed;
    mapping(address => bool) public isArmer;

    event BetArmed(uint256 indexed betId, uint64 at, address schedule);
    event ArmerSet(address indexed armer, bool allowed);
    event Withdrawn(address indexed to, uint256 amount);

    error NotArmer();
    error AlreadyArmed();
    error BetNotLive();
    error PotTooSmall();
    error DeadlinePassed();
    error NoCapacity();
    error ScheduleFailed(int64 responseCode);
    error ZeroAddress();
    error SendFailed();

    constructor(IOddsBook book, address owner_, uint256 settleGas) Ownable(owner_) {
        if (address(book) == address(0)) revert ZeroAddress();
        BOOK = book;
        SETTLE_GAS = settleGas;
    }

    /// @notice HBAR sent here pays for the schedules.
    receive() external payable {}

    /// @notice Schedule the settle call for a live bet of $1 or more whose deadline has not passed.
    /// @return at When the call runs (unix seconds). @return schedule The schedule's address.
    function arm(uint256 betId) external returns (uint64 at, address schedule) {
        if (!isArmer[msg.sender] && msg.sender != owner()) revert NotArmer();
        if (armed[betId].at != 0) revert AlreadyArmed();
        IOddsBook.Bet memory b = BOOK.getBet(betId);
        if (b.status != IOddsBook.BetStatus.Live) revert BetNotLive();
        if (uint256(b.offererStake) + uint256(b.takerStake) < MIN_POT) revert PotTooSmall();
        if (b.deadline <= block.timestamp) revert DeadlinePassed();

        at = _firstFreeSecond(b.deadline + DELAY);
        int64 rc;
        (rc, schedule) =
            HSS.scheduleCall(address(BOOK), at, SETTLE_GAS, 0, abi.encodeCall(IOddsBook.settle, (betId, "")));
        if (rc != SUCCESS || schedule == address(0)) revert ScheduleFailed(rc);
        armed[betId] = Armed(at, schedule);
        emit BetArmed(betId, at, schedule);
    }

    function setArmer(address armer, bool allowed) external onlyOwner {
        if (armer == address(0)) revert ZeroAddress();
        isArmer[armer] = allowed;
        emit ArmerSet(armer, allowed);
    }

    /// @notice Take HBAR back out (in tinybars when called on Hedera).
    function withdraw(address payable to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        emit Withdrawn(to, amount);
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert SendFailed();
    }

    function _firstFreeSecond(uint64 t) internal view returns (uint64) {
        for (uint64 i; i <= SEARCH; i++) {
            if (HSS.hasScheduleCapacity(t + i, SETTLE_GAS)) return t + i;
        }
        revert NoCapacity();
    }
}
