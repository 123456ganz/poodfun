import { encodeAbiParameters, isAddress, keccak256, toBytes, zeroAddress, type Address, type Hex } from 'viem';
import { poseidon2, SNARK_FIELD } from './poseidon2';

export { poseidon2, SNARK_FIELD };

export const ZK_TREE_DEPTH = 16;
export const ZK_MAX_LEAVES = 65_536;
export const ZK_MAX_NOTE_AMOUNT = (1n << 120n) - 1n;
export const ZK_ZERO_VALUE = BigInt(keccak256(toBytes('poodfun.zk.shielded.v3.zero'))) % SNARK_FIELD;
export const ZK_KIND_TOKEN = 1n;
export const ZK_KIND_REWARD = 2n;

export const ZK_NOTES_STORAGE_KEY = 'poodfun_zk_notes_v3';
export const ZK_PENDING_STORAGE_KEY = 'poodfun_pending_zk_v3';
export const ZK_NOTES_UPDATED_EVENT = 'poodfun-zk-notes-updated';

export interface StoredZkNote {
  id: string; // `${zkPool.toLowerCase()}:${kind}:${leafIndex}`
  kind: 'TOKEN' | 'REWARD';
  chainId: number;
  zkPool: Address;
  token: Address;
  vault: Address;
  pool: Address;
  tokenName: string;
  tokenSymbol: string;
  quoteSymbol: string;
  leafIndex: number;
  commitment: string;
  secret: string;
  nullifier: string;
  amountWei: string;
  quoteSpentWei?: string;
  buyerAddress?: Address; // Stored locally ONLY to warn against accidental Wallet A self-relay!
  spent?: boolean;
  isChangeNote?: boolean;
  txHash?: string;
  createdAt: number;
}

export interface PendingZkJournalEntry {
  id: string;
  action: 'BUY' | 'CHANGE';
  kind: 'TOKEN' | 'REWARD';
  zkPool: Address;
  token: Address;
  vault: Address;
  pool: Address;
  tokenName: string;
  tokenSymbol: string;
  quoteSymbol: string;
  secret: string;
  nullifier: string;
  expectedCommitment?: string;
  amountWei?: string;
  buyerAddress?: Address;
  createdAt: number;
}

export function randomSnarkField(): bigint {
  if (typeof globalThis.crypto === 'undefined' || typeof globalThis.crypto.getRandomValues !== 'function') {
    throw new Error('Secure WebCrypto CSPRNG unavailable in this browser.');
  }
  for (let attempt = 0; attempt < 16; attempt++) {
    const bytes = new Uint8Array(31);
    globalThis.crypto.getRandomValues(bytes);
    let hex = '0x';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    const v = BigInt(hex) % SNARK_FIELD;
    if (v > 0n) return v;
  }
  return 1n;
}

export function generateZkNoteSecrets(): {
  secret: bigint;
  nullifier: bigint;
  secretHash: bigint;
} {
  const secret = randomSnarkField();
  let nullifier = randomSnarkField();
  while (nullifier === secret) {
    nullifier = randomSnarkField();
  }
  const secretHash = poseidon2(secret, nullifier);
  return { secret, nullifier, secretHash };
}

export function computeZkDomain(chainId: number, zkPool: Address, assetOrVault: Address, kind: bigint): bigint {
  const encoded = encodeAbiParameters(
    [{ type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'uint256' }],
    [BigInt(chainId), zkPool, assetOrVault, kind]
  );
  return BigInt(keccak256(encoded)) % SNARK_FIELD;
}

export function computeNullifierHash(nullifier: bigint, domain: bigint): bigint {
  return poseidon2(nullifier, domain);
}

export function computeLeafCommitment(secret: bigint, nullifier: bigint, amount: bigint, domain: bigint): bigint {
  const secretHash = poseidon2(secret, nullifier);
  return poseidon2(poseidon2(secretHash, amount), domain);
}

export function buildPoseidonMerkleProof(
  leaves: readonly bigint[],
  leafIndex: number
): { root: bigint; pathElements: string[]; pathIndices: string[] } {
  if (!Number.isInteger(leafIndex) || leafIndex < 0 || leafIndex >= leaves.length || leafIndex >= ZK_MAX_LEAVES) {
    throw new Error(`Invalid Merkle leaf index #${leafIndex} (tree currently has ${leaves.length} leaves).`);
  }

  const zeros: bigint[] = [ZK_ZERO_VALUE];
  for (let i = 1; i <= ZK_TREE_DEPTH; i++) {
    zeros.push(poseidon2(zeros[i - 1], zeros[i - 1]));
  }
  let level = leaves.map((x) => BigInt(x));
  const pathElements: string[] = [];
  const pathIndices: string[] = [];
  let idx = leafIndex;

  for (let d = 0; d < ZK_TREE_DEPTH; d++) {
    const isRight = idx % 2 === 1;
    const siblingIdx = isRight ? idx - 1 : idx + 1;
    const sibling = siblingIdx < level.length ? level[siblingIdx] : zeros[d];
    pathElements.push(sibling.toString());
    pathIndices.push(isRight ? '1' : '0');

    const nextLevel: bigint[] = [];
    const len = Math.ceil(level.length / 2);
    for (let j = 0; j < len; j++) {
      const left = level[j * 2] ?? zeros[d];
      const right = level[j * 2 + 1] ?? zeros[d];
      nextLevel.push(poseidon2(left, right));
    }
    level = nextLevel;
    idx = Math.floor(idx / 2);
  }
  const root = level.length > 0 ? level[0] : zeros[ZK_TREE_DEPTH];
  return { root, pathElements, pathIndices };
}

