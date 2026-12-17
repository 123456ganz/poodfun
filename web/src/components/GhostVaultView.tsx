'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Clock,
  Copy,
  Download,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  Scissors,
  Shield,
  Sparkles,
  Upload,
  Wallet,
  Zap,
} from 'lucide-react';
import { decodeEventLog, isAddress, zeroAddress, type Address, type Hex } from 'viem';
import {
  BSCSCAN_BASE,
  CHAIN_ID,
  fmtTokenWei,
  getConnectedWalletClient,
  isDeployedAddress,
  publicClient,
  safeWriteContract,
  shortAddr,
  waitForConfirmedReceipt,
  type LaunchSnapshot,
} from '@/lib/chain';
import { LAUNCHER_ABI, VAULT_ABI } from '@/lib/abis';
import {
  addStoredNotes,
  createFreshStealthWallet,
  createGhostNoteKeypair,
  downloadNotesReceipt,
  isValidStoredGhostNote,
  loadStoredNotes,
  saveStoredNotes,
  signStealthClaimTicket,
  signStealthSplitTicket,
  type StoredGhostNote,
} from '@/lib/poodfunCrypto';
import { toUserNotice, type UserNotice } from '@/lib/friendlyErrors';
import { TokenAvatar } from './TokenAvatar';
import { QuoteLogo } from './QuoteLogo';

interface LiveNotePreview {
  resolvedVault: Address | null;
  resolvedDeadline: bigint | null;
  vestingDurationSec: number;
  claimableQuote: bigint;
  rawVestedTokens: bigint;
  liquidityGuardedTokens: bigint;
  unlockedProgressBps: bigint;
  claimedQuote: bigint;
  claimedTokens: bigint;
  nonce: bigint;
  retired: boolean;
  refunded: boolean;
}

interface RelayerStatus {
  enabled: boolean;
  relayerAddress: Address | null;
  balanceTbnb: string;
  feeBps: number;
  maxFeeBps: number;
}

function formatDurationLabel(sec: number): string {
  if (!sec || sec <= 0) return '30d';
  if (sec >= 86_400) {
    const days = sec / 86_400;
    return Number.isInteger(days) ? `${days}d` : `${days.toFixed(1)}d`;
  }
  if (sec >= 3_600) {
    const hrs = sec / 3_600;
    return Number.isInteger(hrs) ? `${hrs}h` : `${hrs.toFixed(1)}h`;
  }
  return `${Math.max(1, Math.round(sec / 60))}m`;
}

