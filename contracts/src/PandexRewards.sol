// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {IV3Factory, IV3Pool, IWTRX, IERC20Min} from "./interfaces/IV3.sol";
import {PandexRewardToken} from "./PandexRewardToken.sol";

/// @title PandexRewards
/// @notice Holds the holder-reward share of creator fees for tokens whose rewards are paid in a token other than
///         TRX, converts TRX -> reward token through the SunSwap V3 pool, and pays it into the token contract,
///         where holders claim it.
/// @dev Powers: owner manages the reward-token allowlist (affects only NEW launches) and the keeper address.
///      The keeper only triggers conversions (with a min-out); converted funds can only go to the token contract.
///      Nobody can withdraw pots.
contract PandexRewards {
    IV3Factory public immutable factory;
    IWTRX public immutable wtrx;
    uint160 internal constant MIN_SQRT = 4295128740;
    uint160 internal constant MAX_SQRT = 1461446703485210103287273052203988822378723970341;

    address public owner;
    address public keeper;
    address public launchpad; // set once

    /// @notice reward token => SunSwap V3 fee tier of its <token>/WTRX pool (0 = not allowed)
    mapping(address => uint24) public rewardPoolFee;
    mapping(address => uint256) public pot; // launched token => TRX waiting for conversion

    struct PayoutTerms {
        uint128 minPayout; // smallest automatic payout, in reward-token units (0 = automatic payouts off)
        uint128 fee;       // flat fee per automatic payout, paid to whoever runs it
    }
    /// @notice reward token (address(0) = TRX) => automatic payout terms. Fee is capped at 10% of minPayout
    ///         here and again in the token contract.
    mapping(address => PayoutTerms) public payoutTerms;

    address private _activePool;
    address private _activeOut;
    uint256 private _lock = 1;

    event RewardTokenAllowed(address indexed rewardToken, uint24 fee);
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

    constructor(address factory_, address wtrx_, address keeper_) {
        factory = IV3Factory(factory_);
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

    /// @notice Allow a reward token for new launches. Requires an existing <token>/WTRX V3 pool at `fee`.
    function allowRewardToken(address rewardToken, uint24 fee) external onlyOwner {
        if (fee != 0) require(factory.getPool(rewardToken, address(wtrx), fee) != address(0), "no pool");
        rewardPoolFee[rewardToken] = fee;
        emit RewardTokenAllowed(rewardToken, fee);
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

    /// @notice TRX (address(0)) is always allowed; other tokens need an allowlisted pool.
    function isAllowed(address rewardToken) external view returns (bool) {
        return rewardToken == address(0) || rewardPoolFee[rewardToken] != 0;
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
        uint24 fee = rewardPoolFee[rt];
        require(fee != 0, "reward token not allowed");
        pot[token] = 0;

        wtrx.deposit{value: amount}();
        address pool = factory.getPool(rt, address(wtrx), fee);
        bool zeroForOne = IV3Pool(pool).token0() == address(wtrx); // selling WTRX
        uint256 before = IERC20Min(rt).balanceOf(token);
        _activePool = pool;
        _activeOut = rt;
        IV3Pool(pool).swap(token, zeroForOne, int256(amount), zeroForOne ? MIN_SQRT : MAX_SQRT, "");
        _activePool = address(0);
        out = IERC20Min(rt).balanceOf(token) - before;
        require(out >= minOut && out > 0, "slippage");
        // Any WTRX not consumed (price limit hit) goes back into the pot.
        uint256 leftover = wtrx.balanceOf(address(this));
        if (leftover > 0) {
            wtrx.withdraw(leftover);
            pot[token] += leftover;
        }
        PandexRewardToken(payable(token)).notifyRewards(out);
        emit Converted(token, amount - leftover, out);
    }

    function uniswapV3SwapCallback(int256 d0, int256 d1, bytes calldata) external {
        require(msg.sender == _activePool && _activePool != address(0), "callback");
        uint256 owed = d0 > 0 ? uint256(d0) : uint256(d1);
        require(wtrx.transfer(msg.sender, owed), "pay");
    }
}
