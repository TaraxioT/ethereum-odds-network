// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

import {IRecordHook} from "../interfaces/IRecordHook.sol";
import {Outcome} from "../interfaces/ISettlementSource.sol";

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

    mapping(address account => Link) internal _links;
    mapping(address account => Record) public records;

    event Linked(address indexed account, address indexed resolver, bytes dnsName);
    event Unlinked(address indexed account);
    event RecordUpdated(address indexed account, string text, bool written);

    error OnlyBook();
    error ZeroAddress();

    constructor(address book, address owner_) Ownable(owner_) {
        if (book == address(0)) revert ZeroAddress();
        BOOK = book;
    }

    /// @notice Called by the network when it issues a name: `account`'s record goes to `dnsName` on `resolver`.
    function link(address account, address resolver, bytes calldata dnsName) external onlyOwner {
        if (account == address(0) || resolver == address(0)) revert ZeroAddress();
        _links[account] = Link(resolver, dnsName);
        emit Linked(account, resolver, dnsName);
    }

    function unlink(address account) external onlyOwner {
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
        return string.concat(
            micro < 0 ? "-" : "+", (abs / 1e6).toString(), ".", cents < 10 ? "0" : "", cents.toString()
        );
    }
}
