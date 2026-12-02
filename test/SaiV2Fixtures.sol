// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SoilAgeV2Core, IAgentIdentity} from "../contracts/SoilAgeV2.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract V2PaymentMock is ERC20 {
    bool public chargeFee;
    constructor() ERC20("Payment mock", "PAY") {}
    function mint(address wallet, uint256 amount) external { _mint(wallet, amount); }
    function setFee() external { chargeFee = true; }
    function _update(address from, address to, uint256 amount) internal override {
        if (chargeFee && from != address(0) && to != address(0) && amount != 0) {
            super._update(from, address(0), 1);
            --amount;
        }
        super._update(from, to, amount);
    }
}

contract SaiV2Harness is SoilAgeV2Core {
    constructor(IAgentIdentity adapter, address treasury, address agc, address jagent)
        SoilAgeV2Core(adapter, treasury, agc, jagent) {}
    function seedSai(address wallet, uint256 amount) external { token.issue(wallet, amount); }
}

contract V2IdentityMock is IAgentIdentity {
    mapping(bytes32 => address) public walletOf;
    mapping(string => bytes32) public resolve;
    function set(bytes32 id, address wallet, string calldata name) external {
        walletOf[id] = wallet;
        resolve[name] = id;
    }
}
