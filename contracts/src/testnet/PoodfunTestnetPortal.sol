// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "@openzeppelin/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/token/ERC20/IERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/security/ReentrancyGuard.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {IPortalTypes, IPortal} from "src/flap/IPortal.sol";
import {ILauncherFactory, LauncherRecord} from "src/flap/ILauncher.sol";
import {IDirectLaunchVaultFactory, ITokenDock} from "src/flap/ILaunchVaultSpec.sol";
import {Distribution, DistributionTarget} from "src/flap/Distribution.sol";
import {IStrategy} from "src/flap/IStrategy.sol";
import {PoodfunGhostMath} from "../poodfun/PoodfunGhostMath.sol";

/// @title PoodfunLaunchedToken
/// @notice Standard 1B fixed-supply ERC-20 token minted atomically during a Poodfun Pool Launch.
contract PoodfunLaunchedToken is ERC20 {
    constructor(string memory name_, string memory symbol_, uint256 totalSupply_, address portal_)
        ERC20(name_, symbol_)
    {
        _mint(portal_, totalSupply_);
    }
}

/// @title PoodfunTestnetTokenDock
/// @notice Reentrancy-hardened BSC Testnet mirror of Flap's `TokenDockRouter`.
contract PoodfunTestnetTokenDock is ITokenDock, ReentrancyGuard {
    using SafeTransferLib for address;

    mapping(address token => mapping(address owner => uint256)) public override balanceOf;
    mapping(address token => uint256) public override totalReserved;

    function deposit(address token, uint256 amount) external override nonReentrant {
        uint256 beforeBal = IERC20(token).balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = IERC20(token).balanceOf(address(this)) - beforeBal;
        balanceOf[token][msg.sender] += received;
        totalReserved[token] += received;
        emit FlapTokenDockDeposited(token, msg.sender, received);
    }

    function withdraw(address token, uint256 amount, address to) external override nonReentrant {
        require(balanceOf[token][msg.sender] >= amount, "INSUFFICIENT_DOCK_BALANCE");
        balanceOf[token][msg.sender] -= amount;
        totalReserved[token] -= amount;
        token.safeTransfer(to, amount);
        emit FlapTokenDockWithdrawn(token, msg.sender, to, amount);
    }

    function isWhitelisted(address, address) external pure override returns (bool) {
        return true;
    }
}

interface IPoodfunVaultZkHook {
    function sync() external;
    function recordDirectBuyReward(address trader, uint256 quoteWeight) external;
    function recordZkBuyReward(uint256 rewardSecretHash, uint256 quoteWeight)
        external
        payable
        returns (uint32 rewardLeafIndex, uint256 rewardCommitment, uint256 rewardShares);
}

interface IPoodfunZkPoolHook {
    function shieldTokens(address token, uint256 secretHash, uint256 amount)
        external
        returns (uint32 leafIndex, uint256 commitment, uint256 actualReceived);
}

