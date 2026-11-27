// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractReactive} from "@reactive/src/base/AbstractReactive.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";
import {IFlowCallbackEvents, IFlowVault} from "../interfaces/IFlowVault.sol";

/// @title FlowReactive
/// @notice Event-driven automation for every account in one FlowVault. It mirrors the vault from its logs,
///         decides which approved obligation of an account is next, and requests its settlement on the origin
///         chain. For payments that fall due later it listens to Reactive's timer events, only while needed.
/// @dev Targets Reactive "Omni": `react` is called by the system contract and callbacks are requested through
///      it. The mirror is advisory — FlowVault re-checks everything. Each account has at most one settlement
///      request outstanding, so its payments happen strictly one after another; each PaymentExecuted log
///      triggers the next evaluation. `react` must not revert and stays within bounded work.
contract FlowReactive is AbstractReactive {
    uint256 public constant MAX_TRACKED = 20; // per account; equals FlowVault.MAX_APPROVED
    /// @notice Obligations, across all accounts, that the timer can watch at once.
    uint256 public constant MAX_SCHEDULED = 40;
    /// @notice Accounts the timer evaluates, and due obligations it takes off the list, in one tick (about every
    ///         two minutes at the fastest). The rest follow on later ticks, which keeps each reaction under
    ///         Reactive's gas cap.
    uint256 public constant MAX_PER_TICK = 1;
    uint256 public constant MAX_UNSCHEDULED_PER_TICK = 4;
    uint64 public constant CALLBACK_GAS_LIMIT = 600_000;
    /// @notice Reactive blocks (~1s each) after which an unanswered request may be sent again.
    uint256 public constant REQUEST_TIMEOUT_BLOCKS = 300;
    /// @notice Seconds waited after a due time, so the origin chain's clock has certainly passed it.
    uint256 public constant DUE_MARGIN = 10;

    /// @notice Reactive's timer source: it emits an event every 100, 1,000 and 10,000 blocks.
    address public constant TIMER = 0x0000000000000000000000000000000000fffFfF;
    uint256 public constant EVERY_100_BLOCKS = 0xb49937fb8970e19fd46d48f7e3fb00d659deac0347f79cd7cb542f0fc1503c70;
    uint256 public constant EVERY_1000_BLOCKS = 0xe20b31294d84c3661ddc8f423abb9c70310d0cf172aa2714ead78029b325e3f4;
    uint256 public constant EVERY_10000_BLOCKS = 0xd214e1d84db704ed42d37f538ea9bf71e44ba28bc1cc088b2f5deca654677a56;

    /// @dev Packed into two slots, with everything the timer reads in the first one.
    struct Mirror {
        address account;
        uint64 dueAt;
        uint8 priority;
        uint128 amount;
        uint64 approvalSeq;
    }

    struct Account {
        uint256 balance;
        uint256 reserve;
        /// @dev (block number, log index) of the newest log applied to balance, reserve and paused.
        uint256 stateCursor;
        uint256 inFlightId;
        uint256 inFlightSince;
        bool paused;
        /// @dev True when a vault log arrived while a request was outstanding, so it has not been acted on yet.
        bool changedWhileInFlight;
        uint256[] tracked;
    }

    address public immutable owner;
    uint256 public immutable originChainId;
    address public immutable vault;
    address public controller;
    /// @notice Timer event currently subscribed to; 0 while nothing waits for a due time.
    uint256 public timerTopic;

    mapping(address account => Account) private _accounts;
    mapping(uint256 id => Mirror) public mirrors;
    mapping(uint256 id => uint256 indexPlusOne) private _trackedIndex;
    /// @dev Finished or cancelled ids; a late approval log must not resurrect them.
    mapping(uint256 id => bool) public closed;
    uint256[] private _scheduled;
    mapping(uint256 id => uint256 indexPlusOne) private _scheduledIndex;

    event ControllerSet(address indexed controller);
    /// @notice One per evaluation: the public proof of what was decided, and why now. `originTxHash` is the
    ///         vault (or controller) transaction that caused it, or the timer event's transaction.
    event Evaluated(
        address indexed account,
        uint256 indexed originTxHash,
        uint256 indexed selectedId,
        uint256 availableCapital,
        uint256 deferredCount
    );
    event SettlementRequested(
        address indexed account, uint256 indexed id, uint256 indexed originTxHash, uint256 amount
    );
    event TimerChanged(uint256 topic);

    error NotOwner();
    error ControllerAlreadySet();
    error ZeroAddress();

    constructor(uint256 originChainId_, address vault_) payable {
        if (vault_ == address(0)) revert ZeroAddress();
        owner = msg.sender;
        originChainId = originChainId_;
        vault = vault_;

        _subscribe(vault_, uint256(IFlowVault.Deposited.selector));
        _subscribe(vault_, uint256(IFlowVault.Withdrawn.selector));
        _subscribe(vault_, uint256(IFlowVault.ReserveUpdated.selector));
        _subscribe(vault_, uint256(IFlowVault.ObligationApproved.selector));
        _subscribe(vault_, uint256(IFlowVault.ObligationCancelled.selector));
        _subscribe(vault_, uint256(IFlowVault.PaymentExecuted.selector));
        _subscribe(vault_, uint256(IFlowVault.AutomationPaused.selector));
        _subscribe(vault_, uint256(IFlowVault.EvaluationRequested.selector));
    }

    /// @notice Link the destination controller (it needs this contract's address, so it is deployed second).
    function setController(address controller_) external {
        if (msg.sender != owner) revert NotOwner();
        if (controller != address(0)) revert ControllerAlreadySet();
        if (controller_ == address(0)) revert ZeroAddress();
        controller = controller_;
        _subscribe(controller_, uint256(IFlowCallbackEvents.SettlementRejected.selector));
        emit ControllerSet(controller_);
    }

    /// @inheritdoc IReactive
    function react(LogRecord calldata log_) external onlySystem {
        if (log_.chainId == block.chainid && log_.contractAddress == TIMER) {
            if (log_.topic0 != 0 && log_.topic0 == timerTopic) _tick(log_.txHash);
            return;
        }
        if (log_.chainId != originChainId) return;
        bytes32 topic = bytes32(log_.topic0);

        if (log_.contractAddress == controller) {
            // A rejected request frees the slot. Re-evaluate only if the account changed while we were waiting
            // (those logs were not acted on). Without new information, retrying would just loop.
            if (topic == IFlowCallbackEvents.SettlementRejected.selector) {
                address rejected = mirrors[log_.topic1].account;
                Account storage r = _accounts[rejected];
                if (rejected != address(0) && r.inFlightId == log_.topic1) {
                    r.inFlightId = 0;
                    if (r.changedWhileInFlight) _evaluate(rejected, log_.txHash);
                }
            }
            return;
        }
        if (log_.contractAddress != vault) return;

        address account;
        if (
            topic == IFlowVault.Deposited.selector || topic == IFlowVault.Withdrawn.selector
                || topic == IFlowVault.ReserveUpdated.selector || topic == IFlowVault.AutomationPaused.selector
                || topic == IFlowVault.EvaluationRequested.selector
        ) {
            // casting is safe: this topic is an indexed address
            // forge-lint: disable-next-line(unsafe-typecast)
            account = address(uint160(log_.topic1));
            _applyAccountLog(account, topic, log_);
        } else if (
            topic == IFlowVault.ObligationApproved.selector || topic == IFlowVault.ObligationCancelled.selector
                || topic == IFlowVault.PaymentExecuted.selector
        ) {
            // casting is safe: this topic is an indexed address
            // forge-lint: disable-next-line(unsafe-typecast)
            account = address(uint160(log_.topic2));
            _applyObligationLog(account, topic, log_);
        } else {
            return;
        }

        _evaluate(account, log_.txHash);
        _updateTimer();
    }

    /// @notice Pay any outstanding Reactive debt from this contract's balance.
    function coverDebt() external {
        _coverDebt();
    }

    // ------------------------------------------------------------------ views

    function accountState(address account)
        external
        view
        returns (uint256 balance, uint256 reserve, bool paused, uint256 inFlightId)
    {
        Account storage a = _accounts[account];
        return (a.balance, a.reserve, a.paused, a.inFlightId);
    }

    function trackedIds(address account) external view returns (uint256[] memory) {
        return _accounts[account].tracked;
    }

    function scheduledIds() external view returns (uint256[] memory) {
        return _scheduled;
    }

    /// @notice Mirror of FlowVault.nextEligible, with the number of due obligations that do not fit.
    function selectCandidate(address account) public view returns (uint256 best, uint256 deferred) {
        Account storage a = _accounts[account];
        uint256 available = a.balance > a.reserve ? a.balance - a.reserve : 0;
        uint8 bestPriority = type(uint8).max;
        uint64 bestSeq = type(uint64).max;
        uint256 length = a.tracked.length;
        for (uint256 i; i < length; ++i) {
            uint256 id = a.tracked[i];
            Mirror memory m = mirrors[id];
            if (!_isDue(m.dueAt)) continue;
            if (m.amount > available) {
                ++deferred;
                continue;
            }
            if (m.priority < bestPriority || (m.priority == bestPriority && m.approvalSeq < bestSeq)) {
                (best, bestPriority, bestSeq) = (id, m.priority, m.approvalSeq);
            }
        }
    }

    // ------------------------------------------------------------------ internal: vault logs

    function _applyAccountLog(address account, bytes32 topic, LogRecord calldata log_) private {
        Account storage a = _accounts[account];
        if (topic == IFlowVault.Deposited.selector || topic == IFlowVault.Withdrawn.selector) {
            (, uint256 bal) = abi.decode(log_.data, (uint256, uint256));
            _applyBalance(a, log_, bal);
        } else if (topic == IFlowVault.ReserveUpdated.selector) {
            (uint256 reserve, uint256 bal) = abi.decode(log_.data, (uint256, uint256));
            if (_applyBalance(a, log_, bal)) a.reserve = reserve;
        } else if (topic == IFlowVault.AutomationPaused.selector) {
            (bool paused, uint256 bal) = abi.decode(log_.data, (bool, uint256));
            if (_applyBalance(a, log_, bal)) a.paused = paused;
        } else {
            (uint256 bal, uint256 reserve, bool paused) = abi.decode(log_.data, (uint256, uint256, bool));
            if (_applyBalance(a, log_, bal)) (a.reserve, a.paused) = (reserve, paused);
            a.inFlightId = 0; // account-initiated recovery
        }
    }

    function _applyObligationLog(address account, bytes32 topic, LogRecord calldata log_) private {
        Account storage a = _accounts[account];
        uint256 id = log_.topic1;
        if (topic == IFlowVault.ObligationApproved.selector) {
            (uint256 amount, uint8 priority, uint64 seq,, uint64 dueAt, uint256 bal) =
                abi.decode(log_.data, (uint256, uint8, uint64, uint64, uint64, uint256));
            // casting is safe: the vault stores amounts as uint128 before it can emit this log
            // forge-lint: disable-next-line(unsafe-typecast)
            _track(id, Mirror(account, dueAt, priority, uint128(amount), seq));
            _applyBalance(a, log_, bal);
        } else if (topic == IFlowVault.PaymentExecuted.selector) {
            (, uint256 bal, uint64 nextDue) = abi.decode(log_.data, (uint256, uint256, uint64));
            if (a.inFlightId == id) a.inFlightId = 0;
            if (nextDue == 0) {
                _close(account, id);
            } else if (_trackedIndex[id] != 0 && nextDue > mirrors[id].dueAt) {
                mirrors[id].dueAt = nextDue;
                _schedule(id, nextDue);
            }
            _applyBalance(a, log_, bal);
        } else {
            if (a.inFlightId == id) a.inFlightId = 0;
            _close(account, id);
            _applyBalance(a, log_, abi.decode(log_.data, (uint256)));
        }
    }

    /// @dev Ignores logs older than the newest one already applied to this account.
    function _applyBalance(Account storage a, LogRecord calldata log_, uint256 newBalance)
        private
        returns (bool applied)
    {
        uint256 cursor = (log_.blockNumber << 64) | log_.logIndex;
        if (cursor < a.stateCursor) return false;
        a.stateCursor = cursor;
        a.balance = newBalance;
        return true;
    }

    function _track(uint256 id, Mirror memory m) private {
        Account storage a = _accounts[m.account];
        if (closed[id] || _trackedIndex[id] != 0 || a.tracked.length >= MAX_TRACKED) return;
        mirrors[id] = m;
        a.tracked.push(id);
        _trackedIndex[id] = a.tracked.length;
        _schedule(id, m.dueAt);
    }

    function _close(address account, uint256 id) private {
        closed[id] = true;
        _unschedule(id);
        uint256 position = _trackedIndex[id];
        if (position == 0) return;
        Account storage a = _accounts[account];
        uint256 last = a.tracked[a.tracked.length - 1];
        a.tracked[position - 1] = last;
        _trackedIndex[last] = position;
        a.tracked.pop();
        delete _trackedIndex[id];
        delete mirrors[id];
    }

    // ------------------------------------------------------------------ internal: decisions

    function _evaluate(address account, uint256 originTxHash) private {
        Account storage a = _accounts[account];
        if (controller == address(0) || a.paused || a.tracked.length == 0) return;
        if (a.inFlightId != 0 && block.number <= a.inFlightSince + REQUEST_TIMEOUT_BLOCKS) {
            a.changedWhileInFlight = true;
            return;
        }
        a.changedWhileInFlight = false;

        (uint256 id, uint256 deferred) = selectCandidate(account);
        emit Evaluated(account, originTxHash, id, a.balance > a.reserve ? a.balance - a.reserve : 0, deferred);
        if (id == 0) {
            a.inFlightId = 0;
            return;
        }

        a.inFlightId = id;
        a.inFlightSince = block.number;
        emit SettlementRequested(account, id, originTxHash, mirrors[id].amount);

        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: originChainId,
                recipient: controller,
                gasLimit: CALLBACK_GAS_LIMIT,
                // address(0) is replaced by the callback proxy with this contract's address
                payload: abi.encodeWithSignature("settle(address,uint256)", address(0), id)
            })
        );
    }

    // ------------------------------------------------------------------ internal: timer

    /// @dev 0 means the vault reported the payment as already due.
    function _isDue(uint64 dueAt) private view returns (bool) {
        return dueAt == 0 || block.timestamp >= uint256(dueAt) + DUE_MARGIN;
    }

    /// @dev Watch an obligation whose payment falls due later. If the list is full it is still paid, at the
    ///      account's next vault event after the due time.
    function _schedule(uint256 id, uint64 dueAt) private {
        if (_isDue(dueAt) || _scheduledIndex[id] != 0 || _scheduled.length >= MAX_SCHEDULED) return;
        _scheduled.push(id);
        _scheduledIndex[id] = _scheduled.length;
    }

    function _unschedule(uint256 id) private {
        uint256 position = _scheduledIndex[id];
        if (position == 0) return;
        uint256 last = _scheduled[_scheduled.length - 1];
        _scheduled[position - 1] = last;
        _scheduledIndex[last] = position;
        _scheduled.pop();
        delete _scheduledIndex[id];
    }

    function _tick(uint256 originTxHash) private {
        address[MAX_PER_TICK] memory due;
        uint256 count;
        uint256 removed;
        // Walking backwards keeps the swap-and-pop removal safe.
        for (uint256 i = _scheduled.length; i > 0 && removed < MAX_UNSCHEDULED_PER_TICK; --i) {
            uint256 id = _scheduled[i - 1];
            Mirror storage m = mirrors[id];
            if (!_isDue(m.dueAt)) continue;
            address account = m.account;
            bool listed;
            for (uint256 j; j < count; ++j) {
                if (due[j] == account) listed = true;
            }
            if (!listed) {
                if (count == MAX_PER_TICK) continue; // stays scheduled for the next tick
                due[count++] = account;
            }
            _unschedule(id);
            ++removed;
        }
        for (uint256 j; j < count; ++j) {
            _evaluate(due[j], originTxHash);
        }
        _updateTimer();
    }

    /// @dev Every tick costs execution fees, so listen to the slowest timer that still ticks before the next
    ///      due time, and to none when nothing is waiting. A payment is requested at most about two minutes late.
    function _updateTimer() private {
        uint256 length = _scheduled.length;
        uint256 wanted;
        if (length != 0) {
            uint256 soonest = type(uint256).max;
            for (uint256 i; i < length; ++i) {
                uint256 dueAt = mirrors[_scheduled[i]].dueAt;
                if (dueAt < soonest) soonest = dueAt;
            }
            soonest += DUE_MARGIN;
            uint256 wait = soonest > block.timestamp ? soonest - block.timestamp : 0;
            // Blocks take a little over a second, hence the margin on each period.
            wanted = wait >= 12_000 ? EVERY_10000_BLOCKS : wait >= 1_200 ? EVERY_1000_BLOCKS : EVERY_100_BLOCKS;
        }
        uint256 current = timerTopic;
        if (wanted == current) return;
        timerTopic = wanted;
        if (current != 0) {
            SYSTEM.unsubscribe(block.chainid, TIMER, current, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        }
        if (wanted != 0) {
            SYSTEM.subscribe(block.chainid, TIMER, wanted, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        }
        emit TimerChanged(wanted);
    }

    function _subscribe(address source, uint256 topic0) private {
        SYSTEM.subscribe(originChainId, source, topic0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }
}
