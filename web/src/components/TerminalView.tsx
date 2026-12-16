'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownUp,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Flame,
  Globe,
  Layers,
  Loader2,
  Lock,
  Send,
  Shield,
  ShieldAlert,
  Sparkles,
  Twitter,
} from 'lucide-react';
import { decodeEventLog, formatEther, parseEther, zeroAddress, type Address } from 'viem';
import {
  BSCSCAN_BASE,
  fetchPoolSwaps,
  fmtCompact,
  fmtTokenWei,
  formatExactDecimal,
  formatUsdPrice,
  getConnectedWalletClient,
  isDeployedAddress,
  publicClient,
  safeWriteContract,
  shortAddr,
  waitForConfirmedReceipt,
  type LaunchSnapshot,
  type SwapLogItem,
} from '@/lib/chain';
import { AMM_POOL_ABI, ERC20_FAUCET_ABI, LAUNCHER_ABI, VAULT_ABI } from '@/lib/abis';
import {
  addStoredNotes,
  autoSliceDeposit,
  createGhostNoteKeypair,
  downloadNotesReceipt,
  previewCurveTokensLocal,
  type StoredGhostNote,
} from '@/lib/poodfunCrypto';
import { toUserNotice, type UserNotice } from '@/lib/friendlyErrors';
import { VirtualCurveChart } from './VirtualCurveChart';
import { OhlcChart } from './OhlcChart';
import { TokenAvatar } from './TokenAvatar';

