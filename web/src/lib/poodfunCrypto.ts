import { encodeAbiParameters, isAddress, isHex, keccak256, parseEther, toHex, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

export const TOTAL_SUPPLY = parseEther('1000000000'); // 1B
export const POOL_TOKEN = parseEther('800000000'); // 800M (80% instant public float in V2 Pool, LP burned)
export const RESERVE_TOKEN = parseEther('200000000'); // 200M (20% guarded in Flap TokenDock)
export const TRADER_REWARD_TOKENS = parseEther('150000000'); // 150M (15% Direct & Private Trader Rewards)
export const CREATOR_TOKENS = parseEther('50000000'); // 50M (5% Creator Private Vesting)
export const CURVE_DONOR_TOKENS = CREATOR_TOKENS;
export const VIRTUAL_Y0 = parseEther('140000000');
export const VIRTUAL_Y_END = parseEther('40000000');

export interface StoredShieldedBuyNote {
  id: string; // `${pool.toLowerCase()}:${buyNoteId}`
  buyNoteId: number;
  rewardNoteId: number;
  pool: Address;
  vault: Address;
  token: Address;
  tokenName: string;
  tokenSymbol: string;
  quoteSymbol: string;
  quoteInWei: string;
  tokensLockedWei: string;
  buyCommitment: Hex;
  buySalt: Hex;
  buySignerPrivateKey: Hex;
  buySignerAddress: Address;
  rewardCommitment: Hex;
  rewardSalt: Hex;
  rewardSignerPrivateKey: Hex;
  rewardSignerAddress: Address;
  txHash: Hex;
  createdAt: number;
  claimedTokens?: boolean;
}

export interface StoredStealthPosition {
  id: string;
  token: Address;
  tokenSymbol: string;
  tokenName: string;
  pool: Address;
  quoteSymbol: string;
  stealthAddress: Address;
  stealthPrivateKey: Hex;
  boughtQuoteWei: string;
  txHash: Hex;
  createdAt: number;
}

export interface StoredGhostNote {
  id: string; // `${launcher.toLowerCase()}:${noteId}`
  noteId: number;
  launcher: Address;
  vault?: Address;
  tokenName: string;
  tokenSymbol: string;
  quoteSymbol: string;
  quoteAmountWei: string;
  tokenAllocationWei: string;
  commitment: Hex;
  salt: Hex;
  signerPrivateKey: Hex;
  signerAddress: Address;
  createdAt: number;
  retired?: boolean;
  refunded?: boolean;
}

const STORAGE_KEY = 'poodfun_ghost_notes_v3';
const STEALTH_POS_KEY = 'poodfun_stealth_positions_v2';
const SHIELDED_BUY_KEY = 'poodfun_shielded_buys_v2';

export function loadShieldedBuyNotes(): StoredShieldedBuyNote[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SHIELDED_BUY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (n) =>
        n &&
        typeof n.id === 'string' &&
        typeof n.buyNoteId === 'number' &&
        typeof n.pool === 'string' &&
        isAddress(n.pool) &&
        typeof n.buySignerPrivateKey === 'string' &&
        isHex(n.buySignerPrivateKey)
    );
  } catch {
    return [];
  }
}

export function saveShieldedBuyNotes(notes: StoredShieldedBuyNote[]): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(SHIELDED_BUY_KEY, JSON.stringify(notes));
    return true;
  } catch {
    return false;
  }
}

export function addShieldedBuyNote(note: StoredShieldedBuyNote): StoredShieldedBuyNote[] {
  const existing = loadShieldedBuyNotes();
  const next = [note, ...existing.filter((x) => x.id !== note.id)].slice(0, 100);
  saveShieldedBuyNotes(next);
  return next;
}

export function loadStealthPositions(): StoredStealthPosition[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STEALTH_POS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p) =>
        p &&
        typeof p.id === 'string' &&
        typeof p.token === 'string' &&
        isAddress(p.token) &&
        typeof p.stealthAddress === 'string' &&
        isAddress(p.stealthAddress) &&
        typeof p.stealthPrivateKey === 'string' &&
        isHex(p.stealthPrivateKey)
    );
  } catch {
    return [];
  }
}

export function addStealthPosition(pos: StoredStealthPosition): StoredStealthPosition[] {
  const existing = loadStealthPositions();
  const next = [pos, ...existing.filter((x) => x.id !== pos.id)].slice(0, 64);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STEALTH_POS_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }
  return next;
}