interface SnarkjsBrowser {
  groth16: {
    fullProve: (
      input: Record<string, string | string[]>,
      wasmFile: string,
      zkeyFile: string
    ) => Promise<{ proof: unknown; publicSignals: string[] }>;
    exportSolidityCallData: (proof: unknown, publicSignals: string[]) => Promise<string>;
  };
}

let snarkjsLoadPromise: Promise<SnarkjsBrowser> | null = null;

export function loadBrowserSnarkjs(): Promise<SnarkjsBrowser> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Groth16 prover only runs in browser environments.'));
  }
  const w = window as unknown as { snarkjs?: SnarkjsBrowser };
  if (w.snarkjs?.groth16) return Promise.resolve(w.snarkjs);
  if (snarkjsLoadPromise) return snarkjsLoadPromise;

  snarkjsLoadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-poodfun-snarkjs="1"]');
    if (existing) {
      if (w.snarkjs?.groth16) {
        resolve(w.snarkjs);
        return;
      }
      existing.remove();
    }
    const script = document.createElement('script');
    script.src = '/zk/snarkjs.min.js';
    script.async = true;
    script.dataset.poodfunSnarkjs = '1';
    script.onload = () => {
      if (w.snarkjs?.groth16) {
        resolve(w.snarkjs);
      } else {
        script.remove();
        snarkjsLoadPromise = null;
        reject(new Error('snarkjs browser bundle failed to initialize.'));
      }
    };
    script.onerror = () => {
      script.remove();
      snarkjsLoadPromise = null;
      reject(new Error('Could not load /zk/snarkjs.min.js.'));
    };
    document.head.appendChild(script);
  });
  return snarkjsLoadPromise;
}

export interface Groth16WithdrawProofResult {
  pA: [bigint, bigint];
  pB: [[bigint, bigint], [bigint, bigint]];
  pC: [bigint, bigint];
  root: bigint;
  nullifierHash: bigint;
  changeCommitment: bigint;
  changeAmount: bigint;
  changeSecret: bigint;
  changeNullifier: bigint;
  proveTimeMs: number;
}

