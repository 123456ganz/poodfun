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
  Globe,
  Layers,
  Loader2,
  Lock,
  Send,
  Shield,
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
  addStealthPosition,
  addStoredNotes,
  autoSliceDeposit,
  createFreshStealthWallet,
  createGhostNoteKeypair,
  downloadNotesReceipt,
  previewCurveTokensLocal,
  type StoredGhostNote,
} from '@/lib/poodfunCrypto';
import { toUserNotice, type UserNotice } from '@/lib/friendlyErrors';
import { VirtualCurveChart } from './VirtualCurveChart';
import { OhlcChart } from './OhlcChart';
import { TokenAvatar } from './TokenAvatar';
import { QuoteLogo } from './QuoteLogo';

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
  const [shieldedBuy, setShieldedBuy] = useState(true);
  const [lastStealthAddr, setLastStealthAddr] = useState<Address | null>(null);
  const [swapInput, setSwapInput] = useState('');
  const [slippageBps, setSlippageBps] = useState<number>(100); // 1% default
  const [swapping, setSwapping] = useState(false);
  const [claimingRole, setClaimingRole] = useState<'creator' | 'community' | 'platform' | null>(null);
  const [swaps, setSwaps] = useState<SwapLogItem[]>([]);
  const [userTokenBal, setUserTokenBal] = useState<bigint>(0n);
  const [bottomTab, setBottomTab] = useState<'trades' | 'guard' | 'vault' | 'dock' | 'disclosure'>('trades');
  const [tradeSideFilter, setTradeSideFilter] = useState<'ALL' | 'BUY' | 'SELL'>('ALL');
  const [simPoolDepthPct, setSimPoolDepthPct] = useState(5);
  const [copiedCa, setCopiedCa] = useState(false);

  useEffect(() => {
    setNowSec(Math.floor(Date.now() / 1000));
    const timer = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 15_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    setLastMintedNotes([]);
    setLastStealthAddr(null);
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
      return;
    }
    let cancelled = false;
    fetchPoolSwaps(active.pool).then((list) => {
      if (!cancelled) setSwaps(list);
    });
    return () => {
      cancelled = true;
    };
  }, [active?.pool, active?.launched, active?.tradeCount]);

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
      ? previewCurveTokensLocal(active.raised, clampedDeposit, active.targetRaise, active.totalCurveTokensAllocated)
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
      const netQ = (parsedSwapIn * 9600n) / 10000n;
      estSwapOut = (netQ * active.reserveToken) / (active.reserveQuote + netQ);
    } else {
      const grossQ = (parsedSwapIn * active.reserveQuote) / (active.reserveToken + parsedSwapIn);
      estSwapOut = (grossQ * 9600n) / 10000n;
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
        if (shieldedBuy) {
          // 1-Click Automatic Shielded Stealth Buy — zero manual registration, zero commit-reveal wait!
          const fresh = createFreshStealthWallet();
          const txHash = await safeWriteContract({
            walletClient,
            account: userAddr,
            address: active.pool,
            abi: AMM_POOL_ABI,
            functionName: 'swapBuyTo',
            args: [parsedSwapIn, minOut, fresh.address],
            value: isNative ? parsedSwapIn : 0n,
          });
          await waitForConfirmedReceipt(txHash);
          addStealthPosition({
            id: `${active.token.toLowerCase()}:${fresh.address.toLowerCase()}`,
            token: active.token,
            tokenSymbol: active.symbol,
            tokenName: active.name,
            pool: active.pool,
            quoteSymbol: active.quoteInfo.symbol,
            stealthAddress: fresh.address,
            stealthPrivateKey: fresh.privateKey,
            boughtQuoteWei: parsedSwapIn.toString(),
            txHash,
            createdAt: Date.now(),
          });
          setLastStealthAddr(fresh.address);
          onNotify({
            tone: 'success',
            title: `Shielded Buy Settled → Fresh Stealth Wallet`,
            message: `$${active.symbol} delivered privately to ${shortAddr(fresh.address)} (unlinked from your main wallet). Saved automatically in Ghost Vault!`,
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
          setLastStealthAddr(null);
          onNotify({
            tone: 'success',
            title: `Bought $${active.symbol} on Live V2 Pool`,
            message: `4% automatic tax routed live into PoodfunGhostVault (80% Vault · 15% Burn · 5% Flap).`,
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
          message: `Swap settled on-chain and 4% tax accrued into PoodfunGhostVault.`,
        });
      }

      await onRefreshAll();
      const freshSwaps = await fetchPoolSwaps(active.pool);
      setSwaps(freshSwaps);
    } catch (err) {
      onNotify(toUserNotice(err, `V2 ${swapSide.toLowerCase()} failed`));
    } finally {
      setSwapping(false);
    }
  }

  async function handleVaultRoleClaim(role: 'creator' | 'community' | 'platform') {
    if (!active || !isDeployedAddress(active.vault)) return;
    setClaimingRole(role);
    try {
      const { walletClient, account: userAddr } = await getConnectedWalletClient();
      onAccountSynced(userAddr);

      const fnName =
        role === 'creator'
          ? 'claimCreatorPayout'
          : role === 'community'
            ? 'claimCommunityPayout'
            : 'claimPlatformRevenue';

      const hash = await safeWriteContract({
        walletClient,
        account: userAddr,
        address: active.vault,
        abi: VAULT_ABI,
        functionName: fnName,
        args: [userAddr],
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

  const openPriceQuote = Number(formatEther(active.targetRaise)) / 800_000_000;
  const spotQuote = active.launched ? Number(formatEther(active.spotPriceQuotePerToken)) : openPriceQuote;
  const spotUsd = spotQuote * active.quoteInfo.priceUsd;
  const openUsd = openPriceQuote * active.quoteInfo.priceUsd;
  const priceDeltaPct = active.launched && openUsd > 0 ? ((spotUsd - openUsd) / openUsd) * 100 : 0;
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
                    <CheckCircle2 className="h-3 w-3" /> Graduated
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
                <a href={active.twitter} target="_blank" rel="noreferrer" className="hover:text-[#f7f9ff]">
                  <Twitter className="h-3 w-3" />
                </a>
              )}
              {active.telegram && (
                <a href={active.telegram} target="_blank" rel="noreferrer" className="hover:text-[#f7f9ff]">
                  <Send className="h-3 w-3" />
                </a>
              )}
              {active.website && (
                <a href={active.website} target="_blank" rel="noreferrer" className="hover:text-[#f7f9ff]">
                  <Globe className="h-3 w-3" />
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
              <dd className="text-[13.5px] font-semibold text-[#f7f9ff]">4.0%</dd>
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
                        ['guard', 'Liquidity Guard', '≤2%'],
                        ['vault', '2-Phase Vault', active.isPhase2AutoSunset ? 'P2' : 'P1'],
                        ['dock', 'TokenDock', '200M'],
                        ['disclosure', 'Flap Spec', null],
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

                {/* TAB 2: All-800M Liquidity Guard + $10M Stress Simulator */}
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

                {/* TAB 3: 2-Phase Auto-Sunset Vault */}
                {bottomTab === 'vault' && (
                  <div className="p-4 space-y-4">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#5cc8f5]">
                        <Flame className="h-4 w-4" />
                        2-Phase Auto-Sunset Tax Vault (60/35/5 &rarr; 45/50/5 at 1.5&times;)
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                          active.isPhase2AutoSunset
                            ? 'bg-[#48dfa8]/14 text-[#48dfa8]'
                            : 'bg-[#5cc8f5]/14 text-[#5cc8f5]'
                        }`}
                      >
                        {active.isPhase2AutoSunset ? 'Phase 2 · Auto-Sunset Live' : 'Phase 1 · Recouping LP'}
                      </span>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-[#8391ae]">Ghost Angel 1.5&times; Principal Recoupment</span>
                        <span className="font-mono-num text-[#f7f9ff] font-semibold">{recoupPct.toFixed(2)}%</span>
                      </div>
                      <div className="h-2 rounded-full bg-[#0b101b] overflow-hidden border border-[#27324a]">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-[#52e3be] to-[#5cc8f5]"
                          style={{ width: `${Math.max(recoupPct, 2)}%` }}
                        />
                      </div>
                      <p className="font-mono-num text-[11px] text-[#8391ae]">
                        {fmtTokenWei(active.angelPoolAccrued, 5)} / {fmtTokenWei(active.angelRecoupCap, 5)}{' '}
                        {active.quoteInfo.symbol}
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                      <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-3">
                        <p className="text-[10.5px] text-[#8391ae]">Creator Unclaimed Tax Revenue</p>
                        <p className="font-mono-num text-sm font-semibold text-[#f7f9ff] mt-0.5 inline-flex items-center gap-1.5">
                          <QuoteLogo symbol={active.quoteInfo.symbol} size={14} />
                          {fmtTokenWei(
                            active.creatorRevenueAccrued > active.creatorRevenueClaimed
                              ? active.creatorRevenueAccrued - active.creatorRevenueClaimed
                              : 0n,
                            5
                          )}{' '}
                          {active.quoteInfo.symbol}
                        </p>
                      </div>
                      <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-3">
                        <p className="text-[10.5px] text-[#8391ae]">Community / Platform Unclaimed</p>
                        <p className="font-mono-num text-sm font-semibold text-[#5cc8f5] mt-0.5 inline-flex items-center gap-1.5">
                          <QuoteLogo symbol={active.quoteInfo.symbol} size={14} />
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

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={onOpenVault}
                        className="poodfun-pearl-btn rounded-xl px-4 py-2 text-xs"
                      >
                        Stealth Claim Ghost Notes
                      </button>
                      {isCreator && (
                        <>
                          <button
                            type="button"
                            disabled={claimingRole !== null}
                            onClick={() => handleVaultRoleClaim('creator')}
                            className="rounded-xl border border-[#27324a] bg-[#0b101b] px-3.5 py-2 text-xs font-medium text-[#f7f9ff] hover:border-[#3d4e70] disabled:opacity-50"
                          >
                            {claimingRole === 'creator' ? 'Claiming…' : 'Claim Creator'}
                          </button>
                          <button
                            type="button"
                            disabled={claimingRole !== null}
                            onClick={() => handleVaultRoleClaim('community')}
                            className="rounded-xl border border-[#27324a] bg-[#0b101b] px-3.5 py-2 text-xs font-medium text-[#5cc8f5] hover:border-[#3d4e70] disabled:opacity-50"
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
                          className="rounded-xl border border-[#27324a] bg-[#0b101b] px-3.5 py-2 text-xs font-medium text-[#48dfa8] hover:border-[#3d4e70] disabled:opacity-50"
                        >
                          {claimingRole === 'platform' ? 'Claiming…' : 'Claim Platform'}
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* TAB 4: TokenDock Custody */}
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

                {/* TAB 5: Live Flap Spec Disclosure */}
                {bottomTab === 'disclosure' && (
                  <div className="p-4">
                    <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-3.5">
                      <p className="text-[10.5px] uppercase tracking-wider text-[#52e3be] font-semibold mb-1.5">
                        Live On-Chain Vault.description()
                      </p>
                      <p className="font-mono-num text-[11px] text-[#bcc6dc] leading-relaxed break-words">
                        {active.vaultDescription || 'Read directly from deployed PoodfunGhostVault contract.'}
                      </p>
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

              {/* 1-Click Automatic Shielded Stealth Buy Toggle (Zero Registration!) */}
              {swapSide === 'BUY' && (
                <button
                  type="button"
                  onClick={() => setShieldedBuy((v) => !v)}
                  className={`w-full flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                    shieldedBuy
                      ? 'border-[#52e3be]/45 bg-[#52e3be]/10'
                      : 'border-[#27324a] bg-[#0b101b] hover:border-[#3d4e70]'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Shield className={`h-4 w-4 shrink-0 ${shieldedBuy ? 'text-[#52e3be]' : 'text-[#8391ae]'}`} />
                    <div className="min-w-0">
                      <p className="text-[12px] font-semibold text-[#f7f9ff] leading-tight">
                        Shielded Stealth Buy
                      </p>
                      <p className="text-[10.5px] text-[#8391ae] truncate">
                        {shieldedBuy
                          ? 'Auto-routes tokens to fresh unlinked wallet (1 click)'
                          : 'Standard buy directly to connected wallet'}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`h-5 w-9 rounded-full p-0.5 transition-colors shrink-0 ${
                      shieldedBuy ? 'bg-[#48dfa8]' : 'bg-[#27324a]'
                    }`}
                  >
                    <span
                      className={`block h-4 w-4 rounded-full bg-[#0b101b] transition-transform ${
                        shieldedBuy ? 'translate-x-4' : 'translate-x-0'
                      }`}
                    />
                  </span>
                </button>
              )}

              {/* Route Flag */}
              <div className="flex items-center justify-between rounded-lg bg-[#192135] px-3 py-2 text-[11.5px] text-[#bcc6dc]">
                <span>{swapSide === 'BUY' && shieldedBuy ? 'Flap V2 · Stealth Delivery' : 'Routed to Flap V2 AMM'}</span>
                <span className="font-mono-num text-[#52e3be] text-[11px]">80% Float · LP Burned</span>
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
                ) : swapSide === 'BUY' && shieldedBuy ? (
                  <Shield className="h-4 w-4" />
                ) : (
                  <ArrowDownUp className="h-4 w-4" />
                )}
                {swapping
                  ? 'Executing V2 Swap…'
                  : swapSide === 'BUY'
                    ? shieldedBuy
                      ? `Shielded Buy ${active.symbol}`
                      : `Buy ${active.symbol}`
                    : `Sell ${active.symbol}`}
              </button>

              {lastStealthAddr && swapSide === 'BUY' && (
                <div className="rounded-xl border border-[#52e3be]/35 bg-[#52e3be]/10 p-3 flex items-center justify-between gap-2 text-[11px]">
                  <div className="min-w-0">
                    <p className="font-semibold text-[#9af4d8]">Delivered to Stealth Wallet</p>
                    <p className="font-mono-num text-[#bcc6dc] truncate">{shortAddr(lastStealthAddr, 8, 6)}</p>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenVault}
                    className="rounded-lg bg-[#48dfa8]/20 border border-[#48dfa8]/35 px-2.5 py-1.5 font-semibold text-[#9af4d8] hover:bg-[#48dfa8]/30 shrink-0"
                  >
                    Ghost Vault
                  </button>
                </div>
              )}

              <p className="text-center text-[11px] text-[#8391ae]">
                4.0% all-in-one tax included (80% Vault · 15% Burn · 5% Flap)
              </p>
            </div>
          )}

          {/* Bottom-Right Card 1: Curve / Vault Status (exact usepod.fun Curve Card) */}
          <div className="poodfun-card rounded-[14px] p-4 space-y-3">
            {active.launched ? (
              <>
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-[#f7f9ff]">
                    <CheckCircle2 className="h-4 w-4 text-[#48dfa8]" />
                    Curve complete
                  </span>
                  <span className="font-mono-num text-[11px] text-[#5cc8f5]">
                    {active.isPhase2AutoSunset ? 'Phase 2 Sunset' : `P1 · ${recoupPct.toFixed(1)}%`}
                  </span>
                </div>
                <p className="text-xs text-[#8391ae]">
                  {fmtTokenWei(active.targetRaise, 3)} {active.quoteInfo.symbol} raised · trading live on V2 with
                  &le;2.00%/24h anti-dump guard.
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onOpenVault}
                    className="flex-1 h-9 rounded-lg border border-[#27324a] bg-[#192135] text-xs font-semibold text-[#f7f9ff] hover:border-[#3d4e70] transition-colors"
                  >
                    Ghost Vault {activeNotesCount > 0 ? `(${activeNotesCount})` : ''}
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
