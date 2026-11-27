// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractPayer} from "@reactive/src/base/AbstractPayer.sol";
import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {IFlowVault} from "../src/interfaces/IFlowVault.sol";
import {FlowReactive} from "../src/reactive/FlowReactive.sol";
import {FlowFixture} from "./utils/FlowFixture.sol";

/// @notice Local simulation only — see FlowFixture.
contract FlowAutomationTest is FlowFixture {
    function _status(uint256 id) internal view returns (IFlowVault.Status) {
        return vault.getObligation(id).status;
    }

    /// The canonical $100 / $300 reserve / $250 / $180 demonstration.
    function test_canonicalScenario() public {
        _reserve(300 * USD);
        _deposit(100 * USD);
        uint256 a = _approved(supplier, 250 * USD, 1);
        uint256 b = _approved(contractor, 180 * USD, 2);
        _settle();
        assertEq(system.requestCount(), 0, "nothing is affordable yet");

        _deposit(450 * USD);
        _settle();
        assertEq(uint8(_status(a)), uint8(IFlowVault.Status.Paid));
        assertEq(uint8(_status(b)), uint8(IFlowVault.Status.Approved));
        assertEq(vault.balanceOf(owner), 300 * USD);
        assertEq(system.requestCount(), 1);

        _deposit(200 * USD);
        _settle();
        assertEq(uint8(_status(b)), uint8(IFlowVault.Status.Paid));
        assertEq(usdc.balanceOf(supplier), 250 * USD);
        assertEq(usdc.balanceOf(contractor), 180 * USD);
        assertEq(vault.balanceOf(owner), 320 * USD);
        assertEq(vault.availableCapital(owner), 20 * USD);
        assertEq(vault.totalCommitted(owner), 0);
        assertEq(system.requestCount(), 2);
    }

    function test_oneDepositSettlesSeveralInOrder() public {
        uint256 low = _approved(contractor, 10 * USD, 3);
        uint256 high = _approved(supplier, 10 * USD, 1);
        _deposit(100 * USD);
        _settle();
        assertEq(uint8(_status(low)), uint8(IFlowVault.Status.Paid));
        assertEq(uint8(_status(high)), uint8(IFlowVault.Status.Paid));
        assertEq(system.requestCount(), 2);
    }

    function test_subscribesToVaultAndController() public view {
        assertEq(system.subscriptions(), 9);
        assertEq(automation.timerTopic(), 0, "no timer while nothing waits");
    }

    // ------------------------------------------------------------------ many users

    function test_everyUserIsServedByTheSameDeployment() public {
        uint256 mine = _approved(supplier, 10 * USD, 1);
        uint256 theirs = _approvedAs(other, contractor, 20 * USD, 1, NONE, NONE);
        _deposit(100 * USD);
        _depositAs(other, 100 * USD);
        _settle();
        assertEq(uint8(_status(mine)), uint8(IFlowVault.Status.Paid));
        assertEq(uint8(_status(theirs)), uint8(IFlowVault.Status.Paid));
        assertEq(vault.balanceOf(owner), 90 * USD);
        assertEq(vault.balanceOf(other), 80 * USD);
    }

    function test_oneUsersDepositDoesNotPayAnothersBill() public {
        uint256 mine = _approved(supplier, 10 * USD, 1);
        _depositAs(other, 500 * USD);
        _settle();
        assertEq(uint8(_status(mine)), uint8(IFlowVault.Status.Approved));
        assertEq(system.requestCount(), 0);
    }

    function test_usersDoNotBlockEachOther() public {
        _approved(supplier, 10 * USD, 1);
        _approvedAs(other, contractor, 10 * USD, 1, NONE, NONE);
        _deposit(100 * USD);
        _depositAs(other, 100 * USD);
        _relayLogs();
        assertEq(system.requestCount(), 2, "one request in flight for each account");
    }

    function test_pauseAffectsOnlyThatUser() public {
        vm.prank(owner);
        vault.setAutomationPaused(true);
        uint256 mine = _approved(supplier, 10 * USD, 1);
        uint256 theirs = _approvedAs(other, contractor, 10 * USD, 1, NONE, NONE);
        _deposit(100 * USD);
        _depositAs(other, 100 * USD);
        _settle();
        assertEq(uint8(_status(mine)), uint8(IFlowVault.Status.Approved));
        assertEq(uint8(_status(theirs)), uint8(IFlowVault.Status.Paid));
    }

    // ------------------------------------------------------------------ failure and recovery

    function test_noDuplicateRequestWhileOneIsInFlight() public {
        _approved(supplier, 10 * USD, 1);
        _deposit(100 * USD);
        _relayLogs();
        _deposit(100 * USD);
        _relayLogs();
        assertEq(system.requestCount(), 1);
    }

    function test_resendsAfterTimeout() public {
        _approved(supplier, 10 * USD, 1);
        _deposit(100 * USD);
        _relayLogs();
        vm.roll(vm.getBlockNumber() + automation.REQUEST_TIMEOUT_BLOCKS() + 1);
        _deposit(1 * USD);
        _relayLogs();
        assertEq(system.requestCount(), 2);
    }

    function test_userCanRecoverALostCallback() public {
        uint256 id = _approved(supplier, 10 * USD, 1);
        _deposit(100 * USD);
        _relayLogs();
        delivered = system.requestCount(); // the first callback is "lost"
        vm.prank(owner);
        vault.requestEvaluation();
        _settle();
        assertEq(uint8(_status(id)), uint8(IFlowVault.Status.Paid));
    }

    function test_duplicateCallbackPaysOnce() public {
        _approved(supplier, 10 * USD, 1);
        _deposit(100 * USD);
        _settle();
        assertTrue(_executeCallback(0), "duplicate is rejected without reverting");
        assertEq(usdc.balanceOf(supplier), 10 * USD);
    }

    function test_staleCallbackAfterCancelIsRejectedThenRecovers() public {
        uint256 first = _approved(supplier, 10 * USD, 1);
        uint256 second = _approved(contractor, 10 * USD, 2);
        _deposit(100 * USD);
        _relayLogs(); // requests `first`
        vm.prank(owner);
        vault.cancelObligation(first);
        assertTrue(_executeCallback(delivered++));
        assertEq(usdc.balanceOf(supplier), 0);
        _settle();
        assertEq(uint8(_status(second)), uint8(IFlowVault.Status.Paid));
    }

    function test_pauseStopsAndResumeRestarts() public {
        vm.prank(owner);
        vault.setAutomationPaused(true);
        uint256 id = _approved(supplier, 10 * USD, 1);
        _deposit(100 * USD);
        _settle();
        assertEq(system.requestCount(), 0);
        vm.prank(owner);
        vault.setAutomationPaused(false);
        _settle();
        assertEq(uint8(_status(id)), uint8(IFlowVault.Status.Paid));
    }

    function test_loweringReserveTriggersSettlement() public {
        _reserve(100 * USD);
        uint256 id = _approved(supplier, 10 * USD, 1);
        _deposit(100 * USD);
        _settle();
        assertEq(system.requestCount(), 0);
        _reserve(90 * USD);
        _settle();
        assertEq(uint8(_status(id)), uint8(IFlowVault.Status.Paid));
    }

    /// A higher-priority approval lands while a lower one is in flight: the vault rejects the stale
    /// request, and the automation must pick the new candidate without waiting for another event.
    function test_higherPriorityApprovedWhileInFlight() public {
        uint256 low = _approved(contractor, 10 * USD, 3);
        _deposit(100 * USD);
        _relayLogs(); // requests `low`
        uint256 high = _approved(supplier, 10 * USD, 1);
        _relayLogs();
        assertTrue(_executeCallback(delivered++)); // rejected by the vault
        _settle();
        assertEq(uint8(_status(high)), uint8(IFlowVault.Status.Paid));
        assertEq(uint8(_status(low)), uint8(IFlowVault.Status.Paid));
    }

    /// A rejection with nothing new behind it must not loop.
    function test_permanentlyFailingTransferDoesNotLoop() public {
        _approved(supplier, 10 * USD, 1);
        usdc.setBlocked(supplier, true);
        _deposit(100 * USD);
        _settle();
        assertEq(system.requestCount(), 1);
    }

    // ------------------------------------------------------------------ repeating and scheduled payments

    function test_repeatingBillIsPaidByTheTimerWithNobodyDoingAnything() public {
        _deposit(100 * USD);
        uint256 id = _approvedAs(owner, supplier, 10 * USD, 1, 1 hours, NONE);
        vm.warp(block.timestamp + 15); // past the safety margin of the first, immediate payment
        _deposit(1);
        _settle();
        assertEq(vault.getObligation(id).payments, 1);
        assertTrue(automation.timerTopic() != 0, "listening for the next period");

        for (uint256 period = 2; period <= 4; ++period) {
            vm.warp(vault.getObligation(id).dueAt - 60);
            _tick();
            _settle();
            assertEq(vault.getObligation(id).payments, period - 1, "not before it is due");
            vm.warp(vault.getObligation(id).dueAt + 30);
            _tick();
            _settle();
            assertEq(vault.getObligation(id).payments, period);
        }
        assertEq(usdc.balanceOf(supplier), 40 * USD);
    }

    function test_futureBillIsPaidWhenItFallsDue() public {
        _deposit(100 * USD);
        uint64 due = uint64(block.timestamp + 2 days);
        uint256 id = _approvedAs(owner, supplier, 10 * USD, 1, NONE, due);
        _settle();
        assertEq(system.requestCount(), 0);
        vm.warp(due + 30);
        _tick();
        _settle();
        assertEq(uint8(_status(id)), uint8(IFlowVault.Status.Paid));
        assertEq(automation.timerTopic(), 0, "stops listening once nothing waits");
        assertEq(system.subscriptions(), 9);
    }

    function test_dueWithoutFundsWaitsForTheDeposit() public {
        uint64 due = uint64(block.timestamp + 1 hours);
        uint256 id = _approvedAs(owner, supplier, 10 * USD, 1, NONE, due);
        _settle();
        vm.warp(due + 30);
        _tick();
        _settle();
        assertEq(system.requestCount(), 0);
        assertEq(automation.timerTopic(), 0, "a deposit, not the clock, is what is missing");
        _deposit(100 * USD);
        _settle();
        assertEq(uint8(_status(id)), uint8(IFlowVault.Status.Paid));
    }

    function test_timerSlowsDownForFarDatesAndSpeedsUpNearThem() public {
        uint64 due = uint64(block.timestamp + 1 days);
        _approvedAs(owner, supplier, 10 * USD, 1, NONE, due);
        _settle();
        assertEq(automation.timerTopic(), automation.EVERY_10000_BLOCKS());
        vm.warp(due - 2 hours);
        _tick();
        assertEq(automation.timerTopic(), automation.EVERY_1000_BLOCKS());
        vm.warp(due - 10 minutes);
        _tick();
        assertEq(automation.timerTopic(), automation.EVERY_100_BLOCKS());
        assertEq(system.subscriptions(), 10, "exactly one timer at a time");
    }

    function test_newSoonerBillSpeedsTheTimerUp() public {
        _approvedAs(owner, supplier, USD, 1, NONE, uint64(block.timestamp + 5 days));
        _settle();
        assertEq(automation.timerTopic(), automation.EVERY_10000_BLOCKS());
        _approvedAs(other, supplier, USD, 1, NONE, uint64(block.timestamp + 5 minutes));
        _settle();
        assertEq(automation.timerTopic(), automation.EVERY_100_BLOCKS());
    }

    function test_cancellingTheOnlyScheduledBillStopsTheTimer() public {
        uint256 id = _approvedAs(owner, supplier, USD, 1, NONE, uint64(block.timestamp + 1 hours));
        _settle();
        vm.prank(owner);
        vault.cancelObligation(id);
        _settle();
        assertEq(automation.timerTopic(), 0);
        assertEq(automation.scheduledIds().length, 0);
    }

    function test_tickServesMoreAccountsThanOneTickHandles() public {
        address[5] memory users;
        uint64 due = uint64(block.timestamp + 10 minutes);
        for (uint256 i; i < 5; ++i) {
            users[i] = makeAddr(string(abi.encodePacked("user", vm.toString(i))));
            _fund(users[i]);
            _depositAs(users[i], 10 * USD);
            _approvedAs(users[i], supplier, USD, 1, NONE, due);
        }
        _settle();
        vm.warp(due + 30);
        for (uint256 i; i < 5; ++i) {
            _tick();
            _settle();
        }
        assertEq(usdc.balanceOf(supplier), 5 * USD);
        assertEq(automation.timerTopic(), 0);
    }

    function test_ignoresATimerItIsNotListeningTo() public {
        _approvedAs(owner, supplier, USD, 1, NONE, uint64(block.timestamp + 1 days));
        _deposit(10 * USD);
        _settle();
        vm.warp(block.timestamp + 2 days);
        IReactive.LogRecord memory r = _timerRecord(automation.EVERY_100_BLOCKS());
        vm.prank(SYSTEM_ADDR);
        automation.react(r);
        assertEq(system.requestCount(), 0);
    }

    // ------------------------------------------------------------------ guards

    function test_react_onlySystem() public {
        IReactive.LogRecord memory r;
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, address(this), SYSTEM_ADDR));
        automation.react(r);
    }

    function test_react_ignoresOtherChains() public {
        IReactive.LogRecord memory r;
        r.chainId = 1;
        r.contractAddress = address(vault);
        r.topic0 = uint256(IFlowVault.Deposited.selector);
        r.topic1 = uint256(uint160(owner));
        r.data = abi.encode(uint256(1), uint256(999));
        vm.prank(SYSTEM_ADDR);
        automation.react(r);
        (uint256 balance,,,) = automation.accountState(owner);
        assertEq(balance, 0);
    }

    function test_setController_onceAndOwnerOnly() public {
        vm.expectRevert(FlowReactive.ControllerAlreadySet.selector);
        automation.setController(address(1));
        vm.prank(supplier);
        vm.expectRevert(FlowReactive.NotOwner.selector);
        automation.setController(address(1));
    }

    function test_callback_rejectsStrangers() public {
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, address(this), proxy));
        controller.settle(address(automation), 1);
    }

    function test_callback_rejectsOtherReactiveSender() public {
        vm.expectRevert(
            abi.encodeWithSelector(AbstractCallback.CallbackNotAuthorized.selector, supplier, address(automation))
        );
        vm.prank(proxy);
        controller.settle(supplier, 1);
    }

    /// The mirror must always pick what the vault would accept.
    function testFuzz_mirrorMatchesVault(uint32[6] memory amounts, uint8[6] memory priorities, uint64 funds) public {
        vm.prank(owner);
        vault.setAutomationPaused(true); // build state without settling
        _reserve(50 * USD);
        for (uint256 i; i < 6; ++i) {
            // every third one is not yet due
            uint64 due = i % 3 == 2 ? uint64(block.timestamp + 1 days) : NONE;
            _approvedAs(owner, supplier, bound(amounts[i], 1, 400 * USD), uint8(bound(priorities[i], 1, 5)), NONE, due);
        }
        _deposit(bound(funds, 1, 1_000 * USD));
        _relayLogs();
        vm.warp(block.timestamp + 60);
        (uint256 candidate,) = automation.selectCandidate(owner);
        assertEq(candidate, vault.nextEligible(owner));
    }

    // ------------------------------------------------------------------ gas limits (Reactive caps react at 900k)

    function test_gas_manyPaymentsForOneAccount() public {
        for (uint256 i; i < 20; ++i) {
            _approved(supplier, USD, 3);
        }
        _deposit(100 * USD);
        _settle();
        assertEq(usdc.balanceOf(supplier), 20 * USD);
    }

    /// The most expensive reactions: a full timer list with two full accounts falling due at once. The limit
    /// leaves headroom below the cap for what the stand-in system contract does not model.
    function test_gas_worstCaseReactionsStayUnderTheCap() public {
        uint64 soon = uint64(block.timestamp + 10 minutes);
        for (uint256 i; i < 20; ++i) {
            _approvedAs(owner, supplier, USD, 3, 1 days, soon);
            _approvedAs(other, supplier, USD, 3, 1 days, soon);
        }
        _deposit(100 * USD);
        _depositAs(other, 100 * USD);
        _relayLogs();
        assertEq(automation.scheduledIds().length, automation.MAX_SCHEDULED());

        // a vault event while the timer list is full
        vm.recordLogs();
        _deposit(1);
        IReactive.LogRecord memory deposit = _record(vm.getRecordedLogs()[1]);
        vm.cool(address(automation));
        vm.prank(SYSTEM_ADDR);
        uint256 before = gasleft();
        automation.react(deposit);
        uint256 onEvent = before - gasleft();

        vm.warp(soon + 30);
        IReactive.LogRecord memory tick = _timerRecord(automation.timerTopic());
        vm.cool(address(automation));
        vm.prank(SYSTEM_ADDR);
        before = gasleft();
        automation.react(tick);
        uint256 onTick = before - gasleft();

        emit log_named_uint("react gas on a vault event", onEvent);
        emit log_named_uint("react gas on a timer tick", onTick);
        assertLt(onEvent, 750_000);
        assertLt(onTick, 750_000);
        assertEq(system.requestCount(), 1, "one account per tick");

        // The rest of the backlog clears over the following ticks and callbacks.
        for (uint256 i; i < 20; ++i) {
            _settle();
            _tick();
        }
        _settle();
        assertEq(usdc.balanceOf(supplier), 40 * USD);
    }
}
