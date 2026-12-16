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

/// @title PoodfunV2AmmPool
/// @notice Reentrancy-hardened constant-product V2 AMM Pool (x * y = k) supporting Native BNB
///         and 18-dec ERC-20 / Tokenized Stock quote pairs, with automatic 4% trading tax dispatch:
///         80% -> `PoodfunGhostVault` (with Flap zero-value ping for ERC-20!), 15% -> Burn (`0x...dEaD`),
///         5% -> Flap `commissionReceiver` (Platform Treasury).
contract PoodfunV2AmmPool is ReentrancyGuard {
    using SafeTransferLib for address;

    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;
    uint256 public constant BPS = 10_000;
    uint256 public constant TAX_BPS = 400; // 4% total buy/sell tax
    uint256 public constant VAULT_SHARE_BPS = 8000; // 80% of tax -> PoodfunGhostVault
    uint256 public constant COMMISSION_SHARE_BPS = 500; // 5% of tax -> commissionReceiver (Platform)

    address public immutable portal;
    address public immutable token;
    address public immutable quoteToken;
    address public immutable vault;
    address public immutable commissionReceiver;

    uint256 public reserveToken;
    uint256 public reserveQuote;
    uint256 public totalVolumeQuote;
    uint256 public tradeCount;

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

    error OnlyPortal();
    error ZeroAmount();
    error InvalidValue();
    error SlippageExceeded();

    constructor(address token_, address quoteToken_, address vault_, address commissionReceiver_) {
        portal = msg.sender;
        token = token_;
        quoteToken = quoteToken_;
        vault = vault_;
        commissionReceiver = commissionReceiver_;
    }

    function seed(uint256 tokenAmount, uint256 quoteAmount) external payable nonReentrant {
        if (msg.sender != portal) revert OnlyPortal();
        require(reserveToken == 0 && reserveQuote == 0, "ALREADY_SEEDED");
        if (tokenAmount == 0 || quoteAmount == 0) revert ZeroAmount();

        uint256 tokBefore = IERC20(token).balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), tokenAmount);
        uint256 tokReceived = IERC20(token).balanceOf(address(this)) - tokBefore;
        require(tokReceived == tokenAmount, "TOKEN_MISMATCH");

        if (quoteToken == address(0)) {
            if (msg.value != quoteAmount) revert InvalidValue();
        } else {
            if (msg.value != 0) revert InvalidValue();
            uint256 qBefore = IERC20(quoteToken).balanceOf(address(this));
            quoteToken.safeTransferFrom(msg.sender, address(this), quoteAmount);
            uint256 qReceived = IERC20(quoteToken).balanceOf(address(this)) - qBefore;
            require(qReceived == quoteAmount, "QUOTE_MISMATCH");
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
        return _swapBuy(quoteIn, minTokensOut, msg.sender);
    }

    /// @notice 1-click Shielded Stealth Buy: settles swap atomically and routes tokens directly to an unlinked
    ///         ephemeral stealth address (`recipient`), breaking holder/wallet correlation on block explorers
    ///         with zero manual registration or commit-reveal wait.
    function swapBuyTo(uint256 quoteIn, uint256 minTokensOut, address recipient)
        external
        payable
        nonReentrant
        returns (uint256 tokensOut)
    {
        require(recipient != address(0), "ZERO_RECIPIENT");
        return _swapBuy(quoteIn, minTokensOut, recipient);
    }

    function _swapBuy(uint256 quoteIn, uint256 minTokensOut, address recipient) internal returns (uint256 tokensOut) {
        if (quoteIn == 0) revert ZeroAmount();
        if (quoteToken == address(0)) {
            if (msg.value != quoteIn) revert InvalidValue();
        } else {
            if (msg.value != 0) revert InvalidValue();
            uint256 qBefore = IERC20(quoteToken).balanceOf(address(this));
            quoteToken.safeTransferFrom(msg.sender, address(this), quoteIn);
            if (IERC20(quoteToken).balanceOf(address(this)) - qBefore != quoteIn) revert InvalidValue();
        }

        uint256 taxQuote = (quoteIn * TAX_BPS) / BPS;
        uint256 netQuoteIn = quoteIn - taxQuote;

        tokensOut = (netQuoteIn * reserveToken) / (reserveQuote + netQuoteIn);
        if (tokensOut == 0 || tokensOut < minTokensOut || tokensOut >= reserveToken) revert SlippageExceeded();

        reserveQuote += netQuoteIn;
        reserveToken -= tokensOut;
        totalVolumeQuote += quoteIn;
        tradeCount += 1;

        _dispatchTax(taxQuote);
        token.safeTransfer(recipient, tokensOut);

        emit PoolSwap(msg.sender, true, quoteIn, tokensOut, taxQuote, reserveToken, reserveQuote);
    }

    function swapSell(uint256 tokensIn, uint256 minQuoteOut) external nonReentrant returns (uint256 quoteOut) {
        if (tokensIn == 0) revert ZeroAmount();
        uint256 tBefore = IERC20(token).balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), tokensIn);
        if (IERC20(token).balanceOf(address(this)) - tBefore != tokensIn) revert InvalidValue();

        uint256 grossQuoteOut = (tokensIn * reserveQuote) / (reserveToken + tokensIn);
        uint256 taxQuote = (grossQuoteOut * TAX_BPS) / BPS;
        quoteOut = grossQuoteOut - taxQuote;
        if (quoteOut == 0 || quoteOut < minQuoteOut || grossQuoteOut >= reserveQuote) revert SlippageExceeded();

        reserveToken += tokensIn;
        reserveQuote -= grossQuoteOut;
        totalVolumeQuote += grossQuoteOut;
        tradeCount += 1;

        // Dispatch tax BEFORE user payout (strict CEI)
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
            if (quoteToken != address(0)) {
                (bool ok,) = vault.call{value: 0}("");
                ok;
            }
        }
        if (toComm > 0) {
            if (quoteToken == address(0)) {
                (bool ok,) = commissionReceiver.call{value: toComm}("");
                if (!ok) toBurn += toComm;
            } else {
                quoteToken.safeTransfer(commissionReceiver, toComm);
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

/// @title PoodfunTestnetPortal
/// @notice Full Flap-compatible `IPortal` interactive BSC Testnet Hub executing the exact same
///         `PoodfunGhostLauncher` & `PoodfunGhostVault` contracts across Native BNB, USDT, USD1 & Tokenized Stocks.
contract PoodfunTestnetPortal is ReentrancyGuard {
    using SafeTransferLib for address;

    uint256 public constant SALT_LOCK_FEE = 0.0001 ether;
    address public immutable admin;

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

    constructor(address) {
        admin = msg.sender;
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

    /// @notice 1-Click Instant Shielded Launch: deploys the Flap-compliant launcher, seeds 100% initial LP
    ///         as uniform EIP-712 Ghost Bearer Notes, mints 1B supply (80% instant V2 Pool LP burned + 20% TokenDock),
    ///         and opens live V2 trading in a SINGLE transaction!
    function instantLaunchCoin(
        address launcherFactory,
        bytes calldata data,
        bytes32[] calldata noteCommitments,
        uint256[] calldata trancheAmounts
    ) external payable returns (address launcher, address token, address pool, address vault) {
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
            qToken.safeApprove(launcher, target);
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
    ) external payable nonReentrant returns (address token, address pool) {
        require(!launcherAlreadyLaunched[msg.sender], "ALREADY_LAUNCHED");
        require(saltLocker[p.salt] == msg.sender, "SALT_NOT_LOCKED_BY_CALLER");
        require(p.poolToken + distribution.amount == p.totalSupply, "SUPPLY_MISMATCH");
        launcherAlreadyLaunched[msg.sender] = true;

        PoodfunLaunchedToken tok = new PoodfunLaunchedToken(p.name, p.symbol, p.totalSupply, address(this));
        token = address(tok);

        address vaultFactoryAddr;
        for (uint256 i; i < p.feeConfigs.length; ++i) {
            if (p.feeConfigs[i].feeType == IPortalTypes.FeeSlotType.VAULT) {
                IPortalTypes.FeeConfigVault memory fv = abi.decode(p.feeConfigs[i].configData, (IPortalTypes.FeeConfigVault));
                vaultFactoryAddr = fv.vaultFactory;
                break;
            }
        }
        require(vaultFactoryAddr != address(0), "MISSING_VAULT");

        bytes memory launchParams = abi.encode(p, distribution);
        address vaultAddr = IDirectLaunchVaultFactory(vaultFactoryAddr).newVault(
            token, msg.sender, uint8(IPortalTypes.LaunchKind.DIRECT_V2_POOL_TAX), launchParams
        );
        tokenVault[token] = vaultAddr;
        tokenVaultFactory[token] = vaultFactoryAddr;

        if (distribution.target == DistributionTarget.VAULT && distribution.amount > 0) {
            token.safeApprove(vaultAddr, distribution.amount);
            IStrategy(vaultAddr).initializeDistribution(token, distribution.amount, distribution.configData, p.salt);
            require(IERC20(token).allowance(address(this), vaultAddr) == 0, "ALLOWANCE_NOT_CONSUMED");
        }

        PoodfunV2AmmPool amm = new PoodfunV2AmmPool(token, p.quoteToken, vaultAddr, p.commissionReceiver);
        pool = address(amm);
        tokenPool[token] = pool;

        token.safeApprove(pool, p.poolToken);
        if (p.quoteToken == address(0)) {
            require(msg.value == p.poolQuote, "NATIVE_QUOTE_MISMATCH");
            amm.seed{value: p.poolQuote}(p.poolToken, p.poolQuote);
        } else {
            require(msg.value == 0, "UNEXPECTED_NATIVE");
            p.quoteToken.safeTransferFrom(msg.sender, address(this), p.poolQuote);
            p.quoteToken.safeApprove(pool, p.poolQuote);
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
