import {
  createPublicClient,
  createWalletClient,
  custom,
  fallback,
  formatEther,
  http,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
} from 'viem';
import { bscTestnet } from 'viem/chains';
import deployedContracts from './deployedContracts.json';
import { AMM_POOL_ABI, ERC20_FAUCET_ABI, LAUNCHER_ABI, TESTNET_PORTAL_ABI, TOKEN_DOCK_ABI, VAULT_ABI, ZK_POOL_ABI } from './abis';

export const CHAIN_ID = 97;
export const BSCSCAN_BASE = 'https://testnet.bscscan.com';
export const SOURCIFY_BASE = 'https://sourcify.dev/#/lookup';
export const MAX_SAFE_GAS = 20_000_000n;
export const FALLBACK_SAFE_GAS = 12_000_000n;

export const DEPLOYED = deployedContracts as typeof deployedContracts & {
  zkPrivacy?: {
    PoodfunPoseidonT3?: Address;
    Groth16ShieldedClaimVerifier?: Address;
    PoodfunZkShieldedPool?: Address;
    treeDepth?: number;
    circuit?: string;
  };
};

export function getZkPoolAddress(): Address {
  const addr = DEPLOYED.zkPrivacy?.PoodfunZkShieldedPool;
  return isDeployedAddress(addr) ? addr : zeroAddress;
}

export type CandleTimeframeKey = '1m' | '5m' | '15m' | '1h' | '4h' | '1D';

export interface StoredCandlePoint {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  vol: number;
  buyDom: boolean;
}

export interface PersistedPoolHistoryResult {
  persisted: boolean;
  swaps: SwapLogItem[];
  candles: Record<CandleTimeframeKey, StoredCandlePoint[]> | null;
  holders: TokenHolderItem[];
  lastBlock: number;
  lastSyncedAt: number;
}

/**
 * Triggers non-blocking Cloudflare D1 indexing immediately after a Launch, Swap, or ZK Claim confirms on-chain.
 */
export async function triggerHistorySync(payload?: {
  pool?: Address;
  scope?: 'all' | 'pool' | 'zk';
  force?: boolean;
}): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    await fetch('/api/history/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload ?? { scope: 'all', force: true }),
    });
  } catch {
    // Non-fatal: local dev or transient network failure falls back cleanly to live RPC
  }
}

/**
 * Loads permanently indexed swaps, 6-timeframe OHLCV candles, and token holders from Cloudflare D1.
 * Returns `null` when D1 is unavailable (e.g., plain local `next dev`), letting callers fall back to live RPC.
 */
export async function fetchPersistedPoolHistory(
  pool: Address,
  force = false
): Promise<PersistedPoolHistoryResult | null> {
  if (typeof window === 'undefined' || !isDeployedAddress(pool)) return null;
  try {
    const qs = new URLSearchParams({ pool });
    if (force) qs.set('force', '1');
    const res = await fetch(`/api/history/pool?${qs.toString()}`);
    if (!res.ok) return null;
    const json = (await res.json()) as {
      persisted?: boolean;
      swaps?: Array<{
        txHash: Hex;
        logIndex: number;
        blockNumber: string;
        timestamp: number;
        trader: Address;
        isBuy: boolean;
        quoteDelta: string;
        tokenDelta: string;
        taxQuote: string;
        newReserveToken: string;
        newReserveQuote: string;
        spotPrice: number;
      }>;
      candles?: Record<CandleTimeframeKey, StoredCandlePoint[]> | null;
      holders?: Array<{
        address: Address;
        balance: string;
        percent: number;
        tag: TokenHolderItem['tag'];
      }>;
      lastBlock?: number;
      lastSyncedAt?: number;
    };
    if (!json.persisted) return null;

    const swaps: SwapLogItem[] = (json.swaps ?? []).map((s) => ({
      txHash: s.txHash,
      logIndex: s.logIndex,
      blockNumber: BigInt(s.blockNumber),
      timestamp: s.timestamp,
      trader: s.trader,
      isBuy: s.isBuy,
      quoteDelta: BigInt(s.quoteDelta),
      tokenDelta: BigInt(s.tokenDelta),
      taxQuote: BigInt(s.taxQuote),
      newReserveToken: BigInt(s.newReserveToken),
      newReserveQuote: BigInt(s.newReserveQuote),
      spotPrice: s.spotPrice,
    }));

    const holders: TokenHolderItem[] = (json.holders ?? []).map((h) => ({
      address: h.address,
      balance: BigInt(h.balance),
      percent: h.percent,
      tag: h.tag,
    }));

    return {
      persisted: true,
      swaps,
      candles: json.candles ?? null,
      holders,
      lastBlock: json.lastBlock ?? 0,
      lastSyncedAt: json.lastSyncedAt ?? 0,
    };
  } catch {
    return null;
  }
}

export async function fetchZkPoolLeaves(zkPoolAddress?: Address): Promise<bigint[]> {
  const addr = zkPoolAddress && isDeployedAddress(zkPoolAddress) ? zkPoolAddress : getZkPoolAddress();
  if (!isDeployedAddress(addr)) return [];
  // Audit L-04: Pin single blockNumber across leafCount + batched getLeaves so multi-RPC fallback never desyncs!
  const blockNumber = await publicClient.getBlockNumber();
  const total = Number(
    await publicClient.readContract({
      address: addr,
      abi: ZK_POOL_ABI,
      functionName: 'leafCount',
      blockNumber,
    })
  );
  if (total === 0) return [];

  // Fast path: fetch cached public leaves from Cloudflare D1 when length matches live on-chain leafCount
  // (Browser recomputes Merkle root locally and contract verifies isKnownRoot(root) — zero server trust required!)
  if (typeof window !== 'undefined') {
    try {
      const res = await fetch(`/api/history/zk?zkPool=${encodeURIComponent(addr)}`);
      if (res.ok) {
        const json = (await res.json()) as { persisted?: boolean; leaves?: string[] };
        if (json.persisted && Array.isArray(json.leaves) && json.leaves.length >= total) {
          return json.leaves.slice(0, total).map((x) => BigInt(x));
        }
      }
    } catch {
      // fall back directly to on-chain getLeaves
    }
  }

  const batchSize = 512;
  const offsets: number[] = [];
  for (let start = 0; start < total; start += batchSize) offsets.push(start);
  const chunks = await Promise.all(
    offsets.map((start) =>
      publicClient.readContract({
        address: addr,
        abi: ZK_POOL_ABI,
        functionName: 'getLeaves',
        args: [BigInt(start), BigInt(Math.min(batchSize, total - start))],
        blockNumber,
      })
    )
  );
  const leaves: bigint[] = [];
  for (const chunk of chunks) {
    for (const item of chunk) leaves.push(BigInt(item));
  }
  return leaves;
}

