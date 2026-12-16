'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  KeyRound,
  Loader2,
  RefreshCw,
  RotateCcw,
  Scissors,
  Shield,
  Sparkles,
  Upload,
  Wallet,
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
import { ERC20_FAUCET_ABI, LAUNCHER_ABI, VAULT_ABI } from '@/lib/abis';
import {
  addStoredNotes,
  createFreshStealthWallet,
  createGhostNoteKeypair,
  downloadNotesReceipt,
  isValidStoredGhostNote,
  loadStealthPositions,
  loadStoredNotes,
  saveStoredNotes,
  signStealthClaimTicket,
  signStealthSplitTicket,
  type StoredGhostNote,
  type StoredStealthPosition,
} from '@/lib/poodfunCrypto';
import { toUserNotice, type UserNotice } from '@/lib/friendlyErrors';

interface LiveNotePreview {
  resolvedVault: Address | null;
  resolvedDeadline: bigint | null;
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

  // Claim Modal state
  const [claimTarget, setClaimTarget] = useState<{ note: StoredGhostNote; vault: Address } | null>(null);
  const [recipientInput, setRecipientInput] = useState('');
  const [generatedFresh, setGeneratedFresh] = useState<{ address: Address; privateKey: Hex } | null>(null);
  const [freshBackedUp, setFreshBackedUp] = useState(false);
  const [relayerFeeBps, setRelayerFeeBps] = useState(0);
  const [claiming, setClaiming] = useState(false);
  const [copiedFresh, setCopiedFresh] = useState(false);

  // Split Modal state
  const [splitTarget, setSplitTarget] = useState<{ note: StoredGhostNote; vault: Address } | null>(null);
  const [splitPctA, setSplitPctA] = useState(60);
  const [splitting, setSplitting] = useState(false);

  // Refund state
  const [refundingId, setRefundingId] = useState<string | null>(null);