/// @title PoodfunV2AmmPool (v3.1.0 — Audit-Hardened Groth16 ZK-SNARK Pool)
/// @notice Constant-product V2 AMM Pool (x * y = k) with clean 2.0% all-in-one tax:
///         - Audit C-02/M-08: Rounds tax UP (`mulDivUp`) & enforces MIN_TRADE_QUOTE = 10,000 wei (no zero-tax dust swaps!)
///         - Audit H-03: Quantizes `buyShieldedZk` shielded output down to clean whole-token `1 ether` buckets
///           (sub-token dust stays in AMM `reserveToken` benefiting LPs, eliminating 18-decimal wei-dust fingerprinting!)
///         - Audit M-01: Captures & emits exact `actualReceived` from `zkPool.shieldTokens`!
///         - Audit L-02: Uses `safeApproveWithRetry`!
contract PoodfunV2AmmPool is ReentrancyGuard {
    using SafeTransferLib for address;

    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;
    uint256 public constant BPS = 10_000;
    uint256 public constant TAX_BPS = 200; // Clean 2.0% all-in-one tax
    uint256 public constant VAULT_SHARE_BPS = 8500; // 85% of tax -> PoodfunGhostVault
    uint256 public constant COMMISSION_SHARE_BPS = 500; // 5% of tax -> Flap commissionReceiver
    uint256 public constant MIN_TRADE_QUOTE = 10_000; // Prevents zero-tax dust buys/sells

    address public immutable portal;
    address public immutable token;
    address public immutable quoteToken;
    address public immutable vault;
    address public immutable commissionReceiver;
    address public immutable zkPool;

    uint256 public reserveToken;
    uint256 public reserveQuote;
    uint256 public totalVolumeQuote;
    uint256 public tradeCount;
    uint256 public zkBuyCount;

    event PoolSeeded(uint256 reserveToken, uint256 reserveQuote);
    event PoolSwap(
        address indexed trader,
        bool isBuy,
        uint256 quoteDelta,
        uint256 tokenDelta,
        uint256 taxQuote,
        uint256 newReserveToken,
        uint256 newReserveQuote
    );
    event ZkShieldedBuy(
        uint32 indexed tokenLeafIndex,
        uint32 indexed rewardLeafIndex,
        uint256 tokenCommitment,
        uint256 rewardCommitment,
        uint256 quoteIn,
        uint256 tokensShielded,
        uint256 rewardShares
    );

    error OnlyPortal();
    error ZeroAmount();
    error InvalidValue();
    error SlippageExceeded();
    error InvalidCommitment();

    constructor(
        address token_,
        address quoteToken_,
        address vault_,
        address commissionReceiver_,
        address zkPool_
    ) {
        portal = msg.sender;
        token = token_;
        quoteToken = quoteToken_;
        vault = vault_;
        commissionReceiver = commissionReceiver_;
        zkPool = zkPool_;
    }

    function seed(uint256 tokenAmount, uint256 quoteAmount) external payable nonReentrant {
        if (msg.sender != portal) revert OnlyPortal();
        require(reserveToken == 0 && reserveQuote == 0, "ALREADY_SEEDED");
        if (tokenAmount == 0 || quoteAmount == 0) revert ZeroAmount();

        uint256 tokBefore = IERC20(token).balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), tokenAmount);
        require(IERC20(token).balanceOf(address(this)) - tokBefore == tokenAmount, "TOKEN_MISMATCH");

        if (quoteToken == address(0)) {
            if (msg.value != quoteAmount) revert InvalidValue();
        } else {
            if (msg.value != 0) revert InvalidValue();
            uint256 qBefore = IERC20(quoteToken).balanceOf(address(this));
            quoteToken.safeTransferFrom(msg.sender, address(this), quoteAmount);
            require(IERC20(quoteToken).balanceOf(address(this)) - qBefore == quoteAmount, "QUOTE_MISMATCH");
        }

        reserveToken = tokenAmount;
        reserveQuote = quoteAmount;
        emit PoolSeeded(tokenAmount, quoteAmount);
    }

    function getReserves() external view returns (uint256 _reserveToken, uint256 _reserveQuote) {
        return (reserveToken, reserveQuote);
    }

    function spotPriceQuotePerToken() external view returns (uint256) {
        if (reserveToken == 0) return 0;
        return (reserveQuote * 1e18) / reserveToken;
    }

    function swapBuy(uint256 quoteIn, uint256 minTokensOut) external payable nonReentrant returns (uint256 tokensOut) {
        uint256 taxQuote;
        (tokensOut, taxQuote) = _executeBuyMath(quoteIn, minTokensOut);
        IPoodfunVaultZkHook(vault).recordDirectBuyReward(msg.sender, quoteIn);
        _dispatchTax(taxQuote);
        token.safeTransfer(msg.sender, tokensOut);
        emit PoolSwap(msg.sender, true, quoteIn, tokensOut, taxQuote, reserveToken, reserveQuote);
    }

    /// @notice TRUE Unlinkable Groth16 ZK-SNARK Shielded Buy (Depth-16 Poseidon Merkle Tree):
    ///         - Audit H-03: Quantizes shielded token amount down to whole-token `1 ether` buckets (sub-token dust stays in AMM!)
    ///         - Audit M-01: Captures and emits `actualReceived` from `zkPool.shieldTokens`!
    function buyShieldedZk(
        uint256 quoteIn,
        uint256 minTokensOut,
        uint256 tokenSecretHash,
        uint256 rewardSecretHash
    )
        external
        payable
        nonReentrant
        returns (
            uint32 tokenLeafIndex,
            uint32 rewardLeafIndex,
            uint256 tokensShielded,
            uint256 rewardShares
        )
    {
        if (tokenSecretHash == 0 || rewardSecretHash == 0) revert InvalidCommitment();
        uint256 rawTokensOut;
        uint256 taxQuote;
        (rawTokensOut, taxQuote) = _executeBuyMath(quoteIn, minTokensOut);

        // Audit H-03: Quantize shielded output to clean whole-token buckets (zero 18-decimal wei fingerprint!)
        uint256 quantizedOut = (rawTokensOut / 1 ether) * 1 ether;
        if (quantizedOut == 0 || quantizedOut < minTokensOut) revert SlippageExceeded();
        uint256 weiDust = rawTokensOut - quantizedOut;
        if (weiDust > 0) {
            reserveToken += weiDust; // Return tiny < 1-token dust cleanly to AMM LPs
        }

        // 1. Lock quantized tokens into PoodfunZkShieldedPool & capture exact actualReceived (Audit M-01)
        token.safeApproveWithRetry(zkPool, quantizedOut);
        uint256 tokenCommitment;
        (tokenLeafIndex, tokenCommitment, tokensShielded) =
            IPoodfunZkPoolHook(zkPool).shieldTokens(token, tokenSecretHash, quantizedOut);

        // 2. Sync Vault BEFORE sending this trade's tax, then route 85% directly into recordZkBuyReward
        IPoodfunVaultZkHook(vault).sync();
        uint256 toVault = (taxQuote * VAULT_SHARE_BPS) / BPS;
        uint256 toComm = commissionReceiver != address(0) ? (taxQuote * COMMISSION_SHARE_BPS) / BPS : 0;
        uint256 toBurn = taxQuote - toVault - toComm;

        uint256 rewardCommitment;
        if (quoteToken == address(0)) {
            (rewardLeafIndex, rewardCommitment, rewardShares) =
                IPoodfunVaultZkHook(vault).recordZkBuyReward{value: toVault}(rewardSecretHash, quoteIn);
        } else {
            if (toVault > 0) quoteToken.safeTransfer(vault, toVault);
            (rewardLeafIndex, rewardCommitment, rewardShares) =
                IPoodfunVaultZkHook(vault).recordZkBuyReward(rewardSecretHash, quoteIn);
        }

        _dispatchCommAndBurn(toComm, toBurn);
        zkBuyCount += 1;

        emit ZkShieldedBuy(
            tokenLeafIndex, rewardLeafIndex, tokenCommitment, rewardCommitment, quoteIn, tokensShielded, rewardShares
        );
        emit PoolSwap(msg.sender, true, quoteIn, tokensShielded, taxQuote, reserveToken, reserveQuote);
    }

    function _executeBuyMath(uint256 quoteIn, uint256 minTokensOut)
        internal
        returns (uint256 tokensOut, uint256 taxQuote)
    {
        if (quoteIn < MIN_TRADE_QUOTE) revert ZeroAmount();
        if (quoteToken == address(0)) {
            if (msg.value != quoteIn) revert InvalidValue();
        } else {
            if (msg.value != 0) revert InvalidValue();
            uint256 qBefore = IERC20(quoteToken).balanceOf(address(this));
            quoteToken.safeTransferFrom(msg.sender, address(this), quoteIn);
            if (IERC20(quoteToken).balanceOf(address(this)) - qBefore != quoteIn) revert InvalidValue();
        }

        // Audit C-02/M-08: Round tax UP so zero-tax dust swaps are impossible
        taxQuote = PoodfunGhostMath.mulDivUp(quoteIn, TAX_BPS, BPS);
        uint256 netQuoteIn = quoteIn - taxQuote;

        tokensOut = (netQuoteIn * reserveToken) / (reserveQuote + netQuoteIn);
        if (tokensOut == 0 || tokensOut < minTokensOut || tokensOut >= reserveToken) revert SlippageExceeded();

        reserveQuote += netQuoteIn;
        reserveToken -= tokensOut;
        totalVolumeQuote += quoteIn;
        tradeCount += 1;
    }

    function swapSell(uint256 tokensIn, uint256 minQuoteOut) external nonReentrant returns (uint256 quoteOut) {
        if (tokensIn == 0) revert ZeroAmount();
        uint256 tBefore = IERC20(token).balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), tokensIn);
        if (IERC20(token).balanceOf(address(this)) - tBefore != tokensIn) revert InvalidValue();

        uint256 grossQuoteOut = (tokensIn * reserveQuote) / (reserveToken + tokensIn);
        if (grossQuoteOut < MIN_TRADE_QUOTE) revert ZeroAmount();
        uint256 taxQuote = PoodfunGhostMath.mulDivUp(grossQuoteOut, TAX_BPS, BPS);
        quoteOut = grossQuoteOut - taxQuote;
        if (quoteOut == 0 || quoteOut < minQuoteOut || grossQuoteOut >= reserveQuote) revert SlippageExceeded();

        reserveToken += tokensIn;
        reserveQuote -= grossQuoteOut;
        totalVolumeQuote += grossQuoteOut;
        tradeCount += 1;

        _dispatchTax(taxQuote);
        _sendQuote(msg.sender, quoteOut);

        emit PoolSwap(msg.sender, false, grossQuoteOut, tokensIn, taxQuote, reserveToken, reserveQuote);
    }

    function _dispatchTax(uint256 taxQuote) internal {
        if (taxQuote == 0) return;
        uint256 toVault = (taxQuote * VAULT_SHARE_BPS) / BPS;
        uint256 toComm = commissionReceiver != address(0) ? (taxQuote * COMMISSION_SHARE_BPS) / BPS : 0;
        uint256 toBurn = taxQuote - toVault - toComm;

        if (toVault > 0) {
            _sendQuote(vault, toVault);
            IPoodfunVaultZkHook(vault).sync();
        }
        _dispatchCommAndBurn(toComm, toBurn);
    }

    function _dispatchCommAndBurn(uint256 toComm, uint256 toBurn) internal {
        if (toComm > 0) {
            if (quoteToken == address(0)) {
                (bool ok,) = commissionReceiver.call{value: toComm}("");
                if (!ok) toBurn += toComm;
            } else {
                // Audit M-03: Guard ERC-20 commission transfer so a rejecting receiver cannot brick swaps
                (bool ok, bytes memory ret) = quoteToken.call(
                    abi.encodeWithSelector(IERC20.transfer.selector, commissionReceiver, toComm)
                );
                if (!ok || (ret.length > 0 && !abi.decode(ret, (bool)))) {
                    toBurn += toComm;
                }
            }
        }
        if (toBurn > 0) _sendQuote(DEAD, toBurn);
    }

    function _sendQuote(address to, uint256 amount) internal {
        if (quoteToken == address(0)) {
            to.safeTransferETH(amount);
        } else {
            quoteToken.safeTransfer(to, amount);
        }
    }
}

