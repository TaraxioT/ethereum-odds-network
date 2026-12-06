// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

import {IRecordHook} from "../interfaces/IRecordHook.sol";
import {ITitles, INameBook} from "../interfaces/ITitles.sol";
import {Outcome} from "../interfaces/ISettlementSource.sol";
import {IOddsBook} from "../interfaces/IOddsBook.sol";

/// @notice The one ENSv2 PermissionedResolver setter the hook uses. Names are in DNS wire format.
interface ITextSetter {
    function setText(bytes calldata name, string calldata key, string calldata value) external;
}

/// @notice The record view of the hook this one replaces.
interface IPriorRecords {
    function records(address account)
        external
        view
        returns (uint32 bets, uint32 won, uint32 lost, uint32 refunded, int128 netMicroUsdc);

    function linkOf(address account) external view returns (address resolver, bytes memory dnsName);
}

/// @title EnsRecordHook (v3, D84)
/// @notice Keeps a betting record for BOTH sides of every bet and writes it as the text record `odds-record` on
/// each side's own ENS resolver, e.g. `v1 bets=17 won=12 lost=5 net=+31.20` (bets counts refunds too; net is in
/// USDC after fees). The taker's net mirrors the offerer's: the winner gets the loser's stake less the fee. When a
/// callout settles (a directed offer taken by its target), the winner's ENS name is written as `marked-by` on the
/// loser's own resolver. Every settled bet is reported to the titles.
/// @dev The hook holds only the `odds-record` and `marked-by` setter roles on each resolver. It serves two books:
/// `BOOK` (v2, `onBetSettled`) and `LEGACY_BOOK` (v1, `onSettled`), both fixed at deploy, so the owner can never
/// feed it a result. Records carry on from `PRIOR`, the hook it replaces: an account's stats are imported on its
/// first settlement here, and an account with no link here uses its link there (so `nameOf` keeps naming people
/// while their names move to new resolvers). Takers' bets settled before this hook can be counted once each with
/// `backfillTakers`, which reads them from `BOOK`. Stats are kept even when a write fails (unlinked name, missing
/// role), so a later write or `sync` catches the text up.
contract EnsRecordHook is IRecordHook, INameBook, Ownable2Step {
    using Strings for uint256;
    using Strings for address;

    string public constant KEY = "odds-record";
    string public constant MARK_KEY = "marked-by";

    struct Link {
        address resolver;
        bool own; // set here (by `link` or `unlink`); otherwise PRIOR's link applies
        bytes dnsName;
    }

    struct Record {
        uint32 bets;
        uint32 won;
        uint32 lost;
        uint24 refunded;
        bool imported; // stats from PRIOR were added
        int128 netMicroUsdc;
    }

    /// @notice OddsBook v2: the caller of `onBetSettled`.
    address public immutable BOOK;
    /// @notice The first OddsBook (0 if none): the caller of `onSettled` for bets still open there.
    address public immutable LEGACY_BOOK;
    /// @notice The hook this one replaces (0 if none); its stats are the starting point here.
    IPriorRecords public immutable PRIOR;

    /// @notice The titles contract, set once.
    ITitles public titles;

    mapping(address account => Link) internal _links;
    mapping(address account => Record) internal _records;
    /// @notice Bets whose taker has been counted here (settled through this hook, or backfilled).
    mapping(uint256 betId => bool) public takerCounted;

    event Linked(address indexed account, address indexed resolver, bytes dnsName);
    event Unlinked(address indexed account);
    event RecordUpdated(address indexed account, string text, bool written);
    /// @notice A callout settled: `winner`'s name was written as `marked-by` on `loser`'s resolver.
    event MarkWritten(uint256 indexed betId, address indexed loser, address indexed winner, string by, bool written);
    event TitlesSet(address indexed titles);
    event TitlesCallFailed(uint256 indexed betId);
    /// @notice A taker's bet settled before this hook was counted from the book.
    event TakerBackfilled(uint256 indexed betId, address indexed taker);

    error OnlyBook();
    error ZeroAddress();
    error TitlesAlreadySet();
    error NotSettled(uint256 betId);

    constructor(address book, address legacyBook, IPriorRecords prior, address owner_) Ownable(owner_) {
        if (book == address(0)) revert ZeroAddress();
        BOOK = book;
        LEGACY_BOOK = legacyBook;
        PRIOR = prior;
    }

    // ---------------------------------------------------------------- owner

    /// @notice Called by the network when it issues a name: `account`'s record goes to `dnsName` on `resolver`.
    function link(address account, address resolver, bytes calldata dnsName) external onlyOwner {
        if (account == address(0) || resolver == address(0)) revert ZeroAddress();
        _links[account] = Link(resolver, true, dnsName);
        emit Linked(account, resolver, dnsName);
    }

    /// @notice Stops writing `account`'s record anywhere (PRIOR's link no longer applies either).
    function unlink(address account) external onlyOwner {
        _links[account] = Link(address(0), true, "");
        emit Unlinked(account);
    }

    /// @notice Wires the titles contract. Once only, so results can't be routed elsewhere later.
    function setTitles(ITitles titles_) external onlyOwner {
        if (address(titles) != address(0)) revert TitlesAlreadySet();
        if (address(titles_) == address(0)) revert ZeroAddress();
        titles = titles_;
        emit TitlesSet(address(titles_));
    }

    // ---------------------------------------------------------------- views

    /// @notice Where `account`'s record is written: its link here, else its link on PRIOR.
    function linkOf(address account) public view returns (address resolver, bytes memory dnsName) {
        Link storage l = _links[account];
        if (l.own || address(PRIOR) == address(0)) return (l.resolver, l.dnsName);
        return PRIOR.linkOf(account);
    }

    /// @notice True when `account` was linked (or unlinked) on this hook itself, not only on PRIOR.
    function linkedHere(address account) external view returns (bool) {
        return _links[account].own;
    }

    /// @inheritdoc INameBook
    function nameOf(address account) public view returns (string memory) {
        (, bytes memory dns) = linkOf(account);
        return _dotted(dns);
    }

    /// @notice `account`'s record, including what it carried over from `PRIOR`.
    function records(address account)
        public
        view
        returns (uint32 bets, uint32 won, uint32 lost, uint32 refunded, int128 netMicroUsdc)
    {
        Record memory r = _records[account];
        (bets, won, lost, refunded, netMicroUsdc) = (r.bets, r.won, r.lost, r.refunded, r.netMicroUsdc);
        if (!r.imported && address(PRIOR) != address(0)) {
            (uint32 b, uint32 w, uint32 l, uint32 rf, int128 n) = PRIOR.records(account);
            (bets, won, lost, refunded, netMicroUsdc) = (bets + b, won + w, lost + l, refunded + rf, netMicroUsdc + n);
        }
    }

    /// @notice The text the hook writes for `account`.
    function recordText(address account) public view returns (string memory) {
        (uint32 bets, uint32 won, uint32 lost,, int128 net) = records(account);
        return string.concat(
            "v1 bets=",
            uint256(bets).toString(),
            " won=",
            uint256(won).toString(),
            " lost=",
            uint256(lost).toString(),
            " net=",
            _usd(net)
        );
    }

    // ----------------------------------------------------------- settlement

    /// @inheritdoc IRecordHook
    function onBetSettled(Settlement calldata s) external returns (bool written) {
        if (msg.sender != BOOK) revert OnlyBook();
        _count(s.offerer, s.outcome, s.offererStake, s.takerStake, s.fee);
        written = _write(s.offerer);
        // The book refuses self-takes, so the taker is always the other side.
        takerCounted[s.betId] = true;
        _countTaker(s.taker, s.outcome, s.offererStake, s.takerStake, s.fee);
        _write(s.taker);

        if (s.outcome == Outcome.Yes || s.outcome == Outcome.No) {
            // A mark only when the callout's target itself took it.
            if (s.challengeTo != address(0) && s.challengeTo == s.taker) {
                (address winner, address loser) = s.outcome == Outcome.Yes ? (s.offerer, s.taker) : (s.taker, s.offerer);
                _mark(s.betId, loser, winner);
            }
        }

        ITitles t = titles;
        if (address(t) != address(0) && s.outcome != Outcome.Refund) {
            // The book's gas floor sizes the whole hook call, so a failure here is a real revert (for example a
            // missing role), never a short gas estimate. It must not undo the record written above.
            try t.onBet(s.title, s.betId, s.offerer, s.taker, s.outcome, s.source, s.params) {}
            catch {
                emit TitlesCallFailed(s.betId);
            }
        }
    }

    /// @inheritdoc IRecordHook
    function onSettled(
        uint256, /* betId */
        address offerer,
        Outcome outcome,
        uint256 offererStake,
        uint256 takerStake,
        uint256 fee
    ) external returns (bool written) {
        if (msg.sender != LEGACY_BOOK) revert OnlyBook(); // never address(0), so an unset LEGACY_BOOK blocks all
        _count(offerer, outcome, offererStake, takerStake, fee);
        return _write(offerer);
    }

    /// @notice Counts the taker's side of bets that settled on `BOOK` before this hook was in place (the hook
    /// before it counted only offerers), then writes each taker's record. Anyone may call it: every number comes
    /// from the book, and each bet is counted once. Reverts on a bet that has not settled or refunded.
    function backfillTakers(uint256[] calldata betIds) external {
        for (uint256 i; i < betIds.length; ++i) {
            uint256 id = betIds[i];
            if (takerCounted[id]) continue;
            IOddsBook.Bet memory b = IOddsBook(BOOK).getBet(id);
            if (b.status != IOddsBook.BetStatus.Settled && b.status != IOddsBook.BetStatus.Refunded) {
                revert NotSettled(id);
            }
            takerCounted[id] = true;
            uint256 fee;
            if (b.status == IOddsBook.BetStatus.Settled) {
                fee = ((uint256(b.offererStake) + uint256(b.takerStake)) * b.feeBps) / 10_000;
            }
            _countTaker(b.taker, b.outcome, b.offererStake, b.takerStake, fee);
            emit TakerBackfilled(id, b.taker);
            _write(b.taker);
        }
    }

    /// @notice Re-write `account`'s current record text (for example after linking a name). Anyone may call it;
    /// it only writes derived state.
    function sync(address account) external returns (bool written) {
        return _write(account);
    }

    // -------------------------------------------------------------- internal

    /// @dev `account`'s record, with PRIOR's stats added the first time it is touched here.
    function _imported(address account) internal returns (Record storage r) {
        r = _records[account];
        if (!r.imported) {
            r.imported = true;
            if (address(PRIOR) != address(0)) {
                (uint32 b, uint32 w, uint32 l, uint32 rf, int128 n) = PRIOR.records(account);
                r.bets += b;
                r.won += w;
                r.lost += l;
                r.refunded += uint24(rf);
                r.netMicroUsdc += n;
            }
        }
    }

    /// @dev The taker's side: it wins on `No` (the offerer's stake less the fee) and loses its stake on `Yes`.
    function _countTaker(address taker, Outcome outcome, uint256 offererStake, uint256 takerStake, uint256 fee)
        internal
    {
        Record storage r = _imported(taker);
        r.bets += 1;
        if (outcome == Outcome.No) {
            r.won += 1;
            r.netMicroUsdc += int128(int256(offererStake) - int256(fee));
        } else if (outcome == Outcome.Yes) {
            r.lost += 1;
            r.netMicroUsdc -= int128(int256(takerStake));
        } else {
            r.refunded += 1;
        }
    }

    function _count(address offerer, Outcome outcome, uint256 offererStake, uint256 takerStake, uint256 fee) internal {
        Record storage r = _imported(offerer);
        r.bets += 1;
        if (outcome == Outcome.Yes) {
            r.won += 1;
            r.netMicroUsdc += int128(int256(takerStake) - int256(fee));
        } else if (outcome == Outcome.No) {
            r.lost += 1;
            r.netMicroUsdc -= int128(int256(offererStake));
        } else {
            r.refunded += 1;
        }
    }

    function _write(address account) internal returns (bool written) {
        (address resolver, bytes memory dns) = linkOf(account);
        string memory text = recordText(account);
        if (resolver != address(0)) {
            // Covered by the book's gas floor (see OddsBook.settle), so this catch only sees real reverts.
            try ITextSetter(resolver).setText(dns, KEY, text) {
                written = true;
            } catch {}
        }
        emit RecordUpdated(account, text, written);
    }

    function _mark(uint256 betId, address loser, address winner) internal {
        (address resolver, bytes memory dns) = linkOf(loser);
        string memory by = nameOf(winner);
        if (bytes(by).length == 0) by = winner.toHexString();
        bool written;
        if (resolver != address(0)) {
            try ITextSetter(resolver).setText(dns, MARK_KEY, by) {
                written = true;
            } catch {}
        }
        emit MarkWritten(betId, loser, winner, by, written);
    }

    /// @dev DNS wire format to a dotted name: 0x05686f757365...00 -> "house...". "" for empty input.
    function _dotted(bytes memory dns) internal pure returns (string memory) {
        if (dns.length < 2) return "";
        bytes memory out = new bytes(dns.length - 2);
        uint256 i;
        uint256 o;
        while (i < dns.length) {
            uint256 len = uint8(dns[i]);
            if (len == 0 || i + 1 + len > dns.length) break;
            if (o != 0) out[o++] = ".";
            for (uint256 j; j < len; ++j) {
                out[o++] = dns[i + 1 + j];
            }
            i += len + 1;
        }
        assembly ("memory-safe") {
            mstore(out, o)
        }
        return string(out);
    }

    /// @dev Micro-USDC as signed dollars with two decimals, truncated: -1_234_567 -> "-1.23", 0 -> "+0.00".
    function _usd(int128 micro) internal pure returns (string memory) {
        uint256 abs = uint256(int256(micro < 0 ? -micro : micro));
        uint256 cents = (abs % 1e6) / 1e4;
        return
            string.concat(micro < 0 ? "-" : "+", (abs / 1e6).toString(), ".", cents < 10 ? "0" : "", cents.toString());
    }
}
