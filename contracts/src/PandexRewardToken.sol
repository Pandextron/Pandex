// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

interface IERC20R {
    function transfer(address, uint256) external returns (bool);
    function balanceOf(address) external view returns (uint256);
}

interface IPayoutTerms {
    /// @return minPayout smallest automatic payout; fee charged per automatic payout (both in reward units)
    function payoutTerms(address rewardToken) external view returns (uint128 minPayout, uint128 fee);
}

/// @title PandexRewardToken
/// @notice Fixed-supply TRC-20 like PandexToken, plus holder rewards: a share of creator fees is paid into this
///         contract (in TRX or an allowlisted reward token) and holders CLAIM their pro-rata share.
///         - Only holders with balance >= minHolderBalance earn. Others earn nothing and their part goes to
///           eligible holders.
///         - The bonding curve (launchpad), DEX pool, migrator, rewards vault and burn address never earn.
///         - Holders can claim any time. Anyone can also run `payout` for a list of holders: each holder whose
///           rewards reached the minimum payout gets them sent automatically, minus a small fee (at most 10%)
///           that pays the caller for the network cost.
/// @dev Accounting: classic magnified per-share tracker. Shares are updated on every transfer.
contract PandexRewardToken {
    string public name;
    string public symbol;
    uint8 public constant decimals = 18;
    uint256 public immutable totalSupply;
    address public immutable launchpad;
    address public immutable rewardToken; // address(0) = TRX
    uint256 public immutable minHolderBalance;
    address public immutable rewardsVault; // allowed to notify token-denominated rewards
    address internal constant BURN = 0x000000000000000000000000000000000000dEaD;
    uint256 internal constant MAGNITUDE = 2 ** 128;

    bool public transfersOpen;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    // ---- rewards
    mapping(address => bool) public excluded;
    mapping(address => uint256) public shares;
    uint256 public totalShares;
    uint256 internal magnifiedPerShare;
    mapping(address => int256) internal corrections;
    mapping(address => uint256) public withdrawn;
    uint256 public totalDistributed;
    uint256 public undistributed; // rewards received while no holder was eligible
    uint256 internal _lock = 1;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    event RewardsDistributed(uint256 amount, uint256 totalShares);
    event RewardClaimed(address indexed holder, uint256 amount);
    event RewardPaidOut(address indexed holder, uint256 amount, uint256 fee);
    event ExclusionSet(address indexed account, bool excluded);

    modifier nonReentrant() {
        require(_lock == 1, "reentrant");
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(
        string memory name_,
        string memory symbol_,
        uint256 supply_,
        address launchpad_,
        address rewardToken_,
        uint256 minHolderBalance_,
        address rewardsVault_
    ) {
        name = name_;
        symbol = symbol_;
        totalSupply = supply_;
        launchpad = launchpad_;
        rewardToken = rewardToken_;
        minHolderBalance = minHolderBalance_;
        rewardsVault = rewardsVault_;
        excluded[launchpad_] = true;
        excluded[BURN] = true;
        excluded[address(0)] = true;
        if (rewardsVault_ != address(0)) excluded[rewardsVault_] = true;
        balanceOf[launchpad_] = supply_;
        emit Transfer(address(0), launchpad_, supply_);
    }

    // ------------------------------------------------------------ launchpad hooks
    function openTransfers() external {
        require(msg.sender == launchpad, "launchpad");
        transfersOpen = true;
    }

    /// @notice Launchpad excludes the migrator and the DEX pool at graduation. Exclusion is one-way.
    function exclude(address account) external {
        require(msg.sender == launchpad, "launchpad");
        if (excluded[account]) return;
        excluded[account] = true;
        _setShares(account, 0);
        emit ExclusionSet(account, true);
    }

    // ------------------------------------------------------------ funding
    /// @notice TRX rewards (rewardToken == TRX): anyone may add, normally the launchpad.
    function distributeTRX() external payable {
        require(rewardToken == address(0), "not TRX rewards");
        _distribute(msg.value);
    }

    /// @notice Token rewards: the vault (converted rewards) or the launchpad (paired tokens, paid in their quote
    ///         token) transfers rewardToken here first, then notifies the amount.
    function notifyRewards(uint256 amount) external {
        require(rewardToken != address(0) && (msg.sender == rewardsVault || msg.sender == launchpad), "vault");
        _distribute(amount);
    }

    function _distribute(uint256 amount) internal {
        amount += undistributed;
        if (amount == 0) return;
        if (totalShares == 0) {
            undistributed = amount;
            return;
        }
        undistributed = 0;
        magnifiedPerShare += (amount * MAGNITUDE) / totalShares;
        totalDistributed += amount;
        emit RewardsDistributed(amount, totalShares);
    }

    // ------------------------------------------------------------ claim
    function claimable(address holder) public view returns (uint256) {
        int256 acc = int256(magnifiedPerShare * shares[holder]) + corrections[holder];
        uint256 earned = acc > 0 ? uint256(acc) / MAGNITUDE : 0;
        return earned > withdrawn[holder] ? earned - withdrawn[holder] : 0;
    }

    function claim() external nonReentrant returns (uint256 amount) {
        amount = claimable(msg.sender);
        require(amount > 0, "nothing to claim");
        withdrawn[msg.sender] += amount;
        emit RewardClaimed(msg.sender, amount);
        require(_send(msg.sender, amount, false), "reward send");
    }

    /// @notice Automatic payouts. Pays every listed holder whose rewards are at least the minimum payout
    ///         (and at least 10x the fee); the per-payout fee goes to the caller. Others are skipped.
    function payout(address[] calldata holders) external nonReentrant returns (uint256 count, uint256 fees) {
        (uint128 minPayout, uint128 fee) = rewardsVault == address(0) ? (0, 0) : IPayoutTerms(rewardsVault).payoutTerms(rewardToken);
        require(minPayout > 0, "payouts off");
        uint256 floor = uint256(fee) * 10 > minPayout ? uint256(fee) * 10 : minPayout;
        for (uint256 i = 0; i < holders.length; i++) {
            address h = holders[i];
            uint256 amt = claimable(h);
            if (amt < floor) continue;
            withdrawn[h] += amt;
            if (!_send(h, amt - fee, true)) {
                withdrawn[h] -= amt; // holder rejects payments: leave it claimable
                continue;
            }
            emit RewardPaidOut(h, amt - fee, fee);
            count++;
            fees += fee;
        }
        if (fees > 0) require(_send(msg.sender, fees, false), "fee send");
    }

    /// @dev TRX or reward token. Token transfers are verified by balance change, because some TRC-20s
    ///      (notably USDT on TRON) do not return true from transfer().
    function _send(address to, uint256 amount, bool capGas) internal returns (bool) {
        if (amount == 0) return true;
        if (rewardToken == address(0)) {
            (bool ok,) = capGas ? payable(to).call{value: amount, gas: 30_000}("") : payable(to).call{value: amount}("");
            return ok;
        }
        uint256 before = IERC20R(rewardToken).balanceOf(to);
        (bool ok2,) = rewardToken.call(abi.encodeWithSelector(IERC20R.transfer.selector, to, amount));
        return ok2 && IERC20R(rewardToken).balanceOf(to) >= before + amount;
    }

    // ------------------------------------------------------------ TRC-20
    function transfer(address to, uint256 value) external returns (bool) {
        _transfer(msg.sender, to, value);
        return true;
    }

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        if (msg.sender != launchpad) {
            uint256 a = allowance[from][msg.sender];
            if (a != type(uint256).max) {
                require(a >= value, "allowance");
                unchecked { allowance[from][msg.sender] = a - value; }
            }
        }
        _transfer(from, to, value);
        return true;
    }

    function _transfer(address from, address to, uint256 value) internal {
        require(to != address(0), "zero to");
        if (!transfersOpen && to != launchpad && to.code.length > 0) revert("locked until graduation");
        uint256 b = balanceOf[from];
        require(b >= value, "balance");
        unchecked {
            balanceOf[from] = b - value;
            balanceOf[to] += value;
        }
        emit Transfer(from, to, value);
        _syncShares(from);
        _syncShares(to);
    }

    function _syncShares(address account) internal {
        if (excluded[account]) return;
        uint256 bal = balanceOf[account];
        uint256 target = bal >= minHolderBalance ? bal : 0;
        if (target != shares[account]) _setShares(account, target);
    }

    function _setShares(address account, uint256 newShares) internal {
        uint256 old = shares[account];
        if (newShares == old) return;
        if (newShares > old) {
            uint256 d = newShares - old;
            corrections[account] -= int256(magnifiedPerShare * d);
            totalShares += d;
        } else {
            uint256 d = old - newShares;
            corrections[account] += int256(magnifiedPerShare * d);
            totalShares -= d;
        }
        shares[account] = newShares;
    }

    receive() external payable {
        revert("use distributeTRX");
    }
}
