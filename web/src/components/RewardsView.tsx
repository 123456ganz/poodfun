'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Gift,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  Shield,
  Sparkles,
  Upload,
  Wallet,
  Zap,
} from 'lucide-react';
import { decodeEventLog, isAddress, zeroAddress, type Address, type Hex } from 'viem';
import {
  BSCSCAN_BASE,
  fetchGlobalZkAnonymitySet,
  fetchSpentZkNullifiers,
  fetchZkPoolLeaves,
  fmtTokenWei,
  getConnectedWalletClient,
  getZkPoolAddress,
  isDeployedAddress,
  publicClient,
  safeWriteContract,
  shortAddr,
  triggerHistorySync,
  waitForConfirmedReceipt,
  type LaunchSnapshot,
} from '@/lib/chain';
import { VAULT_ABI, ZK_POOL_ABI } from '@/lib/abis';
import { createFreshStealthWallet, type StoredGhostNote } from '@/lib/poodfunCrypto';
import {
  ZK_KIND_REWARD,
  ZK_KIND_TOKEN,
  ZK_NOTES_STORAGE_KEY,
  ZK_NOTES_UPDATED_EVENT,
  addStoredZkNotes,
  clearPendingZkEntries,
  computeAntiFingerprintChunk,
  computeNullifierHash,
  computeZkDomain,
  downloadFreshWalletJson,
  downloadRelayerCalldataJson,
  downloadZkNotesBackup,
  generateShieldedWithdrawProof,
  isValidZkNote,
  loadStoredZkNotes,
  markZkNoteSpentAndAddChange,
  savePendingZkEntries,
  type StoredZkNote,
} from '@/lib/zkProver';
import { toUserNotice, type UserNotice } from '@/lib/friendlyErrors';
import { GhostVaultView } from './GhostVaultView';
import { TokenAvatar } from './TokenAvatar';
import { QuoteLogo } from './QuoteLogo';

interface DirectRewardPreview {
  claimableQuote: bigint;
  rawPendingTokens: bigint;
  guardedTokens: bigint;
  weight: bigint;
}

interface ZkNoteLocalState {
  spentOnChain: boolean;
  rewardQuote: bigint;
}

interface RelayerStatus {
  enabled: boolean;
  relayerAddress: Address | null;
  balanceTbnb: string;
  feeBps: number;
  maxFeeBps: number;
}

interface PublicZkFeed {
  persisted: boolean;
  totalLeaves: number;
  totalSpentNullifiers: number;
  recentClaims: Array<{
    nullifierHash: string;
    kind: number;
    txHash: string;
    blockNumber: number;
  }>;
  recentLeaves: Array<{
    leafIndex: number;
    commitment: string;
    syncedBlock: number;
  }>;
  lastBlock: number;
}

function shortDecimalHash(dec: string): string {
  try {
    const hex = `0x${BigInt(dec).toString(16).padStart(64, '0')}`;
    return `${hex.slice(0, 10)}…${hex.slice(-6)}`;
  } catch {
    return dec.length > 18 ? `${dec.slice(0, 10)}…${dec.slice(-6)}` : dec;
  }
}

