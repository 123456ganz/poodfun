// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/token/ERC20/IERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/security/ReentrancyGuard.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";

interface IPoseidonT3 {
    function hash(uint256 a, uint256 b) external pure returns (uint256);
}

interface IGroth16ShieldedClaimVerifier {
    function verifyProof(
        uint256[2] calldata _pA,
        uint256[2][2] calldata _pB,
        uint256[2] calldata _pC,
        uint256[7] calldata _pubSignals
    ) external view returns (bool);
}

/// @title PoodfunZkShieldedPool (v3.1.0 — Audit-Hardened Groth16 ZK-SNARK Pool)
/// @notice Unified Groth16 ZK-SNARK + Depth-16 Poseidon Merkle Shielded Pool (65,536 leaves, 256-root history):
///         - Access-controlled anti-spam registry: ONLY factory-registered tokens & vaults can insert leaves!
///         - Nothing-up-my-sleeve non-zero ZERO_VALUE empty leaf constant
///         - Duplicate secretHash guard (prevents accidental double-deposit bricking)
///         - Strict relayer binding: open-relayer (`relayer == 0`) requires `relayerFeeBps == 0` (stops MEV fee theft!)
///         - Overflow-safe, gas-bounded `getLeaves(start, count)` (<= 1024/call)
contract PoodfunZkShieldedPool is ReentrancyGuard {
    using SafeTransferLib for address;

    uint256 public constant SNARK_FIELD =
        21888242871839275222246405745257275088548364400416034343698204186575808495617;
    uint256 public constant ZERO_VALUE =
        uint256(keccak256("poodfun.zk.shielded.v3.zero")) % SNARK_FIELD;
    uint32 public constant TREE_DEPTH = 16;
    uint32 public constant MAX_LEAVES = 65_536; // 2^16
    uint32 public constant ROOT_HISTORY_SIZE = 256;
    uint256 public constant MAX_NOTE_AMOUNT = (uint256(1) << 120) - 1;
    uint256 public constant MIN_SHIELD_TOKENS = 1 ether; // Anti-spam & anti-dust minimum (1 whole token)
    uint256 public constant MAX_BATCH_LEAVES = 1024;
    uint256 public constant BPS = 10_000;
    uint256 public constant MAX_RELAYER_FEE_BPS = 100; // <= 1% gasless relayer fee
    uint32 public constant NO_CHANGE_LEAF = type(uint32).max;

    uint256 public constant KIND_TOKEN = 1;
    uint256 public constant KIND_REWARD = 2;

    address public immutable admin;
    IPoseidonT3 public immutable poseidon;
    IGroth16ShieldedClaimVerifier public immutable verifier;

    mapping(address factory => bool enabled) public authorizedFactory;
    mapping(address token => bool enabled) public authorizedToken;
    mapping(address vault => bool enabled) public authorizedVault;

    uint256[16] public zeros;
    uint256[16] public filledSubtrees;
    uint256[256] public roots;
    uint32 public currentRootIndex;
    uint32 public nextLeafIndex;

    uint256[] internal _leaves;
    mapping(uint256 nullifierHash => bool spent) public nullifierUsed;
    mapping(uint256 domainSecretKey => bool used) public secretHashUsed;
    mapping(address token => uint256 totalShielded) public shieldedTokenBalance;
    mapping(address token => uint256 count) public tokenNoteCount;
    mapping(address vault => uint256 count) public rewardNoteCount;

    event FactoryAuthorized(address indexed factory, bool enabled);
    event LaunchRegistered(address indexed factory, address indexed token, address indexed vault);
    event ShieldedLeafInserted(uint32 indexed leafIndex, uint256 indexed commitment, uint256 indexed newRoot);
    event TokensShielded(address indexed token, uint32 indexed leafIndex, uint256 indexed commitment, uint256 amount);
    event ShieldedTokensClaimed(
        address indexed token,
        uint256 indexed nullifierHash,
        address indexed recipient,
        uint256 tokensPaid,
        uint256 relayerFee,
        uint256 changeCommitment,
        uint32 changeLeafIndex
    );
    event RewardNoteMinted(
        address indexed vault,
        uint32 indexed leafIndex,
        uint256 indexed commitment,
        uint256 rewardShares
    );
    event RewardProofConsumed(
        address indexed vault,
        uint256 indexed nullifierHash,
        address indexed recipient,
        uint256 withdrawShares,
        uint256 changeCommitment,
        uint32 changeLeafIndex
    );

    error ZeroAddress();
    error Unauthorized();
    error InvalidAmount();
    error InvalidFieldElement();
    error SecretHashAlreadyUsed();
    error MerkleTreeFull();
    error UnknownMerkleRoot();
    error NullifierAlreadySpent();
    error InvalidZkProof();
    error RelayerFeeTooHigh();
    error InvalidRelayerConfig();
    error UnauthorizedRelayer();
    error InsufficientShieldedBalance();

    constructor(address poseidon_, address verifier_) {
        if (poseidon_ == address(0) || verifier_ == address(0)) revert ZeroAddress();
        admin = msg.sender;
        poseidon = IPoseidonT3(poseidon_);
        verifier = IGroth16ShieldedClaimVerifier(verifier_);

        uint256 currentZero = ZERO_VALUE;
        for (uint32 i = 0; i < TREE_DEPTH; ++i) {
            zeros[i] = currentZero;
            filledSubtrees[i] = currentZero;
            currentZero = poseidon.hash(currentZero, currentZero);
        }
        roots[0] = currentZero;
    }

    function version() external pure returns (string memory) {
        return "v3.1.0";
    }

    function setFactoryAuthorized(address factory, bool enabled) external {
        if (msg.sender != admin) revert Unauthorized();
        if (factory == address(0)) revert ZeroAddress();
        authorizedFactory[factory] = enabled;
        emit FactoryAuthorized(factory, enabled);
    }

    /// @notice Called automatically by an authorized PoodfunGhostVaultFactory upon launching a new token + vault.
    function registerLaunch(address token, address vault) external {
        if (!authorizedFactory[msg.sender]) revert Unauthorized();
        if (token == address(0) || vault == address(0)) revert ZeroAddress();
        authorizedToken[token] = true;
        authorizedVault[vault] = true;
        emit LaunchRegistered(msg.sender, token, vault);
    }

    function computeDomain(address assetOrVault, uint256 kind) public view returns (uint256) {
        return uint256(keccak256(abi.encode(block.chainid, address(this), assetOrVault, kind))) % SNARK_FIELD;
    }

    function latestRoot() external view returns (uint256) {
        return roots[currentRootIndex];
    }

    function isKnownRoot(uint256 root) public view returns (bool) {
        if (root == 0) return false;
        uint32 idx = currentRootIndex;
        for (uint32 i = 0; i < ROOT_HISTORY_SIZE; ++i) {
            if (roots[idx] == root) return true;
            if (idx == 0) {
                idx = ROOT_HISTORY_SIZE - 1;
            } else {
                idx -= 1;
            }
        }
        return false;
    }

    function leafCount() external view returns (uint256) {
        return _leaves.length;
    }

    function getLeaf(uint256 index) external view returns (uint256) {
        return _leaves[index];
    }

    /// @notice Overflow-safe, gas-bounded batch leaf reader (<= 1024 leaves per call).
    function getLeaves(uint256 start, uint256 count) external view returns (uint256[] memory out) {
        uint256 total = _leaves.length;
        if (start >= total || count == 0) return new uint256[](0);
        uint256 rem = total - start;
        uint256 len = count > rem ? rem : count;
        if (len > MAX_BATCH_LEAVES) len = MAX_BATCH_LEAVES;
        out = new uint256[](len);
        for (uint256 i = 0; i < len; ++i) {
            out[i] = _leaves[start + i];
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 1. Authorized Shielded ERC-20 Token Pool (KIND_TOKEN = 1)
    // ─────────────────────────────────────────────────────────────────────────

    function shieldTokens(address token, uint256 secretHash, uint256 amount)
        external
        nonReentrant
        returns (uint32 leafIndex, uint256 commitment, uint256 actualReceived)
    {
        if (!authorizedToken[token]) revert Unauthorized();
        if (secretHash == 0 || secretHash >= SNARK_FIELD) revert InvalidFieldElement();
        if (amount < MIN_SHIELD_TOKENS) revert InvalidAmount();

        uint256 domain = computeDomain(token, KIND_TOKEN);
        uint256 domainKey = poseidon.hash(secretHash, domain);
        if (secretHashUsed[domainKey]) revert SecretHashAlreadyUsed();
        secretHashUsed[domainKey] = true;

        uint256 balBefore = IERC20(token).balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        actualReceived = IERC20(token).balanceOf(address(this)) - balBefore;
        if (actualReceived < MIN_SHIELD_TOKENS || actualReceived > MAX_NOTE_AMOUNT) revert InvalidAmount();

        uint256 inner = poseidon.hash(secretHash, actualReceived);
        commitment = poseidon.hash(inner, domain);

        leafIndex = _insertLeaf(commitment);
        shieldedTokenBalance[token] += actualReceived;
        tokenNoteCount[token] += 1;

        emit TokensShielded(token, leafIndex, commitment, actualReceived);
    }

    function claimShieldedTokens(
        uint256[2] calldata pA,
        uint256[2][2] calldata pB,
        uint256[2] calldata pC,
        uint256 root,
        uint256 nullifierHash,
        address token,
        uint256 withdrawAmount,
        uint256 changeCommitment,
        address recipient,
        address relayer,
        uint16 relayerFeeBps
    ) external nonReentrant returns (uint256 tokensPaid, uint256 relayerFee, uint32 changeLeafIndex) {
        if (token == address(0) || recipient == address(0)) revert ZeroAddress();
        if (withdrawAmount == 0 || withdrawAmount > MAX_NOTE_AMOUNT) revert InvalidAmount();
        if (relayerFeeBps > MAX_RELAYER_FEE_BPS) revert RelayerFeeTooHigh();
        // Audit H-02: forbid open-relayer with non-zero fee (stops MEV mempool fee theft!)
        if (relayer == address(0) && relayerFeeBps != 0) revert InvalidRelayerConfig();
        if (relayer != address(0) && msg.sender != relayer) revert UnauthorizedRelayer();
        if (changeCommitment >= SNARK_FIELD) revert InvalidFieldElement();
        if (!isKnownRoot(root)) revert UnknownMerkleRoot();
        if (nullifierUsed[nullifierHash]) revert NullifierAlreadySpent();
        if (shieldedTokenBalance[token] < withdrawAmount) revert InsufficientShieldedBalance();

        uint256 domain = computeDomain(token, KIND_TOKEN);
        uint256 relayerAndFee = (uint256(uint160(relayer)) << 16) | uint256(relayerFeeBps);

        uint256[7] memory pubSignals = [
            root,
            nullifierHash,
            domain,
            withdrawAmount,
            changeCommitment,
            uint256(uint160(recipient)),
            relayerAndFee
        ];
        if (!verifier.verifyProof(pA, pB, pC, pubSignals)) revert InvalidZkProof();

        nullifierUsed[nullifierHash] = true;
        shieldedTokenBalance[token] -= withdrawAmount;

        changeLeafIndex = NO_CHANGE_LEAF;
        if (changeCommitment != 0) {
            changeLeafIndex = _insertLeaf(changeCommitment);
            tokenNoteCount[token] += 1;
        }

        if (msg.sender != recipient && relayerFeeBps > 0) {
            relayerFee = (withdrawAmount * relayerFeeBps) / BPS;
        }
        tokensPaid = withdrawAmount - relayerFee;

        if (tokensPaid > 0) token.safeTransfer(recipient, tokensPaid);
        if (relayerFee > 0) token.safeTransfer(msg.sender, relayerFee);

        emit ShieldedTokensClaimed(
            token, nullifierHash, recipient, tokensPaid, relayerFee, changeCommitment, changeLeafIndex
        );
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 2. Authorized Per-Vault ZK Trader Reward Shares (KIND_REWARD = 2)
    // ─────────────────────────────────────────────────────────────────────────

    function mintRewardNote(uint256 secretHash, uint256 rewardShares)
        external
        nonReentrant
        returns (uint32 leafIndex, uint256 commitment)
    {
        if (!authorizedVault[msg.sender]) revert Unauthorized();
        if (secretHash == 0 || secretHash >= SNARK_FIELD) revert InvalidFieldElement();
        if (rewardShares == 0 || rewardShares > MAX_NOTE_AMOUNT) revert InvalidAmount();

        uint256 domain = computeDomain(msg.sender, KIND_REWARD);
        uint256 domainKey = poseidon.hash(secretHash, domain);
        if (secretHashUsed[domainKey]) revert SecretHashAlreadyUsed();
        secretHashUsed[domainKey] = true;

        uint256 inner = poseidon.hash(secretHash, rewardShares);
        commitment = poseidon.hash(inner, domain);

        leafIndex = _insertLeaf(commitment);
        rewardNoteCount[msg.sender] += 1;

        emit RewardNoteMinted(msg.sender, leafIndex, commitment, rewardShares);
    }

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
    ) external nonReentrant returns (uint32 changeLeafIndex) {
        if (!authorizedVault[msg.sender]) revert Unauthorized();
        if (recipient == address(0)) revert ZeroAddress();
        if (withdrawShares == 0 || withdrawShares > MAX_NOTE_AMOUNT) revert InvalidAmount();
        if (relayerFeeBps > MAX_RELAYER_FEE_BPS) revert RelayerFeeTooHigh();
        if (relayer == address(0) && relayerFeeBps != 0) revert InvalidRelayerConfig();
        if (relayer != address(0) && caller != relayer) revert UnauthorizedRelayer();
        if (changeCommitment >= SNARK_FIELD) revert InvalidFieldElement();
        if (!isKnownRoot(root)) revert UnknownMerkleRoot();
        if (nullifierUsed[nullifierHash]) revert NullifierAlreadySpent();

        uint256 domain = computeDomain(msg.sender, KIND_REWARD);
        uint256 relayerAndFee = (uint256(uint160(relayer)) << 16) | uint256(relayerFeeBps);

        uint256[7] memory pubSignals = [
            root,
            nullifierHash,
            domain,
            withdrawShares,
            changeCommitment,
            uint256(uint160(recipient)),
            relayerAndFee
        ];
        if (!verifier.verifyProof(pA, pB, pC, pubSignals)) revert InvalidZkProof();

        nullifierUsed[nullifierHash] = true;

        changeLeafIndex = NO_CHANGE_LEAF;
        if (changeCommitment != 0) {
            changeLeafIndex = _insertLeaf(changeCommitment);
            rewardNoteCount[msg.sender] += 1;
        }

        emit RewardProofConsumed(msg.sender, nullifierHash, recipient, withdrawShares, changeCommitment, changeLeafIndex);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Incremental Depth-16 Poseidon Merkle Tree
    // ─────────────────────────────────────────────────────────────────────────

    function _insertLeaf(uint256 leaf) internal returns (uint32 leafIndex) {
        leafIndex = nextLeafIndex;
        if (leafIndex >= MAX_LEAVES) revert MerkleTreeFull();

        uint32 currentIndex = leafIndex;
        uint256 currentLevelHash = leaf;
        uint256 left;
        uint256 right;

        for (uint32 i = 0; i < TREE_DEPTH; ++i) {
            if (currentIndex % 2 == 0) {
                left = currentLevelHash;
                right = zeros[i];
                filledSubtrees[i] = currentLevelHash;
            } else {
                left = filledSubtrees[i];
                right = currentLevelHash;
            }
            currentLevelHash = poseidon.hash(left, right);
            currentIndex /= 2;
        }

        uint32 newRootIndex = (currentRootIndex + 1) % ROOT_HISTORY_SIZE;
        currentRootIndex = newRootIndex;
        roots[newRootIndex] = currentLevelHash;
        nextLeafIndex = leafIndex + 1;
        _leaves.push(leaf);

        emit ShieldedLeafInserted(leafIndex, leaf, currentLevelHash);
    }
}
