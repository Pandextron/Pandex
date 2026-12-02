// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

/// @title PandexToken
/// @notice Fixed-supply TRC-20 created by PandexLaunchpad. The whole supply is minted to the launchpad.
/// @dev The launchpad may pull tokens without an allowance ONLY from the caller of `sell`
///      or from the wallet that called the set-once PandexRouter (enforced in PandexLaunchpad), so users can
///      sell without a separate approve transaction.
///      There is no owner, no mint after construction, no pause, no blacklist, no tax.
contract PandexToken {
    string public name;
    string public symbol;
    uint8 public constant decimals = 18;
    uint256 public immutable totalSupply;
    address public immutable launchpad;

    /// @notice Until graduation, tokens cannot be sent to contracts other than the launchpad. This stops
    ///         anyone from seeding a DEX pool at a fake price before the curve completes.
    bool public transfersOpen;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor(string memory name_, string memory symbol_, uint256 supply_) {
        name = name_;
        symbol = symbol_;
        totalSupply = supply_;
        launchpad = msg.sender;
        balanceOf[msg.sender] = supply_;
        emit Transfer(address(0), msg.sender, supply_);
    }

    /// @notice Called once by the launchpad at graduation. Irreversible.
    function openTransfers() external {
        require(msg.sender == launchpad, "launchpad");
        transfersOpen = true;
    }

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
    }
}
