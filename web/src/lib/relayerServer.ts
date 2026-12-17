import {
  createWalletClient,
  decodeEventLog,
  fallback,
  formatEther,
  http,
  isAddress,
  isHex,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';
import { DEPLOYED, getZkPoolAddress, isDeployedAddress, publicClient } from '@/lib/chain';
import { LAUNCHER_ABI, TESTNET_PORTAL_ABI, VAULT_ABI, ZK_POOL_ABI } from '@/lib/abis';
import { getD1Database } from '@/lib/d1';
import { syncZkPoolToD1 } from '@/lib/d1Indexer';

export const RELAYER_DEFAULT_FEE_BPS = 50; // 0.5% default relayer fee (strictly <= 1.0% on-chain cap)
export const RELAYER_MAX_FEE_BPS = 100;

const RPC_TRANSPORT = fallback([
  http('https://bsc-testnet-rpc.publicnode.com', { timeout: 15_000 }),
  http('https://data-seed-prebsc-1-s1.bnbchain.org:8545', { timeout: 15_000 }),
  http('https://data-seed-prebsc-2-s1.bnbchain.org:8545', { timeout: 15_000 }),
]);

async function resolveRelayerPrivateKey(): Promise<Hex | null> {
  try {
    const cf = await import('cloudflare:workers');
    const pk = cf?.env?.RELAYER_PRIVATE_KEY;
    if (typeof pk === 'string' && isHex(pk) && pk.length === 66) return pk;
  } catch {
    // plain local Node.js runtime fallback
  }
  const envPk = typeof process !== 'undefined' ? process.env?.RELAYER_PRIVATE_KEY : undefined;
  if (typeof envPk === 'string' && isHex(envPk) && envPk.length === 66) return envPk;
  return null;
}

export async function getRelayerStatus(): Promise<{
  enabled: boolean;
  relayerAddress: Address | null;
  balanceTbnb: string;
  feeBps: number;
  maxFeeBps: number;
}> {
  const pk = await resolveRelayerPrivateKey();
  if (!pk) {
    return {
      enabled: false,
      relayerAddress: null,
      balanceTbnb: '0',
      feeBps: RELAYER_DEFAULT_FEE_BPS,
      maxFeeBps: RELAYER_MAX_FEE_BPS,
    };
  }
  const account = privateKeyToAccount(pk);
  let bal = 0n;
  try {
    bal = await publicClient.getBalance({ address: account.address });
  } catch {
    bal = 0n;
  }
  return {
    enabled: bal >= 150_000_000_000_000n, // >= 0.00015 tBNB required for gas
    relayerAddress: account.address,
    balanceTbnb: Number(formatEther(bal)).toFixed(5),
    feeBps: RELAYER_DEFAULT_FEE_BPS,
    maxFeeBps: RELAYER_MAX_FEE_BPS,
  };
}

/**
 * Verifies a target vault actually belongs to an official launched Poodfun coin on-chain
 * so nobody can abuse our Cloudflare Relayer to pay gas for arbitrary third-party contracts!
 */
async function isOfficialPoodfunVault(vaultAddr: Address): Promise<boolean> {
  const target = vaultAddr.toLowerCase();
  const portalAddr = DEPLOYED.interactiveTestnet.PoodfunTestnetPortal as Address;
  if (!isDeployedAddress(portalAddr)) return false;

  // Check D1 cache first for <1ms validation
  const db = await getD1Database();
  if (db) {
    try {
      const row = await db
        .prepare('SELECT 1 AS ok FROM launches WHERE vault = ? LIMIT 1')
        .bind(target)
        .first<{ ok: number }>();
      if (row?.ok === 1) return true;
    } catch {
      // fall through to live on-chain check
    }
  }

  // Live on-chain verification against PoodfunTestnetPortal.getAllLaunchers()
  try {
    const launchers = (await publicClient.readContract({
      address: portalAddr,
      abi: TESTNET_PORTAL_ABI,
      functionName: 'getAllLaunchers',
    })) as Address[];

    const vaults = await Promise.all(
      launchers.map((l) =>
        publicClient
          .readContract({ address: l, abi: LAUNCHER_ABI, functionName: 'vault' })
          .catch(() => '0x0000000000000000000000000000000000000000')
      )
    );
    return vaults.some((v) => String(v).toLowerCase() === target);
  } catch {
    return false;
  }
}

export type RelayerClaimRequest =
  | {
      kind: 'ZK_TOKEN';
      zkPool: string;
      pA: [string, string];
      pB: [[string, string], [string, string]];
      pC: [string, string];
      root: string;
      nullifierHash: string;
      token: string;
      withdrawAmount: string;
      changeCommitment: string;
      recipient: string;
      relayerFeeBps: number;
    }
  | {
      kind: 'ZK_REWARD';
      vault: string;
      pA: [string, string];
      pB: [[string, string], [string, string]];
      pC: [string, string];
      root: string;
      nullifierHash: string;
      withdrawShares: string;
      changeCommitment: string;
      recipient: string;
      relayerFeeBps: number;
    }
  | {
      kind: 'CREATOR_NOTE';
      vault: string;
      noteId: number;
      salt: string;
      recipient: string;
      maxRelayerFeeBps: number;
      deadline: string;
      signature: string;
    };

export async function executeGaslessRelayerClaim(req: RelayerClaimRequest): Promise<{
  txHash: Hex;
  relayerAddress: Address;
  changeLeafIndex: number | null;
}> {
  const pk = await resolveRelayerPrivateKey();
  if (!pk) {
    throw new Error('Relayer wallet is not configured on this environment.');
  }

  const account = privateKeyToAccount(pk);
  const walletClient = createWalletClient({
    account,
    chain: bscTestnet,
    transport: RPC_TRANSPORT,
  });

  if (!isAddress(req.recipient)) {
    throw new Error('Invalid destination wallet address.');
  }

  const officialZkPool = getZkPoolAddress();
  let txHash: Hex;

  if (req.kind === 'ZK_TOKEN') {
    if (!isAddress(req.zkPool) || req.zkPool.toLowerCase() !== officialZkPool.toLowerCase()) {
      throw new Error('Only official Poodfun v3.1 ZK Shielded Pool is supported.');
    }
    if (!isAddress(req.token)) throw new Error('Invalid token address.');
    const feeBps = Math.floor(Number(req.relayerFeeBps));
    if (!Number.isFinite(feeBps) || feeBps < 0 || feeBps > RELAYER_MAX_FEE_BPS) {
      throw new Error('Relayer fee must be between 0% and 1.0%.');
    }

    const args = [
      [BigInt(req.pA[0]), BigInt(req.pA[1])] as readonly [bigint, bigint],
      [
        [BigInt(req.pB[0][0]), BigInt(req.pB[0][1])],
        [BigInt(req.pB[1][0]), BigInt(req.pB[1][1])],
      ] as readonly [readonly [bigint, bigint], readonly [bigint, bigint]],
      [BigInt(req.pC[0]), BigInt(req.pC[1])] as readonly [bigint, bigint],
      BigInt(req.root),
      BigInt(req.nullifierHash),
      req.token as Address,
      BigInt(req.withdrawAmount),
      BigInt(req.changeCommitment),
      req.recipient as Address,
      account.address,
      feeBps,
    ] as const;

    // Simulate first so invalid / already-spent proofs spend ZERO relayer gas!
    const { request } = await publicClient.simulateContract({
      account,
      address: officialZkPool,
      abi: ZK_POOL_ABI,
      functionName: 'claimShieldedTokens',
      args,
    });
    txHash = await walletClient.writeContract({
      ...request,
      gas: request.gas ? (request.gas * 125n) / 100n + 50_000n : 1_800_000n,
    });
  } else if (req.kind === 'ZK_REWARD') {
    if (!isAddress(req.vault) || !(await isOfficialPoodfunVault(req.vault as Address))) {
      throw new Error('Only official Poodfun vaults are supported by this relayer.');
    }
    const feeBps = Math.floor(Number(req.relayerFeeBps));
    if (!Number.isFinite(feeBps) || feeBps < 0 || feeBps > RELAYER_MAX_FEE_BPS) {
      throw new Error('Relayer fee must be between 0% and 1.0%.');
    }

    const args = [
      [BigInt(req.pA[0]), BigInt(req.pA[1])] as readonly [bigint, bigint],
      [
        [BigInt(req.pB[0][0]), BigInt(req.pB[0][1])],
        [BigInt(req.pB[1][0]), BigInt(req.pB[1][1])],
      ] as readonly [readonly [bigint, bigint], readonly [bigint, bigint]],
      [BigInt(req.pC[0]), BigInt(req.pC[1])] as readonly [bigint, bigint],
      BigInt(req.root),
      BigInt(req.nullifierHash),
      BigInt(req.withdrawShares),
      BigInt(req.changeCommitment),
      req.recipient as Address,
      account.address,
      feeBps,
    ] as const;

    const { request } = await publicClient.simulateContract({
      account,
      address: req.vault as Address,
      abi: VAULT_ABI,
      functionName: 'claimZkReward',
      args,
    });
    txHash = await walletClient.writeContract({
      ...request,
      gas: request.gas ? (request.gas * 125n) / 100n + 50_000n : 1_800_000n,
    });
  } else {
    if (!isAddress(req.vault) || !(await isOfficialPoodfunVault(req.vault as Address))) {
      throw new Error('Only official Poodfun vaults are supported by this relayer.');
    }
    if (!isHex(req.salt) || !isHex(req.signature)) {
      throw new Error('Invalid EIP-712 salt or signature.');
    }
    const feeBps = Math.floor(Number(req.maxRelayerFeeBps));
    if (!Number.isFinite(feeBps) || feeBps < 0 || feeBps > RELAYER_MAX_FEE_BPS) {
      throw new Error('Relayer fee cap must be between 0% and 1.0%.');
    }

    const args = [
      BigInt(req.noteId),
      req.salt as Hex,
      req.recipient as Address,
      feeBps,
      BigInt(req.deadline),
      req.signature as Hex,
    ] as const;

    const { request } = await publicClient.simulateContract({
      account,
      address: req.vault as Address,
      abi: VAULT_ABI,
      functionName: 'claimNoteGradual',
      args,
    });
    txHash = await walletClient.writeContract({
      ...request,
      gas: request.gas ? (request.gas * 125n) / 100n + 50_000n : 900_000n,
    });
  }

  const rcpt = await publicClient.waitForTransactionReceipt({ hash: txHash, confirmations: 1 });
  if (rcpt.status !== 'success') {
    throw new Error('Relayer transaction reverted on-chain.');
  }

  let changeLeafIndex: number | null = null;
  if (req.kind === 'ZK_TOKEN' || req.kind === 'ZK_REWARD') {
    const expectedChange = BigInt(req.changeCommitment || '0');
    if (expectedChange > 0n) {
      for (const log of rcpt.logs) {
        try {
          if (log.address.toLowerCase() === officialZkPool.toLowerCase()) {
            const dec = decodeEventLog({ abi: ZK_POOL_ABI, data: log.data, topics: log.topics });
            if (dec.eventName === 'ShieldedLeafInserted' && dec.args.commitment === expectedChange) {
              changeLeafIndex = Number(dec.args.leafIndex);
              break;
            }
            if (
              (dec.eventName === 'ShieldedTokensClaimed' || dec.eventName === 'RewardProofConsumed') &&
              dec.args.changeCommitment === expectedChange
            ) {
              changeLeafIndex = Number(dec.args.changeLeafIndex);
            }
          }
        } catch {
          // non-ZK log
        }
      }
    }
  }

  // Immediately persist spent nullifier + change leaf to Cloudflare D1
  if (req.kind === 'ZK_TOKEN' || req.kind === 'ZK_REWARD') {
    const db = await getD1Database();
    if (db) {
      await syncZkPoolToD1(db, { force: true }).catch(() => {});
    }
  }

  return { txHash, relayerAddress: account.address, changeLeafIndex };
}