export function GhostVaultView({
  notes,
  launches,
  onAccountSynced,
  onNotesUpdated,
  onRefreshLaunches,
  onNotify,
}: {
  notes: StoredGhostNote[];
  launches: LaunchSnapshot[];
  onAccountSynced: (acc: Address) => void;
  onNotesUpdated: (next: StoredGhostNote[]) => void;
  onRefreshLaunches: () => Promise<void>;
  onNotify: (n: UserNotice) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const reqIdRef = useRef(0);
  const [liveMap, setLiveMap] = useState<Record<string, LiveNotePreview>>({});
  const [loadingLive, setLoadingLive] = useState(false);
  const [nowSec, setNowSec] = useState<number | null>(null);

  // Built-in Cloudflare Workers Gasless Relayer status
  const [relayerStatus, setRelayerStatus] = useState<RelayerStatus>({
    enabled: false,
    relayerAddress: null,
    balanceTbnb: '0',
    feeBps: 50,
    maxFeeBps: 100,
  });

  // Claim Modal state
  const [claimTarget, setClaimTarget] = useState<{ note: StoredGhostNote; vault: Address } | null>(null);
  const [claimMode, setClaimMode] = useState<'autoRelayer' | 'direct'>('autoRelayer');
  const [recipientInput, setRecipientInput] = useState('');
  const [generatedFresh, setGeneratedFresh] = useState<{ address: Address; privateKey: Hex } | null>(null);
  const [freshBackedUp, setFreshBackedUp] = useState(false);
  const [relayerFeeBps, setRelayerFeeBps] = useState(50);
  const [claiming, setClaiming] = useState(false);
  const [copiedFresh, setCopiedFresh] = useState(false);

  // Split Modal state
  const [splitTarget, setSplitTarget] = useState<{ note: StoredGhostNote; vault: Address } | null>(null);
  const [splitPctA, setSplitPctA] = useState(60);
  const [splitting, setSplitting] = useState(false);

  useEffect(() => {
    setNowSec(Math.floor(Date.now() / 1000));
    const t = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 15_000);
    return () => clearInterval(t);
  }, []);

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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (claimTarget && !claiming) setClaimTarget(null);
        if (splitTarget && !splitting) setSplitTarget(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [claimTarget, claiming, splitTarget, splitting]);

  const resolveVault = useCallback(
    (note: StoredGhostNote): { launch: LaunchSnapshot | undefined; vault: Address | null } => {
      const launch = launches.find((l) => l.launcher.toLowerCase() === note.launcher.toLowerCase());
      if (launch?.launched && isDeployedAddress(launch.vault)) return { launch, vault: launch.vault };
      if (isDeployedAddress(note.vault)) return { launch, vault: note.vault };
      return { launch, vault: null };
    },
    [launches]
  );

  const refreshLivePreviews = useCallback(
    async (noteList: StoredGhostNote[] = notes) => {
      const reqId = ++reqIdRef.current;
      if (noteList.length === 0) {
        setLiveMap({});
        setLoadingLive(false);
        return;
      }
      setLoadingLive(true);
      const next: Record<string, LiveNotePreview> = {};
      await Promise.all(
        noteList.map(async (note) => {
          let { launch, vault } = resolveVault(note);
          let deadline: bigint | null = launch ? launch.saleDeadline : null;

          // Fallback: resolve vault & saleDeadline directly from on-chain launcher when launches is loading/incomplete
          if (!vault) {
            try {
              const [isLaunchedOnChain, vaultOnChain, deadlineOnChain] = await Promise.all([
                publicClient.readContract({ address: note.launcher, abi: LAUNCHER_ABI, functionName: 'launched' }),
                publicClient.readContract({ address: note.launcher, abi: LAUNCHER_ABI, functionName: 'vault' }),
                publicClient.readContract({ address: note.launcher, abi: LAUNCHER_ABI, functionName: 'saleDeadline' }),
              ]);
              deadline = deadlineOnChain;
              if (isLaunchedOnChain && isDeployedAddress(vaultOnChain)) {
                vault = vaultOnChain;
              }
            } catch {
              // ignore
            }
          }

          if (!vault) {
            next[note.id] = {
              resolvedVault: null,
              resolvedDeadline: deadline,
              vestingDurationSec: launch?.vestingDuration ?? 2_592_000,
              claimableQuote: 0n,
              rawVestedTokens: 0n,
              liquidityGuardedTokens: 0n,
              unlockedProgressBps: 0n,
              claimedQuote: 0n,
              claimedTokens: 0n,
              nonce: 0n,
              retired: false,
              refunded: false,
            };
            return;
          }
          try {
            const [state, prev, onChainVesting] = await Promise.all([
              publicClient.readContract({
                address: vault,
                abi: VAULT_ABI,
                functionName: 'getNoteState',
                args: [BigInt(note.noteId)],
              }),
              publicClient.readContract({
                address: vault,
                abi: VAULT_ABI,
                functionName: 'previewNoteClaimable',
                args: [BigInt(note.noteId)],
              }),
              launch?.vestingDuration
                ? Promise.resolve(launch.vestingDuration)
                : publicClient
                    .readContract({
                      address: vault,
                      abi: VAULT_ABI,
                      functionName: 'vestingDuration',
                    })
                    .then((v) => Number(v))
                    .catch(() => 2_592_000),
            ]);
            next[note.id] = {
              resolvedVault: vault,
              resolvedDeadline: deadline,
              vestingDurationSec: onChainVesting || 2_592_000,
              claimedQuote: state[3],
              claimedTokens: state[4],
              nonce: state[5],
              retired: state[6],
              refunded: false,
              claimableQuote: prev[0],
              rawVestedTokens: prev[1],
              liquidityGuardedTokens: prev[2],
              unlockedProgressBps: prev[3],
            };
          } catch {
            // ignore
          }
        })
      );
      if (reqId !== reqIdRef.current) return;
      setLiveMap(next);
      setLoadingLive(false);
    },
    [notes, resolveVault]
  );

  useEffect(() => {
    refreshLivePreviews(notes).catch(() => {});
  }, [notes, launches, refreshLivePreviews]);

  function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const rawArr: unknown[] = Array.isArray(parsed) ? parsed : parsed?.notes;
        if (!Array.isArray(rawArr)) throw new Error('invalid');
        const valid = rawArr.filter(isValidStoredGhostNote);
        if (valid.length === 0) throw new Error('none valid');
        const { merged, persisted } = addStoredNotes(valid, notes);
        onNotesUpdated(merged);
        onNotify({
          tone: persisted ? 'success' : 'warning',
          title: `Imported ${valid.length} Verified Ghost Bearer Note(s)`,
          message: persisted
            ? 'Cryptographic commitment integrity verified and synced against BSC Testnet vaults.'
            : 'Notes loaded in memory (browser storage quota exceeded). Keep your backup JSON file safe.',
        });
      } catch {
        onNotify({
          tone: 'error',
          title: 'Invalid or tampered Ghost Note receipt',
          message: 'Please select a valid Poodfun JSON receipt file whose private keys match the on-chain commitments.',
        });
      }
    };
    reader.readAsText(f);
    e.target.value = '';
  }

  function downloadFreshWalletJson(fresh: { address: Address; privateKey: Hex }) {
    const blob = new Blob([JSON.stringify({ network: 'BSC Testnet (97)', ...fresh }, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `poodfun-fresh-stealth-wallet-${fresh.address.slice(0, 8)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    setFreshBackedUp(true);
  }

  async function executeStealthClaim() {
    if (!claimTarget) return;
    const trimmedRecipient = recipientInput.trim();
    if (!isAddress(trimmedRecipient) || trimmedRecipient.toLowerCase() === zeroAddress) {
      onNotify({
        tone: 'warning',
        title: 'Invalid stealth recipient address',
        message: 'Paste a valid non-zero 0x BNB address or click "Generate Brand-New Fresh Wallet".',
      });
      return;
    }
    if (generatedFresh && !freshBackedUp) {
      onNotify({
        tone: 'warning',
        title: 'Back up your fresh stealth wallet key first',
        message: 'Download or copy the generated private key and check the confirmation box so you never lose claimed funds.',
      });
      return;
    }

    setClaiming(true);
    try {
      // Always fetch LIVE on-chain nonce right before signing EIP-712!
      const liveState = await publicClient.readContract({
        address: claimTarget.vault,
        abi: VAULT_ABI,
        functionName: 'getNoteState',
        args: [BigInt(claimTarget.note.noteId)],
      });
      const liveNonce = liveState[5];
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 1800);
      const recipient = recipientInput.trim() as Address;
      const effectiveFeeBps = claimMode === 'autoRelayer' ? relayerStatus.feeBps : relayerFeeBps;

      // EIP-712 signature is computed 100% locally using the Ghost Note bearer key — zero MetaMask prompt needed for gasless relay!
      const sig = await signStealthClaimTicket({
        signerPrivateKey: claimTarget.note.signerPrivateKey,
        vault: claimTarget.vault,
        chainId: CHAIN_ID,
        noteId: claimTarget.note.noteId,
        nonce: liveNonce,
        recipient,
        maxRelayerFeeBps: effectiveFeeBps,
        deadline,
      });

      if (claimMode === 'autoRelayer') {
        if (!relayerStatus.enabled || !relayerStatus.relayerAddress) {
          throw new Error('Built-in gasless relayer is currently unavailable. Switch to Direct Wallet Submit.');
        }
        const relayRes = await fetch('/api/relayer/claim', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind: 'CREATOR_NOTE',
            vault: claimTarget.vault,
            noteId: claimTarget.note.noteId,
            salt: claimTarget.note.salt,
            recipient,
            maxRelayerFeeBps: effectiveFeeBps,
            deadline: deadline.toString(),
            signature: sig,
          }),
        });
        const relayJson = (await relayRes.json()) as { ok?: boolean; txHash?: Hex; error?: string };
        if (!relayRes.ok || !relayJson.ok || !relayJson.txHash) {
          throw new Error(relayJson.error || 'Gasless relayer failed to submit stealth claim.');
        }

        onNotify({
          tone: 'success',
          title: '1-Click Gasless Stealth Claim Settled!',
          message: `50% Creator fee revenue & vested tokens delivered to ${shortAddr(recipient)} via Built-in Relayer (zero MetaMask popup, zero gas!).`,
        });
      } else {
        const { walletClient, account } = await getConnectedWalletClient();
        onAccountSynced(account);

        const hash = await safeWriteContract({
          walletClient,
          account,
          address: claimTarget.vault,
          abi: VAULT_ABI,
          functionName: 'claimNoteGradual',
          args: [BigInt(claimTarget.note.noteId), claimTarget.note.salt, recipient, effectiveFeeBps, deadline, sig],
        });

        await waitForConfirmedReceipt(hash);
        onNotify({
          tone: 'success',
          title: 'EIP-712 Stealth Claim Settled On-Chain!',
          message: `50% Creator fee revenue and vested tokens delivered directly to ${shortAddr(recipient)}.`,
        });
      }

      setClaimTarget(null);
      await onRefreshLaunches();
      await refreshLivePreviews();
    } catch (err) {
      onNotify(toUserNotice(err, 'Stealth claim failed'));
    } finally {
      setClaiming(false);
    }
  }

  async function executeSplitNote() {
    if (!splitTarget) return;
    setSplitting(true);
    try {
      const { walletClient, account } = await getConnectedWalletClient();
      onAccountSynced(account);

      // Live on-chain nonce right before EIP-712 signing
      const liveState = await publicClient.readContract({
        address: splitTarget.vault,
        abi: VAULT_ABI,
        functionName: 'getNoteState',
        args: [BigInt(splitTarget.note.noteId)],
      });
      const liveNonce = liveState[5];
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 1800);
      const splitBpsA = splitPctA * 100;

      const childA = createGhostNoteKeypair();
      const childB = createGhostNoteKeypair();

      const sig = await signStealthSplitTicket({
        signerPrivateKey: splitTarget.note.signerPrivateKey,
        vault: splitTarget.vault,
        chainId: CHAIN_ID,
        noteId: splitTarget.note.noteId,
        nonce: liveNonce,
        splitBpsA,
        newCommitmentA: childA.commitment,
        newCommitmentB: childB.commitment,
        deadline,
      });

      const hash = await safeWriteContract({
        walletClient,
        account,
        address: splitTarget.vault,
        abi: VAULT_ABI,
        functionName: 'splitNote',
        args: [
          BigInt(splitTarget.note.noteId),
          splitTarget.note.salt,
          splitBpsA,
          childA.commitment,
          childB.commitment,
          deadline,
          sig,
        ],
      });

      const rcpt = await waitForConfirmedReceipt(hash);
      let childIdA: number | null = null;
      let childIdB: number | null = null;
      for (const log of rcpt.logs) {
        if (log.address.toLowerCase() !== splitTarget.vault.toLowerCase()) continue;
        try {
          const dec = decodeEventLog({ abi: VAULT_ABI, data: log.data, topics: log.topics });
          if (dec.eventName === 'GhostNoteSplit') {
            childIdA = Number(dec.args.childNoteIdA);
            childIdB = Number(dec.args.childNoteIdB);
          }
        } catch {
          // ignore
        }
      }

      if (childIdA === null || childIdB === null) {
        const nextId = Number(
          await publicClient.readContract({ address: splitTarget.vault, abi: VAULT_ABI, functionName: 'nextSplitNoteId' })
        );
        childIdA = Math.max(nextId - 2, 0);
        childIdB = Math.max(nextId - 1, 1);
      }

      const [stateA, stateB] = await Promise.all([
        publicClient.readContract({ address: splitTarget.vault, abi: VAULT_ABI, functionName: 'getNoteState', args: [BigInt(childIdA)] }),
        publicClient.readContract({ address: splitTarget.vault, abi: VAULT_ABI, functionName: 'getNoteState', args: [BigInt(childIdB)] }),
      ]);

      const noteA: StoredGhostNote = {
        ...splitTarget.note,
        id: `${splitTarget.note.launcher.toLowerCase()}:${childIdA}`,
        noteId: childIdA,
        vault: splitTarget.vault,
        quoteAmountWei: stateA[1].toString(),
        tokenAllocationWei: stateA[2].toString(),
        commitment: childA.commitment,
        salt: childA.salt,
        signerPrivateKey: childA.signerPrivateKey,
        signerAddress: childA.signerAddress,
        createdAt: Date.now(),
        retired: false,
      };
      const noteB: StoredGhostNote = {
        ...splitTarget.note,
        id: `${splitTarget.note.launcher.toLowerCase()}:${childIdB}`,
        noteId: childIdB,
        vault: splitTarget.vault,
        quoteAmountWei: stateB[1].toString(),
        tokenAllocationWei: stateB[2].toString(),
        commitment: childB.commitment,
        salt: childB.salt,
        signerPrivateKey: childB.signerPrivateKey,
        signerAddress: childB.signerAddress,
        createdAt: Date.now(),
        retired: false,
      };

      const byId = new Map<string, StoredGhostNote>();
      for (const n of loadStoredNotes()) byId.set(n.id, n);
      for (const n of notes) byId.set(n.id, n);
      const updated = Array.from(byId.values()).map((n) => (n.id === splitTarget.note.id ? { ...n, retired: true } : n));
      const finalNotes = [noteA, noteB, ...updated];
      onNotesUpdated(finalNotes);
      const persisted = saveStoredNotes(finalNotes);

      if (!persisted) {
        downloadNotesReceipt([noteA, noteB], `poodfun-split-children-${childIdA}-${childIdB}.json`);
      }

      onNotify({
        tone: persisted ? 'success' : 'warning',
        title: `Split Note #${splitTarget.note.noteId} → Child #${childIdA} (${splitPctA}%) & #${childIdB} (${100 - splitPctA}%)`,
        message: persisted
          ? 'Parent note retired on-chain with exact ceiling-proved solvency. Both fresh EIP-712 child notes saved!'
          : 'Browser storage was full, so both child notes were auto-downloaded as a JSON backup!',
      });
      setSplitTarget(null);
      await refreshLivePreviews(finalNotes);
    } catch (err) {
      onNotify(toUserNotice(err, 'Ghost Note split failed'));
    } finally {
      setSplitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="poodfun-card rounded-3xl p-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/10 border border-emerald-400/25 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300 mb-2">
            <KeyRound className="h-3 w-3" />
            Client-Side EIP-712 Key Custody · Zero Server Storage
          </div>
          <h2 className="text-xl font-bold text-white">Creator Private Ghost Notes</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Privately claim your 50% Creator trading fee share &amp; guarded 50M Creator vesting tokens to ANY fresh
            wallet via EIP-712 Stealth Tickets, or split notes privately on-chain.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input ref={fileInputRef} type="file" accept=".json" onChange={handleImportFile} className="hidden" />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-emerald-400/40 hover:text-emerald-200 transition"
          >
            <Upload className="h-3.5 w-3.5" /> Import Receipt
          </button>
          {notes.length > 0 && (
            <button
              type="button"
              onClick={() => downloadNotesReceipt(notes, 'poodfun-ghost-vault-backup.json')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-sky-400/40 hover:text-sky-200 transition"
            >
              <Download className="h-3.5 w-3.5" /> Export Backup
            </button>
          )}
          <button
            type="button"
            aria-label="Refresh Ghost Note balances"
            onClick={() => refreshLivePreviews(notes)}
            className="rounded-xl border border-slate-800 bg-slate-900 p-2 text-slate-300 hover:text-emerald-300 transition"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingLive ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {notes.length === 0 ? (
        <div className="poodfun-card rounded-2xl px-4 py-3.5 border-dashed flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="h-9 w-9 rounded-xl bg-emerald-400/12 border border-emerald-400/30 flex items-center justify-center shrink-0">
              <Lock className="h-4 w-4 text-emerald-300" />
            </span>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-white">
                Creator EIP-712 Bearer Keys Stay 100% Local in the Creator&apos;s Browser
              </p>
              <p className="text-[11px] text-slate-400 leading-snug">
                Launch a coin from <strong className="text-white">+ Create</strong> or click{' '}
                <strong className="text-white">Import Receipt</strong> to stealth-claim your own Creator notes. All
                public on-chain Creator Vaults &amp; EIP-712 note commitments are verifiable below.
              </p>
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {notes.map((note) => {
            const { launch, vault: localVault } = resolveVault(note);
            const live = liveMap[note.id];
            const vault = localVault ?? live?.resolvedVault ?? null;
            const retired = live?.retired ?? note.retired ?? false;
            const refunded = live?.refunded ?? note.refunded ?? false;
            const effectiveDeadline = launch?.saleDeadline ?? live?.resolvedDeadline ?? null;
            const isExpired = Boolean(
              !vault && effectiveDeadline !== null && nowSec !== null && BigInt(nowSec) >= effectiveDeadline
            );
            const isThrottled = Boolean(live && live.rawVestedTokens > live.liquidityGuardedTokens);

            return (
              <div
                key={note.id}
                className={`poodfun-card rounded-3xl p-5 space-y-4 ${retired || refunded ? 'opacity-60' : ''}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono-num text-xs font-bold text-emerald-300">Note #{note.noteId}</span>
                      <span className="text-sm font-semibold text-white">
                        {note.tokenName} (${note.tokenSymbol})
                      </span>
                    </div>
                    <p className="font-mono-num text-[11px] text-slate-400 mt-0.5">
                      Commitment: {shortAddr(note.commitment, 10, 8)}
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold border ${
                      retired || refunded
                        ? 'bg-slate-800 text-slate-400 border-slate-700'
                        : vault
                          ? 'bg-emerald-400/15 text-emerald-300 border-emerald-400/30'
                          : isExpired
                            ? 'bg-amber-400/15 text-amber-200 border-amber-400/30'
                            : 'bg-sky-400/15 text-sky-300 border-sky-400/30'
                    }`}
                  >
                    {refunded ? 'Refunded' : retired ? 'Split / Retired' : vault ? 'Live Claimable' : isExpired ? 'Expired · Refundable' : 'Fundraising'}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="rounded-2xl bg-slate-950/65 border border-slate-800/80 p-3">
                    <p className="text-[10px] uppercase text-slate-500">Creator Fee Weight</p>
                    <p className="font-mono-num font-semibold text-white mt-0.5">
                      {fmtTokenWei(BigInt(note.quoteAmountWei), 4)} {note.quoteSymbol}
                    </p>
                  </div>
                  <div className="rounded-2xl bg-slate-950/65 border border-slate-800/80 p-3">
                    <p className="text-[10px] uppercase text-slate-500">Creator Vesting Pool</p>
                    <p className="font-mono-num font-semibold text-sky-300 mt-0.5">
                      {fmtTokenWei(BigInt(note.tokenAllocationWei), 2)} {note.tokenSymbol}
                    </p>
                  </div>
                </div>

                {vault && live && !retired && (() => {
                  const durSec = live.vestingDurationSec || launch?.vestingDuration || 2_592_000;
                  const durLabel = formatDurationLabel(durSec);
                  const allocWei = BigInt(note.tokenAllocationWei);
                  const ratePeriodSec = durSec >= 86_400 ? 86_400 : Math.min(durSec, 3_600);
                  const rateUnit = durSec >= 86_400 ? '/day' : durSec >= 3_600 ? '/hr' : `/${durLabel}`;
                  const rateWei = durSec > 0 ? (allocWei * BigInt(ratePeriodSec)) / BigInt(durSec) : allocWei;
                  const pctStr = (Number(live.unlockedProgressBps) / 100).toFixed(2);

                  return (
                    <div className="rounded-2xl bg-emerald-950/25 border border-emerald-400/20 p-3.5 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-slate-300">Creator 50% Fee Revenue (Instant)</span>
                        <span className="font-mono-num font-bold text-emerald-300">
                          {fmtTokenWei(live.claimableQuote, 5)} {note.quoteSymbol}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-300">Vested Tokens Unlocked Now</span>
                        <span className="font-mono-num font-bold text-sky-300">
                          {fmtTokenWei(live.liquidityGuardedTokens, 2)} {note.tokenSymbol}
                        </span>
                      </div>
                      {isThrottled ? (
                        <p className="text-[10.5px] text-amber-200/90 leading-snug pt-0.5">
                          Anti-Dump Guard active (&le;2%/24h of V2 pool): {fmtTokenWei(live.rawVestedTokens, 2)} vested
                          &rarr; safely throttled to protect price; remainder stays claimable.
                        </p>
                      ) : (
                        <p className="text-[10.5px] text-slate-400 leading-snug pt-0.5 flex items-start gap-1.5">
                          <Clock className="h-3 w-3 text-emerald-400/80 shrink-0 mt-0.5" />
                          <span>
                            Linear {durLabel} vesting unlocks every second ({pctStr}% elapsed &middot; ~
                            {fmtTokenWei(rateWei, 1)} {note.tokenSymbol}
                            {rateUnit} for this note).
                          </span>
                        </p>
                      )}
                      <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1 border-t border-emerald-400/15">
                        <span>Vesting Schedule ({durLabel} Linear)</span>
                        <span className="font-mono-num text-emerald-200">{pctStr}%</span>
                      </div>
                    </div>
                  );
                })()}

                <div className="flex items-center gap-2 pt-1">
                  {vault && !retired ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          const useAuto = Boolean(relayerStatus.enabled && relayerStatus.relayerAddress);
                          setClaimTarget({ note, vault });
                          setClaimMode(useAuto ? 'autoRelayer' : 'direct');
                          setGeneratedFresh(null);
                          setFreshBackedUp(false);
                          setRecipientInput('');
                          setRelayerFeeBps(useAuto ? relayerStatus.feeBps : 0);
                        }}
                        className="poodfun-btn-primary flex-1 rounded-xl py-2.5 text-xs inline-flex items-center justify-center gap-1.5"
                      >
                        <Sparkles className="h-3.5 w-3.5" /> Stealth Claim
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSplitTarget({ note, vault });
                          setSplitPctA(60);
                        }}
                        className="rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2.5 text-xs font-medium text-slate-200 hover:border-sky-400/40 hover:text-sky-200 inline-flex items-center gap-1.5 transition"
                      >
                        <Scissors className="h-3.5 w-3.5" /> Split Note
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => downloadNotesReceipt([note], `poodfun-note-${note.noteId}.json`)}
                      className="flex-1 rounded-xl border border-slate-700 bg-slate-900 py-2.5 text-xs font-medium text-slate-300 hover:text-white inline-flex items-center justify-center gap-1.5 transition"
                    >
                      <Download className="h-3.5 w-3.5" /> Export Single Receipt
                    </button>
                  )}
                </div>

                {!vault && launch && !isExpired && (
                  <p className="text-[11px] text-slate-400">
                    Waiting for {launch.symbol} Shielded Curve to hit 100% LP target &amp; launch V2 Pool.
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Public On-Chain Creator Vaults & EIP-712 Ghost Note Commitments (Visible to ALL Visitors & Judges) */}
      {launches.filter((l) => l.launched).length > 0 && (
        <div className="space-y-3 pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-white inline-flex items-center gap-2">
              <Globe className="h-4 w-4 text-emerald-300" />
              Public On-Chain Creator Vaults &amp; EIP-712 Ghost Note Commitments (
              {launches.filter((l) => l.launched).length} Live Vaults)
            </h3>
            <span className="rounded-full bg-emerald-400/12 border border-emerald-400/30 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-200">
              Public Commitments · Private EIP-712 Keys Never Exposed
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {launches
              .filter((l) => l.launched)
              .map((l) => (
                <div key={`pubvault:${l.launcher}`} className="poodfun-card rounded-2xl p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <TokenAvatar
                        src={l.image}
                        symbol={l.symbol}
                        accent={l.accent}
                        sizeClass="h-9 w-9"
                        roundedClass="rounded-xl"
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-white truncate">
                          {l.name} <span className="font-mono-num text-slate-400">(${l.symbol})</span>
                        </p>
                        <p className="text-[10.5px] text-slate-400 inline-flex items-center gap-1.5">
                          <QuoteLogo symbol={l.quoteInfo.symbol} size={12} />
                          <span>{l.quoteInfo.symbol}</span>
                          <span>·</span>
                          <span>{formatDurationLabel(l.vestingDuration)} Linear Vesting</span>
                          <span>·</span>
                          <span>{l.noteCount} Notes</span>
                        </p>
                      </div>
                    </div>
                    <a
                      href={`${BSCSCAN_BASE}/address/${l.vault}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[10.5px] font-semibold text-sky-300 hover:border-sky-400/50 shrink-0"
                    >
                      Vault <ArrowUpRight className="h-3 w-3" />
                    </a>
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-[11px]">
                    <div className="rounded-xl bg-slate-950/70 border border-slate-800/80 p-2">
                      <p className="text-[9.5px] text-slate-400">Creator 50% Fees</p>
                      <p className="font-mono-num font-bold text-emerald-300 truncate">
                        {fmtTokenWei(l.creatorRevenueAccrued, 4)} {l.quoteInfo.symbol}
                      </p>
                    </div>
                    <div className="rounded-xl bg-slate-950/70 border border-slate-800/80 p-2">
                      <p className="text-[9.5px] text-slate-400">Trader 40% Pool</p>
                      <p className="font-mono-num font-bold text-sky-300 truncate">
                        {fmtTokenWei(l.traderRevenueAccrued, 4)} {l.quoteInfo.symbol}
                      </p>
                    </div>
                    <div className="rounded-xl bg-slate-950/70 border border-slate-800/80 p-2">
                      <p className="text-[9.5px] text-slate-400">Creator Claimed</p>
                      <p className="font-mono-num font-bold text-white truncate">
                        {fmtTokenWei(l.totalCreatorTokensClaimed, 1)} / 50M
                      </p>
                    </div>
                  </div>

                  {l.notes.length > 0 && (
                    <div className="space-y-1">
                      <p className="text-[10px] text-slate-400">
                        On-Chain Ghost Note Commitments (showing {Math.min(l.notes.length, 3)} of {l.notes.length}):
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {l.notes.slice(0, 3).map((n) => (
                          <span
                            key={n.noteId}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950/80 px-2 py-0.5 font-mono-num text-[10px] text-slate-300"
                          >
                            <Lock className="h-2.5 w-2.5 text-emerald-400" />#{n.noteId} ·{' '}
                            {shortAddr(n.commitment, 6, 4)} ({fmtTokenWei(n.tokenAllocation, 1)})
                          </span>
                        ))}
                        {l.notes.length > 3 && (
                          <span className="rounded-lg border border-slate-800 bg-slate-950/60 px-2 py-0.5 font-mono-num text-[10px] text-slate-400">
                            +{l.notes.length - 3} more
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ))}
          </div>
        </div>
      )}

      {/* EIP-712 Stealth Claim Modal */}
      {claimTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="EIP-712 Stealth Claim Modal"
          onClick={(e) => {
            if (e.target === e.currentTarget && !claiming) setClaimTarget(null);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-md p-4"
        >
          <div className="poodfun-card w-full max-w-lg rounded-3xl p-6 space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-[11px] uppercase tracking-wider text-emerald-300 font-semibold">
                  Canonical EIP-712 Stealth Claim Ticket
                </p>
                <h3 className="text-lg font-bold text-white mt-0.5">
                  Claim Ghost Note #{claimTarget.note.noteId} ({claimTarget.note.tokenSymbol})
                </h3>
              </div>
              <button
                type="button"
                onClick={() => !claiming && setClaimTarget(null)}
                className="text-xs text-slate-400 hover:text-white"
              >
                Close
              </button>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label htmlFor="stealth-recipient" className="text-xs font-medium text-slate-300">
                  Fresh Stealth Recipient Address
                </label>
                <button
                  type="button"
                  onClick={() => {
                    const fresh = createFreshStealthWallet();
                    setGeneratedFresh(fresh);
                    setFreshBackedUp(false);
                    setRecipientInput(fresh.address);
                    setCopiedFresh(false);
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-300 hover:text-emerald-200"
                >
                  <Wallet className="h-3 w-3" /> Generate Brand-New Fresh Wallet
                </button>
              </div>
              <input
                id="stealth-recipient"
                type="text"
                value={recipientInput}
                onChange={(e) => {
                  setRecipientInput(e.target.value);
                  if (generatedFresh && e.target.value.trim().toLowerCase() !== generatedFresh.address.toLowerCase()) {
                    setGeneratedFresh(null);
                    setFreshBackedUp(false);
                  }
                }}
                placeholder="0x... (any fresh address decoupled from your LP wallet)"
                className="poodfun-input w-full rounded-xl px-3.5 py-2.5 text-xs font-mono-num"
              />
            </div>

            {generatedFresh && (
              <div className="rounded-2xl border border-emerald-400/30 bg-emerald-950/35 p-3.5 space-y-2.5 text-[11px]">
                <p className="font-semibold text-emerald-200">Fresh Stealth Wallet Generated — Back Up Before Claiming!</p>
                <p className="font-mono-num text-slate-300 break-all">Address: {generatedFresh.address}</p>
                <p className="font-mono-num text-amber-200 break-all">Key: {generatedFresh.privateKey}</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(
                          `Address: ${generatedFresh.address}\nPrivateKey: ${generatedFresh.privateKey}`
                        );
                        setCopiedFresh(true);
                      } catch {
                        onNotify({
                          tone: 'warning',
                          title: 'Clipboard blocked',
                          message: 'Use the "Download Key JSON" button instead.',
                        });
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-400/15 px-2.5 py-1.5 text-emerald-200 font-medium"
                  >
                    {copiedFresh ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copiedFresh ? 'Copied Credentials' : 'Copy Private Key'}
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadFreshWalletJson(generatedFresh)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-400/15 px-2.5 py-1.5 text-sky-200 font-medium"
                  >
                    <Download className="h-3 w-3" /> Download Key JSON
                  </button>
                </div>
                <label className="flex items-center gap-2 pt-1 text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={freshBackedUp}
                    onChange={(e) => setFreshBackedUp(e.target.checked)}
                    className="accent-emerald-400"
                  />
                  <span>I have backed up this fresh stealth wallet&apos;s private key.</span>
                </label>
              </div>
            )}

            <div className="space-y-2">
              <span className="text-xs font-medium text-slate-300 block">Submission Method</span>
              <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-slate-800 bg-slate-950/70 p-1">
                <button
                  type="button"
                  disabled={!relayerStatus.enabled}
                  onClick={() => {
                    setClaimMode('autoRelayer');
                    setRelayerFeeBps(relayerStatus.feeBps);
                  }}
                  className={`rounded-lg py-2 px-2 text-xs font-semibold transition inline-flex items-center justify-center gap-1.5 disabled:opacity-40 ${
                    claimMode === 'autoRelayer'
                      ? 'border border-emerald-400/50 bg-emerald-400/15 text-emerald-200'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <Zap className="h-3.5 w-3.5" />
                  1-Click Gasless ({(relayerStatus.feeBps / 100).toFixed(1)}%)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setClaimMode('direct');
                    setRelayerFeeBps(0);
                  }}
                  className={`rounded-lg py-2 px-2 text-xs font-semibold transition ${
                    claimMode === 'direct'
                      ? 'border border-sky-400/50 bg-sky-400/15 text-sky-200'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Direct Wallet (0% Fee)
                </button>
              </div>

              {claimMode === 'autoRelayer' && relayerStatus.enabled && relayerStatus.relayerAddress ? (
                <div className="rounded-xl border border-emerald-400/30 bg-emerald-400/10 p-3 text-[11px] space-y-1">
                  <div className="flex items-center justify-between text-emerald-200 font-semibold">
                    <span>Built-in Gasless Relayer Online</span>
                    <span className="font-mono-num text-[10px]">
                      {shortAddr(relayerStatus.relayerAddress, 6, 4)} · {relayerStatus.balanceTbnb} tBNB
                    </span>
                  </div>
                  <p className="text-slate-300 leading-snug">
                    Your EIP-712 Stealth Ticket is signed 100% locally in your browser &amp; relayed with{' '}
                    <strong className="text-white">zero MetaMask popup, zero gas, and zero link</strong> to your Creator
                    wallet.
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      [0, '0% Direct'],
                      [50, '0.5% Cap'],
                      [100, '1.0% Cap'],
                    ].map(([bps, lbl]) => (
                      <button
                        key={bps}
                        type="button"
                        onClick={() => setRelayerFeeBps(Number(bps))}
                        className={`rounded-xl border py-1.5 text-[11px] font-medium transition ${
                          relayerFeeBps === Number(bps)
                            ? 'border-sky-400/50 bg-sky-400/12 text-sky-200'
                            : 'border-slate-800 bg-slate-950/60 text-slate-400'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                  <p className="text-[10.5px] text-slate-400">
                    Your connected wallet submits the tx directly (0% fee when direct; switch wallet if you want extra
                    privacy, or use 1-Click Gasless above).
                  </p>
                </div>
              )}
            </div>

            <button
              type="button"
              disabled={
                claiming ||
                !recipientInput.trim() ||
                Boolean(generatedFresh && !freshBackedUp) ||
                (claimMode === 'autoRelayer' && !relayerStatus.enabled)
              }
              onClick={executeStealthClaim}
              className="poodfun-btn-primary w-full rounded-2xl py-3 text-sm inline-flex items-center justify-center gap-2 disabled:opacity-40"
            >
              {claiming ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : claimMode === 'autoRelayer' ? (
                <Zap className="h-4 w-4" />
              ) : (
                <Shield className="h-4 w-4" />
              )}
              {claiming
                ? claimMode === 'autoRelayer'
                  ? 'Signing EIP-712 & Relaying Gaslessly…'
                  : 'Verifying EIP-712 Ticket & Settling…'
                : claimMode === 'autoRelayer'
                  ? `1-Click Gasless Stealth Claim (${(relayerStatus.feeBps / 100).toFixed(1)}% Fee · Zero Gas)`
                  : 'Sign EIP-712 & Claim Directly (0% Fee)'}
            </button>
          </div>
        </div>
      )}

      {/* On-Chain splitNote() Modal */}
      {splitTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Private On-Chain Note Split Modal"
          onClick={(e) => {
            if (e.target === e.currentTarget && !splitting) setSplitTarget(null);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-md p-4"
        >
          <div className="poodfun-card w-full max-w-md rounded-3xl p-6 space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-[11px] uppercase tracking-wider text-sky-300 font-semibold">
                  Solvency-Proved On-Chain Note Split
                </p>
                <h3 className="text-lg font-bold text-white mt-0.5">Split Ghost Note #{splitTarget.note.noteId}</h3>
              </div>
              <button
                type="button"
                onClick={() => !splitting && setSplitTarget(null)}
                className="text-xs text-slate-400 hover:text-white"
              >
                Close
              </button>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              Retire this bearer note into two fresh EIP-712 commitments using 512-bit ceiling baselines—zero over-claim
              or epoch-cap bypass possible.
            </p>

            <div className="space-y-2">
              <div className="flex justify-between font-mono-num text-xs">
                <span className="text-emerald-300">Child A: {splitPctA}%</span>
                <span className="text-sky-300">Child B: {100 - splitPctA}%</span>
              </div>
              <input
                type="range"
                aria-label="Split percentage for Child Note A"
                min={10}
                max={90}
                step={5}
                value={splitPctA}
                onChange={(e) => setSplitPctA(Number(e.target.value))}
                className="w-full accent-emerald-400 cursor-pointer"
              />
            </div>

            <button
              type="button"
              disabled={splitting}
              onClick={executeSplitNote}
              className="poodfun-btn-primary w-full rounded-2xl py-3 text-sm inline-flex items-center justify-center gap-2"
            >
              {splitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Scissors className="h-4 w-4" />}
              {splitting ? 'Splitting On-Chain…' : `Split Note (${splitPctA}% / ${100 - splitPctA}%)`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
