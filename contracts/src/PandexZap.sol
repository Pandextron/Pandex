// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {IV3Factory, IV3Pool, IWTRX, IERC20Min} from "./interfaces/IV3.sol";

interface ILaunchpadZap {
    function buyFor(address token, address recipient, uint256 minTokensOut, uint256 deadline) external payable returns (uint256);
    function buyForWithQuote(address token, address recipient, uint256 quoteIn, uint256 minTokensOut, uint256 deadline) external returns (uint256);
    function quoteOf(address token) external view returns (address);
}

interface IV2FactoryZ {
    function getPair(address tokenA, address tokenB) external view returns (address);
}

interface IV2PairZ {
    function token0() external view returns (address);
    function getReserves() external view returns (uint112, uint112, uint32);
    function swap(uint256 amount0Out, uint256 amount1Out, address to, bytes calldata data) external;
}

/// @title PandexZap
/// @notice One-transaction buys in another currency:
///         - "Pay with USDT" on TRX curves: input token -> TRX on SunSwap, then buy.
///         - "Pay with TRX" on paired curves (SUN, JST, HTX…): TRX -> quote token on SunSwap, then buy.
///         Routes are a SunSwap V2 pair or V3 pool against WTRX, set per token by the owner.
/// @dev Holds no funds between transactions. Owner powers: set routes only.
contract PandexZap {
    IV3Factory public immutable factory;
    IV2FactoryZ public immutable v2Factory; // address(0) = V2 routes disabled
    IWTRX public immutable wtrx;
    ILaunchpadZap public immutable launchpad;
    uint160 internal constant MIN_SQRT = 4295128740;
    uint160 internal constant MAX_SQRT = 1461446703485210103287273052203988822378723970341;
    uint8 public constant ROUTE_V3 = 1;
    uint8 public constant ROUTE_V2 = 2;

    address public owner;
    struct Route { uint8 kind; uint24 fee; }
    mapping(address => Route) public routes; // token <-> WTRX route (kind 0 = off)

    address private _activePool;
    address private _activeIn;
    uint256 private _lock = 1;

    event RouteSet(address indexed token, uint8 kind, uint24 fee);
    event ZapBuy(address indexed buyer, address indexed inToken, uint256 amountIn, uint256 spent, address indexed token, uint256 tokensOut);
    event OwnershipTransferred(address indexed from, address indexed to);

    modifier nonReentrant() {
        require(_lock == 1, "reentrant");
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address factory_, address v2Factory_, address wtrx_, address launchpad_) {
        factory = IV3Factory(factory_);
        v2Factory = IV2FactoryZ(v2Factory_);
        wtrx = IWTRX(wtrx_);
        launchpad = ILaunchpadZap(launchpad_);
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
    }

    receive() external payable {
        require(msg.sender == address(wtrx), "only wtrx");
    }

    // ------------------------------------------------------------ admin
    /// @notice Route a token through its SunSwap V3 pool at `fee` (0 disables).
    function setRoute(address token, uint24 fee) external {
        require(msg.sender == owner, "owner");
        if (fee != 0) require(factory.getPool(token, address(wtrx), fee) != address(0), "no pool");
        routes[token] = Route(fee == 0 ? 0 : ROUTE_V3, fee);
        emit RouteSet(token, fee == 0 ? 0 : ROUTE_V3, fee);
    }

    /// @notice Route a token through its SunSwap V2 pair (where most TRON liquidity lives).
    function setRouteV2(address token) external {
        require(msg.sender == owner, "owner");
        require(address(v2Factory) != address(0) && v2Factory.getPair(token, address(wtrx)) != address(0), "no pair");
        routes[token] = Route(ROUTE_V2, 0);
        emit RouteSet(token, ROUTE_V2, 0);
    }

    /// @notice V3 fee tier of a V3 route (0 otherwise); kept for older tooling.
    function routeFee(address token) external view returns (uint24) {
        Route memory r = routes[token];
        return r.kind == ROUTE_V3 ? r.fee : 0;
    }

    function transferOwnership(address n) external {
        require(msg.sender == owner, "owner");
        emit OwnershipTransferred(owner, n);
        owner = n;
    }

    // ------------------------------------------------------------ quotes (spot, after pool fee; for UI and min-outs)
    /// @notice Tokens out for `trxIn` TRX on the token's route.
    function quoteTrxToToken(address token, uint256 trxIn) external view returns (uint256) {
        return _spot(token, true, trxIn);
    }

    /// @notice TRX out for `amountIn` of the token on its route.
    function quoteTokenToTrx(address token, uint256 amountIn) external view returns (uint256) {
        return _spot(token, false, amountIn);
    }

    // ------------------------------------------------------------ zaps
    /// @notice Pay `amountIn` of `inToken` (approve this contract first) and receive a TRX-curve `token`.
    /// @param minTrx minimum TRX from the swap; minTokensOut minimum tokens from the curve.
    function buyWithToken(address inToken, uint256 amountIn, address token, uint256 minTrx, uint256 minTokensOut, uint256 deadline)
        external
        nonReentrant
        returns (uint256 tokensOut)
    {
        require(block.timestamp <= deadline, "expired");
        uint256 got = _pull(inToken, amountIn);
        uint256 trxOut = _swap(inToken, false, got);
        require(trxOut >= minTrx && trxOut > 0, "swap slippage");
        wtrx.withdraw(trxOut);
        tokensOut = launchpad.buyFor{value: trxOut}(token, msg.sender, minTokensOut, deadline);
        emit ZapBuy(msg.sender, inToken, got, trxOut, token, tokensOut);
    }

    /// @notice Pay TRX for a token paired with SUN/JST/HTX…: TRX -> quote on SunSwap, then buy for the caller.
    /// @param minQuote minimum quote tokens from the swap; minTokensOut minimum tokens from the curve.
    function buyPairedWithTRX(address token, uint256 minQuote, uint256 minTokensOut, uint256 deadline)
        external
        payable
        nonReentrant
        returns (uint256 tokensOut)
    {
        require(block.timestamp <= deadline, "expired");
        address q = launchpad.quoteOf(token);
        require(q != address(0), "not paired");
        wtrx.deposit{value: msg.value}();
        uint256 qOut = _swap(q, true, msg.value);
        require(qOut >= minQuote && qOut > 0, "swap slippage");
        _approve(q, address(launchpad), qOut);
        tokensOut = launchpad.buyForWithQuote(token, msg.sender, qOut, minTokensOut, deadline);
        emit ZapBuy(msg.sender, address(0), msg.value, qOut, token, tokensOut);
    }

    // ------------------------------------------------------------ internals
    function _pull(address t, uint256 amount) internal returns (uint256 got) {
        uint256 b0 = IERC20Min(t).balanceOf(address(this));
        _call(t, abi.encodeWithSelector(0x23b872dd, msg.sender, address(this), amount)); // transferFrom
        got = IERC20Min(t).balanceOf(address(this)) - b0;
        require(got > 0 && got <= uint256(type(int256).max), "pull");
    }

    /// @dev Swap on the token's route. fromTrx: WTRX -> token (output token); else token -> WTRX (output WTRX).
    ///      Any input the pool did not take (price-limit hit, V3 only) is returned to the caller.
    function _swap(address token, bool fromTrx, uint256 amountIn) internal returns (uint256 out) {
        Route memory r = routes[token];
        require(r.kind != 0, "route");
        address tIn = fromTrx ? address(wtrx) : token;
        address tOut = fromTrx ? token : address(wtrx);
        uint256 outBefore = IERC20Min(tOut).balanceOf(address(this));
        uint256 inBefore = IERC20Min(tIn).balanceOf(address(this)) - amountIn;
        if (r.kind == ROUTE_V2) {
            address pair = v2Factory.getPair(token, address(wtrx));
            (uint256 rIn, uint256 rOut) = _v2Reserves(pair, tIn);
            uint256 want = _v2Out(amountIn, rIn, rOut);
            require(want > 0, "no liquidity");
            _call(tIn, abi.encodeWithSelector(IERC20Min.transfer.selector, pair, amountIn));
            bool inIs0 = IV2PairZ(pair).token0() == tIn;
            IV2PairZ(pair).swap(inIs0 ? 0 : want, inIs0 ? want : 0, address(this), "");
        } else {
            address pool = factory.getPool(token, address(wtrx), r.fee);
            bool zeroForOne = IV3Pool(pool).token0() == tIn;
            _activePool = pool;
            _activeIn = tIn;
            IV3Pool(pool).swap(address(this), zeroForOne, int256(amountIn), zeroForOne ? MIN_SQRT + 1 : MAX_SQRT - 1, "");
            _activePool = address(0);
        }
        out = IERC20Min(tOut).balanceOf(address(this)) - outBefore;
        uint256 leftIn = IERC20Min(tIn).balanceOf(address(this)) - inBefore;
        if (leftIn > 0) {
            if (tIn == address(wtrx)) {
                wtrx.withdraw(leftIn);
                (bool ok,) = payable(msg.sender).call{value: leftIn}("");
                require(ok, "refund");
            } else {
                _call(tIn, abi.encodeWithSelector(IERC20Min.transfer.selector, msg.sender, leftIn));
            }
        }
    }

    function _spot(address token, bool fromTrx, uint256 amountIn) internal view returns (uint256) {
        Route memory r = routes[token];
        if (r.kind == ROUTE_V2) {
            address pair = v2Factory.getPair(token, address(wtrx));
            (uint256 rIn, uint256 rOut) = _v2Reserves(pair, fromTrx ? address(wtrx) : token);
            return _v2Out(amountIn, rIn, rOut);
        }
        if (r.kind == ROUTE_V3) {
            address pool = factory.getPool(token, address(wtrx), r.fee);
            (uint160 sqrtP,,,,,,) = IV3Pool(pool).slot0();
            uint256 net = (amountIn * (1_000_000 - r.fee)) / 1_000_000;
            uint256 p = uint256(sqrtP);
            bool inIs0 = IV3Pool(pool).token0() == (fromTrx ? address(wtrx) : token);
            // price = token1/token0 = p^2 / 2^192
            if (inIs0) return (((net * p) >> 96) * p) >> 96;
            return (((net << 96) / p) << 96) / p;
        }
        return 0;
    }

    function _v2Reserves(address pair, address tIn) internal view returns (uint256 rIn, uint256 rOut) {
        (uint112 r0, uint112 r1, ) = IV2PairZ(pair).getReserves();
        (rIn, rOut) = IV2PairZ(pair).token0() == tIn ? (uint256(r0), uint256(r1)) : (uint256(r1), uint256(r0));
    }

    function _v2Out(uint256 amountIn, uint256 rIn, uint256 rOut) internal pure returns (uint256) {
        if (amountIn == 0 || rIn == 0 || rOut == 0) return 0;
        uint256 inWithFee = amountIn * 997;
        return (inWithFee * rOut) / (rIn * 1000 + inWithFee);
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

    function _approve(address t, address spender, uint256 amount) internal {
        _call(t, abi.encodeWithSelector(0x095ea7b3, spender, amount));
    }

    /// @dev Low-level token call that tolerates TRC-20s that return nothing or false (USDT on TRON);
    ///      callers verify the effect by balance.
    function _call(address t, bytes memory data) internal {
        (bool ok,) = t.call(data);
        require(ok, "token call");
    }
}
