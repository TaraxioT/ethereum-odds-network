// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";

import {EnsRecordHook} from "../src/hooks/EnsRecordHook.sol";
import {Titles} from "../src/titles/Titles.sol";
import {IRecordHook} from "../src/interfaces/IRecordHook.sol";

interface ICutBook {
    function setRecordHook(IRecordHook hook) external;
    function recordHook() external view returns (address);
}

interface ICutRegistry {
    function setSubregistry(uint256 anyId, address registry) external;
    function getSubregistry(string calldata label) external view returns (address);
}

/// @notice Sepolia, D84 step 2 of 2: the cut-over, from the deployer (it owns the book, holds root
/// ROLE_SET_SUBREGISTRY on oddsdesk.eth's registry, and still owns the new Titles until the relayer accepts).
/// Run it right after DeployTakerRecords; every step checks first, so a re-run resumes.
///   1. title.oddsdesk.eth and hall.oddsdesk.eth point at the new title and hall registries.
///   2. OddsBook.setRecordHook(newHook): from here on every settlement writes both sides' records.
///   3. newTitles.importTitles(): the titles, holders, leases, defences and Hall entries of the Titles in service
///      (which stops changing once the book no longer reports to the old hook).
///
/// NEW_HOOK=0x… NEW_TITLES=0x… forge script script/CutOverTakerRecords.s.sol --rpc-url $SEPOLIA_RPC_URL \
///   --account sepolia-deployer --password '' --broadcast --slow --gas-estimate-multiplier 2500
contract CutOverTakerRecords is Script {
    ICutBook constant BOOK = ICutBook(0x04dbB47B440659090c217B4DDbebBE203188c3DD);
    ICutRegistry constant PARENT_REGISTRY = ICutRegistry(0x2e8a1bCbBa61D22c9cB31c615db42CE5C919Ce33);

    function run() external {
        EnsRecordHook hook = EnsRecordHook(vm.envAddress("NEW_HOOK"));
        Titles titles = Titles(vm.envAddress("NEW_TITLES"));
        require(address(hook.titles()) == address(titles), "the hook is not wired to these Titles");
        require(titles.hook() == address(hook), "these Titles are not wired to the hook");
        require(hook.BOOK() == address(BOOK), "the hook serves another book");
        address titleReg = address(titles.TITLE_REGISTRY());
        address hallReg = address(titles.HALL_REGISTRY());

        vm.startBroadcast();
        if (PARENT_REGISTRY.getSubregistry("title") != titleReg) {
            PARENT_REGISTRY.setSubregistry(uint256(keccak256("title")), titleReg);
        }
        if (PARENT_REGISTRY.getSubregistry("hall") != hallReg) {
            PARENT_REGISTRY.setSubregistry(uint256(keccak256("hall")), hallReg);
        }
        if (BOOK.recordHook() != address(hook)) BOOK.setRecordHook(IRecordHook(address(hook)));
        uint256 imported = titles.importTitles();
        vm.stopBroadcast();

        console2.log("book.recordHook", BOOK.recordHook());
        console2.log("title subregistry", PARENT_REGISTRY.getSubregistry("title"));
        console2.log("hall subregistry", PARENT_REGISTRY.getSubregistry("hall"));
        console2.log("titles imported", imported);
    }
}
