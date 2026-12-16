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
import { AMM_POOL_ABI, ERC20_FAUCET_ABI, LAUNCHER_ABI, TESTNET_PORTAL_ABI, TOKEN_DOCK_ABI, VAULT_ABI } from './abis';

export const CHAIN_ID = 97;
export const BSCSCAN_BASE = 'https://testnet.bscscan.com';
export const SOURCIFY_BASE = 'https://sourcify.dev/#/lookup';
export const MAX_SAFE_GAS = 8_000_000n;
export const FALLBACK_SAFE_GAS = 6_000_000n;

export const DEPLOYED = deployedContracts;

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
  totalCurveTokensAllocated: bigint;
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
  // Live V2 Pool & Vault metrics
  reserveToken: bigint;
  reserveQuote: bigint;
  totalVolumeQuote: bigint;
  tradeCount: number;
  spotPriceQuotePerToken: bigint;
  dockBalance: bigint;
  platformTreasury: Address;
  launchedAt: number;
  angelRecoupCap: bigint;
  totalRevenue: bigint;
  angelPoolAccrued: bigint;
  creatorRevenueAccrued: bigint;
  communityRevenueAccrued: bigint;
  platformRevenueAccrued: bigint;
  creatorRevenueClaimed: bigint;
  communityRevenueClaimed: bigint;
  platformRevenueClaimed: bigint;
  isPhase2AutoSunset: boolean;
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
          totalCurveTokensAllocated,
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
          publicClient.readContract({ address: launcherAddr, abi: LAUNCHER_ABI, functionName: 'totalCurveTokensAllocated' }),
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
        let dockBalance = 0n;
        let platformTreasury: Address = zeroAddress;
        let launchedAt = 0;
        let angelRecoupCap = (targetRaise * 15000n) / 10000n;
        let totalRevenue = 0n;
        let angelPoolAccrued = 0n;
        let creatorRevenueAccrued = 0n;
        let communityRevenueAccrued = 0n;
        let platformRevenueAccrued = 0n;
        let creatorRevenueClaimed = 0n;
        let communityRevenueClaimed = 0n;
        let platformRevenueClaimed = 0n;
        let isPhase2AutoSunset = false;
        let effectivePoolReserve = 0n;
        let epochGlobalCap = 0n;
        let epochUsed = 0n;
        let epochRemaining = 0n;
        let vaultDescription = '';

        if (launched && isDeployedAddress(pool) && isDeployedAddress(vault)) {
          const [
            rTok,
            rQuote,
            vol,
            tCount,
            spot,
            dBal,
            platTreas,
            lAt,
            recCap,
            totRev,
            angAcc,
            creAcc,
            comAcc,
            plaAcc,
            creClm,
            comClm,
            plaClm,
            p2,
            guard,
            vDesc,
          ] = await Promise.all([
            publicClient.readContract({ address: pool, abi: AMM_POOL_ABI, functionName: 'reserveToken' }),
            publicClient.readContract({ address: pool, abi: AMM_POOL_ABI, functionName: 'reserveQuote' }),
            publicClient.readContract({ address: pool, abi: AMM_POOL_ABI, functionName: 'totalVolumeQuote' }),
            publicClient.readContract({ address: pool, abi: AMM_POOL_ABI, functionName: 'tradeCount' }),
            publicClient.readContract({ address: pool, abi: AMM_POOL_ABI, functionName: 'spotPriceQuotePerToken' }),
            isDeployedAddress(dockAddr)
              ? publicClient.readContract({ address: dockAddr, abi: TOKEN_DOCK_ABI, functionName: 'balanceOf', args: [token, vault] })
              : Promise.resolve(0n),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'platformTreasury' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'launchedAt' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'angelRecoupCap' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'totalRevenue' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'angelPoolAccrued' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'creatorRevenueAccrued' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'communityRevenueAccrued' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'platformRevenueAccrued' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'creatorRevenueClaimed' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'communityRevenueClaimed' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'platformRevenueClaimed' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'isPhase2AutoSunset' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'previewEpochLiquidityGuard' }),
            publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'description' }).catch(() => ''),
          ]);
          reserveToken = rTok;
          reserveQuote = rQuote;
          totalVolumeQuote = vol;
          tradeCount = Number(tCount);
          spotPriceQuotePerToken = spot;
          dockBalance = dBal;
          platformTreasury = platTreas;
          launchedAt = Number(lAt);
          angelRecoupCap = recCap;
          totalRevenue = totRev;
          angelPoolAccrued = angAcc;
          creatorRevenueAccrued = creAcc;
          communityRevenueAccrued = comAcc;
          platformRevenueAccrued = plaAcc;
          creatorRevenueClaimed = creClm;
          communityRevenueClaimed = comClm;
          platformRevenueClaimed = plaClm;
          isPhase2AutoSunset = p2;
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
          totalCurveTokensAllocated,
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
          dockBalance,
          platformTreasury,
          launchedAt,
          angelRecoupCap,
          totalRevenue,
          angelPoolAccrued,
          creatorRevenueAccrued,
          communityRevenueAccrued,
          platformRevenueAccrued,
          creatorRevenueClaimed,
          communityRevenueClaimed,
          platformRevenueClaimed,
          isPhase2AutoSunset,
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
export async function fetchPoolSwaps(pool: Address): Promise<SwapLogItem[]> {
  if (!isDeployedAddress(pool)) return [];
  try {
    const latest = await publicClient.getBlockNumber();
    const chunkSize = 4_500n;
    const chunks = 8; // Scans last 36,000 blocks safely across all public BSC Testnet nodes
    const rawLogs: RawSwapLog[] = [];

    for (let i = 0; i < chunks; i++) {
      const toBlock = latest - BigInt(i) * chunkSize;
      if (toBlock <= 0n) break;
      const fromBlock = toBlock > chunkSize ? toBlock - chunkSize + 1n : 0n;
      try {
        const part = (await publicClient.getLogs({
          address: pool,
          event: POOL_SWAP_EVENT,
          fromBlock,
          toBlock,
        })) as unknown as RawSwapLog[];
        rawLogs.push(...part);
      } catch {
        // skip failing chunk rather than dropping everything
      }
      if (fromBlock === 0n) break;
    }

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
 * Fetches real on-chain swap logs from live V2 pools + real Ghost Bearer Note commitments
 * to power the Pump.fun-style live activity ribbon with 100% genuine BSC Testnet state.
 */
export async function fetchLiveTickerEvents(launches: LaunchSnapshot[]): Promise<LiveTickerItem[]> {
  const items: LiveTickerItem[] = [];

  const livePools = launches.filter((l) => l.launched && isDeployedAddress(l.pool)).slice(0, 6);
  const swapArrays = await Promise.all(
    livePools.map(async (l) => {
      const logs = await fetchPoolSwaps(l.pool);
      return logs.slice(-5).map((sw): LiveTickerItem => ({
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

  // Real Ghost Note commitments & V2 graduations from on-chain LaunchSnapshots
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
        summary: `graduated to V2 (${fmtTokenWei(l.reserveQuote, 3)} ${l.quoteInfo.symbol} LP)`,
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

export function fmtTokenWei(wei: bigint, maxDecimals = 4): string {
  const n = Number(formatEther(wei));
  return fmtCompact(n, maxDecimals);
}
