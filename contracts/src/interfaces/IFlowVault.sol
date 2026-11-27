// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice Events and types shared by the vault (Base) and the automation contract (Reactive).
/// @dev Reactive cannot read Base state, so every event that can change eligibility carries the account's
///      post-action balance. The Reactive mirror is rebuilt from these logs alone.
interface IFlowVault {
    enum Status {
        None,
        Created,
        Approved,
        Paid, // one-time obligations only; a repeating one stays Approved until cancelled
        Cancelled
    }

    struct Obligation {
        address account; // whose money pays it, and the only one who can approve or cancel it
        address recipient;
        uint128 amount;
        uint64 approvalSeq; // order of approval; breaks priority ties (oldest first)
        uint8 priority; // 1 (highest) .. 5 (lowest)
        Status status;
        uint32 payments; // how many times it has been paid
        uint64 interval; // seconds between payments; 0 = one time
        uint64 dueAt; // earliest time the next payment may happen
        uint64 createdAt;
        uint64 approvedAt;
        bytes32 ref; // short human reference, e.g. "Supplier A"
    }

    event Deposited(address indexed account, address indexed from, uint256 amount, uint256 balance);
    event Withdrawn(address indexed account, address indexed to, uint256 amount, uint256 balance);
    event ReserveUpdated(address indexed account, uint256 reserve, uint256 balance);
    event ObligationCreated(
        uint256 indexed id,
        address indexed account,
        address indexed recipient,
        uint256 amount,
        uint8 priority,
        uint64 interval,
        uint64 dueAt,
        bytes32 ref
    );
    /// @param dueAt When the first payment falls due if that is still in the future; 0 if it is due now.
    event ObligationApproved(
        uint256 indexed id,
        address indexed account,
        uint256 amount,
        uint8 priority,
        uint64 approvalSeq,
        uint64 interval,
        uint64 dueAt,
        uint256 balance
    );
    event ObligationCancelled(uint256 indexed id, address indexed account, uint256 balance);
    /// @param nextDue When the next payment of a repeating obligation falls due; 0 once it is fully paid.
    event PaymentExecuted(
        uint256 indexed id,
        address indexed account,
        address indexed recipient,
        uint256 amount,
        uint256 balance,
        uint64 nextDue
    );
    event AutomationPaused(address indexed account, bool paused, uint256 balance);
    /// @notice Account-triggered resync / recovery signal. Carries the full scalar state.
    event EvaluationRequested(address indexed account, uint256 balance, uint256 reserve, bool paused);
    event CallbackControllerSet(address indexed controller);

    function executeObligation(uint256 id) external;
}

/// @notice Events emitted by the callback controller that the automation contract also listens to.
interface IFlowCallbackEvents {
    event SettlementSucceeded(uint256 indexed id);
    event SettlementRejected(uint256 indexed id, bytes reason);
}