const SHIELDED_TOKENS_CLAIMED_EVENT = {
  type: 'event' as const,
  name: 'ShieldedTokensClaimed' as const,
  inputs: [
    { indexed: true, name: 'token', type: 'address' as const },
    { indexed: true, name: 'nullifierHash', type: 'uint256' as const },
    { indexed: true, name: 'recipient', type: 'address' as const },
    { indexed: false, name: 'tokensPaid', type: 'uint256' as const },
    { indexed: false, name: 'relayerFee', type: 'uint256' as const },
    { indexed: false, name: 'changeCommitment', type: 'uint256' as const },
    { indexed: false, name: 'changeLeafIndex', type: 'uint32' as const },
  ],
};

const REWARD_PROOF_CONSUMED_EVENT = {
  type: 'event' as const,
  name: 'RewardProofConsumed' as const,
  inputs: [
    { indexed: true, name: 'vault', type: 'address' as const },
    { indexed: true, name: 'nullifierHash', type: 'uint256' as const },
    { indexed: true, name: 'recipient', type: 'address' as const },
    { indexed: false, name: 'withdrawShares', type: 'uint256' as const },
    { indexed: false, name: 'changeCommitment', type: 'uint256' as const },
    { indexed: false, name: 'changeLeafIndex', type: 'uint32' as const },
  ],
};

/**
 * Audit M-02: Fetch spent nullifier hashes from public ZK Pool claim logs so browsers check spent status
 * 100% LOCALLY — NEVER sending unspent user nullifierHashes over the wire to untrusted RPC providers!
 */
export async function fetchSpentZkNullifiers(zkPoolAddress?: Address): Promise<Set<string>> {
  const addr = zkPoolAddress && isDeployedAddress(zkPoolAddress) ? zkPoolAddress : getZkPoolAddress();
  const spent = new Set<string>();
  if (!isDeployedAddress(addr)) return spent;

  // Permanent D1 history first (keeps spent nullifiers accurate even months after RPC log pruning — zero per-note query!)
  let gotD1 = false;
  if (typeof window !== 'undefined') {
    try {
      const res = await fetch(`/api/history/zk?zkPool=${encodeURIComponent(addr)}`);
      if (res.ok) {
        const json = (await res.json()) as { persisted?: boolean; spentNullifiers?: string[] };
        if (json.persisted && Array.isArray(json.spentNullifiers)) {
          gotD1 = true;
          for (const h of json.spentNullifiers) spent.add(h);
        }
      }
    } catch {
      // fall through to direct RPC log scan
    }
  }

  try {
    const latest = await publicClient.getBlockNumber();
    const chunkSize = 4_500n;
    const chunks = gotD1 ? 2 : 8; // When D1 already holds full history, only scan the latest ~2 chunks for sub-second freshness
    const ranges: Array<{ fromBlock: bigint; toBlock: bigint }> = [];
    for (let i = 0; i < chunks; i++) {
      const toBlock = latest - BigInt(i) * chunkSize;
      if (toBlock <= 0n) break;
      const fromBlock = toBlock > chunkSize ? toBlock - chunkSize + 1n : 0n;
      ranges.push({ fromBlock, toBlock });
      if (fromBlock === 0n) break;
    }
    const allLogs = await Promise.all(
      ranges.flatMap(({ fromBlock, toBlock }) => [
        publicClient
          .getLogs({ address: addr, event: SHIELDED_TOKENS_CLAIMED_EVENT, fromBlock, toBlock })
          .catch(() => []),
        publicClient
          .getLogs({ address: addr, event: REWARD_PROOF_CONSUMED_EVENT, fromBlock, toBlock })
          .catch(() => []),
      ])
    );
    for (const part of allLogs) {
      for (const l of part as unknown as Array<{ args?: { nullifierHash?: bigint } }>) {
        if (l.args?.nullifierHash !== undefined) {
          spent.add(l.args.nullifierHash.toString());
        }
      }
    }
  } catch {
    // ignore log scan failure
  }
  return spent;
}

export async function fetchGlobalZkAnonymitySet(zkPoolAddress?: Address): Promise<{ leafCount: number; latestRoot: bigint }> {
  const addr = zkPoolAddress && isDeployedAddress(zkPoolAddress) ? zkPoolAddress : getZkPoolAddress();
  if (!isDeployedAddress(addr)) return { leafCount: 0, latestRoot: 0n };
  try {
    const [count, root] = await Promise.all([
      publicClient.readContract({ address: addr, abi: ZK_POOL_ABI, functionName: 'leafCount' }),
      publicClient.readContract({ address: addr, abi: ZK_POOL_ABI, functionName: 'latestRoot' }),
    ]);
    return { leafCount: Number(count), latestRoot: BigInt(root) };
  } catch {
    return { leafCount: 0, latestRoot: 0n };
  }
}

export interface QuoteTokenInfo {
  address: Address;
  name: string;
  symbol: string;
  decimals: number;
  drip?: string;
  priceUsd: number;
  category: 'NATIVE' | 'STABLECOIN' | 'STOCK_RWA';
  mainnetMirror: Address;
}

export const QUOTE_TOKENS: QuoteTokenInfo[] = Object.values(DEPLOYED.quoteTokens) as QuoteTokenInfo[];

export function isDeployedAddress(addr?: string | null): addr is Address {
  return Boolean(addr && addr.toLowerCase() !== zeroAddress);
}

export function findQuoteToken(addr: Address): QuoteTokenInfo {
  const lower = addr.toLowerCase();
  const match = QUOTE_TOKENS.find((q) => q.address.toLowerCase() === lower);
  return (
    match || {
      address: addr,
      name: 'Quote Asset',
      symbol: addr === zeroAddress ? 'tBNB' : 'QUOTE',
      decimals: 18,
      priceUsd: 1,
      category: addr === zeroAddress ? 'NATIVE' : 'STABLECOIN',
      mainnetMirror: zeroAddress,
    }
  );
}

export const publicClient: PublicClient = createPublicClient({
  chain: bscTestnet,
  batch: { multicall: true },
  transport: fallback([
    http('https://bsc-testnet-rpc.publicnode.com', { timeout: 15_000 }),
    http('https://data-seed-prebsc-1-s1.bnbchain.org:8545', { timeout: 15_000 }),
    http('https://data-seed-prebsc-2-s1.bnbchain.org:8545', { timeout: 15_000 }),
  ]),
});

