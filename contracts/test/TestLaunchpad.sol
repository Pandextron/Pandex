// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {PandexLaunchpad} from "../src/PandexLaunchpad.sol";

/// @notice TEST ONLY. Same launchpad with second-scale time windows so the local node can exercise them.
contract TestLaunchpad is PandexLaunchpad {
    constructor(address t, uint256 vt, uint256 vk, uint256 f, uint256 c, uint256 cf, uint256 mf, address rf, address rv)
        PandexLaunchpad(t, vt, vk, f, c, cf, mf, rf, rv)
    {}

    function configDelay() public pure override returns (uint256) { return 6; }
    function inactivityPeriod() public pure override returns (uint256) { return 9; }
    function burnMaxHold() public pure override returns (uint256) { return 9; }
    function guardianPeriod() public pure override returns (uint256) { return 45; }
}
