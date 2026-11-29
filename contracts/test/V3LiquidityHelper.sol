// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

interface IPoolL {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function mint(address, int24, int24, uint128, bytes calldata) external returns (uint256, uint256);
}

interface IERC20L {
    function transferFrom(address, address, uint256) external returns (bool);
}

/// @notice TEST ONLY. Adds full-range liquidity (tick spacing 60) to a V3 pool, paid by the caller.
contract V3LiquidityHelper {
    function addFullRange(address pool, uint128 liquidity) external {
        IPoolL(pool).mint(msg.sender, -887220, 887220, liquidity, abi.encode(msg.sender));
    }

    function uniswapV3MintCallback(uint256 a0, uint256 a1, bytes calldata data) external {
        address payer = abi.decode(data, (address));
        if (a0 > 0) require(IERC20L(IPoolL(msg.sender).token0()).transferFrom(payer, msg.sender, a0), "pay0");
        if (a1 > 0) require(IERC20L(IPoolL(msg.sender).token1()).transferFrom(payer, msg.sender, a1), "pay1");
    }
}