export interface EthereumProvider {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, cb: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, cb: (...args: unknown[]) => void) => void;
}

export function getInjectedProvider(): EthereumProvider | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { ethereum?: EthereumProvider };
  return w.ethereum || null;
}

function isUnrecognizedChainErr(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: number; cause?: { code?: number }; data?: { originalError?: { code?: number } } };
  return e.code === 4902 || e.cause?.code === 4902 || e.data?.originalError?.code === 4902;
}

export async function ensureBscTestnet(provider: EthereumProvider) {
  const chainIdHex = (await provider.request({ method: 'eth_chainId' })) as string;
  if (parseInt(chainIdHex, 16) === CHAIN_ID) return;
  try {
    await provider.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: '0x61' }],
    });
  } catch (err: unknown) {
    if (isUnrecognizedChainErr(err)) {
      await provider.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: '0x61',
            chainName: 'BNB Smart Chain Testnet',
            nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 },
            rpcUrls: ['https://bsc-testnet-rpc.publicnode.com'],
            blockExplorerUrls: ['https://testnet.bscscan.com'],
          },
        ],
      });
    } else {
      throw err;
    }
  }
}

export async function getConnectedWalletClient(): Promise<{ walletClient: WalletClient; account: Address }> {
  const provider = getInjectedProvider();
  if (!provider) {
    throw new Error('No Web3 wallet detected. Install MetaMask, Rabby, or OKX Wallet to continue.');
  }
  const accounts = (await provider.request({ method: 'eth_requestAccounts' })) as Address[];
  if (!accounts || accounts.length === 0) {
    throw new Error('User rejected wallet connection.');
  }
  await ensureBscTestnet(provider);
  const walletClient = createWalletClient({
    account: accounts[0],
    chain: bscTestnet,
    transport: custom(provider),
  });
  return { walletClient, account: accounts[0] };
}

/**
 * Safe BSC Testnet writeContract wrapper:
 * Runs pre-flight simulateContract + bounded explicit gas (<= 8M, fallback 4M for _launch()).
 */
export async function safeWriteContract(params: {
  walletClient: WalletClient;
  account: Address;
  address: Address;
  abi: readonly unknown[];
  functionName: string;
  args?: readonly unknown[];
  value?: bigint;
}): Promise<Hex> {
  const simArgs = {
    account: params.account,
    address: params.address,
    abi: params.abi,
    functionName: params.functionName,
    args: params.args,
    ...(params.value !== undefined ? { value: params.value } : {}),
  } as Parameters<typeof publicClient.simulateContract>[0];

  const { request } = await publicClient.simulateContract(simArgs);

  let gasLimit = FALLBACK_SAFE_GAS;
  try {
    const est = await publicClient.estimateContractGas(
      simArgs as Parameters<typeof publicClient.estimateContractGas>[0]
    );
    const buffered = (est * 125n) / 100n;
    gasLimit = buffered > MAX_SAFE_GAS ? MAX_SAFE_GAS : buffered;
  } catch {
    gasLimit = FALLBACK_SAFE_GAS;
  }

  return params.walletClient.writeContract({
    ...(request as unknown as Record<string, unknown>),
    account: params.account,
    chain: bscTestnet,
    gas: gasLimit,
  } as unknown as Parameters<WalletClient['writeContract']>[0]);
}

/**
 * Always verify mined receipt status === 'success' so reverted transactions NEVER show fake success!
 */
export async function waitForConfirmedReceipt(hash: Hex): Promise<TransactionReceipt> {
  const rcpt = await publicClient.waitForTransactionReceipt({ hash });
  if (rcpt.status !== 'success') {
    throw new Error('Transaction reverted on-chain.');
  }
  return rcpt;
}

export function formatExactDecimal(wei: bigint): string {
  return formatEther(wei)
    .replace(/(\.\d*?[1-9])0+$/, '$1')
    .replace(/\.0+$/, '');
}

export interface OnChainNoteSummary {
  noteId: number;
  commitment: Hex;
  quoteAmount: bigint;
  tokenAllocation: bigint;
}

export interface SwapLogItem {
  txHash: Hex;
  logIndex: number;
  blockNumber: bigint;
  timestamp: number;
  trader: Address;
  isBuy: boolean;
  quoteDelta: bigint;
  tokenDelta: bigint;
  taxQuote: bigint;
  newReserveToken: bigint;
  newReserveQuote: bigint;
  spotPrice: number;
}

export interface LaunchSnapshot {
  launcher: Address;
  name: string;
  symbol: string;
  metaRaw: string;
  tagline: string;
  category: string;
  accent: string;
  image?: string;
  twitter?: string;
  telegram?: string;
  website?: string;
  creator: Address;
  quoteToken: Address;
  quoteInfo: QuoteTokenInfo;
  targetRaise: bigint;
  raised: bigint;
  totalCreatorTokensAllocated: bigint;
  saleDeadline: bigint;
  vestingDuration: number;
  epochDuration: number;
  launched: boolean;
  token: Address;
  pool: Address;
  vault: Address;
  noteCount: number;
  launcherDescription: string;
  notes: OnChainNoteSummary[];
  // Live V2 Pool & Vault metrics (Clean v2.0.0)
  reserveToken: bigint;
  reserveQuote: bigint;
  totalVolumeQuote: bigint;
  tradeCount: number;
  spotPriceQuotePerToken: bigint;
  shieldedBuyNoteCount: number;
  zkBuyCount: number;
  tokenNoteCount: number;
  shieldedTokenBalance: bigint;
  zkRewardQuoteBucket: bigint;
  totalZkRewardShares: bigint;
  dockBalance: bigint;
  platformTreasury: Address;
  launchedAt: number;
  totalRevenue: bigint;
  creatorRevenueAccrued: bigint;
  traderRevenueAccrued: bigint;
  platformRevenueAccrued: bigint;
  platformRevenueClaimed: bigint;
  totalRewardWeight: bigint;
  totalTraderQuoteClaimed: bigint;
  totalTraderTokensClaimed: bigint;
  totalCreatorTokensClaimed: bigint;
  privateRewardNoteCount: number;
  effectivePoolReserve: bigint;
  epochGlobalCap: bigint;
  epochUsed: bigint;
  epochRemaining: bigint;
  vaultDescription: string;
}

const SAFE_HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

