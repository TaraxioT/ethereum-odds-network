// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Base} from "./Base.t.sol";
import {OddsBook} from "../src/OddsBook.sol";
import {IOddsBook} from "../src/interfaces/IOddsBook.sol";
import {Outcome} from "../src/interfaces/ISettlementSource.sol";
import {EnsRecordHook} from "../src/hooks/EnsRecordHook.sol";

contract EnsRecordHookTest is Base {
    function text() internal view returns (string memory) {
        return resolver.text(HOUSE_DNS, "odds-record");
    }

    function settleAbove(int256 level, int256 price, uint256 stake) internal returns (uint256 betId) {
        IOddsBook.Bet memory b;
        (betId, b) = aboveBet(level, stake);
        vm.warp(b.deadline + 1);
        book.settle(betId, endProof(usd8(price), b.deadline));
    }

    function test_recordTextAfterWinLossRefund() public {
        uint256 betId = settleAbove(1400, 1401, 10 * USD); // win: +10 - 0.20 fee
        assertEq(text(), "v1 bets=1 won=1 lost=0 net=+9.80");
        settleAbove(1400, 1399, 10 * USD); // loss: -10
        assertEq(text(), "v1 bets=2 won=1 lost=1 net=-0.20");
        settleAbove(1400, 1400, 10 * USD); // refund
        assertEq(text(), "v1 bets=3 won=1 lost=1 net=-0.20");
        (uint32 bets, uint32 won, uint32 lost, uint32 refunded, int128 net) = hook.records(offerer);
        assertEq(abi.encode(bets, won, lost, refunded, net), abi.encode(3, 1, 1, 1, int128(-200_000)));
        assertGt(betId, 0);
    }

    function test_writeEmitsRecordWritten() public {
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, USD);
        vm.warp(b.deadline + 1);
        vm.expectEmit(address(book));
        emit IOddsBook.RecordWritten(betId, offerer);
        book.settle(betId, endProof(usd8(1401), b.deadline));
    }

    function test_unlinkedOffererIsSkippedThenSynced() public {
        vm.prank(owner);
        hook.unlink(offerer);
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, USD);
        vm.warp(b.deadline + 1);
        vm.expectEmit(address(book));
        emit IOddsBook.RecordWriteFailed(betId, offerer);
        book.settle(betId, endProof(usd8(1401), b.deadline));
        assertEq(text(), "");

        vm.prank(owner);
        hook.link(offerer, address(resolver), HOUSE_DNS);
        assertTrue(hook.sync(offerer));
        assertEq(text(), "v1 bets=1 won=1 lost=0 net=+0.98");
    }

    function test_resolverRevertDoesNotBlockSettlement() public {
        resolver.setBroken(true);
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, USD);
        vm.warp(b.deadline + 1);
        vm.expectEmit(address(book));
        emit IOddsBook.RecordWriteFailed(betId, offerer);
        book.settle(betId, endProof(usd8(1401), b.deadline));
        assertEq(usdc.balanceOf(offerer), 1_000 * USD + USD - 20_000);
    }

    function test_onlyBookCallsHook() public {
        vm.expectRevert(EnsRecordHook.OnlyBook.selector);
        hook.onSettled(1, offerer, Outcome.Yes, 1, 1, 0);
    }

    function test_usdFormatting() public {
        settleAbove(1400, 1401, 5); // +5 micro (1% of a 10-micro pot rounds to 0): shows as +0.00
        assertEq(text(), "v1 bets=1 won=1 lost=0 net=+0.00");
    }

    /// @notice The trap from research §1.6: an estimate sized without a floor lets `try` run out of gas and skip
    /// the record silently. With the floor, the smallest gas limit at which `settle` succeeds already writes the
    /// record, so an `eth_estimateGas`-sized transaction always writes it. The resolver here burns 250k gas,
    /// close to a first `odds-record` write on Sepolia.
    function test_gasFloor_minimumGasThatSucceedsAlsoWrites() public {
        resolver.setBurn(250_000);
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, USD);
        vm.warp(b.deadline + 1);
        bytes memory call = abi.encodeCall(OddsBook.settle, (betId, endProof(usd8(1401), b.deadline)));

        uint256 lo = 100_000;
        uint256 hi = 2_000_000;
        while (hi - lo > 1) {
            uint256 mid = (lo + hi) / 2;
            uint256 snap = vm.snapshotState();
            (bool ok,) = address(book).call{gas: mid}(call);
            vm.revertToState(snap);
            if (ok) hi = mid;
            else lo = mid;
        }
        // At the smallest succeeding gas limit, and above it, the record is written.
        uint256[3] memory probes = [hi, hi + 1_000, hi + 200_000];
        for (uint256 i; i < probes.length; i++) {
            uint256 snap = vm.snapshotState();
            vm.recordLogs();
            (bool ok,) = address(book).call{gas: probes[i]}(call);
            assertTrue(ok);
            assertEq(text(), "v1 bets=1 won=1 lost=0 net=+0.98");
            vm.revertToState(snap);
        }
        // One gas less and the whole settlement reverts instead of skipping the record.
        (bool ok2, bytes memory ret) = address(book).call{gas: hi - 1}(call);
        assertFalse(ok2);
        assertEq(text(), "");
        if (ret.length >= 4) assertEq(bytes4(ret), OddsBook.HookGasTooLow.selector);
        emit log_named_uint("settle min gas with a 250k-gas resolver write", hi);
    }

    /// @notice If the hook needs more than HOOK_GAS, the record is skipped with RecordWriteFailed (never a
    /// stuck bet): HOOK_GAS must be sized per chain.
    function test_hookGasTooSmallForWriteFailsLoudly() public {
        resolver.setBurn(1_100_000);
        (uint256 betId, IOddsBook.Bet memory b) = aboveBet(1400, USD);
        vm.warp(b.deadline + 1);
        vm.expectEmit(address(book));
        emit IOddsBook.RecordWriteFailed(betId, offerer);
        book.settle(betId, endProof(usd8(1401), b.deadline));
        assertEq(uint8(book.getBet(betId).status), uint8(IOddsBook.BetStatus.Settled));
    }
}