export function TerminalView({
  launches,
  selectedLauncher,
  onSelectLaunch,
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
  onSelectLaunch: (addr: string) => void;
  account: Address | null;
  balances: Record<string, bigint>;
  notes: StoredGhostNote[];
  onAccountSynced: (acc: Address) => void;
  onRefreshAll: () => Promise<void>;
  onNotify: (n: UserNotice) => void;
  onNotesUpdated: (notes: StoredGhostNote[]) => void;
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
  const [swapInput, setSwapInput] = useState('');
  const [swapping, setSwapping] = useState(false);
  const [claimingRole, setClaimingRole] = useState<'creator' | 'community' | 'platform' | null>(null);
  const [swaps, setSwaps] = useState<SwapLogItem[]>([]);
  const [userTokenBal, setUserTokenBal] = useState<bigint>(0n);
  const [bottomTab, setBottomTab] = useState<'trades' | 'dock' | 'disclosure'>('trades');
  const [simPoolDepthPct, setSimPoolDepthPct] = useState(5);
  const [copiedCa, setCopiedCa] = useState(false);

  useEffect(() => {
    setNowSec(Math.floor(Date.now() / 1000));
    const timer = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 15_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    setLastMintedNotes([]);
    setSwapSide('BUY');
    if (!active) return;
    if (!active.launched) {
      const rem = active.targetRaise > active.raised ? active.targetRaise - active.raised : 0n;
      const minTr = active.targetRaise / 1000n > 0n ? active.targetRaise / 1000n : 1n;
      const quarter = rem / 4n;
      const suggested = quarter >= minTr ? quarter : rem;
      setDepositInput(formatExactDecimal(suggested));
    } else {
      const base =
        active.quoteInfo.symbol === 'tBNB' ? '0.0005' : active.quoteInfo.category === 'STOCK_RWA' ? '15' : '250';
      setSwapInput(base);
    }
  }, [active?.launcher, active?.launched]);

  useEffect(() => {
    let cancelled = false;
    if (!active?.launched || !isDeployedAddress(active.pool)) {
      setSwaps([]);
      return;
    }
    fetchPoolSwaps(active.pool).then((rows) => {
      if (!cancelled) setSwaps(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [active?.pool, active?.tradeCount, active?.launched]);

  useEffect(() => {
    let cancelled = false;
    if (!active?.launched || !account || !isDeployedAddress(active.token)) {
      setUserTokenBal(0n);
      return;
    }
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
      <div className="poodfun-card rounded-3xl p-10 text-center space-y-2">
        <Layers className="h-8 w-8 text-slate-500 mx-auto" />
        <p className="text-sm font-medium text-white">No launches loaded yet</p>
        <p className="text-xs text-slate-400">Deploy a Shielded Pool Launch or check your BSC Testnet connection.</p>
      </div>
    );
  }

  const isExpired = !active.launched && nowSec !== null && BigInt(nowSec) >= active.saleDeadline;
  const remainingRaise = active.targetRaise > active.raised ? active.targetRaise - active.raised : 0n;
  const minTranche = active.targetRaise / 1000n > 0n ? active.targetRaise / 1000n : 1n;

  let parsedDeposit = 0n;
  try {
    if (depositInput.trim()) parsedDeposit = parseEther(depositInput.trim());
  } catch {
    parsedDeposit = 0n;
  }
  const exceedsRemaining = parsedDeposit > remainingRaise && remainingRaise > 0n;
  const clampedDeposit = parsedDeposit > remainingRaise ? remainingRaise : parsedDeposit;
  const isBelowMinTranche =
    !active.launched && clampedDeposit > 0n && clampedDeposit < minTranche && clampedDeposit !== remainingRaise;
  const previewSlices =
    !active.launched && clampedDeposit > 0n ? autoSliceDeposit(clampedDeposit, active.targetRaise) : [];
  const previewTokensOut =
    !active.launched && clampedDeposit > 0n
      ? previewCurveTokensLocal(active.raised, clampedDeposit, active.targetRaise, active.totalCurveTokensAllocated)
      : 0n;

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

      // Pre-check wallet balance before wasting gas on ERC-20 approve()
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

      // Read exact on-chain note allocations so stored notes are 100% immune to same-block ordering drift!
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

      const completed = Boolean(launchedVault);
      onNotify({
        tone: persisted ? 'success' : 'warning',
        title: completed
          ? `${active.symbol} 100% Funded & Launched to V2 AMM!`
          : `Committed ${newStored.length} Uniform Ghost Bearer Notes`,
        message: persisted
          ? completed
            ? `200M ${active.symbol} + 100% LP quote seeded atomically to V2 Pool, and 800M locked in Flap TokenDock.`
            : `Saved ${newStored.length} EIP-712 stealth bearer note(s) locally. Download your JSON receipt as backup!`
          : 'Browser storage was full/restricted, so your Ghost Note receipt JSON was downloaded automatically. Keep that file safe!',
      });
      await onRefreshAll();
    } catch (err) {
      onNotify(toUserNotice(err, 'Shielded LP deposit failed'));
    } finally {
      setDepositing(false);
    }
  }

  let parsedSwapIn = 0n;
  try {
    if (swapInput.trim()) parsedSwapIn = parseEther(swapInput.trim());
  } catch {
    parsedSwapIn = 0n;
  }

  const estSwapOut = useMemo(() => {
    if (!active.launched || parsedSwapIn <= 0n || active.reserveToken <= 0n || active.reserveQuote <= 0n) return 0n;
    if (swapSide === 'BUY') {
      const tax = (parsedSwapIn * 400n) / 10000n;
      const net = parsedSwapIn - tax;
      return (net * active.reserveToken) / (active.reserveQuote + net);
    } else {
      const gross = (parsedSwapIn * active.reserveQuote) / (active.reserveToken + parsedSwapIn);
      const tax = (gross * 400n) / 10000n;
      return gross - tax;
    }
  }, [active.launched, active.reserveToken, active.reserveQuote, parsedSwapIn, swapSide]);

  async function handleSwap() {
    if (!active || !active.launched || parsedSwapIn <= 0n) {
      onNotify({
        tone: 'warning',
        title: 'Enter a valid swap size',
        message: 'Input a positive trade amount before submitting.',
      });
      return;
    }
    setSwapping(true);
    try {
      const { walletClient, account: activeAcc } = await getConnectedWalletClient();
      onAccountSynced(activeAcc);
      const minOut = estSwapOut > 0n ? ((estSwapOut * 95n) / 100n || 1n) : 1n;

      if (swapSide === 'BUY') {
        const liveBal =
          active.quoteToken === zeroAddress
            ? await publicClient.getBalance({ address: activeAcc })
            : ((await publicClient.readContract({
                address: active.quoteToken,
                abi: ERC20_FAUCET_ABI,
                functionName: 'balanceOf',
                args: [activeAcc],
              })) as bigint);
        if (liveBal < parsedSwapIn) {
          onNotify({
            tone: 'warning',
            title: `Insufficient ${active.quoteInfo.symbol} balance`,
            message: `Your wallet holds ${fmtTokenWei(liveBal, 4)} ${active.quoteInfo.symbol}. Mint free quotes in the Testnet Faucet.`,
          });
          return;
        }

        if (active.quoteToken !== zeroAddress) {
          const allow = (await publicClient.readContract({
            address: active.quoteToken,
            abi: ERC20_FAUCET_ABI,
            functionName: 'allowance',
            args: [activeAcc, active.pool],
          })) as bigint;
          if (allow < parsedSwapIn) {
            const appHash = await safeWriteContract({
              walletClient,
              account: activeAcc,
              address: active.quoteToken,
              abi: ERC20_FAUCET_ABI,
              functionName: 'approve',
              args: [active.pool, parsedSwapIn],
            });
            await waitForConfirmedReceipt(appHash);
          }
        }
        const hash = await safeWriteContract({
          walletClient,
          account: activeAcc,
          address: active.pool,
          abi: AMM_POOL_ABI,
          functionName: 'swapBuy',
          args: [parsedSwapIn, minOut],
          value: active.quoteToken === zeroAddress ? parsedSwapIn : 0n,
        });
        await waitForConfirmedReceipt(hash);
        onNotify({
          tone: 'success',
          title: `Bought $${active.symbol} on Live V2 Pool`,
          message: 'Swap confirmed! 4% trading tax dispatched live into PoodfunGhostVault (80%), Burn (15%), and Flap Commission (5%).',
        });
      } else {
        const liveTok = (await publicClient.readContract({
          address: active.token,
          abi: ERC20_FAUCET_ABI,
          functionName: 'balanceOf',
          args: [activeAcc],
        })) as bigint;
        if (liveTok < parsedSwapIn) {
          onNotify({
            tone: 'warning',
            title: `Insufficient $${active.symbol} balance`,
            message: `Your wallet holds ${fmtTokenWei(liveTok, 2)} $${active.symbol}.`,
          });
          return;
        }

        const allow = (await publicClient.readContract({
          address: active.token,
          abi: ERC20_FAUCET_ABI,
          functionName: 'allowance',
          args: [activeAcc, active.pool],
        })) as bigint;
        if (allow < parsedSwapIn) {
          const appHash = await safeWriteContract({
            walletClient,
            account: activeAcc,
            address: active.token,
            abi: ERC20_FAUCET_ABI,
            functionName: 'approve',
            args: [active.pool, parsedSwapIn],
          });
          await waitForConfirmedReceipt(appHash);
        }
        const hash = await safeWriteContract({
          walletClient,
          account: activeAcc,
          address: active.pool,
          abi: AMM_POOL_ABI,
          functionName: 'swapSell',
          args: [parsedSwapIn, minOut],
        });
        await waitForConfirmedReceipt(hash);
        onNotify({
          tone: 'success',
          title: `Sold $${active.symbol} for ${active.quoteInfo.symbol}`,
          message: 'Sell confirmed and trading tax streamed directly into PoodfunGhostVault.',
        });
      }
      await onRefreshAll();
    } catch (err) {
      onNotify(toUserNotice(err, 'V2 AMM swap failed'));
    } finally {
      setSwapping(false);
    }
  }

  async function handleVaultRoleClaim(role: 'creator' | 'platform' | 'community') {
    if (!active?.launched || claimingRole !== null) return;
    setClaimingRole(role);
    try {
      const { walletClient, account: activeAcc } = await getConnectedWalletClient();
      onAccountSynced(activeAcc);
      const fn = role === 'creator' ? 'claimCreator' : role === 'platform' ? 'claimPlatform' : 'claimCommunityPool';
      const args = role === 'platform' ? [] : [activeAcc];
      const hash = await safeWriteContract({
        walletClient,
        account: activeAcc,
        address: active.vault,
        abi: VAULT_ABI,
        functionName: fn,
        args,
      });
      await waitForConfirmedReceipt(hash);
      onNotify({
        tone: 'success',
        title: `Claimed ${role} vault payout`,
        message:
          role === 'platform'
            ? 'Accrued 5% platform quote revenue transferred to Platform Treasury.'
            : 'Live vault quote revenue and liquidity-guarded TokenDock allocation transferred to your wallet.',
      });
      await onRefreshAll();
    } catch (err) {
      onNotify(toUserNotice(err, `Could not claim ${role} payout`));
    } finally {
      setClaimingRole(null);
    }
  }

  const openPriceQuote = Number(formatEther(active.targetRaise)) / 200_000_000;
  const spotQuote = Number(formatEther(active.spotPriceQuotePerToken));
  const spotUsd = spotQuote * active.quoteInfo.priceUsd;
  const mcapUsd = spotUsd * 1_000_000_000;
  const recoupPct =
    active.angelRecoupCap > 0n
      ? Math.min(
          (Number(formatEther(active.angelPoolAccrued)) / Number(formatEther(active.angelRecoupCap))) * 100,
          100
        )
      : 0;

  const isCreator = Boolean(account && account.toLowerCase() === active.creator.toLowerCase());
  const isPlatform = Boolean(account && account.toLowerCase() === active.platformTreasury.toLowerCase());

  const simPoolTokensM = (200 * simPoolDepthPct) / 100;
  const simPoodfunCapM = simPoolTokensM * 0.02;
  const simNaiveDumpDrop = (1 - Math.pow(simPoolTokensM / (simPoolTokensM + 75), 2)) * 100;
  const simPoodfunMaxDrop = (1 - Math.pow(1 / 1.02, 2)) * 100;

  return (
    <div className="space-y-5">
      {/* Compact Launch Switcher Strip */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {launches.map((l) => {
          const isCur = l.launcher.toLowerCase() === active.launcher.toLowerCase();
          return (
            <button
              key={l.launcher}
              type="button"
              onClick={() => onSelectLaunch(l.launcher)}
              className={`shrink-0 inline-flex items-center gap-2 rounded-2xl border px-3 py-1.5 text-xs font-medium transition ${
                isCur
                  ? 'border-emerald-400/55 bg-emerald-400/12 text-white'
                  : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-slate-200'
              }`}
            >
              <TokenAvatar
                src={l.image}
                symbol={l.symbol}
                accent={l.accent}
                sizeClass="h-5 w-5"
                roundedClass="rounded-md"
                textClass="text-[8px]"
              />
              <span className={`h-1.5 w-1.5 rounded-full ${l.launched ? 'bg-emerald-400' : 'bg-sky-400'}`} />
              <span className="font-semibold">${l.symbol}</span>
              <span className="text-[10px] text-slate-400">/ {l.quoteInfo.symbol}</span>
            </button>
          );
        })}
      </div>

      {/* Active Launch Header */}
      <div className="poodfun-card rounded-3xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0">
          <TokenAvatar
            src={active.image}
            symbol={active.symbol}
            accent={active.accent}
            sizeClass="h-14 w-14"
            roundedClass="rounded-2xl"
            textClass="text-base"
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-bold text-white">{active.name}</h2>
              <span className="font-mono-num text-sm text-slate-400">${active.symbol}</span>
              <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium text-sky-300 border border-sky-400/25">
                Pair: {active.quoteInfo.symbol}
              </span>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium border ${
                  active.launched
                    ? 'bg-emerald-400/15 text-emerald-300 border-emerald-400/30'
                    : isExpired
                      ? 'bg-amber-400/15 text-amber-200 border-amber-400/30'
                      : 'bg-sky-400/15 text-sky-300 border-sky-400/30'
                }`}
              >
                {active.launched ? 'Live on V2 AMM' : isExpired ? 'Expired · Refundable' : 'Shielded Curve Open'}
              </span>
              <button
                type="button"
                onClick={() => {
                  const ca = active.launched ? active.token : active.launcher;
                  navigator.clipboard?.writeText(ca).catch(() => {});
                  setCopiedCa(true);
                  setTimeout(() => setCopiedCa(false), 1600);
                }}
                className="inline-flex items-center gap-1 rounded-full border border-slate-700/80 bg-slate-900/90 px-2.5 py-0.5 font-mono-num text-[10px] text-slate-300 hover:border-emerald-400/40 hover:text-emerald-200 transition"
              >
                {copiedCa ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" /> Copied CA
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" /> CA: {shortAddr(active.launched ? active.token : active.launcher, 5, 4)}
                  </>
                )}
              </button>
              {active.twitter && (
                <a
                  href={active.twitter}
                  target="_blank"
                  rel="noreferrer"
                  className="p-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 hover:text-white"
                  aria-label="X / Twitter"
                >
                  <Twitter className="h-3.5 w-3.5" />
                </a>
              )}
              {active.telegram && (
                <a
                  href={active.telegram}
                  target="_blank"
                  rel="noreferrer"
                  className="p-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 hover:text-white"
                  aria-label="Telegram"
                >
                  <Send className="h-3.5 w-3.5" />
                </a>
              )}
              {active.website && (
                <a
                  href={active.website}
                  target="_blank"
                  rel="noreferrer"
                  className="p-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 hover:text-white"
                  aria-label="Website"
                >
                  <Globe className="h-3.5 w-3.5" />
                </a>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-0.5 truncate max-w-2xl">{active.tagline}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs">
          {active.launched ? (
            <>
              <div>
                <p className="text-[10px] uppercase text-slate-500">Price (USD)</p>
                <p className="font-mono-num text-base font-bold text-white">{formatUsdPrice(spotUsd)}</p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-slate-500">Live FDV</p>
                <p className="font-mono-num text-base font-bold text-emerald-300">${fmtCompact(mcapUsd, 2)}</p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-slate-500">V2 Liquidity</p>
                <p className="font-mono-num text-base font-bold text-white">
                  {fmtTokenWei(active.reserveQuote, 4)} {active.quoteInfo.symbol}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-slate-500">Vault Tax Rev</p>
                <p className="font-mono-num text-base font-bold text-sky-300">
                  {fmtTokenWei(active.totalRevenue, 5)} {active.quoteInfo.symbol}
                </p>
              </div>
            </>
          ) : (
            <>
              <div>
                <p className="text-[10px] uppercase text-slate-500">Shielded Raised</p>
                <p className="font-mono-num text-base font-bold text-emerald-300">
                  {fmtTokenWei(active.raised, 4)} / {fmtTokenWei(active.targetRaise, 4)} {active.quoteInfo.symbol}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-slate-500">Ghost Notes</p>
                <p className="font-mono-num text-base font-bold text-white">{active.noteCount}</p>
              </div>
            </>
          )}
          <a
            href={`${BSCSCAN_BASE}/address/${active.launched ? active.vault : active.launcher}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-slate-300 hover:border-emerald-400/40 hover:text-emerald-200 transition"
          >
            Explorer <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-8 space-y-5">
          {!active.launched ? (
            <>
              <VirtualCurveChart
                raised={active.raised}
                targetRaise={active.targetRaise}
                previewDeposit={clampedDeposit}
                quoteSymbol={active.quoteInfo.symbol}
              />

              <div className="poodfun-card rounded-3xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-white">Committed Ghost Bearer Notes (On-Chain)</h3>
                    <p className="text-[11px] text-slate-400">
                      Only cryptographic EIP-712 commitments and uniform tranches are stored on-chain.
                    </p>
                  </div>
                  <span className="font-mono-num text-xs text-emerald-300">
                    {active.noteCount > 24 ? `Showing 24 of ${active.noteCount}` : `${active.noteCount} Notes`}
                  </span>
                </div>

                {active.notes.length === 0 ? (
                  <p className="text-xs text-slate-500 py-4 text-center">
                    No tranches committed yet. Be the earliest donor on the virtual curve!
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="text-[10px] uppercase tracking-wider text-slate-500 border-b border-slate-800">
                        <tr>
                          <th className="py-2 pr-3">Note ID</th>
                          <th className="py-2 pr-3">Stealth Commitment Hash</th>
                          <th className="py-2 pr-3 text-right">LP Tranche</th>
                          <th className="py-2 text-right">Curve Tokens</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70 font-mono-num">
                        {active.notes.map((n) => (
                          <tr key={n.noteId} className="hover:bg-white/[0.02]">
                            <td className="py-2.5 pr-3 text-emerald-300">#{n.noteId}</td>
                            <td className="py-2.5 pr-3 text-slate-300">{shortAddr(n.commitment, 12, 8)}</td>
                            <td className="py-2.5 pr-3 text-right text-white">
                              {fmtTokenWei(n.quoteAmount, 4)} {active.quoteInfo.symbol}
                            </td>
                            <td className="py-2.5 text-right text-sky-300">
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
                openPriceQuote={openPriceQuote}
                quotePriceUsd={active.quoteInfo.priceUsd}
                quoteSymbol={active.quoteInfo.symbol}
                tokenSymbol={active.symbol}
                launchedAt={active.launchedAt}
              />

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="poodfun-card rounded-3xl p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                      <Shield className="h-4 w-4 shrink-0" />
                      All-800M Liquidity Guard (&le;2% / 24h)
                    </span>
                    <span className="font-mono-num text-[11px] text-slate-400 shrink-0">+25% Upper Clamp</span>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 text-xs">
                    <div className="rounded-2xl bg-slate-950/65 border border-slate-800/80 p-3">
                      <p className="text-[10px] uppercase text-slate-500">Live V2 Pool Tokens</p>
                      <p className="font-mono-num font-bold text-white mt-0.5">
                        {fmtTokenWei(active.reserveToken, 2)}
                      </p>
                    </div>
                    <div className="rounded-2xl bg-slate-950/65 border border-slate-800/80 p-3">
                      <p className="text-[10px] uppercase text-slate-500">Epoch Global Cap</p>
                      <p className="font-mono-num font-bold text-emerald-300 mt-0.5">
                        {fmtTokenWei(active.epochGlobalCap, 2)}
                      </p>
                    </div>
                  </div>

                  <div className="rounded-2xl bg-slate-950/75 border border-slate-800/80 p-3.5 space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-300 font-medium">$10M MCAP Stress Simulator</span>
                      <span className="font-mono-num text-sky-300">
                        Pool Depth: {simPoolDepthPct}% ({simPoolTokensM.toFixed(1)}M)
                      </span>
                    </div>
                    <input
                      type="range"
                      aria-label="Simulate live V2 pool token depth percentage"
                      min={2}
                      max={100}
                      value={simPoolDepthPct}
                      onChange={(e) => setSimPoolDepthPct(Number(e.target.value))}
                      className="w-full accent-emerald-400 cursor-pointer"
                    />
                    <div className="grid grid-cols-2 gap-2 text-[11px] pt-1">
                      <div className="rounded-xl bg-rose-950/35 border border-rose-500/20 px-2.5 py-2">
                        <p className="text-rose-300 font-medium">Standard 10% Cliff</p>
                        <p className="font-mono-num font-bold text-rose-200">-{simNaiveDumpDrop.toFixed(1)}% Crash</p>
                      </div>
                      <div className="rounded-xl bg-emerald-950/35 border border-emerald-400/25 px-2.5 py-2">
                        <p className="text-emerald-300 font-medium">Poodfun &le;2% Guard ({simPoodfunCapM.toFixed(2)}M)</p>
                        <p className="font-mono-num font-bold text-emerald-200">-{simPoodfunMaxDrop.toFixed(2)}% Max Impact</p>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="poodfun-card rounded-3xl p-5 space-y-3 flex flex-col justify-between">
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-300">
                        <Flame className="h-4 w-4" />
                        2-Phase Auto-Sunset Vault
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          active.isPhase2AutoSunset
                            ? 'bg-emerald-400/15 text-emerald-300'
                            : 'bg-sky-400/15 text-sky-300'
                        }`}
                      >
                        {active.isPhase2AutoSunset ? 'Phase 2 · Active' : 'Phase 1 · Recouping'}
                      </span>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-400">Ghost Angel 1.5× Recoupment</span>
                        <span className="font-mono-num text-white font-semibold">{recoupPct.toFixed(2)}%</span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-900 overflow-hidden border border-slate-800">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-sky-400"
                          style={{ width: `${recoupPct}%` }}
                        />
                      </div>
                      <p className="font-mono-num text-[11px] text-slate-400">
                        {fmtTokenWei(active.angelPoolAccrued, 5)} / {fmtTokenWei(active.angelRecoupCap, 5)}{' '}
                        {active.quoteInfo.symbol}
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-[11px]">
                      <div className="rounded-xl bg-slate-950/65 border border-slate-800/75 px-3 py-2">
                        <p className="text-slate-500">Creator Unclaimed</p>
                        <p className="font-mono-num font-semibold text-white">
                          {fmtTokenWei(
                            active.creatorRevenueAccrued > active.creatorRevenueClaimed
                              ? active.creatorRevenueAccrued - active.creatorRevenueClaimed
                              : 0n,
                            5
                          )}{' '}
                          {active.quoteInfo.symbol}
                        </p>
                      </div>
                      <div className="rounded-xl bg-slate-950/65 border border-slate-800/75 px-3 py-2">
                        <p className="text-slate-500">Community / Platform Unclaimed</p>
                        <p className="font-mono-num font-semibold text-sky-300">
                          {fmtTokenWei(
                            (active.communityRevenueAccrued > active.communityRevenueClaimed
                              ? active.communityRevenueAccrued - active.communityRevenueClaimed
                              : 0n) +
                              (active.platformRevenueAccrued > active.platformRevenueClaimed
                                ? active.platformRevenueAccrued - active.platformRevenueClaimed
                                : 0n),
                            5
                          )}{' '}
                          {active.quoteInfo.symbol}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-800/80">
                    <button
                      type="button"
                      onClick={onOpenVault}
                      className="flex-1 rounded-xl border border-emerald-400/35 bg-emerald-400/10 py-2 text-[11px] font-medium text-emerald-200 hover:bg-emerald-400/15 transition"
                    >
                      Stealth Claim Notes
                    </button>
                    {isCreator && (
                      <>
                        <button
                          type="button"
                          disabled={claimingRole !== null}
                          onClick={() => handleVaultRoleClaim('creator')}
                          className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-[11px] font-medium text-slate-200 hover:border-sky-400/40 disabled:opacity-50 transition"
                        >
                          {claimingRole === 'creator' ? 'Claiming…' : 'Claim Creator'}
                        </button>
                        <button
                          type="button"
                          disabled={claimingRole !== null}
                          onClick={() => handleVaultRoleClaim('community')}
                          className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-[11px] font-medium text-sky-200 hover:border-sky-400/40 disabled:opacity-50 transition"
                        >
                          {claimingRole === 'community' ? 'Claiming…' : 'Claim Community'}
                        </button>
                      </>
                    )}
                    {isPlatform && (
                      <button
                        type="button"
                        disabled={claimingRole !== null}
                        onClick={() => handleVaultRoleClaim('platform')}
                        className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-[11px] font-medium text-emerald-200 hover:border-emerald-400/40 disabled:opacity-50 transition"
                      >
                        {claimingRole === 'platform' ? 'Claiming…' : 'Claim Platform'}
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="poodfun-card rounded-3xl p-5 space-y-4">
                <div className="flex items-center gap-2 border-b border-slate-800/80 pb-3">
                  {(
                    [
                      ['trades', `Live Trades (${swaps.length})`],
                      ['dock', 'TokenDock Custody (800M)'],
                      ['disclosure', 'Flap Vault Disclosure'],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setBottomTab(k)}
                      className={`rounded-xl px-3.5 py-1.5 text-xs font-medium transition ${
                        bottomTab === k
                          ? 'bg-emerald-400/15 text-emerald-200 border border-emerald-400/30'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>

                {bottomTab === 'trades' && (
                  <div className="overflow-x-auto">
                    {swaps.length === 0 ? (
                      <p className="text-xs text-slate-500 py-4 text-center">
                        No live swaps indexed yet. Execute a buy or sell on the right to see live on-chain trades!
                      </p>
                    ) : (
                      <table className="w-full text-left text-xs">
                        <thead className="text-[10px] uppercase tracking-wider text-slate-500 border-b border-slate-800">
                          <tr>
                            <th className="py-2 pr-3">Side</th>
                            <th className="py-2 pr-3">Trader</th>
                            <th className="py-2 pr-3 text-right">Quote ({active.quoteInfo.symbol})</th>
                            <th className="py-2 pr-3 text-right">Tokens ({active.symbol})</th>
                            <th className="py-2 text-right">Tx</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70 font-mono-num">
                          {[...swaps].reverse().slice(0, 15).map((s) => (
                            <tr key={`${s.txHash}-${s.logIndex}`}>
                              <td className="py-2.5 pr-3">
                                <span
                                  className={`rounded-md px-2 py-0.5 text-[10px] font-semibold ${
                                    s.isBuy ? 'bg-emerald-400/15 text-emerald-300' : 'bg-rose-400/15 text-rose-300'
                                  }`}
                                >
                                  {s.isBuy ? 'BUY' : 'SELL'}
                                </span>
                              </td>
                              <td className="py-2.5 pr-3 text-slate-300">{shortAddr(s.trader)}</td>
                              <td className="py-2.5 pr-3 text-right text-white">{fmtTokenWei(s.quoteDelta, 5)}</td>
                              <td className="py-2.5 pr-3 text-right text-slate-300">{fmtTokenWei(s.tokenDelta, 1)}</td>
                              <td className="py-2.5 text-right">
                                <a
                                  href={`${BSCSCAN_BASE}/tx/${s.txHash}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-sky-300 hover:underline"
                                >
                                  {shortAddr(s.txHash, 6, 4)}
                                </a>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}

                {bottomTab === 'dock' && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <div className="rounded-2xl bg-slate-950/65 border border-slate-800/80 p-3.5">
                      <p className="text-[10px] uppercase text-slate-500">TokenDock Live Custody</p>
                      <p className="font-mono-num text-base font-bold text-emerald-300 mt-1">
                        {fmtTokenWei(active.dockBalance, 2)} {active.symbol}
                      </p>
                      <p className="text-[11px] text-slate-400 mt-0.5">All 800M guarded &le;2%/24h</p>
                    </div>
                    <div className="rounded-2xl bg-slate-950/65 border border-slate-800/80 p-3.5">
                      <p className="text-[10px] uppercase text-slate-500">V2 Pool Liquidity (Burned LP)</p>
                      <p className="font-mono-num text-base font-bold text-sky-300 mt-1">
                        {fmtTokenWei(active.reserveToken, 2)} {active.symbol}
                      </p>
                      <p className="text-[11px] text-slate-400 mt-0.5">20% initial supply seeded</p>
                    </div>
                    <div className="rounded-2xl bg-slate-950/65 border border-slate-800/80 p-3.5">
                      <p className="text-[10px] uppercase text-slate-500">Vault Contract</p>
                      <a
                        href={`${BSCSCAN_BASE}/address/${active.vault}`}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono-num text-xs text-sky-300 hover:underline mt-1 block"
                      >
                        {shortAddr(active.vault, 10, 8)}
                      </a>
                      <p className="text-[11px] text-slate-400 mt-0.5">IStrategy · TokenDockRouter</p>
                    </div>
                  </div>
                )}

                {bottomTab === 'disclosure' && (
                  <div className="space-y-3 text-xs">
                    <div className="rounded-2xl bg-slate-950/70 border border-slate-800/80 p-4">
                      <p className="text-[10px] uppercase tracking-wider text-emerald-300 font-semibold mb-1.5">
                        Live On-Chain Vault.description()
                      </p>
                      <p className="font-mono-num text-[11px] text-slate-300 leading-relaxed break-words">
                        {active.vaultDescription || 'Read directly from deployed PoodfunGhostVault contract.'}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* RIGHT ACTION PANEL */}
        <aside className="lg:col-span-4 lg:sticky lg:top-24 space-y-4">
          {!active.launched ? (
            <div className="poodfun-card rounded-3xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-base font-semibold text-white">
                    {isExpired ? 'Fundraising Expired' : 'Deposit Shielded LP'}
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    {isExpired
                      ? 'Target LP was not reached before deadline'
                      : 'Auto-sliced into uniform 5% Ghost Bearer Notes'}
                  </p>
                </div>
                {isExpired ? <Clock className="h-4 w-4 text-amber-300" /> : <Lock className="h-4 w-4 text-emerald-300" />}
              </div>

              {isExpired ? (
                <div className="rounded-2xl border border-amber-400/25 bg-amber-950/35 p-4 space-y-3 text-xs">
                  <p className="text-amber-100 leading-relaxed">
                    This fundraising window has closed without launching. Depositors can reclaim 100% of their LP quote
                    from the Ghost Vault using the original funding wallet.
                  </p>
                  <button
                    type="button"
                    onClick={onOpenVault}
                    className="w-full rounded-xl border border-amber-400/35 bg-amber-400/15 py-2.5 font-semibold text-amber-100 hover:bg-amber-400/25 transition"
                  >
                    Open Ghost Vault to Refund
                  </button>
                </div>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-400">Amount ({active.quoteInfo.symbol})</span>
                      <span className="font-mono-num text-[11px] text-slate-400">
                        Bal: {account ? fmtTokenWei(balances[active.quoteInfo.symbol] ?? 0n, 4) : '—'}
                      </span>
                    </div>
                    <input
                      type="text"
                      value={depositInput}
                      onChange={(e) => setDepositInput(e.target.value)}
                      placeholder="0.0"
                      className="poodfun-input w-full rounded-2xl px-4 py-3 text-base font-mono-num"
                    />
                    {exceedsRemaining && (
                      <p className="text-[11px] text-amber-300">
                        Capped to remaining target ({formatExactDecimal(remainingRaise)} {active.quoteInfo.symbol}).
                      </p>
                    )}
                    {isBelowMinTranche && (
                      <p className="text-[11px] text-amber-300">
                        Minimum tranche is {formatExactDecimal(minTranche)} {active.quoteInfo.symbol} (0.1% of target), or click Fill 100%.
                      </p>
                    )}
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
                          className="rounded-xl border border-slate-800 bg-slate-950/70 py-1.5 text-[11px] font-mono-num text-slate-300 hover:border-emerald-400/40 hover:text-emerald-200 transition"
                        >
                          {pct === 100 ? 'Fill 100%' : `${pct}%`}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-2xl bg-slate-950/75 border border-slate-800/80 p-3.5 space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-emerald-300 font-medium inline-flex items-center gap-1.5">
                        <Sparkles className="h-3.5 w-3.5 shrink-0" /> Auto-Sliced Ghost Notes
                      </span>
                      <span className="font-mono-num text-white font-semibold shrink-0">
                        {previewSlices.length} Uniform Notes
                      </span>
                    </div>
                    {previewSlices.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {previewSlices.map((s, idx) => (
                          <span
                            key={idx}
                            className="rounded-lg bg-emerald-400/10 border border-emerald-400/25 px-2 py-0.5 font-mono-num text-[10px] text-emerald-200"
                          >
                            {fmtTokenWei(s, 4)} {active.quoteInfo.symbol}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="flex items-center justify-between pt-2 border-t border-slate-800/80">
                      <span className="text-slate-400">Est. Curve Allocation</span>
                      <span className="font-mono-num font-bold text-sky-300">
                        {fmtTokenWei(previewTokensOut, 2)} {active.symbol}
                      </span>
                    </div>
                    <p className="text-[10px] text-slate-400 leading-relaxed">
                      Each uniform tranche mints an independent EIP-712 stealth bearer keypair locally.
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={depositing || clampedDeposit <= 0n || isBelowMinTranche}
                    onClick={handleShieldedDeposit}
                    className="poodfun-btn-primary w-full rounded-2xl py-3.5 text-sm inline-flex items-center justify-center gap-2"
                  >
                    {depositing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Shield className="h-4 w-4" />}
                    {depositing
                      ? 'Committing Shielded Tranches…'
                      : clampedDeposit === remainingRaise && remainingRaise > 0n
                        ? `Fill & Launch V2 Pool (${fmtTokenWei(clampedDeposit, 4)} ${active.quoteInfo.symbol})`
                        : `Deposit Shielded LP (${previewSlices.length} Notes)`}
                  </button>

                  {lastMintedNotes.length > 0 && (
                    <div className="rounded-2xl border border-emerald-400/35 bg-emerald-950/40 p-3.5 space-y-2 text-xs">
                      <div className="flex items-center gap-1.5 text-emerald-300 font-semibold">
                        <CheckCircle2 className="h-4 w-4" />
                        {lastMintedNotes.length} Ghost Note(s) Ready!
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            downloadNotesReceipt(lastMintedNotes, `poodfun-${active.symbol.toLowerCase()}-notes.json`)
                          }
                          className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-400/15 border border-emerald-400/35 py-2 font-medium text-emerald-200 hover:bg-emerald-400/25 transition"
                        >
                          <Download className="h-3.5 w-3.5" /> Download Receipt
                        </button>
                        <button
                          type="button"
                          onClick={onOpenVault}
                          className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 font-medium text-slate-200 hover:text-white transition"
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
            <div className="poodfun-card rounded-3xl p-5 space-y-4">
              <div className="grid grid-cols-2 gap-1.5 rounded-2xl bg-slate-950/80 p-1 border border-slate-800">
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
                  className={`rounded-xl py-2 text-xs font-semibold transition ${
                    swapSide === 'BUY' ? 'bg-emerald-400 text-slate-950' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Buy ${active.symbol}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSwapSide('SELL');
                    setSwapInput(userTokenBal > 0n ? formatExactDecimal(userTokenBal / 4n || userTokenBal) : '1000000');
                  }}
                  className={`rounded-xl py-2 text-xs font-semibold transition ${
                    swapSide === 'SELL' ? 'bg-rose-500 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Sell ${active.symbol}
                </button>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">
                    Pay ({swapSide === 'BUY' ? active.quoteInfo.symbol : active.symbol})
                  </span>
                  <span className="font-mono-num text-[11px] text-slate-400">
                    Bal:{' '}
                    {account
                      ? swapSide === 'BUY'
                        ? fmtTokenWei(balances[active.quoteInfo.symbol] ?? 0n, 4)
                        : fmtTokenWei(userTokenBal, 2)
                      : '—'}
                  </span>
                </div>
                <input
                  type="text"
                  value={swapInput}
                  onChange={(e) => setSwapInput(e.target.value)}
                  className="poodfun-input w-full rounded-2xl px-4 py-3 text-base font-mono-num"
                />
              </div>

              <div className="rounded-2xl bg-slate-950/75 border border-slate-800/80 p-3.5 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Estimated Output</span>
                  <span className="font-mono-num font-bold text-white">
                    {fmtTokenWei(estSwapOut, swapSide === 'BUY' ? 2 : 5)}{' '}
                    {swapSide === 'BUY' ? active.symbol : active.quoteInfo.symbol}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-500">All-in-One Trading Tax</span>
                  <span className="font-mono-num text-emerald-300">4% (80% Vault · 15% Burn · 5% Flap)</span>
                </div>
              </div>

              <button
                type="button"
                disabled={swapping || parsedSwapIn <= 0n}
                onClick={handleSwap}
                className={`w-full rounded-2xl py-3.5 text-sm font-semibold inline-flex items-center justify-center gap-2 transition ${
                  swapSide === 'BUY'
                    ? 'poodfun-btn-primary'
                    : 'bg-rose-500 hover:bg-rose-400 text-white disabled:opacity-45'
                }`}
              >
                {swapping ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowDownUp className="h-4 w-4" />}
                {swapping
                  ? 'Executing V2 Swap…'
                  : swapSide === 'BUY'
                    ? `Buy $${active.symbol} with ${active.quoteInfo.symbol}`
                    : `Sell $${active.symbol} for ${active.quoteInfo.symbol}`}
              </button>

              <div className="rounded-2xl border border-slate-800/80 bg-slate-950/60 p-3.5 flex items-start gap-2.5 text-[11px] text-slate-400">
                <ShieldAlert className="h-4 w-4 text-sky-300 shrink-0 mt-0.5" />
                <span>
                  Every buy &amp; sell streams live {active.quoteInfo.symbol} tax directly into{' '}
                  <span className="text-slate-200 font-medium">PoodfunGhostVault</span>, accelerating Ghost Angel
                  stealth payback and Auto-Sunset into the Community Pool.
                </span>
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