export async function generateShieldedWithdrawProof(params: {
  leaves: readonly bigint[];
  leafIndex: number;
  secret: bigint;
  nullifier: bigint;
  noteAmount: bigint;
  domain: bigint;
  withdrawAmount: bigint;
  recipient: Address;
  relayer?: Address;
  relayerFeeBps: number;
}): Promise<Groth16WithdrawProofResult> {
  if (params.secret <= 0n || params.secret >= SNARK_FIELD || params.nullifier <= 0n || params.nullifier >= SNARK_FIELD) {
    throw new Error('ZK note secrets are invalid or corrupted.');
  }
  if (params.noteAmount <= 0n || params.noteAmount > ZK_MAX_NOTE_AMOUNT) {
    throw new Error('Shielded note balance is out of 120-bit circuit bounds.');
  }
  if (params.withdrawAmount <= 0n || params.withdrawAmount > params.noteAmount) {
    throw new Error('Withdraw amount must be between 1 wei and your shielded note balance.');
  }
  if (!Number.isInteger(params.relayerFeeBps) || params.relayerFeeBps < 0 || params.relayerFeeBps > 100) {
    throw new Error('Relayer fee must be an integer between 0 and 100 bps (<= 1%).');
  }
  const relayerAddr = params.relayer ?? zeroAddress;
  if (relayerAddr.toLowerCase() === zeroAddress && params.relayerFeeBps !== 0) {
    throw new Error('Open-relayer mode (0x0) requires 0% relayer fee to prevent MEV fee theft.');
  }

  // Pre-proving cryptographic commitment verification against on-chain leaf (Audit MEDIUM-3)
  const expectedLeaf = computeLeafCommitment(params.secret, params.nullifier, params.noteAmount, params.domain);
  if (params.leafIndex < 0 || params.leafIndex >= params.leaves.length) {
    throw new Error(`Merkle leaf #${params.leafIndex} not yet present on-chain (tree has ${params.leaves.length} leaves).`);
  }
  if (params.leaves[params.leafIndex] !== expectedLeaf) {
    throw new Error('Local note commitment does not match on-chain Poseidon leaf at this index.');
  }

  const snarkjs = await loadBrowserSnarkjs();
  const t0 = performance.now();

  const { root, pathElements, pathIndices } = buildPoseidonMerkleProof(params.leaves, params.leafIndex);
  const changeAmount = params.noteAmount - params.withdrawAmount;
  const nullifierHash = computeNullifierHash(params.nullifier, params.domain);

  let changeSecret = 0n;
  let changeNullifier = 0n;
  let changeCommitment = 0n;
  if (changeAmount > 0n) {
    changeSecret = randomSnarkField();
    changeNullifier = randomSnarkField();
    while (changeNullifier === params.nullifier || changeNullifier === changeSecret) {
      changeNullifier = randomSnarkField();
    }
    changeCommitment = computeLeafCommitment(changeSecret, changeNullifier, changeAmount, params.domain);
  }

  const relayerAndFee = (BigInt(relayerAddr) << 16n) | BigInt(params.relayerFeeBps);

  const input = {
    root: root.toString(),
    nullifierHash: nullifierHash.toString(),
    domain: params.domain.toString(),
    withdrawAmount: params.withdrawAmount.toString(),
    changeCommitment: changeCommitment.toString(),
    recipient: BigInt(params.recipient).toString(),
    relayerAndFee: relayerAndFee.toString(),
    secret: params.secret.toString(),
    nullifier: params.nullifier.toString(),
    noteAmount: params.noteAmount.toString(),
    pathElements,
    pathIndices,
    changeSecret: changeSecret.toString(),
    changeNullifier: changeNullifier.toString(),
  };

  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    input,
    '/zk/shielded_claim.wasm',
    '/zk/shielded_claim_final.zkey'
  );
  const calldataStr = await snarkjs.groth16.exportSolidityCallData(proof, publicSignals);
  const parsed = JSON.parse('[' + calldataStr + ']') as [
    [string, string],
    [[string, string], [string, string]],
    [string, string],
    string[],
  ];

  return {
    pA: [BigInt(parsed[0][0]), BigInt(parsed[0][1])],
    pB: [
      [BigInt(parsed[1][0][0]), BigInt(parsed[1][0][1])],
      [BigInt(parsed[1][1][0]), BigInt(parsed[1][1][1])],
    ],
    pC: [BigInt(parsed[2][0]), BigInt(parsed[2][1])],
    root,
    nullifierHash,
    changeCommitment,
    changeAmount,
    changeSecret,
    changeNullifier,
    proveTimeMs: Math.round(performance.now() - t0),
  };
}

/**
 * Compute clean round Anti-Fingerprint withdrawal chunks (on-chain buyShieldedZk already quantizes to 1e18!).
 */
export function computeAntiFingerprintChunk(noteAmountWei: bigint, fractionBps: number): bigint {
  if (fractionBps >= 10_000) return noteAmountWei;
  const raw = (noteAmountWei * BigInt(fractionBps)) / 10_000n;
  if (raw <= 10n ** 18n) return raw > 0n && raw < noteAmountWei ? raw : noteAmountWei;
  const whole = raw / 10n ** 18n;
  let step = 1n;
  if (whole >= 1_000_000n) step = 100_000n;
  else if (whole >= 100_000n) step = 10_000n;
  else if (whole >= 10_000n) step = 1_000n;
  else if (whole >= 1_000n) step = 100n;
  else if (whole >= 100n) step = 10n;
  const roundedWhole = (whole / step) * step;
  const roundedWei = roundedWhole * 10n ** 18n;
  return roundedWei > 0n && roundedWei < noteAmountWei ? roundedWei : raw;
}

