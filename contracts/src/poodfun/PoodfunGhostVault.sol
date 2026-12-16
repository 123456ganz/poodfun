// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Initializable} from "@openzeppelin-contracts-upgradeable/proxy/utils/Initializable.sol";
import {ReentrancyGuardUpgradeable} from "@openzeppelin-contracts-upgradeable/security/ReentrancyGuardUpgradeable.sol";
import {IERC20} from "@openzeppelin/token/ERC20/IERC20.sol";
import {ECDSA} from "@openzeppelin/utils/cryptography/ECDSA.sol";
import {Strings} from "@openzeppelin/utils/Strings.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {DirectLaunchVaultBase} from "src/flap/DirectLaunchVaultBase.sol";
import {ITokenDock} from "src/flap/ILaunchVaultSpec.sol";
import {IStrategy} from "src/flap/IStrategy.sol";
import {VaultUISchema, VaultMethodSchema, FieldDescriptor, ApproveAction} from "src/flap/IVaultSchemas.sol";
import {PoodfunGhostMath} from "./PoodfunGhostMath.sol";

interface IPoodfunLauncherView {
    function creator() external view returns (address);
    function quoteToken() external view returns (address);
    function targetRaise() external view returns (uint256);
    function raised() external view returns (uint256);
    function launching() external view returns (bool);
    function noteCount() external view returns (uint256);
    function getNote(uint256 noteId)
        external
        view
        returns (bytes32 commitment, uint256 quoteAmount, uint256 tokenAllocation);
}

interface IPancakeV2PairLike {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function getReserves() external view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast);
}

interface IPoodfunAmmPoolLike {
    function reserveToken() external view returns (uint256);
}

interface IPoodfunZkShieldedPool {
    function mintRewardNote(uint256 secretHash, uint256 rewardShares)
        external
        returns (uint32 leafIndex, uint256 commitment);

    function consumeRewardNoteProof(
        uint256[2] calldata pA,
        uint256[2][2] calldata pB,
        uint256[2] calldata pC,
        uint256 root,
        uint256 nullifierHash,
        uint256 withdrawShares,
        uint256 changeCommitment,
        address recipient,
        address relayer,
        uint16 relayerFeeBps,
        address caller
    ) external returns (uint32 changeLeafIndex);
}

