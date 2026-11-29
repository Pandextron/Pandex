// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

/// @notice TEST ONLY. Stands in for the SunSwap V3 migrator: just holds what it receives.
contract MockMigrator {
    event Received(address token, address creator, uint256 trx, uint256 tokens);

    function migrate(address token, address creator, uint256 tokenAmount) external payable returns (address) {
        emit Received(token, creator, msg.value, tokenAmount);
        return address(this);
    }
}
