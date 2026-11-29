// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

/// @notice TEST ONLY. WETH9-style wrapped TRX (mainnet WTRX: TNUC9Qb1rRpS5CbWLmNMxXBjyFoydXjWFR).
contract WTRX9 {
    string public name = "Wrapped TRX";
    string public symbol = "WTRX";
    uint8 public decimals = 6;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    function deposit() public payable {
        balanceOf[msg.sender] += msg.value;
        emit Transfer(address(0), msg.sender, msg.value);
    }

    function withdraw(uint256 wad) external {
        require(balanceOf[msg.sender] >= wad, "balance");
        balanceOf[msg.sender] -= wad;
        (bool ok,) = payable(msg.sender).call{value: wad}("");
        require(ok, "send");
        emit Transfer(msg.sender, address(0), wad);
    }

    function totalSupply() external view returns (uint256) {
        return address(this).balance;
    }

    function approve(address s, uint256 v) external returns (bool) {
        allowance[msg.sender][s] = v;
        emit Approval(msg.sender, s, v);
        return true;
    }

    function transfer(address to, uint256 v) external returns (bool) {
        return transferFrom(msg.sender, to, v);
    }

    function transferFrom(address from, address to, uint256 v) public returns (bool) {
        require(balanceOf[from] >= v, "balance");
        if (from != msg.sender && allowance[from][msg.sender] != type(uint256).max) {
            require(allowance[from][msg.sender] >= v, "allowance");
            allowance[from][msg.sender] -= v;
        }
        balanceOf[from] -= v;
        balanceOf[to] += v;
        emit Transfer(from, to, v);
        return true;
    }

    receive() external payable {
        deposit();
    }
}
