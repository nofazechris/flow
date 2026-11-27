// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {IFlowVault} from "./interfaces/IFlowVault.sol";

/// @title FlowVault
/// @notice One shared USDC vault for everyone. Each address has its own account: its own balance, protected
///         reserve and obligations. Only that address can change them or withdraw.
/// @dev Invariants: a settlement can never leave an account's balance below its reserve, and the sum of all
///      account balances never exceeds the tokens held. The vault never trusts the caller's choice of
///      obligation: it recomputes which one is next for that account.
///      The deployer can do exactly one thing, once: name the callback controller. Nobody but an account's
///      owner and its approved obligations can move that account's money.
contract FlowVault is IFlowVault, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using SafeCast for uint256;

    /// @notice Upper bound on one account's approved obligations, so priority checks stay bounded.
    uint256 public constant MAX_APPROVED = 20;
    uint8 public constant HIGHEST_PRIORITY = 1;
    uint8 public constant LOWEST_PRIORITY = 5;
    /// @notice Shortest allowed repeat period.
    uint64 public constant MIN_INTERVAL = 5 minutes;

    struct Account {
        uint256 balance;
        uint256 reserve;
        uint256 committed; // one payment of every approved obligation
        bool paused;
        uint256[] approved;
        uint256[] all;
    }

    IERC20 public immutable usdc;
    address public immutable deployer;

    address public callbackController;
    uint256 public nextObligationId = 1;
    uint64 public nextApprovalSeq = 1;
    /// @notice Sum of every account balance.
    uint256 public totalBalances;

    mapping(address account => Account) private _accounts;
    mapping(uint256 id => Obligation) private _obligations;
    mapping(uint256 id => uint256 indexPlusOne) private _approvedIndex;

    error ZeroAddress();
    error ZeroAmount();
    error InvalidPriority(uint8 priority);
    error InvalidRecipient(address recipient);
    error IntervalTooShort(uint64 interval);
    error WrongStatus(uint256 id, Status status);
    error NotYourObligation(uint256 id);
    error TooManyApproved();
    error NotCallbackController(address caller);
    error NotDeployer(address caller);
    error ControllerAlreadySet();
    error AutomationIsPaused();
    error NotDue(uint256 id, uint64 dueAt);
    error ReserveBreach(uint256 id, uint256 balance, uint256 reserve, uint256 amount);
    error NotNextInLine(uint256 requested, uint256 expected);
    error ExceedsWithdrawable(uint256 requested, uint256 withdrawable);

    constructor(IERC20 usdc_) {
        if (address(usdc_) == address(0)) revert ZeroAddress();
        usdc = usdc_;
        deployer = msg.sender;
    }

    /// @notice Link the callback controller. Possible once; it can only ever settle approved obligations.
    function setCallbackController(address controller) external {
        if (msg.sender != deployer) revert NotDeployer(msg.sender);
        if (callbackController != address(0)) revert ControllerAlreadySet();
        if (controller == address(0)) revert ZeroAddress();
        callbackController = controller;
        emit CallbackControllerSet(controller);
    }

    // ------------------------------------------------------------------ funds

    /// @notice Deposit USDC into your own account.
    function deposit(uint256 amount) external {
        depositFor(msg.sender, amount);
    }

    /// @notice Pay into anyone's account, for example a client paying a business. Only `deposit` and
    ///         `depositFor` credit an account: tokens transferred straight to this contract are not credited.
    function depositFor(address account, uint256 amount) public nonReentrant {
        if (account == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        uint256 before = usdc.balanceOf(address(this));
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = usdc.balanceOf(address(this)) - before;
        uint256 current = _accounts[account].balance + received;
        _accounts[account].balance = current;
        totalBalances += received;
        emit Deposited(account, msg.sender, received, current);
    }

    /// @notice Withdraw what is neither protected by your reserve nor committed to approved obligations.
    function withdraw(uint256 amount, address recipient) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (recipient == address(0) || recipient == address(this)) revert InvalidRecipient(recipient);
        uint256 free = withdrawableBalance(msg.sender);
        if (amount > free) revert ExceedsWithdrawable(amount, free);
        uint256 current = _accounts[msg.sender].balance - amount;
        _accounts[msg.sender].balance = current;
        totalBalances -= amount;
        usdc.safeTransfer(recipient, amount);
        emit Withdrawn(msg.sender, recipient, amount, current);
    }

    // ------------------------------------------------------------------ account settings

    function setProtectedReserve(uint256 amount) external {
        _accounts[msg.sender].reserve = amount;
        emit ReserveUpdated(msg.sender, amount, _accounts[msg.sender].balance);
    }

    function setAutomationPaused(bool paused) external {
        _accounts[msg.sender].paused = paused;
        emit AutomationPaused(msg.sender, paused, _accounts[msg.sender].balance);
    }

    /// @notice Ask the automation to re-evaluate your obligations (recovery after a lost callback).
    /// @dev Moves no funds. Settlement still goes through every check in `executeObligation`.
    function requestEvaluation() external {
        Account storage a = _accounts[msg.sender];
        emit EvaluationRequested(msg.sender, a.balance, a.reserve, a.paused);
    }

    // ------------------------------------------------------------------ obligations

    /// @notice Record an obligation. Creating it does not authorise payment.
    /// @param interval Seconds between payments; 0 pays once.
    /// @param firstDueAt Earliest time of the first payment; a time in the past (or 0) means now.
    function createObligation(
        bytes32 ref,
        address recipient,
        uint256 amount,
        uint8 priority,
        uint64 interval,
        uint64 firstDueAt
    ) public returns (uint256 id) {
        if (recipient == address(0) || recipient == address(this) || recipient == address(usdc)) {
            revert InvalidRecipient(recipient);
        }
        if (amount == 0) revert ZeroAmount();
        if (priority < HIGHEST_PRIORITY || priority > LOWEST_PRIORITY) revert InvalidPriority(priority);
        if (interval != 0 && interval < MIN_INTERVAL) revert IntervalTooShort(interval);

        id = nextObligationId++;
        Obligation storage o = _obligations[id];
        o.account = msg.sender;
        o.recipient = recipient;
        o.amount = amount.toUint128();
        o.priority = priority;
        o.status = Status.Created;
        o.interval = interval;
        o.dueAt = firstDueAt > block.timestamp ? firstDueAt : uint64(block.timestamp);
        o.createdAt = uint64(block.timestamp);
        o.ref = ref;
        _accounts[msg.sender].all.push(id);
        emit ObligationCreated(id, msg.sender, recipient, amount, priority, interval, o.dueAt, ref);
    }

    /// @notice Explicitly authorise settlement. Recipient, amount, priority and schedule are fixed from here on.
    function approveObligation(uint256 id) public {
        Obligation storage o = _own(id);
        if (o.status != Status.Created) revert WrongStatus(id, o.status);
        Account storage a = _accounts[msg.sender];
        if (a.approved.length >= MAX_APPROVED) revert TooManyApproved();

        o.status = Status.Approved;
        o.approvalSeq = nextApprovalSeq++;
        o.approvedAt = uint64(block.timestamp);
        a.committed += o.amount;
        a.approved.push(id);
        _approvedIndex[id] = a.approved.length;

        // The event reports 0 for a payment that is already due, so the automation need not compare clocks.
        uint64 waitUntil = o.dueAt > block.timestamp ? o.dueAt : 0;
        emit ObligationApproved(id, msg.sender, o.amount, o.priority, o.approvalSeq, o.interval, waitUntil, a.balance);
    }

    /// @notice Create and approve with a single signature.
    function createAndApprove(
        bytes32 ref,
        address recipient,
        uint256 amount,
        uint8 priority,
        uint64 interval,
        uint64 firstDueAt
    ) external returns (uint256 id) {
        id = createObligation(ref, recipient, amount, priority, interval, firstDueAt);
        approveObligation(id);
    }

    /// @notice Stop an obligation. For a repeating one this ends all future payments.
    function cancelObligation(uint256 id) external {
        Obligation storage o = _own(id);
        Status status = o.status;
        if (status != Status.Created && status != Status.Approved) revert WrongStatus(id, status);
        if (status == Status.Approved) _release(msg.sender, id, o.amount);
        o.status = Status.Cancelled;
        emit ObligationCancelled(id, msg.sender, _accounts[msg.sender].balance);
    }

    // ------------------------------------------------------------------ settlement

    /// @notice Settle one payment of an approved obligation. Callable only by the callback controller.
    /// @dev Every condition is re-checked against live state; a stale or out-of-order request reverts.
    ///      A repeating obligation owes every period: after a gap, the missed payments settle one at a time.
    function executeObligation(uint256 id) external nonReentrant {
        if (msg.sender != callbackController) revert NotCallbackController(msg.sender);

        Obligation storage o = _obligations[id];
        if (o.status != Status.Approved) revert WrongStatus(id, o.status);
        address account = o.account;
        Account storage a = _accounts[account];
        if (a.paused) revert AutomationIsPaused();
        if (block.timestamp < o.dueAt) revert NotDue(id, o.dueAt);

        uint256 amount = o.amount;
        if (!_fits(amount, a.balance, a.reserve)) revert ReserveBreach(id, a.balance, a.reserve, amount);

        uint256 expected = nextEligible(account);
        if (id != expected) revert NotNextInLine(id, expected);

        // effects
        a.balance -= amount;
        totalBalances -= amount;
        ++o.payments;
        uint64 nextDue;
        if (o.interval == 0) {
            o.status = Status.Paid;
            _release(account, id, amount);
        } else {
            nextDue = o.dueAt + o.interval;
            o.dueAt = nextDue;
        }
        // interaction
        address recipient = o.recipient;
        usdc.safeTransfer(recipient, amount);

        emit PaymentExecuted(id, account, recipient, amount, a.balance, nextDue);
    }

    // ------------------------------------------------------------------ views

    function balanceOf(address account) external view returns (uint256) {
        return _accounts[account].balance;
    }

    function protectedReserve(address account) external view returns (uint256) {
        return _accounts[account].reserve;
    }

    function totalCommitted(address account) external view returns (uint256) {
        return _accounts[account].committed;
    }

    function automationPaused(address account) external view returns (bool) {
        return _accounts[account].paused;
    }

    /// @notice Capital above the protected reserve.
    function availableCapital(address account) public view returns (uint256) {
        Account storage a = _accounts[account];
        return a.balance > a.reserve ? a.balance - a.reserve : 0;
    }

    /// @notice max(0, balance - reserve - approved commitments)
    function withdrawableBalance(address account) public view returns (uint256) {
        uint256 free = availableCapital(account);
        uint256 committed = _accounts[account].committed;
        return free > committed ? free - committed : 0;
    }

    /// @notice The obligation that may be settled now for this account: highest priority, then oldest approval,
    ///         among those that are due and fit above the reserve. Others are skipped (deferred). 0 if none.
    function nextEligible(address account) public view returns (uint256 best) {
        Account storage a = _accounts[account];
        uint256 current = a.balance;
        uint256 reserve = a.reserve;
        uint8 bestPriority = type(uint8).max;
        uint64 bestSeq = type(uint64).max;
        uint256 length = a.approved.length;
        for (uint256 i; i < length; ++i) {
            uint256 id = a.approved[i];
            Obligation storage o = _obligations[id];
            if (block.timestamp < o.dueAt || !_fits(o.amount, current, reserve)) continue;
            uint8 priority = o.priority;
            uint64 seq = o.approvalSeq;
            if (priority < bestPriority || (priority == bestPriority && seq < bestSeq)) {
                (best, bestPriority, bestSeq) = (id, priority, seq);
            }
        }
    }

    function getObligation(uint256 id) external view returns (Obligation memory) {
        return _obligations[id];
    }

    function approvedIds(address account) external view returns (uint256[] memory) {
        return _accounts[account].approved;
    }

    /// @notice Every obligation the account ever created, oldest first.
    function obligationIds(address account) external view returns (uint256[] memory) {
        return _accounts[account].all;
    }

    // ------------------------------------------------------------------ internal

    function _own(uint256 id) private view returns (Obligation storage o) {
        o = _obligations[id];
        if (o.account != msg.sender) revert NotYourObligation(id);
    }

    /// @dev Written as a subtraction so that a very large reserve cannot overflow.
    function _fits(uint256 amount, uint256 current, uint256 reserve) private pure returns (bool) {
        return current >= reserve && current - reserve >= amount;
    }

    function _release(address account, uint256 id, uint256 amount) private {
        Account storage a = _accounts[account];
        a.committed -= amount;
        uint256 index = _approvedIndex[id] - 1;
        uint256 last = a.approved[a.approved.length - 1];
        a.approved[index] = last;
        _approvedIndex[last] = index + 1;
        a.approved.pop();
        delete _approvedIndex[id];
    }
}
