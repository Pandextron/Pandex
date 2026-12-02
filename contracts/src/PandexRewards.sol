// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {IV3Factory, IV3Pool, IWTRX, IERC20Min} from "./interfaces/IV3.sol";
import {PandexRewardToken} from "./PandexRewardToken.sol";

interface IV2Factory {
    function getPair(address tokenA, address tokenB) external view returns (address);
}

interface IV2Pair {
    function token0() external view returns (address);
    function getReserves() external view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast);
    function swap(uint256 amount0Out, uint256 amount1Out, address to, bytes calldata data) external;
}

/// @title PandexRewards
/// @notice Holds the holder-reward share of creator fees for tokens whose rewards are paid in a token other than
///         TRX, converts TRX -> reward token through SunSwap (a V2 pair or a V3 pool, whichever the reward token
///         was allowlisted with), and pays it into the token contract, where holders claim it.
/// @dev Powers: owner manages the reward-token allowlist (affects which tokens new launches may pick, and the route
///      used for conversions) and the keeper address. The keeper only triggers conversions (with a min-out);
///      converted funds can only go to the token contract. Nobody can withdraw pots.
contract PandexRewards {
    IV3Factory public immutable factory;   // SunSwap V3 factory
    IV2Factory public immutable v2Factory; // SunSwap V2 factory (address(0) = V2 routes disabled)
    IWTRX public immutable wtrx;
    uint160 internal constant MIN_SQRT = 4295128740;
    uint160 internal constant MAX_SQRT = 1461446703485210103287273052203988822378723970341;
    uint8 public constant ROUTE_NONE = 0;
    uint8 public constant ROUTE_V3 = 1;
    uint8 public constant ROUTE_V2 = 2;

    address public owner;
    address public keeper;
    address public launchpad; // set once

    struct Route {
        uint8 kind;  // ROUTE_V3 or ROUTE_V2 (0 = not allowed)
        uint24 fee;  // V3 fee tier; unused for V2
    }
    /// @notice reward token => how its <token>/WTRX market is reached
    mapping(address => Route) public routes;
    mapping(address => uint256) public pot; // launched token => TRX waiting for conversion

    struct PayoutTerms {
        uint128 minPayout; // smallest automatic payout, in reward-token units (0 = automatic payouts off)
        uint128 fee;       // flat fee per automatic payout, paid to whoever runs it
    }
    /// @notice reward token (address(0) = TRX) => automatic payout terms. Fee is capped at 10% of minPayout
    ///         here and again in the token contract.
    mapping(address => PayoutTerms) public payoutTerms;

    address private _activePool;
    uint256 private _lock = 1;

    event RewardTokenAllowed(address indexed rewardToken, uint8 kind, uint24 fee);
    event Deposited(address indexed token, uint256 trx);
    event Converted(address indexed token, uint256 trxIn, uint256 rewardOut);
    event KeeperSet(address keeper);
    event PayoutTermsSet(address indexed rewardToken, uint128 minPayout, uint128 fee);
    event LaunchpadSet(address launchpad);
    event OwnershipTransferred(address indexed from, address indexed to);

    modifier nonReentrant() {
        require(_lock == 1, "reentrant");
        _lock = 2;
        _;
        _lock = 1;
    }

    modifier onlyOwner() {
        require(msg.sender == owner, "owner");
        _;
    }

    constructor(address factory_, address v2Factory_, address wtrx_, address keeper_) {
        factory = IV3Factory(factory_);
        v2Factory = IV2Factory(v2Factory_);
        wtrx = IWTRX(wtrx_);
        keeper = keeper_;
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
    }

    receive() external payable {
        require(msg.sender == address(wtrx), "only wtrx");
    }

    // ------------------------------------------------------------ admin (no access to funds)
    function setLaunchpad(address l) external onlyOwner {
        require(launchpad == address(0) && l != address(0), "launchpad locked");
        launchpad = l;
        emit LaunchpadSet(l);
    }

    /// @notice Allow a reward token routed through its SunSwap V3 <token>/WTRX pool at `fee` (0 = disallow).
    function allowRewardToken(address rewardToken, uint24 fee) external onlyOwner {
        if (fee != 0) require(factory.getPool(rewardToken, address(wtrx), fee) != address(0), "no pool");
        routes[rewardToken] = Route(fee == 0 ? ROUTE_NONE : ROUTE_V3, fee);
        emit RewardTokenAllowed(rewardToken, fee == 0 ? ROUTE_NONE : ROUTE_V3, fee);
    }

    /// @notice Allow a reward token routed through its SunSwap V2 <token>/WTRX pair (where most TRON memecoin
    ///         liquidity lives). Only standard tokens: no transfer tax, no rebasing.
    function allowRewardTokenV2(address rewardToken) external onlyOwner {
        require(address(v2Factory) != address(0), "v2 disabled");
        require(v2Factory.getPair(rewardToken, address(wtrx)) != address(0), "no pair");
        routes[rewardToken] = Route(ROUTE_V2, 0);
        emit RewardTokenAllowed(rewardToken, ROUTE_V2, 0);
    }

    function setPayoutTerms(address rewardToken, uint128 minPayout, uint128 fee) external onlyOwner {
        require(uint256(fee) * 10 <= minPayout, "fee above 10%");
        payoutTerms[rewardToken] = PayoutTerms(minPayout, fee);
        emit PayoutTermsSet(rewardToken, minPayout, fee);
    }

    function setKeeper(address k) external onlyOwner {
        keeper = k;
        emit KeeperSet(k);
    }

    function transferOwnership(address n) external onlyOwner {
        emit OwnershipTransferred(owner, n);
        owner = n;
    }

    // ------------------------------------------------------------ views
    /// @notice TRX (address(0)) is always allowed; other tokens need an allowlisted route.
    function isAllowed(address rewardToken) external view returns (bool) {
        return rewardToken == address(0) || routes[rewardToken].kind != ROUTE_NONE;
    }

    /// @notice Kept for older tooling: the V3 fee tier of an allowlisted V3 route (0 otherwise).
    function rewardPoolFee(address rewardToken) external view returns (uint24) {
        Route memory r = routes[rewardToken];
        return r.kind == ROUTE_V3 ? r.fee : 0;
    }

    /// @notice Spot estimate of reward tokens for `trxIn` (after the pool fee, before price impact for V3).
    ///         The keeper sets min-out from this, so a manipulated pool makes the conversion revert instead.
    function quote(address rewardToken, uint256 trxIn) public view returns (uint256) {
        Route memory r = routes[rewardToken];
        if (r.kind == ROUTE_V2) {
            (uint256 rIn, uint256 rOut, ) = _v2Reserves(rewardToken);
            return _v2Out(trxIn, rIn, rOut);
        }
        if (r.kind == ROUTE_V3) {
            address pool = factory.getPool(rewardToken, address(wtrx), r.fee);
            (uint160 sqrtP,,,,,,) = IV3Pool(pool).slot0();
            uint256 net = (trxIn * (1_000_000 - r.fee)) / 1_000_000;
            uint256 p = uint256(sqrtP);
            // price = token1/token0 = p^2 / 2^192, computed in two steps to avoid overflow
            if (IV3Pool(pool).token0() == address(wtrx)) return (((net * p) >> 96) * p) >> 96;
            return (((net << 96) / p) << 96) / p;
        }
        return 0;
    }

    // ------------------------------------------------------------ flow
    function deposit(address token) external payable {
        require(msg.sender == launchpad, "launchpad");
        pot[token] += msg.value;
        emit Deposited(token, msg.value);
    }

    /// @notice Swap a token's TRX pot into its reward token and pay it into the token contract for holders to claim.
    /// @param minOut minimum reward tokens out (keeper computes from a quote; protects against sandwiching)
    function convert(address token, uint256 minOut) external nonReentrant returns (uint256 out) {
        require(msg.sender == keeper || msg.sender == owner, "keeper");
        uint256 amount = pot[token];
        require(amount > 0, "empty");
        address rt = PandexRewardToken(payable(token)).rewardToken();
        Route memory r = routes[rt];
        require(r.kind != ROUTE_NONE, "reward token not allowed");
        pot[token] = 0;

        wtrx.deposit{value: amount}();
        uint256 before = IERC20Min(rt).balanceOf(token);
        uint256 spent = amount;
        if (r.kind == ROUTE_V2) {
            (uint256 rIn, uint256 rOut, address pair) = _v2Reserves(rt);
            uint256 want = _v2Out(amount, rIn, rOut);
            require(want > 0, "no liquidity");
            require(wtrx.transfer(pair, amount), "pay pair");
            bool wtrxIs0 = IV2Pair(pair).token0() == address(wtrx);
            IV2Pair(pair).swap(wtrxIs0 ? 0 : want, wtrxIs0 ? want : 0, token, "");
        } else {
            address pool = factory.getPool(rt, address(wtrx), r.fee);
            bool zeroForOne = IV3Pool(pool).token0() == address(wtrx); // selling WTRX
            _activePool = pool;
            IV3Pool(pool).swap(token, zeroForOne, int256(amount), zeroForOne ? MIN_SQRT : MAX_SQRT, "");
            _activePool = address(0);
            // Any WTRX not consumed (price limit hit) goes back into the pot.
            uint256 leftover = wtrx.balanceOf(address(this));
            if (leftover > 0) {
                wtrx.withdraw(leftover);
                pot[token] += leftover;
                spent -= leftover;
            }
        }
        out = IERC20Min(rt).balanceOf(token) - before;
        require(out >= minOut && out > 0, "slippage");
        PandexRewardToken(payable(token)).notifyRewards(out);
        emit Converted(token, spent, out);
    }

    function uniswapV3SwapCallback(int256 d0, int256 d1, bytes calldata) external {
        _payPool(d0, d1);
    }

    // SunSwap V3 may name its callback after the fork; accept both spellings.
    function sunswapV3SwapCallback(int256 d0, int256 d1, bytes calldata) external {
        _payPool(d0, d1);
    }

    function _payPool(int256 d0, int256 d1) internal {
        require(msg.sender == _activePool && _activePool != address(0), "callback");
        uint256 owed = d0 > 0 ? uint256(d0) : uint256(d1);
        require(wtrx.transfer(msg.sender, owed), "pay");
    }

    /// @dev Reserves of the <rewardToken>/WTRX V2 pair as (WTRX in, reward out, pair).
    function _v2Reserves(address rewardToken) internal view returns (uint256 rIn, uint256 rOut, address pair) {
        pair = v2Factory.getPair(rewardToken, address(wtrx));
        require(pair != address(0), "no pair");
        (uint112 r0, uint112 r1, ) = IV2Pair(pair).getReserves();
        (rIn, rOut) = IV2Pair(pair).token0() == address(wtrx) ? (uint256(r0), uint256(r1)) : (uint256(r1), uint256(r0));
    }

    /// @dev Uniswap V2 formula with the 0.3% pool fee (SunSwap V2 uses the same).
    function _v2Out(uint256 amountIn, uint256 rIn, uint256 rOut) internal pure returns (uint256) {
        if (amountIn == 0 || rIn == 0 || rOut == 0) return 0;
        uint256 inWithFee = amountIn * 997;
        return (inWithFee * rOut) / (rIn * 1000 + inWithFee);
    }
}
