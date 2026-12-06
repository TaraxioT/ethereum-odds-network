// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {PythStructs} from "@pythnetwork/pyth-sdk-solidity/PythStructs.sol";

/// @dev USDC stand-in: 6 decimals, open mint, and a block list (like Circle's) that makes transfers to an
/// address revert.
contract MockUSDC is ERC20 {
    mapping(address => bool) public blocked;

    constructor() ERC20("USD Coin", "USDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setBlocked(address account, bool b) external {
        blocked[account] = b;
    }

    function _update(address from, address to, uint256 value) internal override {
        require(!blocked[to] && !blocked[from], "blocked");
        super._update(from, to, value);
    }
}

/// @dev Pyth stand-in with real `parsePriceFeedUpdatesUnique` semantics (prevPublishTime < min), which the SDK's
/// MockPyth skips. Update data = abi.encode(PythStructs.PriceFeed, uint64 prevPublishTime).
contract MockPythStrict {
    uint256 public immutable FEE;

    error InsufficientFee();
    error PriceFeedNotFoundWithinRange();

    constructor(uint256 fee) {
        FEE = fee;
    }

    function getUpdateFee(bytes[] calldata data) external view returns (uint256) {
        return FEE * data.length;
    }

    function parsePriceFeedUpdates(bytes[] calldata data, bytes32[] calldata ids, uint64 minT, uint64 maxT)
        external
        payable
        returns (PythStructs.PriceFeed[] memory)
    {
        return _parse(data, ids, minT, maxT, false);
    }

    function parsePriceFeedUpdatesUnique(bytes[] calldata data, bytes32[] calldata ids, uint64 minT, uint64 maxT)
        external
        payable
        returns (PythStructs.PriceFeed[] memory)
    {
        return _parse(data, ids, minT, maxT, true);
    }

    function _parse(bytes[] calldata data, bytes32[] calldata ids, uint64 minT, uint64 maxT, bool unique)
        internal
        returns (PythStructs.PriceFeed[] memory feeds)
    {
        if (msg.value < FEE * data.length) revert InsufficientFee();
        feeds = new PythStructs.PriceFeed[](ids.length);
        for (uint256 i; i < ids.length; i++) {
            bool found;
            for (uint256 j; j < data.length; j++) {
                (PythStructs.PriceFeed memory f, uint64 prev) = abi.decode(data[j], (PythStructs.PriceFeed, uint64));
                uint256 t = f.price.publishTime;
                if (f.id == ids[i] && t >= minT && t <= maxT && (!unique || prev < minT)) {
                    feeds[i] = f;
                    found = true;
                    break;
                }
            }
            if (!found) revert PriceFeedNotFoundWithinRange();
        }
    }
}

/// @dev ENSv2 PermissionedResolver stand-in: per-caller permission for `setText`, an optional gas burn to
/// model an expensive first write, and a switch to make writes revert.
contract MockResolver {
    mapping(address => bool) public canSet;
    mapping(bytes32 => string) internal _text;
    uint256 public burn;
    bool public broken;

    function allow(address who, bool ok) external {
        canSet[who] = ok;
    }

    function setBurn(uint256 gasToBurn) external {
        burn = gasToBurn;
    }

    function setBroken(bool b) external {
        broken = b;
    }

    function setText(bytes calldata name, string calldata key, string calldata value) external {
        require(canSet[msg.sender] && !broken, "no role");
        uint256 stop = gasleft() - burn;
        while (gasleft() > stop) {}
        _text[keccak256(abi.encode(name, key))] = value;
    }

    function text(bytes calldata name, string calldata key) external view returns (string memory) {
        return _text[keccak256(abi.encode(name, key))];
    }
}

/// @dev Chainlink feed stand-in: 8 decimals, round ids `(1 << 64) + n` like a phase-1 proxy, and a revert for
/// a round that does not exist (as the real proxy does).
contract MockFeed {
    uint80 constant PHASE = uint80(1) << 64;

    int256[] public answers;
    uint256[] public times;

    function decimals() external pure returns (uint8) {
        return 8;
    }

    /// @dev Publish a round; returns its id.
    function push(int256 answer, uint256 updatedAt) external returns (uint80) {
        answers.push(answer);
        times.push(updatedAt);
        return PHASE + uint80(answers.length);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return getRoundData(PHASE + uint80(answers.length));
    }

    function getRoundData(uint80 id) public view returns (uint80, int256, uint256, uint256, uint80) {
        uint256 n = uint64(id);
        require(id >> 64 == 1 && n != 0 && n <= answers.length, "No data present");
        return (id, answers[n - 1], times[n - 1], times[n - 1], id);
    }
}

