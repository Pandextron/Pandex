// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {PandexRewardToken} from "./PandexRewardToken.sol";

/// @notice Deploys PandexRewardToken for the launchpad (keeps the launchpad's own bytecode small).
///         The caller becomes the token's launchpad, so tokens created by anyone else are simply not Pandex tokens.
contract PandexRewardTokenFactory {
    function create(
        string calldata name_,
        string calldata symbol_,
        uint256 supply,
        address rewardToken,
        uint256 minHolderBalance,
        address rewardsVault
    ) external returns (address) {
        return address(new PandexRewardToken(name_, symbol_, supply, msg.sender, rewardToken, minHolderBalance, rewardsVault));
    }
}
