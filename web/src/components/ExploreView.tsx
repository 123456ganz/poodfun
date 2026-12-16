'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Clock,
  Coins,
  Layers,
  Lock,
  Plus,
  RefreshCw,
  Shield,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import { formatEther } from 'viem';
import { QUOTE_TOKENS, fmtCompact, fmtTokenWei, type LaunchSnapshot } from '@/lib/chain';

type PairFilter = 'ALL' | 'NATIVE' | 'STABLECOIN' | 'STOCK_RWA';
type StatusFilter = 'ALL' | 'LIVE' | 'FUNDRAISING';

export function ExploreView({
  launches,
  loading,
  onSelectLaunch,
  onNavigate,
  onOpenFaucet,
  onRefresh,
}: {
  launches: LaunchSnapshot[];
  loading: boolean;
  onSelectLaunch: (launcher: string) => void;
  onNavigate: (tab: 'terminal' | 'vault' | 'create' | 'spec') => void;
  onOpenFaucet: () => void;
  onRefresh: () => void;
}) {
  const [pairFilter, setPairFilter] = useState<PairFilter>('ALL');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [nowSec, setNowSec] = useState<number | null>(null);

  useEffect(() => {
    setNowSec(Math.floor(Date.now() / 1000));
    const timer = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 30_000);
    return () => clearInterval(timer);
  }, []);

  const filtered = useMemo(() => {
    return launches.filter((l) => {
      if (pairFilter !== 'ALL' && l.quoteInfo.category !== pairFilter) return false;
      if (statusFilter === 'LIVE' && !l.launched) return false;
      if (statusFilter === 'FUNDRAISING' && l.launched) return false;
      return true;
    });
  }, [launches, pairFilter, statusFilter]);

  const totalTvlUsd = useMemo(() => {
    return launches.reduce((acc, l) => {
      const q = l.launched ? Number(formatEther(l.reserveQuote)) * 2 : Number(formatEther(l.raised));
      return acc + q * l.quoteInfo.priceUsd;
    }, 0);
  }, [launches]);

  const totalNotes = useMemo(() => launches.reduce((a, l) => a + l.noteCount, 0), [launches]);
  const liveCount = useMemo(() => launches.filter((l) => l.launched).length, [launches]);

  return (
    <div className="space-y-8">
      {/* Institutional Asymmetric Hero */}
      <section className="poodfun-card rounded-[28px] p-6 sm:p-9 relative overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-28 -right-24 h-80 w-80 rounded-full bg-emerald-400/10 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-28 left-1/3 h-72 w-72 rounded-full bg-sky-400/10 blur-3xl"
        />

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center relative">
          <div className="lg:col-span-7 space-y-5">
            <div className="inline-flex items-center gap-2 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-3 py-1 text-xs font-medium text-emerald-300">
              <Shield className="h-3.5 w-3.5" />
              Powered by Flap Pool Launch · BNB Chain Testnet Live
            </div>

            <h1 className="text-3xl sm:text-5xl font-bold tracking-tight leading-[1.08] text-white">
              Shielded Liquidity.
              <br />
              <span className="poodfun-gradient-text">Unbreakable Charts.</span>
            </h1>

            <p className="text-sm sm:text-base text-slate-300 leading-relaxed max-w-2xl">
              Crowdfund PancakeSwap V2 liquidity privately across{' '}
              <span className="text-white font-medium">BNB, USDT, USD1 &amp; Tokenized Stocks (TSLAon, NVDAon, AAPLon)</span>.
              Variable deposits auto-slice into uniform{' '}
              <span className="text-emerald-300 font-medium">Ghost Bearer Notes</span> priced on a virtual curve—with
              ALL 800M TokenDock supply protected by a hard{' '}
              <span className="text-sky-300 font-medium">&le;2.00% V2 pool-depth 24h anti-dump ceiling</span>.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => onNavigate('create')}
                className="poodfun-btn-primary inline-flex items-center gap-2 rounded-2xl px-5 py-3 text-sm"
              >
                <Plus className="h-4 w-4" />
                Launch Shielded Pool
              </button>
              <button
                type="button"
                onClick={() => {
                  if (launches[0]) onSelectLaunch(launches[0].launcher);
                  else onNavigate('terminal');
                }}
                className="inline-flex items-center gap-2 rounded-2xl border border-slate-700/80 bg-slate-900/80 px-5 py-3 text-sm font-medium text-slate-100 hover:border-emerald-400/40 hover:text-emerald-200 transition"
              >
                <TrendingUp className="h-4 w-4 text-emerald-300" />
                Open Live Terminal
              </button>
              <button
                type="button"
                onClick={onOpenFaucet}
                className="inline-flex items-center gap-2 rounded-2xl border border-sky-400/25 bg-sky-400/10 px-4 py-3 text-sm font-medium text-sky-200 hover:bg-sky-400/15 transition"
              >
                <Coins className="h-4 w-4" />
                Free Testnet Quotes
              </button>
            </div>
          </div>

          {/* Right: Live Protocol Invariants Prism Card */}
          <div className="lg:col-span-5">
            <div className="rounded-3xl border border-slate-800/90 bg-slate-950/75 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <img
                    src="/poodfun-logo-192.png"
                    alt="Poodfun"
                    className="h-9 w-9 rounded-xl border border-emerald-400/25 object-cover"
                  />
                  <div>
                    <p className="text-xs font-semibold text-white">All-in-One Pool Launch Engine</p>
                    <p className="text-[11px] text-slate-400">Zero fee sliders · Enforceable on-chain</p>
                  </div>
                </div>
                <span className="rounded-full bg-emerald-400/15 border border-emerald-400/30 px-2.5 py-0.5 font-mono-num text-[10px] font-semibold text-emerald-300">
                  lf-v1 · pl-v1
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-2xl border border-slate-800/80 bg-slate-900/55 p-3">
                  <p className="text-[10px] uppercase tracking-wider text-slate-500">Fixed Token Supply</p>
                  <p className="font-mono-num text-sm font-bold text-white mt-0.5">1,000,000,000</p>
                  <p className="text-[10px] text-slate-400">20% V2 Pool · 80% TokenDock</p>
                </div>
                <div className="rounded-2xl border border-slate-800/80 bg-slate-900/55 p-3">
                  <p className="text-[10px] uppercase tracking-wider text-slate-500">Anti-Dump Vesting</p>
                  <p className="font-mono-num text-sm font-bold text-emerald-300 mt-0.5">&le; 2.00% / 24h</p>
                  <p className="text-[10px] text-slate-400">All 800M guarded · Fair quota</p>
                </div>
                <div className="rounded-2xl border border-slate-800/80 bg-slate-900/55 p-3">
                  <p className="text-[10px] uppercase tracking-wider text-slate-500">Auto-Sunset Split</p>
                  <p className="font-mono-num text-sm font-bold text-sky-300 mt-0.5">60/35/5 → 45/50/5</p>
                  <p className="text-[10px] text-slate-400">Flips automatically at 1.5×</p>
                </div>
                <div className="rounded-2xl border border-slate-800/80 bg-slate-900/55 p-3">
                  <p className="text-[10px] uppercase tracking-wider text-slate-500">Stealth Privacy</p>
                  <p className="font-mono-num text-sm font-bold text-white mt-0.5">EIP-712 Notes</p>
                  <p className="text-[10px] text-slate-400">Auto-sliced · Relayer · Split</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Live On-Chain Protocol KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="poodfun-card rounded-2xl p-4">
          <p className="text-[11px] uppercase tracking-wider text-slate-400">On-Chain Liquidity Tracked</p>
          <p className="font-mono-num text-xl font-bold text-white mt-1">${fmtCompact(totalTvlUsd, 2)}</p>
          <p className="text-[11px] text-emerald-300/90 mt-0.5">Live BSC Testnet pools &amp; curves</p>
        </div>
        <div className="poodfun-card rounded-2xl p-4">
          <p className="text-[11px] uppercase tracking-wider text-slate-400">Active / Migrated Pools</p>
          <p className="font-mono-num text-xl font-bold text-white mt-1">
            {launches.length} <span className="text-sm font-normal text-slate-400">({liveCount} Live V2)</span>
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">Atomic 1B supply deployment</p>
        </div>
        <div className="poodfun-card rounded-2xl p-4">
          <p className="text-[11px] uppercase tracking-wider text-slate-400">Shielded Ghost Notes</p>
          <p className="font-mono-num text-xl font-bold text-emerald-300 mt-1">{totalNotes}</p>
          <p className="text-[11px] text-slate-400 mt-0.5">Uniform EIP-712 commitments</p>
        </div>
        <div className="poodfun-card rounded-2xl p-4">
          <p className="text-[11px] uppercase tracking-wider text-slate-400">Supported Flap Pairs</p>
          <p className="font-mono-num text-xl font-bold text-sky-300 mt-1">{QUOTE_TOKENS.length} Assets</p>
          <p className="text-[11px] text-slate-400 mt-0.5">BNB · Stablecoins · RWA Stocks</p>
        </div>
      </section>

      {/* Filter Bar + Launch Grid */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ['ALL', 'All Pairs'],
                ['NATIVE', 'Native BNB'],
                ['STABLECOIN', 'Stablecoins (USDT · USD1)'],
                ['STOCK_RWA', 'Tokenized Stocks (TSLA · NVDA · AAPL)'],
              ] as [PairFilter, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setPairFilter(key)}
                className={`rounded-xl px-3.5 py-2 text-xs font-medium transition border ${
                  pairFilter === key
                    ? 'border-emerald-400/45 bg-emerald-400/15 text-emerald-200'
                    : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            {(
              [
                ['ALL', 'All'],
                ['LIVE', 'Live V2'],
                ['FUNDRAISING', 'Curve Open'],
              ] as [StatusFilter, string][]
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setStatusFilter(k)}
                className={`rounded-xl px-3 py-1.5 text-xs font-medium transition ${
                  statusFilter === k ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {lbl}
              </button>
            ))}
            <button
              type="button"
              onClick={onRefresh}
              aria-label="Refresh on-chain launches"
              className="rounded-xl border border-slate-800 bg-slate-900/70 p-2 text-slate-300 hover:border-emerald-400/40 hover:text-emerald-300 transition"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {loading && launches.length === 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="poodfun-card rounded-3xl p-6 h-56 animate-pulse bg-slate-900/60" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="poodfun-card rounded-3xl p-10 text-center space-y-3">
            <Layers className="h-8 w-8 text-slate-500 mx-auto" />
            <p className="text-sm font-medium text-white">No live launches match this filter yet</p>
            <p className="text-xs text-slate-400">
              Try switching quote categories or launch a new Shielded Pool in 1 click.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filtered.map((item) => {
              const targetNum = Math.max(Number(formatEther(item.targetRaise)), 1e-12);
              const raisedNum = Number(formatEther(item.raised));
              const fillPct = Math.min((raisedNum / targetNum) * 100, 100);
              const isExpired = !item.launched && nowSec !== null && BigInt(nowSec) >= item.saleDeadline;
              const recoupPct =
                item.angelRecoupCap > 0n
                  ? Math.min(
                      (Number(formatEther(item.angelPoolAccrued)) / Number(formatEther(item.angelRecoupCap))) * 100,
                      100
                    )
                  : 0;
              const spotUsd =
                item.launched && item.spotPriceQuotePerToken > 0n
                  ? Number(formatEther(item.spotPriceQuotePerToken)) * item.quoteInfo.priceUsd
                  : 0;
              const mcapUsd = spotUsd * 1_000_000_000;

              return (
                <div
                  key={item.launcher}
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectLaunch(item.launcher)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectLaunch(item.launcher);
                    }
                  }}
                  className="poodfun-card poodfun-card-hover rounded-3xl p-5 cursor-pointer flex flex-col justify-between gap-4 text-left focus:outline-none focus:ring-2 focus:ring-emerald-400/50"
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className="h-11 w-11 rounded-2xl flex items-center justify-center font-mono-num font-bold text-sm text-slate-950 shrink-0 shadow-lg"
                          style={{
                            background: `linear-gradient(135deg, ${item.accent} 0%, #38BDF8 100%)`,
                          }}
                        >
                          {item.symbol.slice(0, 3)}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <h3 className="text-base font-semibold text-white truncate">{item.name}</h3>
                            <span className="font-mono-num text-xs text-slate-400">${item.symbol}</span>
                          </div>
                          <div className="flex items-center gap-2 mt-0.5">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-medium border ${
                                item.quoteInfo.category === 'STOCK_RWA'
                                  ? 'bg-sky-400/15 text-sky-300 border-sky-400/30'
                                  : item.quoteInfo.category === 'NATIVE'
                                    ? 'bg-emerald-400/15 text-emerald-300 border-emerald-400/30'
                                    : 'bg-teal-400/15 text-teal-200 border-teal-400/30'
                              }`}
                            >
                              Pair: {item.quoteInfo.symbol}
                            </span>
                            <span className="text-[11px] text-slate-400 truncate">{item.category}</span>
                          </div>
                        </div>
                      </div>

                      {item.launched ? (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/15 border border-emerald-400/30 px-2.5 py-1 text-[11px] font-medium text-emerald-300 shrink-0">
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                          Live V2
                        </span>
                      ) : isExpired ? (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/15 border border-amber-400/30 px-2.5 py-1 text-[11px] font-medium text-amber-200 shrink-0">
                          <Clock className="h-3 w-3" />
                          Expired · Refundable
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-sky-400/15 border border-sky-400/30 px-2.5 py-1 text-[11px] font-medium text-sky-300 shrink-0">
                          <Lock className="h-3 w-3" />
                          Curve Open
                        </span>
                      )}
                    </div>

                    <p className="text-xs text-slate-300/90 leading-relaxed line-clamp-2">{item.tagline}</p>

                    {item.launched ? (
                      <div className="grid grid-cols-3 gap-2.5 pt-1">
                        <div className="rounded-2xl bg-slate-950/65 border border-slate-800/80 px-3 py-2">
                          <p className="text-[10px] text-slate-500 uppercase">FDV (Live V2)</p>
                          <p className="font-mono-num text-xs font-semibold text-white mt-0.5">
                            ${fmtCompact(mcapUsd, 1)}
                          </p>
                        </div>
                        <div className="rounded-2xl bg-slate-950/65 border border-slate-800/80 px-3 py-2">
                          <p className="text-[10px] text-slate-500 uppercase">V2 Pool Quote</p>
                          <p className="font-mono-num text-xs font-semibold text-emerald-300 mt-0.5">
                            {fmtTokenWei(item.reserveQuote, 4)} {item.quoteInfo.symbol}
                          </p>
                        </div>
                        <div className="rounded-2xl bg-slate-950/65 border border-slate-800/80 px-3 py-2">
                          <p className="text-[10px] text-slate-500 uppercase">Vault Phase</p>
                          <p className="font-mono-num text-xs font-semibold text-sky-300 mt-0.5">
                            {item.isPhase2AutoSunset ? 'Phase 2 · Sunset' : `P1 · ${recoupPct.toFixed(1)}%`}
                          </p>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2 pt-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-slate-400">Shielded Curve Fill</span>
                          <span className="font-mono-num font-semibold text-white">
                            {fmtTokenWei(item.raised, 4)} / {fmtTokenWei(item.targetRaise, 4)} {item.quoteInfo.symbol}{' '}
                            <span className="text-emerald-300">({fillPct.toFixed(0)}%)</span>
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-slate-900 overflow-hidden border border-slate-800">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-sky-400 transition-all duration-300"
                            style={{ width: `${fillPct}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between pt-3 border-t border-slate-800/80 text-xs">
                    <div className="flex items-center gap-3 text-slate-400">
                      <span className="inline-flex items-center gap-1">
                        <Sparkles className="h-3.5 w-3.5 text-emerald-300" />
                        <span className="font-mono-num text-slate-200">{item.noteCount}</span> Ghost Notes
                      </span>
                      {item.launched && (
                        <span>
                          <span className="font-mono-num text-slate-200">{item.tradeCount}</span> V2 Swaps
                        </span>
                      )}
                    </div>
                    <span className="inline-flex items-center gap-1 font-medium text-emerald-300">
                      {item.launched ? 'Trade & Inspect' : isExpired ? 'Inspect & Refund' : 'Deposit Shielded LP'}
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
