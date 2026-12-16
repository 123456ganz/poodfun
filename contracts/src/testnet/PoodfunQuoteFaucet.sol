// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "@openzeppelin/token/ERC20/ERC20.sol";

/// @title PoodfunTestnetQuoteToken
/// @notice Free BSC Testnet ERC-20 quote faucet token supporting Stablecoin (`tUSDT`, `tUSD1`)
///         and Ondo-style Tokenized Stock pairs (`tTSLAon`, `tNVDAon`, `tAAPLon`) so judges and
///         users can test all Poodfun multi-pair launches live on BSC Testnet.
contract PoodfunTestnetQuoteToken is ERC20 {
    uint256 public immutable faucetDrip;
    uint256 public immutable referencePriceUsd18;
    string public assetCategory; // "STABLECOIN" or "STOCK_RWA"

    event FaucetClaimed(address indexed account, uint256 amount);

    constructor(
        string memory name_,
        string memory symbol_,
        uint256 faucetDrip_,
        uint256 referencePriceUsd18_,
        string memory category_
    ) ERC20(name_, symbol_) {
        faucetDrip = faucetDrip_;
        referencePriceUsd18 = referencePriceUsd18_;
        assetCategory = category_;
        _mint(msg.sender, faucetDrip_ * 20);
    }

    function claimFaucet() external returns (uint256) {
        _mint(msg.sender, faucetDrip);
        emit FaucetClaimed(msg.sender, faucetDrip);
        return faucetDrip;
    }
}
