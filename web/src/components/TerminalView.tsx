'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownUp,
  Check,
  CheckCircle2,
  ChevronLeft,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Flame,
  Info,
  Layers,
  Loader2,
  Lock,
  Shield,
  Sparkles,
  Users,
} from 'lucide-react';
import { decodeEventLog, formatEther, parseEther, zeroAddress, type Address } from 'viem';
import {
  BSCSCAN_BASE,
  CHAIN_ID,
  DEPLOYED,
  SOURCIFY_BASE,
  fetchGlobalZkAnonymitySet,
  fetchPersistedPoolHistory,
  fetchPoolSwaps,
  fetchTokenHolders,
  fmtCompact,
  fmtTokenWei,
  formatExactDecimal,
  formatUsdPrice,
  getConnectedWalletClient,
  getZkPoolAddress,
  isDeployedAddress,
  publicClient,
  safeWriteContract,
  shortAddr,
  triggerHistorySync,
  waitForConfirmedReceipt,
  type CandleTimeframeKey,
  type LaunchSnapshot,
  type StoredCandlePoint,
  type SwapLogItem,
  type TokenHolderItem,
} from '@/lib/chain';
import { AMM_POOL_ABI, ERC20_FAUCET_ABI, LAUNCHER_ABI, VAULT_ABI, ZK_POOL_ABI } from '@/lib/abis';
import {
  addStoredNotes,
  autoSliceDeposit,
  createGhostNoteKeypair,
  downloadNotesReceipt,
  previewCurveTokensLocal,
  type StoredGhostNote,
} from '@/lib/poodfunCrypto';
import {
  addStoredZkNotes,
  clearPendingZkEntries,
  downloadZkNotesBackup,
  generateZkNoteSecrets,
  savePendingZkEntries,
} from '@/lib/zkProver';
import { toUserNotice, type UserNotice } from '@/lib/friendlyErrors';
import { VirtualCurveChart } from './VirtualCurveChart';
import { OhlcChart } from './OhlcChart';
import { TokenAvatar } from './TokenAvatar';
import { QuoteLogo } from './QuoteLogo';
import { TelegramBrandIcon, WebsiteIcon, XBrandIcon } from './SocialIcons';