export function RewardsView({
  notes,
  launches,
  account,
  onAccountSynced,
  onNotesUpdated,
  onRefreshLaunches,
  onSelectLaunch,
  onNotify,
}: {
  notes: StoredGhostNote[];
  launches: LaunchSnapshot[];
  account: Address | null;
  onAccountSynced: (acc: Address) => void;
  onNotesUpdated: (next: StoredGhostNote[]) => void;
  onRefreshLaunches: () => Promise<void>;
  onSelectLaunch: (launcher: string) => void;
  onNotify: (n: UserNotice) => void;
}) {
  const [subTab, setSubTab] = useState<'traders' | 'creator'>('traders');
  const [zkNotes, setZkNotes] = useState<StoredZkNote[]>([]);
  const [zkLiveMap, setZkLiveMap] = useState<Record<string, ZkNoteLocalState>>({});
  const [globalZkStats, setGlobalZkStats] = useState<{ leafCount: number; latestRoot: bigint }>({
    leafCount: 0,
    latestRoot: 0n,
  });
  const [directMap, setDirectMap] = useState<Record<string, DirectRewardPreview>>({});
  const [loadingRewards, setLoadingRewards] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [provingStep, setProvingStep] = useState<string | null>(null);

  // Public On-Chain ZK Shielded Pool Ledger (D1 persisted, visible to everyone — zero user secrets!)
  const [publicZkFeed, setPublicZkFeed] = useState<PublicZkFeed>({
    persisted: false,
    totalLeaves: 0,
    totalSpentNullifiers: 0,
    recentClaims: [],
    recentLeaves: [],
    lastBlock: 0,
  });

  // Built-in Cloudflare Workers Gasless Relayer status
  const [relayerStatus, setRelayerStatus] = useState<RelayerStatus>({
    enabled: false,
    relayerAddress: null,
    balanceTbnb: '0',
    feeBps: 50,
    maxFeeBps: 100,
  });

  // Groth16 ZK Withdrawal Modal state (Audit CRITICAL-1, CRITICAL-2, CRITICAL-3)
  const [claimNote, setClaimNote] = useState<StoredZkNote | null>(null);
  const [submitMode, setSubmitMode] = useState<'autoRelayer' | 'direct' | 'exportRelayer'>('autoRelayer');
  const [recipientInput, setRecipientInput] = useState('');
  const [boundRelayerInput, setBoundRelayerInput] = useState('');
  const [freshWallet, setFreshWallet] = useState<{ address: Address; privateKey: Hex } | null>(null);
  const [freshBackedUp, setFreshBackedUp] = useState(false);
  const [allowWalletATestOverride, setAllowWalletATestOverride] = useState(false);
  const [chunkMode, setChunkMode] = useState<'50' | '25' | '100'>('50');
  const [relayerBps, setRelayerBps] = useState(50);
  const [copiedFresh, setCopiedFresh] = useState(false);
  const [postClaimReceipt, setPostClaimReceipt] = useState<{
    txHash?: Hex;
    exportedOnly?: boolean;
    relayedBy?: Address;
    recipient: Address;
    proveTimeMs: number;
    changeLeafIndex: number | null;
    freshWallet: { address: Address; privateKey: Hex } | null;
  } | null>(null);

  const importInputRef = useRef<HTMLInputElement | null>(null);
  const liveLaunches = useMemo(() => launches.filter((l) => l.launched), [launches]);

  const refreshRewardsState = useCallback(async () => {
    const saved = loadStoredZkNotes();
    setZkNotes(saved);
    setLoadingRewards(true);
    try {
      // Audit M-02: Fetch ONLY public aggregate pool stats & spent nullifier logs (ZERO per-note RPC queries!)
      const [stats, spentSet, d1ZkRes] = await Promise.all([
        fetchGlobalZkAnonymitySet(),
        fetchSpentZkNullifiers(),
        fetch('/api/history/zk')
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);
      setGlobalZkStats(stats);
      if (d1ZkRes && typeof d1ZkRes === 'object') {
        const d1 = d1ZkRes as {
          persisted?: boolean;
          leaves?: string[];
          spentNullifiers?: string[];
          recentClaims?: PublicZkFeed['recentClaims'];
          recentLeaves?: PublicZkFeed['recentLeaves'];
          lastBlock?: number;
        };
        setPublicZkFeed({
          persisted: Boolean(d1.persisted),
          totalLeaves: Math.max(stats.leafCount, d1.leaves?.length ?? 0),
          totalSpentNullifiers: Math.max(spentSet.size, d1.spentNullifiers?.length ?? 0),
          recentClaims: Array.isArray(d1.recentClaims) ? d1.recentClaims : [],
          recentLeaves: Array.isArray(d1.recentLeaves) ? d1.recentLeaves : [],
          lastBlock: d1.lastBlock ?? 0,
        });
      } else {
        setPublicZkFeed((prev) => ({
          ...prev,
          totalLeaves: stats.leafCount,
          totalSpentNullifiers: spentSet.size,
        }));
      }

      // 1. Direct Trader Rewards across all live coins for connected wallet
      if (account && liveLaunches.length > 0) {
        const entries = await Promise.all(
          liveLaunches.map(async (l) => {
            try {
              const [claimableQuote, rawPendingTokens, guardedTokens, weight] = (await publicClient.readContract({
                address: l.vault,
                abi: VAULT_ABI,
                functionName: 'previewDirectTraderReward',
                args: [account],
              })) as [bigint, bigint, bigint, bigint];
              return [l.launcher.toLowerCase(), { claimableQuote, rawPendingTokens, guardedTokens, weight }] as const;
            } catch {
              return [
                l.launcher.toLowerCase(),
                { claimableQuote: 0n, rawPendingTokens: 0n, guardedTokens: 0n, weight: 0n },
              ] as const;
            }
          })
        );
        setDirectMap(Object.fromEntries(entries));
      } else {
        setDirectMap({});
      }

      // 2. Compute spent status & pure ERC-4626 quote reward preview 100% LOCALLY (Audit M-02!)
      const vaultByAddr = new Map<string, LaunchSnapshot>();
      for (const l of liveLaunches) vaultByAddr.set(l.vault.toLowerCase(), l);

      const localEntries: Array<readonly [string, ZkNoteLocalState]> = saved.map((n) => {
        const domain = computeZkDomain(
          n.chainId,
          n.zkPool,
          n.kind === 'TOKEN' ? n.token : n.vault,
          n.kind === 'TOKEN' ? ZK_KIND_TOKEN : ZK_KIND_REWARD
        );
        const nh = computeNullifierHash(BigInt(n.nullifier), domain).toString();
        const spentOnChain = Boolean(n.spent) || spentSet.has(nh);

        let rewardQuote = 0n;
        if (n.kind === 'REWARD' && !spentOnChain) {
          const match = vaultByAddr.get(n.vault.toLowerCase());
          if (match && match.totalZkRewardShares > 0n && match.zkRewardQuoteBucket > 0n) {
            const shares = BigInt(n.amountWei);
            const eff = shares > match.totalZkRewardShares ? match.totalZkRewardShares : shares;
            rewardQuote = (match.zkRewardQuoteBucket * eff) / match.totalZkRewardShares;
          }
        }
        return [n.id, { spentOnChain, rewardQuote }] as const;
      });
      setZkLiveMap(Object.fromEntries(localEntries));
    } finally {
      setLoadingRewards(false);
    }
  }, [account, liveLaunches]);

  useEffect(() => {
    refreshRewardsState();
  }, [refreshRewardsState]);

  useEffect(() => {
    let active = true;
    fetch('/api/relayer/info')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: RelayerStatus | null) => {
        if (!active || !data) return;
        setRelayerStatus({
          enabled: Boolean(data.enabled && data.relayerAddress),
          relayerAddress: data.relayerAddress ?? null,
          balanceTbnb: data.balanceTbnb ?? '0',
          feeBps: typeof data.feeBps === 'number' ? data.feeBps : 50,
          maxFeeBps: typeof data.maxFeeBps === 'number' ? data.maxFeeBps : 100,
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Audit MEDIUM-5: Multi-tab localStorage synchronization
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onSync = (ev: Event) => {
      if (ev instanceof StorageEvent && ev.key && ev.key !== ZK_NOTES_STORAGE_KEY) return;
      setZkNotes(loadStoredZkNotes());
    };
    window.addEventListener('storage', onSync);
    window.addEventListener(ZK_NOTES_UPDATED_EVENT, onSync);
    return () => {
      window.removeEventListener('storage', onSync);
      window.removeEventListener(ZK_NOTES_UPDATED_EVENT, onSync);
    };
  }, []);

  async function handleClaimDirect(l: LaunchSnapshot) {
    setBusyKey(`direct:${l.launcher}`);
    try {
      const { walletClient, account: activeAcc } = await getConnectedWalletClient();
      onAccountSynced(activeAcc);
      const tx = await safeWriteContract({
        walletClient,
        account: activeAcc,
        address: l.vault,
        abi: VAULT_ABI,
        functionName: 'claimDirectReward',
        args: [activeAcc],
      });
      await waitForConfirmedReceipt(tx);
      onNotify({
        tone: 'success',
        title: `Claimed $${l.symbol} Direct Trader Rewards!`,
        message: `Your 40% fee share + guarded 150M loyalty tokens were delivered to ${shortAddr(activeAcc)}.`,
      });
      await Promise.all([onRefreshLaunches(), refreshRewardsState()]);
    } catch (err) {
      onNotify(toUserNotice(err, `Failed to claim $${l.symbol} rewards`));
    } finally {
      setBusyKey(null);
    }
  }

  function openZkClaimModal(note: StoredZkNote) {
    const noteAmt = BigInt(note.amountWei);
    const useAuto = Boolean(relayerStatus.enabled && relayerStatus.relayerAddress);
    setClaimNote(note);
    setPostClaimReceipt(null);
    setSubmitMode(useAuto ? 'autoRelayer' : 'direct');
    setFreshWallet(null);
    setFreshBackedUp(false);
    setAllowWalletATestOverride(false);
    setRecipientInput('');
    setBoundRelayerInput('');
    setChunkMode(noteAmt >= 2n ? '50' : '100');
    setRelayerBps(useAuto ? relayerStatus.feeBps : 0);
    setCopiedFresh(false);
    setProvingStep(null);
  }

  function handleGenerateFreshRecipient() {
    const w = createFreshStealthWallet();
    setFreshWallet(w);
    setFreshBackedUp(false);
    setRecipientInput(w.address);
    setCopiedFresh(false);
  }

  const computedWithdrawAmount = useMemo(() => {
    if (!claimNote) return 0n;
    const total = BigInt(claimNote.amountWei);
    if (chunkMode === '100' || total < 2n) return total;
    const bps = chunkMode === '50' ? 5000 : 2500;
    if (claimNote.kind === 'TOKEN') {
      return computeAntiFingerprintChunk(total, bps);
    }
    const raw = (total * BigInt(bps)) / 10_000n;
    return raw > 0n && raw < total ? raw : total;
  }, [claimNote, chunkMode]);

  const isSameAsBuyerWalletA = Boolean(
    claimNote?.buyerAddress && account && account.toLowerCase() === claimNote.buyerAddress.toLowerCase()
  );
  const isRecipientSameAsBuyer = Boolean(
    claimNote?.buyerAddress &&
      isAddress(recipientInput.trim()) &&
      recipientInput.trim().toLowerCase() === claimNote.buyerAddress.toLowerCase()
  );

  async function handleExecuteZkClaim() {
    if (!claimNote) return;
    const recipient = recipientInput.trim() as Address;
    if (!isAddress(recipient)) {
      onNotify({
        tone: 'warning',
        title: 'Enter a fresh destination wallet',
        message: 'Paste any fresh BSC address (Wallet B) or click "Generate Fresh Wallet B".',
      });
      return;
    }
    if (freshWallet && !freshBackedUp) {
      onNotify({
        tone: 'warning',
        title: 'Back up Fresh Wallet B first',
        message: 'Download or copy Fresh Wallet B private key and check the confirmation box before withdrawing.',
      });
      return;
    }

    const totalAmt = BigInt(claimNote.amountWei);
    const withdrawAmt = computedWithdrawAmount;
    if (withdrawAmt <= 0n || withdrawAmt > totalAmt) return;

    // Validate relayer binding (Audit H-02: open relayer 0x0 strictly requires 0% fee!)
    let relayerAddr: Address = zeroAddress;
    let effectiveRelayerBps = 0;
    if (submitMode === 'autoRelayer') {
      if (!relayerStatus.enabled || !relayerStatus.relayerAddress) {
        onNotify({
          tone: 'warning',
          title: 'Built-in Gasless Relayer unavailable',
          message: 'Switch to Direct Submit or Export Relayer Proof JSON while the relayer wallet refills.',
        });
        return;
      }
      relayerAddr = relayerStatus.relayerAddress;
      effectiveRelayerBps = relayerStatus.feeBps;
    } else if (submitMode === 'exportRelayer') {
      if (relayerBps > 0) {
        if (!isAddress(boundRelayerInput.trim())) {
          onNotify({
            tone: 'warning',
            title: 'Bound relayer address required',
            message: 'When relayer fee > 0%, enter the exact relayer 0x address to bind inside the Groth16 proof (blocks MEV fee theft).',
          });
          return;
        }
        relayerAddr = boundRelayerInput.trim() as Address;
        effectiveRelayerBps = relayerBps;
      } else if (boundRelayerInput.trim()) {
        if (!isAddress(boundRelayerInput.trim())) return;
        relayerAddr = boundRelayerInput.trim() as Address;
      }
    } else {
      // Direct submit: strictly 0% fee & relayer = 0x0 (zero fee kickback back to msg.sender!)
      relayerAddr = zeroAddress;
      effectiveRelayerBps = 0;
      if (isSameAsBuyerWalletA && !allowWalletATestOverride) {
        onNotify({
          tone: 'warning',
          title: 'Switch away from Buyer Wallet A first',
          message: 'Use "1-Click Gasless Relayer" (recommended!) or switch MetaMask to a fresh wallet so Wallet A never submits the withdrawal.',
        });
        return;
      }
    }

    setBusyKey(`zk:${claimNote.id}`);
    const pendingId = `change:${claimNote.id}:${Date.now()}`;
    try {
      setProvingStep('1/3 Syncing pinned Depth-16 Poseidon Merkle Tree leaves…');
      const leaves = await fetchZkPoolLeaves(claimNote.zkPool);
      if (claimNote.leafIndex >= leaves.length) {
        throw new Error('Merkle tree leaf index not yet indexed on RPC. Wait 3 seconds and retry.');
      }

      setProvingStep('2/3 Generating Groth16 ZK-SNARK proof in browser (~0.7s)…');
      const domain = computeZkDomain(
        claimNote.chainId,
        claimNote.zkPool,
        claimNote.kind === 'TOKEN' ? claimNote.token : claimNote.vault,
        claimNote.kind === 'TOKEN' ? ZK_KIND_TOKEN : ZK_KIND_REWARD
      );

      const proof = await generateShieldedWithdrawProof({
        leaves,
        leafIndex: claimNote.leafIndex,
        secret: BigInt(claimNote.secret),
        nullifier: BigInt(claimNote.nullifier),
        noteAmount: totalAmt,
        domain,
        withdrawAmount: withdrawAmt,
        recipient,
        relayer: relayerAddr,
        relayerFeeBps: effectiveRelayerBps,
      });

      // Audit CRITICAL-2: Write-ahead persist change secrets BEFORE broadcasting OR exporting!
      if (proof.changeAmount > 0n && proof.changeCommitment > 0n) {
        const journalOk = savePendingZkEntries([
          {
            id: pendingId,
            action: 'CHANGE',
            kind: claimNote.kind,
            zkPool: claimNote.zkPool,
            token: claimNote.token,
            vault: claimNote.vault,
            pool: claimNote.pool,
            tokenName: claimNote.tokenName,
            tokenSymbol: claimNote.tokenSymbol,
            quoteSymbol: claimNote.quoteSymbol,
            secret: proof.changeSecret.toString(),
            nullifier: proof.changeNullifier.toString(),
            expectedCommitment: proof.changeCommitment.toString(),
            amountWei: proof.changeAmount.toString(),
            buyerAddress: claimNote.buyerAddress,
            createdAt: Date.now(),
          },
        ]);
        if (!journalOk) {
          downloadZkNotesBackup(
            [
              ...loadStoredZkNotes(),
              {
                ...claimNote,
                id: pendingId,
                leafIndex: 0,
                commitment: proof.changeCommitment.toString(),
                secret: proof.changeSecret.toString(),
                nullifier: proof.changeNullifier.toString(),
                amountWei: proof.changeAmount.toString(),
                isChangeNote: true,
                createdAt: Date.now(),
              },
            ],
            `poodfun-CHANGE-RECOVERY-${claimNote.tokenSymbol.toLowerCase()}.json`
          );
        }
      }

      // MODE B: Export Zero-Secret Groth16 Relayer Calldata JSON (never touches Wallet A!)
      if (submitMode === 'exportRelayer') {
        const payload = {
          version: 'poodfun-groth16-relayer-v3.1',
          chainId: claimNote.chainId,
          targetContract: claimNote.kind === 'TOKEN' ? claimNote.zkPool : claimNote.vault,
          functionName: claimNote.kind === 'TOKEN' ? 'claimShieldedTokens' : 'claimZkReward',
          note: 'Contains ZERO secrets! Safe to hand to any relayer or submit from a separate gas-funded wallet.',
          args: {
            pA: proof.pA.map((x) => x.toString()),
            pB: proof.pB.map((row) => row.map((x) => x.toString())),
            pC: proof.pC.map((x) => x.toString()),
            root: proof.root.toString(),
            nullifierHash: proof.nullifierHash.toString(),
            ...(claimNote.kind === 'TOKEN' ? { token: claimNote.token, withdrawAmount: withdrawAmt.toString() } : { withdrawShares: withdrawAmt.toString() }),
            changeCommitment: proof.changeCommitment.toString(),
            recipient,
            relayer: relayerAddr,
            relayerFeeBps: effectiveRelayerBps,
          },
          proveTimeMs: proof.proveTimeMs,
        };
        downloadRelayerCalldataJson(payload, `poodfun-zk-proof-${claimNote.tokenSymbol.toLowerCase()}.json`);
        setPostClaimReceipt({
          exportedOnly: true,
          recipient,
          proveTimeMs: proof.proveTimeMs,
          changeLeafIndex: null,
          freshWallet,
        });
        onNotify({
          tone: 'success',
          title: `Zero-Secret Groth16 Proof Exported (${proof.proveTimeMs}ms)!`,
          message: `Submit this JSON via your relayer or a separate wallet — Wallet A never interacts on-chain!`,
        });
        return;
      }

      // MODE C: 1-Click Built-in Automatic Gasless Relayer (Zero Wallet A link, Zero MetaMask popup, 0 tBNB needed on Wallet B!)
      if (submitMode === 'autoRelayer') {
        setProvingStep(`3/3 Proof generated in ${proof.proveTimeMs}ms — Built-in Gasless Relayer submitting on-chain…`);
        const relayerPayload =
          claimNote.kind === 'TOKEN'
            ? {
                kind: 'ZK_TOKEN' as const,
                zkPool: claimNote.zkPool,
                pA: proof.pA.map((x) => x.toString()),
                pB: proof.pB.map((row) => row.map((x) => x.toString())),
                pC: proof.pC.map((x) => x.toString()),
                root: proof.root.toString(),
                nullifierHash: proof.nullifierHash.toString(),
                token: claimNote.token,
                withdrawAmount: withdrawAmt.toString(),
                changeCommitment: proof.changeCommitment.toString(),
                recipient,
                relayerFeeBps: effectiveRelayerBps,
              }
            : {
                kind: 'ZK_REWARD' as const,
                vault: claimNote.vault,
                pA: proof.pA.map((x) => x.toString()),
                pB: proof.pB.map((row) => row.map((x) => x.toString())),
                pC: proof.pC.map((x) => x.toString()),
                root: proof.root.toString(),
                nullifierHash: proof.nullifierHash.toString(),
                withdrawShares: withdrawAmt.toString(),
                changeCommitment: proof.changeCommitment.toString(),
                recipient,
                relayerFeeBps: effectiveRelayerBps,
              };

        const relayRes = await fetch('/api/relayer/claim', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(relayerPayload),
        });
        const relayJson = (await relayRes.json()) as {
          ok?: boolean;
          txHash?: Hex;
          relayerAddress?: Address;
          changeLeafIndex?: number | null;
          error?: string;
        };
        if (!relayRes.ok || !relayJson.ok || !relayJson.txHash) {
          throw new Error(relayJson.error || 'Gasless relayer failed to submit proof on-chain.');
        }

        let resolvedChangeIdx: number | null =
          typeof relayJson.changeLeafIndex === 'number' ? relayJson.changeLeafIndex : null;
        if (proof.changeAmount > 0n && proof.changeCommitment > 0n && resolvedChangeIdx === null) {
          const freshLeaves = await fetchZkPoolLeaves(claimNote.zkPool);
          for (let i = freshLeaves.length - 1; i >= 0; i--) {
            if (freshLeaves[i] === proof.changeCommitment) {
              resolvedChangeIdx = i;
              break;
            }
          }
        }

        let changeNote: StoredZkNote | null = null;
        if (proof.changeAmount > 0n && proof.changeCommitment > 0n && resolvedChangeIdx !== null) {
          changeNote = {
            ...claimNote,
            id: `${claimNote.zkPool.toLowerCase()}:${claimNote.kind}:${resolvedChangeIdx}`,
            leafIndex: resolvedChangeIdx,
            commitment: proof.changeCommitment.toString(),
            secret: proof.changeSecret.toString(),
            nullifier: proof.changeNullifier.toString(),
            amountWei: proof.changeAmount.toString(),
            spent: false,
            isChangeNote: true,
            txHash: relayJson.txHash,
            createdAt: Date.now(),
          };
          clearPendingZkEntries([pendingId]);
        }

        const { merged, persisted } = markZkNoteSpentAndAddChange(claimNote.id, changeNote);
        setZkNotes(merged);
        triggerHistorySync({ scope: 'zk', force: true }).catch(() => {});
        if (!persisted && changeNote) {
          downloadZkNotesBackup(merged, `poodfun-zk-BACKUP-${claimNote.tokenSymbol.toLowerCase()}.json`);
        }

        setPostClaimReceipt({
          txHash: relayJson.txHash,
          relayedBy: relayJson.relayerAddress ?? relayerAddr,
          recipient,
          proveTimeMs: proof.proveTimeMs,
          changeLeafIndex: resolvedChangeIdx,
          freshWallet,
        });
        setProvingStep(null);

        onNotify({
          tone: 'success',
          title: `1-Click Gasless ZK Claim Confirmed (${proof.proveTimeMs}ms)!`,
          message: changeNote
            ? `Relayed with zero Wallet A link to ${shortAddr(recipient)} & Change Note saved at Leaf #${changeNote.leafIndex}!`
            : `Relayed with zero Wallet A link to ${shortAddr(recipient)} (0 tBNB gas spent by you!).`,
        });
        await Promise.all([onRefreshLaunches(), refreshRewardsState()]);
        return;
      }

      // MODE A: Direct On-Chain Submission (0% fee, relayer = 0x0)
      setProvingStep(`3/3 Proof generated in ${proof.proveTimeMs}ms — awaiting wallet confirmation…`);
      const { walletClient, account: submitterAcc } = await getConnectedWalletClient();
      onAccountSynced(submitterAcc);

      let txHash: Hex;
      if (claimNote.kind === 'TOKEN') {
        txHash = await safeWriteContract({
          walletClient,
          account: submitterAcc,
          address: claimNote.zkPool,
          abi: ZK_POOL_ABI,
          functionName: 'claimShieldedTokens',
          args: [
            proof.pA,
            proof.pB,
            proof.pC,
            proof.root,
            proof.nullifierHash,
            claimNote.token,
            withdrawAmt,
            proof.changeCommitment,
            recipient,
            zeroAddress,
            0,
          ],
        });
      } else {
        txHash = await safeWriteContract({
          walletClient,
          account: submitterAcc,
          address: claimNote.vault,
          abi: VAULT_ABI,
          functionName: 'claimZkReward',
          args: [
            proof.pA,
            proof.pB,
            proof.pC,
            proof.root,
            proof.nullifierHash,
            withdrawAmt,
            proof.changeCommitment,
            recipient,
            zeroAddress,
            0,
          ],
        });
      }

      const rcpt = await waitForConfirmedReceipt(txHash);

      // Multi-source changeLeafIndex recovery (Audit CRITICAL-2!)
      let changeNote: StoredZkNote | null = null;
      let resolvedChangeIdx: number | null = null;
      if (proof.changeAmount > 0n && proof.changeCommitment > 0n) {
        for (const log of rcpt.logs) {
          try {
            if (log.address.toLowerCase() === claimNote.zkPool.toLowerCase()) {
              const dec = decodeEventLog({ abi: ZK_POOL_ABI, data: log.data, topics: log.topics });
              if (dec.eventName === 'ShieldedLeafInserted' && dec.args.commitment === proof.changeCommitment) {
                resolvedChangeIdx = Number(dec.args.leafIndex);
                break;
              }
              if (dec.eventName === 'ShieldedTokensClaimed' && dec.args.changeCommitment === proof.changeCommitment) {
                resolvedChangeIdx = Number(dec.args.changeLeafIndex);
              }
            } else if (log.address.toLowerCase() === claimNote.vault.toLowerCase()) {
              const dec = decodeEventLog({ abi: VAULT_ABI, data: log.data, topics: log.topics });
              if (dec.eventName === 'ZkRewardClaimed' && dec.args.changeCommitment === proof.changeCommitment) {
                resolvedChangeIdx = Number(dec.args.changeLeafIndex);
              }
            }
          } catch {
            // ignore non-matching logs
          }
        }

        // Fallback #3: Scan updated on-chain Merkle tree leaves directly for exact changeCommitment!
        if (resolvedChangeIdx === null) {
          const freshLeaves = await fetchZkPoolLeaves(claimNote.zkPool);
          for (let i = freshLeaves.length - 1; i >= 0; i--) {
            if (freshLeaves[i] === proof.changeCommitment) {
              resolvedChangeIdx = i;
              break;
            }
          }
        }

        if (resolvedChangeIdx !== null) {
          changeNote = {
            ...claimNote,
            id: `${claimNote.zkPool.toLowerCase()}:${claimNote.kind}:${resolvedChangeIdx}`,
            leafIndex: resolvedChangeIdx,
            commitment: proof.changeCommitment.toString(),
            secret: proof.changeSecret.toString(),
            nullifier: proof.changeNullifier.toString(),
            amountWei: proof.changeAmount.toString(),
            spent: false,
            isChangeNote: true,
            txHash,
            createdAt: Date.now(),
          };
          clearPendingZkEntries([pendingId]);
        }
      }

      const { merged, persisted } = markZkNoteSpentAndAddChange(claimNote.id, changeNote);
      setZkNotes(merged);
      triggerHistorySync({ scope: 'zk', force: true }).catch(() => {});
      if (!persisted && changeNote) {
        downloadZkNotesBackup(merged, `poodfun-zk-BACKUP-${claimNote.tokenSymbol.toLowerCase()}.json`);
      }

      // Audit CRITICAL-3: Keep post-claim receipt screen open until user explicitly dismisses it!
      setPostClaimReceipt({
        txHash,
        recipient,
        proveTimeMs: proof.proveTimeMs,
        changeLeafIndex: resolvedChangeIdx,
        freshWallet,
      });
      setProvingStep(null);

      onNotify({
        tone: 'success',
        title: `Groth16 ZK Withdrawal Confirmed (${proof.proveTimeMs}ms)!`,
        message: changeNote
          ? `Delivered to ${shortAddr(recipient)} & encrypted Change Note saved at Leaf #${changeNote.leafIndex}!`
          : `Full Groth16 withdrawal delivered to ${shortAddr(recipient)}.`,
      });
      await Promise.all([onRefreshLaunches(), refreshRewardsState()]);
    } catch (err) {
      onNotify(toUserNotice(err, 'Groth16 ZK withdrawal failed'));
    } finally {
      setBusyKey(null);
      setProvingStep(null);
    }
  }

  function handleImportBackup(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const json = JSON.parse(String(reader.result || '{}'));
        const arr = Array.isArray(json) ? json : Array.isArray(json.notes) ? json.notes : [];
        const valid = arr.filter(isValidZkNote);
        if (valid.length === 0) {
          onNotify({
            tone: 'warning',
            title: 'No valid ZK notes found',
            message: 'Check that this is a valid Poodfun v3.1 ZK notes backup file (commitments are cryptographically verified on import).',
          });
          return;
        }
        const { merged } = addStoredZkNotes(valid);
        setZkNotes(merged);
        onNotify({ tone: 'success', title: `Imported ${valid.length} Verified ZK Note(s)`, message: 'Checking spent status locally from chain logs.' });
        refreshRewardsState();
      } catch {
        onNotify({ tone: 'error', title: 'Invalid backup JSON', message: 'Could not parse the selected file.' });
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  const activeZkNotesCount = zkNotes.filter((n) => !(zkLiveMap[n.id]?.spentOnChain ?? n.spent)).length;
  const activeDirectCount = Object.values(directMap).filter(
    (d) => d.claimableQuote > 0n || d.guardedTokens > 0n || d.weight > 0n
  ).length;
  const zkPoolAddr = getZkPoolAddress();

  return (
    <div className="space-y-5">
      {/* Sub-Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#27324a] pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSubTab('traders')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-[13px] font-semibold transition-colors ${
              subTab === 'traders'
                ? 'bg-[#52e3be]/16 border border-[#52e3be]/40 text-[#9af4d8]'
                : 'border border-transparent text-[#8391ae] hover:text-[#f7f9ff]'
            }`}
          >
            <Shield className="h-4 w-4" />
            ZK Shielded Claims &amp; Trader Rewards
            {(activeZkNotesCount > 0 || activeDirectCount > 0) && (
              <span className="rounded-full bg-[#52e3be]/20 px-1.5 py-0.5 text-[10px] font-mono-num text-[#9af4d8]">
                {activeZkNotesCount + activeDirectCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('creator')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-[13px] font-semibold transition-colors ${
              subTab === 'creator'
                ? 'bg-[#5cc8f5]/16 border border-[#5cc8f5]/40 text-[#7dd3fc]'
                : 'border border-transparent text-[#8391ae] hover:text-[#f7f9ff]'
            }`}
          >
            <KeyRound className="h-4 w-4" />
            Creator Private Ghost Notes
            {notes.length > 0 && (
              <span className="rounded-full bg-[#5cc8f5]/20 px-1.5 py-0.5 text-[10px] font-mono-num text-[#7dd3fc]">
                {notes.length}
              </span>
            )}
          </button>
        </div>

        <button
          type="button"
          onClick={refreshRewardsState}
          disabled={loadingRewards}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#27324a] bg-[#0b101b] px-3 py-1.5 text-xs font-medium text-[#bcc6dc] hover:border-[#3d4e70] hover:text-[#f7f9ff]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loadingRewards ? 'animate-spin text-[#52e3be]' : ''}`} />
          Refresh
        </button>
      </div>

      {subTab === 'creator' ? (
        <GhostVaultView
          notes={notes}
          launches={launches}
          onAccountSynced={onAccountSynced}
          onNotesUpdated={onNotesUpdated}
          onRefreshLaunches={onRefreshLaunches}
          onNotify={onNotify}
        />
      ) : (
        <div className="space-y-6">
          {/* Groth16 ZK Pool Live Banner */}
          <div className="poodfun-card rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4 border-[#52e3be]/30">
            <div className="space-y-1 max-w-2xl">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-[#52e3be]/12 border border-[#52e3be]/30 px-2.5 py-0.5 text-[11px] font-semibold text-[#9af4d8]">
                <Shield className="h-3.5 w-3.5" />
                Groth16 ZK-SNARK · Depth-16 Poseidon Merkle Tree (65,536 Leaves) · Zero RPC Nullifier Leakage
              </div>
              <h2 className="text-xl font-bold text-[#f7f9ff]">Unlinkable ZK Withdrawals &amp; 40% Trader Rewards</h2>
              <p className="text-xs text-[#94a3b8] leading-relaxed">
                Every <strong className="text-[#f7f9ff]">ZK Private Buy</strong> quantizes tokens into clean whole-token buckets inside the Depth-16 Poseidon Merkle Pool (zero wei fingerprint, zero destination address) and mints pure single-asset ERC-4626 quote-fee reward shares. Spent status is verified 100% locally from public chain logs.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="rounded-xl border border-[#27324a] bg-[#0b101b] px-3.5 py-2 text-right">
                <p className="text-[10px] uppercase tracking-wider text-[#8391ae]">Global Merkle Pool</p>
                <p className="font-mono-num text-base font-bold text-[#52e3be]">
                  {globalZkStats.leafCount}{' '}
                  <span className="text-[11px] font-normal text-[#8391ae]">/ 65,536 leaves</span>
                </p>
              </div>
              {isDeployedAddress(zkPoolAddr) && (
                <a
                  href={`${BSCSCAN_BASE}/address/${zkPoolAddr}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-xl border border-[#27324a] bg-[#0b101b] px-3 py-2 text-xs text-[#7dd3fc] hover:border-[#3d4e70]"
                >
                  ZK Pool <ArrowUpRight className="h-3.5 w-3.5" />
                </a>
              )}
            </div>
          </div>

          {/* SECTION 1: Groth16 ZK Shielded Notes */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#f7f9ff] inline-flex items-center gap-2">
                <Shield className="h-4 w-4 text-[#52e3be]" />
                My Groth16 ZK Shielded Notes ({activeZkNotesCount} active / {zkNotes.length} total)
              </h3>
              <div className="flex items-center gap-2">
                <input
                  ref={importInputRef}
                  type="file"
                  accept=".json"
                  onChange={handleImportBackup}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => importInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#27324a] bg-[#0b101b] px-2.5 py-1.5 text-[11px] font-medium text-[#bcc6dc] hover:border-[#3d4e70] hover:text-[#f7f9ff]"
                >
                  <Upload className="h-3 w-3" /> Import Backup
                </button>
                {zkNotes.length > 0 && (
                  <button
                    type="button"
                    onClick={() => downloadZkNotesBackup(zkNotes)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#52e3be]/30 bg-[#52e3be]/10 px-2.5 py-1.5 text-[11px] font-semibold text-[#9af4d8] hover:bg-[#52e3be]/20"
                  >
                    <Download className="h-3 w-3" /> Export ZK Keys
                  </button>
                )}
              </div>
            </div>

            {/* 3-Pill Ticket Legend so every user immediately understands what each ZK Note card is */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2 rounded-xl border border-[#27324a]/80 bg-[#0b101b]/75 p-2.5 text-[11px]">
              <div className="flex items-start gap-2">
                <span className="mt-0.5 shrink-0 rounded-full bg-[#52e3be]/15 border border-[#52e3be]/30 px-2 py-0.5 text-[9.5px] font-semibold text-[#9af4d8]">
                  ZK Shielded Tokens
                </span>
                <span className="text-[#94a3b8] leading-snug">
                  Tokens you bought privately, locked in the Merkle pool until withdrawn to Fresh Wallet B.
                </span>
              </div>
              <div className="flex items-start gap-2">
                <span className="mt-0.5 shrink-0 rounded-full bg-[#5cc8f5]/15 border border-[#5cc8f5]/30 px-2 py-0.5 text-[9.5px] font-semibold text-[#7dd3fc]">
                  ZK 40% Cashback
                </span>
                <span className="text-[#94a3b8] leading-snug">
                  Instant 40% trading-fee cashback in quote currency (tUSDT/tBNB/Stocks) from your ZK buys.
                </span>
              </div>
              <div className="flex items-start gap-2">
                <span className="mt-0.5 shrink-0 rounded-full bg-[#fbbf24]/15 border border-[#fbbf24]/30 px-2 py-0.5 text-[9.5px] font-semibold text-[#fde68a]">
                  Change Note
                </span>
                <span className="text-[#94a3b8] leading-snug">
                  Encrypted leftover tokens auto-returned to you whenever you withdraw a 25% or 50% round chunk.
                </span>
              </div>
            </div>

            {zkNotes.length === 0 ? (
              <div className="poodfun-card rounded-2xl px-4 py-3.5 border-dashed flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="h-9 w-9 rounded-xl bg-[#52e3be]/12 border border-[#52e3be]/30 flex items-center justify-center shrink-0">
                    <Lock className="h-4 w-4 text-[#52e3be]" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#f7f9ff]">
                      Personal ZK Keys are 100% Client-Side (Zero Server Custody)
                    </p>
                    <p className="text-[11px] text-[#8391ae] leading-snug">
                      Make a <strong className="text-[#9af4d8]">ZK Private (Groth16)</strong> buy in Discover or click{' '}
                      <strong className="text-[#f7f9ff]">Import Backup</strong> to claim your own notes here — browse all{' '}
                      <strong className="text-[#52e3be]">live public on-chain ZK pools &amp; Groth16 proofs</strong> below!
                    </p>
                  </div>
                </div>
                {liveLaunches[0] && (
                  <button
                    type="button"
                    onClick={() => onSelectLaunch(liveLaunches[0].launcher)}
                    className="poodfun-btn-primary h-8 rounded-xl px-3.5 text-[11.5px] font-bold shrink-0"
                  >
                    Try ZK Private Buy
                  </button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {zkNotes.map((note) => {
                  const live = zkLiveMap[note.id];
                  const isSpent = live?.spentOnChain ?? Boolean(note.spent);
                  const isTokenNote = note.kind === 'TOKEN';
                  const launchMatch = liveLaunches.find(
                    (l) => l.token.toLowerCase() === note.token.toLowerCase()
                  );
                  const rewardDisabled = !isTokenNote && (live?.rewardQuote ?? 0n) === 0n;

                  return (
                    <div
                      key={note.id}
                      className={`poodfun-card rounded-2xl p-4 space-y-3 ${
                        isSpent ? 'opacity-55 border-[#27324a]' : 'border-[#52e3be]/30'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <TokenAvatar
                            src={launchMatch?.image}
                            symbol={note.tokenSymbol}
                            accent={launchMatch?.accent || '#52e3be'}
                            sizeClass="h-9 w-9"
                            roundedClass="rounded-xl"
                          />
                          <div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-bold text-[#f7f9ff]">${note.tokenSymbol}</span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  isTokenNote
                                    ? 'bg-[#52e3be]/15 border border-[#52e3be]/30 text-[#9af4d8]'
                                    : 'bg-[#5cc8f5]/15 border border-[#5cc8f5]/30 text-[#7dd3fc]'
                                }`}
                              >
                                {isTokenNote ? 'ZK Shielded Tokens' : 'ZK 40% Quote Cashback'}
                              </span>
                              {note.isChangeNote && (
                                <span className="rounded-full bg-[#fbbf24]/15 border border-[#fbbf24]/30 px-1.5 py-0.5 text-[9.5px] font-semibold text-[#fde68a]">
                                  Change Note
                                </span>
                              )}
                            </div>
                            <p className="font-mono-num text-[10.5px] text-[#8391ae] mt-0.5">
                              Leaf #{note.leafIndex} · Token Set: {launchMatch?.tokenNoteCount ?? '—'} notes
                            </p>
                          </div>
                        </div>

                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            isSpent
                              ? 'bg-[#27324a] text-[#8391ae]'
                              : 'bg-[#48dfa8]/15 border border-[#48dfa8]/35 text-[#48dfa8]'
                          }`}
                        >
                          {isSpent ? 'Nullifier Spent' : 'Unspent (Live)'}
                        </span>
                      </div>

                      {isTokenNote ? (
                        <div className="rounded-xl border border-[#27324a] bg-[#0b101b] p-3 flex items-center justify-between">
                          <div>
                            <p className="text-[10.5px] text-[#8391ae]">Quantized Shielded Tokens</p>
                            <p className="font-mono-num text-base font-bold text-[#f7f9ff]">
                              {fmtTokenWei(BigInt(note.amountWei), 2)}{' '}
                              <span className="text-xs text-[#52e3be]">${note.tokenSymbol}</span>
                            </p>
                          </div>
                          <span className="text-[10.5px] text-[#94a3b8] text-right">
                            Whole-token quantized<br />zero wei fingerprint
                          </span>
                        </div>
                      ) : (
                        <div className="rounded-xl border border-[#27324a] bg-[#0b101b] p-3 flex items-center justify-between">
                          <div>
                            <p className="text-[10.5px] text-[#8391ae]">Live Pure ERC-4626 Quote Reward</p>
                            <p className="font-mono-num text-base font-bold text-[#52e3be]">
                              {fmtTokenWei(live?.rewardQuote ?? 0n, 5)} {note.quoteSymbol}
                            </p>
                          </div>
                          <span className="text-[10.5px] text-[#94a3b8] text-right">
                            Instant quote payout<br />zero epoch throttle
                          </span>
                        </div>
                      )}

                      <button
                        type="button"
                        disabled={isSpent || rewardDisabled || busyKey !== null}
                        onClick={() => openZkClaimModal(note)}
                        className="poodfun-btn-primary w-full h-9 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-40"
                      >
                        <Shield className="h-3.5 w-3.5" />
                        {isSpent
                          ? 'Already Withdrawn'
                          : rewardDisabled
                            ? 'Accruing Fee Revenue…'
                            : isTokenNote
                              ? 'ZK Withdraw to Fresh Wallet B'
                              : 'ZK Claim Quote Rewards to Fresh Wallet B'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* SECTION 1B: PUBLIC ON-CHAIN ZK SHIELDED EXPLORER (Visible to ALL Visitors & Judges — Zero Secrets Exposed!) */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold text-[#f7f9ff] inline-flex items-center gap-2">
                  <Globe className="h-4 w-4 text-[#52e3be]" />
                  Public On-Chain ZK Shielded Explorer (All Markets · Live BSC Testnet)
                </h3>
                <span className="rounded-full bg-[#52e3be]/12 border border-[#52e3be]/30 px-2 py-0.5 text-[10px] font-semibold text-[#9af4d8]">
                  {publicZkFeed.persisted ? 'Cloudflare D1 Live' : 'Live RPC'} · Zero Secrets Exposed
                </span>
              </div>
              {relayerStatus.enabled && relayerStatus.relayerAddress && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#48dfa8]/12 border border-[#48dfa8]/30 px-2.5 py-0.5 font-mono-num text-[10.5px] text-[#48dfa8]">
                  <Zap className="h-3 w-3" />
                  Gasless Relayer Online ({shortAddr(relayerStatus.relayerAddress, 6, 4)} · {relayerStatus.balanceTbnb}{' '}
                  tBNB)
                </span>
              )}
            </div>

            {/* 4 Public Protocol KPI Tiles */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
              <div className="poodfun-card rounded-2xl p-3.5">
                <p className="text-[10px] uppercase tracking-wider text-[#8391ae]">Poseidon Merkle Leaves</p>
                <p className="font-mono-num text-lg font-bold text-[#52e3be] mt-0.5">
                  {Math.max(globalZkStats.leafCount, publicZkFeed.totalLeaves)}{' '}
                  <span className="text-[11px] font-normal text-[#8391ae]">/ 65,536</span>
                </p>
                <p className="text-[10px] text-[#94a3b8]">Depth-16 shielded commitments</p>
              </div>
              <div className="poodfun-card rounded-2xl p-3.5">
                <p className="text-[10px] uppercase tracking-wider text-[#8391ae]">Verified Groth16 Claims</p>
                <p className="font-mono-num text-lg font-bold text-[#7dd3fc] mt-0.5">
                  {publicZkFeed.totalSpentNullifiers}{' '}
                  <span className="text-[11px] font-normal text-[#8391ae]">nullifiers</span>
                </p>
                <p className="text-[10px] text-[#94a3b8]">Zero Wallet A → B link on-chain</p>
              </div>
              <div className="poodfun-card rounded-2xl p-3.5">
                <p className="text-[10px] uppercase tracking-wider text-[#8391ae]">Total ZK Private Buys</p>
                <p className="font-mono-num text-lg font-bold text-[#f7f9ff] mt-0.5">
                  {liveLaunches.reduce((acc, l) => acc + l.zkBuyCount, 0)}{' '}
                  <span className="text-[11px] font-normal text-[#8391ae]">across {liveLaunches.length} coins</span>
                </p>
                <p className="text-[10px] text-[#94a3b8]">Whole-token quantized deposits</p>
              </div>
              <div className="poodfun-card rounded-2xl p-3.5">
                <p className="text-[10px] uppercase tracking-wider text-[#8391ae]">ERC-4626 ZK Cashback Pools</p>
                <p className="font-mono-num text-lg font-bold text-[#48dfa8] mt-0.5">
                  {liveLaunches.filter((l) => l.zkRewardQuoteBucket > 0n).length}{' '}
                  <span className="text-[11px] font-normal text-[#8391ae]">active vaults</span>
                </p>
                <p className="text-[10px] text-[#94a3b8]">Instant 40% quote-fee rewards</p>
              </div>
            </div>

            {/* Public Shielded Pool Balances per Coin */}
            {liveLaunches.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {liveLaunches.map((l) => (
                  <div
                    key={`pubzk:${l.launcher}`}
                    className="poodfun-card rounded-2xl p-3.5 space-y-2.5 border-[#27324a] hover:border-[#52e3be]/35 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onSelectLaunch(l.launcher)}
                        className="flex items-center gap-2 text-left group min-w-0"
                      >
                        <TokenAvatar
                          src={l.image}
                          symbol={l.symbol}
                          accent={l.accent}
                          sizeClass="h-8 w-8"
                          roundedClass="rounded-xl"
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-[#f7f9ff] group-hover:text-[#52e3be] truncate">
                            {l.name} <span className="font-mono-num text-[#8391ae]">(${l.symbol})</span>
                          </p>
                          <p className="text-[10px] text-[#8391ae] inline-flex items-center gap-1">
                            <QuoteLogo symbol={l.quoteInfo.symbol} size={11} />
                            {l.quoteInfo.symbol} · {l.tokenNoteCount} ZK token notes
                          </p>
                        </div>
                      </button>
                      <span className="rounded-full bg-[#52e3be]/12 border border-[#52e3be]/25 px-2 py-0.5 font-mono-num text-[10px] font-semibold text-[#9af4d8] shrink-0">
                        {l.zkBuyCount} ZK Buys
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-[11px]">
                      <div className="rounded-xl border border-[#27324a] bg-[#0b101b] p-2">
                        <p className="text-[9.5px] text-[#8391ae]">Shielded in ZK Pool</p>
                        <p className="font-mono-num font-bold text-[#f7f9ff] truncate">
                          {fmtTokenWei(l.shieldedTokenBalance, 2)} ${l.symbol}
                        </p>
                      </div>
                      <div className="rounded-xl border border-[#27324a] bg-[#0b101b] p-2">
                        <p className="text-[9.5px] text-[#8391ae]">Live ZK Quote Cashback</p>
                        <p className="font-mono-num font-bold text-[#52e3be] truncate">
                          {fmtTokenWei(l.zkRewardQuoteBucket, 4)} {l.quoteInfo.symbol}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-[10px] text-[#8391ae] pt-0.5">
                      <span className="inline-flex items-center gap-1 text-[#94a3b8]">
                        <Lock className="h-3 w-3 text-[#52e3be]" /> Owners private on-chain
                      </span>
                      <button
                        type="button"
                        onClick={() => onSelectLaunch(l.launcher)}
                        className="font-semibold text-[#7dd3fc] hover:text-[#52e3be]"
                      >
                        Buy ZK Private →
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Live Verified Groth16 Nullifier Claims & Recent Poseidon Leaves */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
              {/* Left: Verified Groth16 Claims */}
              <div className="poodfun-card rounded-2xl p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#f7f9ff] inline-flex items-center gap-1.5">
                    <CheckCircle2 className="h-3.5 w-3.5 text-[#48dfa8]" />
                    Verified Groth16 Claims On-Chain ({publicZkFeed.recentClaims.length})
                  </span>
                  <span className="text-[10px] text-[#8391ae]">Nullifier Only · Zero Wallet A Link</span>
                </div>
                {publicZkFeed.recentClaims.length === 0 ? (
                  <p className="text-[11px] text-[#8391ae] py-3 text-center">
                    Syncing Groth16 claim logs from BSC Testnet…
                  </p>
                ) : (
                  <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                    {publicZkFeed.recentClaims.map((c) => (
                      <div
                        key={c.nullifierHash}
                        className="rounded-xl border border-[#27324a] bg-[#0b101b] px-3 py-2 flex items-center justify-between gap-2 text-[11px]"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold ${
                                c.kind === 1
                                  ? 'bg-[#52e3be]/15 text-[#9af4d8]'
                                  : 'bg-[#5cc8f5]/15 text-[#7dd3fc]'
                              }`}
                            >
                              {c.kind === 1 ? 'ZK Token Claim' : 'ZK Quote Cashback'}
                            </span>
                            <span className="font-mono-num text-[10px] text-[#8391ae]">Block #{c.blockNumber}</span>
                          </div>
                          <p className="font-mono-num text-[10.5px] text-[#bcc6dc] truncate mt-0.5">
                            Nullifier: {shortDecimalHash(c.nullifierHash)}
                          </p>
                        </div>
                        <a
                          href={`${BSCSCAN_BASE}/tx/${c.txHash}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg border border-[#27324a] bg-[#101828] px-2 py-1 text-[10px] font-semibold text-[#7dd3fc] hover:border-[#5cc8f5]/50 shrink-0"
                        >
                          BscScan <ArrowUpRight className="h-3 w-3" />
                        </a>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Right: Recent Poseidon Merkle Leaf Commitments */}
              <div className="poodfun-card rounded-2xl p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#f7f9ff] inline-flex items-center gap-1.5">
                    <Shield className="h-3.5 w-3.5 text-[#52e3be]" />
                    Recent Poseidon Merkle Leaves ({publicZkFeed.recentLeaves.length} latest)
                  </span>
                  <span className="text-[10px] text-[#8391ae]">Encrypted Commitments</span>
                </div>
                {publicZkFeed.recentLeaves.length === 0 ? (
                  <p className="text-[11px] text-[#8391ae] py-3 text-center">
                    Syncing Poseidon Merkle tree leaves…
                  </p>
                ) : (
                  <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                    {publicZkFeed.recentLeaves.map((lf) => (
                      <div
                        key={lf.leafIndex}
                        className="rounded-xl border border-[#27324a] bg-[#0b101b] px-3 py-2 flex items-center justify-between gap-2 text-[11px]"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="rounded-md bg-[#52e3be]/12 border border-[#52e3be]/30 px-1.5 py-0.5 font-mono-num text-[10px] font-bold text-[#9af4d8] shrink-0">
                            Leaf #{lf.leafIndex}
                          </span>
                          <span className="font-mono-num text-[10.5px] text-[#bcc6dc] truncate">
                            {shortDecimalHash(lf.commitment)}
                          </span>
                        </div>
                        <span className="text-[9.5px] text-[#8391ae] shrink-0 inline-flex items-center gap-1">
                          <Lock className="h-2.5 w-2.5 text-[#52e3be]" /> Shielded
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* SECTION 2: Direct 1-Click Trader Rewards (Standard Buyers: 40% Quote + 150M Loyalty Tokens) */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#f7f9ff] inline-flex items-center gap-2">
                <Gift className="h-4 w-4 text-[#5cc8f5]" />
                Direct Trader Loyalty Rewards (Standard Mode · 40% Quote + 150M Guarded Tokens)
              </h3>
              <span className="text-[11px] text-[#8391ae]">
                {account ? `Connected: ${shortAddr(account)}` : 'Connect wallet to view direct rewards'}
              </span>
            </div>

            {liveLaunches.length === 0 ? (
              <div className="poodfun-card rounded-2xl p-6 text-center text-xs text-[#8391ae]">
                No live coins launched yet.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {liveLaunches.map((l) => {
                  const pos = directMap[l.launcher.toLowerCase()];
                  const hasClaimable = Boolean(pos && (pos.claimableQuote > 0n || pos.guardedTokens > 0n));
                  const busy = busyKey === `direct:${l.launcher}`;

                  return (
                    <div key={l.launcher} className="poodfun-card rounded-2xl p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onSelectLaunch(l.launcher)}
                          className="flex items-center gap-2.5 text-left group"
                        >
                          <TokenAvatar
                            src={l.image}
                            symbol={l.symbol}
                            accent={l.accent}
                            sizeClass="h-9 w-9"
                            roundedClass="rounded-xl"
                          />
                          <div>
                            <p className="text-sm font-bold text-[#f7f9ff] group-hover:text-[#52e3be] transition-colors">
                              {l.name} <span className="font-mono-num text-[#8391ae]">(${l.symbol})</span>
                            </p>
                            <p className="text-[11px] text-[#8391ae] inline-flex items-center gap-1">
                              <QuoteLogo symbol={l.quoteInfo.symbol} size={13} />
                              Pool Trader Fees: {fmtTokenWei(l.traderRevenueAccrued, 4)} {l.quoteInfo.symbol}
                            </p>
                          </div>
                        </button>
                        <span className="font-mono-num text-[11px] text-[#52e3be]">{l.zkBuyCount} ZK Buys</span>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div className="rounded-xl border border-[#27324a] bg-[#0b101b] p-2.5">
                          <p className="text-[10px] text-[#8391ae]">Your 40% Fee Share</p>
                          <p className="font-mono-num text-sm font-bold text-[#52e3be]">
                            {fmtTokenWei(pos?.claimableQuote ?? 0n, 5)} {l.quoteInfo.symbol}
                          </p>
                        </div>
                        <div className="rounded-xl border border-[#27324a] bg-[#0b101b] p-2.5">
                          <p className="text-[10px] text-[#8391ae]">Guarded 150M Tokens</p>
                          <p className="font-mono-num text-sm font-bold text-[#7dd3fc]">
                            {fmtTokenWei(pos?.guardedTokens ?? 0n, 2)} ${l.symbol}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={!hasClaimable || busy}
                          onClick={() => handleClaimDirect(l)}
                          className="flex-1 h-9 rounded-xl border border-[#52e3be]/35 bg-[#52e3be]/12 text-xs font-semibold text-[#9af4d8] hover:bg-[#52e3be]/20 disabled:opacity-40 inline-flex items-center justify-center gap-1.5"
                        >
                          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                          {busy ? 'Claiming…' : hasClaimable ? '1-Click Claim Direct Rewards' : 'Buy Standard to Earn 150M'}
                        </button>
                        <button
                          type="button"
                          onClick={() => onSelectLaunch(l.launcher)}
                          className="h-9 rounded-xl border border-[#27324a] bg-[#0b101b] px-3 text-xs font-medium text-[#bcc6dc] hover:text-[#f7f9ff]"
                        >
                          Trade
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* GROTH16 ZK-SNARK UNLINKABLE WITHDRAWAL MODAL (Audit-Hardened) */}
      {claimNote && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-lg rounded-2xl border border-[#52e3be]/40 bg-[#0e1422] p-5 space-y-4 shadow-2xl my-auto">
            {postClaimReceipt ? (
              <div className="space-y-4">
                <div className="flex items-center gap-2 text-[#48dfa8]">
                  <CheckCircle2 className="h-5 w-5" />
                  <h3 className="text-base font-bold text-[#f7f9ff]">
                    {postClaimReceipt.exportedOnly
                      ? `Zero-Secret Groth16 Proof Exported (${postClaimReceipt.proveTimeMs}ms)`
                      : `Groth16 Withdrawal Confirmed (${postClaimReceipt.proveTimeMs}ms)`}
                  </h3>
                </div>
                <div className="rounded-xl border border-[#27324a] bg-[#0b101b] p-3.5 space-y-2 text-xs">
                  {postClaimReceipt.relayedBy && (
                    <div className="flex justify-between">
                      <span className="text-[#8391ae]">Gasless Relayer (Zero Wallet A Link)</span>
                      <span className="font-mono-num text-[#48dfa8]">{shortAddr(postClaimReceipt.relayedBy, 6, 4)}</span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span className="text-[#8391ae]">Destination Wallet B</span>
                    <span className="font-mono-num text-[#f7f9ff]">{shortAddr(postClaimReceipt.recipient, 8, 6)}</span>
                  </div>
                  {postClaimReceipt.changeLeafIndex !== null && (
                    <div className="flex justify-between">
                      <span className="text-[#8391ae]">New Encrypted Change Note</span>
                      <span className="font-mono-num text-[#52e3be]">Leaf #{postClaimReceipt.changeLeafIndex} (Saved)</span>
                    </div>
                  )}
                  {postClaimReceipt.txHash && (
                    <a
                      href={`${BSCSCAN_BASE}/tx/${postClaimReceipt.txHash}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[#7dd3fc] hover:underline pt-1"
                    >
                      Verify Groth16 Proof Tx on BscScan <ArrowUpRight className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
                {postClaimReceipt.freshWallet && (
                  <div className="rounded-xl border border-[#fbbf24]/40 bg-[#fbbf24]/10 p-3 space-y-2 text-xs">
                    <p className="font-semibold text-[#fde68a]">Fresh Wallet B Key Reminder</p>
                    <button
                      type="button"
                      onClick={() => downloadFreshWalletJson(postClaimReceipt.freshWallet!)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#fbbf24] text-[#1c1404] px-3 py-1.5 font-bold"
                    >
                      <Download className="h-3.5 w-3.5" /> Download Wallet B Key (.json)
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setPostClaimReceipt(null);
                    setClaimNote(null);
                  }}
                  className="poodfun-btn-primary w-full h-10 rounded-xl text-xs font-bold"
                >
                  Done &amp; Close
                </button>
              </div>
            ) : (
              <>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="inline-flex items-center gap-1.5 rounded-full bg-[#52e3be]/14 border border-[#52e3be]/30 px-2.5 py-0.5 text-[10.5px] font-semibold text-[#9af4d8] mb-1">
                      <Shield className="h-3 w-3" /> Groth16 Depth-16 Proof · Zero leafIndex Link
                    </div>
                    <h3 className="text-base font-bold text-[#f7f9ff]">
                      {claimNote.kind === 'TOKEN'
                        ? `ZK Withdraw $${claimNote.tokenSymbol} to Fresh Wallet B`
                        : `ZK Claim $${claimNote.tokenSymbol} Quote Cashback`}
                    </h3>
                  </div>
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => setClaimNote(null)}
                    className="rounded-lg border border-[#27324a] px-2.5 py-1 text-xs text-[#8391ae] hover:text-[#f7f9ff]"
                  >
                    Close
                  </button>
                </div>

                {/* Submission Mode Switch: 1-Click Gasless Relayer (Default!) vs Direct Submit vs Export JSON */}
                <div className="grid grid-cols-3 gap-1 rounded-xl border border-[#27324a] bg-[#0b101b] p-1">
                  <button
                    type="button"
                    disabled={!relayerStatus.enabled}
                    onClick={() => {
                      setSubmitMode('autoRelayer');
                      setRelayerBps(relayerStatus.feeBps);
                    }}
                    className={`rounded-lg py-1.5 px-1.5 text-[10.5px] font-semibold transition-colors disabled:opacity-40 inline-flex items-center justify-center gap-1 ${
                      submitMode === 'autoRelayer'
                        ? 'bg-[#52e3be]/20 text-[#9af4d8] border border-[#52e3be]/50'
                        : 'text-[#8391ae] hover:text-[#f7f9ff]'
                    }`}
                  >
                    <Zap className="h-3 w-3 shrink-0" />
                    <span>Gasless ({(relayerStatus.feeBps / 100).toFixed(1)}%)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSubmitMode('direct');
                      setRelayerBps(0);
                    }}
                    className={`rounded-lg py-1.5 px-1.5 text-[10.5px] font-semibold transition-colors ${
                      submitMode === 'direct'
                        ? 'bg-[#5cc8f5]/18 text-[#7dd3fc] border border-[#5cc8f5]/40'
                        : 'text-[#8391ae] hover:text-[#f7f9ff]'
                    }`}
                  >
                    Direct (0% Fee)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSubmitMode('exportRelayer');
                      setRelayerBps(50);
                    }}
                    className={`rounded-lg py-1.5 px-1.5 text-[10.5px] font-semibold transition-colors ${
                      submitMode === 'exportRelayer'
                        ? 'bg-[#5cc8f5]/18 text-[#7dd3fc] border border-[#5cc8f5]/40'
                        : 'text-[#8391ae] hover:text-[#f7f9ff]'
                    }`}
                  >
                    Export JSON
                  </button>
                </div>

                {/* Built-in Automatic Gasless Relayer Banner */}
                {submitMode === 'autoRelayer' && relayerStatus.enabled && relayerStatus.relayerAddress && (
                  <div className="rounded-xl border border-[#52e3be]/35 bg-[#52e3be]/10 p-3 space-y-1 text-[11px]">
                    <div className="flex items-center justify-between gap-2 text-[#9af4d8]">
                      <span className="font-bold inline-flex items-center gap-1.5">
                        <Zap className="h-3.5 w-3.5 text-[#52e3be]" />
                        1-Click Built-in Gasless Relayer Online
                      </span>
                      <span className="font-mono-num text-[10px] text-[#52e3be]">
                        {shortAddr(relayerStatus.relayerAddress, 6, 4)} · {relayerStatus.balanceTbnb} tBNB
                      </span>
                    </div>
                    <p className="text-[#bcc6dc] leading-snug">
                      <strong className="text-[#f7f9ff]">Zero MetaMask popup · Zero Wallet A link on BscScan · 0 tBNB needed on Wallet B.</strong>{' '}
                      Your Groth16 proof is generated 100% locally in your browser — zero secrets are ever sent to the server.
                    </p>
                    {isRecipientSameAsBuyer && (
                      <p className="text-[#fde68a] pt-1 font-medium">
                        Tip: Destination matches Buyer Wallet A — click &quot;Generate Fresh Wallet B&quot; below for full unlinkability.
                      </p>
                    )}
                  </div>
                )}

                {/* RED Privacy Guard Banner if connected wallet is still Buyer Wallet A in Direct Submit mode */}
                {submitMode === 'direct' && (isSameAsBuyerWalletA || isRecipientSameAsBuyer) && (
                  <div className="rounded-xl border border-[#fb7185]/45 bg-[#fb7185]/12 p-3 space-y-2 text-[11px]">
                    <div className="flex items-start gap-2 text-[#fda4af]">
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold">Privacy Warning: Connected MetaMask is Buyer Wallet A!</p>
                        <p className="text-[#fecdd3]/90 leading-snug mt-0.5">
                          For true unlinkability on BscScan, use{' '}
                          <strong>1-Click Gasless Relayer</strong> above (zero Wallet A link &amp; zero gas!) or switch MetaMask to a separate gas-funded wallet.
                        </p>
                      </div>
                    </div>
                    {isSameAsBuyerWalletA && (
                      <label className="flex items-center gap-2 text-[10.5px] text-[#fecdd3] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={allowWalletATestOverride}
                          onChange={(e) => setAllowWalletATestOverride(e.target.checked)}
                          className="rounded border-[#fb7185]"
                        />
                        I understand — submit from Wallet A anyway (testnet demo only)
                      </label>
                    )}
                  </div>
                )}

                {/* Step 1: Anti-Fingerprint Chunk Selector */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-[#bcc6dc]">1. Anti-Fingerprint Withdrawal Amount</span>
                    <span className="font-mono-num text-[#52e3be]">
                      {claimNote.kind === 'TOKEN'
                        ? `${fmtTokenWei(computedWithdrawAmount, 2)} / ${fmtTokenWei(BigInt(claimNote.amountWei), 2)} $${claimNote.tokenSymbol}`
                        : `${chunkMode}% of ZK Reward Shares`}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        ['50', '50% Round Chunk', 'Best Privacy'],
                        ['25', '25% Round Chunk', 'Split x4'],
                        ['100', '100% Full Claim', 'No Change'],
                      ] as const
                    ).map(([mode, lbl, sub]) => {
                      const disabledChunk = mode !== '100' && BigInt(claimNote.amountWei) < 2n;
                      return (
                        <button
                          key={mode}
                          type="button"
                          disabled={disabledChunk}
                          onClick={() => setChunkMode(mode)}
                          className={`rounded-xl border p-2 text-left transition-colors disabled:opacity-40 ${
                            chunkMode === mode
                              ? 'border-[#52e3be]/60 bg-[#52e3be]/14 text-[#f7f9ff]'
                              : 'border-[#27324a] bg-[#0b101b] text-[#8391ae] hover:border-[#3d4e70]'
                          }`}
                        >
                          <p className="text-[11px] font-semibold">{lbl}</p>
                          <p className="text-[10px] text-[#9af4d8]/80">{sub}</p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Step 2: Destination Fresh Wallet B */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[11px] font-semibold text-[#bcc6dc]">2. Destination Fresh Wallet B</label>
                    <button
                      type="button"
                      onClick={handleGenerateFreshRecipient}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#52e3be]/15 border border-[#52e3be]/35 px-2 py-1 text-[10.5px] font-semibold text-[#9af4d8] hover:bg-[#52e3be]/25"
                    >
                      <Wallet className="h-3 w-3" /> Generate Fresh Wallet B
                    </button>
                  </div>
                  <input
                    type="text"
                    value={recipientInput}
                    onChange={(e) => {
                      setRecipientInput(e.target.value);
                      setFreshWallet(null);
                      setFreshBackedUp(false);
                    }}
                    placeholder="0x... (paste any fresh unlinked BSC wallet)"
                    className="w-full rounded-xl border border-[#27324a] bg-[#0b101b] px-3 py-2 font-mono-num text-xs text-[#f7f9ff] placeholder:text-[#475569] focus:border-[#52e3be] focus:outline-none"
                  />
                  {freshWallet && (
                    <div className="rounded-xl border border-[#fbbf24]/40 bg-[#fbbf24]/10 p-3 space-y-2 text-[10.5px]">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-semibold text-[#fde68a]">Back up Fresh Wallet B Key BEFORE withdrawing!</p>
                        <button
                          type="button"
                          onClick={() => {
                            downloadFreshWalletJson(freshWallet);
                            setFreshBackedUp(true);
                          }}
                          className="inline-flex items-center gap-1 rounded bg-[#fbbf24] text-[#1c1404] px-2 py-1 text-[10px] font-bold shrink-0"
                        >
                          <Download className="h-3 w-3" /> Download JSON
                        </button>
                      </div>
                      <div className="flex items-center justify-between gap-2 rounded-lg bg-[#0b101b] px-2.5 py-1.5 font-mono-num text-[#f7f9ff]">
                        <span className="truncate">{freshWallet.privateKey}</span>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(freshWallet.privateKey).catch(() => {});
                            setCopiedFresh(true);
                          }}
                          className="inline-flex items-center gap-1 rounded border border-[#fbbf24]/40 px-2 py-0.5 text-[10px] font-semibold text-[#fde68a] shrink-0"
                        >
                          {copiedFresh ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                          {copiedFresh ? 'Copied' : 'Copy PK'}
                        </button>
                      </div>
                      <label className="flex items-center gap-2 text-[#fde68a] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={freshBackedUp}
                          onChange={(e) => setFreshBackedUp(e.target.checked)}
                        />
                        I have securely backed up Fresh Wallet B&apos;s private key
                      </label>
                    </div>
                  )}
                </div>

                {/* Step 3: Bound Relayer Config (only in Export Relayer Proof mode) */}
                {submitMode === 'exportRelayer' && (
                  <div className="space-y-2 rounded-xl border border-[#5cc8f5]/25 bg-[#5cc8f5]/[0.05] p-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-[#bcc6dc] font-semibold">3. Bound Gasless Relayer Fee (ZK-Enforced)</span>
                      <div className="flex items-center gap-1">
                        {[
                          [0, '0%'],
                          [50, '0.5%'],
                          [100, '1.0%'],
                        ].map(([bps, lbl]) => (
                          <button
                            key={bps}
                            type="button"
                            onClick={() => setRelayerBps(bps as number)}
                            className={`h-7 rounded-md border px-2 text-[11px] font-semibold ${
                              relayerBps === bps
                                ? 'border-[#5cc8f5]/60 bg-[#5cc8f5]/20 text-[#7dd3fc]'
                                : 'border-[#27324a] bg-[#0b101b] text-[#8391ae]'
                            }`}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      type="text"
                      value={boundRelayerInput}
                      onChange={(e) => setBoundRelayerInput(e.target.value)}
                      placeholder={relayerBps > 0 ? '0x... (required relayer address for fee > 0%)' : '0x... (optional bound relayer, or blank for 0x0)'}
                      className="w-full rounded-xl border border-[#27324a] bg-[#0b101b] px-3 py-1.5 font-mono-num text-[11.5px] text-[#f7f9ff] placeholder:text-[#475569] focus:border-[#5cc8f5] focus:outline-none"
                    />
                  </div>
                )}

                {provingStep && (
                  <div className="rounded-xl border border-[#5cc8f5]/35 bg-[#5cc8f5]/10 px-3 py-2 text-[11.5px] text-[#7dd3fc] flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                    <span>{provingStep}</span>
                  </div>
                )}

                <button
                  type="button"
                  disabled={
                    busyKey !== null ||
                    !isAddress(recipientInput.trim()) ||
                    Boolean(freshWallet && !freshBackedUp) ||
                    (submitMode === 'autoRelayer' && !relayerStatus.enabled) ||
                    (submitMode === 'direct' && isSameAsBuyerWalletA && !allowWalletATestOverride) ||
                    (submitMode === 'exportRelayer' && relayerBps > 0 && !isAddress(boundRelayerInput.trim()))
                  }
                  onClick={handleExecuteZkClaim}
                  className="poodfun-btn-primary w-full h-11 rounded-xl text-[13px] font-bold inline-flex items-center justify-center gap-2 disabled:opacity-40"
                >
                  {busyKey !== null ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : submitMode === 'autoRelayer' ? (
                    <Zap className="h-4 w-4" />
                  ) : (
                    <Shield className="h-4 w-4" />
                  )}
                  {busyKey !== null
                    ? submitMode === 'autoRelayer'
                      ? 'Proving & Relaying Gaslessly…'
                      : 'Generating Depth-16 Groth16 Proof…'
                    : submitMode === 'autoRelayer'
                      ? `1-Click Gasless ZK Claim (${(relayerStatus.feeBps / 100).toFixed(1)}% Fee · Zero Gas)`
                      : submitMode === 'exportRelayer'
                        ? 'Generate & Export Zero-Secret Relayer Proof JSON'
                        : 'Generate Groth16 Proof & Withdraw (0% Fee)'}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
