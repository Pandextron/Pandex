// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

interface IPoolS {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function swap(address, bool, int256, uint160, bytes calldata) external returns (int256, int256);
    function initialize(uint160) external;
}

interface IERC20S {
    function transferFrom(address, address, uint256) external returns (bool);
    function transfer(address, uint256) external returns (bool);
}

/// @notice TEST ONLY. Minimal router: exact-input swap on a V3 pool, pulling input from the caller.
contract V3SwapHelper {
    uint160 internal constant MIN_SQRT = 4295128740; // TickMath.MIN_SQRT_RATIO + 1
    uint160 internal constant MAX_SQRT = 1461446703485210103287273052203988822378723970341; // MAX - 1

    function swapExactIn(address pool, bool zeroForOne, uint256 amountIn) external returns (int256 a0, int256 a1) {
        (a0, a1) = IPoolS(pool).swap(msg.sender, zeroForOne, int256(amountIn), zeroForOne ? MIN_SQRT : MAX_SQRT, abi.encode(msg.sender));
    }

    function uniswapV3SwapCallback(int256 d0, int256 d1, bytes calldata data) external {
        address payer = abi.decode(data, (address));
        if (d0 > 0) require(IERC20S(IPoolS(msg.sender).token0()).transferFrom(payer, msg.sender, uint256(d0)), "pay0");
        if (d1 > 0) require(IERC20S(IPoolS(msg.sender).token1()).transferFrom(payer, msg.sender, uint256(d1)), "pay1");
    }
}