/// @dev ENSv2 UserRegistry stand-in with the semantics probed on Sepolia (docs/10-findings.md, "ENSv2 for titles,
/// the Hall and lineage"): a name is
/// AVAILABLE once `block.timestamp >= expiry` (no grace), getResolver returns 0 then, `register` works on an
/// available label, `renew` never reduces expiry and revives a lapsed (once registered) name. Only `root`
/// accounts may register or renew.
contract MockEnsRegistry {
    struct Entry {
        address owner;
        address resolver;
        uint64 expiry;
    }

    mapping(uint256 => Entry) public entries;
    mapping(address => bool) public root;

    function setRoot(address who, bool ok) external {
        root[who] = ok;
    }

    function register(string calldata label, address owner, address, address resolver, uint256, uint64 expiry)
        external
        returns (uint256 id)
    {
        require(root[msg.sender], "not registrar");
        id = uint256(keccak256(bytes(label)));
        Entry storage e = entries[id];
        require(block.timestamp >= e.expiry, "registered");
        require(expiry > block.timestamp, "past expiry");
        e.owner = owner;
        e.resolver = resolver;
        e.expiry = expiry;
    }

    function renew(uint256 id, uint64 newExpiry) external {
        require(root[msg.sender], "not renewer");
        Entry storage e = entries[id];
        require(e.expiry != 0, "never registered");
        require(newExpiry >= e.expiry, "cannot reduce");
        e.expiry = newExpiry;
    }

    function getExpiry(uint256 id) external view returns (uint64) {
        return entries[id].expiry;
    }

    function getOwner(uint256 id) external view returns (address) {
        Entry storage e = entries[id];
        return block.timestamp >= e.expiry ? address(0) : e.owner;
    }

    function getResolver(string calldata label) external view returns (address) {
        Entry storage e = entries[uint256(keccak256(bytes(label)))];
        return block.timestamp >= e.expiry ? address(0) : e.resolver;
    }
}

/// @dev Resolver stand-in with setText and setAddress for allowed callers.
contract MockAddrResolver is MockResolver {
    mapping(bytes32 => bytes) internal _addr;

    function setAddress(bytes calldata name, uint256 coinType, bytes calldata a) external {
        require(canSet[msg.sender] && !broken, "no role");
        _addr[keccak256(abi.encode(name, coinType))] = a;
    }

    function addr(bytes calldata name, uint256 coinType) external view returns (bytes memory) {
        return _addr[keccak256(abi.encode(name, coinType))];
    }
}

/// @dev Adds PermissionedResolver's read path, `resolve(name, data)`, for addr(bytes32) and text(bytes32,string).
/// It answers by `name` and checks that `node` is that name's namehash, as the real resolver would match it.
contract MockResolvingResolver is MockAddrResolver {
    mapping(bytes32 => bytes) public nodeOf;

    /// @dev Tell the mock which namehash belongs to `name` (tests compute it with vm.ensNamehash).
    function setNode(bytes calldata name, bytes32 node) external {
        nodeOf[node] = name;
    }

    function resolve(bytes calldata name, bytes calldata data) external view returns (bytes memory) {
        bytes4 sel = bytes4(data[:4]);
        bytes32 node = abi.decode(data[4:36], (bytes32));
        require(keccak256(nodeOf[node]) == keccak256(name), "node does not match name");
        if (sel == bytes4(keccak256("addr(bytes32)"))) {
            bytes memory a = _addr[keccak256(abi.encode(name, uint256(60)))];
            return abi.encode(a.length == 20 ? address(bytes20(a)) : address(0));
        }
        if (sel == bytes4(keccak256("text(bytes32,string)"))) {
            (, string memory key) = abi.decode(data[4:], (bytes32, string));
            return abi.encode(_text[keccak256(abi.encode(name, key))]);
        }
        revert("unsupported profile");
    }
}
