// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {LibClone} from "solady/utils/LibClone.sol";
import {UpgradeableBeacon} from "solady/utils/UpgradeableBeacon.sol";
import {IERC20Metadata} from "@openzeppelin/token/ERC20/extensions/IERC20Metadata.sol";
import {IPortal, IPortalTypes} from "src/flap/IPortal.sol";
import {DirectLaunchVaultFactoryBase} from "src/flap/DirectLaunchVaultFactoryBase.sol";
import {Distribution, DistributionTarget} from "src/flap/Distribution.sol";
import {VaultDataSchema, FieldDescriptor, FactoryPolicy} from "src/flap/IVaultSchemas.sol";
import {PoodfunGhostVault, IPoodfunLauncherView} from "./PoodfunGhostVault.sol";
import {PoodfunGhostMath} from "./PoodfunGhostMath.sol";

interface IPoodfunZkPoolRegistry {
    function registerLaunch(address token, address vault) external;
}

/// @title PoodfunGhostVaultFactory (v3.1.0 — Audit-Hardened Groth16 ZK-SNARK)
/// @notice Hardened Canonical Flap Pool Launch Vault Factory (`"pl-v1"`).
///         Supports Native BNB + all 18-decimal ERC-20 & Ondo Tokenized Stock pairs (`USDT`, `USD1`, `TSLAon`, `NVDAon`, `AAPLon`).
contract PoodfunGhostVaultFactory is DirectLaunchVaultFactoryBase {
    address public immutable beacon;
    address public immutable launcherFactory;
    address public immutable hubOverride;
    address public immutable guardianOverride;
    address public immutable dockOverride;
    address public immutable zkPool;

    uint16 public constant VAULT_SLOT_BPS = 8500;
    uint16 public constant BURN_SLOT_BPS = 1500;

    error NotFromLauncherFactory(address launcher);
    error VaultDataLauncherMismatch(address expected, address got);
    error VaultSlotBpsMismatch(uint16 got, uint16 expected);
    error BurnSlotBpsMismatch(uint16 got, uint16 expected);
    error QuoteConfigMismatch();
    error InvalidSupplyShape(uint256 totalSupply, uint256 poolToken, uint256 distAmount);
    error LauncherNotLaunching(address launcher);
    error LauncherNotFunded(uint256 raised, uint256 target);

    event FlapVaultImplementationUpgraded(address implementation);
    event PoodfunVaultCreated(address indexed vault, address indexed token, address indexed launcher, address quoteToken);

    constructor(
        address launcherFactory_,
        address hubOverride_,
        address guardianOverride_,
        address dockOverride_,
        address zkPool_
    ) {
        if (launcherFactory_ == address(0) || zkPool_ == address(0)) revert ZeroAddress();
        launcherFactory = launcherFactory_;
        hubOverride = hubOverride_;
        guardianOverride = guardianOverride_;
        dockOverride = dockOverride_;
        zkPool = zkPool_;
        beacon = address(new UpgradeableBeacon(address(this), address(new PoodfunGhostVault())));
    }

    function _getHub() internal view override returns (address) {
        return hubOverride != address(0) ? hubOverride : super._getHub();
    }

    function _getGuardian() internal view override returns (address) {
        return guardianOverride != address(0) ? guardianOverride : super._getGuardian();
    }

    function newVault(address token, address creator, uint8 launchKind, bytes calldata launchParams)
        external
        override
        onlyHub
        returns (address vault)
    {
        (IPortalTypes.CreateTaxTokenParams memory p, Distribution memory d, bytes memory vaultData) =
            _validateLaunch(token, creator, launchKind, launchParams);

        if (d.target != DistributionTarget.VAULT) {
            revert UnexpectedDistributionTarget(d.target, DistributionTarget.VAULT);
        }
        if (
            p.totalSupply != PoodfunGhostMath.TOTAL_SUPPLY || p.poolToken != PoodfunGhostMath.POOL_TOKEN
                || d.amount != PoodfunGhostMath.RESERVE_TOKEN
        ) {
            revert InvalidSupplyShape(p.totalSupply, p.poolToken, d.amount);
        }

        if (IPortal(_getHub()).getLauncher(creator).launcherFactory != launcherFactory) {
            revert NotFromLauncherFactory(creator);
        }

        if (vaultData.length != 128) revert InvalidVaultData();
        (address namedLauncher, address platformTreasury, uint256 vestDur, uint256 epochDur) =
            abi.decode(vaultData, (address, address, uint256, uint256));
        if (namedLauncher != creator) revert VaultDataLauncherMismatch(creator, namedLauncher);
        if (
            platformTreasury == address(0) || vestDur == 0 || epochDur == 0 || vestDur > type(uint32).max
                || epochDur > type(uint32).max
        ) {
            revert InvalidVaultData();
        }

        (uint16 slotBps, uint16 burnBps) = _feeSlotBps(p.feeConfigs);
        if (slotBps != VAULT_SLOT_BPS) revert VaultSlotBpsMismatch(slotBps, VAULT_SLOT_BPS);
        if (burnBps != BURN_SLOT_BPS) revert BurnSlotBpsMismatch(burnBps, BURN_SLOT_BPS);

        IPoodfunLauncherView l = IPoodfunLauncherView(creator);
        if (!l.launching()) revert LauncherNotLaunching(creator);
        if (l.raised() != l.targetRaise()) revert LauncherNotFunded(l.raised(), l.targetRaise());
        if (p.quoteToken != l.quoteToken() || p.poolQuote != l.targetRaise()) revert QuoteConfigMismatch();

        vault = LibClone.deployDeterministicERC1967BeaconProxy(beacon, bytes32(uint256(uint160(token))));
        PoodfunGhostVault(payable(vault)).initialize(
            token,
            p.quoteToken,
            creator,
            platformTreasury,
            uint32(vestDur),
            uint32(epochDur),
            hubOverride,
            guardianOverride,
            dockOverride,
            zkPool
        );

        // Audit H-01: Register newly launched token & vault on PoodfunZkShieldedPool (anti-spam allowlist!)
        IPoodfunZkPoolRegistry(zkPool).registerLaunch(token, vault);

        emit PoodfunVaultCreated(vault, token, creator, p.quoteToken);
    }

    function _feeSlotBps(IPortalTypes.FeeConfig[] memory fees)
        internal
        view
        returns (uint16 vaultBps, uint16 burnBps)
    {
        for (uint256 i; i < fees.length; ++i) {
            if (fees[i].feeType == IPortalTypes.FeeSlotType.VAULT) {
                IPortalTypes.FeeConfigVault memory v = abi.decode(fees[i].configData, (IPortalTypes.FeeConfigVault));
                if (v.vaultFactory == address(this)) vaultBps = fees[i].bps;
            } else if (fees[i].feeType == IPortalTypes.FeeSlotType.DEFLATION) {
                burnBps += fees[i].bps;
            }
        }
    }

    function isQuoteTokenSupported(address quoteToken) public view override returns (bool) {
        if (quoteToken == address(0)) return true;
        if (quoteToken.code.length == 0) return false;
        try IERC20Metadata(quoteToken).decimals() returns (uint8 dec) {
            return dec == 18;
        } catch {
            return false;
        }
    }

    function vaultDataSchema() public pure override returns (VaultDataSchema memory schema) {
        schema.description =
            "PoodfunGhostVault v3 (Groth16 ZK-SNARK): Clean 2.0% tax & unlinkable ZK Trader Rewards (Poseidon Merkle + Nullifier + partial change-note), Creator Private Notes, and <=2%/24h anti-dump guard.";
        schema.fields = new FieldDescriptor[](4);
        schema.fields[0] = FieldDescriptor("launcher", "address", "Launching PoodfunGhostLauncher", 0);
        schema.fields[1] = FieldDescriptor("platformTreasury", "address", "Platform 10% vault fee recipient", 0);
        schema.fields[2] = FieldDescriptor("vestingDuration", "uint256", "Linear vesting horizon (seconds)", 0);
        schema.fields[3] = FieldDescriptor("epochDuration", "uint256", "Liquidity-guard epoch duration (seconds)", 0);
    }

    function tokenCreationPolicies() public pure override returns (FactoryPolicy[] memory policies) {
        policies = new FactoryPolicy[](3);
        policies[0] = FactoryPolicy({
            target: "totalSupply",
            operator: "eq",
            value: abi.encode(PoodfunGhostMath.TOTAL_SUPPLY),
            description: "Fixed 1,000,000,000 (1B) token supply."
        });
        policies[1] = FactoryPolicy({
            target: "reserveBps",
            operator: "eq",
            value: abi.encode(uint256(2000)),
            description: "80% instant V2 Pool (LP burned); 20% custodied in Flap TokenDock (15% ZK/Direct Trader Rewards + 5% Creator) guarded <=2%/24h."
        });
        policies[2] = FactoryPolicy({
            target: "vaultSlotBps",
            operator: "eq",
            value: abi.encode(uint256(VAULT_SLOT_BPS)),
            description: "Clean 2.0% all-in-one tax: 85% Vault + 15% Deflation/Flap slot (Testnet AMM: 10% Burn + 5% Flap)."
        });
    }

    function upgradeVaultImplementation(address newImplementation) external override onlyGuardian {
        UpgradeableBeacon(beacon).upgradeTo(newImplementation);
        emit FlapVaultImplementationUpgraded(newImplementation);
    }

    function beaconImplementation() external view returns (address) {
        return UpgradeableBeacon(beacon).implementation();
    }
}
