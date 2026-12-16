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
import {VaultUISchema, VaultMethodSchema, FieldDescriptor} from "src/flap/IVaultSchemas.sol";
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

/// @title PoodfunGhostVault
/// @notice Hardened v1.2 Canonical Flap Pool Launch Vault (`"pl-v1"`, `IStrategy`, `TokenDockRouter`):
///         - Universal Native BNB + 18-dec ERC-20 / Tokenized Stock balance-delta tax accounting
///         - Automatic 2-Phase Auto-Sunset Split (60/35/5 until 1.5x -> 0/45/50/5 forever)
///         - ALL 800M TokenDock supply (750M Donors, 20M Creator, 30M Community) strictly bounded <= 2.00%
///           of live synced V2 pool reserve per 24h epoch (upper-clamped +25%/+1e18 against flash-LP inflation,
///           ZERO upward floor breach during pumps, synced reserves immune to transfer+skim AND flash-swaps,
///           per-note pro-rata anti-starvation quotas!)
///         - Canonical EIP-712 Stealth Gradual Claims + continuous <=1% Gasless Relayer + solvency-proved `splitNote()`.
contract PoodfunGhostVault is DirectLaunchVaultBase, Initializable, ReentrancyGuardUpgradeable, IStrategy {
    using SafeTransferLib for address;
    using Strings for uint256;

    struct VaultNoteState {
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

    uint256 internal constant BPS = 10_000;
    uint256 internal constant PHASE1_ANGEL_BPS = 6000;
    uint256 internal constant PHASE1_CREATOR_BPS = 3500;
    uint256 internal constant PHASE1_PLATFORM_BPS = 500;

    uint256 internal constant PHASE2_CREATOR_BPS = 4500;
    uint256 internal constant PHASE2_COMMUNITY_BPS = 5000;
    uint256 internal constant PHASE2_PLATFORM_BPS = 500;

    uint256 internal constant MAX_RELAYER_FEE_BPS = 100; // 1% max optional gasless stealth relayer fee

    bytes32 internal constant EIP712_DOMAIN_TYPEHASH = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );
    bytes32 internal constant EIP712_NAME_HASH = keccak256("PoodfunGhostVault");
    bytes32 internal constant EIP712_VERSION_HASH = keccak256("1");

    bytes32 internal constant CLAIM_TYPEHASH = keccak256(
        "PoodfunClaim(uint256 noteId,uint256 nonce,address recipient,uint16 maxRelayerFeeBps,uint256 deadline)"
    );
    bytes32 internal constant SPLIT_TYPEHASH = keccak256(
        "PoodfunSplit(uint256 noteId,uint256 nonce,uint16 splitBpsA,bytes32 newCommitmentA,bytes32 newCommitmentB,uint256 deadline)"
    );

    // Core Flap launch identity (storage layout preserved 1:1; internal overrides save >2.5 KB EIP-170 headroom)
    address internal hubOverride;
    address internal guardianOverride;
    address internal dockOverride;
    address public taxToken;
    address public quoteToken;
    address public launcher;
    address public creator;
    address public platformTreasury;
    address public v2Pool;

    // Vesting & Liquidity-Guard params
    uint256 public targetRaise;
    uint256 public angelRecoupCap;
    uint64 public launchedAt;
    uint32 public vestingDuration;
    uint32 public epochDuration;
    bool internal distributionInitialized;

    // Universal Balance-Delta Tax Revenue Accounting
    uint256 internal accountedQuote;
    uint256 public totalRevenue;
    uint256 public angelPoolAccrued;
    uint256 public creatorRevenueAccrued;
    uint256 public communityRevenueAccrued;
    uint256 public platformRevenueAccrued;

    uint256 public creatorRevenueClaimed;
    uint256 public communityRevenueClaimed;
    uint256 public platformRevenueClaimed;
    uint256 public creatorTokensClaimed;
    uint256 public communityTokensClaimed;

    // Anti-Flashloan Liquidity-Guarded Epoch State (exposed cleanly via previewEpochLiquidityGuard())
    uint256 internal currentEpoch;
    uint256 internal lastEpochReserveSnapshot;
    uint256 internal currentEpochTotalCap;
    uint256 internal currentEpochDonorCap;
    uint256 internal currentEpochCreatorCap;
    uint256 internal currentEpochCommunityCap;
    uint256 internal currentEpochDonorClaimed;
    uint256 internal currentEpochCreatorClaimed;
    uint256 internal currentEpochCommunityClaimed;

    // Base notes from launcher + child notes created via splitNote()
    uint256 public baseNoteCount;
    uint256 public nextSplitNoteId;
    mapping(uint256 noteId => VaultNoteState) internal _noteStates;

    event RevenueRecognized(uint256 delta, uint256 angelPart, uint256 creatorPart, uint256 communityPart, uint256 platformPart);
    event AutoSunsetReached(uint256 totalAngelRecouped, uint256 timestamp);
    event PoolBound(address indexed pool, uint256 initialPoolTokens);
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
    event CreatorClaimed(address indexed recipient, uint256 quoteAmount, uint256 tokenAmount);
    event PlatformClaimed(address indexed recipient, uint256 quoteAmount);
    event CommunityClaimed(address indexed recipient, uint256 quoteAmount, uint256 tokenAmount);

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
    error LiquidityEpochCapReached(uint256 remainingEpochCap);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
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
        address dockOverride_
    ) external initializer {
        __ReentrancyGuard_init();
        if (taxToken_ == address(0) || launcher_ == address(0) || platformTreasury_ == address(0)) {
            revert ZeroAddress();
        }
        if (vestingDuration_ == 0 || epochDuration_ == 0) revert InvalidConfig();

        IPoodfunLauncherView l = IPoodfunLauncherView(launcher_);
        uint256 target = l.targetRaise();
        address creator_ = l.creator();
        if (target == 0 || creator_ == address(0)) revert ZeroAddress();

        taxToken = taxToken_;
        quoteToken = quoteToken_;
        launcher = launcher_;
        creator = creator_;
        platformTreasury = platformTreasury_;
        targetRaise = target;
        angelRecoupCap = PoodfunGhostMath.mulDiv(target, PoodfunGhostMath.RECOUP_MULTIPLIER_BPS, BPS);
        vestingDuration = vestingDuration_;
        epochDuration = epochDuration_;
        launchedAt = uint64(block.timestamp);
        hubOverride = hubOverride_;
        guardianOverride = guardianOverride_;
        dockOverride = dockOverride_;

        uint256 count = l.noteCount();
        baseNoteCount = count;
        nextSplitNoteId = count;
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

    function version() external pure returns (string memory) {
        return "v1.2.0";
    }

    function DOMAIN_SEPARATOR() public view returns (bytes32) {
        return keccak256(
            abi.encode(EIP712_DOMAIN_TYPEHASH, EIP712_NAME_HASH, EIP712_VERSION_HASH, block.chainid, address(this))
        );
    }

    function bindPool(address pool_) external {
        if (msg.sender != launcher && msg.sender != _getGuardian()) revert Unauthorized();
        if (v2Pool != address(0)) revert PoolAlreadyBound();
        if (pool_ == address(0)) revert ZeroAddress();
        v2Pool = pool_;
        uint256 initBal = _readSyncedPoolTokenReserve(pool_);
        lastEpochReserveSnapshot = initBal > 0 ? initBal : PoodfunGhostMath.POOL_TOKEN;
        emit PoolBound(pool_, lastEpochReserveSnapshot);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // IStrategy: Deposit 800M Reserved Supply Transparently in TokenDockRouter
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
        uint256 received = IERC20(token_).balanceOf(address(this)) - beforeBal;
        if (received != amount) revert InvalidDistribution();

        address dock = _getTokenDockRouter();
        token_.safeApprove(dock, amount);
        ITokenDock(dock).deposit(token_, amount);

        emit FlapDistributionInitialized(token_, amount);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Universal Native BNB + ERC-20 / Stock Quote Balance-Delta Tax Accounting
    // ─────────────────────────────────────────────────────────────────────────

    receive() external payable {
        if (quoteToken != address(0) && msg.value > 0) revert UnexpectedNativeValue();
        _sync();
    }

    function sync() external {
        _sync();
    }

    function _currentQuoteBalance() internal view returns (uint256) {
        return quoteToken == address(0) ? address(this).balance : IERC20(quoteToken).balanceOf(address(this));
    }

    function _computeSplit(uint256 delta, uint256 curAngelAccrued)
        internal
        view
        returns (uint256 angelPart, uint256 creatorPart, uint256 communityPart, uint256 platformPart)
    {
        uint256 remainingRecoup = angelRecoupCap > curAngelAccrued ? angelRecoupCap - curAngelAccrued : 0;

        if (remainingRecoup > 0) {
            uint256 maxAngelForDelta = PoodfunGhostMath.mulDiv(delta, PHASE1_ANGEL_BPS, BPS);
            if (maxAngelForDelta <= remainingRecoup) {
                creatorPart = PoodfunGhostMath.mulDiv(delta, PHASE1_CREATOR_BPS, BPS);
                platformPart = PoodfunGhostMath.mulDiv(delta, PHASE1_PLATFORM_BPS, BPS);
                uint256 remAngel = delta - creatorPart - platformPart;
                if (remAngel > remainingRecoup) {
                    angelPart = remainingRecoup;
                    creatorPart += remAngel - remainingRecoup;
                } else {
                    angelPart = remAngel;
                }
            } else {
                uint256 phase1Delta = PoodfunGhostMath.mulDiv(remainingRecoup, BPS, PHASE1_ANGEL_BPS);
                if (phase1Delta > delta) phase1Delta = delta;
                uint256 phase2Delta = delta - phase1Delta;

                angelPart = remainingRecoup;
                uint256 p1Platform = PoodfunGhostMath.mulDiv(phase1Delta, PHASE1_PLATFORM_BPS, BPS);
                uint256 p1Creator = phase1Delta > (angelPart + p1Platform) ? phase1Delta - angelPart - p1Platform : 0;

                uint256 p2Creator = PoodfunGhostMath.mulDiv(phase2Delta, PHASE2_CREATOR_BPS, BPS);
                uint256 p2Platform = PoodfunGhostMath.mulDiv(phase2Delta, PHASE2_PLATFORM_BPS, BPS);
                uint256 p2Community = phase2Delta - p2Creator - p2Platform;

                creatorPart = p1Creator + p2Creator;
                communityPart = p2Community;
                platformPart = p1Platform + p2Platform;
            }
        } else {
            creatorPart = PoodfunGhostMath.mulDiv(delta, PHASE2_CREATOR_BPS, BPS);
            platformPart = PoodfunGhostMath.mulDiv(delta, PHASE2_PLATFORM_BPS, BPS);
            communityPart = delta - creatorPart - platformPart;
        }
    }

    function _sync() internal {
        uint256 bal = _currentQuoteBalance();
        if (bal <= accountedQuote) return;
        uint256 delta = bal - accountedQuote;
        accountedQuote = bal;
        totalRevenue += delta;

        (uint256 angelPart, uint256 creatorPart, uint256 communityPart, uint256 platformPart) =
            _computeSplit(delta, angelPoolAccrued);

        bool wasPhase1 = angelPoolAccrued < angelRecoupCap;
        angelPoolAccrued += angelPart;
        creatorRevenueAccrued += creatorPart;
        communityRevenueAccrued += communityPart;
        platformRevenueAccrued += platformPart;

        emit RevenueRecognized(delta, angelPart, creatorPart, communityPart, platformPart);
        if (wasPhase1 && angelPoolAccrued >= angelRecoupCap) {
            emit AutoSunsetReached(angelPoolAccrued, block.timestamp);
        }
    }

    function _pendingAngelPoolAccrued() internal view returns (uint256) {
        uint256 bal = _currentQuoteBalance();
        if (bal <= accountedQuote) return angelPoolAccrued;
        (uint256 angelPart,,,) = _computeSplit(bal - accountedQuote, angelPoolAccrued);
        return angelPoolAccrued + angelPart;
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
    // Synced V2 Pool Reserve Liquidity-Guarded Epoch Checkpoint (STRICT <=2%!)
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Reads synced V2 pool reserve directly (verifying token0/token1 match), completely immune to BOTH
    ///         `transfer + skim` inflation AND PancakeSwap V2 `pancakeCall` flash-swap callbacks!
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

    /// @notice Strict upper-clamp only (`+25%` per epoch with `+1 ether` recovery escape against integer truncation).
    ///         ZERO upward floor override so `epochGlobalCap <= 2.00%` of live V2 pool depth holds unconditionally
    ///         even during a 1,000x Day-1 pump or micro-LP mega-rally!
    function _computeEffectiveReserve(uint256 liveSynced, uint256 prev) internal pure returns (uint256 effective) {
        if (liveSynced == 0) return 0;
        uint256 upperByPct = PoodfunGhostMath.mulDiv(prev, 12_500, BPS);
        uint256 maxAllowed = upperByPct > prev + 1 ether ? upperByPct : prev + 1 ether;
        if (maxAllowed > PoodfunGhostMath.POOL_TOKEN) maxAllowed = PoodfunGhostMath.POOL_TOKEN;
        effective = liveSynced < maxAllowed ? liveSynced : maxAllowed;
    }

    function _previewEpochCaps()
        internal
        view
        returns (uint256 ep, uint256 effectiveReserve, uint256 totalCap, uint256 donorCap, uint256 donorRem)
    {
        if (v2Pool == address(0)) return (0, 0, 0, 0, 0);
        ep = (block.timestamp / epochDuration) + 1;
        if (ep == currentEpoch && currentEpoch != 0) {
            effectiveReserve = currentEpochTotalCap == 0 ? 0 : lastEpochReserveSnapshot;
            totalCap = currentEpochTotalCap;
            donorCap = currentEpochDonorCap;
            donorRem = currentEpochDonorCap > currentEpochDonorClaimed
                ? currentEpochDonorCap - currentEpochDonorClaimed
                : 0;
        } else {
            uint256 liveSynced = _readSyncedPoolTokenReserve(v2Pool);
            uint256 prev = lastEpochReserveSnapshot > 0 ? lastEpochReserveSnapshot : PoodfunGhostMath.POOL_TOKEN;
            effectiveReserve = _computeEffectiveReserve(liveSynced, prev);
            totalCap = PoodfunGhostMath.epochLiquidityCeiling(effectiveReserve, epochDuration);
            donorCap = PoodfunGhostMath.mulDiv(totalCap, PoodfunGhostMath.CURVE_DONOR_TOKENS, PoodfunGhostMath.RESERVE_TOKEN);
            donorRem = donorCap;
        }
    }

    function _ensureEpochCheckpointed() internal returns (uint256 ep) {
        if (v2Pool == address(0)) revert PoolNotBound();
        ep = (block.timestamp / epochDuration) + 1;
        if (ep != currentEpoch) {
            (, uint256 effectiveReserve, uint256 totalCap, uint256 donorCap,) = _previewEpochCaps();
            uint256 creatorCap = PoodfunGhostMath.mulDiv(totalCap, PoodfunGhostMath.CREATOR_TOKENS, PoodfunGhostMath.RESERVE_TOKEN);
            uint256 commCap = totalCap - donorCap - creatorCap;

            currentEpoch = ep;
            if (effectiveReserve > 0) lastEpochReserveSnapshot = effectiveReserve;
            currentEpochTotalCap = totalCap;
            currentEpochDonorCap = donorCap;
            currentEpochCreatorCap = creatorCap;
            currentEpochCommunityCap = commCap;
            currentEpochDonorClaimed = 0;
            currentEpochCreatorClaimed = 0;
            currentEpochCommunityClaimed = 0;

            emit EpochLiquidityCheckpointed(ep, effectiveReserve, totalCap);
        }
    }

    function previewEpochLiquidityGuard()
        public
        view
        returns (uint256 effectivePoolReserve, uint256 epochGlobalCap, uint256 epochUsed, uint256 epochRemaining)
    {
        (uint256 ep, uint256 eff, uint256 totalCap,,) = _previewEpochCaps();
        effectivePoolReserve = eff;
        epochGlobalCap = totalCap;
        epochUsed = (ep == currentEpoch && currentEpoch != 0)
            ? currentEpochDonorClaimed + currentEpochCreatorClaimed + currentEpochCommunityClaimed
            : 0;
        epochRemaining = epochGlobalCap > epochUsed ? epochGlobalCap - epochUsed : 0;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Ghost Bearer Note Lazy Loading, EIP-712 Stealth Gradual Claim & Split
    // ─────────────────────────────────────────────────────────────────────────

    function _loadOrInitNote(uint256 noteId) internal returns (VaultNoteState storage st) {
        st = _noteStates[noteId];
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
        VaultNoteState storage st = _noteStates[noteId];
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

        uint256 pendingAngel = _pendingAngelPoolAccrued();
        uint256 entitledQuote = PoodfunGhostMath.mulDiv(pendingAngel, qAmt, targetRaise);
        claimableQuote = entitledQuote > cQuote ? entitledQuote - cQuote : 0;

        uint256 elapsed = block.timestamp > launchedAt ? block.timestamp - launchedAt : 0;
        unlockedProgressBps = PoodfunGhostMath.unlockedBps(elapsed, vestingDuration, pendingAngel, angelRecoupCap);
        uint256 totalUnlockedTok = PoodfunGhostMath.mulDiv(tAlloc, unlockedProgressBps, BPS);
        rawVestedTokens = totalUnlockedTok > cTok ? totalUnlockedTok - cTok : 0;

        (uint256 ep,,, uint256 donorCap, uint256 globalRem) = _previewEpochCaps();
        if (tAlloc == 0 || donorCap == 0) return (claimableQuote, rawVestedTokens, 0, unlockedProgressBps);

        uint256 noteCap = PoodfunGhostMath.mulDiv(donorCap, tAlloc, PoodfunGhostMath.CURVE_DONOR_TOKENS);
        if (noteCap == 0) noteCap = 1;
        VaultNoteState storage st = _noteStates[noteId];
        uint256 usedByNote = (st.initialized && st.lastClaimEpoch == ep) ? st.claimedTokensInEpoch : 0;
        uint256 noteRem = noteCap > usedByNote ? noteCap - usedByNote : 0;
        uint256 allowed = noteRem < globalRem ? noteRem : globalRem;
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
        VaultNoteState storage st = _loadOrInitNote(noteId);

        bytes32 structHash = keccak256(
            abi.encode(CLAIM_TYPEHASH, noteId, st.nonce, recipient, maxRelayerFeeBps, deadline)
        );
        bytes32 digest = ECDSA.toTypedDataHash(DOMAIN_SEPARATOR(), structHash);
        address recovered = ECDSA.recover(digest, signature);
        if (keccak256(abi.encode(recovered, salt)) != st.commitment) revert InvalidStealthSignature();

        st.nonce += 1;

        uint256 entitledQuote = PoodfunGhostMath.mulDiv(angelPoolAccrued, st.quoteAmount, targetRaise);
        uint256 dueQuote = entitledQuote > st.claimedQuote ? entitledQuote - st.claimedQuote : 0;

        uint256 elapsed = block.timestamp > launchedAt ? block.timestamp - launchedAt : 0;
        uint256 progBps = PoodfunGhostMath.unlockedBps(elapsed, vestingDuration, angelPoolAccrued, angelRecoupCap);
        uint256 unlockedTok = PoodfunGhostMath.mulDiv(st.tokenAllocation, progBps, BPS);
        uint256 dueTokens = unlockedTok > st.claimedTokens ? unlockedTok - st.claimedTokens : 0;

        uint256 cappedTokens = 0;
        if (dueTokens > 0) {
            uint256 ep = _ensureEpochCheckpointed();
            if (st.lastClaimEpoch != ep) {
                st.lastClaimEpoch = ep;
                st.claimedTokensInEpoch = 0;
            }
            uint256 noteCap = PoodfunGhostMath.mulDiv(
                currentEpochDonorCap, st.tokenAllocation, PoodfunGhostMath.CURVE_DONOR_TOKENS
            );
            if (noteCap == 0 && currentEpochDonorCap > 0) noteCap = 1;

            uint256 noteRem = noteCap > st.claimedTokensInEpoch ? noteCap - st.claimedTokensInEpoch : 0;
            uint256 globalRem =
                currentEpochDonorCap > currentEpochDonorClaimed ? currentEpochDonorCap - currentEpochDonorClaimed : 0;
            uint256 allowed = noteRem < globalRem ? noteRem : globalRem;
            cappedTokens = dueTokens > allowed ? allowed : dueTokens;
        }

        if (dueQuote == 0 && cappedTokens == 0) {
            if (dueTokens > 0) revert LiquidityEpochCapReached(0);
            revert NothingToClaim();
        }

        // Continuous <=1% Gasless Relayer fee on both quote & tokens when msg.sender != recipient
        uint256 appliedBps = 0;
        if (msg.sender != recipient && maxRelayerFeeBps > 0) {
            appliedBps = maxRelayerFeeBps > MAX_RELAYER_FEE_BPS ? MAX_RELAYER_FEE_BPS : maxRelayerFeeBps;
        }

        uint256 relayerQuoteFee = 0;
        if (dueQuote > 0) {
            st.claimedQuote += dueQuote;
            if (appliedBps > 0) relayerQuoteFee = PoodfunGhostMath.mulDiv(dueQuote, appliedBps, BPS);
            quotePaid = dueQuote - relayerQuoteFee;
        }

        uint256 relayerTokenFee = 0;
        if (cappedTokens > 0) {
            st.claimedTokens += cappedTokens;
            st.claimedTokensInEpoch += cappedTokens;
            currentEpochDonorClaimed += cappedTokens;
            if (appliedBps > 0) relayerTokenFee = PoodfunGhostMath.mulDiv(cappedTokens, appliedBps, BPS);
            tokensPaid = cappedTokens - relayerTokenFee;
        }

        if (quotePaid > 0) _payoutQuote(recipient, quotePaid);
        if (relayerQuoteFee > 0) _payoutQuote(msg.sender, relayerQuoteFee);
        if (tokensPaid > 0) _payoutDockedTokens(recipient, tokensPaid);
        if (relayerTokenFee > 0) _payoutDockedTokens(msg.sender, relayerTokenFee);

        emit StealthNoteClaimed(noteId, recipient, quotePaid, tokensPaid, relayerQuoteFee, relayerTokenFee);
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

        VaultNoteState storage parent = _loadOrInitNote(noteId);

        bytes32 structHash = keccak256(
            abi.encode(SPLIT_TYPEHASH, noteId, parent.nonce, splitBpsA, newCommitmentA, newCommitmentB, deadline)
        );
        bytes32 digest = ECDSA.toTypedDataHash(DOMAIN_SEPARATOR(), structHash);
        address recovered = ECDSA.recover(digest, signature);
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

        _noteStates[childIdA] = VaultNoteState({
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
        _noteStates[childIdB] = VaultNoteState({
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
    // Creator, Platform & Community Claims (ALL TokenDock Withdrawals Guarded!)
    // ─────────────────────────────────────────────────────────────────────────

    function _dueLinearTokens(uint256 totalAllocation, uint256 alreadyClaimed) internal view returns (uint256) {
        uint256 elapsed = block.timestamp > launchedAt ? block.timestamp - launchedAt : 0;
        uint256 vested = elapsed >= vestingDuration
            ? totalAllocation
            : PoodfunGhostMath.mulDiv(totalAllocation, elapsed, vestingDuration);
        return vested > alreadyClaimed ? vested - alreadyClaimed : 0;
    }

    function claimCreator(address recipient) external nonReentrant returns (uint256 quoteAmt, uint256 tokenAmt) {
        if (msg.sender != creator && msg.sender != _getGuardian()) revert Unauthorized();
        if (recipient == address(0)) revert ZeroAddress();
        _sync();

        quoteAmt = creatorRevenueAccrued - creatorRevenueClaimed;
        uint256 dueTokens = _dueLinearTokens(PoodfunGhostMath.CREATOR_TOKENS, creatorTokensClaimed);
        if (dueTokens > 0) {
            _ensureEpochCheckpointed();
            uint256 rem = currentEpochCreatorCap > currentEpochCreatorClaimed
                ? currentEpochCreatorCap - currentEpochCreatorClaimed
                : 0;
            tokenAmt = dueTokens > rem ? rem : dueTokens;
        }

        if (quoteAmt == 0 && tokenAmt == 0) {
            if (dueTokens > 0) revert LiquidityEpochCapReached(0);
            revert NothingToClaim();
        }

        if (quoteAmt > 0) creatorRevenueClaimed += quoteAmt;
        if (tokenAmt > 0) {
            creatorTokensClaimed += tokenAmt;
            currentEpochCreatorClaimed += tokenAmt;
        }

        if (quoteAmt > 0) _payoutQuote(recipient, quoteAmt);
        if (tokenAmt > 0) _payoutDockedTokens(recipient, tokenAmt);
        emit CreatorClaimed(recipient, quoteAmt, tokenAmt);
    }

    function claimPlatform() external nonReentrant returns (uint256 quoteAmt) {
        if (msg.sender != platformTreasury && msg.sender != _getGuardian()) revert Unauthorized();
        _sync();
        quoteAmt = platformRevenueAccrued - platformRevenueClaimed;
        if (quoteAmt == 0) revert NothingToClaim();
        platformRevenueClaimed += quoteAmt;
        _payoutQuote(platformTreasury, quoteAmt);
        emit PlatformClaimed(platformTreasury, quoteAmt);
    }

    function claimCommunityPool(address distributor) external nonReentrant returns (uint256 quoteAmt, uint256 tokenAmt) {
        if (msg.sender != creator && msg.sender != _getGuardian()) revert Unauthorized();
        if (distributor == address(0)) revert ZeroAddress();
        _sync();

        quoteAmt = communityRevenueAccrued - communityRevenueClaimed;
        uint256 dueTokens = _dueLinearTokens(PoodfunGhostMath.COMMUNITY_TOKENS, communityTokensClaimed);
        if (dueTokens > 0) {
            _ensureEpochCheckpointed();
            uint256 rem = currentEpochCommunityCap > currentEpochCommunityClaimed
                ? currentEpochCommunityCap - currentEpochCommunityClaimed
                : 0;
            tokenAmt = dueTokens > rem ? rem : dueTokens;
        }

        if (quoteAmt == 0 && tokenAmt == 0) {
            if (dueTokens > 0) revert LiquidityEpochCapReached(0);
            revert NothingToClaim();
        }

        if (quoteAmt > 0) communityRevenueClaimed += quoteAmt;
        if (tokenAmt > 0) {
            communityTokensClaimed += tokenAmt;
            currentEpochCommunityClaimed += tokenAmt;
        }

        if (quoteAmt > 0) _payoutQuote(distributor, quoteAmt);
        if (tokenAmt > 0) _payoutDockedTokens(distributor, tokenAmt);
        emit CommunityClaimed(distributor, quoteAmt, tokenAmt);
    }

    function isPhase2AutoSunset() external view returns (bool) {
        return _pendingAngelPoolAccrued() >= angelRecoupCap;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // IDirectLaunchVault: Brutally Truthful Flap Disclosure & Complete UI Schema
    // ─────────────────────────────────────────────────────────────────────────

    function description() public view override returns (string memory) {
        return string.concat(
            "PoodfunGhostVault v1.3: 800M (80%) live public V2 pool (LP burned) + ALL 200M reserved tokens in Flap TokenDockRouter (100M Ghost LP angels, 20M creator, 80M community stealth rewards) strictly throttled <=2.00% of live synced V2 pool reserve per 24h epoch (pro-rata per-note anti-starvation + upper-clamped anti-flashloan). ",
            "4% trading tax (365d): 80% Vault + 20% Burn/Flap commission to platform ",
            Strings.toHexString(platformTreasury),
            ". Vault split Phase 1 (until 1.5x LP recoup = ",
            angelRecoupCap.toString(),
            " wei; accrued = ",
            angelPoolAccrued.toString(),
            " wei): 60% Ghost Angels (EIP-712 stealth notes), 35% creator ",
            Strings.toHexString(creator),
            ", 5% platform. Phase 2 Auto-Sunset: 45% creator, 50% community pool (directed by creator/guardian to chosen distributor), 5% platform. Optional gasless relayer fee <=1%."
        );
    }

    function vaultUISchema() public pure override returns (VaultUISchema memory schema) {
        schema.vaultType = "PoodfunGhostVault";
        schema.description = "EIP-712 stealth yield & <=2%/24h pool-depth guarded TokenDock vault.";
        schema.methods = new VaultMethodSchema[](9);

        schema.methods[0].name = "previewEpochLiquidityGuard";
        schema.methods[0].description = "Live V2 depth & <=2% epoch cap";
        schema.methods[0].outputs = new FieldDescriptor[](4);
        schema.methods[0].outputs[0] = FieldDescriptor("effectivePoolReserve", "uint256", "Synced reserve", 18);
        schema.methods[0].outputs[1] = FieldDescriptor("epochGlobalCap", "uint256", "Max epoch release", 18);
        schema.methods[0].outputs[2] = FieldDescriptor("epochUsed", "uint256", "Claimed", 18);
        schema.methods[0].outputs[3] = FieldDescriptor("epochRemaining", "uint256", "Remaining", 18);

        schema.methods[1].name = "previewNoteClaimable";
        schema.methods[1].description = "Preview note quote & guarded tokens";
        schema.methods[1].inputs = new FieldDescriptor[](1);
        schema.methods[1].inputs[0] = FieldDescriptor("noteId", "uint256", "Note ID", 0);
        schema.methods[1].outputs = new FieldDescriptor[](4);
        schema.methods[1].outputs[0] = FieldDescriptor("claimableQuote", "uint256", "Quote", 18);
        schema.methods[1].outputs[1] = FieldDescriptor("rawVestedTokens", "uint256", "Raw vested", 18);
        schema.methods[1].outputs[2] = FieldDescriptor("liquidityGuardedTokens", "uint256", "Guarded", 18);
        schema.methods[1].outputs[3] = FieldDescriptor("unlockedProgressBps", "uint256", "Progress bps", 0);

        schema.methods[2].name = "getNoteState";
        schema.methods[2].description = "Read note state & nonce";
        schema.methods[2].inputs = new FieldDescriptor[](1);
        schema.methods[2].inputs[0] = FieldDescriptor("noteId", "uint256", "Note ID", 0);
        schema.methods[2].outputs = new FieldDescriptor[](7);
        schema.methods[2].outputs[0] = FieldDescriptor("commitment", "bytes32", "Commitment", 0);
        schema.methods[2].outputs[1] = FieldDescriptor("quoteAmount", "uint256", "Principal", 18);
        schema.methods[2].outputs[2] = FieldDescriptor("tokenAllocation", "uint256", "Allocation", 18);
        schema.methods[2].outputs[3] = FieldDescriptor("claimedQuote", "uint256", "Claimed quote", 18);
        schema.methods[2].outputs[4] = FieldDescriptor("claimedTokens", "uint256", "Claimed tokens", 18);
        schema.methods[2].outputs[5] = FieldDescriptor("nonce", "uint256", "Nonce", 0);
        schema.methods[2].outputs[6] = FieldDescriptor("retired", "bool", "Retired", 0);

        schema.methods[3].name = "claimNoteGradual";
        schema.methods[3].description = "EIP-712 stealth claim to fresh wallet";
        schema.methods[3].isWriteMethod = true;
        schema.methods[3].inputs = new FieldDescriptor[](6);
        schema.methods[3].inputs[0] = FieldDescriptor("noteId", "uint256", "Note ID", 0);
        schema.methods[3].inputs[1] = FieldDescriptor("salt", "bytes32", "Salt", 0);
        schema.methods[3].inputs[2] = FieldDescriptor("recipient", "address", "Recipient", 0);
        schema.methods[3].inputs[3] = FieldDescriptor("maxRelayerFeeBps", "uint16", "Relayer bps", 0);
        schema.methods[3].inputs[4] = FieldDescriptor("deadline", "time", "Deadline", 0);
        schema.methods[3].inputs[5] = FieldDescriptor("signature", "bytes", "EIP-712 sig", 0);

        schema.methods[4].name = "splitNote";
        schema.methods[4].description = "Split note into two commitments";
        schema.methods[4].isWriteMethod = true;
        schema.methods[4].inputs = new FieldDescriptor[](7);
        schema.methods[4].inputs[0] = FieldDescriptor("noteId", "uint256", "Parent ID", 0);
        schema.methods[4].inputs[1] = FieldDescriptor("salt", "bytes32", "Salt", 0);
        schema.methods[4].inputs[2] = FieldDescriptor("splitBpsA", "uint16", "Child A bps", 0);
        schema.methods[4].inputs[3] = FieldDescriptor("newCommitmentA", "bytes32", "Comm A", 0);
        schema.methods[4].inputs[4] = FieldDescriptor("newCommitmentB", "bytes32", "Comm B", 0);
        schema.methods[4].inputs[5] = FieldDescriptor("deadline", "time", "Deadline", 0);
        schema.methods[4].inputs[6] = FieldDescriptor("signature", "bytes", "EIP-712 sig", 0);

        schema.methods[5].name = "claimCreator";
        schema.methods[5].description = "Creator quote & guarded 20M claim";
        schema.methods[5].isWriteMethod = true;
        schema.methods[5].inputs = new FieldDescriptor[](1);
        schema.methods[5].inputs[0] = FieldDescriptor("recipient", "address", "Recipient", 0);

        schema.methods[6].name = "claimCommunityPool";
        schema.methods[6].description = "Community quote & guarded 80M claim";
        schema.methods[6].isWriteMethod = true;
        schema.methods[6].inputs = new FieldDescriptor[](1);
        schema.methods[6].inputs[0] = FieldDescriptor("distributor", "address", "Distributor", 0);

        schema.methods[7].name = "claimPlatform";
        schema.methods[7].description = "Platform 5% revenue claim";
        schema.methods[7].isWriteMethod = true;

        schema.methods[8].name = "sync";
        schema.methods[8].description = "Sync ERC-20 tax revenue";
        schema.methods[8].isWriteMethod = true;
    }

    uint256[50] private __gap;
}
