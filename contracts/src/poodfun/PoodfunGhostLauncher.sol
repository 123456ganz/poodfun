// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Initializable} from "@openzeppelin-contracts-upgradeable/proxy/utils/Initializable.sol";
import {ReentrancyGuardUpgradeable} from "@openzeppelin-contracts-upgradeable/security/ReentrancyGuardUpgradeable.sol";
import {IERC20} from "@openzeppelin/token/ERC20/IERC20.sol";
import {ECDSA} from "@openzeppelin/utils/cryptography/ECDSA.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {IPortalTypes, IPortal} from "src/flap/IPortal.sol";
import {LauncherBase} from "src/flap/LauncherBase.sol";
import {Distribution, DistributionTarget} from "src/flap/Distribution.sol";
import {LaunchExtensionHelper} from "src/flap/LaunchExtensionHelper.sol";
import {LauncherDescription} from "src/flap/LauncherHelper.sol";
import {PoodfunGhostMath} from "./PoodfunGhostMath.sol";

string constant POODFUN_TITLE_ZH = unicode"Poodfun v3.1 Groth16 ZK 隐私发射池";
string constant POODFUN_TITLE_EN = "Poodfun v3.1 Groth16 ZK Privacy Launch";
string constant POODFUN_SUMMARY_ZH =
    unicode"固定10亿供应(80%直接入V2池并永久销毁LP + 15%直接交易者忠诚奖励 + 5%创建者幽灵票据归属)。支持Depth-16 Poseidon默克尔树+Groth16零知识证明防关联买币与部分找零提取。全部2亿TokenDock储备受对称<=2%/24h防砸盘保护。统一2.0%低税。";
string constant POODFUN_SUMMARY_EN =
    "Fixed 1B supply (80% instant burned-LP V2 pool + 15% Direct Trader Loyalty Rewards + 5% Creator Private Vesting in Flap TokenDock). Powered by Groth16 ZK-SNARK + Depth-16 Poseidon Merkle Shielded Pool (65,536 leaves) with anti-fingerprint partial claims & pure ERC-4626 ZK quote rewards. Clean 2.0% tax + symmetric <=2.00%/24h anti-dump guard.";

/// @notice Payload for `Portal.newLauncher(factory, abi.encode(PoodfunLaunchConfig))`.
struct PoodfunLaunchConfig {
    string name;
    string symbol;
    string meta;
    bytes32 salt;
    address quoteToken;
    uint256 targetRaise;
    uint256 saleDuration;
    uint256 vestingDuration;
    uint256 epochDuration;
    address vaultFactory;
    address platformTreasury;
}

interface IPoodfunVaultBind {
    function bindPool(address pool_) external;
}

interface IPoodfunVaultFactoryZk {
    function zkPool() external view returns (address);
}

