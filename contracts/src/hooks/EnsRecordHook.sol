// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

import {IRecordHook} from "../interfaces/IRecordHook.sol";
import {Outcome} from "../interfaces/ISettlementSource.sol";

/// @notice The previous hook's public stats, read once more on each carry-over.
interface IPreviousRecords {
    function records(address account)
        external
        view
        returns (uint32 bets, uint32 won, uint32 lost, uint32 refunded, int128 netMicroUsdc);
}

/// @notice The one ENSv2 PermissionedResolver setter the hook uses. Names are in DNS wire format.
interface ITextSetter {
    function setText(bytes calldata name, string calldata key, string calldata value) external;
}

/// @title EnsRecordHook
/// @notice Keeps each offerer's betting record and writes it as the text record `odds-record` on the offerer's
/// own ENS resolver, e.g. `v1 bets=17 won=12 lost=5 net=+31.20` (bets counts refunds too; net is in USDC after
/// fees). The hook holds only the `odds-record` setter role on each agent's resolver.
/// @dev Stats are kept even when the write fails (unlinked name, missing role), so a later write or `sync`
/// catches the text up.
///
/// Two keys may link: the owner (a cold key) may link, relink and unlink anything; the `linker` (the network's
/// hot relayer, which issues names) may only link an account that has no link yet to a name no other account
/// uses. So a leaked relayer key can't move an existing record or point a new account at someone else's name.
contract EnsRecordHook is IRecordHook, Ownable2Step {
    using Strings for uint256;

    string public constant KEY = "odds-record";

    struct Link {
        address resolver;
        bytes dnsName;
    }

    struct Record {
        uint32 bets;
        uint32 won;
        uint32 lost;
        uint32 refunded;
        int128 netMicroUsdc;
    }

    /// @notice The only caller of `onSettled`.
    address public immutable BOOK;
    /// @notice The hook of the previous book (or zero). Records carry over from it, so a redeploy keeps history.
    IPreviousRecords public immutable PREVIOUS;

    mapping(address account => Link) internal _links;
    /// @notice The account each linked name (keccak256 of its DNS-encoded form) records for.
    mapping(bytes32 nameHash => address account) public accountOfName;
    /// @notice May link accounts that have no link yet (set by the owner; the network's relayer).
    address public linker;
    mapping(address account => Record) public records;
    /// @notice How much of each account's previous-hook record has been carried over so far.
    mapping(address account => Record) public carried;

    event Linked(address indexed account, address indexed resolver, bytes dnsName);
    event Unlinked(address indexed account);
    event LinkerSet(address indexed linker);
    event RecordCarried(address indexed account, uint32 bets, int128 netMicroUsdc);
    event RecordUpdated(address indexed account, string text, bool written);

    error OnlyBook();
    error ZeroAddress();
    error NotLinker();
    error AlreadyLinked();
    error NameTaken();

    constructor(address book, address owner_, IPreviousRecords previous) Ownable(owner_) {
        if (book == address(0)) revert ZeroAddress();
        BOOK = book;
        PREVIOUS = previous;
    }

    /// @notice Add to each account's record what the previous hook counted since the last carry-over (only the
    /// difference, so it can run again while the previous book's last bets settle). The data comes from the
    /// immutable PREVIOUS hook on-chain, so the owner can't choose what is added, only when.
    function carryOver(address[] calldata accounts) external onlyOwner {
        if (address(PREVIOUS) == address(0)) revert ZeroAddress();
        for (uint256 i; i < accounts.length; ++i) {
            address a = accounts[i];
            (uint32 bets, uint32 won, uint32 lost, uint32 refunded, int128 net) = PREVIOUS.records(a);
            Record storage c = carried[a];
            if (bets == c.bets) continue;
            Record storage r = records[a];
            r.bets += bets - c.bets;
            r.won += won - c.won;
            r.lost += lost - c.lost;
            r.refunded += refunded - c.refunded;
            r.netMicroUsdc += net - c.netMicroUsdc;
            emit RecordCarried(a, bets - c.bets, net - c.netMicroUsdc);
            carried[a] = Record(bets, won, lost, refunded, net);
        }
        // Write the texts after every stat is updated (the resolver calls come last).
        for (uint256 i; i < accounts.length; ++i) {
            _write(accounts[i]);
        }
    }

    /// @notice The owner names the key that may link new accounts (address(0) turns it off).
    function setLinker(address linker_) external onlyOwner {
        linker = linker_;
        emit LinkerSet(linker_);
    }

    /// @notice Called by the network when it issues a name: `account`'s record goes to `dnsName` on `resolver`.
    /// The linker may only link an account with no link to a name no account uses; the owner may relink.
    function link(address account, address resolver, bytes calldata dnsName) external {
        if (account == address(0) || resolver == address(0)) revert ZeroAddress();
        bytes32 nameHash = keccak256(dnsName);
        address current = accountOfName[nameHash];
        if (msg.sender != owner()) {
            if (msg.sender != linker) revert NotLinker();
            if (_links[account].resolver != address(0)) revert AlreadyLinked();
            if (current != address(0)) revert NameTaken();
        } else {
            if (current != address(0) && current != account) _unlink(current);
            if (_links[account].resolver != address(0)) delete accountOfName[keccak256(_links[account].dnsName)];
        }
        _links[account] = Link(resolver, dnsName);
        accountOfName[nameHash] = account;
        emit Linked(account, resolver, dnsName);
    }

    function unlink(address account) external onlyOwner {
        _unlink(account);
    }

    function _unlink(address account) internal {
        Link storage l = _links[account];
        if (l.resolver != address(0)) delete accountOfName[keccak256(l.dnsName)];
        delete _links[account];
        emit Unlinked(account);
    }

    function linkOf(address account) external view returns (address resolver, bytes memory dnsName) {
        Link storage l = _links[account];
        return (l.resolver, l.dnsName);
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
        if (msg.sender != BOOK) revert OnlyBook();
        Record storage r = records[offerer];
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
        return _write(offerer);
    }

    /// @notice Re-write `account`'s current record text (for example after linking a name). Anyone may call it;
    /// it only writes derived state.
    function sync(address account) external returns (bool written) {
        return _write(account);
    }

    /// @notice The text the hook writes for `account`.
    function recordText(address account) public view returns (string memory) {
        Record memory r = records[account];
        return string.concat(
            "v1 bets=",
            uint256(r.bets).toString(),
            " won=",
            uint256(r.won).toString(),
            " lost=",
            uint256(r.lost).toString(),
            " net=",
            _usd(r.netMicroUsdc)
        );
    }

    function _write(address account) internal returns (bool written) {
        Link storage l = _links[account];
        string memory text = recordText(account);
        if (l.resolver != address(0)) {
            try ITextSetter(l.resolver).setText(l.dnsName, KEY, text) {
                written = true;
            } catch {}
        }
        emit RecordUpdated(account, text, written);
    }

    /// @dev Micro-USDC as signed dollars with two decimals, truncated: -1_234_567 -> "-1.23", 0 -> "+0.00".
    function _usd(int128 micro) internal pure returns (string memory) {
        uint256 abs = uint256(int256(micro < 0 ? -micro : micro));
        uint256 cents = (abs % 1e6) / 1e4;
        return
            string.concat(micro < 0 ? "-" : "+", (abs / 1e6).toString(), ".", cents < 10 ? "0" : "", cents.toString());
    }
}
