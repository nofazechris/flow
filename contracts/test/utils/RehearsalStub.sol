// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @dev Stands in for Reactive's system contract, callback proxy and faucet when rehearsing the deployment
///      script on local chains. It accepts the calls and does nothing else.
contract RehearsalStub {
    function subscribe(uint256, address, uint256, uint256, uint256, uint256) external {}

    function unsubscribe(uint256, address, uint256, uint256, uint256, uint256) external {}

    function depositTo(address) external payable {}

    function request(address) external payable {}

    function debt(address) external pure returns (uint256) {
        return 0;
    }
}