const BUILTIN_TOKEN_IMAGES: Record<string, string> = {
  '0xef4a7f2178d52281fafe9286efad0379948f0c99': '/tokens/poodg.png',
  '0xa797dff28924be230c7077be64bf2b44ab07eb1e': '/tokens/aethr.png',
  '0xc305049088b5821faa8689c07d71b21b5a54138e': '/tokens/hlc.png',
  '0xe9f613f46f1459ec70506b3db979d2b345a3ffb8': '/tokens/kstl.png',
};

const BUILTIN_SYMBOL_IMAGES: Record<string, string> = {
  POODG: '/tokens/poodg.png',
  AETHR: '/tokens/aethr.png',
  HLC: '/tokens/hlc.png',
  KSTL: '/tokens/kstl.png',
};

function sanitizeImageUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim();
  if (!s || s.length > 16_384) return undefined;
  if (s.startsWith('/tokens/') && /^\/tokens\/[a-z0-9_-]+\.(png|jpg|jpeg|webp)$/i.test(s)) return s;
  if (/^https:\/\/[^\s"'<>]+$/i.test(s)) return s;
  if (/^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(s)) return s;
  return undefined;
}

function sanitizeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim();
  if (!s || s.length > 240) return undefined;
  if (/^https?:\/\/[^\s"'<>]+$/i.test(s)) return s;
  return undefined;
}

function parseMeta(
  metaRaw: string,
  symbol: string,
  launcherAddr: Address
): {
  tagline: string;
  category: string;
  accent: string;
  image?: string;
  twitter?: string;
  telegram?: string;
  website?: string;
} {
  const defaultImg =
    BUILTIN_TOKEN_IMAGES[launcherAddr.toLowerCase()] || BUILTIN_SYMBOL_IMAGES[symbol.toUpperCase()];
  try {
    const obj = JSON.parse(metaRaw);
    const rawAccent = typeof obj.accent === 'string' ? obj.accent.trim() : '';
    return {
      tagline: typeof obj.tagline === 'string' ? obj.tagline : 'Shielded Liquidity Pool Launch on BNB Chain',
      category: typeof obj.category === 'string' ? obj.category : 'DeFi / Privacy',
      accent: SAFE_HEX_COLOR.test(rawAccent) ? rawAccent : '#10F5A0',
      image: sanitizeImageUrl(obj.image) || defaultImg,
      twitter: sanitizeHttpUrl(obj.twitter),
      telegram: sanitizeHttpUrl(obj.telegram),
      website: sanitizeHttpUrl(obj.website),
    };
  } catch {
    return {
      tagline: metaRaw || 'Shielded Liquidity Pool Launch on BNB Chain',
      category: 'Flap Pool Launch',
      accent: '#10F5A0',
      image: defaultImg,
    };
  }
}

const LAUNCHES_CACHE_KEY = 'poodfun_launches_cache_v3';

export function saveCachedLaunches(list: LaunchSnapshot[]) {
  if (typeof window === 'undefined' || list.length === 0) return;
  try {
    const json = JSON.stringify(list, (_k, v) => (typeof v === 'bigint' ? { __bi: v.toString() } : v));
    sessionStorage.setItem(LAUNCHES_CACHE_KEY, json);
  } catch {
    // ignore storage quota errors
  }
}

export function loadCachedLaunches(): LaunchSnapshot[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = sessionStorage.getItem(LAUNCHES_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw, (_k, v) =>
      v && typeof v === 'object' && '__bi' in v && typeof v.__bi === 'string' ? BigInt(v.__bi) : v
    );
    return Array.isArray(parsed) ? (parsed as LaunchSnapshot[]) : [];
  } catch {
    return [];
  }
}

export async function fetchAllLaunches(): Promise<LaunchSnapshot[]> {
  const portalAddr = DEPLOYED.interactiveTestnet.PoodfunTestnetPortal as Address;
  if (!isDeployedAddress(portalAddr)) return [];

  const launchers = (await publicClient.readContract({
    address: portalAddr,
    abi: TESTNET_PORTAL_ABI,
    functionName: 'getAllLaunchers',
  })) as Address[];

  const dockAddr = DEPLOYED.interactiveTestnet.PoodfunTestnetTokenDock as Address;

  const snapshots = await Promise.all(
    launchers.map(async (launcherAddr): Promise<LaunchSnapshot | null> => {
      try {
        const [
          name,
          symbol,
          metaRaw,
          creator,
          quoteToken,
          targetRaise,
          raised,
          totalCreatorTokensAllocated,
          saleDeadline,
          vestingDuration,
          epochDuration,
          launched,
          token,
          pool,
          vault,
          noteCountBig,
          launcherDescription,
        ] = await Promise.all([
          publicClient.readContract({ address: launcherAddr, abi: LAUNCHER_ABI, functionName: 'name' }),
          publicClient.readContract({ address: launcherAddr, abi: LAUNCHER_ABI, functionName: 'symbol' }),
          publicClient.readContract({ address: launcherAddr, abi: LAUNCHER_ABI, functionName: 'meta' }),
          publicClient.readContract({ address: launcherAddr, abi: LAUNCHER_ABI, functionName: 'creator' }),
          publicClient.readContract({ address: launcherAddr, abi: LAUNCHER_ABI, functionName: 'quoteToken' }),
          publicClient.readContract({ address: launcherAddr, abi: LAUNCHER_ABI, functionName: 'targetRaise' }),
          publicClient.readContract({ address: launcherAddr, abi: LAUNCHER_ABI, functionName: 'raised' }),
          publicClient.readContract({ address: launcherAddr, abi: LAUNCHER_ABI, functionName: 'totalCreatorTokensAllocated' }),
          publicClient.readContract({ address: launcherAddr, abi: LAUNCHER_ABI, functionName: 'saleDeadline' }),
          publicClient.readContract({ address: launcherAddr, abi: LAUNCHER_ABI, functionName: 'vestingDuration' }),
          publicClient.readContract({ address: launcherAddr, abi: LAUNCHER_ABI, functionName: 'epochDuration' }),
          publicClient.readContract({ address: launcherAddr, abi: LAUNCHER_ABI, functionName: 'launched' }),
          publicClient.readContract({ address: launcherAddr, abi: LAUNCHER_ABI, functionName: 'token' }),
          publicClient.readContract({ address: launcherAddr, abi: LAUNCHER_ABI, functionName: 'pool' }),
          publicClient.readContract({ address: launcherAddr, abi: LAUNCHER_ABI, functionName: 'vault' }),
          publicClient.readContract({ address: launcherAddr, abi: LAUNCHER_ABI, functionName: 'noteCount' }),
          publicClient.readContract({ address: launcherAddr, abi: LAUNCHER_ABI, functionName: 'description' }).catch(() => ''),
        ]);

        const noteCount = Number(noteCountBig);
        const notesToFetch = Math.min(noteCount, 24);
        const notes = await Promise.all(
          Array.from({ length: notesToFetch }, async (_, i) => {
            const [commitment, quoteAmount, tokenAllocation] = await publicClient.readContract({
              address: launcherAddr,
              abi: LAUNCHER_ABI,
              functionName: 'getNote',
              args: [BigInt(i)],
            });
            return { noteId: i, commitment, quoteAmount, tokenAllocation };
          })
        );

        let reserveToken = 0n;
        let reserveQuote = 0n;
        let totalVolumeQuote = 0n;
        let tradeCount = 0;
        let spotPriceQuotePerToken = 0n;
        let shieldedBuyNoteCount = 0;
        let dockBalance = 0n;
        let platformTreasury: Address = zeroAddress;
        let launchedAt = 0;
        let totalRevenue = 0n;
        let creatorRevenueAccrued = 0n;
        let traderRevenueAccrued = 0n;
        let platformRevenueAccrued = 0n;
        let platformRevenueClaimed = 0n;
        let totalRewardWeight = 0n;
        let totalTraderQuoteClaimed = 0n;
        let totalTraderTokensClaimed = 0n;
        let totalCreatorTokensClaimed = 0n;
        let privateRewardNoteCount = 0;
        let zkBuyCount = 0;
        let tokenNoteCount = 0;
        let shieldedTokenBalance = 0n;
        let zkRewardQuoteBucket = 0n;
        let totalZkRewardShares = 0n;
        let effectivePoolReserve = 0n;
        let epochGlobalCap = 0n;
        let epochUsed = 0n;
        let epochRemaining = 0n;
        let vaultDescription = '';

        const zkPoolAddr = getZkPoolAddress();

        if (launched && isDeployedAddress(pool) && isDeployedAddress(vault)) {
          const [
            rTok,
            rQuote,
            vol,
            tCount,
            spot,
            sBuyCnt,
            dBal,
            platTreas,
            lAt,
            totRev,
            creAcc,
            trdAcc,
            plaAcc,
            plaClm,
            totWeight,
            tQClm,
            tTClm,
            cTClm,
            pRewCnt,
            zkQBucket,
            zkShares,
            shTokBal,
            tokNoteCnt,
            guard,
            vDesc,
          ] = await Promise.all([
            publicClient.readContract({ address: pool, abi: AMM_POOL_ABI, functionName: 'reserveToken' }),
            publicClient.readContract({ address: pool, abi: AMM_POOL_ABI, functionName: 'reserveQuote' }),
            publicClient.readContract({ address: pool, abi: AMM_POOL_ABI, functionName: 'totalVolumeQuote' }),
            publicClient.readContract({ address: pool, abi: AMM_POOL_ABI, functionName: 'tradeCount' }),
            publicClient.readContract({ address: pool, abi: AMM_POOL_ABI, functionName: 'spotPriceQuotePerToken' }),
            publicClient.readContract({ address: pool, abi: AMM_POOL_ABI, functionName: 'zkBuyCount' }).catch(() => 0n),
            isDeployedAddress(dockAddr)
              ? publicClient.readContract({ address: dockAddr, abi: TOKEN_DOCK_ABI, functionName: 'balanceOf', args: [token, vault] })
              : Promise.resolve(0n),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'platformTreasury' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'launchedAt' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'totalRevenue' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'creatorRevenueAccrued' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'traderRevenueAccrued' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'platformRevenueAccrued' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'platformRevenueClaimed' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'totalRewardWeight' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'totalTraderQuoteClaimed' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'totalTraderTokensClaimed' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'totalCreatorTokensClaimed' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'zkRewardNoteCount' }).catch(() => 0n),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'zkRewardQuoteBucket' }).catch(() => 0n),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'totalZkRewardShares' }).catch(() => 0n),
            isDeployedAddress(zkPoolAddr)
              ? publicClient
                  .readContract({ address: zkPoolAddr, abi: ZK_POOL_ABI, functionName: 'shieldedTokenBalance', args: [token] })
                  .catch(() => 0n)
              : Promise.resolve(0n),
            isDeployedAddress(zkPoolAddr)
              ? publicClient
                  .readContract({ address: zkPoolAddr, abi: ZK_POOL_ABI, functionName: 'tokenNoteCount', args: [token] })
                  .catch(() => 0n)
              : Promise.resolve(0n),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'previewEpochLiquidityGuard' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'description' }).catch(() => ''),
          ]);
          reserveToken = rTok;
          reserveQuote = rQuote;
          totalVolumeQuote = vol;
          tradeCount = Number(tCount);
          spotPriceQuotePerToken = spot;
          shieldedBuyNoteCount = Number(sBuyCnt);
          zkBuyCount = Number(sBuyCnt);
          tokenNoteCount = Number(tokNoteCnt);
          shieldedTokenBalance = shTokBal;
          zkRewardQuoteBucket = zkQBucket;
          totalZkRewardShares = zkShares;
          dockBalance = dBal;
          platformTreasury = platTreas;
          launchedAt = Number(lAt);
          totalRevenue = totRev;
          creatorRevenueAccrued = creAcc;
          traderRevenueAccrued = trdAcc;
          platformRevenueAccrued = plaAcc;
          platformRevenueClaimed = plaClm;
          totalRewardWeight = totWeight;
          totalTraderQuoteClaimed = tQClm;
          totalTraderTokensClaimed = tTClm;
          totalCreatorTokensClaimed = cTClm;
          privateRewardNoteCount = Number(pRewCnt);
          [effectivePoolReserve, epochGlobalCap, epochUsed, epochRemaining] = guard;
          vaultDescription = vDesc;
        }

        const parsed = parseMeta(metaRaw, symbol, launcherAddr);
        return {
          launcher: launcherAddr,
          name,
          symbol,
          metaRaw,
          tagline: parsed.tagline,
          category: parsed.category,
          accent: parsed.accent,
          image: parsed.image,
          twitter: parsed.twitter,
          telegram: parsed.telegram,
          website: parsed.website,
          creator,
          quoteToken,
          quoteInfo: findQuoteToken(quoteToken),
          targetRaise,
          raised,
          totalCreatorTokensAllocated,
          saleDeadline,
          vestingDuration: Number(vestingDuration),
          epochDuration: Number(epochDuration),
          launched,
          token,
          pool,
          vault,
          noteCount,
          launcherDescription,
          notes,
          reserveToken,
          reserveQuote,
          totalVolumeQuote,
          tradeCount,
          spotPriceQuotePerToken,
          shieldedBuyNoteCount,
          zkBuyCount,
          tokenNoteCount,
          shieldedTokenBalance,
          zkRewardQuoteBucket,
          totalZkRewardShares,
          dockBalance,
          platformTreasury,
          launchedAt,
          totalRevenue,
          creatorRevenueAccrued,
          traderRevenueAccrued,
          platformRevenueAccrued,
          platformRevenueClaimed,
          totalRewardWeight,
          totalTraderQuoteClaimed,
          totalTraderTokensClaimed,
          totalCreatorTokensClaimed,
          privateRewardNoteCount,
          effectivePoolReserve,
          epochGlobalCap,
          epochUsed,
          epochRemaining,
          vaultDescription,
        };
      } catch {
        return null;
      }
    })
  );

  return snapshots.filter((x): x is LaunchSnapshot => x !== null).reverse();
}