/// @title PoodfunGhostLauncher (v3.1.0 — Audit-Hardened)
/// @notice Hardened 1-mode Flap Pool Launch Launcher:
///         - Audit H-05: `contributeShielded()` restricted to `creator || hub` (blocks 2-tx launch front-running!)
///         - Audit C-05: EIP-712 `refundExpired()` lets contributors reclaim 100% of funds privately if expired!
///         - Audit M-01: Exempts `zkPool` from Flap mainnet tax transfers via `p.exemptAddrs`!
///         - Audit L-02: Uses `safeApproveWithRetry`!
contract PoodfunGhostLauncher is LauncherBase, Initializable, ReentrancyGuardUpgradeable {
    using SafeTransferLib for address;

    struct GhostNoteRecord {
        bytes32 commitment;
        uint256 quoteAmount;
        uint256 tokenAllocation;
    }

    uint16 public constant VAULT_SLOT_BPS = 8500;
    uint16 public constant BURN_SLOT_BPS = 1500;
    uint16 public constant DEFAULT_BUY_TAX_BPS = 200;
    uint16 public constant DEFAULT_SELL_TAX_BPS = 200;
    uint256 public constant MIN_TRANCHE_DIVISOR = 1000;

    bytes32 internal constant EIP712_DOMAIN_TYPEHASH = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );
    bytes32 internal constant EIP712_NAME_HASH = keccak256("PoodfunGhostLauncher");
    bytes32 internal constant EIP712_VERSION_HASH = keccak256("3");
    bytes32 internal constant REFUND_TYPEHASH = keccak256(
        "PoodfunRefund(uint256 noteId,address recipient,uint256 deadline)"
    );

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
    uint256 public totalCreatorTokensAllocated;
    GhostNoteRecord[] internal _notes;

    bool public launched;
    bool public launching;
    address public token;
    address public pool;
    address public vault;

    mapping(uint256 noteId => bool) public noteRefunded;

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
    event ExpiredNoteRefunded(uint256 indexed noteId, address indexed recipient, uint256 quoteAmount);

    error InvalidConfig();
    error Unauthorized();
    error SaleClosed();
    error SaleNotExpired();
    error ZeroContribution();
    error InvalidTranches();
    error DustTranche();
    error TargetExceeded();
    error LaunchInProgress();
    error InvalidNativeValue();
    error NotFound();
    error AlreadyRefunded();
    error SignatureExpired();
    error InvalidStealthSignature();

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function version() external pure returns (string memory) {
        return "v3.1.0";
    }

    function DOMAIN_SEPARATOR() public view returns (bytes32) {
        return keccak256(
            abi.encode(EIP712_DOMAIN_TYPEHASH, EIP712_NAME_HASH, EIP712_VERSION_HASH, block.chainid, address(this))
        );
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

    function contributeShielded(bytes32[] calldata noteCommitments, uint256[] calldata trancheAmounts)
        external
        payable
        nonReentrant
    {
        // Audit H-05: Only creator (or atomic hub instantLaunchCoin) can seed initial LP Ghost Notes!
        if (msg.sender != creator && msg.sender != hub) revert Unauthorized();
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
            if (IERC20(quoteToken).balanceOf(address(this)) - balBefore != totalQuote) revert InvalidNativeValue();
        }

        uint256 firstNoteId = _notes.length;
        uint256 runningRaised = raised;
        uint256 runningTokens = totalCreatorTokensAllocated;
        uint256 totalTokensThisTx;
        uint256 minTranche = targetRaise / MIN_TRANCHE_DIVISOR;
        if (minTranche == 0) minTranche = 1;

        for (uint256 i; i < len; ++i) {
            uint256 amt = trancheAmounts[i];
            bool isClosing = (runningRaised + amt == targetRaise);
            if (!isClosing && amt < minTranche) revert DustTranche();

            uint256 tokensOut = isClosing
                ? (PoodfunGhostMath.CREATOR_TOKENS - runningTokens)
                : PoodfunGhostMath.mulDiv(PoodfunGhostMath.CREATOR_TOKENS, amt, targetRaise);
            if (tokensOut == 0) revert DustTranche();

            runningRaised += amt;
            runningTokens += tokensOut;
            totalTokensThisTx += tokensOut;

            _notes.push(
                GhostNoteRecord({
                    commitment: noteCommitments[i],
                    quoteAmount: amt,
                    tokenAllocation: tokensOut
                })
            );
        }

        raised = runningRaised;
        totalCreatorTokensAllocated = runningTokens;

        emit GhostTranchesCommitted(firstNoteId, len, totalQuote, totalTokensThisTx, runningRaised);

        if (runningRaised == targetRaise) {
            _launch();
        }
    }

    /// @notice Audit C-05: Privately refund 100% of contributed quote if a 2-tx launch expires without reaching targetRaise.
    function refundExpired(
        uint256 noteId,
        bytes32 salt,
        address recipient,
        uint256 deadline,
        bytes calldata signature
    ) external nonReentrant returns (uint256 quoteAmt) {
        if (launched || launching) revert LaunchInProgress();
        if (block.timestamp < saleDeadline) revert SaleNotExpired();
        if (recipient == address(0)) revert InvalidConfig();
        if (block.timestamp > deadline) revert SignatureExpired();
        if (noteId >= _notes.length) revert NotFound();
        if (noteRefunded[noteId]) revert AlreadyRefunded();

        GhostNoteRecord storage n = _notes[noteId];
        bytes32 structHash = keccak256(abi.encode(REFUND_TYPEHASH, noteId, recipient, deadline));
        address recovered = ECDSA.recover(ECDSA.toTypedDataHash(DOMAIN_SEPARATOR(), structHash), signature);
        if (keccak256(abi.encode(recovered, salt)) != n.commitment) revert InvalidStealthSignature();

        noteRefunded[noteId] = true;
        quoteAmt = n.quoteAmount;

        if (quoteToken == address(0)) {
            recipient.safeTransferETH(quoteAmt);
        } else {
            quoteToken.safeTransfer(recipient, quoteAmt);
        }

        emit ExpiredNoteRefunded(noteId, recipient, quoteAmt);
    }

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
            quoteToken.safeApproveWithRetry(hub, targetRaise);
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

        // Audit M-01: Exempt PoodfunZkShieldedPool from Flap tax transfers so shielded notes match 1:1
        address zkAddr;
        try IPoodfunVaultFactoryZk(vaultFactory).zkPool() returns (address z) {
            zkAddr = z;
        } catch {}
        if (zkAddr != address(0)) {
            p.exemptAddrs = new address[](1);
            p.exemptAddrs[0] = zkAddr;
        } else {
            p.exemptAddrs = new address[](0);
        }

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

    uint256[49] private __gap;
}