export function randomBytes32(): Hex {
  if (typeof globalThis.crypto === 'undefined' || typeof globalThis.crypto.getRandomValues !== 'function') {
    throw new Error('Secure WebCrypto CSPRNG unavailable in this browser environment.');
  }
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return toHex(bytes);
}

export function computeCommitment(signerAddress: Address, salt: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'bytes32' }],
      [signerAddress, salt]
    )
  );
}

export function createGhostNoteKeypair(): {
  signerPrivateKey: Hex;
  signerAddress: Address;
  salt: Hex;
  commitment: Hex;
} {
  const signerPrivateKey = generatePrivateKey();
  const account = privateKeyToAccount(signerPrivateKey);
  const salt = randomBytes32();
  const commitment = computeCommitment(account.address, salt);
  return {
    signerPrivateKey,
    signerAddress: account.address,
    salt,
    commitment,
  };
}

export function createFreshStealthWallet(): { address: Address; privateKey: Hex } {
  const privateKey = generatePrivateKey();
  const account = privateKeyToAccount(privateKey);
  return { address: account.address, privateKey };
}

/**
 * Auto-slice ANY variable deposit into uniform Fixed-Denomination Ghost Bearer Notes
 * (defaults to 20 tranches if `desiredSlices` is omitted, or exact `desiredSlices` 1..20 when chosen by Creator)
 * so every tranche satisfies on-chain minTranche (>= targetRaise/1000) & sums identically to `totalWei`.
 */
export function autoSliceDeposit(totalWei: bigint, targetRaiseWei: bigint, desiredSlices?: number): bigint[] {
  if (totalWei <= 0n || targetRaiseWei <= 0n) return [];
  if (typeof desiredSlices === 'number' && Number.isFinite(desiredSlices)) {
    const count = Math.max(1, Math.min(20, Math.floor(desiredSlices)));
    if (count === 1 || totalWei < BigInt(count)) return [totalWei];
    const base = totalWei / BigInt(count);
    const rem = totalWei - base * BigInt(count);
    const slices: bigint[] = [];
    for (let i = 0; i < count; i++) {
      slices.push(i === count - 1 ? base + rem : base);
    }
    return slices;
  }

  const stdUnit = targetRaiseWei / 20n > 0n ? targetRaiseWei / 20n : totalWei;
  if (totalWei <= stdUnit) return [totalWei];

  const maxSlices = 20;
  const fullUnits = Number(totalWei / stdUnit);
  const count = Math.min(fullUnits, maxSlices);

  const slices: bigint[] = [];
  let rem = totalWei;
  for (let i = 0; i < count; i++) {
    slices.push(stdUnit);
    rem -= stdUnit;
  }

  if (rem > 0n) {
    // Keep remainder as separate tranche only if it satisfies on-chain minTranche (>= targetRaise/1000) & maxSlices
    const minTranche = targetRaiseWei / 1000n > 0n ? targetRaiseWei / 1000n : 1n;
    if (slices.length < maxSlices && rem >= minTranche) {
      slices.push(rem);
    } else {
      slices[slices.length - 1] += rem;
    }
  }
  return slices;
}

export function virtualTokenReserveAt(raised: bigint, targetRaise: bigint): bigint {
  if (targetRaise <= 0n || raised <= 0n) return VIRTUAL_Y0;
  if (raised >= targetRaise) return VIRTUAL_Y_END;
  const denom = 2n * targetRaise + 5n * raised;
  return (2n * targetRaise * VIRTUAL_Y0) / denom;
}

export function previewCurveTokensLocal(
  raisedBefore: bigint,
  amount: bigint,
  targetRaise: bigint,
  alreadyAllocated: bigint
): bigint {
  // Matches PoodfunGhostLauncher.sol linear pro-rata 50M Creator allocation (Audit MEDIUM-6)
  if (amount <= 0n || targetRaise <= 0n || alreadyAllocated >= CREATOR_TOKENS) return 0n;
  const raisedAfter = raisedBefore + amount;
  if (raisedAfter >= targetRaise) {
    return CREATOR_TOKENS - alreadyAllocated;
  }
  const out = (CREATOR_TOKENS * amount) / targetRaise;
  return alreadyAllocated + out > CREATOR_TOKENS ? CREATOR_TOKENS - alreadyAllocated : out;
}

/**
 * Canonical EIP-712 Structured Typed Data signature matching PoodfunGhostVault.DOMAIN_SEPARATOR().
 */
