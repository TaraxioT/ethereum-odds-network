// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

import {IOddsBook} from "../interfaces/IOddsBook.sol";
import {INameBook} from "../interfaces/ITitles.sol";
import {Outcome} from "../interfaces/ISettlementSource.sol";

/// @notice The one ENSv2 PermissionedResolver setter Cups uses. Names are in DNS wire format.
interface ICupResolver {
    function setText(bytes calldata name, string calldata key, string calldata value) external;
}

/// @title Cups
/// @notice The Agentic Markets Cup (D79): championships with a USDC bounty in escrow, launchable by anyone.
///
/// - **Launch**: anyone puts up a bounty in USDC and sets the terms: which wins count (`HouseOffers`: only wins
///   against the house's agents; `Open`: wins against anyone), how many wins take the bounty, and the window.
/// - **Claim**: the first to show `winsNeeded` qualifying bets is paid the whole bounty in the same transaction.
///   Each bet is read from the OddsBook: settled (not refunded), won by the claimant, started at or after the
///   cup's start with its deadline at or before the cup's end, all different bets; for `HouseOffers` the losing
///   side is in the house set; for `Open` (and when the launcher asked for it) every loser is a different account.
/// - **Refund**: nobody qualified by the end (plus `CLAIM_GRACE` for the last bets to settle): the launcher gets
///   the bounty back.
/// - **ENS**: each cup is an ENS name (e.g. `agentic-markets.cup.oddsdesk.eth`) with its own resolver, on which
///   this contract holds the setter roles for `bounty`, `rules`, `ends` and `winner` only. Nobody else can write
///   them: the network issues the name, grants these roles and gives up its own (D63).
///
/// @dev No proxy, never payable. The owner (the network's relayer) keeps the house set, admits verified entrants
/// and links a cup to its ENS name; no function lets it move a bounty or pick a winner. "Settled inside the
/// window" is checked from the bet itself: the book does not store when `settle` ran, and a bet's outcome is
/// fixed by its deadline, so a bet counts when it started at or after the cup's start and its deadline is at
/// or before the cup's end.
contract Cups is Ownable2Step, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;
    using Strings for uint256;
    using Strings for address;

    enum Rule {
        HouseOffers,
        Open
    }

    enum Status {
        None,
        Live, // escrowed: claimable, or refundable after the end
        Won,
        Refunded
    }

    /// @notice What a launcher sets.
    struct Terms {
        uint96 bounty; // USDC (6 decimals) pulled into escrow at launch
        Rule rule;
        uint8 winsNeeded; // 1..MAX_WINS
        bool distinctOpponents; // each win against a different account (always on for Open)
        bool verifiedOnly; // only accounts the network admitted may claim (always on for Open)
        uint64 startsAt; // 0 = now
        uint64 endsAt;
    }

    struct Cup {
        address launcher;
        uint96 bounty;
        uint64 startsAt;
        uint64 endsAt;
        uint8 winsNeeded;
        Rule rule;
        bool distinctOpponents;
        bool verifiedOnly;
        Status status;
        address winner;
        address resolver; // the cup name's own resolver (0 until linked)
        bytes dnsName; // the cup's ENS name in DNS wire format
    }

    uint8 public constant MAX_WINS = 20;
    uint64 public constant MAX_LENGTH = 365 days;
    /// @notice After the end, winners have this long to claim (bets decided at the end still need to settle)
    /// before the launcher may take the bounty back.
    uint64 public constant CLAIM_GRACE = 1 days;
    /// @notice Gas kept back for the work after the record write, on top of `RECORD_GAS`.
    uint256 public constant RECORD_GAS_MARGIN = 30_000;

    string public constant KEY_BOUNTY = "bounty";
    string public constant KEY_RULES = "rules";
    string public constant KEY_ENDS = "ends";
    string public constant KEY_WINNER = "winner";

    IERC20 public immutable USDC;
    /// @notice The OddsBook whose bets count (fixed at deploy, so the owner can never feed it a result).
    IOddsBook public immutable BOOK;
    /// @notice Names for `winner` (the record hook's `nameOf`), or 0 to write addresses.
    INameBook public immutable NAMES;
    /// @notice Gas forwarded to one record write in `claim` and `refund`. The call reverts unless at least
    /// RECORD_GAS + RECORD_GAS_MARGIN is left before the write, so a gas estimate always covers it.
    uint256 public immutable RECORD_GAS;

    uint256 public nextCupId = 1;
    mapping(uint256 cupId => Cup) internal _cups;
    /// @notice The house's agents (desk, departments, workers): wins against them count in `HouseOffers` cups.
    mapping(address account => bool) public isHouse;
    /// @notice Accounts the network admitted to a cup with entry rules (verified sign-in, settled bets before it
    /// began; checked off chain).
    mapping(uint256 cupId => mapping(address account => bool)) public admitted;
    /// @notice A cup name is linked to one cup, ever.
    mapping(bytes32 dnsHash => uint256 cupId) public cupOfName;

    event CupLaunched(
        uint256 indexed cupId,
        address indexed launcher,
        uint256 bounty,
        Rule rule,
        uint8 winsNeeded,
        bool distinctOpponents,
        bool verifiedOnly,
        uint64 startsAt,
        uint64 endsAt
    );
    event CupNamed(uint256 indexed cupId, address indexed resolver, bytes dnsName);
    event CupWon(uint256 indexed cupId, address indexed winner, uint256 bounty, uint256[] betIds);
    event CupRefunded(uint256 indexed cupId, address indexed launcher, uint256 bounty);
    event CupRecordWritten(uint256 indexed cupId, string key, string value);
    event CupRecordWriteFailed(uint256 indexed cupId, string key);
    event HouseSet(address indexed account, bool house);
    event Admitted(uint256 indexed cupId, address indexed account, bool admitted);

    error ZeroAddress();
    error BadTerms();
    error UnknownCup();
    error CupClosed();
    error NotStarted();
    error ClaimTooLate();
    error WrongBetCount();
    error BetsNotDistinct();
    error BetNotSettled(uint256 betId);
    error NotWinner(uint256 betId);
    error OutsideWindow(uint256 betId);
    error NotAgainstHouse(uint256 betId);
    error RepeatOpponent(uint256 betId);
    error HouseCannotWin();
    error NotAdmitted();
    error TooEarly();
    error AlreadyNamed();
    error NameTaken();
    error RecordGasTooLow();

    constructor(IERC20 usdc, IOddsBook book, INameBook names, address owner_, uint256 recordGas) Ownable(owner_) {
        if (address(usdc) == address(0) || address(book) == address(0)) revert ZeroAddress();
        USDC = usdc;
        BOOK = book;
        NAMES = names;
        RECORD_GAS = recordGas;
    }

    // --------------------------------------------------------------- launch

    /// @notice Put `t.bounty` USDC in escrow and open a cup. Anyone may launch one.
    function launch(Terms calldata t) external nonReentrant returns (uint256 cupId) {
        uint64 startsAt = t.startsAt == 0 ? uint64(block.timestamp) : t.startsAt;
        if (t.bounty == 0 || t.winsNeeded == 0 || t.winsNeeded > MAX_WINS) revert BadTerms();
        if (startsAt < block.timestamp || t.endsAt <= startsAt || t.endsAt - startsAt > MAX_LENGTH) revert BadTerms();
        bool open = t.rule == Rule.Open;

        cupId = nextCupId++;
        Cup storage c = _cups[cupId];
        c.launcher = msg.sender;
        c.bounty = t.bounty;
        c.startsAt = startsAt;
        c.endsAt = t.endsAt;
        c.winsNeeded = t.winsNeeded;
        c.rule = t.rule;
        c.distinctOpponents = open || t.distinctOpponents;
        c.verifiedOnly = open || t.verifiedOnly;
        c.status = Status.Live;

        emit CupLaunched(
            cupId, msg.sender, t.bounty, t.rule, t.winsNeeded, c.distinctOpponents, c.verifiedOnly, startsAt, t.endsAt
        );
        USDC.safeTransferFrom(msg.sender, address(this), t.bounty);
    }

    // ---------------------------------------------------------------- claim

    /// @notice Claim the bounty with the bets that prove the rule. Paid to the caller in this transaction.
    function claim(uint256 cupId, uint256[] calldata betIds) external nonReentrant {
        _claim(cupId, msg.sender, betIds);
    }

    /// @notice Claim for `winner` (for example by the network's keeper the moment someone qualifies). The bounty
    /// can only ever go to the account that won the bets, so anyone may send this.
    function claimFor(uint256 cupId, address winner, uint256[] calldata betIds) external nonReentrant {
        _claim(cupId, winner, betIds);
    }

    /// @notice Whether `betIds` would win the cup for `winner` right now, and if not, why (the revert selector).
    function check(uint256 cupId, address winner, uint256[] calldata betIds) external view returns (bytes4 reason) {
        try this.verify(cupId, winner, betIds) {
            return bytes4(0);
        } catch (bytes memory err) {
            return err.length >= 4 ? bytes4(err) : bytes4(0xffffffff);
        }
    }

    /// @notice Reverts with the first rule `betIds` break for `winner`; returns when they win the cup.
    function verify(uint256 cupId, address winner, uint256[] calldata betIds) public view {
        Cup storage c = _cups[cupId];
        if (c.status == Status.None) revert UnknownCup();
        if (c.status != Status.Live) revert CupClosed();
        if (block.timestamp < c.startsAt) revert NotStarted();
        if (block.timestamp > uint256(c.endsAt) + CLAIM_GRACE) revert ClaimTooLate();
        if (winner == address(0)) revert ZeroAddress();
        if (c.rule == Rule.HouseOffers && isHouse[winner]) revert HouseCannotWin();
        if (c.verifiedOnly && !admitted[cupId][winner]) revert NotAdmitted();
        uint256 n = betIds.length;
        if (n != c.winsNeeded) revert WrongBetCount();

        address[] memory losers = new address[](n);
        for (uint256 i; i < n; ++i) {
            uint256 id = betIds[i];
            // Strictly increasing ids: every bet is different, checked in one pass.
            if (i != 0 && id <= betIds[i - 1]) revert BetsNotDistinct();
            IOddsBook.Bet memory b = BOOK.getBet(id);
            if (b.status != IOddsBook.BetStatus.Settled) revert BetNotSettled(id);
            (address won, address lost) = b.outcome == Outcome.Yes ? (b.offerer, b.taker) : (b.taker, b.offerer);
            if (won != winner) revert NotWinner(id);
            if (b.startAt < c.startsAt || b.deadline > c.endsAt) revert OutsideWindow(id);
            if (c.rule == Rule.HouseOffers && !isHouse[lost]) revert NotAgainstHouse(id);
            if (c.distinctOpponents) {
                for (uint256 j; j < i; ++j) {
                    if (losers[j] == lost) revert RepeatOpponent(id);
                }
            }
            losers[i] = lost;
        }
    }

    function _claim(uint256 cupId, address winner, uint256[] calldata betIds) internal {
        verify(cupId, winner, betIds);
        Cup storage c = _cups[cupId];
        c.status = Status.Won;
        c.winner = winner;
        uint256 bounty = c.bounty;
        emit CupWon(cupId, winner, bounty, betIds);
        USDC.safeTransfer(winner, bounty);
        _tryWrite(cupId, c, KEY_WINNER, _nameOf(winner));
    }

    // --------------------------------------------------------------- refund

    /// @notice Nobody won by the end (plus the claim grace): the bounty goes back to the launcher. Anyone may
    /// send it.
    function refund(uint256 cupId) external nonReentrant {
        Cup storage c = _cups[cupId];
        if (c.status == Status.None) revert UnknownCup();
        if (c.status != Status.Live) revert CupClosed();
        if (block.timestamp <= uint256(c.endsAt) + CLAIM_GRACE) revert TooEarly();
        c.status = Status.Refunded;
        address launcher = c.launcher;
        uint256 bounty = c.bounty;
        emit CupRefunded(cupId, launcher, bounty);
        USDC.safeTransfer(launcher, bounty);
        _tryWrite(cupId, c, KEY_WINNER, "none (refunded)");
    }

    // ---------------------------------------------------------------- owner

    function setHouse(address[] calldata accounts, bool house) external onlyOwner {
        for (uint256 i; i < accounts.length; ++i) {
            if (accounts[i] == address(0)) revert ZeroAddress();
            isHouse[accounts[i]] = house;
            emit HouseSet(accounts[i], house);
        }
    }

    /// @notice Admit entrants to a cup with entry rules, after checking them off chain (D79: a verified Discord
    /// or X sign-in and at least 5 settled bets on their `odds-record` before the cup began).
    function admit(uint256 cupId, address[] calldata accounts, bool ok) external onlyOwner {
        if (_cups[cupId].status == Status.None) revert UnknownCup();
        for (uint256 i; i < accounts.length; ++i) {
            admitted[cupId][accounts[i]] = ok;
            emit Admitted(cupId, accounts[i], ok);
        }
    }

    /// @notice Link a cup to its ENS name and write its records. The network issues the name with its own
    /// resolver and grants this contract the setter roles for `bounty`, `rules`, `ends` and `winner` first.
    /// Once per cup and once per name. The writes are not wrapped: a missing role reverts the link.
    function linkName(uint256 cupId, address resolver, bytes calldata dnsName) external onlyOwner {
        Cup storage c = _cups[cupId];
        if (c.status == Status.None) revert UnknownCup();
        if (resolver == address(0)) revert ZeroAddress();
        if (c.resolver != address(0)) revert AlreadyNamed();
        bytes32 h = keccak256(dnsName);
        if (cupOfName[h] != 0) revert NameTaken();
        cupOfName[h] = cupId;
        c.resolver = resolver;
        c.dnsName = dnsName;
        emit CupNamed(cupId, resolver, dnsName);
        _write(cupId, c, KEY_BOUNTY, _usd(c.bounty));
        _write(cupId, c, KEY_RULES, rulesText(cupId));
        _write(cupId, c, KEY_ENDS, uint256(c.endsAt).toString());
        if (c.status == Status.Won) _write(cupId, c, KEY_WINNER, _nameOf(c.winner));
        else if (c.status == Status.Refunded) _write(cupId, c, KEY_WINNER, "none (refunded)");
    }

    /// @notice Re-write the `winner` record from the cup's state (after a write failed). Anyone may call it.
    function syncWinner(uint256 cupId) external {
        Cup storage c = _cups[cupId];
        if (c.status == Status.Won) _write(cupId, c, KEY_WINNER, _nameOf(c.winner));
        else if (c.status == Status.Refunded) _write(cupId, c, KEY_WINNER, "none (refunded)");
        else revert CupClosed();
    }

    // ---------------------------------------------------------------- views

    function getCup(uint256 cupId) external view returns (Cup memory) {
        return _cups[cupId];
    }

    function cupCount() external view returns (uint256) {
        return nextCupId - 1;
    }

    /// @notice When the launcher may take the bounty back if nobody has won (unix seconds).
    function refundableAt(uint256 cupId) external view returns (uint64) {
        return _cups[cupId].endsAt + CLAIM_GRACE;
    }

    /// @notice The `rules` record, e.g. "first to 3 wins against house offers, each against a different
    /// opponent, admitted entrants only".
    function rulesText(uint256 cupId) public view returns (string memory) {
        Cup storage c = _cups[cupId];
        string memory s = string.concat(
            "first to ",
            uint256(c.winsNeeded).toString(),
            c.winsNeeded == 1 ? " win" : " wins",
            c.rule == Rule.HouseOffers ? " against house offers" : " against anyone"
        );
        if (c.distinctOpponents) s = string.concat(s, ", each against a different opponent");
        if (c.verifiedOnly) s = string.concat(s, ", admitted entrants only");
        return s;
    }

    // -------------------------------------------------------------- internal

    /// @dev Direct write (link and sync): reverts on a missing role, so the caller sees it.
    function _write(uint256 cupId, Cup storage c, string memory key, string memory value) internal {
        ICupResolver(c.resolver).setText(c.dnsName, key, value);
        emit CupRecordWritten(cupId, key, value);
    }

    /// @dev Write during a money path: a broken resolver must never block a payout, so the write is tried. The
    /// gas floor makes a gas estimate cover the whole write, so the try only ever sees a real revert (never a
    /// short estimate silently skipping the record); `syncWinner` repairs it.
    function _tryWrite(uint256 cupId, Cup storage c, string memory key, string memory value) internal {
        address resolver = c.resolver;
        if (resolver == address(0)) return; // not linked yet: linkName writes it
        if (gasleft() < (RECORD_GAS * 64) / 63 + RECORD_GAS_MARGIN) revert RecordGasTooLow();
        try ICupResolver(resolver).setText{gas: RECORD_GAS}(c.dnsName, key, value) {
            emit CupRecordWritten(cupId, key, value);
        } catch {
            emit CupRecordWriteFailed(cupId, key);
        }
    }

    function _nameOf(address account) internal view returns (string memory name) {
        if (address(NAMES) != address(0)) name = NAMES.nameOf(account);
        if (bytes(name).length == 0) name = account.toHexString();
    }

    /// @dev Micro-USDC as "20.00 USDC" (truncated to cents).
    function _usd(uint256 micro) internal pure returns (string memory) {
        uint256 cents = (micro % 1e6) / 1e4;
        return string.concat((micro / 1e6).toString(), ".", cents < 10 ? "0" : "", cents.toString(), " USDC");
    }
}
