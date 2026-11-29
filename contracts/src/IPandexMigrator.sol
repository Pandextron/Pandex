// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

/// @notice Receives a completed curve's TRX (msg.value) and reserved tokens, creates the DEX pool,
///         and locks the liquidity. Implemented by the SunSwap V3 migrator (next milestone).
interface IPandexMigrator {
    function migrate(address token, address creator, uint256 tokenAmount) external payable returns (address pool);
}
