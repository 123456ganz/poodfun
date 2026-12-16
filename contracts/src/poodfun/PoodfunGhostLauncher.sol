// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Initializable} from "@openzeppelin-contracts-upgradeable/proxy/utils/Initializable.sol";
import {ReentrancyGuardUpgradeable} from "@openzeppelin-contracts-upgradeable/security/ReentrancyGuardUpgradeable.sol";
import {IERC20} from "@openzeppelin/token/ERC20/IERC20.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {IPortalTypes, IPortal} from "src/flap/IPortal.sol";
import {LauncherBase} from "src/flap/LauncherBase.sol";
import {Distribution, DistributionTarget} from "src/flap/Distribution.sol";
import {LaunchExtensionHelper} from "src/flap/LaunchExtensionHelper.sol";
import {LauncherDescription} from "src/flap/LauncherHelper.sol";
import {PoodfunGhostMath} from "./PoodfunGhostMath.sol";

string constant POODFUN_TITLE_ZH = unicode"Poodfun 一键隐私瞬发池";
string constant POODFUN_TITLE_EN = "Poodfun Instant Shielded Pool Launch";
string constant POODFUN_SUMMARY_ZH =
    unicode"固定10亿供应(80%直接入V2池并永久销毁LP + 20%锁定TokenDock)。支持BNB/USDT/USD1及股票代币对，支持1键瞬发V2与幽灵票据隐私注资；全部2亿储备(1亿LP种子/2000万创建者/8000万社区隐私奖励)受<=2% V2池深度24小时防砸盘限额保护。4%交易税：80%入Vault(前1.5x阶段60%幽灵票据/35%创建者/5%平台；达标后自动转为45%创建者/50%社区池/5%平台)+20%销毁与Flap佣金。";
string constant POODFUN_SUMMARY_EN =
    "Fixed 1B supply (80% instant public float in V2 Pool with burned LP + 20% guarded in TokenDock). Supports BNB, USDT, USD1 & tokenized stock pairs. 1-click Instant V2 Launch or fast Ghost Seed via uniform EIP-712 Ghost Bearer Notes; ALL 200M docked supply (100M LP seeders, 20M creator, 80M community rewards) is throttled <=2% V2 pool-depth per 24h. Automatic 4% tax (365d): 80% Vault (Phase 1 to 1.5x: 60% Angels / 35% Creator / 5% Platform; Phase 2 Auto-Sunset: 45% Creator / 50% Community / 5% Platform) + 20% Burn & Flap commission.";

/// @notice Payload for `Portal.newLauncher(factory, abi.encode(PoodfunLaunchConfig))`.
struct PoodfunLaunchConfig {
    string name;
    string symbol;
    string meta;
    bytes32 salt;
    address quoteToken; // address(0) = native BNB, or 18-dec ERC-20 (USDT, USD1, TSLAon, NVDAon, AAPLon)
    uint256 targetRaise; // Total LP quote seeded into PancakeSwap V2 Pool
    uint256 saleDuration; // Fundraising window in seconds
    uint256 vestingDuration; // Linear vesting horizon (e.g., 30 days)
    uint256 epochDuration; // Liquidity-guard epoch window (e.g., 1 days)
    address vaultFactory; // Paired PoodfunGhostVaultFactory
    address platformTreasury; // Receives 5% vault fee + Flap native commissionReceiver
}

interface IPoodfunVaultBind {
    function bindPool(address pool_) external;
}