const POOL_SWAP_EVENT = {
  type: 'event' as const,
  name: 'PoolSwap' as const,
  inputs: [
    { indexed: true, name: 'trader', type: 'address' as const },
    { indexed: false, name: 'isBuy', type: 'bool' as const },
    { indexed: false, name: 'quoteDelta', type: 'uint256' as const },
    { indexed: false, name: 'tokenDelta', type: 'uint256' as const },
    { indexed: false, name: 'taxQuote', type: 'uint256' as const },
    { indexed: false, name: 'newReserveToken', type: 'uint256' as const },
    { indexed: false, name: 'newReserveQuote', type: 'uint256' as const },
  ],
};

interface RawSwapLog {
  transactionHash: Hex;
  logIndex: number | null;
  blockNumber: bigint;
  args: {
    trader?: Address;
    isBuy?: boolean;
    quoteDelta?: bigint;
    tokenDelta?: bigint;
    taxQuote?: bigint;
    newReserveToken?: bigint;
    newReserveQuote?: bigint;
  };
}

/**
 * Chunked eth_getLogs (<= 4,500 blocks per chunk) with real block timestamps so public BSC Testnet RPCs
 * never throw "limit exceeded" and OHLC bars reflect authentic block times!
 */
export async function fetchPoolSwaps(pool: Address, maxChunks = 8): Promise<SwapLogItem[]> {
  if (!isDeployedAddress(pool)) return [];
  try {
    const latest = await publicClient.getBlockNumber();
    const chunkSize = 4_500n;
    const chunks = Math.max(1, maxChunks); // Default 8 chunks (36k blocks); ticker uses fast 2-chunk scan
    const chunkRanges: Array<{ fromBlock: bigint; toBlock: bigint }> = [];
    for (let i = 0; i < chunks; i++) {
      const toBlock = latest - BigInt(i) * chunkSize;
      if (toBlock <= 0n) break;
      const fromBlock = toBlock > chunkSize ? toBlock - chunkSize + 1n : 0n;
      chunkRanges.push({ fromBlock, toBlock });
      if (fromBlock === 0n) break;
    }

    const chunkResults = await Promise.all(
      chunkRanges.map(async ({ fromBlock, toBlock }) => {
        try {
          return (await publicClient.getLogs({
            address: pool,
            event: POOL_SWAP_EVENT,
            fromBlock,
            toBlock,
          })) as unknown as RawSwapLog[];
        } catch {
          return [] as RawSwapLog[];
        }
      })
    );
    const rawLogs: RawSwapLog[] = chunkResults.flat();

    rawLogs.sort((a, b) =>
      a.blockNumber === b.blockNumber
        ? Number((a.logIndex ?? 0) - (b.logIndex ?? 0))
        : Number(a.blockNumber - b.blockNumber)
    );

    const uniqueBlocks = Array.from(new Set(rawLogs.map((l) => l.blockNumber)));
    const blockTs = new Map<bigint, number>();
    await Promise.all(
      uniqueBlocks.slice(-40).map(async (bn) => {
        try {
          const blk = await publicClient.getBlock({ blockNumber: bn });
          blockTs.set(bn, Number(blk.timestamp));
        } catch {
          // fallback below
        }
      })
    );

    const nowSec = Math.floor(Date.now() / 1000);
    // Anchor any un-fetched historical block timestamp to the earliest real fetched block (~3s/block on BSC)
    // so OHLC candles ALWAYS remain strictly chronological even past 40 swap blocks!
    let anchorBlock: bigint | null = null;
    let anchorTs: number | null = null;
    for (const bn of uniqueBlocks) {
      const ts = blockTs.get(bn);
      if (ts !== undefined) {
        anchorBlock = bn;
        anchorTs = ts;
        break;
      }
    }

    return rawLogs.map((l, idx) => {
      const rTok = Number(formatEther(l.args.newReserveToken ?? 1n));
      const rQ = Number(formatEther(l.args.newReserveQuote ?? 0n));
      let ts = blockTs.get(l.blockNumber);
      if (ts === undefined) {
        if (anchorBlock !== null && anchorTs !== null) {
          const deltaBlocks = Number(l.blockNumber - anchorBlock);
          ts = Math.max(1, anchorTs + deltaBlocks * 3);
        } else {
          ts = nowSec - (rawLogs.length - idx) * 60;
        }
      }
      return {
        txHash: l.transactionHash,
        logIndex: Number(l.logIndex ?? idx),
        blockNumber: l.blockNumber,
        timestamp: ts,
        trader: l.args.trader as Address,
        isBuy: Boolean(l.args.isBuy),
        quoteDelta: l.args.quoteDelta ?? 0n,
        tokenDelta: l.args.tokenDelta ?? 0n,
        taxQuote: l.args.taxQuote ?? 0n,
        newReserveToken: l.args.newReserveToken ?? 0n,
        newReserveQuote: l.args.newReserveQuote ?? 0n,
        spotPrice: rTok > 0 && Number.isFinite(rQ / rTok) ? rQ / rTok : 0,
      };
    });
  } catch {
    return [];
  }
}

