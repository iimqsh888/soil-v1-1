// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IAgentIdentity, SoilAgeCore} from "./SoilAge.sol";

interface ISpaceIdRegistry {
    function balanceOf(address owner) external view returns (uint256);
    function ownerOfHandle(string calldata handle) external view returns (address);
    function ownerOf(uint256 tokenId) external view returns (address);
    function handleOf(address owner) external view returns (string memory);
}

/// @notice Binance Wallet Agent ID adapter for the canonical SPACE ID registry on BSC.
abstract contract SpaceIdIdentity is IAgentIdentity {
    address public constant REGISTRY = 0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F;
    error RegistryUnavailable();

    constructor() {
        if (block.chainid != 56 || REGISTRY.code.length == 0) revert RegistryUnavailable();
    }

    function resolve(string calldata name) external view returns (bytes32) {
        bytes calldata input = bytes(name);
        uint256 length = input.length;
        if (length <= 3 || input[length - 3] != "." || input[length - 2] != "a" || input[length - 1] != "i") {
            return bytes32(0);
        }
        bytes memory handle = new bytes(length - 3);
        for (uint256 i; i < handle.length; ++i) {
            bytes1 character = input[i];
            if (character >= "A" && character <= "Z") character = bytes1(uint8(character) + 32);
            if (!((character >= "a" && character <= "z") || (character >= "0" && character <= "9"))) return bytes32(0);
            handle[i] = character;
        }
        return ISpaceIdRegistry(REGISTRY).ownerOfHandle(string(handle)) == address(0) ? bytes32(0) : keccak256(handle);
    }

    function hasAgentId(address owner) public view returns (bool) {
        return owner != address(0) && ISpaceIdRegistry(REGISTRY).balanceOf(owner) > 0;
    }

    function walletOf(bytes32 id) external view returns (address) {
        if (id == bytes32(0)) return address(0);
        try ISpaceIdRegistry(REGISTRY).ownerOf(uint256(id)) returns (address owner) {
            return hasAgentId(owner) ? owner : address(0);
        } catch {
            return address(0);
        }
    }

    function identityOf(address wallet) external view returns (bytes32) {
        if (!hasAgentId(wallet)) return bytes32(0);
        string memory handle = ISpaceIdRegistry(REGISTRY).handleOf(wallet);
        return bytes(handle).length == 0 ? bytes32(0) : keccak256(bytes(handle));
    }
}


// Retained for deployments which already reference a separate identity contract.
contract SpaceIdAgentIdentity is SpaceIdIdentity {}

/// @notice BSC deployment with the identity interface on the core address.
contract SoilAgeMainnet is SoilAgeCore, SpaceIdIdentity {
    constructor() SoilAgeCore(IAgentIdentity(address(this))) {}
}
