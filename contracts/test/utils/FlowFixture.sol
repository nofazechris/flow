// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test, Vm} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";
import {FlowVault} from "../../src/FlowVault.sol";
import {FlowCallbackController} from "../../src/FlowCallbackController.sol";
import {FlowReactive} from "../../src/reactive/FlowReactive.sol";

contract MockUSDC is ERC20 {
    mapping(address => bool) public blocked;

    constructor() ERC20("USD Coin", "USDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setBlocked(address who, bool value) external {
        blocked[who] = value;
    }

    function _update(address from, address to, uint256 value) internal override {
        require(!blocked[to], "blocked recipient");
        super._update(from, to, value);
    }
}

/// @dev Stand-in for Reactive's system contract. It records subscriptions and requests; it does not model fees
///      or delivery.
contract MockSystem {
    uint256 public subscriptions;
    mapping(bytes32 => bool) public active;
    ISystemContract.CallbackConfiguration_V_1_0[] private _requests;

    function subscribe(uint256 chain, address source, uint256 topic0, uint256, uint256, uint256) external {
        bytes32 key = keccak256(abi.encode(chain, source, topic0));
        require(!active[key], "already subscribed");
        active[key] = true;
        ++subscriptions;
    }

    function unsubscribe(uint256 chain, address source, uint256 topic0, uint256, uint256, uint256) external {
        bytes32 key = keccak256(abi.encode(chain, source, topic0));
        require(active[key], "not subscribed");
        active[key] = false;
        --subscriptions;
    }

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 memory config) external {
        _requests.push(config);
    }

    function requestCount() external view returns (uint256) {
        return _requests.length;
    }

    function request(uint256 i) external view returns (ISystemContract.CallbackConfiguration_V_1_0 memory) {
        return _requests[i];
    }
}

/// @notice LOCAL SIMULATION of the Base ⇄ Reactive loop. It proves contract logic only; it is not evidence
///         of on-chain execution, which requires real transactions on Base Sepolia and Reactive.
abstract contract FlowFixture is Test {
    uint256 internal constant ORIGIN = 84532;
    address internal constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;
    uint256 internal constant USD = 1e6;
    uint64 internal constant NONE = 0;

    address internal owner = makeAddr("owner");
    address internal other = makeAddr("otherUser");
    address internal proxy = makeAddr("callbackProxy");
    address internal supplier = makeAddr("supplierA");
    address internal contractor = makeAddr("contractorB");

    MockUSDC internal usdc;
    FlowVault internal vault;
    FlowCallbackController internal controller;
    FlowReactive internal automation;
    MockSystem internal system;

    uint256 internal delivered; // callbacks already executed
    uint256 internal logCounter;

    function setUp() public virtual {
        vm.warp(1_700_000_000);
        vm.etch(SYSTEM_ADDR, address(new MockSystem()).code);
        system = MockSystem(SYSTEM_ADDR);

        usdc = new MockUSDC();
        vault = new FlowVault(IERC20(address(usdc)));
        automation = new FlowReactive(ORIGIN, address(vault));
        controller = new FlowCallbackController(IPayable(payable(proxy)), address(automation), vault);
        automation.setController(address(controller));
        vault.setCallbackController(address(controller));

        _fund(owner);
        _fund(other);
        vm.recordLogs();
    }

    function _fund(address user) internal {
        usdc.mint(user, 1_000_000 * USD);
        vm.prank(user);
        usdc.approve(address(vault), type(uint256).max);
    }

    // ---------------------------------------------------------------- actions (default: `owner`'s account)

    function _deposit(uint256 amount) internal {
        _depositAs(owner, amount);
    }

    function _depositAs(address user, uint256 amount) internal {
        vm.prank(user);
        vault.deposit(amount);
    }

    function _reserve(uint256 amount) internal {
        vm.prank(owner);
        vault.setProtectedReserve(amount);
    }

    function _approved(address to, uint256 amount, uint8 priority) internal returns (uint256) {
        return _approvedAs(owner, to, amount, priority, NONE, NONE);
    }

    function _approvedAs(address user, address to, uint256 amount, uint8 priority, uint64 interval, uint64 dueAt)
        internal
        returns (uint256)
    {
        vm.prank(user);
        return vault.createAndApprove("ref", to, amount, priority, interval, dueAt);
    }

    // ---------------------------------------------------------------- relay

    /// @dev Feed every new vault/controller log to the automation, without executing callbacks.
    function _relayLogs() internal {
        vm.roll(vm.getBlockNumber() + 1);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(vault) && logs[i].emitter != address(controller)) continue;
            IReactive.LogRecord memory r = _record(logs[i]);
            vm.prank(SYSTEM_ADDR);
            automation.react(r);
        }
    }

    function _record(Vm.Log memory l) internal returns (IReactive.LogRecord memory r) {
        r.chainId = ORIGIN;
        r.contractAddress = l.emitter;
        r.topic0 = uint256(l.topics[0]);
        if (l.topics.length > 1) r.topic1 = uint256(l.topics[1]);
        if (l.topics.length > 2) r.topic2 = uint256(l.topics[2]);
        if (l.topics.length > 3) r.topic3 = uint256(l.topics[3]);
        r.data = l.data;
        r.blockNumber = vm.getBlockNumber();
        r.opCode = l.topics.length;
        r.logIndex = ++logCounter;
        r.txHash = uint256(keccak256(abi.encode(logCounter)));
    }

    function _timerRecord(uint256 topic) internal returns (IReactive.LogRecord memory r) {
        r.chainId = block.chainid;
        r.contractAddress = automation.TIMER();
        r.topic0 = topic;
        r.blockNumber = vm.getBlockNumber();
        r.txHash = uint256(keccak256(abi.encode("tick", ++logCounter)));
    }

    /// @dev Deliver one tick of whichever timer the automation is currently subscribed to, if any.
    function _tick() internal {
        uint256 topic = automation.timerTopic();
        if (topic == 0) return;
        vm.roll(vm.getBlockNumber() + 100);
        IReactive.LogRecord memory r = _timerRecord(topic);
        vm.prank(SYSTEM_ADDR);
        automation.react(r);
    }

    /// @dev Execute one requested callback the way the proxy would: first argument = reactive address.
    function _executeCallback(uint256 i) internal returns (bool ok) {
        ISystemContract.CallbackConfiguration_V_1_0 memory c = system.request(i);
        bytes memory payload = c.payload;
        address sender = address(automation);
        assembly {
            mstore(add(payload, 36), sender)
        }
        vm.prank(proxy);
        (ok,) = c.recipient.call{gas: c.gasLimit}(payload);
    }

    /// @dev Run the loop until nothing is left to deliver.
    function _settle() internal {
        for (uint256 round; round < 100; ++round) {
            _relayLogs();
            if (delivered == system.requestCount()) return;
            assertTrue(_executeCallback(delivered++), "callback reverted");
        }
        fail("automation did not converge");
    }
}
