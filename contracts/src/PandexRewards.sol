// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {PandexRewardToken} from "./PandexRewardToken.sol";

interface IRouterSwap {
    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, address to, uint256 deadline)
        external
        payable
        returns (uint256);
    function quote(address tokenIn, address tokenOut, uint256 amountIn) external view returns (uint256);
    function isRoutable(address coin) external view returns (bool);
}

interface ILaunchpadQuote {
    function quoteOf(address token) external view returns (address);
}

interface IERC20V {
    function balanceOf(address) external view returns (uint256);
}

/// @title PandexRewards
/// @notice Holds the holder-reward share of creator fees when holders are paid in a coin other than the one the
///         fees arrive in (TRX for TRX curves, the pair coin for paired curves), converts it through the
///         PandexRouter (any route: e.g. USDT -> TRX -> SUN) and pays it into the token contract, where holders
///         claim it or receive automatic payouts.
/// @dev Powers: owner manages the reward-coin allowlist, payout terms and the keeper. The keeper only triggers
///      conversions (with a min-out); converted funds can only go to the token contract. Nobody can withdraw pots.
contract PandexRewards {
    address public owner;
    address public keeper;
    address public launchpad; // set once
    IRouterSwap public router; // set once

    /// @notice reward coin => allowed for new launches (TRX, address(0), is always allowed)
    mapping(address => bool) public allowed;
    /// @notice launched token => amount waiting for conversion, in the token's fee coin (TRX or its pair coin)
    mapping(address => uint256) public pot;

    struct PayoutTerms {
        uint128 minPayout; // smallest automatic payout, in reward-coin units (0 = automatic payouts off)
        uint128 fee;       // flat fee per automatic payout, paid to whoever runs it
    }
    /// @notice reward coin (address(0) = TRX) => automatic payout terms. Fee is capped at 10% of minPayout
    ///         here and again in the token contract.
    mapping(address => PayoutTerms) public payoutTerms;

    uint256 private _lock = 1;

    event RewardTokenAllowed(address indexed rewardToken, bool allowed);
    event Deposited(address indexed token, uint256 amount);
    event Converted(address indexed token, uint256 amountIn, uint256 rewardOut);
    event KeeperSet(address keeper);
    event PayoutTermsSet(address indexed rewardToken, uint128 minPayout, uint128 fee);
    event LaunchpadSet(address launchpad);
    event RouterSet(address router);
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

    constructor(address keeper_) {
        keeper = keeper_;
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
    }

    /// @dev TRX comes in from the router when holders are paid in TRX (pair coin -> TRX).
    receive() external payable {
        require(msg.sender == address(router), "router");
    }

    // ------------------------------------------------------------ admin (no access to funds)
    function setLaunchpad(address l) external onlyOwner {
        require(launchpad == address(0) && l != address(0), "launchpad locked");
        launchpad = l;
        emit LaunchpadSet(l);
    }

    function setRouter(address r) external onlyOwner {
        require(address(router) == address(0) && r != address(0), "router locked");
        router = IRouterSwap(r);
        emit RouterSet(r);
    }

    /// @notice Allow (or stop allowing, for NEW launches) a reward coin. It must be routable by the router.
    ///         Only standard tokens: no transfer tax, no rebasing.
    function allowRewardToken(address rewardToken, bool on) external onlyOwner {
        require(rewardToken != address(0), "TRX is always allowed");
        if (on) require(address(router) != address(0) && router.isRoutable(rewardToken), "no route");
        allowed[rewardToken] = on;
        emit RewardTokenAllowed(rewardToken, on);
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
    function isAllowed(address rewardToken) external view returns (bool) {
        return rewardToken == address(0) || allowed[rewardToken];
    }

    /// @notice The coin a token's pot is held in: TRX (address(0)) or its pair coin.
    function potCoin(address token) public view returns (address) {
        return ILaunchpadQuote(launchpad).quoteOf(token);
    }

    /// @notice Spot estimate of the reward coins the current pot would convert to. The keeper sets min-out from
    ///         this, so a manipulated pool makes the conversion revert instead of losing holders' money.
    function quoteConvert(address token) external view returns (uint256 amountIn, uint256 rewardOut) {
        amountIn = pot[token];
        if (amountIn == 0) return (0, 0);
        rewardOut = router.quote(potCoin(token), PandexRewardToken(payable(token)).rewardToken(), amountIn);
    }

    /// @notice Older tooling: reward coins for `trxIn` TRX.
    function quote(address rewardToken, uint256 trxIn) external view returns (uint256) {
        return router.quote(address(0), rewardToken, trxIn);
    }

    // ------------------------------------------------------------ flow
    /// @notice Launchpad adds TRX for a TRX-curve token whose holders are paid in another coin.
    function deposit(address token) external payable {
        require(msg.sender == launchpad, "launchpad");
        pot[token] += msg.value;
        emit Deposited(token, msg.value);
    }

    /// @notice Launchpad has transferred `amount` of a paired token's pair coin here (holders paid in another coin).
    function depositQuote(address token, uint256 amount) external {
        require(msg.sender == launchpad, "launchpad");
        pot[token] += amount;
        emit Deposited(token, amount);
    }

    /// @notice Convert a token's pot into its reward coin and pay it into the token contract for holders.
    /// @param minOut minimum reward coins out (keeper computes it from quoteConvert)
    function convert(address token, uint256 minOut) external nonReentrant returns (uint256 out) {
        require(msg.sender == keeper || msg.sender == owner, "keeper");
        uint256 amount = pot[token];
        require(amount > 0, "empty");
        address coinIn = potCoin(token);
        address rt = PandexRewardToken(payable(token)).rewardToken();
        require(coinIn != rt, "nothing to convert");
        pot[token] = 0;

        uint256 value;
        if (coinIn == address(0)) value = amount;
        else _call(coinIn, abi.encodeWithSelector(0x095ea7b3, address(router), amount)); // approve
        if (rt == address(0)) {
            // holders paid in TRX: swap to TRX here, then distribute
            out = router.swap{value: value}(coinIn, address(0), amount, minOut, address(this), block.timestamp);
            PandexRewardToken(payable(token)).distributeTRX{value: out}();
        } else {
            uint256 before = IERC20V(rt).balanceOf(token);
            router.swap{value: value}(coinIn, rt, amount, minOut, token, block.timestamp);
            out = IERC20V(rt).balanceOf(token) - before;
            require(out >= minOut && out > 0, "slippage");
            PandexRewardToken(payable(token)).notifyRewards(out);
        }
        emit Converted(token, amount, out);
    }

    function _call(address t, bytes memory data) internal {
        (bool ok,) = t.call(data);
        require(ok, "token call");
    }
}