export function isValidZkNote(candidate: unknown): candidate is StoredZkNote {
  if (!candidate || typeof candidate !== 'object') return false;
  const n = candidate as Record<string, unknown>;
  if (typeof n.id !== 'string' || (n.kind !== 'TOKEN' && n.kind !== 'REWARD')) return false;
  if (typeof n.chainId !== 'number' || !Number.isInteger(n.chainId) || n.chainId <= 0) return false;
  if (typeof n.zkPool !== 'string' || !isAddress(n.zkPool)) return false;
  if (typeof n.token !== 'string' || !isAddress(n.token)) return false;
  if (typeof n.vault !== 'string' || !isAddress(n.vault)) return false;
  if (typeof n.tokenSymbol !== 'string' || typeof n.quoteSymbol !== 'string') return false;
  if (typeof n.leafIndex !== 'number' || !Number.isInteger(n.leafIndex) || n.leafIndex < 0 || n.leafIndex >= ZK_MAX_LEAVES) {
    return false;
  }
  if (typeof n.secret !== 'string' || !/^\d+$/.test(n.secret)) return false;
  if (typeof n.nullifier !== 'string' || !/^\d+$/.test(n.nullifier)) return false;
  if (typeof n.amountWei !== 'string' || !/^\d+$/.test(n.amountWei)) return false;
  try {
    const s = BigInt(n.secret);
    const nl = BigInt(n.nullifier);
    const amt = BigInt(n.amountWei);
    if (s <= 0n || s >= SNARK_FIELD || nl <= 0n || nl >= SNARK_FIELD) return false;
    if (amt <= 0n || amt > ZK_MAX_NOTE_AMOUNT) return false;
    if (typeof n.commitment === 'string' && /^\d+$/.test(n.commitment) && BigInt(n.commitment) > 0n) {
      const dom = computeZkDomain(
        n.chainId,
        n.zkPool as Address,
        (n.kind === 'TOKEN' ? n.token : n.vault) as Address,
        n.kind === 'TOKEN' ? ZK_KIND_TOKEN : ZK_KIND_REWARD
      );
      const expected = computeLeafCommitment(s, nl, amt, dom);
      if (expected !== BigInt(n.commitment)) return false;
    }
  } catch {
    return false;
  }
  return true;
}

function notifyNotesUpdated() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(ZK_NOTES_UPDATED_EVENT));
  }
}

export function loadStoredZkNotes(): StoredZkNote[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(ZK_NOTES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidZkNote);
  } catch {
    return [];
  }
}

export function saveStoredZkNotes(notes: StoredZkNote[]): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(ZK_NOTES_STORAGE_KEY, JSON.stringify(notes));
    notifyNotesUpdated();
    return true;
  } catch {
    return false;
  }
}

export function addStoredZkNotes(newNotes: StoredZkNote[]): { merged: StoredZkNote[]; persisted: boolean } {
  const existing = loadStoredZkNotes();
  const byId = new Map<string, StoredZkNote>();
  for (const n of existing) byId.set(n.id, n);
  for (const n of newNotes) if (isValidZkNote(n)) byId.set(n.id, n);
  const merged = Array.from(byId.values()).sort((a, b) => b.createdAt - a.createdAt);
  const persisted = saveStoredZkNotes(merged);
  return { merged, persisted };
}

export function markZkNoteSpentAndAddChange(
  spentId: string,
  changeNote?: StoredZkNote | null
): { merged: StoredZkNote[]; persisted: boolean } {
  const existing = loadStoredZkNotes().map((n) => (n.id === spentId ? { ...n, spent: true } : n));
  const merged = changeNote ? [changeNote, ...existing.filter((x) => x.id !== changeNote.id)] : existing;
  const persisted = saveStoredZkNotes(merged);
  return { merged, persisted };
}

// Write-Ahead Pending Secret Journal (Audit CRITICAL-2: prevents irreversible fund loss on crash/refresh!)
export function savePendingZkEntries(entries: PendingZkJournalEntry[]): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const existing = loadPendingZkEntries();
    const byId = new Map<string, PendingZkJournalEntry>();
    for (const e of existing) byId.set(e.id, e);
    for (const e of entries) byId.set(e.id, e);
    window.localStorage.setItem(ZK_PENDING_STORAGE_KEY, JSON.stringify(Array.from(byId.values()).slice(-30)));
    return true;
  } catch {
    return false;
  }
}

export function loadPendingZkEntries(): PendingZkJournalEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(ZK_PENDING_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function clearPendingZkEntries(ids: string[]) {
  if (typeof window === 'undefined') return;
  try {
    const idSet = new Set(ids);
    const remaining = loadPendingZkEntries().filter((e) => !idSet.has(e.id));
    window.localStorage.setItem(ZK_PENDING_STORAGE_KEY, JSON.stringify(remaining));
  } catch {
    // ignore
  }
}

export function downloadZkNotesBackup(notes: StoredZkNote[], filename = 'poodfun-zk-notes-v3-backup.json') {
  const blob = new Blob([JSON.stringify({ version: 'poodfun-zk-notes-v3.1', notes }, null, 2)], {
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

export function downloadFreshWalletJson(wallet: { address: Address; privateKey: Hex }, label = 'fresh-wallet-b') {
  const blob = new Blob(
    [
      JSON.stringify(
        {
          warning: 'KEEP PRIVATE. Import this privateKey into MetaMask/Rabby to control your unlinked Wallet B.',
          address: wallet.address,
          privateKey: wallet.privateKey,
          createdAt: new Date().toISOString(),
        },
        null,
        2
      ),
    ],
    { type: 'application/json' }
  );
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `poodfun-${label}-${wallet.address.slice(2, 8)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function downloadRelayerCalldataJson(payload: Record<string, unknown>, filename = 'poodfun-zk-relayer-proof.json') {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