export interface TokenHolderItem {
  address: Address;
  balance: bigint;
  percent: number;
  tag: 'V2_POOL' | 'ZK_POOL' | 'TOKEN_DOCK' | 'CREATOR' | 'VAULT' | 'HOLDER';
}

const ERC20_TRANSFER_EVENT = {
  type: 'event' as const,
  name: 'Transfer' as const,
  inputs: [
    { indexed: true, name: 'from', type: 'address' as const },
    { indexed: true, name: 'to', type: 'address' as const },
    { indexed: false, name: 'value', type: 'uint256' as const },
  ],
};

/**
 * Fetches real live on-chain token holders by scanning recent ERC-20 Transfer events in parallel
 * chunks and verifying exact current `balanceOf` via batched multicall for every unique address.
 */
export async function fetchTokenHolders(params: {
  token: Address;
  pool: Address;
  vault: Address;
  creator: Address;
}): Promise<TokenHolderItem[]> {
  const { token, pool, vault, creator } = params;
  if (!isDeployedAddress(token)) return [];

  const dockAddr = DEPLOYED.interactiveTestnet.PoodfunTestnetTokenDock as Address;
  const zkPoolAddr = getZkPoolAddress();
  const candidateMap = new Map<string, Address>();
  const addCandidate = (a?: string | null) => {
    if (!a) return;
    const lower = a.toLowerCase();
    if (lower === zeroAddress || lower === '0x000000000000000000000000000000000000dead') return;
    if (!candidateMap.has(lower)) candidateMap.set(lower, a as Address);
  };

  addCandidate(pool);
  if (isDeployedAddress(zkPoolAddr)) addCandidate(zkPoolAddr);
  addCandidate(dockAddr);
  addCandidate(vault);
  addCandidate(creator);

  try {
    const latest = await publicClient.getBlockNumber();
    const chunkSize = 4_500n;
    const chunks = 8;
    const ranges: Array<{ fromBlock: bigint; toBlock: bigint }> = [];
    for (let i = 0; i < chunks; i++) {
      const toBlock = latest - BigInt(i) * chunkSize;
      if (toBlock <= 0n) break;
      const fromBlock = toBlock > chunkSize ? toBlock - chunkSize + 1n : 0n;
      ranges.push({ fromBlock, toBlock });
      if (fromBlock === 0n) break;
    }

    const logsNested = await Promise.all(
      ranges.map(async ({ fromBlock, toBlock }) => {
        try {
          return (await publicClient.getLogs({
            address: token,
            event: ERC20_TRANSFER_EVENT,
            fromBlock,
            toBlock,
          })) as unknown as Array<{ args: { from?: Address; to?: Address } }>;
        } catch {
          return [];
        }
      })
    );

    for (const part of logsNested) {
      for (const l of part) {
        addCandidate(l.args?.to);
        addCandidate(l.args?.from);
      }
    }
  } catch {
    // keep core system addresses even if log scan fails
  }

  const candidates = Array.from(candidateMap.values());
  const bals = await Promise.all(
    candidates.map(async (addr) => {
      try {
        const b = (await publicClient.readContract({
          address: token,
          abi: ERC20_FAUCET_ABI,
          functionName: 'balanceOf',
          args: [addr],
        })) as bigint;
        return { addr, balance: b };
      } catch {
        return { addr, balance: 0n };
      }
    })
  );

  const poolL = pool.toLowerCase();
  const zkPoolL = isDeployedAddress(zkPoolAddr) ? zkPoolAddr.toLowerCase() : '';
  const dockL = dockAddr.toLowerCase();
  const vaultL = vault.toLowerCase();
  const creatorL = creator.toLowerCase();

  return bals
    .filter((x) => x.balance > 0n)
    .sort((a, b) => (b.balance > a.balance ? 1 : b.balance < a.balance ? -1 : 0))
    .map((x) => {
      const low = x.addr.toLowerCase();
      const tag: TokenHolderItem['tag'] =
        low === poolL
          ? 'V2_POOL'
          : zkPoolL && low === zkPoolL
            ? 'ZK_POOL'
            : low === dockL
              ? 'TOKEN_DOCK'
              : low === vaultL
                ? 'VAULT'
                : low === creatorL
                  ? 'CREATOR'
                  : 'HOLDER';
      const pct = (Number(formatEther(x.balance)) / 1_000_000_000) * 100;
      return {
        address: x.addr,
        balance: x.balance,
        percent: Number.isFinite(pct) ? pct : 0,
        tag,
      };
    });
}

