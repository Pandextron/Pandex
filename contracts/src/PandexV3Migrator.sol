// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {IPandexMigrator} from "./IPandexMigrator.sol";
import {IV3Factory, IV3Pool, IWTRX, IERC20Min} from "./interfaces/IV3.sol";

interface ILaunchpadCreatorPot {
    function addCreatorFees(address token) external payable;
    function refundBurn(address token) external payable;
}
import {PandexMath} from "./lib/PandexMath.sol";

/// @title PandexV3Migrator
/// @notice Graduates a completed Pandex curve into a SunSwap V3 (Uniswap V3 fork) 1% pool and LOCKS the
///         liquidity forever: this contract is the permanent owner of every full-range position and has
///         no function that removes liquidity. Swap fees can be collected by anyone:
///           - TRX side (WTRX): 50% treasury, 50% into the token's creator pot on the launchpad (then routed by the
///             token's fee settings: wallets / holder rewards)
///           - token side: burned
/// @dev No owner, no admin, no upgrade. Only the launchpad can call migrate().
contract PandexV3Migrator is IPandexMigrator {
    using PandexMath for uint256;

    uint24 public constant FEE_TIER = 10_000; // 1%
    int24 public constant TICK_LOWER = -887_200; // full range for tick spacing 200
    int24 public constant TICK_UPPER = 887_200;
    uint160 internal constant SQRT_LOWER = 4_310_618_291; // sqrt(1.0001^-887200) * 2^96
    uint160 internal constant SQRT_UPPER = 1_456_195_216_270_955_103_182_949_462_556_801_019_286_893_565_306;
    uint256 internal constant Q96 = 2 ** 96;
    /// @dev Each buyback may move the price at most ~3%: sqrt(1.03) ~= 1.01489.
    uint256 internal constant BUYBACK_SQRT_NUM = 10_149;
    uint256 internal constant BUYBACK_SQRT_DEN = 10_000;
    uint160 internal constant MIN_SQRT = 4295128740;
    uint160 internal constant MAX_SQRT = 1461446703485210103287273052203988822378723970341;
    address public constant BURN_ADDRESS = 0x000000000000000000000000000000000000dEaD;

    address public immutable launchpad;
    IV3Factory public immutable factory;
    IWTRX public immutable wtrx;
    address public immutable treasury;

    struct Position {
        address pool;
        address creator;
        uint128 liquidity;
    }

    mapping(address => Position) public positions; // token => locked position
    mapping(address => uint256) public owed; // TRX that could not be pushed
    address private _activePool; // pool allowed to call back during migrate()
    uint256 private _lock = 1;

    event Graduated(address indexed token, address indexed pool, uint128 liquidity, uint256 trxUsed, uint256 tokensUsed);
    event PriceAligned(address indexed token, address indexed pool, uint160 fromSqrtPrice, uint160 toSqrtPrice);
    event FeesCollected(address indexed token, uint256 trxFees, uint256 tokenFeesBurned);
    event FeePaid(address indexed token, address indexed to, uint256 amount);

    modifier nonReentrant() {
        require(_lock == 1, "reentrant");
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address launchpad_, address factory_, address wtrx_, address treasury_) {
        require(launchpad_ != address(0) && factory_ != address(0) && wtrx_ != address(0) && treasury_ != address(0), "zero");
        launchpad = launchpad_;
        factory = IV3Factory(factory_);
        wtrx = IWTRX(wtrx_);
        treasury = treasury_;
    }

    receive() external payable {
        require(msg.sender == address(wtrx), "only wtrx");
    }

    /// @notice Anyone can pre-create the pool to split the heavy pool deployment from graduation
    ///         (TRON caps CPU time per transaction). Harmless: the price is set only at graduation.
    function createPool(address token) external returns (address pool) {
        pool = factory.getPool(token, address(wtrx), FEE_TIER);
        if (pool == address(0)) pool = factory.createPool(token, address(wtrx), FEE_TIER);
    }

    /// @inheritdoc IPandexMigrator
    function migrate(address token, address creator, uint256 tokenAmount) external payable nonReentrant returns (address pool) {
        require(msg.sender == launchpad, "only launchpad");
        require(positions[token].pool == address(0), "migrated");
        wtrx.deposit{value: msg.value}();

        pool = factory.getPool(token, address(wtrx), FEE_TIER);
        if (pool == address(0)) pool = factory.createPool(token, address(wtrx), FEE_TIER);
        _activePool = pool;

        bool tokenIs0 = IV3Pool(pool).token0() == token;
        uint256 amount0 = tokenIs0 ? tokenAmount : msg.value;
        uint256 amount1 = tokenIs0 ? msg.value : tokenAmount;
        uint160 target = uint160(PandexMath.sqrt(amount1.mulDiv(1 << 192, amount0)));

        (uint160 current,,,,,,) = IV3Pool(pool).slot0();
        if (current == 0) {
            IV3Pool(pool).initialize(target);
        } else if (current != target) {
            // Someone initialized the pool early at another price. Pandex tokens cannot be sent to contracts
            // before graduation, so the pool holds no token liquidity: a swap to the target price is (near) free.
            _alignPrice(pool, tokenIs0, current, target);
            emit PriceAligned(token, pool, current, target);
        }

        (uint160 sqrtP,,,,,,) = IV3Pool(pool).slot0();
        uint256 bal0 = tokenIs0 ? IERC20Min(token).balanceOf(address(this)) : wtrx.balanceOf(address(this));
        uint256 bal1 = tokenIs0 ? wtrx.balanceOf(address(this)) : IERC20Min(token).balanceOf(address(this));
        uint128 liquidity = _liquidityForAmounts(sqrtP, bal0, bal1);
        require(liquidity > 0, "no liquidity");

        (uint256 used0, uint256 used1) = IV3Pool(pool).mint(address(this), TICK_LOWER, TICK_UPPER, liquidity, abi.encode(token));
        _activePool = address(0);
        positions[token] = Position({pool: pool, creator: creator, liquidity: liquidity});

        // Dust: leftover tokens are burned, leftover WTRX goes to the treasury.
        uint256 tokenLeft = IERC20Min(token).balanceOf(address(this));
        if (tokenLeft > 0) require(IERC20Min(token).transfer(BURN_ADDRESS, tokenLeft), "burn dust");
        uint256 wLeft = wtrx.balanceOf(address(this));
        if (wLeft > 0) require(wtrx.transfer(treasury, wLeft), "dust");

        emit Graduated(token, pool, liquidity, tokenIs0 ? used1 : used0, tokenIs0 ? used0 : used1);
    }

    /// @notice Collect swap fees of a graduated token's locked position. Callable by anyone.
    function collectFees(address token) external nonReentrant returns (uint256 trxFees, uint256 tokenFees) {
        Position memory p = positions[token];
        require(p.pool != address(0), "not graduated");
        IV3Pool(p.pool).burn(TICK_LOWER, TICK_UPPER, 0); // poke: update fees owed (removes no liquidity)
        (uint128 c0, uint128 c1) = IV3Pool(p.pool).collect(address(this), TICK_LOWER, TICK_UPPER, type(uint128).max, type(uint128).max);
        bool tokenIs0 = IV3Pool(p.pool).token0() == token;
        tokenFees = tokenIs0 ? c0 : c1;
        trxFees = tokenIs0 ? c1 : c0;

        if (tokenFees > 0) require(IERC20Min(token).transfer(BURN_ADDRESS, tokenFees), "burn fees");
        if (trxFees > 0) {
            wtrx.withdraw(trxFees);
            uint256 toTreasury = trxFees / 2;
            _payOrOwe(token, treasury, toTreasury);
            ILaunchpadCreatorPot(launchpad).addCreatorFees{value: trxFees - toTreasury}(token);
        }
        emit FeesCollected(token, trxFees, tokenFees);
    }

    /// @notice Launchpad sends a graduated token's burn vault: buy the token in its locked pool and burn it.
    ///         The price may move at most ~3% per call; unspent TRX goes back to the launchpad's burn vault.
    function buyback(address token) external payable nonReentrant returns (uint256 spent, uint256 burned) {
        require(msg.sender == launchpad, "only launchpad");
        Position memory p = positions[token];
        require(p.pool != address(0), "not graduated");
        uint256 wBefore = wtrx.balanceOf(address(this));
        uint256 tBefore = IERC20Min(token).balanceOf(address(this));
        wtrx.deposit{value: msg.value}();

        bool tokenIs0 = IV3Pool(p.pool).token0() == token;
        bool zeroForOne = !tokenIs0; // paying WTRX
        (uint160 sqrtP,,,,,,) = IV3Pool(p.pool).slot0();
        uint256 lim = zeroForOne
            ? (uint256(sqrtP) * BUYBACK_SQRT_DEN) / BUYBACK_SQRT_NUM
            : (uint256(sqrtP) * BUYBACK_SQRT_NUM) / BUYBACK_SQRT_DEN;
        if (lim <= MIN_SQRT) lim = MIN_SQRT + 1;
        if (lim >= MAX_SQRT) lim = MAX_SQRT - 1;

        _activePool = p.pool;
        IV3Pool(p.pool).swap(address(this), zeroForOne, int256(msg.value), uint160(lim), abi.encode(token));
        _activePool = address(0);

        burned = IERC20Min(token).balanceOf(address(this)) - tBefore;
        if (burned > 0) require(IERC20Min(token).transfer(BURN_ADDRESS, burned), "burn");
        uint256 left = wtrx.balanceOf(address(this)) - wBefore;
        spent = msg.value - left;
        if (left > 0) {
            wtrx.withdraw(left);
            ILaunchpadCreatorPot(launchpad).refundBurn{value: left}(token);
        }
    }

    function withdraw() external nonReentrant {
        uint256 amt = owed[msg.sender];
        require(amt > 0, "nothing");
        owed[msg.sender] = 0;
        (bool ok,) = payable(msg.sender).call{value: amt}("");
        require(ok, "send");
    }

    // ---------------------------------------------------------------- V3 callbacks
    function uniswapV3MintCallback(uint256 amount0Owed, uint256 amount1Owed, bytes calldata data) external {
        require(msg.sender == _activePool && _activePool != address(0), "callback");
        address token = abi.decode(data, (address));
        _payPool(token, amount0Owed, amount1Owed);
    }

    function uniswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data) external {
        require(msg.sender == _activePool && _activePool != address(0), "callback");
        address token = abi.decode(data, (address));
        _payPool(token, amount0Delta > 0 ? uint256(amount0Delta) : 0, amount1Delta > 0 ? uint256(amount1Delta) : 0);
    }

    // SunSwap V3 may name its callbacks after the fork; accept both spellings.
    function sunswapV3MintCallback(uint256 a0, uint256 a1, bytes calldata data) external {
        require(msg.sender == _activePool && _activePool != address(0), "callback");
        _payPool(abi.decode(data, (address)), a0, a1);
    }

    function sunswapV3SwapCallback(int256 d0, int256 d1, bytes calldata data) external {
        require(msg.sender == _activePool && _activePool != address(0), "callback");
        _payPool(abi.decode(data, (address)), d0 > 0 ? uint256(d0) : 0, d1 > 0 ? uint256(d1) : 0);
    }

    // ---------------------------------------------------------------- internals
    function _payPool(address token, uint256 owed0, uint256 owed1) internal {
        address pool = _activePool;
        address t0 = IV3Pool(pool).token0();
        if (owed0 > 0) require(IERC20Min(t0).transfer(pool, owed0), "pay0");
        if (owed1 > 0) require(IERC20Min(t0 == token ? address(wtrx) : token).transfer(pool, owed1), "pay1");
    }

    /// @dev Move an (empty) pool's price to `target` by swapping. Pays at most what the migrator holds.
    function _alignPrice(address pool, bool tokenIs0, uint160 current, uint160 target) internal {
        bool zeroForOne = target < current; // moving the price down = selling token0
        address t0 = IV3Pool(pool).token0();
        address t1 = IV3Pool(pool).token1();
        uint256 available = IERC20Min(zeroForOne ? t0 : t1).balanceOf(address(this));
        require(available > 0 && available <= uint256(type(int256).max), "nothing to align");
        IV3Pool(pool).swap(address(this), zeroForOne, int256(available), target, abi.encode(tokenIs0 ? t0 : t1));
    }

    function _liquidityForAmounts(uint160 sqrtP, uint256 amount0, uint256 amount1) internal pure returns (uint128) {
        require(sqrtP > SQRT_LOWER && sqrtP < SQRT_UPPER, "price range");
        // L0 = amount0 * sqrtP * sqrtB / (sqrtB - sqrtP) / Q96 ; L1 = amount1 * Q96 / (sqrtP - sqrtA)
        uint256 l0 = amount0.mulDiv(uint256(sqrtP).mulDiv(SQRT_UPPER, Q96), SQRT_UPPER - sqrtP);
        uint256 l1 = amount1.mulDiv(Q96, sqrtP - SQRT_LOWER);
        uint256 l = l0 < l1 ? l0 : l1;
        l = l - l / 100_000; // 0.001% margin for the pool's own rounding
        require(l <= type(uint128).max, "liquidity overflow");
        return uint128(l);
    }

    function _payOrOwe(address token, address to, uint256 amount) internal {
        if (amount == 0) return;
        (bool ok,) = payable(to).call{value: amount, gas: 50_000}("");
        if (!ok) owed[to] += amount;
        emit FeePaid(token, to, amount);
    }
}