interface IPoodfunLauncherInstant {
    function quoteToken() external view returns (address);
    function targetRaise() external view returns (uint256);
    function launched() external view returns (bool);
    function token() external view returns (address);
    function pool() external view returns (address);
    function vault() external view returns (address);
    function contributeShielded(bytes32[] calldata noteCommitments, uint256[] calldata trancheAmounts) external payable;
}

/// @title PoodfunTestnetPortal (v3.1.0 — Audit-Hardened Groth16 ZK-SNARK)
/// @notice Full Flap-compatible `IPortal` interactive BSC Testnet Hub for Poodfun v3.1.
contract PoodfunTestnetPortal is ReentrancyGuard {
    using SafeTransferLib for address;

    uint256 public constant SALT_LOCK_FEE = 0.0001 ether;
    address public immutable admin;
    address public immutable zkPool;

    mapping(bytes32 => address) public saltLocker;
    mapping(address => LauncherRecord) internal _launchers;
    mapping(address => address) public tokenVault;
    mapping(address => address) public tokenVaultFactory;
    mapping(address => address) public tokenPool;
    mapping(address => bool) public enabledLauncherFactory;
    mapping(address => bool) public launcherAlreadyLaunched;

    address[] public allLaunchers;
    address[] public allTokens;

    event FlapNewLauncherCreated(address indexed launcher, address indexed factory, address indexed creator);
    event FlapDirectLaunched(
        address indexed token,
        address indexed pool,
        address indexed vault,
        address launcher,
        address quoteToken
    );

    constructor(address, address zkPool_) {
        require(zkPool_ != address(0), "ZERO_ZK_POOL");
        admin = msg.sender;
        zkPool = zkPool_;
    }

    function setLauncherFactoryEnabled(address factory, bool enabled) external {
        require(msg.sender == admin, "ONLY_ADMIN");
        enabledLauncherFactory[factory] = enabled;
    }

    function withdrawFees(address to) external {
        require(msg.sender == admin, "ONLY_ADMIN");
        require(to != address(0), "ZERO_ADDR");
        uint256 bal = address(this).balance;
        if (bal > 0) to.safeTransferETH(bal);
    }

    function lockSalt(bytes32 salt, uint8) external payable {
        require(msg.value == SALT_LOCK_FEE, "BAD_SALT_FEE");
        require(saltLocker[salt] == address(0), "SALT_LOCKED");
        saltLocker[salt] = msg.sender;
    }

    function newLauncher(address launcherFactory, bytes calldata data) external payable returns (address launcher) {
        require(enabledLauncherFactory[launcherFactory], "FACTORY_NOT_ENABLED");
        launcher = ILauncherFactory(launcherFactory).newLauncher{value: msg.value}(msg.sender, data);
        _launchers[launcher] = LauncherRecord({launcherFactory: launcherFactory});
        allLaunchers.push(launcher);
        emit FlapNewLauncherCreated(launcher, launcherFactory, msg.sender);
    }

    /// @notice Audit M-07: Reentrancy-hardened atomic 1-click launch
    function instantLaunchCoin(
        address launcherFactory,
        bytes calldata data,
        bytes32[] calldata noteCommitments,
        uint256[] calldata trancheAmounts
    ) external payable nonReentrant returns (address launcher, address token, address pool, address vault) {
        require(enabledLauncherFactory[launcherFactory], "FACTORY_NOT_ENABLED");
        require(msg.value >= SALT_LOCK_FEE, "BAD_SALT_FEE");

        launcher = ILauncherFactory(launcherFactory).newLauncher{value: SALT_LOCK_FEE}(msg.sender, data);
        _launchers[launcher] = LauncherRecord({launcherFactory: launcherFactory});
        allLaunchers.push(launcher);
        emit FlapNewLauncherCreated(launcher, launcherFactory, msg.sender);

        IPoodfunLauncherInstant l = IPoodfunLauncherInstant(launcher);
        address qToken = l.quoteToken();
        uint256 target = l.targetRaise();

        if (qToken == address(0)) {
            require(msg.value == SALT_LOCK_FEE + target, "NATIVE_LP_MISMATCH");
            l.contributeShielded{value: target}(noteCommitments, trancheAmounts);
        } else {
            require(msg.value == SALT_LOCK_FEE, "UNEXPECTED_NATIVE");
            uint256 qBefore = IERC20(qToken).balanceOf(address(this));
            qToken.safeTransferFrom(msg.sender, address(this), target);
            require(IERC20(qToken).balanceOf(address(this)) - qBefore == target, "QUOTE_PULL_MISMATCH");
            qToken.safeApproveWithRetry(launcher, target);
            l.contributeShielded(noteCommitments, trancheAmounts);
            require(IERC20(qToken).allowance(address(this), launcher) == 0, "ALLOWANCE_LEFTOVER");
        }

        require(l.launched(), "INSTANT_LAUNCH_INCOMPLETE");
        return (launcher, l.token(), l.pool(), l.vault());
    }

    function getLauncher(address launcher) external view returns (LauncherRecord memory) {
        return _launchers[launcher];
    }

    function getLaunchVault(address token) external view returns (address vault, address vaultFactory) {
        return (tokenVault[token], tokenVaultFactory[token]);
    }

    function launchTaxTokenV2(
        IPortalTypes.CreateTaxTokenParams calldata p,
        Distribution calldata distribution,
        IPortalTypes.CreatorBuyParams calldata
    ) external payable returns (address token, address pool) {
        // Audit M-07: Only registered launchers created via an enabled factory may launch!
        require(_launchers[msg.sender].launcherFactory != address(0), "UNREGISTERED_LAUNCHER");
        require(!launcherAlreadyLaunched[msg.sender], "ALREADY_LAUNCHED");
        require(saltLocker[p.salt] == msg.sender, "SALT_NOT_LOCKED_BY_CALLER");
        require(p.poolToken + distribution.amount == p.totalSupply, "SUPPLY_MISMATCH");
        launcherAlreadyLaunched[msg.sender] = true;

        PoodfunLaunchedToken tok = new PoodfunLaunchedToken(p.name, p.symbol, p.totalSupply, address(this));
        token = address(tok);

        address vaultFactoryAddr;
        uint256 totalFeeBps;
        for (uint256 i; i < p.feeConfigs.length; ++i) {
            totalFeeBps += p.feeConfigs[i].bps;
            if (p.feeConfigs[i].feeType == IPortalTypes.FeeSlotType.VAULT) {
                IPortalTypes.FeeConfigVault memory fv = abi.decode(p.feeConfigs[i].configData, (IPortalTypes.FeeConfigVault));
                vaultFactoryAddr = fv.vaultFactory;
            }
        }
        require(vaultFactoryAddr != address(0), "MISSING_VAULT");
        require(totalFeeBps == 10_000, "FEE_BPS_SUM_MISMATCH");

        bytes memory launchParams = abi.encode(p, distribution);
        address vaultAddr = IDirectLaunchVaultFactory(vaultFactoryAddr).newVault(
            token, msg.sender, uint8(IPortalTypes.LaunchKind.DIRECT_V2_POOL_TAX), launchParams
        );
        tokenVault[token] = vaultAddr;
        tokenVaultFactory[token] = vaultFactoryAddr;

        if (distribution.target == DistributionTarget.VAULT && distribution.amount > 0) {
            token.safeApproveWithRetry(vaultAddr, distribution.amount);
            IStrategy(vaultAddr).initializeDistribution(token, distribution.amount, distribution.configData, p.salt);
            require(IERC20(token).allowance(address(this), vaultAddr) == 0, "ALLOWANCE_NOT_CONSUMED");
        }

        PoodfunV2AmmPool amm = new PoodfunV2AmmPool(token, p.quoteToken, vaultAddr, p.commissionReceiver, zkPool);
        pool = address(amm);
        tokenPool[token] = pool;

        token.safeApproveWithRetry(pool, p.poolToken);
        if (p.quoteToken == address(0)) {
            require(msg.value == p.poolQuote, "NATIVE_QUOTE_MISMATCH");
            amm.seed{value: p.poolQuote}(p.poolToken, p.poolQuote);
        } else {
            require(msg.value == 0, "UNEXPECTED_NATIVE");
            uint256 qBefore = IERC20(p.quoteToken).balanceOf(address(this));
            p.quoteToken.safeTransferFrom(msg.sender, address(this), p.poolQuote);
            require(IERC20(p.quoteToken).balanceOf(address(this)) - qBefore == p.poolQuote, "QUOTE_SEED_MISMATCH");
            p.quoteToken.safeApproveWithRetry(pool, p.poolQuote);
            amm.seed(p.poolToken, p.poolQuote);
        }

        allTokens.push(token);
        emit FlapDirectLaunched(token, pool, vaultAddr, msg.sender, p.quoteToken);
    }

    function getAllLaunchers() external view returns (address[] memory) {
        return allLaunchers;
    }

    function getAllTokens() external view returns (address[] memory) {
        return allTokens;
    }
}
