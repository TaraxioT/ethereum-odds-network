// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {ERC1155Holder} from "@openzeppelin/contracts/token/ERC1155/utils/ERC1155Holder.sol";

import {IEnsRegistryV2, IEnsResolverV2} from "../interfaces/IEnsV2.sol";
import {ITitles, INameBook} from "../interfaces/ITitles.sol";
import {Outcome} from "../interfaces/ISettlementSource.sol";

/// @title Titles
/// @notice Titles are leased ENS names that expire unless their holder defends them, e.g.
/// `eth-touch.title.odds-zzcvgh.eth`. Champions are permanent names in the Hall, e.g.
/// `eth-touch-1.hall.odds-zzcvgh.eth`.
///
/// - A title belongs to a topic: one settlement source and one price feed (the first word of the bet's params).
/// - **Vacant** (never held, or its lease lapsed): the winner of the next settled bet in its topic claims it.
/// - **Held**: a bet flagged with the title (a title match) counts only when the holder is one side. Holder
///   wins: the lease is renewed and `defences` goes up. Challenger wins: the challenger becomes the holder.
/// - **Lapsed**: nobody defended it, so the ENS name expired and stops resolving. `vacate` records that on chain.
/// - **Champion**: `crownAt` straight defences in one reign put the holder in the Hall, once per reign.
///
/// @dev Only the record hook reports bets. This contract holds root ROLE_REGISTRAR and ROLE_RENEW on the title
/// registry (its own UserRegistry, so root renew covers titles only) and root ROLE_REGISTRAR on the hall registry,
/// where names are registered with the maximum expiry and nobody holds unregister, renew, resolver or upgrade
/// roles. On the title and hall resolvers it holds per-key setter roles only (addr, holder, defences, topic,
/// class, citation). The name tokens stay with this contract. The owner can add titles and wire the hook once;
/// it can never pick a holder.
contract Titles is ITitles, Ownable2Step, ERC1155Holder {
    using Strings for uint256;
    using Strings for address;

    uint256 internal constant COIN_ETH = 60;
    uint64 internal constant FOREVER = type(uint64).max;

    struct Title {
        string label; // "eth-touch"
        string topic; // "Best on ETH touches"
        address source; // the settlement source of its topic
        bytes32 feedId; // the first word of the bet's params (0 = any)
        uint64 lease; // seconds a win or a defence buys
        uint8 crownAt; // straight defences that crown a champion
        address holder; // 0 when vacant
        uint32 defences; // in the current reign
        bool crowned; // this reign is already in the Hall
        uint32 champions; // Hall entries earned on this title
    }

    IEnsRegistryV2 public immutable TITLE_REGISTRY;
    IEnsResolverV2 public immutable TITLE_RESOLVER;
    IEnsRegistryV2 public immutable HALL_REGISTRY;
    IEnsResolverV2 public immutable HALL_RESOLVER;

    /// @notice "title.odds-zzcvgh.eth" and "hall.odds-zzcvgh.eth", dotted and in DNS wire format.
    string public titleSuffix;
    string public hallSuffix;
    bytes internal _titleSuffixDns;
    bytes internal _hallSuffixDns;

    /// @notice The record hook: the only caller of `onBet`. Set once.
    address public hook;

    mapping(bytes32 id => Title) internal _titles;
    /// @notice keccak256(source, feedId) => title id, so a vacant title finds the next winner in its topic.
    mapping(bytes32 topicKey => bytes32 id) public titleOfTopic;
    bytes32[] public titleIds;

    event TitleCreated(bytes32 indexed id, string label, string topic, address source, bytes32 feedId, uint64 lease);
    event TitleWon(bytes32 indexed id, uint256 indexed betId, address indexed holder, address from, uint64 expiry);
    event TitleDefended(
        bytes32 indexed id, uint256 indexed betId, address indexed holder, uint32 defences, uint64 expiry
    );
    event TitleLapsed(bytes32 indexed id, address indexed holder, uint32 defences, uint64 expiredAt);
    event TitleMatchIgnored(bytes32 indexed id, uint256 indexed betId, string reason);
    event ChampionCrowned(
        bytes32 indexed id, string hallLabel, address indexed holder, uint32 defences, string citation
    );
    event HookSet(address indexed hook);

    error OnlyHook();
    error HookAlreadySet();
    error ZeroAddress();
    error BadLabel();
    error TitleExists();
    error TopicTaken();
    error UnknownTitle();
    error NotLapsed();
    error BadLease();

    constructor(
        address owner_,
        IEnsRegistryV2 titleRegistry,
        IEnsResolverV2 titleResolver,
        IEnsRegistryV2 hallRegistry,
        IEnsResolverV2 hallResolver,
        string memory titleSuffix_,
        string memory hallSuffix_
    ) Ownable(owner_) {
        if (
            address(titleRegistry) == address(0) || address(titleResolver) == address(0)
                || address(hallRegistry) == address(0) || address(hallResolver) == address(0)
        ) revert ZeroAddress();
        TITLE_REGISTRY = titleRegistry;
        TITLE_RESOLVER = titleResolver;
        HALL_REGISTRY = hallRegistry;
        HALL_RESOLVER = hallResolver;
        titleSuffix = titleSuffix_;
        hallSuffix = hallSuffix_;
        _titleSuffixDns = _dns(titleSuffix_);
        _hallSuffixDns = _dns(hallSuffix_);
    }

    // ---------------------------------------------------------------- owner

    function setHook(address hook_) external onlyOwner {
        if (hook != address(0)) revert HookAlreadySet();
        if (hook_ == address(0)) revert ZeroAddress();
        hook = hook_;
        emit HookSet(hook_);
    }

    /// @notice Adds a vacant title. Its ENS name appears when the first winner claims it.
    function createTitle(
        string calldata label,
        string calldata topic,
        address source,
        bytes32 feedId,
        uint64 lease,
        uint8 crownAt
    ) external onlyOwner returns (bytes32 id) {
        uint256 n = bytes(label).length;
        if (n == 0 || n > 63) revert BadLabel();
        for (uint256 i; i < n; ++i) {
            bytes1 c = bytes(label)[i];
            if (!((c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c == "-")) revert BadLabel();
        }
        if (source == address(0)) revert ZeroAddress();
        if (lease < 60 || lease > 365 days || crownAt == 0) revert BadLease();
        id = keccak256(bytes(label));
        if (bytes(_titles[id].label).length != 0) revert TitleExists();
        bytes32 key = keccak256(abi.encode(source, feedId));
        if (titleOfTopic[key] != bytes32(0)) revert TopicTaken();
        Title storage t = _titles[id];
        t.label = label;
        t.topic = topic;
        t.source = source;
        t.feedId = feedId;
        t.lease = lease;
        t.crownAt = crownAt;
        titleOfTopic[key] = id;
        titleIds.push(id);
        emit TitleCreated(id, label, topic, source, feedId, lease);
    }

    // ----------------------------------------------------------------- bets

    /// @inheritdoc ITitles
    function onBet(
        bytes32 title,
        uint256 betId,
        address offerer,
        address taker,
        Outcome outcome,
        address source,
        bytes calldata params
    ) external {
        if (msg.sender != hook) revert OnlyHook();
        if (outcome != Outcome.Yes && outcome != Outcome.No) return;
        bytes32 id = _titleFor(title, betId, source, params);
        if (id == bytes32(0)) return;
        address winner = outcome == Outcome.Yes ? offerer : taker;
        _apply(id, title != bytes32(0), betId, offerer, taker, winner);
    }

    /// @dev The title a bet counts for: the flagged one if it is in the title's topic, else the topic's title.
    function _titleFor(bytes32 title, uint256 betId, address source, bytes calldata params)
        internal
        returns (bytes32 id)
    {
        bytes32 feed = params.length >= 32 ? bytes32(params[:32]) : bytes32(0);
        id = title;
        if (id == bytes32(0)) {
            id = titleOfTopic[keccak256(abi.encode(source, feed))];
            if (id == bytes32(0)) id = titleOfTopic[keccak256(abi.encode(source, bytes32(0)))];
            return id; // 0 = no title for this topic
        }
        Title storage t = _titles[id];
        if (bytes(t.label).length == 0) {
            emit TitleMatchIgnored(id, betId, "unknown title");
            return bytes32(0);
        }
        if (source != t.source || (t.feedId != bytes32(0) && feed != t.feedId)) {
            emit TitleMatchIgnored(id, betId, "bet is outside the title's topic");
            return bytes32(0);
        }
    }

    function _apply(bytes32 id, bool isMatch, uint256 betId, address offerer, address taker, address winner) internal {
        Title storage t = _titles[id];
        uint64 expiry = TITLE_REGISTRY.getExpiry(uint256(id));
        address holder = t.holder;
        if (holder == address(0) || block.timestamp >= expiry) {
            // Vacant (or lapsed without a `vacate` yet): the next winner in the topic claims it.
            if (holder != address(0)) _lapse(id, t, expiry);
            _claim(id, t, betId, winner, address(0), expiry);
            return;
        }
        if (!isMatch) return; // a held title moves only in a title match
        if (holder != offerer && holder != taker) {
            emit TitleMatchIgnored(id, betId, "the holder is not in this match");
            return;
        }
        if (winner != holder) {
            _claim(id, t, betId, winner, holder, expiry);
            return;
        }
        uint64 newExpiry = _leaseEnd(t, expiry);
        TITLE_REGISTRY.renew(uint256(id), newExpiry);
        t.defences += 1;
        TITLE_RESOLVER.setText(_titleDns(t.label), "defences", uint256(t.defences).toString());
        emit TitleDefended(id, betId, holder, t.defences, newExpiry);
        if (!t.crowned && t.defences >= t.crownAt) _crown(id, t);
    }

    /// @notice Records on chain that a title lapsed: its lease ended undefended, so its ENS name no longer
    /// resolves. Anyone may call it once the lease is over.
    function vacate(bytes32 id) external {
        Title storage t = _titles[id];
        if (bytes(t.label).length == 0) revert UnknownTitle();
        uint64 expiry = TITLE_REGISTRY.getExpiry(uint256(id));
        if (t.holder == address(0) || block.timestamp < expiry) revert NotLapsed();
        _lapse(id, t, expiry);
    }

    // ---------------------------------------------------------------- views

    function getTitle(bytes32 id) external view returns (Title memory) {
        return _titles[id];
    }

    function titleCount() external view returns (uint256) {
        return titleIds.length;
    }

    /// @notice The lease end on ENS (0 if never claimed) and whether the title is held right now.
    function status(bytes32 id) external view returns (address holder, uint64 expiry, bool held) {
        Title storage t = _titles[id];
        expiry = TITLE_REGISTRY.getExpiry(uint256(id));
        held = t.holder != address(0) && block.timestamp < expiry;
        holder = held ? t.holder : address(0);
    }

    function titleName(bytes32 id) external view returns (string memory) {
        return string.concat(_titles[id].label, ".", titleSuffix);
    }

    // -------------------------------------------------------------- internal

    function _claim(bytes32 id, Title storage t, uint256 betId, address winner, address from, uint64 expiry) internal {
        uint256 labelId = uint256(id);
        uint64 newExpiry = _leaseEnd(t, expiry);
        if (expiry == 0) {
            // Never registered: the network (this contract) holds the token, with no roles on it.
            TITLE_REGISTRY.register(t.label, address(this), address(0), address(TITLE_RESOLVER), 0, newExpiry);
        } else {
            // Held (a challenger won) or lapsed (revive): root ROLE_RENEW extends it; the resolver is kept.
            TITLE_REGISTRY.renew(labelId, newExpiry);
        }
        bool first = expiry == 0;
        t.holder = winner;
        t.defences = 0;
        t.crowned = false;
        bytes memory dns = _titleDns(t.label);
        if (first) {
            TITLE_RESOLVER.setText(dns, "class", "Title");
            TITLE_RESOLVER.setText(dns, "topic", t.topic);
        }
        TITLE_RESOLVER.setAddress(dns, COIN_ETH, abi.encodePacked(winner));
        TITLE_RESOLVER.setText(dns, "holder", _nameOf(winner));
        TITLE_RESOLVER.setText(dns, "defences", "0");
        emit TitleWon(id, betId, winner, from, newExpiry);
    }

    function _lapse(bytes32 id, Title storage t, uint64 expiry) internal {
        address holder = t.holder;
        uint32 defences = t.defences;
        t.holder = address(0);
        t.defences = 0;
        t.crowned = false;
        emit TitleLapsed(id, holder, defences, expiry);
    }

    function _crown(bytes32 id, Title storage t) internal {
        t.crowned = true;
        t.champions += 1;
        string memory hallLabel = string.concat(t.label, "-", uint256(t.champions).toString());
        string memory holderName = _nameOf(t.holder);
        string memory citation = string.concat(
            holderName, ": ", uint256(t.defences).toString(), " straight defences of ", t.label, ".", titleSuffix
        );
        // Maximum expiry and no roles for anyone on the name: it never lapses and can't be taken back.
        HALL_REGISTRY.register(hallLabel, address(this), address(0), address(HALL_RESOLVER), 0, FOREVER);
        bytes memory dns = _hallDns(hallLabel);
        HALL_RESOLVER.setAddress(dns, COIN_ETH, abi.encodePacked(t.holder));
        HALL_RESOLVER.setText(dns, "class", "Champion");
        HALL_RESOLVER.setText(dns, "holder", holderName);
        HALL_RESOLVER.setText(dns, "citation", citation);
        emit ChampionCrowned(id, hallLabel, t.holder, t.defences, citation);
    }

    function _leaseEnd(Title storage t, uint64 expiry) internal view returns (uint64 end) {
        end = uint64(block.timestamp) + t.lease;
        if (end < expiry) end = expiry; // renew can never reduce the expiry
    }

    function _nameOf(address account) internal view returns (string memory name) {
        if (hook != address(0)) name = INameBook(hook).nameOf(account);
        if (bytes(name).length == 0) name = account.toHexString();
    }

    function _titleDns(string memory label) internal view returns (bytes memory) {
        return abi.encodePacked(uint8(bytes(label).length), label, _titleSuffixDns);
    }

    function _hallDns(string memory label) internal view returns (bytes memory) {
        return abi.encodePacked(uint8(bytes(label).length), label, _hallSuffixDns);
    }

    /// @dev Dotted name to DNS wire format: "title.odds.eth" -> 0x057469746c65 04 6f646473 03 657468 00.
    function _dns(string memory name) internal pure returns (bytes memory out) {
        bytes memory s = bytes(name);
        out = new bytes(s.length + 2);
        uint256 start;
        for (uint256 i; i <= s.length; ++i) {
            if (i == s.length || s[i] == ".") {
                out[start] = bytes1(uint8(i - start));
                for (uint256 j = start; j < i; ++j) {
                    out[j + 1] = s[j];
                }
                start = i + 1;
            }
        }
        out[s.length + 1] = 0x00;
    }
}