export async function fetchUserBalances(account: Address): Promise<Record<string, bigint>> {
  const out: Record<string, bigint> = {};
  await Promise.all(
    QUOTE_TOKENS.map(async (q) => {
      try {
        if (q.address === zeroAddress) {
          out[q.symbol] = await publicClient.getBalance({ address: account });
        } else {
          out[q.symbol] = (await publicClient.readContract({
            address: q.address,
            abi: ERC20_FAUCET_ABI,
            functionName: 'balanceOf',
            args: [account],
          })) as bigint;
        }
      } catch {
        out[q.symbol] = 0n;
      }
    })
  );
  return out;
}

export function shortAddr(addr: string, head = 6, tail = 4): string {
  if (!addr || addr.length < head + tail) return addr;
  return `${addr.slice(0, head)}…${addr.slice(-tail)}`;
}

const SUBSCRIPT_DIGITS = ['₀', '₁', '₂', '₃', '₄', '₅', '₆', '₇', '₈', '₉'];

function toSubscript(n: number): string {
  return String(n)
    .split('')
    .map((ch) => SUBSCRIPT_DIGITS[Number(ch)] ?? ch)
    .join('');
}

/**
 * Formats tiny positive numbers cleanly like DexScreener / Pump.fun (never scientific e-4 notation):
 *   0.000412     -> "0.000412"
 *   0.0000125    -> "0.0₄125"
 *   0.0000000105 -> "0.0₇105"
 */
export function formatSubDecimal(abs: number, sigDigits = 4): string {
  if (!Number.isFinite(abs) || abs <= 0) return '0';
  if (abs >= 0.0001) {
    return abs.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  }
  const fixed = abs.toFixed(18);
  const frac = fixed.split('.')[1] || '';
  let zeros = 0;
  while (zeros < frac.length && frac[zeros] === '0') zeros++;
  const rest = frac.slice(zeros, zeros + sigDigits).replace(/0+$/, '') || '0';
  if (zeros <= 3) {
    return `0.${'0'.repeat(zeros)}${rest}`;
  }
  return `0.0${toSubscript(zeros)}${rest}`;
}

/**
 * DexScreener / Pump.fun USD price formatter — always prefixed with $, never uses scientific notation.
 */