/// @title PoodfunGhostLauncher
/// @notice Hardened privacy-powered Flap Pool Launch `Launcher`.
contract PoodfunGhostLauncher is LauncherBase, Initializable, ReentrancyGuardUpgradeable {
    using SafeTransferLib for address;

    struct GhostNoteRecord {
        bytes32 commitment; // keccak256(abi.encode(claimSigner, salt))
        uint256 quoteAmount; // Uniform tranche principal
        uint256 tokenAllocation; // Exact curve-priced allocation from 750M donor curve
        bytes32 refundHash; // Per-note salted keccak256(abi.encode(msg.sender, address(this), noteId, commitment))
        bool refunded;
    }

    uint16 public constant VAULT_SLOT_BPS = 8000;
    uint16 public constant BURN_SLOT_BPS = 2000;
    uint16 public constant DEFAULT_BUY_TAX_BPS = 400; // 4%
    uint16 public constant DEFAULT_SELL_TAX_BPS = 400; // 4%
    uint256 public constant MIN_TRANCHE_DIVISOR = 1000; // Min tranche >= 0.1% of targetRaise (defeats 1-wei front-run DoS)

    address public hub;
    address public creator;
    address public quoteToken;
    bytes32 public launchSalt;
    uint256 public targetRaise;
    uint256 public saleDeadline;
    uint32 public vestingDuration;
    uint32 public epochDuration;
    address public vaultFactory;
    address public platformTreasury;

    string public name;
    string public symbol;
    string public meta;

    uint256 public raised;
    uint256 public totalCurveTokensAllocated;
    GhostNoteRecord[] internal _notes;

    bool public launched;
    bool public launching;
    address public token;
    address public pool;
    address public vault;

    event GhostTranchesCommitted(
        uint256 indexed firstNoteId,
        uint256 trancheCount,
        uint256 totalQuoteAdded,
        uint256 totalTokensAllocated,
        uint256 newRaised
    );
    event PoodfunPoolLaunched(
        address indexed token,
        address indexed pool,
        address indexed vault,
        address quoteToken,
        uint256 totalRaised
    );
    event GhostNoteRefunded(uint256 indexed noteId, address indexed recipient, uint256 quoteAmount);

    error InvalidConfig();
    error SaleClosed();
    error ZeroContribution();
    error InvalidTranches();
    error DustTranche();
    error TargetExceeded();
    error LaunchInProgress();
    error RefundUnavailable();
    error UnauthorizedRefund();
    error AlreadyRefunded();
    error InvalidNativeValue();
    error NotFound();

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function version() external pure returns (string memory) {
        return "v1.3.0";
    }

    function initialize(address hub_, address creator_, PoodfunLaunchConfig calldata c)
        external
        payable
        initializer
    {
        __ReentrancyGuard_init();
        if (hub_ == address(0) || creator_ == address(0) || c.vaultFactory == address(0)) revert InvalidConfig();
        if (c.platformTreasury == address(0) || c.salt == bytes32(0) || c.targetRaise == 0) revert InvalidConfig();
        if (
            c.saleDuration == 0 || c.vestingDuration == 0 || c.epochDuration == 0
                || c.vestingDuration > type(uint32).max || c.epochDuration > type(uint32).max
        ) revert InvalidConfig();

        hub = hub_;
        creator = creator_;
        quoteToken = c.quoteToken;
        launchSalt = c.salt;
        targetRaise = c.targetRaise;
        saleDeadline = block.timestamp + c.saleDuration;
        vestingDuration = uint32(c.vestingDuration);
        epochDuration = uint32(c.epochDuration);
        vaultFactory = c.vaultFactory;
        platformTreasury = c.platformTreasury;
        name = c.name;
        symbol = c.symbol;
        meta = c.meta;

        uint256 fee = IPortal(hub_).SALT_LOCK_FEE();
        if (msg.value != fee) revert InvalidConfig();
        IPortal(hub_).lockSalt{value: fee}(c.salt, uint8(IPortalTypes.LaunchKind.DIRECT_V2_POOL_TAX));
    }

    function _getHub() internal view override returns (address) {
        return hub;
    }

    function _description() internal view override returns (LauncherDescription memory d) {
        d.name = name;
        d.symbol = symbol;
        d.quoteToken = quoteToken;
        d.targetRaise = targetRaise;
        d.poolTokenRatio = (PoodfunGhostMath.POOL_TOKEN * 1e18) / PoodfunGhostMath.TOTAL_SUPPLY;
        d.titleZh = POODFUN_TITLE_ZH;
        d.titleEn = POODFUN_TITLE_EN;
        d.summaryZh = POODFUN_SUMMARY_ZH;
        d.summaryEn = POODFUN_SUMMARY_EN;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Shielded Virtual Curve Deposit (Auto-Sliced Fixed-Denomination Tranches)
    // ─────────────────────────────────────────────────────────────────────────

    function contributeShielded(bytes32[] calldata noteCommitments, uint256[] calldata trancheAmounts)
        external
        payable
        nonReentrant
    {
        if (launching || launched) revert LaunchInProgress();
        if (block.timestamp >= saleDeadline) revert SaleClosed();
        uint256 len = noteCommitments.length;
        if (len == 0 || len != trancheAmounts.length || len > 32) revert InvalidTranches();

        uint256 totalQuote;
        for (uint256 i; i < len; ++i) {
            if (noteCommitments[i] == bytes32(0) || trancheAmounts[i] == 0) revert InvalidTranches();
            totalQuote += trancheAmounts[i];
        }
        if (totalQuote == 0) revert ZeroContribution();
        if (raised + totalQuote > targetRaise) revert TargetExceeded();

        if (quoteToken == address(0)) {
            if (msg.value != totalQuote) revert InvalidNativeValue();
        } else {
            if (msg.value != 0) revert InvalidNativeValue();
            uint256 balBefore = IERC20(quoteToken).balanceOf(address(this));
            quoteToken.safeTransferFrom(msg.sender, address(this), totalQuote);
            uint256 received = IERC20(quoteToken).balanceOf(address(this)) - balBefore;
            if (received != totalQuote) revert InvalidNativeValue();
        }

        uint256 firstNoteId = _notes.length;
        uint256 runningRaised = raised;
        uint256 runningTokens = totalCurveTokensAllocated;
        uint256 totalTokensThisTx;
        uint256 minTranche = targetRaise / MIN_TRANCHE_DIVISOR;
        if (minTranche == 0) minTranche = 1;

        for (uint256 i; i < len; ++i) {
            uint256 amt = trancheAmounts[i];
            bool isExactClosingTranche = (runningRaised + amt == targetRaise);
            if (!isExactClosingTranche && amt < minTranche) revert DustTranche();

            uint256 tokensOut = PoodfunGhostMath.curveTokensOut(runningRaised, amt, targetRaise, runningTokens);
            if (tokensOut == 0) revert DustTranche();

            uint256 noteId = firstNoteId + i;
            bytes32 saltedRefundHash = keccak256(abi.encode(msg.sender, address(this), noteId, noteCommitments[i]));

            runningRaised += amt;
            runningTokens += tokensOut;
            totalTokensThisTx += tokensOut;

            _notes.push(
                GhostNoteRecord({
                    commitment: noteCommitments[i],
                    quoteAmount: amt,
                    tokenAllocation: tokensOut,
                    refundHash: saltedRefundHash,
                    refunded: false
                })
            );
        }

        raised = runningRaised;
        totalCurveTokensAllocated = runningTokens;

        emit GhostTranchesCommitted(firstNoteId, len, totalQuote, totalTokensThisTx, runningRaised);

        if (runningRaised == targetRaise) {
            _launch();
        }
    }

    function refundNote(uint256 noteId) external nonReentrant {
        uint256 amt = _markRefundable(noteId, msg.sender);
        _payoutRefund(msg.sender, amt);
        emit GhostNoteRefunded(noteId, msg.sender, amt);
    }

    /// @notice Batch refund multiple failed-launch Ghost Notes in 1 transaction.
    function refundNotes(uint256[] calldata noteIds) external nonReentrant {
        uint256 len = noteIds.length;
        if (len == 0 || len > 64) revert InvalidTranches();
        uint256 totalAmt;
        for (uint256 i; i < len; ++i) {
            uint256 amt = _markRefundable(noteIds[i], msg.sender);
            totalAmt += amt;
            emit GhostNoteRefunded(noteIds[i], msg.sender, amt);
        }
        _payoutRefund(msg.sender, totalAmt);
    }

    function _markRefundable(uint256 noteId, address caller) internal returns (uint256 amt) {
        if (launched || raised == targetRaise || block.timestamp < saleDeadline) revert RefundUnavailable();
        if (noteId >= _notes.length) revert NotFound();
        GhostNoteRecord storage n = _notes[noteId];
        if (n.refunded) revert AlreadyRefunded();
        bytes32 expectedHash = keccak256(abi.encode(caller, address(this), noteId, n.commitment));
        if (n.refundHash != expectedHash) revert UnauthorizedRefund();
        n.refunded = true;
        amt = n.quoteAmount;
        raised -= amt;
    }

    function _payoutRefund(address to, uint256 amt) internal {
        if (quoteToken == address(0)) {
            to.safeTransferETH(amt);
        } else {
            quoteToken.safeTransfer(to, amt);
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Atomic Flap Pool Launch Execution
    // ─────────────────────────────────────────────────────────────────────────

    function _launch() private {
        IPortalTypes.CreateTaxTokenParams memory p = _buildParams();
        Distribution memory dist = Distribution({
            target: DistributionTarget.VAULT,
            strategy: address(0),
            amount: uint128(PoodfunGhostMath.RESERVE_TOKEN),
            configData: ""
        });
        IPortalTypes.CreatorBuyParams memory creatorBuy;

        uint256 nativeVal = 0;
        if (quoteToken == address(0)) {
            nativeVal = targetRaise;
        } else {
            quoteToken.safeApprove(hub, targetRaise);
        }

        launching = true;
        (address token_, address pool_) = IPortal(hub).launchTaxTokenV2{value: nativeVal}(p, dist, creatorBuy);
        launching = false;

        launched = true;
        token = token_;
        pool = pool_;

        (address vaultAddr,) = IPortal(hub).getLaunchVault(token_);
        if (vaultAddr == address(0)) revert InvalidConfig();
        vault = vaultAddr;
        IPoodfunVaultBind(vaultAddr).bindPool(pool_);

        emit PoodfunPoolLaunched(token_, pool_, vaultAddr, quoteToken, targetRaise);
    }

    function _buildParams() private view returns (IPortalTypes.CreateTaxTokenParams memory p) {
        p.name = name;
        p.symbol = symbol;
        p.meta = meta;
        p.totalSupply = PoodfunGhostMath.TOTAL_SUPPLY;
        p.salt = launchSalt;
        p.quoteToken = quoteToken;
        p.dexId = 0;
        p.poolQuote = targetRaise;
        p.poolToken = PoodfunGhostMath.POOL_TOKEN;
        p.buyTaxRate = DEFAULT_BUY_TAX_BPS;
        p.sellTaxRate = DEFAULT_SELL_TAX_BPS;
        p.taxDuration = 365 days;
        p.antiFarmerDuration = 1 days;
        p.feeConfigs = _feeConfigs();
        p.exemptAddrs = new address[](0);
        (p.extensionID, p.extensionData) = LaunchExtensionHelper.encodeCreator(creator);
        p.commissionReceiver = platformTreasury;
    }

    function _feeConfigs() private view returns (IPortalTypes.FeeConfig[] memory fees) {
        fees = new IPortalTypes.FeeConfig[](2);
        fees[0] = IPortalTypes.FeeConfig({
            feeType: IPortalTypes.FeeSlotType.VAULT,
            bps: VAULT_SLOT_BPS,
            configData: abi.encode(
                IPortalTypes.FeeConfigVault({
                    vaultFactory: vaultFactory,
                    vaultData: abi.encode(address(this), platformTreasury, uint256(vestingDuration), uint256(epochDuration))
                })
            )
        });
        fees[1] = IPortalTypes.FeeConfig({
            feeType: IPortalTypes.FeeSlotType.DEFLATION,
            bps: BURN_SLOT_BPS,
            configData: ""
        });
    }

    function noteCount() external view returns (uint256) {
        return _notes.length;
    }

    function getNote(uint256 noteId)
        external
        view
        returns (bytes32 commitment, uint256 quoteAmount, uint256 tokenAllocation)
    {
        if (noteId >= _notes.length) revert NotFound();
        GhostNoteRecord storage n = _notes[noteId];
        return (n.commitment, n.quoteAmount, n.tokenAllocation);
    }

    function isNoteRefunded(uint256 noteId) external view returns (bool) {
        if (noteId >= _notes.length) revert NotFound();
        return _notes[noteId].refunded;
    }

    function previewCurveTokensOut(uint256 quoteAmount) external view returns (uint256) {
        return PoodfunGhostMath.curveTokensOut(raised, quoteAmount, targetRaise, totalCurveTokensAllocated);
    }

    uint256[50] private __gap;
}
