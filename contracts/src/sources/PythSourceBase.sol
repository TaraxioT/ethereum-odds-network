// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IPyth} from "@pythnetwork/pyth-sdk-solidity/IPyth.sol";
import {PythStructs} from "@pythnetwork/pyth-sdk-solidity/PythStructs.sol";

import {ISettlementSource, Outcome} from "../interfaces/ISettlementSource.sol";

/// @title PythSourceBase
/// @notice Shared plumbing for the Pyth settlement sources: the book-only gate, the ETH float that pays
/// Pyth's update fee, and price parsing. Sources hold no user money.
/// @dev Proofs are `abi.encode(bytes[] startUpdate, bytes[] endUpdate)`: Hermes update blobs, hex-decoded.
abstract contract PythSourceBase is ISettlementSource {
    IPyth public immutable PYTH;
    /// @notice The only caller of `resolve`, so nobody else can spend the fee float.
    address public immutable BOOK;
    /// @notice The data window: an update counts for reference time T only if it was published in
    /// [T, T + GRACE] (and is the first one at or after T).
    uint64 public immutable GRACE;
    /// @notice How long after the deadline an empty proof is accepted (refund, or No for touch). Kept much
    /// longer than GRACE so a late keeper can still prove the real answer before the no-data path opens.
    uint64 public immutable NO_DATA_DELAY;

    event Funded(address indexed from, uint256 amount);

    error OnlyBook();
    error BadParams();
    error BadProof();
    error ZeroAddress();

    constructor(IPyth pyth, address book, uint64 grace, uint64 noDataDelay) {
        if (address(pyth) == address(0) || book == address(0)) revert ZeroAddress();
        if (noDataDelay < grace) revert BadParams();
        PYTH = pyth;
        BOOK = book;
        GRACE = grace;
        NO_DATA_DELAY = noDataDelay;
    }

    modifier onlyBook() {
        if (msg.sender != BOOK) revert OnlyBook();
        _;
    }

    /// @notice Top up the ETH float that pays Pyth's per-update fee (1 wei per feed on Sepolia).
    function fund() external payable {
        emit Funded(msg.sender, msg.value);
    }

    /// @dev The first update of `id` published at or after `minTime` (and no later than `maxTime`).
    /// Pyth checks the update's prevPublishTime < minTime, so the settler can't choose a later price.
    function _priceAt(bytes[] memory data, bytes32 id, uint64 minTime, uint64 maxTime)
        internal
        returns (PythStructs.Price memory)
    {
        bytes32[] memory ids = new bytes32[](1);
        ids[0] = id;
        uint256 fee = PYTH.getUpdateFee(data);
        return PYTH.parsePriceFeedUpdatesUnique{value: fee}(data, ids, minTime, maxTime)[0].price;
    }

    /// @dev `_priceAt` over [t, t + GRACE], as an 18-decimal number.
    function _wadAt(bytes[] memory data, bytes32 id, uint64 t) internal returns (int256) {
        return _wad(_priceAt(data, id, t, t + GRACE));
    }

    /// @dev Two feeds from one update set, each the first at or after `minTime`.
    function _pricesAt(bytes[] memory data, bytes32 idA, bytes32 idB, uint64 minTime, uint64 maxTime)
        internal
        returns (PythStructs.Price memory a, PythStructs.Price memory b)
    {
        bytes32[] memory ids = new bytes32[](2);
        ids[0] = idA;
        ids[1] = idB;
        uint256 fee = PYTH.getUpdateFee(data);
        PythStructs.PriceFeed[] memory feeds = PYTH.parsePriceFeedUpdatesUnique{value: fee}(data, ids, minTime, maxTime);
        return (feeds[0].price, feeds[1].price);
    }

    /// @dev Any update of `id` published inside [minTime, maxTime] (not necessarily the first).
    function _priceWithin(bytes[] memory data, bytes32 id, uint64 minTime, uint64 maxTime)
        internal
        returns (PythStructs.Price memory)
    {
        bytes32[] memory ids = new bytes32[](1);
        ids[0] = id;
        uint256 fee = PYTH.getUpdateFee(data);
        return PYTH.parsePriceFeedUpdates{value: fee}(data, ids, minTime, maxTime)[0].price;
    }

    /// @dev Price as an 18-decimal fixed-point number, exact for exponents from -18 to 18.
    function _wad(PythStructs.Price memory p) internal pure returns (int256) {
        int256 e = int256(p.expo) + 18;
        if (e < 0 || e > 36) revert BadProof();
        return int256(p.price) * int256(10 ** uint256(e));
    }

    function _decodeProof(bytes calldata proof) internal pure returns (bytes[] memory start, bytes[] memory end) {
        (start, end) = abi.decode(proof, (bytes[], bytes[]));
    }

    /// @inheritdoc ISettlementSource
    function sideBetsAllowed() external view virtual returns (bool) {
        return true;
    }

    /// @dev Empty proof: nothing decides the bet until `deadline + NO_DATA_DELAY`, then `fallbackOutcome` applies.
    function _noData(uint64 deadline, Outcome fallbackOutcome) internal view returns (Outcome) {
        return block.timestamp > uint256(deadline) + NO_DATA_DELAY ? fallbackOutcome : Outcome.Pending;
    }
}