export function formatUsdPrice(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return '$0.00';
  if (p >= 1000) return `$${p.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  if (p >= 1) return `$${p.toFixed(4)}`;
  if (p >= 0.01) return `$${p.toFixed(5)}`;
  if (p >= 0.0001) return `$${p.toFixed(6)}`;
  return `$${formatSubDecimal(p, 4)}`;
}

export function fmtCompact(val: number, decimals = 2): string {
  if (!Number.isFinite(val)) return '0';
  const sign = val < 0 ? '-' : '';
  const abs = Math.abs(val);
  if (abs >= 1_000_000_000) return `${sign}${(abs / 1_000_000_000).toFixed(decimals)}B`;
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(decimals)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(decimals)}K`;
  if (abs > 0 && abs < 0.0001) return `${sign}${formatSubDecimal(abs, 4)}`;
  return `${sign}${abs.toLocaleString('en-US', { maximumFractionDigits: abs < 1 ? 6 : decimals })}`;
}

export interface LiveTickerItem {
  id: string;
  kind: 'BUY' | 'SELL' | 'GHOST_NOTE' | 'GRADUATED';
  launcher: Address;
  symbol: string;
  image?: string;
  accent: string;
  actor: string;
  summary: string;
  quoteSymbol: string;
  timestamp: number;
}

/**
 * Instant 0ms ticker items built synchronously from already-loaded LaunchSnapshots
 * so the live ribbon renders immediately with zero RPC delay.
 */
export function buildInstantTickerEvents(launches: LaunchSnapshot[]): LiveTickerItem[] {
  const items: LiveTickerItem[] = [];
  for (const l of launches) {
    if (l.launched) {
      items.push({
        id: `grad-${l.launcher}`,
        kind: 'GRADUATED',
        launcher: l.launcher,
        symbol: l.symbol,
        image: l.image,
        accent: l.accent,
        actor: shortAddr(l.creator, 5, 4),
        summary: `launched V2 (${fmtTokenWei(l.reserveQuote, 3)} ${l.quoteInfo.symbol} LP)`,
        quoteSymbol: l.quoteInfo.symbol,
        timestamp: l.launchedAt || 1,
      });
    }
    const latestNotes = l.notes.slice(-2);
    for (const n of latestNotes) {
      items.push({
        id: `note-${l.launcher}-${n.noteId}`,
        kind: 'GHOST_NOTE',
        launcher: l.launcher,
        symbol: l.symbol,
        image: l.image,
        accent: l.accent,
        actor: `Ghost #${n.noteId}`,
        summary: `shielded ${fmtTokenWei(n.quoteAmount, 4)} ${l.quoteInfo.symbol} into`,
        quoteSymbol: l.quoteInfo.symbol,
        timestamp: Math.max(1, (l.launchedAt || 0) - 10 + n.noteId),
      });
    }
  }
  return items.sort((a, b) => b.timestamp - a.timestamp).slice(0, 14);
}

/**
 * Fetches real on-chain swap logs from live V2 pools (fast 2-chunk parallel scan)
 * and merges them with instant Ghost Note & launch events.
 */
export async function fetchLiveTickerEvents(launches: LaunchSnapshot[]): Promise<LiveTickerItem[]> {
  // Fast persistent path: serve permanent global launch & swap ticker straight from Cloudflare D1 (<20ms!)
  if (typeof window !== 'undefined') {
    try {
      const res = await fetch('/api/history/ticker?limit=24');
      if (res.ok) {
        const json = (await res.json()) as {
          persisted?: boolean;
          items?: Array<{
            id: string;
            kind: 'BUY' | 'SELL' | 'ZK_BUY' | 'LAUNCH';
            launcher: string;
            symbol: string;
            tokenImage: string;
            quoteSymbol: string;
            actor: string;
            amountDisplay: string;
            timestamp: number;
          }>;
        };
        if (json.persisted && Array.isArray(json.items) && json.items.length > 0) {
          const launchMap = new Map(launches.map((l) => [l.launcher.toLowerCase(), l]));
          return json.items.slice(0, 18).map((ev): LiveTickerItem => {
            const match = launchMap.get(ev.launcher.toLowerCase());
            const mappedKind: LiveTickerItem['kind'] =
              ev.kind === 'ZK_BUY'
                ? 'GHOST_NOTE'
                : ev.kind === 'LAUNCH'
                  ? 'GRADUATED'
                  : ev.kind;
            const summary =
              ev.kind === 'ZK_BUY'
                ? `shielded ${ev.amountDisplay} into`
                : ev.kind === 'LAUNCH'
                  ? `launched V2 (${ev.amountDisplay})`
                  : `${ev.kind === 'BUY' ? 'bought' : 'sold'} ${ev.amountDisplay} of`;
            return {
              id: ev.id,
              kind: mappedKind,
              launcher: (match?.launcher ?? ev.launcher) as Address,
              symbol: ev.symbol,
              image: ev.tokenImage || match?.image,
              accent: match?.accent ?? '#52e3be',
              actor: ev.actor,
              summary,
              quoteSymbol: ev.quoteSymbol,
              timestamp: ev.timestamp,
            };
          });
        }
      }
    } catch {
      // fall through cleanly to direct RPC
    }
  }

  const items: LiveTickerItem[] = [...buildInstantTickerEvents(launches)];

  const livePools = launches.filter((l) => l.launched && isDeployedAddress(l.pool)).slice(0, 6);
  const swapArrays = await Promise.all(
    livePools.map(async (l) => {
      const logs = await fetchPoolSwaps(l.pool, 2);
      return logs.slice(-4).map((sw): LiveTickerItem => ({
        id: `swap-${sw.txHash}-${sw.logIndex}`,
        kind: sw.isBuy ? 'BUY' : 'SELL',
        launcher: l.launcher,
        symbol: l.symbol,
        image: l.image,
        accent: l.accent,
        actor: shortAddr(sw.trader, 5, 4),
        summary: `${sw.isBuy ? 'bought' : 'sold'} ${fmtTokenWei(sw.quoteDelta, 4)} ${l.quoteInfo.symbol} of`,
        quoteSymbol: l.quoteInfo.symbol,
        timestamp: sw.timestamp,
      }));
    })
  );

  for (const arr of swapArrays) {
    items.push(...arr);
  }

  return items.sort((a, b) => b.timestamp - a.timestamp).slice(0, 16);
}

export function fmtTokenWei(wei: bigint, maxDecimals = 4): string {
  const n = Number(formatEther(wei));
  return fmtCompact(n, maxDecimals);
}
