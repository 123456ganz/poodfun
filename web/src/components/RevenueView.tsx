'use client';

import { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  Flame,
  Gift,
  KeyRound,
  Loader2,
  Shield,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { formatEther, type Address } from 'viem';
import {
  BSCSCAN_BASE,
  fmtCompact,
  fmtTokenWei,
  getConnectedWalletClient,
  isDeployedAddress,
  safeWriteContract,
  shortAddr,
  waitForConfirmedReceipt,
  type LaunchSnapshot,
} from '@/lib/chain';
import { VAULT_ABI } from '@/lib/abis';
import { toUserNotice, type UserNotice } from '@/lib/friendlyErrors';
import { TokenAvatar } from './TokenAvatar';
import { QuoteLogo } from './QuoteLogo';

function toUsd(wei: bigint, priceUsd: number): number {
  return Number(formatEther(wei)) * priceUsd;
}

export function RevenueView({
  launches,
  account,
  onAccountSynced,
  onSelectLaunch,
  onOpenRewards,
  onRefreshAll,
  onNotify,
}: {
  launches: LaunchSnapshot[];
  account: Address | null;
  onAccountSynced: (acc: Address) => void;
  onSelectLaunch: (launcher: string) => void;
  onOpenRewards?: () => void;
  onRefreshAll: () => Promise<void>;
  onNotify: (n: UserNotice) => void;
}) {
  const [claimingKey, setClaimingKey] = useState<string | null>(null);

  const liveLaunches = useMemo(() => launches.filter((l) => l.launched), [launches]);

  const totals = useMemo(() => {
    let volumeUsd = 0;
    let vaultRevUsd = 0;
    let creatorAccruedUsd = 0;
    let traderAccruedUsd = 0;
    let platformAccruedUsd = 0;

    for (const l of liveLaunches) {
      const p = l.quoteInfo.priceUsd;
      volumeUsd += toUsd(l.totalVolumeQuote, p);
      vaultRevUsd += toUsd(l.totalRevenue, p);
      creatorAccruedUsd += toUsd(l.creatorRevenueAccrued, p);
      traderAccruedUsd += toUsd(l.traderRevenueAccrued, p);
      platformAccruedUsd += toUsd(l.platformRevenueAccrued, p);
    }

    // Vault receives 85% of the clean 2.0% trading tax (10% burned + 5% Flap commission)
    const grossTaxUsd = vaultRevUsd > 0 ? vaultRevUsd / 0.85 : volumeUsd * 0.02;
    const burnedTaxUsd = grossTaxUsd * 0.10;
    const flapCommUsd = grossTaxUsd * 0.05;

    return {
      volumeUsd,
      grossTaxUsd,
      vaultRevUsd,
      creatorAccruedUsd,
      traderAccruedUsd,
      platformAccruedUsd,
      burnedTaxUsd,
      flapCommUsd,
    };
  }, [liveLaunches]);

  async function handleClaimPlatform(launch: LaunchSnapshot) {
    if (!isDeployedAddress(launch.vault)) return;
    const key = `platform:${launch.launcher}`;
    setClaimingKey(key);
    try {
      const { walletClient, account: acc } = await getConnectedWalletClient();
      onAccountSynced(acc);
      const hash = await safeWriteContract({
        walletClient,
        account: acc,
        address: launch.vault,
        abi: VAULT_ABI,
        functionName: 'claimPlatform',
        args: [],
      });
      await waitForConfirmedReceipt(hash);
      onNotify({
        tone: 'success',
        title: `Platform revenue claimed ($${launch.symbol})`,
        message: `10% Vault Treasury fee settled on-chain to ${shortAddr(launch.platformTreasury)}.`,
      });
      await onRefreshAll();
    } catch (err) {
      onNotify(toUserNotice(err, `Treasury claim failed for $${launch.symbol}`));
    } finally {
      setClaimingKey(null);
    }
  }

  return (
    <div className="space-y-5">
      {/* Overview Header */}
      <section className="poodfun-overview-banner rounded-[20px] px-5 sm:px-7 py-5 sm:py-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
        <div className="space-y-2 max-w-2xl">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-[#52e3be]/14 border border-[#52e3be]/30 px-2.5 py-0.5 text-[11px] font-medium text-[#9af4d8]">
            <BarChart3 className="h-3 w-3" />
            Clean 2.0% All-in-One Fee Engine · Zero Fee Sliders
          </div>
          <h1 className="text-2xl sm:text-[32px] font-semibold tracking-[-0.04em] text-[#f7f9ff] leading-tight">
            Protocol &amp; Creator Revenue
          </h1>
          <p className="text-[13px] text-[#bcc6dc] leading-relaxed">
            Every trade pays a trader-friendly <span className="text-[#f7f9ff] font-medium">2.0% tax</span> split
            transparently on-chain: <span className="text-[#9af4d8] font-medium">85% to Vault</span> (50% Creator
            Private Notes · 40% Direct &amp; Private Trader Rewards · 10% Platform), <span className="text-[#fbbf24] font-medium">10% Auto-Burn</span>,
            and <span className="text-[#5cc8f5] font-medium">5% Flap Commission</span>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#27324a] bg-[#0b101b]/80 px-3 py-1.5 text-xs text-[#bcc6dc]">
            <CheckCircle2 className="h-3.5 w-3.5 text-[#48dfa8]" />
            <span className="font-mono-num font-semibold text-[#f7f9ff]">{liveLaunches.length}</span> Active Vaults
          </span>
          {onOpenRewards && (
            <button
              type="button"
              onClick={onOpenRewards}
              className="poodfun-pearl-btn inline-flex items-center gap-1.5 h-9 rounded-full px-4 text-xs"
            >
              <Gift className="h-3.5 w-3.5" />
              Claim Rewards &amp; Creator Notes
            </button>
          )}
        </div>
      </section>

      {/* 4 Real-Time Revenue KPI Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <div className="poodfun-card rounded-[16px] p-4 space-y-1.5">
          <div className="flex items-center justify-between text-[11.5px] text-[#8391ae]">
            <span>Total V2 Volume</span>
            <TrendingUp className="h-3.5 w-3.5 text-[#52e3be]" />
          </div>
          <p className="text-2xl font-semibold tabular-nums tracking-[-0.03em] text-[#f7f9ff]">
            ${fmtCompact(totals.volumeUsd, 2)}
          </p>
          <p className="text-[11px] text-[#8391ae]">
            Total 2.0% Tax: <span className="font-mono-num text-[#bcc6dc]">${fmtCompact(totals.grossTaxUsd, 2)}</span>
          </p>
        </div>

        <div className="poodfun-card rounded-[16px] p-4 space-y-1.5">
          <div className="flex items-center justify-between text-[11.5px] text-[#8391ae]">
            <span>Creator Private Revenue (50%)</span>
            <KeyRound className="h-3.5 w-3.5 text-[#5cc8f5]" />
          </div>
          <p className="text-2xl font-semibold tabular-nums tracking-[-0.03em] text-[#5cc8f5]">
            ${fmtCompact(totals.creatorAccruedUsd, 2)}
          </p>
          <p className="text-[11px] text-[#8391ae]">
            Claimable privately to ANY fresh wallet via Ghost Notes
          </p>
        </div>

        <div className="poodfun-card rounded-[16px] p-4 space-y-1.5">
          <div className="flex items-center justify-between text-[11.5px] text-[#8391ae]">
            <span>Trader Rewards Pool (40%)</span>
            <Shield className="h-3.5 w-3.5 text-[#48dfa8]" />
          </div>
          <p className="text-2xl font-semibold tabular-nums tracking-[-0.03em] text-[#48dfa8]">
            ${fmtCompact(totals.traderAccruedUsd, 2)}
          </p>
          <p className="text-[11px] text-[#8391ae]">
            Directly claimable by all traders + 150M guarded tokens
          </p>
        </div>

        <div className="poodfun-card rounded-[16px] p-4 space-y-1.5">
          <div className="flex items-center justify-between text-[11.5px] text-[#8391ae]">
            <span>Platform (10%) &amp; Auto-Burn</span>
            <Flame className="h-3.5 w-3.5 text-[#fbbf24]" />
          </div>
          <p className="text-2xl font-semibold tabular-nums tracking-[-0.03em] text-[#f7f9ff]">
            ${fmtCompact(totals.platformAccruedUsd, 2)}
          </p>
          <p className="text-[11px] text-[#8391ae]">
            Burned: <span className="font-mono-num text-[#fbbf24]">${fmtCompact(totals.burnedTaxUsd, 2)}</span> · Flap:{' '}
            <span className="font-mono-num text-[#bcc6dc]">${fmtCompact(totals.flapCommUsd, 2)}</span>
          </p>
        </div>
      </section>

      {/* Clean Single Visual 2.0% Fee Split Bar */}
      <section className="poodfun-card rounded-[18px] p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-semibold text-[#f7f9ff]">Immutable 2.0% Trade Fee Distribution</span>
          <span className="rounded-full bg-[#48dfa8]/15 border border-[#48dfa8]/30 px-2.5 py-0.5 text-[10.5px] font-semibold text-[#9af4d8]">
            Simple &amp; Permanent — Zero Confusing Phases
          </span>
        </div>

        <div className="h-3 rounded-full overflow-hidden flex bg-[#0b101b]">
          <div className="bg-[#5cc8f5] h-full" style={{ width: '42.5%' }} title="42.5% of tax (0.85% vol) -> Creator Private" />
          <div className="bg-[#48dfa8] h-full" style={{ width: '34%' }} title="34% of tax (0.68% vol) -> Trader Rewards" />
          <div className="bg-[#fbbf24] h-full" style={{ width: '10%' }} title="10% of tax (0.20% vol) -> Auto-Burn" />
          <div className="bg-[#a78bfa] h-full" style={{ width: '8.5%' }} title="8.5% of tax (0.17% vol) -> Platform" />
          <div className="bg-[#94a3b8] h-full" style={{ width: '5%' }} title="5% of tax (0.10% vol) -> Flap Commission" />
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
          <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-2.5">
            <p className="text-[10.5px] text-[#8391ae]">Creator Private</p>
            <p className="font-mono-num font-semibold text-[#5cc8f5]">50% Vault</p>
            <p className="text-[10px] text-[#8391ae]">0.85% of trade</p>
          </div>
          <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-2.5">
            <p className="text-[10.5px] text-[#8391ae]">Trader Rewards</p>
            <p className="font-mono-num font-semibold text-[#48dfa8]">40% Vault</p>
            <p className="text-[10px] text-[#8391ae]">0.68% of trade</p>
          </div>
          <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-2.5">
            <p className="text-[10.5px] text-[#8391ae]">Auto-Burn</p>
            <p className="font-mono-num font-semibold text-[#fbbf24]">10% Tax</p>
            <p className="text-[10px] text-[#8391ae]">0.20% of trade</p>
          </div>
          <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-2.5">
            <p className="text-[10.5px] text-[#8391ae]">Platform</p>
            <p className="font-mono-num font-semibold text-[#c4b5fd]">10% Vault</p>
            <p className="text-[10px] text-[#8391ae]">0.17% of trade</p>
          </div>
          <div className="rounded-xl bg-[#0b101b] border border-[#27324a] p-2.5">
            <p className="text-[10.5px] text-[#8391ae]">Flap Infra</p>
            <p className="font-mono-num font-semibold text-[#cbd5e1]">5% Tax</p>
            <p className="text-[10px] text-[#8391ae]">0.10% of trade</p>
          </div>
        </div>
      </section>

      {/* Per-Market Revenue Breakdown */}
      <section className="poodfun-card rounded-[18px] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#27324a] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[#f7f9ff]">Live On-Chain Vault Revenue</h2>
            <p className="text-xs text-[#8391ae]">
              Real-time quote revenue collected per market from the 2.0% trading fee.
            </p>
          </div>
          <span className="font-mono-num text-[11px] text-[#8391ae] inline-flex items-center gap-1.5">
            <Wallet className="h-3.5 w-3.5 text-[#52e3be]" />
            {account ? shortAddr(account) : 'Connect wallet to claim'}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-[12.5px]">
            <thead className="bg-[#0e1422] border-b border-[#27324a] text-[11px] text-[#8391ae]">
              <tr>
                <th className="py-3 pl-5 pr-3 font-medium">Market</th>
                <th className="py-3 px-3 text-right font-medium">V2 Volume</th>
                <th className="py-3 px-3 text-right font-medium">Vault Revenue (85%)</th>
                <th className="py-3 px-3 text-right font-medium">Creator Pool (50%)</th>
                <th className="py-3 px-3 text-right font-medium">Trader Pool (40%)</th>
                <th className="py-3 px-3 text-right font-medium">Platform (10%)</th>
                <th className="py-3 pl-3 pr-5 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#27324a]/60 tabular-nums">
              {liveLaunches.map((l) => {
                const platformUnclaimed =
                  l.platformRevenueAccrued > l.platformRevenueClaimed
                    ? l.platformRevenueAccrued - l.platformRevenueClaimed
                    : 0n;
                const isTreasury = Boolean(account && account.toLowerCase() === l.platformTreasury.toLowerCase());

                return (
                  <tr key={l.launcher} className="hover:bg-[#192135]/70 transition-colors">
                    <td className="py-3.5 pl-5 pr-3">
                      <div className="flex items-center gap-2.5">
                        <div className="relative shrink-0">
                          <TokenAvatar
                            src={l.image}
                            symbol={l.symbol}
                            accent={l.accent}
                            sizeClass="h-9 w-9"
                            roundedClass="rounded-xl"
                            textClass="text-xs"
                          />
                          <span className="absolute -bottom-0.5 -right-0.5 rounded-full ring-2 ring-[#121827] bg-[#121827]">
                            <QuoteLogo symbol={l.quoteInfo.symbol} size={14} />
                          </span>
                        </div>
                        <div className="min-w-0">
                          <p className="font-semibold text-[#f7f9ff] leading-tight">
                            {l.symbol}{' '}
                            <span className="text-[#8391ae] font-normal text-[11.5px]">/{l.quoteInfo.symbol}</span>
                          </p>
                          <a
                            href={`${BSCSCAN_BASE}/address/${l.vault}`}
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono-num text-[10.5px] text-[#8391ae] hover:text-[#5cc8f5]"
                          >
                            Vault {shortAddr(l.vault, 5, 4)}
                          </a>
                        </div>
                      </div>
                    </td>

                    <td className="py-3.5 px-3 text-right font-mono-num text-[#f7f9ff]">
                      <div>${fmtCompact(toUsd(l.totalVolumeQuote, l.quoteInfo.priceUsd), 2)}</div>
                      <div className="text-[10.5px] text-[#8391ae]">
                        {fmtTokenWei(l.totalVolumeQuote, 4)} {l.quoteInfo.symbol}
                      </div>
                    </td>

                    <td className="py-3.5 px-3 text-right font-mono-num text-[#f7f9ff] font-medium">
                      <div>${fmtCompact(toUsd(l.totalRevenue, l.quoteInfo.priceUsd), 2)}</div>
                      <div className="text-[10.5px] text-[#8391ae]">
                        {fmtTokenWei(l.totalRevenue, 5)} {l.quoteInfo.symbol}
                      </div>
                    </td>

                    <td className="py-3.5 px-3 text-right font-mono-num text-[#5cc8f5]">
                      {fmtTokenWei(l.creatorRevenueAccrued, 5)} {l.quoteInfo.symbol}
                    </td>

                    <td className="py-3.5 px-3 text-right font-mono-num text-[#48dfa8]">
                      {fmtTokenWei(l.traderRevenueAccrued, 5)} {l.quoteInfo.symbol}
                    </td>

                    <td className="py-3.5 px-3 text-right font-mono-num text-[#c4b5fd]">
                      {fmtTokenWei(platformUnclaimed, 5)} {l.quoteInfo.symbol}
                    </td>

                    <td className="py-3.5 pl-3 pr-5 text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {isTreasury && platformUnclaimed > 0n && (
                          <button
                            type="button"
                            disabled={claimingKey === `platform:${l.launcher}`}
                            onClick={() => handleClaimPlatform(l)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[#c4b5fd]/15 border border-[#c4b5fd]/35 px-2.5 py-1 text-[11px] font-semibold text-[#ddd6fe] hover:bg-[#c4b5fd]/25 disabled:opacity-50"
                          >
                            {claimingKey === `platform:${l.launcher}` && <Loader2 className="h-3 w-3 animate-spin" />}
                            Claim 10%
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onSelectLaunch(l.launcher)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#27324a] bg-[#0b101b] px-2.5 py-1 text-[11px] font-medium text-[#bcc6dc] hover:border-[#52e3be]/50 hover:text-[#f7f9ff] transition-colors"
                        >
                          Trade <ArrowUpRight className="h-3 w-3" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
