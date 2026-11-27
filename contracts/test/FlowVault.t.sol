// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IFlowVault} from "../src/interfaces/IFlowVault.sol";
import {FlowVault} from "../src/FlowVault.sol";
import {FlowFixture} from "./utils/FlowFixture.sol";

contract FlowVaultTest is FlowFixture {
    function _execute(uint256 id) internal {
        vm.prank(address(controller));
        vault.executeObligation(id);
    }

    function _status(uint256 id) internal view returns (IFlowVault.Status) {
        return vault.getObligation(id).status;
    }

    // ------------------------------------------------------------------ funds and separate accounts

    function test_deposit_creditsOnlyTheDepositor() public {
        _deposit(450 * USD);
        assertEq(vault.balanceOf(owner), 450 * USD);
        assertEq(vault.balanceOf(other), 0);
        assertEq(vault.totalBalances(), 450 * USD);
    }

    function test_depositFor_paysIntoSomeoneElsesAccount() public {
        vm.prank(other);
        vault.depositFor(owner, 10 * USD);
        assertEq(vault.balanceOf(owner), 10 * USD);
        assertEq(vault.balanceOf(other), 0);
    }

    function test_deposit_invalidInputReverts() public {
        vm.expectRevert(FlowVault.ZeroAmount.selector);
        vault.deposit(0);
        vm.expectRevert(FlowVault.ZeroAddress.selector);
        vault.depositFor(address(0), 1);
    }

    function test_directTransferIsNotCredited() public {
        vm.prank(owner);
        assertTrue(usdc.transfer(address(vault), 5 * USD));
        assertEq(vault.balanceOf(owner), 0);
        assertEq(vault.totalBalances(), 0);
    }

    function test_nobodyCanTouchAnotherAccountsMoney() public {
        _deposit(100 * USD);
        uint256 id = _approved(supplier, 10 * USD, 1);
        vm.startPrank(other);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.ExceedsWithdrawable.selector, 1, 0));
        vault.withdraw(1, other);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.NotYourObligation.selector, id));
        vault.cancelObligation(id);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.NotYourObligation.selector, id));
        vault.approveObligation(id);
        vault.setProtectedReserve(999 * USD); // changes only the caller's own account
        vault.setAutomationPaused(true);
        vm.stopPrank();
        assertEq(vault.protectedReserve(owner), 0);
        assertFalse(vault.automationPaused(owner));
        _execute(id);
        assertEq(vault.balanceOf(owner), 90 * USD);
    }

    function test_cannotApproveSomeoneIntoPayingYou() public {
        _deposit(100 * USD);
        vm.prank(other);
        uint256 id = vault.createAndApprove("trick", other, 50 * USD, 1, NONE, NONE);
        // The obligation belongs to its creator, whose account is empty.
        vm.expectRevert(abi.encodeWithSelector(FlowVault.ReserveBreach.selector, id, 0, 0, 50 * USD));
        _execute(id);
        assertEq(vault.balanceOf(owner), 100 * USD);
    }

    function test_controller_setOnceByDeployerOnly() public {
        vm.expectRevert(FlowVault.ControllerAlreadySet.selector);
        vault.setCallbackController(address(this));
        vm.expectRevert(abi.encodeWithSelector(FlowVault.NotDeployer.selector, owner));
        vm.prank(owner);
        vault.setCallbackController(owner);
    }

    function test_deployerHasNoPowerOverFunds() public {
        _deposit(100 * USD);
        uint256 id = _approved(supplier, 10 * USD, 1);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.NotCallbackController.selector, address(this)));
        vault.executeObligation(id);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.ExceedsWithdrawable.selector, 1, 0));
        vault.withdraw(1, address(this));
    }

    function test_withdraw_protectsReserveAndCommitments() public {
        _reserve(300 * USD);
        _deposit(1_000 * USD);
        _approved(supplier, 250 * USD, 1);
        assertEq(vault.withdrawableBalance(owner), 450 * USD);
        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.ExceedsWithdrawable.selector, 450 * USD + 1, 450 * USD));
        vault.withdraw(450 * USD + 1, owner);
        vault.withdraw(450 * USD, owner);
        vm.stopPrank();
        assertEq(vault.balanceOf(owner), 550 * USD);
        assertEq(vault.totalBalances(), usdc.balanceOf(address(vault)));
    }

    // ------------------------------------------------------------------ obligations

    function test_create_validatesInput() public {
        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.InvalidRecipient.selector, address(0)));
        vault.createObligation("x", address(0), 1, 1, NONE, NONE);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.InvalidRecipient.selector, address(vault)));
        vault.createObligation("x", address(vault), 1, 1, NONE, NONE);
        vm.expectRevert(FlowVault.ZeroAmount.selector);
        vault.createObligation("x", supplier, 0, 1, NONE, NONE);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.InvalidPriority.selector, 0));
        vault.createObligation("x", supplier, 1, 0, NONE, NONE);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.InvalidPriority.selector, 6));
        vault.createObligation("x", supplier, 1, 6, NONE, NONE);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.IntervalTooShort.selector, 299));
        vault.createObligation("x", supplier, 1, 1, 299, NONE);
        vm.stopPrank();
    }

    function test_createdButUnapprovedCannotSettle() public {
        _deposit(100 * USD);
        vm.prank(owner);
        uint256 id = vault.createObligation("x", supplier, USD, 1, NONE, NONE);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.WrongStatus.selector, id, IFlowVault.Status.Created));
        _execute(id);
    }

    function test_obligationIds_listsEveryObligationOfAnAccount() public {
        uint256 first = _approved(supplier, USD, 1);
        _approvedAs(other, supplier, USD, 1, NONE, NONE);
        vm.prank(owner);
        uint256 third = vault.createObligation("x", supplier, USD, 1, NONE, NONE);
        uint256[] memory ids = vault.obligationIds(owner);
        assertEq(ids.length, 2);
        assertEq(ids[0], first);
        assertEq(ids[1], third);
        assertEq(vault.approvedIds(owner).length, 1);
    }

    function test_approvalIsBoundedPerAccount() public {
        for (uint256 i; i < vault.MAX_APPROVED(); ++i) {
            _approved(supplier, USD, 3);
        }
        vm.startPrank(owner);
        uint256 id = vault.createObligation("x", supplier, USD, 3, NONE, NONE);
        vm.expectRevert(FlowVault.TooManyApproved.selector);
        vault.approveObligation(id);
        vm.stopPrank();
        _approvedAs(other, supplier, USD, 3, NONE, NONE); // other accounts are unaffected
    }

    // ------------------------------------------------------------------ settlement

    function test_settle_onlyController() public {
        _deposit(10 * USD);
        uint256 id = _approved(supplier, USD, 1);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.NotCallbackController.selector, owner));
        vm.prank(owner);
        vault.executeObligation(id);
    }

    function test_settle_exactlyToTheReserve() public {
        _reserve(300 * USD);
        _deposit(550 * USD);
        uint256 id = _approved(supplier, 250 * USD, 1);
        _execute(id);
        assertEq(usdc.balanceOf(supplier), 250 * USD);
        assertEq(vault.balanceOf(owner), 300 * USD);
        assertEq(vault.totalCommitted(owner), 0);
    }

    function test_settle_oneUnitBelowReserveReverts() public {
        _reserve(300 * USD);
        _deposit(550 * USD - 1);
        uint256 id = _approved(supplier, 250 * USD, 1);
        vm.expectRevert(
            abi.encodeWithSelector(FlowVault.ReserveBreach.selector, id, 550 * USD - 1, 300 * USD, 250 * USD)
        );
        _execute(id);
    }

    function test_settle_cannotSpendAnotherAccountsDeposit() public {
        _depositAs(other, 1_000 * USD);
        uint256 id = _approved(supplier, 10 * USD, 1);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.ReserveBreach.selector, id, 0, 0, 10 * USD));
        _execute(id);
    }

    function test_settle_cannotRepeatAOneTimePayment() public {
        _deposit(10 * USD);
        uint256 id = _approved(supplier, USD, 1);
        _execute(id);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.WrongStatus.selector, id, IFlowVault.Status.Paid));
        _execute(id);
        assertEq(usdc.balanceOf(supplier), USD);
    }

    function test_settle_cancelledReverts() public {
        _deposit(10 * USD);
        uint256 id = _approved(supplier, USD, 1);
        vm.prank(owner);
        vault.cancelObligation(id);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.WrongStatus.selector, id, IFlowVault.Status.Cancelled));
        _execute(id);
    }

    function test_settle_pausedReverts() public {
        _deposit(10 * USD);
        uint256 id = _approved(supplier, USD, 1);
        vm.prank(owner);
        vault.setAutomationPaused(true);
        vm.expectRevert(FlowVault.AutomationIsPaused.selector);
        _execute(id);
    }

    function test_priority_higherFirst() public {
        _deposit(100 * USD);
        uint256 low = _approved(contractor, 10 * USD, 3);
        uint256 high = _approved(supplier, 10 * USD, 1);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.NotNextInLine.selector, low, high));
        _execute(low);
        _execute(high);
        _execute(low);
    }

    function test_priority_tieOldestApprovalWins() public {
        _deposit(100 * USD);
        vm.startPrank(owner);
        uint256 first = vault.createObligation("a", supplier, USD, 2, NONE, NONE);
        uint256 second = vault.createObligation("b", contractor, USD, 2, NONE, NONE);
        vault.approveObligation(second); // approved first, although created later
        vault.approveObligation(first);
        vm.stopPrank();
        assertEq(vault.nextEligible(owner), second);
    }

    function test_priority_skipsWhatDoesNotFit() public {
        _reserve(300 * USD);
        _deposit(500 * USD);
        _approved(supplier, 400 * USD, 1);
        uint256 small = _approved(contractor, 150 * USD, 2);
        assertEq(vault.nextEligible(owner), small);
        _execute(small);
        assertEq(vault.nextEligible(owner), 0);
    }

    function test_hugeReserveDoesNotOverflow() public {
        _deposit(10 * USD);
        _approved(supplier, USD, 1);
        _reserve(type(uint256).max);
        assertEq(vault.availableCapital(owner), 0);
        assertEq(vault.withdrawableBalance(owner), 0);
        assertEq(vault.nextEligible(owner), 0);
    }

    function test_failedTransferLeavesObligationApproved() public {
        _deposit(10 * USD);
        uint256 id = _approved(supplier, USD, 1);
        usdc.setBlocked(supplier, true);
        vm.expectRevert(bytes("blocked recipient"));
        _execute(id);
        assertEq(uint8(_status(id)), uint8(IFlowVault.Status.Approved));
        assertEq(vault.totalCommitted(owner), USD);
        assertEq(vault.balanceOf(owner), 10 * USD);
    }

    // ------------------------------------------------------------------ schedules

    function test_futureDatedPaymentWaitsForItsDate() public {
        _deposit(10 * USD);
        uint64 due = uint64(block.timestamp + 1 days);
        uint256 id = _approvedAs(owner, supplier, USD, 1, NONE, due);
        assertEq(vault.nextEligible(owner), 0);
        vm.warp(due - 1);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.NotDue.selector, id, due));
        _execute(id);
        vm.warp(due);
        _execute(id);
        assertEq(uint8(_status(id)), uint8(IFlowVault.Status.Paid));
    }

    function test_repeating_paysOncePerPeriod() public {
        _deposit(100 * USD);
        uint256 start = block.timestamp;
        uint256 id = _approvedAs(owner, supplier, 10 * USD, 1, 30 days, NONE);
        _execute(id);

        IFlowVault.Obligation memory o = vault.getObligation(id);
        assertEq(uint8(o.status), uint8(IFlowVault.Status.Approved), "stays approved");
        assertEq(o.dueAt, start + 30 days);
        assertEq(o.payments, 1);
        assertEq(vault.totalCommitted(owner), 10 * USD, "next period stays committed");

        vm.expectRevert(abi.encodeWithSelector(FlowVault.NotDue.selector, id, uint64(start + 30 days)));
        _execute(id);
        vm.warp(start + 30 days);
        _execute(id);
        assertEq(usdc.balanceOf(supplier), 20 * USD);
        assertEq(vault.getObligation(id).dueAt, start + 60 days);
    }

    function test_repeating_missedPeriodsAreEachOwed() public {
        _deposit(100 * USD);
        uint256 id = _approvedAs(owner, supplier, 10 * USD, 1, 1 days, NONE);
        vm.warp(block.timestamp + 2 days);
        _execute(id);
        _execute(id);
        _execute(id);
        assertEq(usdc.balanceOf(supplier), 30 * USD);
        vm.expectRevert();
        _execute(id);
    }

    function test_repeating_cancelEndsIt() public {
        _deposit(100 * USD);
        uint256 id = _approvedAs(owner, supplier, 10 * USD, 1, 1 days, NONE);
        _execute(id);
        vm.prank(owner);
        vault.cancelObligation(id);
        assertEq(vault.totalCommitted(owner), 0);
        assertEq(vault.withdrawableBalance(owner), 90 * USD);
        vm.warp(block.timestamp + 5 days);
        vm.expectRevert(abi.encodeWithSelector(FlowVault.WrongStatus.selector, id, IFlowVault.Status.Cancelled));
        _execute(id);
    }

    // ------------------------------------------------------------------ fuzz

    function testFuzz_settlementNeverBreachesReserveOrTouchesOthers(
        uint96 reserve,
        uint96 funds,
        uint96 amount,
        uint96 otherFunds
    ) public {
        funds = uint96(bound(funds, 1, 500_000 * USD));
        amount = uint96(bound(amount, 1, 500_000 * USD));
        otherFunds = uint96(bound(otherFunds, 1, 500_000 * USD));
        _depositAs(other, otherFunds);
        _reserve(reserve);
        _deposit(funds);
        uint256 id = _approved(supplier, amount, 1);
        vm.prank(address(controller));
        try vault.executeObligation(id) {
            assertGe(vault.balanceOf(owner), reserve);
            assertEq(usdc.balanceOf(supplier), amount);
        } catch {
            assertLt(uint256(funds), uint256(reserve) + amount);
            assertEq(usdc.balanceOf(supplier), 0);
        }
        assertEq(vault.balanceOf(other), otherFunds);
        assertEq(vault.totalBalances(), usdc.balanceOf(address(vault)));
    }
}
