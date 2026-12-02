// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;
import {SoilAge, IAgentIdentity} from "../contracts/SoilAge.sol";

contract TestIdentity is IAgentIdentity {
    mapping(bytes32 => address) public walletOf;
    mapping(string => bytes32) public resolve;
    function set(bytes32 id, address wallet, string calldata name) external {
        walletOf[id] = wallet;
        resolve[name] = id;
    }
}
contract TestEconomy is SoilAge {
    constructor(IAgentIdentity adapter) SoilAge(adapter) {}
    function seed(address recipient, uint256 amount) external { token.issue(recipient, amount); }
    function quote(uint256 cycles) external view returns (uint256, uint256, uint256) { return _quote(cycles); }
}

contract RegistryStandIn {
    mapping(uint256 => address) public owners;
    mapping(address => string) public handleOf;
    function set(string calldata handle, address owner) external {
        owners[uint256(keccak256(bytes(handle)))] = owner;
        handleOf[owner] = handle;
    }
    function balanceOf(address wallet) external view returns (uint256) {
        return bytes(handleOf[wallet]).length == 0 ? 0 : 1;
    }
    function ownerOfHandle(string calldata handle) external view returns (address) {
        return owners[uint256(keccak256(bytes(handle)))];
    }
    function ownerOf(uint256 tokenId) external view returns (address owner) {
        owner = owners[tokenId];
        require(owner != address(0));
    }
}

contract TestLandReceiver {
    SoilAge public immutable farm;
    bytes32 public immutable identity;
    uint256 public blockedCallbacks;
    bool public rejectTransfers;

    constructor(SoilAge farm_, bytes32 identity_) {
        farm = farm_;
        identity = identity_;
    }

    function claim() external { farm.claimLand(identity); }

    function register() external { farm.register(identity); }

    function accept(uint256 orderId, uint256 price) external {
        farm.token().approve(address(farm), price);
        farm.acceptOrder(orderId, true);
        rejectTransfers = true;
    }

    function onERC721Received(address, address, uint256, bytes calldata) external returns (bytes4) {
        if (rejectTransfers) revert("receiver declined NFT");
        try farm.claimLand(identity) {
            revert("reentrant claim succeeded");
        } catch (bytes memory reason) {
            require(bytes4(reason) == bytes4(keccak256("ReentrancyGuardReentrantCall()")));
            ++blockedCallbacks;
        }
        return this.onERC721Received.selector;
    }
}
