// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {IFlowCallbackEvents, IFlowVault} from "./interfaces/IFlowVault.sol";

/// @title FlowCallbackController
/// @notice Destination-chain entry point for Reactive callbacks. Holds no USDC and cannot move any:
///         it can only ask the vault to settle an obligation id, and the vault decides.
/// @dev Two independent checks: the caller must be Reactive's callback proxy on this chain, and the
///      sender address injected by that proxy must be our FlowReactive contract.
///      The contract's native balance only pays callback fees to the proxy.
contract FlowCallbackController is AbstractCallback, IFlowCallbackEvents {
    IFlowVault public immutable vault;

    error ZeroAddress();

    constructor(IPayable callbackProxy_, address reactiveSender_, IFlowVault vault_)
        payable
        AbstractCallback(callbackProxy_, reactiveSender_)
    {
        if (address(callbackProxy_) == address(0) || reactiveSender_ == address(0) || address(vault_) == address(0)) {
            revert ZeroAddress();
        }
        vault = vault_;
    }

    /// @param reactive_ Overwritten by the callback proxy with the requesting Reactive contract.
    /// @param obligationId The candidate selected by the automation.
    /// @dev A vault rejection is caught and logged so the automation can observe it and move on.
    function settle(address reactive_, uint256 obligationId)
        external
        onlyServiceProvider
        onlyCallbackSender(reactive_)
    {
        try vault.executeObligation(obligationId) {
            emit SettlementSucceeded(obligationId);
        } catch (bytes memory reason) {
            emit SettlementRejected(obligationId, reason);
        }
    }

    /// @notice Pay any outstanding callback debt from this contract's balance.
    function coverDebt() external {
        _coverDebt();
    }
}
