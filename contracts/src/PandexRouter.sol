// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {IV3Factory, IV3Pool, IWTRX, IERC20Min} from "./interfaces/IV3.sol";

interface ILaunchpadRouter {
    function buyFor(address token, address recipient, uint256 minTokensOut, uint256 deadline) external payable returns (uint256);
    function buyForWithQuote(address token, address recipient, uint256 quoteIn, uint256 minTokensOut, uint256 deadline) external returns (uint256);
    function sellFor(address token, address seller, uint256 tokenAmount, uint256 minOut, uint256 deadline) external returns (uint256);
    function quoteOf(address token) external view returns (address);
    function curves(address token)
        external
        view
        returns (uint128 vTrx, uint128 vToken, uint128 realTrx, uint128 sold, address creator, bool complete, bool migrated, bytes32 metadataHash);
}

interface IV2FactoryR {
    function getPair(address tokenA, address tokenB) external view returns (address);
}

interface IV2PairR {
    function token0() external view returns (address);
    function getReserves() external view returns (uint112, uint112, uint32);
    function swap(uint256 amount0Out, uint256 amount1Out, address to, bytes calldata data) external;
}

/// @title PandexRouter
/// @notice Trade any Pandex token in the coin you have, in one transaction.
///         - Every allowlisted coin has one route to a hub: its SunSwap V2 pair or V3 pool against WTRX or USDT
///           (whichever market is deep). USDT itself routes to WTRX. So any coin reaches any other in at most
///           four hops, e.g. TRX -> USDT -> BTC -> meme.
///         - Before graduation, buys go into the bonding curve (through the launchpad) and sells come out of it
///           (the launchpad lets this router sell only for the wallet that called it).
///         - After graduation, the token trades through its locked SunSwap V3 pool, with the same functions.
///         - The rewards vault uses `swap` to turn fees into holders' reward coin.
///         - `swap` (the Swap page) charges a platform fee on the input (max 1%, e.g. 0.5%) paid to the fee recipient;
///           fee-exempt callers (the rewards vault) pay none. Buys and sells of Pandex tokens never pay it.
/// @dev Holds no funds between transactions; every hop is balance-checked (TRON USDT returns false on success).
///      Owner powers: set routes, the swap fee (capped at 1%), its recipient and fee exemptions. No access to funds.
contract PandexRouter {
    IV3Factory public immutable factory;
    IV2FactoryR public immutable v2Factory; // address(0) = V2 routes disabled
    IWTRX public immutable wtrx;
    address public immutable usdt; // second hub (address(0) = WTRX is the only hub)
    ILaunchpadRouter public immutable launchpad;
    uint24 public immutable gradFee; // V3 fee tier of graduated pools (the migrator's FEE_TIER)

    uint160 internal constant MIN_SQRT = 4295128740;
    uint160 internal constant MAX_SQRT = 1461446703485210103287273052203988822378723970341;
    address internal constant TRX = address(0); // native TRX in this contract's API
    uint8 public constant ROUTE_V3 = 1;
    uint8 public constant ROUTE_V2 = 2;

    address public owner;
    uint16 public constant MAX_SWAP_FEE_BPS = 100; // 1%
    uint16 public swapFeeBps;       // platform fee on `swap`, in basis points of the input
    address public feeRecipient;    // where swap fees go (the treasury)
    mapping(address => bool) public feeExempt; // e.g. the rewards vault (holders' conversions are not charged)
    struct Route { uint8 kind; uint24 fee; address hub; }
    mapping(address => Route) public routes; // coin -> its market against a hub (kind 0 = not routable)

    address private _activePool;
    address private _activeIn;
    uint256 private _lock = 1;

    event RouteSet(address indexed token, uint8 kind, uint24 fee, address hub);
    event RouterTrade(address indexed user, address indexed token, bool isBuy, address otherCoin, uint256 otherAmount, uint256 tokenAmount);
    event OwnershipTransferred(address indexed from, address indexed to);
    event SwapFeeSet(uint16 bps, address recipient);
    event FeeExemptSet(address indexed account, bool exempt);
    event Swapped(address indexed user, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 fee, uint256 amountOut);

    modifier nonReentrant() {
        require(_lock == 1, "reentrant");
        _lock = 2;
        _;
        _lock = 1;
    }

    modifier beforeDeadline(uint256 deadline) {
        require(block.timestamp <= deadline, "expired");
        _;
    }

    constructor(address factory_, address v2Factory_, address wtrx_, address usdt_, address launchpad_, uint24 gradFee_) {
        factory = IV3Factory(factory_);
        v2Factory = IV2FactoryR(v2Factory_);
        wtrx = IWTRX(wtrx_);
        usdt = usdt_;
        launchpad = ILaunchpadRouter(launchpad_);
        gradFee = gradFee_;
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
    }

    /// @dev TRX arrives from WTRX unwraps and from the launchpad (curve sell proceeds, buy refunds).
    receive() external payable {
        require(msg.sender == address(wtrx) || msg.sender == address(launchpad), "no direct TRX");
    }

    // ------------------------------------------------------------ admin (routes only)
    /// @notice Route `token` through its V3 pool (kind 1, `fee`) or V2 pair (kind 2) against `hub` (WTRX or USDT).
    ///         kind 0 removes the route.
    function setRoute(address token, uint8 kind, uint24 fee, address hub) external {
        require(msg.sender == owner, "owner");
        require(token != address(wtrx) && token != address(0), "token");
        if (kind != 0) {
            require(hub == address(wtrx) || (hub == usdt && usdt != address(0) && token != usdt), "hub");
            require(_market(token, hub, kind, fee) != address(0), "no market");
        }
        routes[token] = Route(kind, kind == ROUTE_V3 ? fee : 0, kind == 0 ? address(0) : hub);
        emit RouteSet(token, kind, fee, hub);
    }

    /// @notice Platform fee on `swap` (Swap page), capped at 1%, and where it goes.
    function setSwapFee(uint16 bps, address recipient) external {
        require(msg.sender == owner, "owner");
        require(bps <= MAX_SWAP_FEE_BPS, "fee above 1%");
        require(bps == 0 || recipient != address(0), "recipient");
        swapFeeBps = bps;
        feeRecipient = recipient;
        emit SwapFeeSet(bps, recipient);
    }

    function setFeeExempt(address account, bool exempt) external {
        require(msg.sender == owner, "owner");
        feeExempt[account] = exempt;
        emit FeeExemptSet(account, exempt);
    }

    function transferOwnership(address n) external {
        require(msg.sender == owner, "owner");
        emit OwnershipTransferred(owner, n);
        owner = n;
    }

    // ------------------------------------------------------------ views
    /// @notice Can `coin` be paid with / received by this router? (TRX always; launch tokens once graduated.)
    function isRoutable(address coin) public view returns (bool) {
        if (coin == TRX || coin == address(wtrx)) return true;
        if (routes[coin].kind != 0) return true;
        return _graduatedHub(coin) != address(0);
    }

    /// @notice Spot estimate (after pool fees, before price impact on V3 hops) of `tokenOut` for `amountIn` of
    ///         `tokenIn` along the route `swap` would take. For UI amounts and keeper min-outs, never for safety.
    function quote(address tokenIn, address tokenOut, uint256 amountIn) public view returns (uint256 out) {
        address[] memory p = _path(_w(tokenIn), _w(tokenOut));
        out = amountIn;
        for (uint256 i = 0; i + 1 < p.length; i++) out = _spot(p[i], p[i + 1], out);
    }

    /// @notice Compatibility for older tooling: tokens out for `trxIn` TRX, and TRX out for `amountIn` of `token`.
    function quoteTrxToToken(address token, uint256 trxIn) external view returns (uint256) {
        return quote(TRX, token, trxIn);
    }

    function quoteTokenToTrx(address token, uint256 amountIn) external view returns (uint256) {
        return quote(token, TRX, amountIn);
    }

    /// @notice The hops `swap` takes from `tokenIn` to `tokenOut` (WTRX stands for TRX).
    function path(address tokenIn, address tokenOut) external view returns (address[] memory) {
        return _path(_w(tokenIn), _w(tokenOut));
    }

    // ------------------------------------------------------------ trading
    /// @notice Buy a Pandex `token` paying with `payCoin` (address(0) = TRX sent as value; otherwise approve this
    ///         router for `amountIn`). Before graduation the purchase goes into the bonding curve; after, through
    ///         the token's locked SunSwap pool. Tokens (and any curve refund) go to the caller.
    function buy(address token, address payCoin, uint256 amountIn, uint256 minTokensOut, uint256 deadline)
        external
        payable
        nonReentrant
        beforeDeadline(deadline)
        returns (uint256 tokensOut)
    {
        uint256 got = _take(payCoin, amountIn);
        (,,,, address creator,, bool migrated,) = launchpad.curves(token);
        require(creator != address(0), "unknown token");
        if (migrated) {
            tokensOut = _route(_w(payCoin), token, got, msg.sender);
        } else {
            address q = launchpad.quoteOf(token);
            if (q == TRX) {
                uint256 trxIn = _w(payCoin) == address(wtrx) ? got : _route(_w(payCoin), address(wtrx), got, address(this));
                _unwrapAll(trxIn);
                tokensOut = launchpad.buyFor{value: trxIn}(token, msg.sender, minTokensOut, deadline);
            } else {
                uint256 qIn = payCoin == q ? got : _route(_w(payCoin), q, got, address(this));
                _approve(q, address(launchpad), qIn);
                tokensOut = launchpad.buyForWithQuote(token, msg.sender, qIn, minTokensOut, deadline);
            }
        }
        require(tokensOut >= minTokensOut && tokensOut > 0, "slippage");
        emit RouterTrade(msg.sender, token, true, payCoin, got, tokensOut);
    }

    /// @notice Sell `amount` of a Pandex `token` and receive `outCoin` (address(0) = TRX). Before graduation no
    ///         approve is needed (sold to the curve for the caller); after graduation approve this router first.
    function sell(address token, uint256 amount, address outCoin, uint256 minOut, uint256 deadline)
        external
        nonReentrant
        beforeDeadline(deadline)
        returns (uint256 out)
    {
        (,,,, address creator,, bool migrated,) = launchpad.curves(token);
        require(creator != address(0), "unknown token");
        address from;
        uint256 got;
        if (migrated) {
            got = _pull(token, amount);
            from = token;
        } else {
            address q = launchpad.quoteOf(token);
            uint256 b = q == TRX ? address(this).balance : IERC20Min(q).balanceOf(address(this));
            launchpad.sellFor(token, msg.sender, amount, 0, deadline);
            got = (q == TRX ? address(this).balance : IERC20Min(q).balanceOf(address(this))) - b;
            if (q == TRX) { wtrx.deposit{value: got}(); from = address(wtrx); } else from = q;
        }
        out = from == _w(outCoin) ? got : _route(from, _w(outCoin), got, address(this));
        require(out >= minOut && out > 0, "slippage");
        _send(outCoin, msg.sender, out);
        emit RouterTrade(msg.sender, token, false, outCoin, out, amount);
    }

    /// @notice Plain swap between routable coins (address(0) = TRX). Used by the rewards vault and for graduated
    ///         tokens. Approve this router for `amountIn` unless paying TRX.
    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, address to, uint256 deadline)
        external
        payable
        nonReentrant
        beforeDeadline(deadline)
        returns (uint256 out)
    {
        require(to != address(0), "to");
        uint256 got = _take(tokenIn, amountIn);
        uint256 fee = feeExempt[msg.sender] ? 0 : (got * swapFeeBps) / 10_000;
        if (fee > 0) {
            _send(tokenIn, feeRecipient, fee); // the input coin as paid (TRX unwrapped)
            got -= fee;
        }
        out = _w(tokenIn) == _w(tokenOut) ? got : _route(_w(tokenIn), _w(tokenOut), got, address(this));
        require(out >= minOut && out > 0, "slippage");
        _send(tokenOut, to, out);
        emit Swapped(msg.sender, tokenIn, tokenOut, amountIn, fee, out);
    }

    /// @notice What `swap` would return for `amountIn` from this caller's point of view (fee included), spot estimate.
    function quoteSwap(address tokenIn, address tokenOut, uint256 amountIn, address user) external view returns (uint256 out, uint256 fee) {
        fee = feeExempt[user] ? 0 : (amountIn * swapFeeBps) / 10_000;
        out = quote(tokenIn, tokenOut, amountIn - fee);
    }

    // ------------------------------------------------------------ path finding
    function _w(address coin) internal view returns (address) {
        return coin == TRX ? address(wtrx) : coin;
    }

    /// @dev Hub of a graduated launch token (its pool is TOKEN/hub at gradFee), or address(0).
    function _graduatedHub(address token) internal view returns (address) {
        if (token == address(0) || token == address(wtrx) || token == usdt) return address(0);
        try launchpad.curves(token) returns (uint128, uint128, uint128, uint128, address creator, bool, bool migrated, bytes32) {
            if (creator == address(0) || !migrated) return address(0);
        } catch {
            return address(0);
        }
        address q = launchpad.quoteOf(token);
        return q == TRX ? address(wtrx) : q;
    }

    /// @dev The chain coin -> ... -> WTRX (at most 4 coins: meme -> pair coin -> USDT -> WTRX).
    function _toWtrx(address a) internal view returns (address[] memory p) {
        p = new address[](4);
        uint256 n;
        p[n++] = a;
        while (a != address(wtrx)) {
            Route memory r = routes[a];
            address next = r.kind != 0 ? r.hub : _graduatedHub(a);
            require(next != address(0) && n < 4, "no route");
            a = next;
            p[n++] = a;
        }
        assembly { mstore(p, n) }
    }

    /// @dev Shortest path through the two coins' chains to WTRX: up from `a` to the first coin shared with `b`'s
    ///      chain, then down to `b`.
    function _path(address a, address b) internal view returns (address[] memory p) {
        address[] memory pa = _toWtrx(a);
        address[] memory pb = _toWtrx(b);
        for (uint256 i = 0; i < pa.length; i++) {
            for (uint256 j = 0; j < pb.length; j++) {
                if (pa[i] != pb[j]) continue;
                p = new address[](i + j + 1);
                for (uint256 k = 0; k <= i; k++) p[k] = pa[k];
                for (uint256 k = 0; k < j; k++) p[i + 1 + k] = pb[j - 1 - k];
                return p;
            }
        }
        revert("no route");
    }

    /// @dev The pool or pair for one hop x <-> y, and its kind (one of the two is the other's hub).
    function _hop(address x, address y) internal view returns (address market, uint8 kind, uint24 fee) {
        Route memory r = routes[x];
        if (r.kind != 0 && r.hub == y) return (_market(x, y, r.kind, r.fee), r.kind, r.fee);
        r = routes[y];
        if (r.kind != 0 && r.hub == x) return (_market(y, x, r.kind, r.fee), r.kind, r.fee);
        if (_graduatedHub(x) == y) return (factory.getPool(x, y, gradFee), ROUTE_V3, gradFee);
        if (_graduatedHub(y) == x) return (factory.getPool(y, x, gradFee), ROUTE_V3, gradFee);
        revert("no hop");
    }

    function _market(address token, address hub, uint8 kind, uint24 fee) internal view returns (address) {
        if (kind == ROUTE_V3) return factory.getPool(token, hub, fee);
        if (kind == ROUTE_V2 && address(v2Factory) != address(0)) return v2Factory.getPair(token, hub);
        return address(0);
    }

    // ------------------------------------------------------------ execution
    /// @dev Swap `amountIn` of `a` (held here) to `b` along the path; the result goes to `to`. Returns amount out.
    function _route(address a, address b, uint256 amountIn, address to) internal returns (uint256 out) {
        address[] memory p = _path(a, b);
        out = amountIn;
        for (uint256 i = 0; i + 1 < p.length; i++) {
            out = _swapHop(p[i], p[i + 1], out, i + 2 == p.length ? to : address(this));
        }
    }

    function _swapHop(address tIn, address tOut, uint256 amountIn, address to) internal returns (uint256 out) {
        (address market, uint8 kind, ) = _hop(tIn, tOut);
        require(market != address(0), "no market");
        uint256 b0 = IERC20Min(tOut).balanceOf(to);
        if (kind == ROUTE_V2) {
            (uint112 r0, uint112 r1, ) = IV2PairR(market).getReserves();
            bool inIs0 = IV2PairR(market).token0() == tIn;
            uint256 want = _v2Out(amountIn, inIs0 ? r0 : r1, inIs0 ? r1 : r0);
            require(want > 0, "no liquidity");
            _transfer(tIn, market, amountIn);
            IV2PairR(market).swap(inIs0 ? 0 : want, inIs0 ? want : 0, to, "");
        } else {
            bool zeroForOne = IV3Pool(market).token0() == tIn;
            uint256 inBefore = IERC20Min(tIn).balanceOf(address(this));
            _activePool = market;
            _activeIn = tIn;
            IV3Pool(market).swap(to, zeroForOne, int256(amountIn), zeroForOne ? MIN_SQRT + 1 : MAX_SQRT - 1, "");
            _activePool = address(0);
            require(inBefore - IERC20Min(tIn).balanceOf(address(this)) == amountIn, "not enough liquidity");
        }
        out = IERC20Min(tOut).balanceOf(to) - b0;
        require(out > 0, "no output");
    }

    function _spot(address tIn, address tOut, uint256 amountIn) internal view returns (uint256) {
        (address market, uint8 kind, uint24 fee) = _hop(tIn, tOut);
        if (market == address(0) || amountIn == 0) return 0;
        if (kind == ROUTE_V2) {
            (uint112 r0, uint112 r1, ) = IV2PairR(market).getReserves();
            bool inIs0 = IV2PairR(market).token0() == tIn;
            return _v2Out(amountIn, inIs0 ? r0 : r1, inIs0 ? r1 : r0);
        }
        (uint160 sqrtP,,,,,,) = IV3Pool(market).slot0();
        uint256 net = (amountIn * (1_000_000 - fee)) / 1_000_000;
        uint256 s = uint256(sqrtP);
        // price = token1/token0 = s^2 / 2^192, in two steps to avoid overflow
        if (IV3Pool(market).token0() == tIn) return (((net * s) >> 96) * s) >> 96;
        return (((net << 96) / s) << 96) / s;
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
        _transfer(_activeIn, msg.sender, owed);
    }

    // ------------------------------------------------------------ money in / out
    /// @dev Take the caller's payment: TRX (wrapped here) or a token pulled with allowance. Returns WTRX/token held.
    function _take(address coin, uint256 amountIn) internal returns (uint256 got) {
        if (coin == TRX) {
            require(msg.value > 0 && (amountIn == 0 || amountIn == msg.value), "value");
            wtrx.deposit{value: msg.value}();
            return msg.value;
        }
        require(msg.value == 0, "no TRX with tokens");
        return _pull(coin, amountIn);
    }

    function _pull(address t, uint256 amount) internal returns (uint256 got) {
        uint256 b0 = IERC20Min(t).balanceOf(address(this));
        _call(t, abi.encodeWithSelector(0x23b872dd, msg.sender, address(this), amount)); // transferFrom
        got = IERC20Min(t).balanceOf(address(this)) - b0;
        require(got > 0, "pull");
    }

    function _send(address coin, address to, uint256 amount) internal {
        if (coin == TRX) {
            _unwrapAll(amount);
            (bool ok,) = payable(to).call{value: amount}("");
            require(ok, "send TRX");
        } else {
            _transfer(coin, to, amount);
        }
    }

    function _unwrapAll(uint256 amount) internal {
        if (amount > 0) wtrx.withdraw(amount);
    }

    function _transfer(address t, address to, uint256 amount) internal {
        uint256 b0 = IERC20Min(t).balanceOf(to);
        _call(t, abi.encodeWithSelector(IERC20Min.transfer.selector, to, amount));
        require(IERC20Min(t).balanceOf(to) >= b0 + amount, "transfer");
    }

    function _approve(address t, address spender, uint256 amount) internal {
        _call(t, abi.encodeWithSelector(0x095ea7b3, spender, amount));
    }

    /// @dev Low-level token call that tolerates TRC-20s returning nothing or false (USDT on TRON).
    function _call(address t, bytes memory data) internal {
        (bool ok,) = t.call(data);
        require(ok, "token call");
    }
}