/// @title PoodfunGhostVault (v3.1.0 — Audit-Hardened Groth16 ZK-SNARK Vault)
/// @notice Canonical Flap Pool Launch Vault (`"pl-v1"`, `IStrategy`, `TokenDockRouter`):
///         - Clean 2.0% All-in-One Fee Engine (85% of tax -> Vault):
///             * 50% -> Creator Private Revenue (EIP-712 Stealth Ghost Notes + <=1% Gasless Relayer + splitNote())
///             * 40% -> Direct & ZK-SNARK Private Trader Quote Fee Rewards:
///                 - ZK Private Buyers: Pure single-asset ERC-4626 Quote Fee Pool (virtual offset 1e6,
///                   zero token-vesting dilution, proportional totalZkVolume burn, zero dust-floor exploit,
///                   zero epoch-cap token confiscation!)
///                 - Standard Buyers: Lossless MasterChef Quote Fees + 150M Guarded TokenDock Loyalty Rewards
///                   (vesting anchored to first qualifying Direct buy so 1-wei back-dated sniping is impossible!)
///             * 10% -> Poodfun Platform Treasury (with Flap Guardian push fallback)
///         - ALL 200M TokenDock supply strictly bounded <= 2.00% of live V2 pool reserve per 24h
///           with symmetric +-25%/day reserve clamp (blocks both flash-inflation AND single-block reserve crush!).
contract PoodfunGhostVault is DirectLaunchVaultBase, Initializable, ReentrancyGuardUpgradeable, IStrategy {
    using SafeTransferLib for address;
    using Strings for uint256;

    struct CreatorNoteState {
        bool initialized;
        bool retired;
        bytes32 commitment;
        uint256 quoteAmount;
        uint256 tokenAllocation;
        uint256 claimedQuote;
        uint256 claimedTokens;
        uint256 nonce;
        uint256 lastClaimEpoch;
        uint256 claimedTokensInEpoch;
    }

    struct TraderRewardPosition {
        uint256 weight;
        uint256 quoteDebt;
        uint256 tokenDebt;
        uint256 pendingQuote;
        uint256 pendingToken;
        uint256 claimedQuote;
        uint256 claimedTokens;
    }

    uint256 internal constant BPS = 10_000;
    uint256 internal constant ACC_PRECISION = 1e27; // Audit L-04: high precision eliminates dust truncation
    uint256 internal constant VIRTUAL_SHARES = 1e6; // Audit C-02: ERC-4626 inflation guard
    uint256 internal constant VIRTUAL_ASSETS = 1e6;
    uint256 internal constant MIN_QUALIFY_BUY_WEIGHT = 10_000; // Blocks zero-tax dust buys
    uint256 internal constant MAX_ZK_SHARES = (uint256(1) << 120) - 1;
    uint256 public constant CREATOR_VAULT_BPS = 5000;
    uint256 public constant TRADER_VAULT_BPS = 4000;
    uint256 public constant PLATFORM_VAULT_BPS = 1000;
    uint256 public constant MAX_RELAYER_FEE_BPS = 100;

    bytes32 internal constant EIP712_DOMAIN_TYPEHASH = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );
    bytes32 internal constant EIP712_NAME_HASH = keccak256("PoodfunGhostVault");
    bytes32 internal constant EIP712_VERSION_HASH = keccak256("3");

    bytes32 internal constant CLAIM_TYPEHASH = keccak256(
        "PoodfunClaim(uint256 noteId,uint256 nonce,address recipient,uint16 maxRelayerFeeBps,uint256 deadline)"
    );
    bytes32 internal constant SPLIT_TYPEHASH = keccak256(
        "PoodfunSplit(uint256 noteId,uint256 nonce,uint16 splitBpsA,bytes32 newCommitmentA,bytes32 newCommitmentB,uint256 deadline)"
    );

    // Core Flap launch identity
    address internal hubOverride;
    address internal guardianOverride;
    address internal dockOverride;
    address public zkPool;
    address public taxToken;
    address public quoteToken;
    address public launcher;
    address public creator;
    address public platformTreasury;
    address public v2Pool;
    address public authorizedRouter; // Audit C-06: enables canonical Flap PancakeSwap V2 swap router hook

    // Vesting & Liquidity-Guard params
    uint256 public targetRaise;
    uint64 public launchedAt;
    uint64 public traderVestingStartedAt; // Audit H-06: anchors 150M trader vesting to first qualifying buy
    uint32 public vestingDuration;
    uint32 public epochDuration;
    bool internal distributionInitialized;

    // Universal Balance-Delta Tax Revenue Accounting
    uint256 internal accountedQuote;
    uint256 public totalRevenue;
    uint256 public creatorRevenueAccrued;
    uint256 public traderRevenueAccrued;
    uint256 public platformRevenueAccrued;
    uint256 public platformRevenueClaimed;

    // Direct Trader MasterChef Accumulator (40% Quote Share + 150M Guarded Loyalty Tokens)
    uint256 public totalDirectWeight;
    uint256 public accQuotePerDirectWeight;
    uint256 public accTokenPerDirectWeight;
    uint256 public unallocatedTraderQuote;
    uint256 public traderTokensAccounted;

    // Pure Single-Asset ERC-4626 ZK Shielded Quote Fee Pool (Audit C-01..C-04!)
    uint256 public totalZkVolume;
    uint256 public totalZkRewardShares;
    uint256 public zkRewardQuoteBucket;
    uint256 public zkRewardNoteCount;

    uint256 public totalTraderQuoteClaimed;
    uint256 public totalTraderTokensClaimed;
    uint256 public totalCreatorTokensClaimed;

    mapping(address trader => TraderRewardPosition) public directRewards;

    // Synced V2 Pool Reserve Liquidity-Guarded Epoch State (<= 2.00%/24h across ALL 200M)
    uint256 internal currentEpoch;
    uint256 internal lastEpochReserveSnapshot;
    uint256 internal currentEpochTotalCap;
    uint256 internal currentEpochCreatorCap;
    uint256 internal currentEpochTraderCap;
    uint256 internal currentEpochCreatorClaimed;
    uint256 internal currentEpochTraderClaimed;

    // Creator Ghost Notes (base from launcher + split children)
    uint256 public baseNoteCount;
    uint256 public nextSplitNoteId;
    mapping(uint256 noteId => CreatorNoteState) internal _creatorNotes;

    event RevenueRecognized(uint256 delta, uint256 creatorPart, uint256 traderPart, uint256 platformPart);
    event PoolBound(address indexed pool, uint256 initialPoolTokens);
    event AuthorizedRouterSet(address indexed router);
    event EpochLiquidityCheckpointed(uint256 indexed epoch, uint256 effectiveReserve, uint256 maxGlobalTokens);
    event StealthNoteClaimed(
        uint256 indexed noteId,
        address indexed recipient,
        uint256 quotePaid,
        uint256 tokensPaid,
        uint256 relayerQuoteFee,
        uint256 relayerTokenFee
    );
    event GhostNoteSplit(
        uint256 indexed parentNoteId,
        uint256 indexed childNoteIdA,
        uint256 indexed childNoteIdB,
        uint16 splitBpsA
    );
    event DirectRewardRecorded(address indexed trader, uint256 quoteWeight);
    event ZkRewardRecorded(
        uint32 indexed rewardLeafIndex,
        uint256 indexed rewardCommitment,
        uint256 quoteWeight,
        uint256 rewardShares
    );
    event DirectRewardClaimed(address indexed trader, address indexed recipient, uint256 quotePaid, uint256 tokensPaid);
    event ZkRewardClaimed(
        uint256 indexed nullifierHash,
        address indexed recipient,
        uint256 quotePaid,
        uint256 tokensPaid,
        uint256 relayerQuoteFee,
        uint256 relayerTokenFee,
        uint256 changeCommitment,
        uint32 changeLeafIndex
    );
    event PlatformClaimed(address indexed recipient, uint256 quoteAmount);

    error ZeroAddress();
    error Unauthorized();
    error PoolAlreadyBound();
    error PoolNotBound();
    error InvalidDistribution();
    error InvalidConfig();
    error UnexpectedNativeValue();
    error InvalidNote();
    error NoteRetired();
    error SignatureExpired();
    error InvalidStealthSignature();
    error InvalidSplitBps();
    error NothingToClaim();
    error InvalidZkShares();
    error LiquidityEpochCapReached(uint256 remainingEpochCap);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function version() external pure returns (string memory) {
        return "v3.1.0";
    }

    function initialize(
        address taxToken_,
        address quoteToken_,
        address launcher_,
        address platformTreasury_,
        uint32 vestingDuration_,
        uint32 epochDuration_,
        address hubOverride_,
        address guardianOverride_,
        address dockOverride_,
        address zkPool_
    ) external initializer {
        __ReentrancyGuard_init();
        if (
            taxToken_ == address(0) || launcher_ == address(0) || platformTreasury_ == address(0)
                || zkPool_ == address(0)
        ) revert ZeroAddress();
        if (vestingDuration_ == 0 || epochDuration_ == 0) revert InvalidConfig();

        taxToken = taxToken_;
        quoteToken = quoteToken_;
        launcher = launcher_;
        platformTreasury = platformTreasury_;
        vestingDuration = vestingDuration_;
        epochDuration = epochDuration_;
        hubOverride = hubOverride_;
        guardianOverride = guardianOverride_;
        dockOverride = dockOverride_;
        zkPool = zkPool_;

        IPoodfunLauncherView l = IPoodfunLauncherView(launcher_);
        creator = l.creator();
        targetRaise = l.targetRaise();
        baseNoteCount = l.noteCount();
        nextSplitNoteId = baseNoteCount;
        launchedAt = uint64(block.timestamp);
    }

    function _getHub() internal view override returns (address) {
        return hubOverride != address(0) ? hubOverride : super._getHub();
    }

    function _getGuardian() internal view override returns (address) {
        return guardianOverride != address(0) ? guardianOverride : super._getGuardian();
    }

    function _getTokenDockRouter() internal view override returns (address) {
        return dockOverride != address(0) ? dockOverride : super._getTokenDockRouter();
    }

    function _isAuthorizedHook(address caller) internal view returns (bool) {
        return caller == v2Pool || (authorizedRouter != address(0) && caller == authorizedRouter);
    }

    function setAuthorizedRouter(address router_) external onlyGuardian {
        authorizedRouter = router_;
        emit AuthorizedRouterSet(router_);
    }

    function DOMAIN_SEPARATOR() public view returns (bytes32) {
        return keccak256(
            abi.encode(EIP712_DOMAIN_TYPEHASH, EIP712_NAME_HASH, EIP712_VERSION_HASH, block.chainid, address(this))
        );
    }

    function totalRewardWeight() external view returns (uint256) {
        return totalDirectWeight + totalZkVolume;
    }

    function zkRewardTokenBucket() external pure returns (uint256) {
        return 0; // Pure single-asset ERC-4626 quote pool (Audit C-01)
    }

    function bindPool(address pool_) external {
        if (msg.sender != launcher) revert Unauthorized();
        if (v2Pool != address(0)) revert PoolAlreadyBound();
        if (pool_ == address(0)) revert ZeroAddress();
        v2Pool = pool_;
        uint256 initialReserve = _readSyncedPoolTokenReserve(pool_);
        lastEpochReserveSnapshot = initialReserve > 0 ? initialReserve : PoodfunGhostMath.POOL_TOKEN;
        emit PoolBound(pool_, lastEpochReserveSnapshot);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // IStrategy: Deposit 200M Guarded Supply in Flap TokenDockRouter
    // ─────────────────────────────────────────────────────────────────────────

    function initializeDistribution(address token_, uint256 amount, bytes calldata, bytes32)
        external
        override
        onlyHub
    {
        if (distributionInitialized || token_ != taxToken || amount != PoodfunGhostMath.RESERVE_TOKEN) {
            revert InvalidDistribution();
        }
        distributionInitialized = true;

        uint256 beforeBal = IERC20(token_).balanceOf(address(this));
        token_.safeTransferFrom(msg.sender, address(this), amount);
        if (IERC20(token_).balanceOf(address(this)) - beforeBal != amount) revert InvalidDistribution();

        address dock = _getTokenDockRouter();
        token_.safeApproveWithRetry(dock, amount);
        ITokenDock(dock).deposit(token_, amount);

        emit FlapDistributionInitialized(token_, amount);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Universal Balance-Delta Tax Revenue (2300-Gas Safe receive() — Audit H-04!)
    // ─────────────────────────────────────────────────────────────────────────

    receive() external payable {}

    function sync() external {
        _sync();
    }

    function _currentQuoteBalance() internal view returns (uint256) {
        return quoteToken == address(0) ? address(this).balance : IERC20(quoteToken).balanceOf(address(this));
    }

    function _distributeTraderQuote(uint256 traderPart) internal {
        uint256 toDist = traderPart + unallocatedTraderQuote;
        if (toDist == 0) return;

        bool hasDirect = totalDirectWeight > 0;
        bool hasZk = totalZkRewardShares > 0 && totalZkVolume > 0;

        if (!hasDirect && !hasZk) {
            unallocatedTraderQuote = toDist;
            return;
        }
        unallocatedTraderQuote = 0;

        if (!hasDirect) {
            zkRewardQuoteBucket += toDist;
        } else if (!hasZk) {
            accQuotePerDirectWeight += PoodfunGhostMath.mulDiv(toDist, ACC_PRECISION, totalDirectWeight);
        } else {
            uint256 zkPart = PoodfunGhostMath.mulDiv(toDist, totalZkVolume, totalDirectWeight + totalZkVolume);
            uint256 dirPart = toDist - zkPart;
            zkRewardQuoteBucket += zkPart;
            accQuotePerDirectWeight += PoodfunGhostMath.mulDiv(dirPart, ACC_PRECISION, totalDirectWeight);
        }
    }

    function _syncDirectTokenVesting() internal {
        if (totalDirectWeight == 0 || traderVestingStartedAt == 0) return;
        uint256 elapsed = block.timestamp > traderVestingStartedAt ? block.timestamp - traderVestingStartedAt : 0;
        uint256 totalShouldUnlock = PoodfunGhostMath.linearUnlocked(
            PoodfunGhostMath.TRADER_REWARD_TOKENS, elapsed, vestingDuration
        );
        if (totalShouldUnlock > traderTokensAccounted) {
            uint256 deltaTok = totalShouldUnlock - traderTokensAccounted;
            traderTokensAccounted = totalShouldUnlock;
            accTokenPerDirectWeight += PoodfunGhostMath.mulDiv(deltaTok, ACC_PRECISION, totalDirectWeight);
        }
    }

    function _sync() internal {
        _syncDirectTokenVesting();
        uint256 bal = _currentQuoteBalance();
        if (bal <= accountedQuote) {
            // Audit L-01: flush unallocated quote even when no fresh balance delta arrived
            if (unallocatedTraderQuote > 0) _distributeTraderQuote(0);
            return;
        }

        uint256 delta = bal - accountedQuote;
        accountedQuote = bal;
        totalRevenue += delta;

        uint256 creatorPart = PoodfunGhostMath.mulDiv(delta, CREATOR_VAULT_BPS, BPS);
        uint256 platformPart = PoodfunGhostMath.mulDiv(delta, PLATFORM_VAULT_BPS, BPS);
        uint256 traderPart = delta - creatorPart - platformPart;

        creatorRevenueAccrued += creatorPart;
        traderRevenueAccrued += traderPart;
        platformRevenueAccrued += platformPart;

        _distributeTraderQuote(traderPart);

        emit RevenueRecognized(delta, creatorPart, traderPart, platformPart);
    }

    function _previewLiveBuckets()
        internal
        view
        returns (
            uint256 curCreatorAccrued,
            uint256 curAccDirQuote,
            uint256 curAccDirToken,
            uint256 curZkQuoteBucket
        )
    {
        curCreatorAccrued = creatorRevenueAccrued;
        curAccDirQuote = accQuotePerDirectWeight;
        curAccDirToken = accTokenPerDirectWeight;
        curZkQuoteBucket = zkRewardQuoteBucket;

        bool hasDirect = totalDirectWeight > 0;
        bool hasZk = totalZkRewardShares > 0 && totalZkVolume > 0;

        uint256 bal = _currentQuoteBalance();
        uint256 tPart = unallocatedTraderQuote;
        if (bal > accountedQuote) {
            uint256 delta = bal - accountedQuote;
            uint256 cPart = PoodfunGhostMath.mulDiv(delta, CREATOR_VAULT_BPS, BPS);
            uint256 pPart = PoodfunGhostMath.mulDiv(delta, PLATFORM_VAULT_BPS, BPS);
            curCreatorAccrued += cPart;
            tPart += delta - cPart - pPart;
        }
        if (tPart > 0) {
            if (!hasDirect && hasZk) {
                curZkQuoteBucket += tPart;
            } else if (hasDirect && !hasZk) {
                curAccDirQuote += PoodfunGhostMath.mulDiv(tPart, ACC_PRECISION, totalDirectWeight);
            } else if (hasDirect && hasZk) {
                uint256 zkPart = PoodfunGhostMath.mulDiv(tPart, totalZkVolume, totalDirectWeight + totalZkVolume);
                curZkQuoteBucket += zkPart;
                curAccDirQuote += PoodfunGhostMath.mulDiv(tPart - zkPart, ACC_PRECISION, totalDirectWeight);
            }
        }

        if (hasDirect && traderVestingStartedAt > 0) {
            uint256 elapsed = block.timestamp > traderVestingStartedAt ? block.timestamp - traderVestingStartedAt : 0;
            uint256 totalShouldUnlock = PoodfunGhostMath.linearUnlocked(
                PoodfunGhostMath.TRADER_REWARD_TOKENS, elapsed, vestingDuration
            );
            if (totalShouldUnlock > traderTokensAccounted) {
                curAccDirToken += PoodfunGhostMath.mulDiv(
                    totalShouldUnlock - traderTokensAccounted, ACC_PRECISION, totalDirectWeight
                );
            }
        }
    }

    function _payoutQuote(address to, uint256 amount) internal {
        if (amount == 0) return;
        accountedQuote -= amount;
        if (quoteToken == address(0)) {
            to.safeTransferETH(amount);
        } else {
            quoteToken.safeTransfer(to, amount);
        }
    }

    function _payoutDockedTokens(address to, uint256 amount) internal {
        if (amount == 0) return;
        ITokenDock(_getTokenDockRouter()).withdraw(taxToken, amount, to);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Pool Hooks: Direct Trader Loyalty & Pure Single-Asset ERC-4626 ZK Quote Rewards
    // ─────────────────────────────────────────────────────────────────────────

    function recordDirectBuyReward(address trader, uint256 quoteWeight) external nonReentrant {
        if (!_isAuthorizedHook(msg.sender)) revert Unauthorized();
        if (trader == address(0) || quoteWeight < MIN_QUALIFY_BUY_WEIGHT) return;
        _sync();

        TraderRewardPosition storage pos = directRewards[trader];
        if (pos.weight > 0) {
            uint256 earnedQ = PoodfunGhostMath.mulDiv(pos.weight, accQuotePerDirectWeight, ACC_PRECISION);
            if (earnedQ > pos.quoteDebt) pos.pendingQuote += earnedQ - pos.quoteDebt;
            uint256 earnedT = PoodfunGhostMath.mulDiv(pos.weight, accTokenPerDirectWeight, ACC_PRECISION);
            if (earnedT > pos.tokenDebt) pos.pendingToken += earnedT - pos.tokenDebt;
        }

        // Audit H-06: Anchor 150M token vesting to first qualifying buy so 0 back-dated tokens are ever sniped!
        if (traderVestingStartedAt == 0) {
            traderVestingStartedAt = uint64(block.timestamp);
        }

        // Audit H-01: Set pos.quoteDebt BEFORE flushing unallocatedTraderQuote so first buyer never freezes funds!
        uint256 preAccQ = accQuotePerDirectWeight;
        uint256 preAccT = accTokenPerDirectWeight;

        totalDirectWeight += quoteWeight;
        pos.weight += quoteWeight;
        pos.quoteDebt = PoodfunGhostMath.mulDiv(pos.weight, preAccQ, ACC_PRECISION);
        pos.tokenDebt = PoodfunGhostMath.mulDiv(pos.weight, preAccT, ACC_PRECISION);

        if (unallocatedTraderQuote > 0) _distributeTraderQuote(0);

        emit DirectRewardRecorded(trader, quoteWeight);
    }

    /// @notice Record a ZK Private Buy's pure single-asset ERC-4626 quote-fee reward shares inside PoodfunZkShieldedPool.
    ///         - Audit C-01: Pure quote-fee bucket (no exogenous time-vested token dilution!)
    ///         - Audit C-02: Virtual offset (1e6) + NO `rewardShares = 1` floor + minimum buy threshold
    ///         - Audit C-04: Pro-rata `totalZkVolume` tracked cleanly and burned on `claimZkReward`
    function recordZkBuyReward(uint256 rewardSecretHash, uint256 quoteWeight)
        external
        payable
        nonReentrant
        returns (uint32 rewardLeafIndex, uint256 rewardCommitment, uint256 rewardShares)
    {
        if (!_isAuthorizedHook(msg.sender)) revert Unauthorized();
        if (quoteToken != address(0) && msg.value > 0) revert UnexpectedNativeValue();
        if (rewardSecretHash == 0 || quoteWeight < MIN_QUALIFY_BUY_WEIGHT) revert InvalidNote();

        _syncDirectTokenVesting();

        uint256 bal = _currentQuoteBalance();
        uint256 delta = bal > accountedQuote ? bal - accountedQuote : 0;
        uint256 traderPart = 0;
        if (delta > 0) {
            accountedQuote = bal;
            totalRevenue += delta;

            uint256 creatorPart = PoodfunGhostMath.mulDiv(delta, CREATOR_VAULT_BPS, BPS);
            uint256 platformPart = PoodfunGhostMath.mulDiv(delta, PLATFORM_VAULT_BPS, BPS);
            traderPart = delta - creatorPart - platformPart;

            creatorRevenueAccrued += creatorPart;
            traderRevenueAccrued += traderPart;
            platformRevenueAccrued += platformPart;
            emit RevenueRecognized(delta, creatorPart, traderPart, platformPart);
        }

        uint256 newTotalVol = totalDirectWeight + totalZkVolume + quoteWeight;
        uint256 buyerOwnSlice = traderPart > 0 ? PoodfunGhostMath.mulDiv(traderPart, quoteWeight, newTotalVol) : 0;
        if (buyerOwnSlice == 0) revert InvalidZkShares();
        uint256 remainderTrader = traderPart - buyerOwnSlice;

        // Credit existing Direct & ZK holders BEFORE minting new shares (0% dilution!)
        if (remainderTrader > 0) {
            if (totalDirectWeight == 0 && totalZkRewardShares == 0) {
                buyerOwnSlice += remainderTrader;
            } else {
                _distributeTraderQuote(remainderTrader);
            }
        }

        // Pure single-asset ERC-4626 share pricing with virtual offset (Audit C-01 & C-02!)
        uint256 oldBucket = zkRewardQuoteBucket;
        if (totalZkRewardShares == 0) {
            uint256 pendingUnalloc = unallocatedTraderQuote;
            if (pendingUnalloc > 0) unallocatedTraderQuote = 0;
            uint256 seedAssets = buyerOwnSlice + pendingUnalloc;
            rewardShares = seedAssets;
            zkRewardQuoteBucket += seedAssets;
        } else {
            rewardShares = PoodfunGhostMath.mulDiv(
                buyerOwnSlice, totalZkRewardShares + VIRTUAL_SHARES, oldBucket + VIRTUAL_ASSETS
            );
            if (rewardShares == 0) revert InvalidZkShares();
            zkRewardQuoteBucket += buyerOwnSlice;
        }
        if (rewardShares > MAX_ZK_SHARES) revert InvalidZkShares();

        totalZkRewardShares += rewardShares;
        totalZkVolume += quoteWeight;
        zkRewardNoteCount += 1;

        (rewardLeafIndex, rewardCommitment) = IPoodfunZkShieldedPool(zkPool).mintRewardNote(
            rewardSecretHash, rewardShares
        );

        emit ZkRewardRecorded(rewardLeafIndex, rewardCommitment, quoteWeight, rewardShares);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Hardened Synced V2 Pool Reserve Liquidity-Guarded Epoch Checkpoint (<= 2.00%/24h)
    // Audit H-03 + M-02: Symmetric +-25%/day reserve clamp scaled by epochDuration!
    // ─────────────────────────────────────────────────────────────────────────

    function _readSyncedPoolTokenReserve(address poolAddr) internal view returns (uint256) {
        try IPancakeV2PairLike(poolAddr).token0() returns (address t0) {
            try IPancakeV2PairLike(poolAddr).getReserves() returns (uint112 r0, uint112 r1, uint32) {
                if (t0 == taxToken) return uint256(r0);
                try IPancakeV2PairLike(poolAddr).token1() returns (address t1) {
                    if (t1 == taxToken) return uint256(r1);
                } catch {}
            } catch {}
        } catch {
            try IPoodfunAmmPoolLike(poolAddr).reserveToken() returns (uint256 rTok) {
                return rTok;
            } catch {}
        }
        return IERC20(taxToken).balanceOf(poolAddr);
    }

    function _computeEffectiveReserve(uint256 liveSynced, uint256 prev) internal view returns (uint256 effective) {
        if (liveSynced == 0) return 0;
        // Scale max reserve step proportionally to epochDuration / 1 day (Audit M-02 & H-03)
        uint256 stepBps = epochDuration >= 1 days ? 2500 : PoodfunGhostMath.mulDiv(2500, epochDuration, 1 days);
        if (stepBps < 10) stepBps = 10; // >= 0.1% per short epoch
        if (stepBps > 2500) stepBps = 2500;

        uint256 upperByPct = PoodfunGhostMath.mulDiv(prev, BPS + stepBps, BPS);
        uint256 maxAllowed = upperByPct > prev + 1 ether ? upperByPct : prev + 1 ether;
        if (maxAllowed > PoodfunGhostMath.POOL_TOKEN) maxAllowed = PoodfunGhostMath.POOL_TOKEN;

        // Symmetric downward clamp blocks single-block flash-crush DoS (Audit H-03)
        uint256 minAllowed = PoodfunGhostMath.mulDiv(prev, BPS - stepBps, BPS);

        effective = liveSynced;
        if (effective > maxAllowed) effective = maxAllowed;
        if (effective < minAllowed) effective = minAllowed;
    }

    function _previewEpochCaps()
        internal
        view
        returns (
            uint256 ep,
            uint256 effectiveReserve,
            uint256 totalCap,
            uint256 creatorCap,
            uint256 creatorRem,
            uint256 traderRem
        )
    {
        if (v2Pool == address(0)) return (0, 0, 0, 0, 0, 0);
        ep = (block.timestamp / epochDuration) + 1;
        if (ep == currentEpoch && currentEpoch != 0) {
            effectiveReserve = currentEpochTotalCap == 0 ? 0 : lastEpochReserveSnapshot;
            totalCap = currentEpochTotalCap;
            creatorCap = currentEpochCreatorCap;
            creatorRem = currentEpochCreatorCap > currentEpochCreatorClaimed
                ? currentEpochCreatorCap - currentEpochCreatorClaimed
                : 0;
            traderRem = currentEpochTraderCap > currentEpochTraderClaimed
                ? currentEpochTraderCap - currentEpochTraderClaimed
                : 0;
        } else {
            uint256 liveSynced = _readSyncedPoolTokenReserve(v2Pool);
            uint256 prev = lastEpochReserveSnapshot > 0 ? lastEpochReserveSnapshot : PoodfunGhostMath.POOL_TOKEN;
            effectiveReserve = _computeEffectiveReserve(liveSynced, prev);
            totalCap = PoodfunGhostMath.epochLiquidityCeiling(effectiveReserve, epochDuration);
            creatorCap = PoodfunGhostMath.mulDiv(totalCap, PoodfunGhostMath.CREATOR_TOKENS, PoodfunGhostMath.RESERVE_TOKEN);
            creatorRem = creatorCap;
            traderRem = totalCap - creatorCap;
        }
    }

    function _ensureEpochCheckpointed() internal returns (uint256 ep) {
        if (v2Pool == address(0)) revert PoolNotBound();
        ep = (block.timestamp / epochDuration) + 1;
        if (ep != currentEpoch) {
            (, uint256 effectiveReserve, uint256 totalCap, uint256 creatorCap,,) = _previewEpochCaps();
            currentEpoch = ep;
            if (effectiveReserve > 0) lastEpochReserveSnapshot = effectiveReserve;
            currentEpochTotalCap = totalCap;
            currentEpochCreatorCap = creatorCap;
            currentEpochTraderCap = totalCap - creatorCap;
            currentEpochCreatorClaimed = 0;
            currentEpochTraderClaimed = 0;
            emit EpochLiquidityCheckpointed(ep, effectiveReserve, totalCap);
        }
    }

    function previewEpochLiquidityGuard()
        public
        view
        returns (uint256 effectivePoolReserve, uint256 epochGlobalCap, uint256 epochUsed, uint256 epochRemaining)
    {
        (uint256 ep, uint256 eff, uint256 totalCap,,,) = _previewEpochCaps();
        effectivePoolReserve = eff;
        epochGlobalCap = totalCap;
        epochUsed = (ep == currentEpoch && currentEpoch != 0)
            ? currentEpochCreatorClaimed + currentEpochTraderClaimed
            : 0;
        epochRemaining = epochGlobalCap > epochUsed ? epochGlobalCap - epochUsed : 0;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Direct & ZK-SNARK Private Trader Reward Claims
    // ─────────────────────────────────────────────────────────────────────────

    function previewDirectTraderReward(address trader)
        external
        view
        returns (uint256 claimableQuote, uint256 rawPendingTokens, uint256 guardedTokens, uint256 weight)
    {
        TraderRewardPosition storage pos = directRewards[trader];
        weight = pos.weight;
        if (weight == 0 && pos.pendingQuote == 0 && pos.pendingToken == 0) return (0, 0, 0, 0);

        (, uint256 curQ, uint256 curT,) = _previewLiveBuckets();
        uint256 earnedQ = PoodfunGhostMath.mulDiv(weight, curQ, ACC_PRECISION);
        uint256 earnedT = PoodfunGhostMath.mulDiv(weight, curT, ACC_PRECISION);
        claimableQuote = pos.pendingQuote + (earnedQ > pos.quoteDebt ? earnedQ - pos.quoteDebt : 0);
        rawPendingTokens = pos.pendingToken + (earnedT > pos.tokenDebt ? earnedT - pos.tokenDebt : 0);

        (,,,,, uint256 traderRem) = _previewEpochCaps();
        guardedTokens = rawPendingTokens > traderRem ? traderRem : rawPendingTokens;
    }

    function previewZkRewardForShares(uint256 shares)
        external
        view
        returns (uint256 claimableQuote, uint256 rawTokens, uint256 guardedTokens)
    {
        if (shares == 0 || totalZkRewardShares == 0) return (0, 0, 0);
        uint256 effShares = shares > totalZkRewardShares ? totalZkRewardShares : shares;
        (,,, uint256 curZkQ) = _previewLiveBuckets();
        claimableQuote = PoodfunGhostMath.mulDiv(curZkQ, effShares, totalZkRewardShares);
        return (claimableQuote, 0, 0);
    }

    /// @notice Direct 1-click Trader Reward claim for Standard buyers (Strict CEI — Audit M-04!).
    function claimDirectReward(address recipient) external nonReentrant returns (uint256 quotePaid, uint256 tokensPaid) {
        if (recipient == address(0)) revert ZeroAddress();
        _sync();

        TraderRewardPosition storage pos = directRewards[msg.sender];
        uint256 earnedQ = PoodfunGhostMath.mulDiv(pos.weight, accQuotePerDirectWeight, ACC_PRECISION);
        uint256 earnedT = PoodfunGhostMath.mulDiv(pos.weight, accTokenPerDirectWeight, ACC_PRECISION);

        uint256 dueQ = pos.pendingQuote + (earnedQ > pos.quoteDebt ? earnedQ - pos.quoteDebt : 0);
        uint256 dueT = pos.pendingToken + (earnedT > pos.tokenDebt ? earnedT - pos.tokenDebt : 0);

        uint256 cappedT = 0;
        if (dueT > 0) {
            _ensureEpochCheckpointed();
            uint256 rem = currentEpochTraderCap > currentEpochTraderClaimed
                ? currentEpochTraderCap - currentEpochTraderClaimed
                : 0;
            cappedT = dueT > rem ? rem : dueT;
        }

        if (dueQ == 0 && cappedT == 0) {
            if (dueT > 0) revert LiquidityEpochCapReached(0);
            revert NothingToClaim();
        }

        // Strict Checks-Effects-Interactions: ALL state updates BEFORE any external transfer!
        pos.quoteDebt = earnedQ;
        pos.tokenDebt = earnedT;
        pos.pendingQuote = 0;
        pos.pendingToken = dueT - cappedT;

        if (dueQ > 0) {
            pos.claimedQuote += dueQ;
            totalTraderQuoteClaimed += dueQ;
            quotePaid = dueQ;
        }
        if (cappedT > 0) {
            pos.claimedTokens += cappedT;
            currentEpochTraderClaimed += cappedT;
            totalTraderTokensClaimed += cappedT;
            tokensPaid = cappedT;
        }

        if (quotePaid > 0) _payoutQuote(recipient, quotePaid);
        if (tokensPaid > 0) _payoutDockedTokens(recipient, tokensPaid);

        emit DirectRewardClaimed(msg.sender, recipient, quotePaid, tokensPaid);
    }

    /// @notice TRUE Unlinked Groth16 ZK-SNARK Private Quote Fee Reward Claim.
    ///         - Audit C-01/C-03: Pays pure single-asset Quote Fees (zero token confiscation / zero epoch front-run grief!)
    ///         - Audit C-04: Proportionally decrements `totalZkVolume` on every claim (blocks vampire attacks!)
    function claimZkReward(
        uint256[2] calldata pA,
        uint256[2][2] calldata pB,
        uint256[2] calldata pC,
        uint256 root,
        uint256 nullifierHash,
        uint256 withdrawShares,
        uint256 changeCommitment,
        address recipient,
        address relayer,
        uint16 relayerFeeBps
    ) external nonReentrant returns (uint256 quotePaid, uint256 tokensPaid, uint32 changeLeafIndex) {
        if (recipient == address(0)) revert ZeroAddress();
        if (withdrawShares == 0 || withdrawShares > totalZkRewardShares) revert InvalidZkShares();

        _sync();

        changeLeafIndex = IPoodfunZkShieldedPool(zkPool).consumeRewardNoteProof(
            pA,
            pB,
            pC,
            root,
            nullifierHash,
            withdrawShares,
            changeCommitment,
            recipient,
            relayer,
            relayerFeeBps,
            msg.sender
        );

        uint256 dueQ = PoodfunGhostMath.mulDiv(zkRewardQuoteBucket, withdrawShares, totalZkRewardShares);
        if (dueQ == 0) revert NothingToClaim();

        // Audit C-04: Proportionally burn totalZkVolume BEFORE decrementing totalZkRewardShares!
        uint256 volBurned = (withdrawShares == totalZkRewardShares)
            ? totalZkVolume
            : PoodfunGhostMath.mulDiv(totalZkVolume, withdrawShares, totalZkRewardShares);
        totalZkVolume -= volBurned;
        zkRewardQuoteBucket -= dueQ;
        totalZkRewardShares -= withdrawShares;

        uint256 appliedBps = 0;
        if (msg.sender != recipient && relayerFeeBps > 0) {
            appliedBps = relayerFeeBps > MAX_RELAYER_FEE_BPS ? MAX_RELAYER_FEE_BPS : relayerFeeBps;
        }

        uint256 relQ = appliedBps > 0 ? PoodfunGhostMath.mulDiv(dueQ, appliedBps, BPS) : 0;
        quotePaid = dueQ - relQ;
        tokensPaid = 0;
        totalTraderQuoteClaimed += dueQ;

        if (quotePaid > 0) _payoutQuote(recipient, quotePaid);
        if (relQ > 0) _payoutQuote(msg.sender, relQ);

        emit ZkRewardClaimed(nullifierHash, recipient, quotePaid, 0, relQ, 0, changeCommitment, changeLeafIndex);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Creator Private Ghost Notes: EIP-712 Stealth Gradual Claim & Split
    // ─────────────────────────────────────────────────────────────────────────

    function _loadOrInitNote(uint256 noteId) internal returns (CreatorNoteState storage st) {
        st = _creatorNotes[noteId];
        if (!st.initialized) {
            if (noteId >= baseNoteCount) revert InvalidNote();
            (bytes32 comm, uint256 qAmt, uint256 tAlloc) = IPoodfunLauncherView(launcher).getNote(noteId);
            st.initialized = true;
            st.commitment = comm;
            st.quoteAmount = qAmt;
            st.tokenAllocation = tAlloc;
        }
        if (st.retired) revert NoteRetired();
    }

    function getNoteState(uint256 noteId)
        public
        view
        returns (
            bytes32 commitment,
            uint256 quoteAmount,
            uint256 tokenAllocation,
            uint256 claimedQuote,
            uint256 claimedTokens,
            uint256 nonce,
            bool retired
        )
    {
        CreatorNoteState storage st = _creatorNotes[noteId];
        if (st.initialized) {
            return (
                st.commitment,
                st.quoteAmount,
                st.tokenAllocation,
                st.claimedQuote,
                st.claimedTokens,
                st.nonce,
                st.retired
            );
        }
        if (noteId >= baseNoteCount) revert InvalidNote();
        (commitment, quoteAmount, tokenAllocation) = IPoodfunLauncherView(launcher).getNote(noteId);
        return (commitment, quoteAmount, tokenAllocation, 0, 0, 0, false);
    }

    function previewNoteClaimable(uint256 noteId)
        external
        view
        returns (
            uint256 claimableQuote,
            uint256 rawVestedTokens,
            uint256 liquidityGuardedTokens,
            uint256 unlockedProgressBps
        )
    {
        (, uint256 qAmt, uint256 tAlloc, uint256 cQuote, uint256 cTok,, bool retired) = getNoteState(noteId);
        if (retired) return (0, 0, 0, 0);

        (uint256 curCreatorAccrued,,,) = _previewLiveBuckets();
        uint256 entitledQuote = PoodfunGhostMath.mulDiv(curCreatorAccrued, qAmt, targetRaise);
        claimableQuote = entitledQuote > cQuote ? entitledQuote - cQuote : 0;

        uint256 elapsed = block.timestamp > launchedAt ? block.timestamp - launchedAt : 0;
        unlockedProgressBps = PoodfunGhostMath.linearUnlockedBps(elapsed, vestingDuration);
        uint256 totalUnlockedTok = PoodfunGhostMath.linearUnlocked(tAlloc, elapsed, vestingDuration);
        rawVestedTokens = totalUnlockedTok > cTok ? totalUnlockedTok - cTok : 0;

        (uint256 ep,,, uint256 creatorCap, uint256 creatorRem,) = _previewEpochCaps();
        if (tAlloc == 0 || creatorCap == 0) return (claimableQuote, rawVestedTokens, 0, unlockedProgressBps);

        uint256 noteCap = PoodfunGhostMath.mulDiv(creatorCap, tAlloc, PoodfunGhostMath.CREATOR_TOKENS);
        if (noteCap == 0) noteCap = 1;
        CreatorNoteState storage st = _creatorNotes[noteId];
        uint256 usedByNote = (st.initialized && st.lastClaimEpoch == ep) ? st.claimedTokensInEpoch : 0;
        uint256 noteRem = noteCap > usedByNote ? noteCap - usedByNote : 0;
        uint256 allowed = noteRem < creatorRem ? noteRem : creatorRem;
        liquidityGuardedTokens = rawVestedTokens > allowed ? allowed : rawVestedTokens;
    }

    function claimNoteGradual(
        uint256 noteId,
        bytes32 salt,
        address recipient,
        uint16 maxRelayerFeeBps,
        uint256 deadline,
        bytes calldata signature
    ) external nonReentrant returns (uint256 quotePaid, uint256 tokensPaid) {
        if (recipient == address(0)) revert ZeroAddress();
        if (block.timestamp > deadline) revert SignatureExpired();

        _sync();
        CreatorNoteState storage st = _loadOrInitNote(noteId);

        bytes32 structHash = keccak256(
            abi.encode(CLAIM_TYPEHASH, noteId, st.nonce, recipient, maxRelayerFeeBps, deadline)
        );
        address recovered = ECDSA.recover(ECDSA.toTypedDataHash(DOMAIN_SEPARATOR(), structHash), signature);
        if (keccak256(abi.encode(recovered, salt)) != st.commitment) revert InvalidStealthSignature();
        st.nonce += 1;

        uint256 entitledQuote = PoodfunGhostMath.mulDiv(creatorRevenueAccrued, st.quoteAmount, targetRaise);
        uint256 dueQuote = entitledQuote > st.claimedQuote ? entitledQuote - st.claimedQuote : 0;

        uint256 elapsed = block.timestamp > launchedAt ? block.timestamp - launchedAt : 0;
        uint256 unlockedTok = PoodfunGhostMath.linearUnlocked(st.tokenAllocation, elapsed, vestingDuration);
        uint256 dueTokens = unlockedTok > st.claimedTokens ? unlockedTok - st.claimedTokens : 0;

        uint256 cappedTokens = 0;
        if (dueTokens > 0) {
            uint256 ep = _ensureEpochCheckpointed();
            if (st.lastClaimEpoch != ep) {
                st.lastClaimEpoch = ep;
                st.claimedTokensInEpoch = 0;
            }
            uint256 noteCap = PoodfunGhostMath.mulDiv(
                currentEpochCreatorCap, st.tokenAllocation, PoodfunGhostMath.CREATOR_TOKENS
            );
            if (noteCap == 0 && currentEpochCreatorCap > 0) noteCap = 1;
            uint256 noteRem = noteCap > st.claimedTokensInEpoch ? noteCap - st.claimedTokensInEpoch : 0;
            uint256 globalRem = currentEpochCreatorCap > currentEpochCreatorClaimed
                ? currentEpochCreatorCap - currentEpochCreatorClaimed
                : 0;
            uint256 allowed = noteRem < globalRem ? noteRem : globalRem;
            cappedTokens = dueTokens > allowed ? allowed : dueTokens;
        }

        if (dueQuote == 0 && cappedTokens == 0) {
            if (dueTokens > 0) revert LiquidityEpochCapReached(0);
            revert NothingToClaim();
        }

        uint256 appliedBps = 0;
        if (msg.sender != recipient && maxRelayerFeeBps > 0) {
            appliedBps = maxRelayerFeeBps > MAX_RELAYER_FEE_BPS ? MAX_RELAYER_FEE_BPS : maxRelayerFeeBps;
        }

        uint256 relQ = 0;
        if (dueQuote > 0) {
            st.claimedQuote += dueQuote;
            if (appliedBps > 0) relQ = PoodfunGhostMath.mulDiv(dueQuote, appliedBps, BPS);
            quotePaid = dueQuote - relQ;
        }
        uint256 relT = 0;
        if (cappedTokens > 0) {
            st.claimedTokens += cappedTokens;
            st.claimedTokensInEpoch += cappedTokens;
            currentEpochCreatorClaimed += cappedTokens;
            totalCreatorTokensClaimed += cappedTokens;
            if (appliedBps > 0) relT = PoodfunGhostMath.mulDiv(cappedTokens, appliedBps, BPS);
            tokensPaid = cappedTokens - relT;
        }

        if (quotePaid > 0) _payoutQuote(recipient, quotePaid);
        if (relQ > 0) _payoutQuote(msg.sender, relQ);
        if (tokensPaid > 0) _payoutDockedTokens(recipient, tokensPaid);
        if (relT > 0) _payoutDockedTokens(msg.sender, relT);

        emit StealthNoteClaimed(noteId, recipient, quotePaid, tokensPaid, relQ, relT);
    }

    function splitNote(
        uint256 noteId,
        bytes32 salt,
        uint16 splitBpsA,
        bytes32 newCommitmentA,
        bytes32 newCommitmentB,
        uint256 deadline,
        bytes calldata signature
    ) external nonReentrant returns (uint256 childIdA, uint256 childIdB) {
        if (splitBpsA == 0 || splitBpsA >= BPS) revert InvalidSplitBps();
        if (newCommitmentA == bytes32(0) || newCommitmentB == bytes32(0)) revert InvalidNote();
        if (block.timestamp > deadline) revert SignatureExpired();

        CreatorNoteState storage parent = _loadOrInitNote(noteId);

        bytes32 structHash = keccak256(
            abi.encode(SPLIT_TYPEHASH, noteId, parent.nonce, splitBpsA, newCommitmentA, newCommitmentB, deadline)
        );
        address recovered = ECDSA.recover(ECDSA.toTypedDataHash(DOMAIN_SEPARATOR(), structHash), signature);
        if (keccak256(abi.encode(recovered, salt)) != parent.commitment) revert InvalidStealthSignature();

        uint256 pQ = parent.quoteAmount;
        uint256 pT = parent.tokenAllocation;
        uint256 qA = PoodfunGhostMath.mulDiv(pQ, splitBpsA, BPS);
        uint256 qB = pQ - qA;
        uint256 tA = PoodfunGhostMath.mulDiv(pT, splitBpsA, BPS);
        uint256 tB = pT - tA;
        if (qA == 0 || qB == 0 || tA == 0 || tB == 0) revert InvalidSplitBps();

        uint256 cqA = PoodfunGhostMath.mulDivUp(parent.claimedQuote, qA, pQ);
        uint256 cqB = PoodfunGhostMath.mulDivUp(parent.claimedQuote, qB, pQ);
        uint256 ctA = PoodfunGhostMath.mulDivUp(parent.claimedTokens, tA, pT);
        uint256 ctB = PoodfunGhostMath.mulDivUp(parent.claimedTokens, tB, pT);
        uint256 epUsedA = PoodfunGhostMath.mulDivUp(parent.claimedTokensInEpoch, tA, pT);
        uint256 epUsedB = PoodfunGhostMath.mulDivUp(parent.claimedTokensInEpoch, tB, pT);
        uint256 lastEp = parent.lastClaimEpoch;

        parent.retired = true;
        parent.nonce += 1;

        childIdA = nextSplitNoteId++;
        childIdB = nextSplitNoteId++;

        _creatorNotes[childIdA] = CreatorNoteState({
            initialized: true,
            retired: false,
            commitment: newCommitmentA,
            quoteAmount: qA,
            tokenAllocation: tA,
            claimedQuote: cqA,
            claimedTokens: ctA,
            nonce: 0,
            lastClaimEpoch: lastEp,
            claimedTokensInEpoch: epUsedA
        });
        _creatorNotes[childIdB] = CreatorNoteState({
            initialized: true,
            retired: false,
            commitment: newCommitmentB,
            quoteAmount: qB,
            tokenAllocation: tB,
            claimedQuote: cqB,
            claimedTokens: ctB,
            nonce: 0,
            lastClaimEpoch: lastEp,
            claimedTokensInEpoch: epUsedB
        });

        emit GhostNoteSplit(noteId, childIdA, childIdB, splitBpsA);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Platform Treasury 10% Vault Share Claim (with Guardian fallback — Audit M-06)
    // ─────────────────────────────────────────────────────────────────────────

    function claimPlatform() external nonReentrant returns (uint256 quoteAmt) {
        if (msg.sender != platformTreasury && msg.sender != _getGuardian()) revert Unauthorized();
        _sync();
        quoteAmt = platformRevenueAccrued > platformRevenueClaimed
            ? platformRevenueAccrued - platformRevenueClaimed
            : 0;
        if (quoteAmt == 0) revert NothingToClaim();
        platformRevenueClaimed += quoteAmt;
        _payoutQuote(platformTreasury, quoteAmt);
        emit PlatformClaimed(platformTreasury, quoteAmt);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Canonical Flap Self-Describing Spec (`description()` + `vaultUISchema()`)
    // Audit M-01: Exact ABI inputs & empty outputs for write methods per IVaultSchemas
    // ─────────────────────────────────────────────────────────────────────────

    function description() public view override returns (string memory) {
        return string.concat(
            "PoodfunGhostVault v3.1.0 (Groth16 ZK-SNARK): 2.0% tax (85% Vault: 50% Creator Private Notes / 40% Direct & ERC-4626 ZK Trader Quote Rewards / 10% Platform; 15% Burn/Flap). 800M V2 Pool + 200M TokenDock guarded <=2.00%/24h. Revenue: ",
            totalRevenue.toString(),
            " wei; ZK Reward Notes: ",
            zkRewardNoteCount.toString()
        );
    }

    function vaultUISchema() public pure override returns (VaultUISchema memory schema) {
        schema.vaultType = "PoodfunGhostVaultV3Zk";
        schema.description =
            "Audit-hardened Groth16 ZK-SNARK vault: 2.0% tax, pure ERC-4626 ZK quote rewards (zero sniping), Direct 150M loyalty rewards, EIP-712 Creator Notes, and symmetric <=2%/24h anti-dump guard.";

        schema.methods = new VaultMethodSchema[](4);
        schema.methods[0] = VaultMethodSchema({
            name: "claimDirectReward",
            description: "Claim direct Trader quote fees & guarded 150M loyalty tokens.",
            inputs: _oneAddr("recipient", "Destination wallet"),
            outputs: new FieldDescriptor[](0),
            approvals: new ApproveAction[](0),
            isInputArray: false,
            isOutputArray: false,
            isWriteMethod: true
        });
        schema.methods[1] = VaultMethodSchema({
            name: "claimZkReward",
            description: "Privately claim ERC-4626 ZK Trader Quote Rewards via Groth16 proof.",
            inputs: _zkInputs(),
            outputs: new FieldDescriptor[](0),
            approvals: new ApproveAction[](0),
            isInputArray: false,
            isOutputArray: false,
            isWriteMethod: true
        });
        schema.methods[2] = VaultMethodSchema({
            name: "claimNoteGradual",
            description: "Privately claim Creator 50% fee revenue + guarded 50M vesting via EIP-712 Ghost Note.",
            inputs: _claimInputs("noteId"),
            outputs: new FieldDescriptor[](0),
            approvals: new ApproveAction[](0),
            isInputArray: false,
            isOutputArray: false,
            isWriteMethod: true
        });
        schema.methods[3] = VaultMethodSchema({
            name: "claimPlatform",
            description: "Claim 10% Poodfun Platform Treasury fee share.",
            inputs: new FieldDescriptor[](0),
            outputs: new FieldDescriptor[](0),
            approvals: new ApproveAction[](0),
            isInputArray: false,
            isOutputArray: false,
            isWriteMethod: true
        });
    }

    function _oneAddr(string memory n, string memory desc) internal pure returns (FieldDescriptor[] memory f) {
        f = new FieldDescriptor[](1);
        f[0] = FieldDescriptor(n, "address", desc, 0);
    }

    function _zkInputs() internal pure returns (FieldDescriptor[] memory f) {
        f = new FieldDescriptor[](10);
        f[0] = FieldDescriptor("pA", "uint256[2]", "Groth16 proof A", 0);
        f[1] = FieldDescriptor("pB", "uint256[2][2]", "Groth16 proof B", 0);
        f[2] = FieldDescriptor("pC", "uint256[2]", "Groth16 proof C", 0);
        f[3] = FieldDescriptor("root", "uint256", "Poseidon Merkle root", 0);
        f[4] = FieldDescriptor("nullifierHash", "uint256", "Unique ZK nullifier hash", 0);
        f[5] = FieldDescriptor("withdrawShares", "uint256", "ERC-4626 quote reward shares", 0);
        f[6] = FieldDescriptor("changeCommitment", "uint256", "Encrypted change leaf (0 if full)", 0);
        f[7] = FieldDescriptor("recipient", "address", "Fresh unlinked wallet B", 0);
        f[8] = FieldDescriptor("relayer", "address", "Bound relayer (0 if self with 0 bps)", 0);
        f[9] = FieldDescriptor("relayerFeeBps", "uint16", "Relayer fee bps (<=100)", 0);
    }

    function _claimInputs(string memory idName) internal pure returns (FieldDescriptor[] memory f) {
        f = new FieldDescriptor[](6);
        f[0] = FieldDescriptor(idName, "uint256", "Ghost Note ID", 0);
        f[1] = FieldDescriptor("salt", "bytes32", "Secret 32-byte salt", 0);
        f[2] = FieldDescriptor("recipient", "address", "Fresh unlinked wallet", 0);
        f[3] = FieldDescriptor("maxRelayerFeeBps", "uint16", "Optional gasless relayer fee (<=100 bps)", 0);
        f[4] = FieldDescriptor("deadline", "uint256", "Signature expiry", 0);
        f[5] = FieldDescriptor("signature", "bytes", "EIP-712 stealth signature", 0);
    }

    uint256[36] private __gap;
}
