// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title TestUSD
/// @notice A test dollar for Hedera testnet: 6 decimals like USDC, and anyone may mint up to $1,000 at a time.
/// It has no value. It stands in for USDC so the agents can stake without a faucet.
contract TestUSD is ERC20 {
    uint256 public constant MAX_MINT = 1_000e6;

    error MintTooLarge();

    constructor() ERC20("Test USD", "tUSD") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        if (amount > MAX_MINT) revert MintTooLarge();
        _mint(to, amount);
    }
}
