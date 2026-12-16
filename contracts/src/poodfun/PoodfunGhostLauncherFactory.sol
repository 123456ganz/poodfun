// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {LibClone} from "solady/utils/LibClone.sol";
import {UpgradeableBeacon} from "solady/utils/UpgradeableBeacon.sol";
import {LauncherFactoryBase} from "src/flap/LauncherFactoryBase.sol";
import {IDirectLaunchVaultFactory} from "src/flap/ILaunchVaultSpec.sol";
import {LauncherDataSchema, FieldDescriptor} from "src/flap/IVaultSchemas.sol";
import {PoodfunGhostLauncher, PoodfunLaunchConfig} from "./PoodfunGhostLauncher.sol";

/// @title PoodfunGhostLauncherFactory
/// @notice Canonical Flap Pool Launch Launcher Factory (`"lf-v1"`) for Poodfun.
///         Pairs strictly with `PoodfunGhostVaultFactory`. Beacon-upgradeable by Flap Guardian ONLY.
contract PoodfunGhostLauncherFactory is LauncherFactoryBase {
    address public immutable hub;
    address public immutable guardian;
    address public immutable beacon;
    address public immutable pairedVaultFactory;

    uint256 public constant MIN_TARGET_RAISE = 10_000; // Ensures exact 1.5x recoupment math
    uint256 public constant MAX_TARGET_RAISE = 100_000_000 ether;
    uint256 public constant MAX_SALE_DURATION = 30 days;
    uint32 public constant MIN_VESTING_DURATION = 1 hours;
    uint32 public constant MAX_VESTING_DURATION = 365 days;
    uint32 public constant MIN_EPOCH_DURATION = 5 minutes;
    uint32 public constant MAX_EPOCH_DURATION = 7 days;

    uint256 public launcherNonce;

    error ZeroAddress();
    error WrongVaultFactory(address got, address expected);
    error UnsupportedQuoteToken(address quoteToken);
    error InvalidTarget();
    error SaleDurationOutOfRange(uint256 got);
    error VestingDurationOutOfRange(uint256 got);
    error EpochDurationOutOfRange(uint256 got);
    error InvalidMetadataLength();
    error EmptyField();
    error InvalidData();

    event PoodfunLauncherCreated(
        address indexed launcher,
        address indexed creator,
        address indexed quoteToken,
        bytes32 launchSalt
    );
    event FlapLauncherImplementationUpgraded(address implementation);

    constructor(address hub_, address guardian_, address pairedVaultFactory_) {
        if (hub_ == address(0) || guardian_ == address(0) || pairedVaultFactory_ == address(0)) revert ZeroAddress();
        hub = hub_;
        guardian = guardian_;
        pairedVaultFactory = pairedVaultFactory_;
        beacon = address(new UpgradeableBeacon(address(this), address(new PoodfunGhostLauncher())));
    }

    function _getHub() internal view override returns (address) {
        return hub;
    }

    function _getGuardian() internal view override returns (address) {
        return guardian;
    }

    function _newLauncher(address creator, bytes calldata data) internal override returns (address launcher) {
        PoodfunLaunchConfig memory c = abi.decode(data, (PoodfunLaunchConfig));
        if (keccak256(abi.encode(c)) != keccak256(data)) revert InvalidData();

        if (c.vaultFactory != pairedVaultFactory) revert WrongVaultFactory(c.vaultFactory, pairedVaultFactory);
        if (!IDirectLaunchVaultFactory(pairedVaultFactory).isQuoteTokenSupported(c.quoteToken)) {
            revert UnsupportedQuoteToken(c.quoteToken);
        }
        if (c.platformTreasury == address(0)) revert ZeroAddress();
        if (c.targetRaise < MIN_TARGET_RAISE || c.targetRaise > MAX_TARGET_RAISE) revert InvalidTarget();
        if (c.saleDuration == 0 || c.saleDuration > MAX_SALE_DURATION) revert SaleDurationOutOfRange(c.saleDuration);
        if (c.vestingDuration < MIN_VESTING_DURATION || c.vestingDuration > MAX_VESTING_DURATION) {
            revert VestingDurationOutOfRange(c.vestingDuration);
        }
        if (c.epochDuration < MIN_EPOCH_DURATION || c.epochDuration > MAX_EPOCH_DURATION) {
            revert EpochDurationOutOfRange(c.epochDuration);
        }
        if (bytes(c.name).length == 0 || bytes(c.symbol).length == 0 || c.salt == bytes32(0)) revert EmptyField();
        if (bytes(c.name).length > 64 || bytes(c.symbol).length > 32 || bytes(c.meta).length > 512) {
            revert InvalidMetadataLength();
        }

        bytes32 proxySalt = keccak256(abi.encode(creator, c.salt, ++launcherNonce));
        launcher = LibClone.deployDeterministicERC1967BeaconProxy(beacon, proxySalt);
        PoodfunGhostLauncher(launcher).initialize{value: msg.value}(hub, creator, c);
        emit PoodfunLauncherCreated(launcher, creator, c.quoteToken, c.salt);
    }

    function upgradeVaultImplementation(address newImplementation) external override onlyGuardian {
        UpgradeableBeacon(beacon).upgradeTo(newImplementation);
        emit FlapLauncherImplementationUpgraded(newImplementation);
    }

    function beaconImplementation() external view returns (address) {
        return UpgradeableBeacon(beacon).implementation();
    }

    function launcherDataSchema() external pure override returns (LauncherDataSchema memory schema) {
        schema.description =
            "Poodfun Shielded Curve Pool Launch: Fixed 1B supply (20% V2 Pool + 80% TokenDock). Supports BNB, USDT, USD1 & tokenized stock pairs. Auto-slices deposits into uniform Ghost Bearer Notes with <=2% V2 pool-depth 24h anti-dump vesting across ALL 800M reserved supply and automatic 2-phase tax yield recoupment.";
        FieldDescriptor[] memory f = new FieldDescriptor[](11);
        f[0] = FieldDescriptor("name", "string", "Token name (max 64 bytes)", 0);
        f[1] = FieldDescriptor("symbol", "string", "Token symbol (max 32 bytes)", 0);
        f[2] = FieldDescriptor("meta", "string", "Metadata JSON/URI (max 512 bytes)", 0);
        f[3] = FieldDescriptor("salt", "bytes32", "Vanity-mined launch salt", 0);
        f[4] = FieldDescriptor("quoteToken", "address", "Quote asset (0x0 = BNB, or 18-dec USDT/USD1/TSLAon/NVDAon/AAPLon)", 0);
        f[5] = FieldDescriptor("targetRaise", "uint256", "LP quote target seeded into PancakeSwap V2 Pool", 18);
        f[6] = FieldDescriptor("saleDuration", "uint256", "Fundraising window in seconds (max 30 days)", 0);
        f[7] = FieldDescriptor("vestingDuration", "uint256", "Linear vesting horizon in seconds (1h-365d)", 0);
        f[8] = FieldDescriptor("epochDuration", "uint256", "Liquidity-guard epoch window in seconds (5m-7d; scaled to <=2%/24h)", 0);
        f[9] = FieldDescriptor("vaultFactory", "address", "Must be the paired PoodfunGhostVaultFactory", 0);
        f[10] = FieldDescriptor("platformTreasury", "address", "Poodfun treasury receiving 5% vault fee & Flap commission", 0);
        schema.fields = f;
    }
}