export function TerminalView({
  launches,
  selectedLauncher,
  onSelectLaunch,
  onBackToDiscover,
  account,
  balances,
  notes,
  onAccountSynced,
  onRefreshAll,
  onNotify,
  onNotesUpdated,
  onOpenVault,
}: {
  launches: LaunchSnapshot[];
  selectedLauncher: string | null;
  onSelectLaunch: (launcher: string) => void;
  onBackToDiscover?: () => void;
  account: Address | null;
  balances: Record<string, bigint>;
  notes: StoredGhostNote[];
  onAccountSynced: (acc: Address) => void;
  onRefreshAll: () => Promise<void>;
  onNotify: (n: UserNotice) => void;
  onNotesUpdated: (next: StoredGhostNote[]) => void;
  onOpenVault: () => void;
}) {
  const active = useMemo(
    () => launches.find((l) => l.launcher.toLowerCase() === selectedLauncher?.toLowerCase()) || launches[0] || null,
    [launches, selectedLauncher]
  );

  const [nowSec, setNowSec] = useState<number | null>(null);
  const [depositInput, setDepositInput] = useState('');
  const [depositing, setDepositing] = useState(false);
  const [lastMintedNotes, setLastMintedNotes] = useState<StoredGhostNote[]>([]);

  const [swapSide, setSwapSide] = useState<'BUY' | 'SELL'>('BUY');
  const [buyMode, setBuyMode] = useState<'zkPrivate' | 'standard'>('zkPrivate');
  const [lastZkLeafIdx, setLastZkLeafIdx] = useState<number | null>(null);
  const [globalZkLeaves, setGlobalZkLeaves] = useState<number>(0);
  const [swapInput, setSwapInput] = useState('');
  const [slippageBps, setSlippageBps] = useState<number>(100); // 1% default
  const [swapping, setSwapping] = useState(false);
  const [claimingRole, setClaimingRole] = useState<'direct' | 'platform' | null>(null);
  const [swaps, setSwaps] = useState<SwapLogItem[]>([]);
  const [persistedCandles, setPersistedCandles] = useState<Record<CandleTimeframeKey, StoredCandlePoint[]> | null>(null);
  const [d1Persisted, setD1Persisted] = useState(false);
  const [holders, setHolders] = useState<TokenHolderItem[]>([]);
  const [loadingHolders, setLoadingHolders] = useState(false);
  const [userTokenBal, setUserTokenBal] = useState<bigint>(0n);
  const [bottomTab, setBottomTab] = useState<'trades' | 'holders' | 'info' | 'guard' | 'vault' | 'dock'>('trades');
  const [tradeSideFilter, setTradeSideFilter] = useState<'ALL' | 'BUY' | 'SELL'>('ALL');
  const [simPoolDepthPct, setSimPoolDepthPct] = useState(5);
  const [copiedCa, setCopiedCa] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  useEffect(() => {
    setNowSec(Math.floor(Date.now() / 1000));
    const timer = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 15_000);
    fetchGlobalZkAnonymitySet().then((r) => setGlobalZkLeaves(r.leafCount)).catch(() => {});
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    setLastMintedNotes([]);
    setLastZkLeafIdx(null);
    setSwapSide('BUY');
    setBottomTab('trades');
    setTradeSideFilter('ALL');
    if (!active) return;

    const rem = active.targetRaise > active.raised ? active.targetRaise - active.raised : 0n;
    const minT = active.targetRaise / 1000n > 0n ? active.targetRaise / 1000n : 1n;
    const defaultDep = rem > 0n ? (rem / 4n >= minT ? rem / 4n : rem) : 0n;
    setDepositInput(defaultDep > 0n ? formatExactDecimal(defaultDep) : '');
    setSwapInput(
      active.quoteInfo.symbol === 'tBNB'
        ? '0.0005'
        : active.quoteInfo.category === 'STOCK_RWA'
          ? '15'
          : '250'
    );
  }, [active?.launcher]);

  useEffect(() => {
    if (!active || !active.launched || !isDeployedAddress(active.pool)) {
      setSwaps([]);
      setPersistedCandles(null);
      setD1Persisted(false);
      setHolders([]);
      return;
    }
    let cancelled = false;
    setLoadingHolders(true);

    fetchPersistedPoolHistory(active.pool)
      .then(async (d1) => {
        if (cancelled) return;
        if (d1 && d1.persisted) {
          setD1Persisted(true);
          setSwaps(d1.swaps);
          setPersistedCandles(d1.candles);
          if (d1.holders.length > 0) {
            setHolders(d1.holders);
            setLoadingHolders(false);
            return;
          }
        } else {
          setD1Persisted(false);
          setPersistedCandles(null);
          const rpcSwaps = await fetchPoolSwaps(active.pool);
          if (!cancelled) setSwaps(rpcSwaps);
        }

        const rpcHolders = await fetchTokenHolders({
          token: active.token,
          pool: active.pool,
          vault: active.vault,
          creator: active.creator,
        });
        if (!cancelled) setHolders(rpcHolders);
      })
      .finally(() => {
        if (!cancelled) setLoadingHolders(false);
      });

    return () => {
      cancelled = true;
    };
  }, [active?.pool, active?.token, active?.vault, active?.creator, active?.launched, active?.tradeCount]);

  useEffect(() => {
    if (!active || !active.launched || !account || !isDeployedAddress(active.token)) {
      setUserTokenBal(0n);
      return;
    }
    let cancelled = false;
    publicClient
      .readContract({
        address: active.token,
        abi: ERC20_FAUCET_ABI,
        functionName: 'balanceOf',
        args: [account],
      })
      .then((b) => {
        if (!cancelled) setUserTokenBal(b as bigint);
      })
      .catch(() => {
        if (!cancelled) setUserTokenBal(0n);
      });
    return () => {
      cancelled = true;
    };
  }, [active?.token, active?.launched, active?.tradeCount, account]);

  if (!active) {
    return (
      <div className="poodfun-card rounded-[16px] p-12 text-center space-y-3">
        <Layers className="h-8 w-8 text-[#8391ae] mx-auto" />
        <p className="text-sm font-medium text-[#f7f9ff]">No pools deployed yet</p>
        <p className="text-xs text-[#8391ae]">Launch a Shielded Pool to open the live trading terminal.</p>
      </div>
    );
  }

  const remainingRaise = active.targetRaise > active.raised ? active.targetRaise - active.raised : 0n;
  const minTranche = active.targetRaise / 1000n > 0n ? active.targetRaise / 1000n : 1n;
  const isExpired = !active.launched && nowSec !== null && BigInt(nowSec) >= active.saleDeadline;
  const fillPct = active.launched
    ? 100
    : Math.min((Number(formatEther(active.raised)) / Math.max(Number(formatEther(active.targetRaise)), 1e-12)) * 100, 100);

  let parsedDeposit = 0n;
  try {
    if (depositInput.trim() && Number(depositInput) > 0) {
      parsedDeposit = parseEther(depositInput.trim());
    }
  } catch {
    parsedDeposit = 0n;
  }
  const exceedsRemaining = parsedDeposit > remainingRaise && remainingRaise > 0n;
  const clampedDeposit = parsedDeposit > remainingRaise ? remainingRaise : parsedDeposit;
  const isBelowMinTranche = clampedDeposit > 0n && clampedDeposit < minTranche && clampedDeposit !== remainingRaise;
  const previewSlices =
    clampedDeposit > 0n && !isBelowMinTranche ? autoSliceDeposit(clampedDeposit, active.targetRaise) : [];
  const previewTokensOut =
    clampedDeposit > 0n && !isBelowMinTranche
      ? previewCurveTokensLocal(active.raised, clampedDeposit, active.targetRaise, active.totalCreatorTokensAllocated)
      : 0n;

  let parsedSwapIn = 0n;
  try {
    if (swapInput.trim() && Number(swapInput) > 0) {
      parsedSwapIn = parseEther(swapInput.trim());
    }
  } catch {
    parsedSwapIn = 0n;
  }

  let estSwapOut = 0n;
  if (active.launched && parsedSwapIn > 0n && active.reserveQuote > 0n && active.reserveToken > 0n) {
    if (swapSide === 'BUY') {
      const netQ = (parsedSwapIn * 9800n) / 10000n; // Clean 2.0% all-in-one tax
      estSwapOut = (netQ * active.reserveToken) / (active.reserveQuote + netQ);
    } else {
      const grossQ = (parsedSwapIn * active.reserveQuote) / (active.reserveToken + parsedSwapIn);
      estSwapOut = (grossQ * 9800n) / 10000n;
    }
  }

  async function handleShieldedDeposit() {
    if (!active || active.launched || isExpired) return;
    if (clampedDeposit <= 0n || previewSlices.length === 0 || isBelowMinTranche) {
      onNotify({
        tone: 'warning',
        title: isBelowMinTranche ? 'Deposit below 0.1% minimum tranche' : 'Enter a valid LP deposit',
        message: isBelowMinTranche
          ? `Deposit at least ${formatExactDecimal(minTranche)} ${active.quoteInfo.symbol}, or click "Fill 100%" to close the remaining curve.`
          : `Provide a positive ${active.quoteInfo.symbol} amount within the remaining target.`,
      });
      return;
    }

    setDepositing(true);
    try {
      const { walletClient, account: activeAcc } = await getConnectedWalletClient();
      onAccountSynced(activeAcc);

      const liveBal =
        active.quoteToken === zeroAddress
          ? await publicClient.getBalance({ address: activeAcc })
          : ((await publicClient.readContract({
              address: active.quoteToken,
              abi: ERC20_FAUCET_ABI,
              functionName: 'balanceOf',
              args: [activeAcc],
            })) as bigint);
      if (liveBal < clampedDeposit) {
        onNotify({
          tone: 'warning',
          title: `Insufficient ${active.quoteInfo.symbol} balance`,
          message: `You need ${formatExactDecimal(clampedDeposit)} ${active.quoteInfo.symbol}, but your wallet holds ${fmtTokenWei(liveBal, 4)}.`,
          hint: 'Open the Testnet Faucet in the top bar to mint free testnet quote pairs.',
        });
        return;
      }

      if (active.quoteToken !== zeroAddress) {
        const currentAllow = (await publicClient.readContract({
          address: active.quoteToken,
          abi: ERC20_FAUCET_ABI,
          functionName: 'allowance',
          args: [activeAcc, active.launcher],
        })) as bigint;

        if (currentAllow < clampedDeposit) {
          const appHash = await safeWriteContract({
            walletClient,
            account: activeAcc,
            address: active.quoteToken,
            abi: ERC20_FAUCET_ABI,
            functionName: 'approve',
            args: [active.launcher, clampedDeposit],
          });
          await waitForConfirmedReceipt(appHash);
        }
      }

      const generated = previewSlices.map((amt) => ({
        amt,
        kp: createGhostNoteKeypair(),
      }));

      const hash = await safeWriteContract({
        walletClient,
        account: activeAcc,
        address: active.launcher,
        abi: LAUNCHER_ABI,
        functionName: 'contributeShielded',
        args: [
          generated.map((g) => g.kp.commitment),
          generated.map((g) => g.amt),
        ],
        value: active.quoteToken === zeroAddress ? clampedDeposit : 0n,
      });

      const rcpt = await waitForConfirmedReceipt(hash);

      let firstNoteId: number | null = null;
      let launchedVault: Address | undefined;
      for (const log of rcpt.logs) {
        if (log.address.toLowerCase() !== active.launcher.toLowerCase()) continue;
        try {
          const dec = decodeEventLog({ abi: LAUNCHER_ABI, data: log.data, topics: log.topics });
          if (dec.eventName === 'GhostTranchesCommitted') {
            firstNoteId = Number(dec.args.firstNoteId);
          } else if (dec.eventName === 'PoodfunPoolLaunched') {
            launchedVault = dec.args.vault;
          }
        } catch {
          // ignore
        }
      }

      if (firstNoteId === null) {
        const onChainCount = Number(
          await publicClient.readContract({ address: active.launcher, abi: LAUNCHER_ABI, functionName: 'noteCount' })
        );
        firstNoteId = Math.max(onChainCount - generated.length, 0);
      }

      const exactOnChain = await Promise.all(
        generated.map(async (g, idx) => {
          const id = firstNoteId! + idx;
          try {
            const [, qAmt, tAlloc] = await publicClient.readContract({
              address: active.launcher,
              abi: LAUNCHER_ABI,
              functionName: 'getNote',
              args: [BigInt(id)],
            });
            return { id, qAmt, tAlloc };
          } catch {
            return { id, qAmt: g.amt, tAlloc: 0n };
          }
        })
      );

      const newStored: StoredGhostNote[] = generated.map((g, idx) => ({
        id: `${active.launcher.toLowerCase()}:${exactOnChain[idx].id}`,
        noteId: exactOnChain[idx].id,
        launcher: active.launcher,
        vault: launchedVault,
        tokenName: active.name,
        tokenSymbol: active.symbol,
        quoteSymbol: active.quoteInfo.symbol,
        quoteAmountWei: exactOnChain[idx].qAmt.toString(),
        tokenAllocationWei: exactOnChain[idx].tAlloc.toString(),
        commitment: g.kp.commitment,
        salt: g.kp.salt,
        signerPrivateKey: g.kp.signerPrivateKey,
        signerAddress: g.kp.signerAddress,
        createdAt: Date.now(),
      }));

      setLastMintedNotes(newStored);
      const { merged, persisted } = addStoredNotes(newStored, notes);
      onNotesUpdated(merged);

      if (!persisted) {
        downloadNotesReceipt(newStored, `poodfun-${active.symbol.toLowerCase()}-notes-BACKUP.json`);
      }

      const filledAll = clampedDeposit === remainingRaise;
      onNotify({
        tone: 'success',
        title: filledAll
          ? `${active.symbol} Graduated to Live V2 AMM!`
          : `Committed ${newStored.length} Shielded Ghost Note(s)`,
        message: filledAll
          ? `100% LP target reached! 1B supply minted (800M Public V2 Pool burned LP + 200M TokenDock) & ${newStored.length} stealth keys saved.`
          : `Auto-sliced ${formatExactDecimal(clampedDeposit)} ${active.quoteInfo.symbol} into ${newStored.length} uniform Ghost Bearer Notes. Back up your receipt below.`,
      });
      await onRefreshAll();
    } catch (err) {
      onNotify(toUserNotice(err, 'Shielded LP deposit failed'));
    } finally {
      setDepositing(false);
    }
  }

  async function handleSwap() {
    if (!active || !active.launched || !isDeployedAddress(active.pool)) return;
    if (parsedSwapIn <= 0n) {
      onNotify({
        tone: 'warning',
        title: 'Enter trade amount',
        message: `Enter a positive amount to ${swapSide === 'BUY' ? 'buy' : 'sell'} ${active.symbol}.`,
      });
      return;
    }

    setSwapping(true);
    try {
      const { walletClient, account: userAddr } = await getConnectedWalletClient();
      onAccountSynced(userAddr);

      const isNative = active.quoteToken.toLowerCase() === zeroAddress;
      const minOut = (estSwapOut * BigInt(10000 - slippageBps)) / 10000n;

      if (swapSide === 'BUY') {
        // Audit LOW-1: Pre-check wallet balance BEFORE prompting ERC-20 approve()!
        const livePayBal = isNative
          ? await publicClient.getBalance({ address: userAddr })
          : ((await publicClient.readContract({
              address: active.quoteToken,
              abi: ERC20_FAUCET_ABI,
              functionName: 'balanceOf',
              args: [userAddr],
            })) as bigint);
        if (livePayBal < parsedSwapIn) {
          onNotify({
            tone: 'warning',
            title: `Insufficient ${active.quoteInfo.symbol} balance`,
            message: `You need ${formatExactDecimal(parsedSwapIn)} ${active.quoteInfo.symbol}, but your wallet holds ${fmtTokenWei(livePayBal, 4)}.`,
            hint: 'Open the Testnet Faucet in the top bar to mint free testnet quote assets.',
          });
          return;
        }
        if (!isNative) {
          const allowance = (await publicClient.readContract({
            address: active.quoteToken,
            abi: ERC20_FAUCET_ABI,
            functionName: 'allowance',
            args: [userAddr, active.pool],
          })) as bigint;
          if (allowance < parsedSwapIn) {
            const appHash = await safeWriteContract({
              walletClient,
              account: userAddr,
              address: active.quoteToken,
              abi: ERC20_FAUCET_ABI,
              functionName: 'approve',
              args: [active.pool, parsedSwapIn],
            });
            await waitForConfirmedReceipt(appHash);
          }
        }
        if (buyMode === 'zkPrivate') {
          // TRUE Unlinkable Groth16 ZK-SNARK Shielded Buy into Depth-16 Poseidon Merkle Tree!
          const zkPoolAddr = getZkPoolAddress();
          if (!isDeployedAddress(zkPoolAddr)) {
            throw new Error('ZK Shielded Pool v3.1.0 is not yet deployed on this network manifest.');
          }
          const tokenSecrets = generateZkNoteSecrets();
          const rewardSecrets = generateZkNoteSecrets();

          // Audit CRITICAL-2: Write-ahead persist ZK secrets BEFORE broadcasting tx (zero fund loss on crash/refresh!)
          const pendingTokId = `pending:tok:${Date.now()}`;
          const pendingRewId = `pending:rew:${Date.now()}`;
          savePendingZkEntries([
            {
              id: pendingTokId,
              action: 'BUY',
              kind: 'TOKEN',
              zkPool: zkPoolAddr,
              token: active.token,
              vault: active.vault,
              pool: active.pool,
              tokenName: active.name,
              tokenSymbol: active.symbol,
              quoteSymbol: active.quoteInfo.symbol,
              secret: tokenSecrets.secret.toString(),
              nullifier: tokenSecrets.nullifier.toString(),
              buyerAddress: userAddr,
              createdAt: Date.now(),
            },
            {
              id: pendingRewId,
              action: 'BUY',
              kind: 'REWARD',
              zkPool: zkPoolAddr,
              token: active.token,
              vault: active.vault,
              pool: active.pool,
              tokenName: active.name,
              tokenSymbol: active.symbol,
              quoteSymbol: active.quoteInfo.symbol,
              secret: rewardSecrets.secret.toString(),
              nullifier: rewardSecrets.nullifier.toString(),
              buyerAddress: userAddr,
              createdAt: Date.now(),
            },
          ]);

          const txHash = await safeWriteContract({
            walletClient,
            account: userAddr,
            address: active.pool,
            abi: AMM_POOL_ABI,
            functionName: 'buyShieldedZk',
            args: [parsedSwapIn, minOut, tokenSecrets.secretHash, rewardSecrets.secretHash],
            value: isNative ? parsedSwapIn : 0n,
          });
          const rcpt = await waitForConfirmedReceipt(txHash);
          let tokenLeafIndex: number | null = null;
          let rewardLeafIndex: number | null = null;
          let tokenCommitment = 0n;
          let rewardCommitment = 0n;
          let tokensShielded = 0n;
          let rewardShares = 0n;

          for (const log of rcpt.logs) {
            try {
              if (log.address.toLowerCase() === active.pool.toLowerCase()) {
                const dec = decodeEventLog({ abi: AMM_POOL_ABI, data: log.data, topics: log.topics });
                if (dec.eventName === 'ZkShieldedBuy') {
                  tokenLeafIndex = Number(dec.args.tokenLeafIndex);
                  rewardLeafIndex = Number(dec.args.rewardLeafIndex);
                  tokenCommitment = dec.args.tokenCommitment;
                  rewardCommitment = dec.args.rewardCommitment;
                  tokensShielded = dec.args.tokensShielded;
                  rewardShares = dec.args.rewardShares;
                }
              } else if (log.address.toLowerCase() === zkPoolAddr.toLowerCase()) {
                const dec = decodeEventLog({ abi: ZK_POOL_ABI, data: log.data, topics: log.topics });
                if (dec.eventName === 'TokensShielded' && tokenLeafIndex === null) {
                  tokenLeafIndex = Number(dec.args.leafIndex);
                  tokenCommitment = dec.args.commitment;
                  tokensShielded = dec.args.amount;
                } else if (dec.eventName === 'RewardNoteMinted' && rewardLeafIndex === null) {
                  rewardLeafIndex = Number(dec.args.leafIndex);
                  rewardCommitment = dec.args.commitment;
                  rewardShares = dec.args.rewardShares;
                }
              }
            } catch {
              // ignore non-matching logs
            }
          }

          const nowMs = Date.now();
          const toSave = [
            ...(tokenLeafIndex !== null && tokensShielded > 0n
              ? [
                  {
                    id: `${zkPoolAddr.toLowerCase()}:TOKEN:${tokenLeafIndex}`,
                    kind: 'TOKEN' as const,
                    chainId: CHAIN_ID,
                    zkPool: zkPoolAddr,
                    token: active.token,
                    vault: active.vault,
                    pool: active.pool,
                    tokenName: active.name,
                    tokenSymbol: active.symbol,
                    quoteSymbol: active.quoteInfo.symbol,
                    leafIndex: tokenLeafIndex,
                    commitment: tokenCommitment.toString(),
                    secret: tokenSecrets.secret.toString(),
                    nullifier: tokenSecrets.nullifier.toString(),
                    amountWei: tokensShielded.toString(),
                    quoteSpentWei: parsedSwapIn.toString(),
                    buyerAddress: userAddr,
                    txHash,
                    createdAt: nowMs,
                  },
                ]
              : []),
            ...(rewardLeafIndex !== null && rewardShares > 0n
              ? [
                  {
                    id: `${zkPoolAddr.toLowerCase()}:REWARD:${rewardLeafIndex}`,
                    kind: 'REWARD' as const,
                    chainId: CHAIN_ID,
                    zkPool: zkPoolAddr,
                    token: active.token,
                    vault: active.vault,
                    pool: active.pool,
                    tokenName: active.name,
                    tokenSymbol: active.symbol,
                    quoteSymbol: active.quoteInfo.symbol,
                    leafIndex: rewardLeafIndex,
                    commitment: rewardCommitment.toString(),
                    secret: rewardSecrets.secret.toString(),
                    nullifier: rewardSecrets.nullifier.toString(),
                    amountWei: rewardShares.toString(),
                    quoteSpentWei: parsedSwapIn.toString(),
                    buyerAddress: userAddr,
                    txHash,
                    createdAt: nowMs + 1,
                  },
                ]
              : []),
          ];

          const { merged, persisted } = addStoredZkNotes(toSave);
          clearPendingZkEntries([pendingTokId, pendingRewId]);
          if (!persisted && toSave.length > 0) {
            downloadZkNotesBackup(merged, `poodfun-zk-BACKUP-${active.symbol.toLowerCase()}.json`);
          }

          setLastZkLeafIdx(tokenLeafIndex);
          fetchGlobalZkAnonymitySet(zkPoolAddr).then((r) => setGlobalZkLeaves(r.leafCount)).catch(() => {});
          onNotify({
            tone: 'success',
            title: `Groth16 ZK Buy Shielded (Merkle Leaf #${tokenLeafIndex ?? '?'})!`,
            message: `${fmtTokenWei(tokensShielded || estSwapOut, 2)} $${active.symbol} (whole-token quantized) + ERC-4626 ZK Quote Rewards locked in Depth-16 Merkle Tree!`,
          });
        } else {
          const txHash = await safeWriteContract({
            walletClient,
            account: userAddr,
            address: active.pool,
            abi: AMM_POOL_ABI,
            functionName: 'swapBuy',
            args: [parsedSwapIn, minOut],
            value: isNative ? parsedSwapIn : 0n,
          });
          await waitForConfirmedReceipt(txHash);
          setLastZkLeafIdx(null);
          onNotify({
            tone: 'success',
            title: `Bought $${active.symbol} on Live V2 Pool`,
            message: `2.0% fee routed (50% Creator · 40% Trader Rewards · 10% Platform · 10% Burn · 5% Flap) + your wallet earned Direct Trader Rewards!`,
          });
        }
      } else {
        const allowance = (await publicClient.readContract({
          address: active.token,
          abi: ERC20_FAUCET_ABI,
          functionName: 'allowance',
          args: [userAddr, active.pool],
        })) as bigint;
        if (allowance < parsedSwapIn) {
          const appHash = await safeWriteContract({
            walletClient,
            account: userAddr,
            address: active.token,
            abi: ERC20_FAUCET_ABI,
            functionName: 'approve',
            args: [active.pool, parsedSwapIn],
          });
          await waitForConfirmedReceipt(appHash);
        }
        const txHash = await safeWriteContract({
          walletClient,
          account: userAddr,
          address: active.pool,
          abi: AMM_POOL_ABI,
          functionName: 'swapSell',
          args: [parsedSwapIn, minOut],
        });
        await waitForConfirmedReceipt(txHash);
        onNotify({
          tone: 'success',
          title: `Sold $${active.symbol} for ${active.quoteInfo.symbol}`,
          message: `Swap settled on-chain with clean 2.0% all-in-one fee.`,
        });
      }

      await triggerHistorySync({ pool: active.pool, force: true });
      await onRefreshAll();
      const d1Fresh = await fetchPersistedPoolHistory(active.pool, true);
      if (d1Fresh && d1Fresh.persisted) {
        setD1Persisted(true);
        setSwaps(d1Fresh.swaps);
        setPersistedCandles(d1Fresh.candles);
        if (d1Fresh.holders.length > 0) setHolders(d1Fresh.holders);
      } else {
        const freshSwaps = await fetchPoolSwaps(active.pool);
        setSwaps(freshSwaps);
      }
    } catch (err) {
      onNotify(toUserNotice(err, `V2 ${swapSide.toLowerCase()} failed`));
    } finally {
      setSwapping(false);
    }
  }

  async function handleVaultRoleClaim(role: 'direct' | 'platform') {
    if (!active || !isDeployedAddress(active.vault)) return;
    setClaimingRole(role);
    try {
      const { walletClient, account: userAddr } = await getConnectedWalletClient();
      onAccountSynced(userAddr);

      const fnName = role === 'direct' ? 'claimDirectReward' : 'claimPlatform';
      const hash = await safeWriteContract({
        walletClient,
        account: userAddr,
        address: active.vault,
        abi: VAULT_ABI,
        functionName: fnName,
        args: role === 'platform' ? [] : [userAddr],
      });
      await waitForConfirmedReceipt(hash);
      onNotify({
        tone: 'success',
        title: role === 'direct' ? `Claimed $${active.symbol} Trader Rewards` : 'Claimed 10% Platform Treasury Fee',
        message:
          role === 'platform'
            ? 'Accrued 10% platform vault share transferred to Platform Treasury.'
            : 'Your 40% quote fee rewards and liquidity-guarded 150M reward tokens were sent to your wallet.',
      });
      await onRefreshAll();
    } catch (err) {
      onNotify(toUserNotice(err, `Could not claim ${role} payout`));
    } finally {
      setClaimingRole(null);
    }
  }

  const openPriceQuote = Number(formatEther(active.targetRaise)) / 800_000_000;
  const spotQuote = active.launched ? Number(formatEther(active.spotPriceQuotePerToken)) : openPriceQuote;
  const spotUsd = spotQuote * active.quoteInfo.priceUsd;
  const openUsd = openPriceQuote * active.quoteInfo.priceUsd;
  const priceDeltaPct = active.launched && openUsd > 0 ? ((spotUsd - openUsd) / openUsd) * 100 : 0;
  const mcapUsd = spotUsd * 1_000_000_000;

  const isPlatform = Boolean(account && account.toLowerCase() === active.platformTreasury.toLowerCase());

  const simPoolTokensM = (800 * simPoolDepthPct) / 100;
  const simPoodfunCapM = simPoolTokensM * 0.02;
  const simNaiveDumpDrop = (1 - Math.pow(simPoolTokensM / (simPoolTokensM + 20), 2)) * 100;
  const simPoodfunMaxDrop = (1 - Math.pow(1 / 1.02, 2)) * 100;

  const buyCount = swaps.filter((s) => s.isBuy).length;
  const sellCount = swaps.length - buyCount;
  const buyPct = swaps.length > 0 ? Math.round((buyCount / swaps.length) * 100) : 50;
  const filteredSwaps = useMemo(() => {
    const rev = [...swaps].reverse();
    if (tradeSideFilter === 'BUY') return rev.filter((s) => s.isBuy);
    if (tradeSideFilter === 'SELL') return rev.filter((s) => !s.isBuy);
    return rev;
  }, [swaps, tradeSideFilter]);

  const payMaxBal =
    swapSide === 'BUY' ? balances[active.quoteInfo.symbol] ?? 0n : userTokenBal;

  const contractAddr = active.launched ? active.token : active.launcher;
  const activeNotesCount = notes.filter((n) => n.launcher.toLowerCase() === active.launcher.toLowerCase()).length;

  return (
    <div className="space-y-3">
      {/* Compact Market Switcher Pills */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
        {launches.map((l) => {
          const isCur = l.launcher.toLowerCase() === active.launcher.toLowerCase();
          return (
            <button
              key={l.launcher}
              type="button"
              onClick={() => onSelectLaunch(l.launcher)}
              className={`shrink-0 inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                isCur
                  ? 'border-[#52e3be]/50 bg-[#222c45] text-[#f7f9ff]'
                  : 'border-[#27324a] bg-[#121827] text-[#8391ae] hover:border-[#3d4e70] hover:text-[#f7f9ff]'
              }`}
            >
              <TokenAvatar
                src={l.image}
                symbol={l.symbol}
                accent={l.accent}
                sizeClass="h-4 w-4"
                roundedClass="rounded-full"
                textClass="text-[7px]"
              />
              <span className="font-semibold">${l.symbol}</span>
              <span className="inline-flex items-center gap-1 text-[10px] text-[#8391ae]">
                <QuoteLogo symbol={l.quoteInfo.symbol} size={13} />
                {l.quoteInfo.symbol}
              </span>
            </button>
          );
        })}
      </div>

      {/* 1. Compact Sticky-Style Pair HUD Header Bar (exact usepod.fun 66px HUD anatomy) */}
      <div className="poodfun-card rounded-[14px] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-4">
        {/* Left Identity Cluster */}
        <div className="flex items-center gap-3 min-w-0">
          {onBackToDiscover && (
            <button
              type="button"
              onClick={onBackToDiscover}
              aria-label="Back to Discover"
              className="h-8 w-8 rounded-lg border border-[#27324a] bg-[#0b101b] text-[#bcc6dc] hover:border-[#3d4e70] hover:text-[#f7f9ff] inline-flex items-center justify-center shrink-0 transition-colors"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          )}

          <div className="relative shrink-0">
            <TokenAvatar
              src={active.image}
              symbol={active.symbol}
              accent={active.accent}
              sizeClass="h-[42px] w-[42px]"
              roundedClass="rounded-xl"
              textClass="text-xs"
            />
            <span
              title={`${active.quoteInfo.name} (${active.quoteInfo.symbol})`}
              className="absolute -bottom-1 -right-1 rounded-full ring-2 ring-[#121827] bg-[#121827]"
            >
              <QuoteLogo symbol={active.quoteInfo.symbol} size={18} />
            </span>
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[18px] font-semibold tracking-[-0.025em] text-[#f7f9ff] leading-none">
                {active.symbol}{' '}
                <span className="text-[#8391ae] font-normal text-[14px]">/{active.quoteInfo.symbol}</span>
              </h2>
              <span
                className={`inline-flex items-center gap-1 h-[22px] rounded-full px-2.5 text-[11px] font-semibold ${
                  active.launched
                    ? 'bg-[#48dfa8]/14 text-[#48dfa8]'
                    : isExpired
                      ? 'bg-[#fbbf24]/14 text-[#fbbf24]'
                      : 'bg-[#5cc8f5]/14 text-[#5cc8f5]'
                }`}
              >
                {active.launched ? (
                  <>
                    <CheckCircle2 className="h-3 w-3" /> Live V2
                  </>
                ) : isExpired ? (
                  <>
                    <Clock className="h-3 w-3" /> Expired
                  </>
                ) : (
                  <>
                    <span className="inline-block w-5 h-1.5 rounded-full bg-[#0b101b] overflow-hidden mr-0.5">
                      <span
                        className="block h-full bg-[#5cc8f5] rounded-full"
                        style={{ width: `${Math.max(fillPct, 8)}%` }}
                      />
                    </span>
                    Curve {fillPct.toFixed(0)}%
                  </>
                )}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2 mt-1 text-[11.5px] text-[#8391ae]">
              <span className="truncate max-w-[160px]">{active.name}</span>
              <span>·</span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(contractAddr).catch(() => {});
                  setCopiedCa(true);
                  setTimeout(() => setCopiedCa(false), 1600);
                }}
                className="inline-flex items-center gap-1 font-mono-num text-[#bcc6dc] hover:text-[#f7f9ff] transition-colors"
              >
                {shortAddr(contractAddr, 5, 4)}
                {copiedCa ? <Check className="h-3 w-3 text-[#48dfa8]" /> : <Copy className="h-3 w-3" />}
              </button>
              {active.twitter && (
                <a href={active.twitter} target="_blank" rel="noreferrer" aria-label="X" className="hover:text-[#f7f9ff] transition-colors">
                  <XBrandIcon className="h-3 w-3" />
                </a>
              )}
              {active.telegram && (
                <a href={active.telegram} target="_blank" rel="noreferrer" aria-label="Telegram" className="hover:text-[#38bdf8] transition-colors">
                  <TelegramBrandIcon className="h-3 w-3" />
                </a>
              )}
              {active.website && (
                <a href={active.website} target="_blank" rel="noreferrer" aria-label="Website" className="hover:text-[#52e3be] transition-colors">
                  <WebsiteIcon className="h-3 w-3" />
                </a>
              )}
            </div>
          </div>
        </div>

        {/* Center Price + Right KPI Strip (exact usepod.fun horizontal rhythm) */}
        <div className="flex flex-wrap items-center gap-5">
          <div className="sm:border-l sm:border-[#27324a] sm:pl-4">
            <p className="text-[20px] font-semibold tracking-[-0.025em] tabular-nums text-[#f7f9ff] leading-tight">
              {formatUsdPrice(spotUsd)}
            </p>
            <p
              className={`text-[11.5px] font-medium tabular-nums ${
                !active.launched ? 'text-[#5cc8f5]' : priceDeltaPct >= 0 ? 'text-[#48dfa8]' : 'text-[#fb7185]'
              }`}
            >
              {active.launched
                ? `${priceDeltaPct >= 0 ? '+' : ''}${priceDeltaPct.toFixed(2)}% vs open`
                : 'Projected V2 open'}
            </p>
          </div>

          <dl className="flex flex-wrap items-center gap-5 text-xs tabular-nums">
            <div>
              <dt className="text-[11px] text-[#8391ae]">Market cap</dt>
              <dd className="text-[13.5px] font-semibold text-[#f7f9ff]">${fmtCompact(mcapUsd, 1)}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-[#8391ae]">{active.launched ? 'V2 Liquidity' : 'Shielded LP'}</dt>
              <dd className="text-[13.5px] font-semibold text-[#f7f9ff] inline-flex items-center gap-1">
                <QuoteLogo symbol={active.quoteInfo.symbol} size={13} />
                {fmtTokenWei(active.launched ? active.reserveQuote : active.raised, 3)}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-[#8391ae]">Anti-Dump</dt>
              <dd className="text-[13.5px] font-semibold text-[#48dfa8]">&le;2.0%/24h</dd>
            </div>
            <div>
              <dt className="text-[11px] text-[#8391ae]">Tax</dt>
              <dd className="text-[13.5px] font-semibold text-[#f7f9ff]">2.0%</dd>
            </div>
            <div>
              <dt className="text-[11px] text-[#8391ae]">Quote</dt>
              <dd className="text-[13.5px] font-semibold text-[#f7f9ff] inline-flex items-center gap-1">
                <QuoteLogo symbol={active.quoteInfo.symbol} size={14} />
                ${active.quoteInfo.priceUsd}
              </dd>
            </div>
          </dl>

          <a
            href={`${BSCSCAN_BASE}/address/${active.launched ? active.vault : active.launcher}`}
            target="_blank"
            rel="noreferrer"
            title="View on BscScan Testnet"
            className="h-8 px-2.5 rounded-lg border border-[#27324a] bg-[#0b101b] text-[11px] text-[#bcc6dc] hover:border-[#3d4e70] hover:text-[#f7f9ff] inline-flex items-center gap-1 transition-colors"
          >
            BscScan <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>

      {/* 2. Pro 2-Column Trading Terminal Workspace (minmax(0,1fr) + 356px right rail) */}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_356px] gap-3 items-start">
        {/* LEFT MAIN COLUMN: Chart + Tabbed Activity / Protocol Intelligence Panel */}
        <div className="space-y-3 min-w-0">
          {!active.launched ? (
            <>
              <VirtualCurveChart
                raised={active.raised}
                targetRaise={active.targetRaise}
                previewDeposit={clampedDeposit}
                quoteSymbol={active.quoteInfo.symbol}
              />

              {/* Committed Ghost Bearer Notes Table */}
              <div className="poodfun-card rounded-[14px] overflow-hidden">
                <div className="flex items-center justify-between px-4 py-3 border-b border-[#27324a]">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-semibold text-[#f7f9ff]">
                      Committed Ghost Bearer Notes
                    </span>
                    <span className="rounded-md bg-[#222c45] px-1.5 py-0.5 font-mono-num text-[11px] text-[#52e3be]">
                      {active.noteCount}
                    </span>
                  </div>
                  <span className="text-[11px] text-[#8391ae]">EIP-712 commitments · zero donor link</span>
                </div>

                {active.notes.length === 0 ? (
                  <p className="text-xs text-[#8391ae] py-8 text-center">
                    No tranches committed yet. Be the earliest shielded LP donor on the curve!
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="text-[11px] text-[#8391ae] border-b border-[#27324a] bg-[#0e1422]">
                        <tr>
                          <th className="py-2 pl-4 pr-3 font-medium">Note</th>
                          <th className="py-2 px-3 font-medium">Stealth Commitment Hash</th>
                          <th className="py-2 px-3 text-right font-medium">LP Tranche</th>
                          <th className="py-2 pl-3 pr-4 text-right font-medium">Curve Allocation</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#27324a]/60 font-mono-num">
                        {active.notes.map((n) => (
                          <tr key={n.noteId} className="hover:bg-[#192135] transition-colors">
                            <td className="py-2 pl-4 pr-3 text-[#52e3be]">#{n.noteId}</td>
                            <td className="py-2 px-3 text-[#bcc6dc]">{shortAddr(n.commitment, 12, 8)}</td>
                            <td className="py-2 px-3 text-right text-[#f7f9ff]">
                              <span className="inline-flex items-center gap-1 justify-end">
                                <QuoteLogo symbol={active.quoteInfo.symbol} size={13} />
                                {fmtTokenWei(n.quoteAmount, 4)} {active.quoteInfo.symbol}
                              </span>
                            </td>
                            <td className="py-2 pl-3 pr-4 text-right text-[#5cc8f5]">
                              {fmtTokenWei(n.tokenAllocation, 2)} {active.symbol}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <OhlcChart
                swaps={swaps}
                persistedCandles={persistedCandles}
                d1Persisted={d1Persisted}
                openPriceQuote={openPriceQuote}
                quotePriceUsd={active.quoteInfo.priceUsd}
                quoteSymbol={active.quoteInfo.symbol}
                tokenSymbol={active.symbol}
                launchedAt={active.launchedAt}
              />

              {/* Bottom Tabbed Terminal Activity & Protocol Intelligence Panel */}
              <div className="poodfun-card rounded-[14px] overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[#27324a]">
                  <div className="flex items-center gap-1 overflow-x-auto">
                    {(
                      [
                        ['trades', 'Trades', swaps.length],
                        ['holders', 'Holders', holders.length],
                        ['info', 'Token Info', null],
                        ['guard', 'Liquidity Guard', '≤2%'],
                        ['vault', '2% Fee & Rewards', null],
                        ['dock', 'TokenDock', '200M'],
                      ] as const
                    ).map(([k, lbl, badge]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setBottomTab(k)}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-medium whitespace-nowrap transition-colors ${
                          bottomTab === k
                            ? 'bg-[#222c45] text-[#f7f9ff]'
                            : 'text-[#8391ae] hover:text-[#bcc6dc]'
                        }`}
                      >
                        {lbl}
                        {badge !== null && (
                          <span className="font-mono-num text-[10.5px] text-[#8391ae]">{badge}</span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>

                {/* TAB 1: Dense Tape Trades Table (exact usepod.fun 28px-row tape) */}
                {bottomTab === 'trades' && (
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[#27324a]/70 bg-[#0e1422]">
                      <div className="inline-flex items-center rounded-lg border border-[#27324a] bg-[#0b101b] p-0.5 text-[11px] font-medium">
                        {(['ALL', 'BUY', 'SELL'] as const).map((side) => (
                          <button
                            key={side}
                            type="button"
                            onClick={() => setTradeSideFilter(side)}
                            className={`rounded-md px-2.5 py-1 transition-colors ${
                              tradeSideFilter === side
                                ? 'bg-[#222c45] text-[#f7f9ff]'
                                : 'text-[#8391ae] hover:text-[#bcc6dc]'
                            }`}
                          >
                            {side === 'ALL' ? 'Both' : side === 'BUY' ? 'Buys' : 'Sells'}
                          </button>
                        ))}
                      </div>

                      <div className="flex items-center gap-2 font-mono-num text-[11px]">
                        <span className="text-[#8391ae]">{swaps.length} swaps</span>
                        <span className="text-[#27324a]">·</span>
                        <span className="text-[#48dfa8]">{buyPct}%</span>
                        <span className="text-[#8391ae]">/</span>
                        <span className="text-[#fb7185]">{100 - buyPct}%</span>
                      </div>
                    </div>

                    {filteredSwaps.length === 0 ? (
                      <p className="text-xs text-[#8391ae] py-8 text-center">
                        No swaps matching this filter yet. Execute a trade on the right to see live on-chain logs!
                      </p>
                    ) : (
                      <div className="overflow-x-auto max-h-[360px] overflow-y-auto">
                        <table className="w-full text-left text-[12px]">
                          <thead className="sticky top-0 text-[11px] text-[#8391ae] border-b border-[#27324a] bg-[#0e1422]">
                            <tr>
                              <th className="py-2 pl-4 pr-2 font-medium">Type</th>
                              <th className="py-2 px-2 text-right font-medium">Value (USD)</th>
                              <th className="py-2 px-2 text-right font-medium">{active.quoteInfo.symbol}</th>
                              <th className="py-2 px-2 text-right font-medium">{active.symbol}</th>
                              <th className="py-2 px-2 font-medium">Trader</th>
                              <th className="py-2 pl-2 pr-4 text-right font-medium">Tx</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#27324a]/50 font-mono-num">
                            {filteredSwaps.slice(0, 25).map((s) => {
                              const usdVal = Number(formatEther(s.quoteDelta)) * active.quoteInfo.priceUsd;
                              return (
                                <tr key={`${s.txHash}-${s.logIndex}`} className="hover:bg-[#192135] transition-colors">
                                  <td className="py-2 pl-4 pr-2">
                                    <span
                                      className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                        s.isBuy
                                          ? 'bg-[#48dfa8]/14 text-[#48dfa8]'
                                          : 'bg-[#fb7185]/14 text-[#fb7185]'
                                      }`}
                                    >
                                      {s.isBuy ? 'Buy' : 'Sell'}
                                    </span>
                                  </td>
                                  <td
                                    className={`py-2 px-2 text-right font-medium ${
                                      s.isBuy ? 'text-[#48dfa8]' : 'text-[#fb7185]'
                                    }`}
                                  >
                                    ${fmtCompact(usdVal, 2)}
                                  </td>
                                  <td className="py-2 px-2 text-right text-[#f7f9ff]">
                                    <span className="inline-flex items-center gap-1 justify-end">
                                      <QuoteLogo symbol={active.quoteInfo.symbol} size={12} />
                                      {fmtTokenWei(s.quoteDelta, 4)}
                                    </span>
                                  </td>
                                  <td className="py-2 px-2 text-right text-[#bcc6dc]">{fmtTokenWei(s.tokenDelta, 1)}</td>
                                  <td className="py-2 px-2 text-[#8391ae]">{shortAddr(s.trader, 5, 4)}</td>
                                  <td className="py-2 pl-2 pr-4 text-right">
                                    <a
                                      href={`${BSCSCAN_BASE}/tx/${s.txHash}`}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="text-[#5cc8f5] hover:underline"
                                    >
                                      {shortAddr(s.txHash, 5, 4)}
                                    </a>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                {/* TAB 2: Live On-Chain Holders Distribution */}
                {bottomTab === 'holders' && (
                  <div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 p-3 border-b border-[#27324a]/70 bg-[#0e1422] text-xs">
                      <div className="rounded-xl bg-[#0b101b] border border-[#27324a] px-3 py-2">
                        <p className="text-[10.5px] text-[#8391ae] inline-flex items-center gap-1">
                          <Users className="h-3 w-3 text-[#52e3be]" /> Total Holders
                        </p>
                        <p className="font-mono-num text-sm font-semibold text-[#f7f9ff] mt-0.5">
                          {loadingHolders && holders.length === 0 ? '…' : holders.length}
                        </p>
                      </div>
                      <div className="rounded-xl bg-[#0b101b] border border-[#27324a] px-3 py-2">
                        <p className="text-[10.5px] text-[#8391ae]">Public / Stealth Wallets</p>
                        <p className="font-mono-num text-sm font-semibold text-[#5cc8f5] mt-0.5">
                          {holders.filter((h) => h.tag === 'HOLDER').length}
                        </p>
                      </div>
                      <div className="rounded-xl bg-[#0b101b] border border-[#27324a] px-3 py-2">
                        <p className="text-[10.5px] text-[#8391ae]">V2 Pool Reserve</p>
                        <p className="font-mono-num text-sm font-semibold text-[#48dfa8] mt-0.5">
                          {(holders.find((h) => h.tag === 'V2_POOL')?.percent ?? 0).toFixed(2)}%
                        </p>
                      </div>
                      <div className="rounded-xl bg-[#0b101b] border border-[#27324a] px-3 py-2">
                        <p className="text-[10.5px] text-[#8391ae]">Top 10 Non-Pool Share</p>
                        <p className="font-mono-num text-sm font-semibold text-[#f7f9ff] mt-0.5">
                          {holders
                            .filter((h) => h.tag !== 'V2_POOL' && h.tag !== 'ZK_POOL' && h.tag !== 'TOKEN_DOCK')
                            .slice(0, 10)
                            .reduce((a, h) => a + h.percent, 0)
                            .toFixed(2)}
                          %
                        </p>
                      </div>
                    </div>

                    {loadingHolders && holders.length === 0 ? (
                      <div className="py-10 text-center text-xs text-[#8391ae] flex items-center justify-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin text-[#52e3be]" />
                        Scanning live on-chain ERC-20 holders…
                      </div>
                    ) : holders.length === 0 ? (
                      <p className="text-xs text-[#8391ae] py-8 text-center">No on-chain holders indexed yet.</p>
                    ) : (
                      <div className="overflow-x-auto max-h-[400px] overflow-y-auto">
                        <table className="w-full text-left text-[12px]">
                          <thead className="sticky top-0 text-[11px] text-[#8391ae] border-b border-[#27324a] bg-[#0e1422]">
                            <tr>
                              <th className="py-2 pl-4 pr-2 font-medium">#</th>
                              <th className="py-2 px-2 font-medium">Holder Address</th>
                              <th className="py-2 px-2 font-medium">Role</th>
                              <th className="py-2 px-2 text-right font-medium">Balance ({active.symbol})</th>
                              <th className="py-2 px-2 text-right font-medium">Value (USD)</th>
                              <th className="py-2 pl-2 pr-4 text-right font-medium">% Supply</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#27324a]/50 font-mono-num">
                            {holders.slice(0, 120).map((h, i) => {
                              const usdVal = Number(formatEther(h.balance)) * spotUsd;
                              return (
                                <tr key={h.address} className="hover:bg-[#192135] transition-colors">
                                  <td className="py-2 pl-4 pr-2 text-[#8391ae]">{i + 1}</td>
                                  <td className="py-2 px-2">
                                    <a
                                      href={`${BSCSCAN_BASE}/address/${h.address}`}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="text-[#f7f9ff] hover:text-[#52e3be] inline-flex items-center gap-1"
                                    >
                                      {shortAddr(h.address, 7, 5)}
                                      <ExternalLink className="h-2.5 w-2.5 text-[#8391ae]" />
                                    </a>
                                  </td>
                                  <td className="py-2 px-2">
                                    {h.tag === 'V2_POOL' ? (
                                      <span className="rounded bg-[#48dfa8]/15 border border-[#48dfa8]/30 px-1.5 py-0.5 text-[10px] font-sans font-semibold text-[#9af4d8]">
                                        V2 Pool · LP Burned
                                      </span>
                                    ) : h.tag === 'ZK_POOL' ? (
                                      <span className="rounded bg-[#52e3be]/18 border border-[#52e3be]/40 px-1.5 py-0.5 text-[10px] font-sans font-semibold text-[#9af4d8]">
                                        Groth16 ZK Pool
                                      </span>
                                    ) : h.tag === 'TOKEN_DOCK' ? (
                                      <span className="rounded bg-[#5cc8f5]/15 border border-[#5cc8f5]/30 px-1.5 py-0.5 text-[10px] font-sans font-semibold text-[#7dd3fc]">
                                        TokenDock Guard
                                      </span>
                                    ) : h.tag === 'CREATOR' ? (
                                      <span className="rounded bg-[#fbbf24]/15 border border-[#fbbf24]/30 px-1.5 py-0.5 text-[10px] font-sans font-semibold text-[#fde68a]">
                                        Creator
                                      </span>
                                    ) : (
                                      <span className="rounded bg-white/[0.04] border border-[#27324a] px-1.5 py-0.5 text-[10px] font-sans text-[#bcc6dc]">
                                        Stealth / Holder
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-2 px-2 text-right text-[#f7f9ff]">{fmtTokenWei(h.balance, 2)}</td>
                                  <td className="py-2 px-2 text-right text-[#48dfa8]">${fmtCompact(usdVal, 2)}</td>
                                  <td className="py-2 pl-2 pr-4 text-right">
                                    <div className="inline-flex items-center justify-end gap-2">
                                      <span className="w-12 h-1.5 rounded-full bg-[#0b101b] overflow-hidden hidden sm:inline-block">
                                        <span
                                          className="block h-full rounded-full bg-gradient-to-r from-[#52e3be] to-[#5cc8f5]"
                                          style={{ width: `${Math.min(Math.max(h.percent, 1.5), 100)}%` }}
                                        />
                                      </span>
                                      <span className="text-[#bcc6dc] min-w-[46px] text-right">
                                        {h.percent.toFixed(2)}%
                                      </span>
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                {/* TAB 3: Complete Token Info & Security Audit Card */}
                {bottomTab === 'info' && (
                  <div className="p-4 space-y-4 text-xs">
                    <div className="flex flex-wrap items-start justify-between gap-4 pb-3 border-b border-[#27324a]/70">
                      <div className="flex items-start gap-3 max-w-xl">
                        <TokenAvatar
                          src={active.image}
                          symbol={active.symbol}
                          accent={active.accent}
                          sizeClass="h-12 w-12"
                          roundedClass="rounded-2xl"
                        />
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-bold text-[#f7f9ff]">
                              {active.name} <span className="font-mono-num text-[#8391ae]">(${active.symbol})</span>
                            </h3>
                            <span className="rounded-full bg-[#52e3be]/14 border border-[#52e3be]/30 px-2 py-0.5 text-[10px] font-semibold text-[#9af4d8]">
                              {active.category}
                            </span>
                          </div>
                          <p className="text-[12px] text-[#bcc6dc] leading-relaxed">{active.tagline}</p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        {active.twitter && (
                          <a
                            href={active.twitter}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#27324a] bg-[#0b101b] px-2.5 py-1.5 text-[11px] text-[#f7f9ff] hover:border-[#3d4e70]"
                          >
                            <XBrandIcon className="h-3 w-3" /> X
                          </a>
                        )}
                        {active.telegram && (
                          <a
                            href={active.telegram}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#27324a] bg-[#0b101b] px-2.5 py-1.5 text-[11px] text-[#38bdf8] hover:border-[#3d4e70]"
                          >
                            <TelegramBrandIcon className="h-3 w-3" /> Telegram
                          </a>
                        )}
                        {active.website && (
                          <a
                            href={active.website}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#27324a] bg-[#0b101b] px-2.5 py-1.5 text-[11px] text-[#52e3be] hover:border-[#3d4e70]"
                          >
                            <WebsiteIcon className="h-3 w-3" /> Website
                          </a>
                        )}
                      </div>
                    </div>

                    {/* Security & Tokenomics Checkboxes */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      {[
                        ['Total Supply', '1,000,000,000 Fixed', 'Mint permanently locked'],
                        ['V2 Pool LP', '80% · 100% Burned', 'Zero rug-pull LP withdrawal'],
                        ['Anti-Dump Guard', '≤ 2.00% / 24h', 'Synced to live V2 reserve'],
                        ['Trading Fee', '2.0% All-in-One', '50% Creator · 40% Traders · 10% Plat'],
                      ].map(([label, val, sub]) => (
                        <div key={label} className="rounded-xl bg-[#0b101b] border border-[#27324a] p-3">
                          <p className="text-[10.5px] text-[#8391ae] inline-flex items-center gap-1">
                            <Info className="h-3 w-3 text-[#52e3be]" /> {label}
                          </p>
                          <p className="font-mono-num text-[12.5px] font-semibold text-[#f7f9ff] mt-0.5">{val}</p>
                          <p className="text-[10.5px] text-[#8391ae] mt-0.5">{sub}</p>
                        </div>
                      ))}
                    </div>

                    {/* Verified On-Chain Contract Addresses */}
                    <div className="rounded-xl bg-[#0b101b] border border-[#27324a] divide-y divide-[#27324a]/60">
                      {(
                        [
                          ['Token Contract', active.token, true],
                          ['V2 AMM Pool', active.pool, true],
                          ...(isDeployedAddress(DEPLOYED.zkPrivacy?.PoodfunZkShieldedPool)
                            ? [['Groth16 ZK Shielded Pool', DEPLOYED.zkPrivacy!.PoodfunZkShieldedPool!, true] as [string, string, boolean]]
                            : []),
                          ['Ghost Vault (Flap IStrategy)', active.vault, false],
                          ['Flap Ghost Launcher', active.launcher, false],
                          ['TokenDock Custody (200M)', DEPLOYED.interactiveTestnet.PoodfunTestnetTokenDock, true],
                          ['Creator Wallet', active.creator, false],
                        ] as [string, string, boolean][]
                      ).map(([lbl, addr, hasSourcify]) => (
                        <div key={lbl} className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[#8391ae]">{lbl}</span>
                          <div className="flex items-center gap-2.5 font-mono-num">
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(addr).catch(() => {});
                                setCopiedField(lbl);
                                setTimeout(() => setCopiedField((p) => (p === lbl ? null : p)), 1500);
                              }}
                              className="inline-flex items-center gap-1 text-[#f7f9ff] hover:text-[#52e3be]"
                            >
                              {shortAddr(addr, 8, 6)}
                              {copiedField === lbl ? (
                                <Check className="h-3 w-3 text-[#48dfa8]" />
                              ) : (
                                <Copy className="h-3 w-3 text-[#8391ae]" />
                              )}
                            </button>
                            <a
                              href={`${BSCSCAN_BASE}/address/${addr}`}
                              target="_blank"
                              rel="noreferrer"
                              className="text-[11px] text-[#5cc8f5] hover:underline"
                            >
                              BscScan
                            </a>
                            {hasSourcify && (
                              <a
                                href={`${SOURCIFY_BASE}/${addr}`}
                                target="_blank"
                                rel="noreferrer"
                                className="text-[11px] text-[#48dfa8] hover:underline"
                              >
                                Sourcify
                              </a>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>

                    {active.vaultDescription && (
                      <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-3.5">
                        <p className="text-[10.5px] uppercase tracking-wider text-[#52e3be] font-semibold mb-1">
                          On-Chain Flap Vault Disclosure
                        </p>
                        <p className="font-mono-num text-[11px] text-[#bcc6dc] leading-relaxed break-words">
                          {active.vaultDescription}
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {/* TAB 4: All-200M Liquidity Guard + $10M Stress Simulator */}
                {bottomTab === 'guard' && (
                  <div className="p-4 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#52e3be]">
                        <Shield className="h-4 w-4" />
                        All-200M TokenDock Liquidity Guard (&le;2.00% of Live Synced V2 Pool / 24h)
                      </span>
                      <span className="font-mono-num text-[11px] text-[#8391ae]">+25% Upper Clamp · Anti-Flash-Loan</span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                      <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-3">
                        <p className="text-[10.5px] text-[#8391ae]">Live V2 Pool Tokens</p>
                        <p className="font-mono-num text-base font-semibold text-[#f7f9ff] mt-0.5">
                          {fmtTokenWei(active.reserveToken, 2)}
                        </p>
                      </div>
                      <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-3">
                        <p className="text-[10.5px] text-[#8391ae]">24h Global Claim Ceiling</p>
                        <p className="font-mono-num text-base font-semibold text-[#48dfa8] mt-0.5">
                          {fmtTokenWei(active.epochGlobalCap, 2)}
                        </p>
                      </div>
                      <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-3">
                        <p className="text-[10.5px] text-[#8391ae]">Epoch Remaining Quota</p>
                        <p className="font-mono-num text-base font-semibold text-[#5cc8f5] mt-0.5">
                          {fmtTokenWei(active.epochRemaining, 2)}
                        </p>
                      </div>
                    </div>

                    <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-4 space-y-2.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-[#f7f9ff] font-medium">$10M MCAP Dump Stress Simulator</span>
                        <span className="font-mono-num text-[#5cc8f5]">
                          Pool Depth: {simPoolDepthPct}% ({simPoolTokensM.toFixed(1)}M {active.symbol})
                        </span>
                      </div>
                      <input
                        type="range"
                        aria-label="Simulate live V2 pool token depth percentage"
                        min={2}
                        max={100}
                        value={simPoolDepthPct}
                        onChange={(e) => setSimPoolDepthPct(Number(e.target.value))}
                        className="w-full accent-[#52e3be] cursor-pointer"
                      />
                      <div className="grid grid-cols-2 gap-2.5 text-xs pt-1">
                        <div className="rounded-lg bg-[#fb7185]/10 border border-[#fb7185]/25 px-3 py-2">
                          <p className="text-[#fb7185] text-[11px]">Standard 10% Vesting Cliff</p>
                          <p className="font-mono-num font-bold text-[#fda4af] mt-0.5">-{simNaiveDumpDrop.toFixed(1)}% Crash</p>
                        </div>
                        <div className="rounded-lg bg-[#48dfa8]/10 border border-[#48dfa8]/25 px-3 py-2">
                          <p className="text-[#48dfa8] text-[11px]">Poodfun &le;2% Guard ({simPoodfunCapM.toFixed(2)}M)</p>
                          <p className="font-mono-num font-bold text-[#9af4d8] mt-0.5">-{simPoodfunMaxDrop.toFixed(2)}% Max Impact</p>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* TAB 5: Clean 2.0% Fee & Rewards Vault */}
                {bottomTab === 'vault' && (
                  <div className="p-4 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#5cc8f5]">
                        <Flame className="h-4 w-4" />
                        Clean 2.0% Tax Vault (50% Creator Private · 40% Trader Rewards · 10% Platform)
                      </span>
                      <span className="rounded-full bg-[#48dfa8]/14 text-[#48dfa8] px-2.5 py-0.5 text-[11px] font-semibold">
                        85% Vault · 10% Burn · 5% Flap
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                      <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-3">
                        <p className="text-[10.5px] text-[#8391ae]">Creator Private Pool (50%)</p>
                        <p className="font-mono-num text-sm font-semibold text-[#5cc8f5] mt-0.5 inline-flex items-center gap-1.5">
                          <QuoteLogo symbol={active.quoteInfo.symbol} size={14} />
                          {fmtTokenWei(active.creatorRevenueAccrued, 5)} {active.quoteInfo.symbol}
                        </p>
                        <p className="text-[10px] text-[#8391ae] mt-0.5">+ 50M Creator Vesting (Ghost Notes)</p>
                      </div>
                      <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-3">
                        <p className="text-[10.5px] text-[#8391ae]">Trader Rewards Pool (40%)</p>
                        <p className="font-mono-num text-sm font-semibold text-[#48dfa8] mt-0.5 inline-flex items-center gap-1.5">
                          <QuoteLogo symbol={active.quoteInfo.symbol} size={14} />
                          {fmtTokenWei(active.traderRevenueAccrued, 5)} {active.quoteInfo.symbol}
                        </p>
                        <p className="text-[10px] text-[#8391ae] mt-0.5">
                          + 150M Guarded Tokens · {active.shieldedBuyNoteCount} Private Buys
                        </p>
                      </div>
                      <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-3">
                        <p className="text-[10.5px] text-[#8391ae]">Platform Treasury (10%)</p>
                        <p className="font-mono-num text-sm font-semibold text-[#c4b5fd] mt-0.5 inline-flex items-center gap-1.5">
                          <QuoteLogo symbol={active.quoteInfo.symbol} size={14} />
                          {fmtTokenWei(
                            active.platformRevenueAccrued > active.platformRevenueClaimed
                              ? active.platformRevenueAccrued - active.platformRevenueClaimed
                              : 0n,
                            5
                          )}{' '}
                          {active.quoteInfo.symbol}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={onOpenVault}
                        className="poodfun-pearl-btn rounded-xl px-4 py-2 text-xs"
                      >
                        Open Rewards &amp; Private Claims
                      </button>
                      {account && (
                        <button
                          type="button"
                          disabled={claimingRole !== null}
                          onClick={() => handleVaultRoleClaim('direct')}
                          className="rounded-xl border border-[#48dfa8]/40 bg-[#48dfa8]/12 px-3.5 py-2 text-xs font-semibold text-[#9af4d8] hover:bg-[#48dfa8]/20 disabled:opacity-50"
                        >
                          {claimingRole === 'direct' ? 'Claiming…' : 'Claim My Direct Rewards'}
                        </button>
                      )}
                      {isPlatform && (
                        <button
                          type="button"
                          disabled={claimingRole !== null}
                          onClick={() => handleVaultRoleClaim('platform')}
                          className="rounded-xl border border-[#27324a] bg-[#0b101b] px-3.5 py-2 text-xs font-medium text-[#c4b5fd] hover:border-[#3d4e70] disabled:opacity-50"
                        >
                          {claimingRole === 'platform' ? 'Claiming…' : 'Claim Platform 10%'}
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* TAB 6: TokenDock Custody */}
                {bottomTab === 'dock' && (
                  <div className="p-4 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-3.5">
                      <p className="text-[10.5px] text-[#8391ae]">TokenDock Live Custody</p>
                      <p className="font-mono-num text-base font-bold text-[#48dfa8] mt-1">
                        {fmtTokenWei(active.dockBalance, 2)} {active.symbol}
                      </p>
                      <p className="text-[11px] text-[#8391ae] mt-0.5">All 200M guarded &le;2%/24h</p>
                    </div>
                    <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-3.5">
                      <p className="text-[10.5px] text-[#8391ae]">V2 Pool Reserve (Burned LP)</p>
                      <p className="font-mono-num text-base font-bold text-[#5cc8f5] mt-1">
                        {fmtTokenWei(active.reserveToken, 2)} {active.symbol}
                      </p>
                      <p className="text-[11px] text-[#8391ae] mt-0.5">80% instant public float</p>
                    </div>
                    <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-3.5">
                      <p className="text-[10.5px] text-[#8391ae]">Vault Strategy Contract</p>
                      <a
                        href={`${BSCSCAN_BASE}/address/${active.vault}`}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono-num text-xs text-[#5cc8f5] hover:underline mt-1 block"
                      >
                        {shortAddr(active.vault, 10, 8)}
                      </a>
                      <p className="text-[11px] text-[#8391ae] mt-0.5">Flap IStrategy · TokenDockRouter</p>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* RIGHT STICKY TRADE RAIL (356px fixed width — exact usepod.fun Order Ticket anatomy) */}
        <aside className="lg:sticky lg:top-[80px] space-y-3">
          {!active.launched ? (
            /* Shielded LP Deposit Ticket */
            <div className="poodfun-card rounded-[14px] p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-[14px] font-semibold text-[#f7f9ff]">
                    {isExpired ? 'Fundraising Expired' : 'Deposit Shielded LP'}
                  </h3>
                  <p className="text-[11px] text-[#8391ae]">
                    {isExpired ? 'Target LP not reached before deadline' : 'Auto-sliced into uniform 5% Ghost Notes'}
                  </p>
                </div>
                {isExpired ? <Clock className="h-4 w-4 text-[#fbbf24]" /> : <Lock className="h-4 w-4 text-[#52e3be]" />}
              </div>

              {isExpired ? (
                <div className="rounded-xl border border-[#fbbf24]/30 bg-[#fbbf24]/10 p-3.5 space-y-3 text-xs">
                  <p className="text-[#ffefc2] leading-relaxed">
                    Fundraising window closed without launching. Reclaim 100% of your LP quote from Ghost Vault.
                  </p>
                  <button
                    type="button"
                    onClick={onOpenVault}
                    className="w-full h-10 rounded-lg bg-[#fbbf24] text-[#1f1604] font-semibold text-xs"
                  >
                    Open Ghost Vault to Refund
                  </button>
                </div>
              ) : (
                <>
                  {/* Recessed You Deposit Box */}
                  <div className="rounded-xl border border-[#27324a] bg-[#0b101b] p-3 space-y-2 focus-within:border-[#5cc8f5]/60 transition-colors">
                    <div className="flex items-center justify-between text-[11px] text-[#8391ae]">
                      <span>You deposit</span>
                      <span className="font-mono-num">
                        Bal: {account ? fmtTokenWei(balances[active.quoteInfo.symbol] ?? 0n, 4) : '—'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <input
                        type="text"
                        value={depositInput}
                        onChange={(e) => setDepositInput(e.target.value)}
                        placeholder="0.0"
                        className="w-full bg-transparent text-[22px] font-semibold font-mono-num text-[#f7f9ff] placeholder:text-[#475569] focus:outline-none"
                      />
                      <span className="inline-flex items-center gap-1.5 h-9 rounded-full bg-[#222c45] border border-[#3d4e70] px-3 text-xs font-semibold text-[#f7f9ff] shrink-0">
                        <QuoteLogo symbol={active.quoteInfo.symbol} size={18} />
                        {active.quoteInfo.symbol}
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-1.5 pt-1">
                      {[25, 50, 75, 100].map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          onClick={() => {
                            const raw = pct === 100 ? remainingRaise : (remainingRaise * BigInt(pct)) / 100n;
                            const val = raw < minTranche ? remainingRaise : raw;
                            setDepositInput(formatExactDecimal(val));
                          }}
                          className="h-7 rounded-md border border-[#27324a] bg-[#192135] font-mono-num text-[10.5px] font-semibold text-[#bcc6dc] hover:border-[#3d4e70] hover:text-[#f7f9ff] transition-colors"
                        >
                          {pct === 100 ? 'Fill 100%' : `${pct}%`}
                        </button>
                      ))}
                    </div>
                  </div>

                  {exceedsRemaining && (
                    <p className="text-[11px] text-[#fbbf24]">
                      Capped to remaining target ({formatExactDecimal(remainingRaise)} {active.quoteInfo.symbol}).
                    </p>
                  )}
                  {isBelowMinTranche && (
                    <p className="text-[11px] text-[#fbbf24]">
                      Minimum tranche is {formatExactDecimal(minTranche)} {active.quoteInfo.symbol}, or click Fill 100%.
                    </p>
                  )}

                  {/* Recessed You Receive (Estimated Curve Allocation) */}
                  <div className="rounded-xl border border-[#27324a] bg-[#0b101b] p-3 space-y-2">
                    <div className="flex items-center justify-between text-[11px] text-[#8391ae]">
                      <span>Est. curve allocation</span>
                      <span className="font-mono-num text-[#52e3be]">{previewSlices.length} Uniform Notes</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <output className="text-[20px] font-semibold font-mono-num text-[#f7f9ff] truncate">
                        {fmtTokenWei(previewTokensOut, 2)}
                      </output>
                      <span className="inline-flex items-center gap-1.5 h-8 rounded-full bg-[#192135] border border-[#27324a] px-2.5 text-xs font-semibold text-[#f7f9ff] shrink-0">
                        <TokenAvatar
                          src={active.image}
                          symbol={active.symbol}
                          accent={active.accent}
                          sizeClass="h-4 w-4"
                          roundedClass="rounded-full"
                          textClass="text-[7px]"
                        />
                        {active.symbol}
                      </span>
                    </div>
                    {previewSlices.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-1">
                        {previewSlices.slice(0, 6).map((s, idx) => (
                          <span
                            key={idx}
                            className="rounded bg-[#192135] border border-[#27324a] px-1.5 py-0.5 font-mono-num text-[10px] text-[#52e3be]"
                          >
                            {fmtTokenWei(s, 3)} {active.quoteInfo.symbol}
                          </span>
                        ))}
                        {previewSlices.length > 6 && (
                          <span className="text-[10px] text-[#8391ae] self-center">+{previewSlices.length - 6} more</span>
                        )}
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={depositing || clampedDeposit <= 0n || isBelowMinTranche}
                    onClick={handleShieldedDeposit}
                    className="poodfun-btn-primary w-full h-[48px] rounded-xl text-[13.5px] inline-flex items-center justify-center gap-2"
                  >
                    {depositing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Shield className="h-4 w-4" />}
                    {depositing
                      ? 'Committing Shielded Tranches…'
                      : clampedDeposit === remainingRaise && remainingRaise > 0n
                        ? `Fill & Launch V2 (${fmtTokenWei(clampedDeposit, 3)} ${active.quoteInfo.symbol})`
                        : `Deposit Shielded LP (${previewSlices.length} Notes)`}
                  </button>

                  {lastMintedNotes.length > 0 && (
                    <div className="rounded-xl border border-[#48dfa8]/35 bg-[#48dfa8]/10 p-3 space-y-2 text-xs">
                      <div className="flex items-center gap-1.5 text-[#9af4d8] font-semibold">
                        <CheckCircle2 className="h-4 w-4" />
                        {lastMintedNotes.length} Ghost Note(s) Minted!
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            downloadNotesReceipt(lastMintedNotes, `poodfun-${active.symbol.toLowerCase()}-notes.json`)
                          }
                          className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-[#48dfa8]/20 py-1.5 font-medium text-[#9af4d8] hover:bg-[#48dfa8]/30"
                        >
                          <Download className="h-3.5 w-3.5" /> Receipt
                        </button>
                        <button
                          type="button"
                          onClick={onOpenVault}
                          className="rounded-lg border border-[#27324a] bg-[#121827] px-3 py-1.5 font-medium text-[#f7f9ff]"
                        >
                          Open Vault
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            /* Exact usepod.fun V2 Order Ticket */
            <div className="poodfun-card rounded-[14px] p-3.5 space-y-3">
              {/* Buy | Sell Segmented Switch */}
              <div className="grid grid-cols-2 gap-1 rounded-[10px] border border-[#27324a] bg-[#0b101b] p-1">
                <button
                  type="button"
                  onClick={() => {
                    setSwapSide('BUY');
                    setSwapInput(
                      active.quoteInfo.symbol === 'tBNB'
                        ? '0.0005'
                        : active.quoteInfo.category === 'STOCK_RWA'
                          ? '15'
                          : '250'
                    );
                  }}
                  className={`h-[38px] rounded-[7px] text-[13px] font-semibold transition-colors ${
                    swapSide === 'BUY'
                      ? 'bg-[#48dfa8]/16 text-[#48dfa8]'
                      : 'text-[#8391ae] hover:text-[#f7f9ff]'
                  }`}
                >
                  Buy
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSwapSide('SELL');
                    setSwapInput(userTokenBal > 0n ? formatExactDecimal(userTokenBal / 4n || userTokenBal) : '1000000');
                  }}
                  className={`h-[38px] rounded-[7px] text-[13px] font-semibold transition-colors ${
                    swapSide === 'SELL'
                      ? 'bg-[#fb7185]/16 text-[#fb7185]'
                      : 'text-[#8391ae] hover:text-[#f7f9ff]'
                  }`}
                >
                  Sell
                </button>
              </div>

              {/* Recessed You Pay Box */}
              <div className="rounded-xl border border-[#27324a] bg-[#0b101b] p-3 space-y-2 focus-within:border-[#5cc8f5]/60 transition-colors">
                <div className="flex items-center justify-between text-[11px] text-[#8391ae]">
                  <span>{swapSide === 'BUY' ? 'You pay' : 'You sell'}</span>
                  <span className="font-mono-num">
                    Bal:{' '}
                    {account
                      ? swapSide === 'BUY'
                        ? fmtTokenWei(balances[active.quoteInfo.symbol] ?? 0n, 4)
                        : fmtTokenWei(userTokenBal, 2)
                      : '—'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <input
                    type="text"
                    value={swapInput}
                    onChange={(e) => setSwapInput(e.target.value)}
                    placeholder="0.0"
                    className="w-full bg-transparent text-[22px] font-semibold font-mono-num text-[#f7f9ff] placeholder:text-[#475569] focus:outline-none"
                  />
                  {swapSide === 'BUY' ? (
                    <span className="inline-flex items-center gap-1.5 h-9 rounded-full bg-[#222c45] border border-[#3d4e70] px-3 text-xs font-semibold text-[#f7f9ff] shrink-0">
                      <QuoteLogo symbol={active.quoteInfo.symbol} size={18} />
                      {active.quoteInfo.symbol}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 h-9 rounded-full bg-[#222c45] border border-[#3d4e70] px-3 text-xs font-semibold text-[#f7f9ff] shrink-0">
                      <TokenAvatar
                        src={active.image}
                        symbol={active.symbol}
                        accent={active.accent}
                        sizeClass="h-[18px] w-[18px]"
                        roundedClass="rounded-full"
                        textClass="text-[7px]"
                      />
                      {active.symbol}
                    </span>
                  )}
                </div>

                {account && payMaxBal > 0n && (
                  <div className="grid grid-cols-4 gap-1.5 pt-0.5">
                    {[25, 50, 75, 100].map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => {
                          const v = (payMaxBal * BigInt(pct)) / 100n;
                          setSwapInput(formatExactDecimal(v));
                        }}
                        className="h-6 rounded-md border border-[#27324a] bg-[#192135] font-mono-num text-[10px] font-semibold text-[#bcc6dc] hover:border-[#3d4e70] hover:text-[#f7f9ff]"
                      >
                        {pct === 100 ? 'MAX' : `${pct}%`}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Recessed You Receive Box */}
              <div className="rounded-xl border border-[#27324a] bg-[#0b101b] p-3 space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-[#8391ae]">
                  <span>You receive (estimated)</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <output className="text-[20px] font-semibold font-mono-num text-[#f7f9ff] truncate">
                    {estSwapOut > 0n ? fmtTokenWei(estSwapOut, swapSide === 'BUY' ? 2 : 5) : '0.0'}
                  </output>
                  {swapSide === 'BUY' ? (
                    <span className="inline-flex items-center gap-1.5 h-8 rounded-full bg-[#192135] border border-[#27324a] px-2.5 text-xs font-semibold text-[#f7f9ff] shrink-0">
                      <TokenAvatar
                        src={active.image}
                        symbol={active.symbol}
                        accent={active.accent}
                        sizeClass="h-4 w-4"
                        roundedClass="rounded-full"
                        textClass="text-[7px]"
                      />
                      {active.symbol}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 h-8 rounded-full bg-[#192135] border border-[#27324a] px-2.5 text-xs font-semibold text-[#f7f9ff] shrink-0">
                      <QuoteLogo symbol={active.quoteInfo.symbol} size={16} />
                      {active.quoteInfo.symbol}
                    </span>
                  )}
                </div>
              </div>

              {/* Slippage Pills Row */}
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#8391ae]">Slippage</span>
                <div className="flex items-center gap-1">
                  {[
                    [50, '0.5%'],
                    [100, '1%'],
                    [300, '3%'],
                  ].map(([bps, lbl]) => (
                    <button
                      key={bps}
                      type="button"
                      onClick={() => setSlippageBps(bps as number)}
                      className={`h-7 rounded-md border px-2.5 text-[11.5px] font-semibold transition-colors ${
                        slippageBps === bps
                          ? 'border-[#3d4e70] bg-[#222c45] text-[#f7f9ff]'
                          : 'border-[#27324a] bg-[#0b101b] text-[#8391ae] hover:text-[#bcc6dc]'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              {/* 2 Honest Modes: ZK Private (Groth16 Poseidon Merkle Pool) vs Standard */}
              {swapSide === 'BUY' && (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-1 rounded-xl border border-[#27324a] bg-[#0b101b] p-1">
                    {(
                      [
                        ['zkPrivate', 'ZK Private (Groth16)'],
                        ['standard', 'Standard'],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setBuyMode(k)}
                        className={`rounded-lg px-2 py-1.5 text-[11px] font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
                          buyMode === k
                            ? k === 'zkPrivate'
                              ? 'bg-[#52e3be]/18 text-[#9af4d8] border border-[#52e3be]/40'
                              : 'bg-[#222c45] text-[#f7f9ff]'
                            : 'text-[#8391ae] hover:text-[#bcc6dc]'
                        }`}
                      >
                        {k === 'zkPrivate' && <Shield className="h-3 w-3 shrink-0" />}
                        {lbl}
                      </button>
                    ))}
                  </div>

                  {buyMode === 'zkPrivate' && (
                    <div className="rounded-xl border border-[#52e3be]/25 bg-[#52e3be]/[0.05] p-2.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10.5px]">
                        <span className="font-semibold text-[#9af4d8] whitespace-nowrap">Uniform Privacy Tiers</span>
                        <span className="font-mono-num text-[#7dd3fc] whitespace-nowrap">
                          Token Set: {active.tokenNoteCount} &middot; Global: {globalZkLeaves}
                        </span>
                      </div>
                      <div className="grid grid-cols-4 gap-1">
                        {(active.quoteInfo.symbol === 'tBNB'
                          ? ['0.0005', '0.001', '0.01', '0.05']
                          : active.quoteInfo.category === 'STOCK_RWA'
                            ? ['10', '25', '50', '100']
                            : ['50', '100', '500', '1000']
                        ).map((tier) => (
                          <button
                            key={tier}
                            type="button"
                            onClick={() => setSwapInput(tier)}
                            className={`h-7 rounded-md border font-mono-num text-[10.5px] font-semibold transition-colors ${
                              swapInput === tier
                                ? 'border-[#52e3be]/60 bg-[#52e3be]/20 text-[#9af4d8]'
                                : 'border-[#27324a] bg-[#0b101b] text-[#bcc6dc] hover:border-[#3d4e70] hover:text-[#f7f9ff]'
                            }`}
                          >
                            {tier}
                          </button>
                        ))}
                      </div>
                      <p className="text-[10.5px] text-[#94a3b8] leading-snug">
                        Zero destination wallet on-chain &amp; zero <span className="font-mono-num text-[#bcc6dc]">noteId</span> link. Whole-token deposits + ERC-4626 quote fee rewards lock in the Depth-16 Poseidon Merkle Pool (65,536 leaves) — withdraw clean round chunks later to ANY fresh Wallet B via an in-browser Groth16 proof.
                      </p>
                    </div>
                  )}

                  {buyMode === 'standard' && (
                    <p className="text-[10.5px] text-[#8391ae] px-0.5 leading-snug">
                      Direct public buy to your connected wallet (automatically earns 1-click Direct Trader Rewards).
                    </p>
                  )}
                </div>
              )}

              {/* Route Flag */}
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg bg-[#192135] px-3 py-2 text-[11px] text-[#bcc6dc]">
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#52e3be] shrink-0" />
                  {swapSide === 'BUY'
                    ? buyMode === 'zkPrivate'
                      ? 'Groth16 ZK Pool'
                      : 'Flap V2 · Direct'
                    : 'Flap V2 AMM'}
                </span>
                <span className="font-mono-num text-[#52e3be] text-[10.5px] whitespace-nowrap">
                  2.0% Fee &middot; 80% Float
                </span>
              </div>

              {/* Solid Execution CTA */}
              <button
                type="button"
                disabled={swapping || parsedSwapIn <= 0n}
                onClick={handleSwap}
                className={`w-full h-[48px] rounded-xl text-[14px] font-bold inline-flex items-center justify-center gap-2 transition ${
                  swapSide === 'BUY'
                    ? 'poodfun-btn-primary'
                    : 'bg-gradient-to-r from-[#fb7185] to-[#f472b6] text-[#2c0712] hover:brightness-105 disabled:opacity-40'
                }`}
              >
                {swapping ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : swapSide === 'BUY' && buyMode === 'zkPrivate' ? (
                  <Shield className="h-4 w-4" />
                ) : (
                  <ArrowDownUp className="h-4 w-4" />
                )}
                {swapping
                  ? buyMode === 'zkPrivate' && swapSide === 'BUY'
                    ? 'Shielding into Poseidon Merkle Tree…'
                    : 'Executing V2 Swap…'
                  : swapSide === 'BUY'
                    ? buyMode === 'zkPrivate'
                      ? `ZK Private Buy ${active.symbol}`
                      : `Buy ${active.symbol}`
                    : `Sell ${active.symbol}`}
              </button>

              {lastZkLeafIdx !== null && swapSide === 'BUY' && (
                <div className="rounded-xl border border-[#52e3be]/35 bg-[#52e3be]/10 p-3 flex items-center justify-between gap-2 text-[11px]">
                  <div className="min-w-0">
                    <p className="font-semibold text-[#9af4d8]">ZK Leaf #{lastZkLeafIdx} Shielded!</p>
                    <p className="text-[#bcc6dc]">Generate Groth16 proof in Rewards to claim to any fresh wallet</p>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenVault}
                    className="rounded-lg bg-[#48dfa8]/20 border border-[#48dfa8]/35 px-2.5 py-1.5 font-semibold text-[#9af4d8] hover:bg-[#48dfa8]/30 shrink-0"
                  >
                    ZK Claim
                  </button>
                </div>
              )}

              <p className="text-center text-[11px] text-[#8391ae]">
                2.0% fee: 85% Vault (50% Creator · 40% Traders · 10% Platform) · 10% Burn · 5% Flap
              </p>
            </div>
          )}

          {/* Bottom-Right Card 1: Live V2 Pool Status */}
          <div className="poodfun-card rounded-[14px] p-4 space-y-3">
            {active.launched ? (
              <>
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-[#f7f9ff]">
                    <CheckCircle2 className="h-4 w-4 text-[#48dfa8]" />
                    Live V2 Pool · LP Burned
                  </span>
                  <span className="font-mono-num text-[11px] text-[#52e3be]">
                    {active.shieldedBuyNoteCount} Private Buys
                  </span>
                </div>
                <p className="text-xs text-[#8391ae]">
                  80% public V2 float + 150M Trader Rewards &amp; 50M Creator Vesting guarded &le;2.00%/24h.
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onOpenVault}
                    className="flex-1 h-9 rounded-lg border border-[#27324a] bg-[#192135] text-xs font-semibold text-[#f7f9ff] hover:border-[#3d4e70] transition-colors"
                  >
                    Rewards &amp; Vault {activeNotesCount > 0 ? `(${activeNotesCount})` : ''}
                  </button>
                  <button
                    type="button"
                    onClick={() => setBottomTab('guard')}
                    className="h-9 rounded-lg border border-[#27324a] bg-[#0b101b] px-3 text-xs font-medium text-[#52e3be] hover:border-[#52e3be]/40 transition-colors"
                  >
                    Guard
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center justify-between text-[13px] font-semibold">
                  <span className="text-[#f7f9ff]">Shielded bonding curve</span>
                  <span className="font-mono-num text-[#52e3be]">{fillPct.toFixed(1)}%</span>
                </div>
                <div className="h-1.5 rounded-full bg-[#0b101b] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#5cc8f5] to-[#52e3be]"
                    style={{ width: `${Math.max(fillPct, 2)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between font-mono-num text-[11.5px] text-[#8391ae]">
                  <span>
                    {fmtTokenWei(active.raised, 3)} / {fmtTokenWei(active.targetRaise, 3)} {active.quoteInfo.symbol}
                  </span>
                  <span>{fmtTokenWei(remainingRaise, 3)} to go</span>
                </div>
              </>
            )}
          </div>

          {/* Bottom-Right Card 2: Compact About & Contracts */}
          <div className="poodfun-card rounded-[14px] p-4 space-y-2.5 text-xs">
            <p className="text-[#bcc6dc] leading-relaxed">{active.tagline}</p>
            <dl className="divide-y divide-[#27324a]/70 pt-1 text-[11.5px]">
              <div className="py-1.5 flex items-center justify-between">
                <dt className="text-[#8391ae]">Quote Asset</dt>
                <dd className="inline-flex items-center gap-1.5 font-medium text-[#f7f9ff]">
                  <QuoteLogo symbol={active.quoteInfo.symbol} size={15} />
                  {active.quoteInfo.name}
                </dd>
              </div>
              <div className="py-1.5 flex items-center justify-between">
                <dt className="text-[#8391ae]">Supply</dt>
                <dd className="font-mono-num text-[#f7f9ff]">1,000,000,000 Fixed</dd>
              </div>
              <div className="py-1.5 flex items-center justify-between">
                <dt className="text-[#8391ae]">Creator</dt>
                <dd className="font-mono-num text-[#bcc6dc]">{shortAddr(active.creator, 6, 4)}</dd>
              </div>
            </dl>
          </div>
        </aside>
      </div>
    </div>
  );
}