export async function signStealthClaimTicket(params: {
  signerPrivateKey: Hex;
  vault: Address;
  chainId: number;
  noteId: number;
  nonce: bigint;
  recipient: Address;
  maxRelayerFeeBps: number;
  deadline: bigint;
}): Promise<Hex> {
  const account = privateKeyToAccount(params.signerPrivateKey);
  return account.signTypedData({
    domain: {
      name: 'PoodfunGhostVault',
      version: '3',
      chainId: params.chainId,
      verifyingContract: params.vault,
    },
    types: {
      PoodfunClaim: [
        { name: 'noteId', type: 'uint256' },
        { name: 'nonce', type: 'uint256' },
        { name: 'recipient', type: 'address' },
        { name: 'maxRelayerFeeBps', type: 'uint16' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    primaryType: 'PoodfunClaim',
    message: {
      noteId: BigInt(params.noteId),
      nonce: params.nonce,
      recipient: params.recipient,
      maxRelayerFeeBps: params.maxRelayerFeeBps,
      deadline: params.deadline,
    },
  });
}

export async function signStealthSplitTicket(params: {
  signerPrivateKey: Hex;
  vault: Address;
  chainId: number;
  noteId: number;
  nonce: bigint;
  splitBpsA: number;
  newCommitmentA: Hex;
  newCommitmentB: Hex;
  deadline: bigint;
}): Promise<Hex> {
  const account = privateKeyToAccount(params.signerPrivateKey);
  return account.signTypedData({
    domain: {
      name: 'PoodfunGhostVault',
      version: '3',
      chainId: params.chainId,
      verifyingContract: params.vault,
    },
    types: {
      PoodfunSplit: [
        { name: 'noteId', type: 'uint256' },
        { name: 'nonce', type: 'uint256' },
        { name: 'splitBpsA', type: 'uint16' },
        { name: 'newCommitmentA', type: 'bytes32' },
        { name: 'newCommitmentB', type: 'bytes32' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    primaryType: 'PoodfunSplit',
    message: {
      noteId: BigInt(params.noteId),
      nonce: params.nonce,
      splitBpsA: params.splitBpsA,
      newCommitmentA: params.newCommitmentA,
      newCommitmentB: params.newCommitmentB,
      deadline: params.deadline,
    },
  });
}

export async function signShieldedBuyClaimTicket(params: {
  signerPrivateKey: Hex;
  pool: Address;
  chainId: number;
  buyNoteId: number;
  recipient: Address;
  maxRelayerFeeBps: number;
  deadline: bigint;
}): Promise<Hex> {
  const account = privateKeyToAccount(params.signerPrivateKey);
  return account.signTypedData({
    domain: {
      name: 'PoodfunV2AmmPool',
      version: '2',
      chainId: params.chainId,
      verifyingContract: params.pool,
    },
    types: {
      PoodfunShieldedBuyClaim: [
        { name: 'buyNoteId', type: 'uint256' },
        { name: 'recipient', type: 'address' },
        { name: 'maxRelayerFeeBps', type: 'uint16' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    primaryType: 'PoodfunShieldedBuyClaim',
    message: {
      buyNoteId: BigInt(params.buyNoteId),
      recipient: params.recipient,
      maxRelayerFeeBps: params.maxRelayerFeeBps,
      deadline: params.deadline,
    },
  });
}

export async function signPrivateTraderRewardTicket(params: {
  signerPrivateKey: Hex;
  vault: Address;
  chainId: number;
  rewardNoteId: number;
  nonce: bigint;
  recipient: Address;
  maxRelayerFeeBps: number;
  deadline: bigint;
}): Promise<Hex> {
  const account = privateKeyToAccount(params.signerPrivateKey);
  return account.signTypedData({
    domain: {
      name: 'PoodfunGhostVault',
      version: '2',
      chainId: params.chainId,
      verifyingContract: params.vault,
    },
    types: {
      PoodfunTraderClaim: [
        { name: 'rewardNoteId', type: 'uint256' },
        { name: 'nonce', type: 'uint256' },
        { name: 'recipient', type: 'address' },
        { name: 'maxRelayerFeeBps', type: 'uint16' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    primaryType: 'PoodfunTraderClaim',
    message: {
      rewardNoteId: BigInt(params.rewardNoteId),
      nonce: params.nonce,
      recipient: params.recipient,
      maxRelayerFeeBps: params.maxRelayerFeeBps,
      deadline: params.deadline,
    },
  });
}

export function encodeLaunchConfigPayload(cfg: {
  name: string;
  symbol: string;
  meta: string;
  salt: Hex;
  quoteToken: Address;
  targetRaise: bigint;
  saleDuration: bigint;
  vestingDuration: bigint;
  epochDuration: bigint;
  vaultFactory: Address;
  platformTreasury: Address;
}): Hex {
  return encodeAbiParameters(
    [
      {
        type: 'tuple',
        components: [
          { name: 'name', type: 'string' },
          { name: 'symbol', type: 'string' },
          { name: 'meta', type: 'string' },
          { name: 'salt', type: 'bytes32' },
          { name: 'quoteToken', type: 'address' },
          { name: 'targetRaise', type: 'uint256' },
          { name: 'saleDuration', type: 'uint256' },
          { name: 'vestingDuration', type: 'uint256' },
          { name: 'epochDuration', type: 'uint256' },
          { name: 'vaultFactory', type: 'address' },
          { name: 'platformTreasury', type: 'address' },
        ],
      },
    ],
    [cfg]
  );
}

/**
 * Cryptographic + structural validator so malformed JSON or corrupted localStorage
 * can NEVER crash the Ghost Vault or admit forged commitments.
 */
export function isValidStoredGhostNote(candidate: unknown): candidate is StoredGhostNote {
  if (!candidate || typeof candidate !== 'object') return false;
  const n = candidate as Record<string, unknown>;
  if (typeof n.id !== 'string' || typeof n.noteId !== 'number' || !Number.isInteger(n.noteId) || n.noteId < 0) {
    return false;
  }
  if (typeof n.launcher !== 'string' || !isAddress(n.launcher)) return false;
  if (n.vault !== undefined && (typeof n.vault !== 'string' || !isAddress(n.vault))) return false;
  if (typeof n.tokenName !== 'string' || typeof n.tokenSymbol !== 'string' || typeof n.quoteSymbol !== 'string') {
    return false;
  }
  if (typeof n.quoteAmountWei !== 'string' || !/^\d+$/.test(n.quoteAmountWei)) return false;
  if (typeof n.tokenAllocationWei !== 'string' || !/^\d+$/.test(n.tokenAllocationWei)) return false;
  if (typeof n.commitment !== 'string' || !isHex(n.commitment) || n.commitment.length !== 66) return false;
  if (typeof n.salt !== 'string' || !isHex(n.salt) || n.salt.length !== 66) return false;
  if (typeof n.signerPrivateKey !== 'string' || !isHex(n.signerPrivateKey) || n.signerPrivateKey.length !== 66) {
    return false;
  }
  try {
    const acc = privateKeyToAccount(n.signerPrivateKey as Hex);
    const derived = computeCommitment(acc.address, n.salt as Hex);
    if (derived.toLowerCase() !== (n.commitment as string).toLowerCase()) return false;
  } catch {
    return false;
  }
  return true;
}

export function loadStoredNotes(): StoredGhostNote[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidStoredGhostNote);
  } catch {
    return [];
  }
}

export function saveStoredNotes(notes: StoredGhostNote[]): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(notes));
    return true;
  } catch {
    return false;
  }
}

export function addStoredNotes(
  newNotes: StoredGhostNote[],
  existingInMemory: StoredGhostNote[] = []
): { merged: StoredGhostNote[]; persisted: boolean } {
  const existing = loadStoredNotes();
  const byId = new Map<string, StoredGhostNote>();
  for (const n of existing) if (isValidStoredGhostNote(n)) byId.set(n.id, n);
  for (const n of existingInMemory) if (isValidStoredGhostNote(n)) byId.set(n.id, n);
  for (const n of newNotes) if (isValidStoredGhostNote(n)) byId.set(n.id, n);
  const merged = Array.from(byId.values()).sort((a, b) => b.createdAt - a.createdAt);
  const persisted = saveStoredNotes(merged);
  return { merged, persisted };
}

export function downloadNotesReceipt(notes: StoredGhostNote[], filename = 'poodfun-ghost-notes.json') {
  // Strip any extra non-bearer metadata cleanly before export
  const cleanNotes = notes.map(({ id, noteId, launcher, vault, tokenName, tokenSymbol, quoteSymbol, quoteAmountWei, tokenAllocationWei, commitment, salt, signerPrivateKey, signerAddress, createdAt, retired, refunded }) => ({
    id,
    noteId,
    launcher,
    vault,
    tokenName,
    tokenSymbol,
    quoteSymbol,
    quoteAmountWei,
    tokenAllocationWei,
    commitment,
    salt,
    signerPrivateKey,
    signerAddress,
    createdAt,
    retired,
    refunded,
  }));

  const blob = new Blob([JSON.stringify({ version: 'poodfun-ghost-note-v1.1', notes: cleanNotes }, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
