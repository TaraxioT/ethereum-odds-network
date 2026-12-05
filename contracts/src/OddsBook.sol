// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IPyth} from "@pythnetwork/pyth-sdk-solidity/IPyth.sol";

/// @title OddsBook
/// @notice Placeholder for S2. The real contract holds offers with expiry,
/// takes, side bets, settlement through price-source plug-ins, claimable
/// payouts and the ENS record hook. The imports prove the remappings resolve.
contract OddsBook {
    using SafeERC20 for IERC20;

    /// @notice The scaffold version, so tests have something to read.
    function version() external pure returns (string memory) {
        return "0.0.0-scaffold";
    }

    /// @dev Keeps the IPyth import referenced until S2 wires the price sources.
    function pythInterfaceId() external pure returns (bytes4) {
        return type(IPyth).interfaceId;
    }
}