  // 1-Click Shielded Stealth Buy positions (unlinked ephemeral token wallets)
  const [stealthPositions, setStealthPositions] = useState<StoredStealthPosition[]>([]);
  const [stealthBalances, setStealthBalances] = useState<Record<string, bigint>>({});
  const [revealedKeyId, setRevealedKeyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    const list = loadStealthPositions();
    setStealthPositions(list);
    if (list.length === 0) return;
    let cancelled = false;
    Promise.all(
      list.map(async (p) => {
        try {
          const bal = (await publicClient.readContract({
            address: p.token,
            abi: ERC20_FAUCET_ABI,
            functionName: 'balanceOf',
            args: [p.stealthAddress],
          })) as bigint;
          return [p.id, bal] as const;
        } catch {
          return [p.id, 0n] as const;
        }
      })
    ).then((pairs) => {
      if (cancelled) return;
      const map: Record<string, bigint> = {};
      for (const [k, v] of pairs) map[k] = v;
      setStealthBalances(map);
    });
    return () => {
      cancelled = true;
    };
  }, [launches]);

  useEffect(() => {
    setNowSec(Math.floor(Date.now() / 1000));
    const t = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 15_000);
    return () => clearInterval(t);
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
            try {
              const refunded = (await publicClient.readContract({
                address: note.launcher,
                abi: LAUNCHER_ABI,
                functionName: 'isNoteRefunded',
                args: [BigInt(note.noteId)],
              })) as boolean;
              next[note.id] = {
                resolvedVault: null,
                resolvedDeadline: deadline,
                claimableQuote: 0n,
                rawVestedTokens: 0n,
                liquidityGuardedTokens: 0n,
                unlockedProgressBps: 0n,
                claimedQuote: 0n,
                claimedTokens: 0n,
                nonce: 0n,
                retired: false,
                refunded,
              };
            } catch {
              // ignore
            }
            return;
          }
          try {
            const [state, prev] = await Promise.all([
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
            ]);
            next[note.id] = {
              resolvedVault: vault,
              resolvedDeadline: deadline,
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
      const { walletClient, account } = await getConnectedWalletClient();
      onAccountSynced(account);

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

      const sig = await signStealthClaimTicket({
        signerPrivateKey: claimTarget.note.signerPrivateKey,
        vault: claimTarget.vault,
        chainId: CHAIN_ID,
        noteId: claimTarget.note.noteId,
        nonce: liveNonce,
        recipient,
        maxRelayerFeeBps: relayerFeeBps,
        deadline,
      });

      const hash = await safeWriteContract({
        walletClient,
        account,
        address: claimTarget.vault,
        abi: VAULT_ABI,
        functionName: 'claimNoteGradual',
        args: [BigInt(claimTarget.note.noteId), claimTarget.note.salt, recipient, relayerFeeBps, deadline, sig],
      });

      await waitForConfirmedReceipt(hash);
      onNotify({
        tone: 'success',
        title: 'EIP-712 Stealth Claim Settled On-Chain!',
        message: `Quote payback and liquidity-guarded vested tokens delivered directly to ${shortAddr(recipient)}.`,
      });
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

  async function handleRefundExpired(note: StoredGhostNote) {
    setRefundingId(note.id);
    try {
      const { walletClient, account } = await getConnectedWalletClient();
      onAccountSynced(account);
      const hash = await safeWriteContract({
        walletClient,
        account,
        address: note.launcher,
        abi: LAUNCHER_ABI,
        functionName: 'refundNote',
        args: [BigInt(note.noteId)],
      });
      await waitForConfirmedReceipt(hash);

      const byId = new Map<string, StoredGhostNote>();
      for (const n of loadStoredNotes()) byId.set(n.id, n);
      for (const n of notes) byId.set(n.id, n);
      const updated = Array.from(byId.values()).map((n) => (n.id === note.id ? { ...n, refunded: true } : n));
      saveStoredNotes(updated);
      onNotesUpdated(updated);
      onNotify({
        tone: 'success',
        title: `Refunded Ghost Note #${note.noteId}`,
        message: `100% of your ${fmtTokenWei(BigInt(note.quoteAmountWei), 4)} ${note.quoteSymbol} principal was returned to your depositor wallet.`,
      });
      await onRefreshLaunches();
      await refreshLivePreviews(updated);
    } catch (err) {
      onNotify(toUserNotice(err, 'Expired note refund failed'));
    } finally {
      setRefundingId(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* 1-Click Shielded Stealth Buy Positions (Zero Registration Private Holdings) */}
      {stealthPositions.length > 0 && (
        <div className="poodfun-card rounded-[20px] p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#f7f9ff] inline-flex items-center gap-1.5">
                <Shield className="h-4 w-4 text-[#52e3be]" />
                Shielded Stealth Token Positions ({stealthPositions.length})
              </h3>
              <p className="text-[11px] text-[#8391ae] mt-0.5">
                Tokens purchased via 1-Click Shielded Buy sit in fresh unlinked stealth addresses — invisible on your main wallet.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {stealthPositions.map((p) => {
              const liveBal = stealthBalances[p.id] ?? 0n;
              const isRevealed = revealedKeyId === p.id;
              return (
                <div
                  key={p.id}
                  className="rounded-xl border border-[#27324a] bg-[#0b101b] p-3.5 space-y-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-[#f7f9ff]">${p.tokenSymbol}</span>
                      <span className="text-[11px] text-[#8391ae]">{p.tokenName}</span>
                    </div>
                    <span className="font-mono-num font-bold text-[#48dfa8]">
                      {fmtTokenWei(liveBal, 2)} {p.tokenSymbol}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono-num text-[#bcc6dc]">
                    <span className="truncate">Stealth: {shortAddr(p.stealthAddress, 10, 8)}</span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(p.stealthAddress).catch(() => {});
                          setCopiedId(`${p.id}-addr`);
                          setTimeout(() => setCopiedId(null), 1500);
                        }}
                        className="rounded-md border border-[#27324a] bg-[#121827] px-2 py-0.5 text-[10px] hover:border-[#3d4e70]"
                      >
                        {copiedId === `${p.id}-addr` ? 'Copied' : 'Copy Addr'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setRevealedKeyId(isRevealed ? null : p.id)}
                        className="rounded-md border border-[#5cc8f5]/35 bg-[#5cc8f5]/10 px-2 py-0.5 text-[10px] text-[#5cc8f5]"
                      >
                        {isRevealed ? 'Hide Key' : 'Export Key'}
                      </button>
                      <a
                        href={`${BSCSCAN_BASE}/address/${p.stealthAddress}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[#8391ae] hover:text-[#f7f9ff]"
                      >
                        BscScan
                      </a>
                    </div>
                  </div>

                  {isRevealed && (
                    <div className="rounded-lg border border-[#fbbf24]/30 bg-[#fbbf24]/10 p-2 space-y-1.5">
                      <p className="text-[10px] text-[#ffefc2]">
                        Import this private key into MetaMask/Rabby to control or transfer your stealth ${p.tokenSymbol}:
                      </p>
                      <div className="flex items-center gap-2">
                        <code className="text-[10px] font-mono-num text-[#f7f9ff] break-all flex-1">
                          {p.stealthPrivateKey}
                        </code>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(p.stealthPrivateKey).catch(() => {});
                            setCopiedId(`${p.id}-pk`);
                            setTimeout(() => setCopiedId(null), 1500);
                          }}
                          className="rounded bg-[#fbbf24] text-[#1c1404] px-2 py-1 text-[10px] font-semibold shrink-0"
                        >
                          {copiedId === `${p.id}-pk` ? 'Copied!' : 'Copy PK'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="poodfun-card rounded-3xl p-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/10 border border-emerald-400/25 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300 mb-2">
            <KeyRound className="h-3 w-3" />
            Client-Side EIP-712 Key Custody · Zero Server Storage
          </div>
          <h2 className="text-xl font-bold text-white">Ghost Bearer Note Vault</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Claim LP quote payback &amp; fair per-note liquidity-guarded tokens to ANY fresh wallet via EIP-712 Stealth
            Tickets, split notes privately on-chain, or refund expired launches.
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
        <div className="poodfun-card rounded-3xl p-12 text-center space-y-3">
          <Shield className="h-9 w-9 text-emerald-400/70 mx-auto" />
          <h3 className="text-base font-semibold text-white">No Ghost Bearer Notes in this browser yet</h3>
          <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
            Deposit Shielded LP into any open launch in the Terminal to mint fixed-denomination EIP-712 Ghost Bearer
            Notes, or import an existing JSON receipt above.
          </p>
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
                    <p className="text-[10px] uppercase text-slate-500">LP Tranche Principal</p>
                    <p className="font-mono-num font-semibold text-white mt-0.5">
                      {fmtTokenWei(BigInt(note.quoteAmountWei), 4)} {note.quoteSymbol}
                    </p>
                  </div>
                  <div className="rounded-2xl bg-slate-950/65 border border-slate-800/80 p-3">
                    <p className="text-[10px] uppercase text-slate-500">Curve Token Allocation</p>
                    <p className="font-mono-num font-semibold text-sky-300 mt-0.5">
                      {fmtTokenWei(BigInt(note.tokenAllocationWei), 2)} {note.tokenSymbol}
                    </p>
                  </div>
                </div>

                {vault && live && !retired && (
                  <div className="rounded-2xl bg-emerald-950/25 border border-emerald-400/20 p-3.5 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-300">Claimable Quote Payback</span>
                      <span className="font-mono-num font-bold text-emerald-300">
                        {fmtTokenWei(live.claimableQuote, 5)} {note.quoteSymbol}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-300">Fair Guarded Claimable</span>
                      <span className="font-mono-num font-bold text-sky-300">
                        {fmtTokenWei(live.liquidityGuardedTokens, 2)} {note.tokenSymbol}
                      </span>
                    </div>
                    {isThrottled && (
                      <p className="text-[10px] text-amber-200/90">
                        Anti-dump cap active: {fmtTokenWei(live.rawVestedTokens, 2)} raw vested &rarr; safely throttled
                        by &le;2%/24h V2 pool depth.
                      </p>
                    )}
                    <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1 border-t border-emerald-400/15">
                      <span>Vesting Progress</span>
                      <span className="font-mono-num">{(Number(live.unlockedProgressBps) / 100).toFixed(2)}%</span>
                    </div>
                  </div>
                )}

                <div className="flex items-center gap-2 pt-1">
                  {vault && !retired ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setClaimTarget({ note, vault });
                          setGeneratedFresh(null);
                          setFreshBackedUp(false);
                          setRecipientInput('');
                          setRelayerFeeBps(0);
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
                  ) : isExpired && !refunded ? (
                    <button
                      type="button"
                      disabled={refundingId === note.id}
                      onClick={() => handleRefundExpired(note)}
                      className="flex-1 rounded-xl border border-amber-400/35 bg-amber-400/15 py-2.5 text-xs font-semibold text-amber-100 hover:bg-amber-400/25 inline-flex items-center justify-center gap-1.5 transition"
                    >
                      {refundingId === note.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RotateCcw className="h-3.5 w-3.5" />
                      )}
                      {refundingId === note.id ? 'Refunding…' : 'Refund Expired LP Note'}
                    </button>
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

            <div className="space-y-1.5">
              <span className="text-xs font-medium text-slate-300 block">Gasless Relayer Fee Cap</span>
              <div className="grid grid-cols-3 gap-2">
                {[
                  [0, '0% Direct'],
                  [50, '0.5% Relayer'],
                  [100, '1.0% Relayer'],
                ].map(([bps, lbl]) => (
                  <button
                    key={bps}
                    type="button"
                    onClick={() => setRelayerFeeBps(Number(bps))}
                    className={`rounded-xl border py-2 text-xs font-medium transition ${
                      relayerFeeBps === Number(bps)
                        ? 'border-emerald-400/50 bg-emerald-400/12 text-emerald-200'
                        : 'border-slate-800 bg-slate-950/60 text-slate-400'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <p className="text-[10px] text-slate-400">
                Your currently connected wallet submits the tx (acting as relayer if different from recipient; fee paid
                from quote in Phase 1 or tokens in Phase 2).
              </p>
            </div>

            <button
              type="button"
              disabled={claiming || !recipientInput.trim() || Boolean(generatedFresh && !freshBackedUp)}
              onClick={executeStealthClaim}
              className="poodfun-btn-primary w-full rounded-2xl py-3 text-sm inline-flex items-center justify-center gap-2"
            >
              {claiming ? <Loader2 className="h-4 w-4 animate-spin" /> : <Shield className="h-4 w-4" />}
              {claiming ? 'Verifying EIP-712 Ticket & Settling…' : 'Sign & Claim Anonymously'}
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
