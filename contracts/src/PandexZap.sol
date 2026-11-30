// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {IV3Factory, IV3Pool, IWTRX, IERC20Min} from "./interfaces/IV3.sol";

interface ILaunchpadBuyFor {
    function buyFor(address token, address recipient, uint256 minTokensOut, uint256 deadline) external payable returns (uint256);
}

/// @title PandexZap
/// @notice "Pay with USDT": swaps an allowlisted token (e.g. USDT) to TRX through its SunSwap V3 pool and buys a
///         Pandex token for the caller in one transaction. Every curve stays priced in TRX.
/// @dev Holds no funds between transactions. Owner powers: allowlist input tokens and their pool fee tier only.
contract PandexZap {
    IV3Factory public immutable factory;
    IWTRX public immutable wtrx;
    ILaunchpadBuyFor public immutable launchpad;
    uint160 internal constant MIN_SQRT = 4295128740;
    uint160 internal constant MAX_SQRT = 1461446703485210103287273052203988822378723970341;

    address public owner;
    mapping(address => uint24) public routeFee; // input token => V3 fee tier of its <token>/WTRX pool (0 = off)

    address private _activePool;
    address private _activeIn;
    uint256 private _lock = 1;

    event RouteSet(address indexed inToken, uint24 fee);
    event ZapBuy(address indexed buyer, address indexed inToken, uint256 amountIn, uint256 trx, address indexed token, uint256 tokensOut);
    event OwnershipTransferred(address indexed from, address indexed to);

    modifier nonReentrant() {
        require(_lock == 1, "reentrant");
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address factory_, address wtrx_, address launchpad_) {
        factory = IV3Factory(factory_);
        wtrx = IWTRX(wtrx_);
        launchpad = ILaunchpadBuyFor(launchpad_);
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
    }

    receive() external payable {
        require(msg.sender == address(wtrx), "only wtrx");
    }

    function setRoute(address inToken, uint24 fee) external {
        require(msg.sender == owner, "owner");
        if (fee != 0) require(factory.getPool(inToken, address(wtrx), fee) != address(0), "no pool");
        routeFee[inToken] = fee;
        emit RouteSet(inToken, fee);
    }

    function transferOwnership(address n) external {
        require(msg.sender == owner, "owner");
        emit OwnershipTransferred(owner, n);
        owner = n;
    }

    /// @notice Pay `amountIn` of `inToken` (approve this contract first) and receive `token`.
    /// @param minTrx minimum TRX from the swap; minTokensOut minimum tokens from the curve.
    ///        If the curve fills, the unused TRX is refunded to the buyer in TRX.
    function buyWithToken(address inToken, uint256 amountIn, address token, uint256 minTrx, uint256 minTokensOut, uint256 deadline)
        external
        nonReentrant
        returns (uint256 tokensOut)
    {
        require(block.timestamp <= deadline, "expired");
        uint24 fee = routeFee[inToken];
        require(fee != 0, "route");

        uint256 b0 = IERC20Min(inToken).balanceOf(address(this));
        _call(inToken, abi.encodeWithSelector(0x23b872dd, msg.sender, address(this), amountIn)); // transferFrom
        uint256 got = IERC20Min(inToken).balanceOf(address(this)) - b0;
        require(got > 0 && got <= uint256(type(int256).max), "pull");

        address pool = factory.getPool(inToken, address(wtrx), fee);
        bool zeroForOne = IV3Pool(pool).token0() == inToken;
        uint256 w0 = wtrx.balanceOf(address(this));
        _activePool = pool;
        _activeIn = inToken;
        IV3Pool(pool).swap(address(this), zeroForOne, int256(got), zeroForOne ? MIN_SQRT + 1 : MAX_SQRT - 1, "");
        _activePool = address(0);
        uint256 trxOut = wtrx.balanceOf(address(this)) - w0;
        require(trxOut >= minTrx && trxOut > 0, "swap slippage");

        // Any input the pool did not take (only on a price-limit hit) goes back to the buyer.
        uint256 leftIn = IERC20Min(inToken).balanceOf(address(this)) - b0;
        if (leftIn > 0) _call(inToken, abi.encodeWithSelector(IERC20Min.transfer.selector, msg.sender, leftIn));

        wtrx.withdraw(trxOut);
        tokensOut = launchpad.buyFor{value: trxOut}(token, msg.sender, minTokensOut, deadline);
        emit ZapBuy(msg.sender, inToken, got - leftIn, trxOut, token, tokensOut);
    }

    function uniswapV3SwapCallback(int256 d0, int256 d1, bytes calldata) external {
        _pay(d0, d1);
    }

    function sunswapV3SwapCallback(int256 d0, int256 d1, bytes calldata) external {
        _pay(d0, d1);
    }

    function _pay(int256 d0, int256 d1) internal {
        require(msg.sender == _activePool && _activePool != address(0), "callback");
        uint256 owed = d0 > 0 ? uint256(d0) : uint256(d1);
        address pool = _activePool;
        uint256 before = IERC20Min(_activeIn).balanceOf(pool);
        _call(_activeIn, abi.encodeWithSelector(IERC20Min.transfer.selector, pool, owed));
        require(IERC20Min(_activeIn).balanceOf(pool) >= before + owed, "pay");
    }

    /// @dev Low-level token call that tolerates TRC-20s that return nothing or false (USDT on TRON);
    ///      callers verify the effect by balance.
    function _call(address t, bytes memory data) internal {
        (bool ok,) = t.call(data);
        require(ok, "token call");
    }
}
