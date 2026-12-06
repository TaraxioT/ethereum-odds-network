// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {Cups} from "../src/cups/Cups.sol";
import {IOddsBook} from "../src/interfaces/IOddsBook.sol";
import {INameBook} from "../src/interfaces/ITitles.sol";

/// @notice Deploys Cups (D79). One contract, no ENS changes: the Worker issues each cup's name and grants Cups its
/// setter roles (`POST /admin/cups/launch`, worker/cups/admin.ts).
///
/// Defaults are Sepolia (deployments/sepolia.json). Mainnet, or another book, by environment:
///   CUPS_USDC        USDC (6 decimals)
///   CUPS_BOOK        the OddsBook whose bets count (v2 on Sepolia)
///   CUPS_NAMES       the record hook (its `nameOf` names the winner), or 0x0 to write addresses
///   CUPS_OWNER       keeps the house set, admits entrants, links names: the relayer (the hook's owner)
///   CUPS_RECORD_GAS  gas for one record write inside claim/refund (Sepolia: a first text write is ~157k under
///                    EIP-8037; 500k leaves room for a long winner name)
///
/// Dry run (no broadcast):
///   CUPS_OWNER=$(cast wallet address --account sepolia-relayer --password '') \
///   forge script script/DeployCups.s.sol --rpc-url $SEPOLIA_RPC_URL --account sepolia-deployer --password ''
/// Deploy: the same with `--broadcast --slow` (add `--verify` with ETHERSCAN_API_KEY to publish the source).
contract DeployCups is Script {
    address constant SEPOLIA_USDC = 0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238;
    address constant SEPOLIA_BOOK = 0x04dbB47B440659090c217B4DDbebBE203188c3DD;
    address constant SEPOLIA_HOOK = 0x8482df3f9d18fBE9C234CDBbF978156Ec8dcfe60;
    uint256 constant RECORD_GAS = 500_000;

    function run() external returns (Cups cups) {
        address usdc = vm.envOr("CUPS_USDC", SEPOLIA_USDC);
        address book = vm.envOr("CUPS_BOOK", SEPOLIA_BOOK);
        address names = vm.envOr("CUPS_NAMES", SEPOLIA_HOOK);
        address owner = vm.envAddress("CUPS_OWNER");
        uint256 recordGas = vm.envOr("CUPS_RECORD_GAS", RECORD_GAS);
        require(usdc.code.length != 0 && book.code.length != 0, "USDC or book has no code on this chain");
        require(names == address(0) || names.code.length != 0, "record hook has no code on this chain");

        vm.startBroadcast();
        cups = new Cups(IERC20(usdc), IOddsBook(book), INameBook(names), owner, recordGas);
        vm.stopBroadcast();

        console2.log("cups", address(cups));
        console2.log("owner", owner);
        console2.log("book", book);
        console2.log("block", block.number);
    }
}
