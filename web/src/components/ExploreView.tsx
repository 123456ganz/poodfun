'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Clock,
  Coins,
  Copy,
  Crown,
  Flame,
  Globe,
  Layers,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Send,
  Shield,
  Sparkles,
  TrendingUp,
  Twitter,
  Zap,
} from 'lucide-react';
import { formatEther } from 'viem';
import {
  QUOTE_TOKENS,
  fetchLiveTickerEvents,
  fmtCompact,
  fmtTokenWei,
  shortAddr,
  type LaunchSnapshot,
  type LiveTickerItem,
} from '@/lib/chain';
import { TokenAvatar } from './TokenAvatar';

type PairFilter = 'ALL' | 'NATIVE' | 'STABLECOIN' | 'STOCK_RWA';
type StatusFilter = 'ALL' | 'LIVE' | 'FUNDRAISING';
type SortMode = 'TRENDING' | 'ALMOST_V2' | 'NEWEST' | 'MOST_NOTES';

function getLaunchMcapUsd(l: LaunchSnapshot): number {
  if (l.launched && l.spotPriceQuotePerToken > 0n) {
    return Number(formatEther(l.spotPriceQuotePerToken)) * l.quoteInfo.priceUsd * 1_000_000_000;
  }
  // Projected V2 open FDV = 5 * targetRaiseUsd (200M = 20% in V2 pool)
  return Number(formatEther(l.targetRaise)) * l.quoteInfo.priceUsd * 5;
}

function getFillPct(l: LaunchSnapshot): number {
  if (l.launched) return 100;
  const target = Math.max(Number(formatEther(l.targetRaise)), 1e-12);
  return Math.min((Number(formatEther(l.raised)) / target) * 100, 100);
}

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
  const [sortMode, setSortMode] = useState<SortMode>('TRENDING');
  const [query, setQuery] = useState('');
  const [copiedAddr, setCopiedAddr] = useState<string | null>(null);
  const [ticker, setTicker] = useState<LiveTickerItem[]>([]);
  const [nowSec, setNowSec] = useState<number | null>(null);

  useEffect(() => {
    setNowSec(Math.floor(Date.now() / 1000));
    const timer = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (launches.length === 0) return;
    let cancelled = false;
    fetchLiveTickerEvents(launches)
      .then((items) => {
        if (!cancelled) setTicker(items);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [launches]);

  // King of the Hill: top live V2 token by MCAP (fallback to highest fill curve)
  const king = useMemo(() => {
    if (launches.length === 0) return null;
    const sorted = [...launches].sort((a, b) => {
      if (a.launched !== b.launched) return a.launched ? -1 : 1;
      return getLaunchMcapUsd(b) - getLaunchMcapUsd(a);
    });
    return sorted[0];
  }, [launches]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = launches.filter((l) => {
      if (pairFilter !== 'ALL' && l.quoteInfo.category !== pairFilter) return false;
      if (statusFilter === 'LIVE' && !l.launched) return false;
      if (statusFilter === 'FUNDRAISING' && l.launched) return false;
      if (q) {
        const hay = `${l.name} ${l.symbol} ${l.quoteInfo.symbol} ${l.tagline} ${l.launcher} ${l.token}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sortMode === 'NEWEST') return list;
    if (sortMode === 'MOST_NOTES') {
      return [...list].sort((a, b) => b.noteCount - a.noteCount || b.tradeCount - a.tradeCount);
    }
    if (sortMode === 'ALMOST_V2') {
      return [...list].sort((a, b) => {
        if (a.launched !== b.launched) return a.launched ? 1 : -1;
        return getFillPct(b) - getFillPct(a);
      });
    }
    // TRENDING: highest live MCAP & trade heat first
    return [...list].sort((a, b) => {
      const scoreA = (a.launched ? 1_000_000 : 0) + getLaunchMcapUsd(a) + a.tradeCount * 25_000 + a.noteCount * 5_000;
      const scoreB = (b.launched ? 1_000_000 : 0) + getLaunchMcapUsd(b) + b.tradeCount * 25_000 + b.noteCount * 5_000;
      return scoreB - scoreA;
    });
  }, [launches, pairFilter, statusFilter, sortMode, query]);

  const totalTvlUsd = useMemo(() => {
    return launches.reduce((acc, l) => {
      const q = l.launched ? Number(formatEther(l.reserveQuote)) * 2 : Number(formatEther(l.raised));
      return acc + q * l.quoteInfo.priceUsd;
    }, 0);
  }, [launches]);

  const totalNotes = useMemo(() => launches.reduce((a, l) => a + l.noteCount, 0), [launches]);
  const liveCount = useMemo(() => launches.filter((l) => l.launched).length, [launches]);

  function copyAddress(e: React.MouseEvent, addr: string) {
    e.stopPropagation();
    navigator.clipboard?.writeText(addr).catch(() => {});
    setCopiedAddr(addr);
    setTimeout(() => setCopiedAddr((prev) => (prev === addr ? null : prev)), 1600);
  }

  return (
    <div className="space-y-5">
      {/* 1. Live On-Chain Activity Ticker Tape (Pump.fun / Flap style) */}
      {ticker.length > 0 && (
        <div className="relative overflow-hidden rounded-2xl border border-slate-800/90 bg-slate-950/85 py-2">
          <div className="pointer-events-none absolute inset-y-0 left-0 w-10 bg-gradient-to-r from-[#050912] to-transparent z-10" />
          <div className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-[#050912] to-transparent z-10" />
          <div className="poodfun-ticker-track gap-2.5 px-3">
            {[...ticker, ...ticker].map((ev, idx) => (
              <button
                key={`${ev.id}-${idx}`}
                type="button"
                onClick={() => onSelectLaunch(ev.launcher)}
                className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1 text-[11px] transition shrink-0 ${
                  ev.kind === 'BUY'
                    ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-100 hover:bg-emerald-400/18'
                    : ev.kind === 'SELL'
                      ? 'border-rose-400/30 bg-rose-400/10 text-rose-100 hover:bg-rose-400/18'
                      : ev.kind === 'GRADUATED'
                        ? 'border-amber-400/35 bg-amber-400/10 text-amber-100 hover:bg-amber-400/18'
                        : 'border-sky-400/30 bg-sky-400/10 text-sky-100 hover:bg-sky-400/18'
                }`}
              >
                <TokenAvatar
                  src={ev.image}
                  symbol={ev.symbol}
                  accent={ev.accent}
                  sizeClass="h-4 w-4"
                  roundedClass="rounded-md"
                  textClass="text-[7px]"
                />
                <span className="font-mono-num text-slate-300">{ev.actor}</span>
                <span className="text-slate-200">{ev.summary}</span>
                <span className="font-mono-num font-bold text-white">${ev.symbol}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 2. Compact Launchpad Command Strip + King of the Hill Spotlight */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Left: Start a Coin Command Box */}
        <div className="lg:col-span-5 poodfun-card rounded-3xl p-5 flex flex-col justify-between gap-4 relative overflow-hidden">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-20 -right-16 h-48 w-48 rounded-full bg-emerald-400/10 blur-3xl"
          />
          <div className="space-y-3 relative">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                <Shield className="h-3 w-3" />
                Flap Pool Launch · BSC Testnet
              </span>
              <span className="font-mono-num text-[10px] text-slate-400">1B Supply · ≤2%/24h Guard</span>
            </div>

            <div>
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white leading-tight">
                Shielded Liquidity.{' '}
                <span className="poodfun-gradient-text">Unbreakable Charts.</span>
              </h1>
              <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                Launch 1B-supply coins paired against{' '}
                <span className="text-slate-200">BNB, USDT, USD1 &amp; Stocks (TSLAon, NVDAon, AAPLon)</span> with
                private Ghost Bearer LP notes &amp; automatic 4% tax.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => onNavigate('create')}
                className="poodfun-btn-primary inline-flex items-center gap-1.5 rounded-2xl px-4 py-2.5 text-xs sm:text-sm"
              >
                <Plus className="h-4 w-4" />
                Start a New Coin
              </button>
              <button
                type="button"
                onClick={onOpenFaucet}
                className="inline-flex items-center gap-1.5 rounded-2xl border border-sky-400/30 bg-sky-400/10 px-3.5 py-2.5 text-xs font-medium text-sky-200 hover:bg-sky-400/18 transition"
              >
                <Coins className="h-3.5 w-3.5" />
                Free Testnet Quotes
              </button>
            </div>
          </div>

          {/* Inline compact launchpad telemetry */}
          <div className="grid grid-cols-4 gap-2 pt-3 border-t border-slate-800/80 text-center">
            <div className="rounded-xl bg-slate-950/65 border border-slate-800/75 py-2 px-1">
              <p className="text-[9px] uppercase text-slate-500">Liquidity</p>
              <p className="font-mono-num text-xs font-bold text-white mt-0.5">${fmtCompact(totalTvlUsd, 1)}</p>
            </div>
            <div className="rounded-xl bg-slate-950/65 border border-slate-800/75 py-2 px-1">
              <p className="text-[9px] uppercase text-slate-500">Coins</p>
              <p className="font-mono-num text-xs font-bold text-emerald-300 mt-0.5">
                {launches.length} <span className="text-[9px] text-slate-400">({liveCount} V2)</span>
              </p>
            </div>
            <div className="rounded-xl bg-slate-950/65 border border-slate-800/75 py-2 px-1">
              <p className="text-[9px] uppercase text-slate-500">Notes</p>
              <p className="font-mono-num text-xs font-bold text-sky-300 mt-0.5">{totalNotes}</p>
            </div>
            <div className="rounded-xl bg-slate-950/65 border border-slate-800/75 py-2 px-1">
              <p className="text-[9px] uppercase text-slate-500">Pairs</p>
              <p className="font-mono-num text-xs font-bold text-white mt-0.5">{QUOTE_TOKENS.length}</p>
            </div>
          </div>
        </div>

        {/* Right: King of the Hill Featured Coin Spotlight */}
        <div className="lg:col-span-7">
          {king ? (
            <div
              role="button"
              tabIndex={0}
              onClick={() => onSelectLaunch(king.launcher)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectLaunch(king.launcher);
                }
              }}
              className="poodfun-koth-glow poodfun-card-hover h-full rounded-3xl p-5 cursor-pointer flex flex-col justify-between gap-4 text-left"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/15 border border-amber-400/35 px-3 py-1 text-[11px] font-semibold text-amber-200">
                  <Crown className="h-3.5 w-3.5 text-amber-300" />
                  King of the Hill · Top Liquidity Spotlight
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/15 border border-emerald-400/35 px-2.5 py-1 text-[11px] font-medium text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  {king.launched ? 'Live on V2 AMM' : `${getFillPct(king).toFixed(0)}% Curve`}
                </span>
              </div>

              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
                <TokenAvatar
                  src={king.image}
                  symbol={king.symbol}
                  accent={king.accent}
                  sizeClass="h-24 w-24 sm:h-28 sm:w-28"
                  roundedClass="rounded-2xl"
                  textClass="text-2xl"
                />

                <div className="flex-1 min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-xl sm:text-2xl font-bold text-white truncate">{king.name}</h2>
                    <span className="font-mono-num text-sm font-semibold text-emerald-300">${king.symbol}</span>
                    <span className="rounded-full bg-sky-400/15 border border-sky-400/30 px-2.5 py-0.5 text-[10px] font-semibold text-sky-300">
                      Pair: {king.quoteInfo.symbol}
                    </span>
                  </div>

                  <p className="text-xs text-slate-300 line-clamp-2 leading-relaxed">{king.tagline}</p>

                  <div className="grid grid-cols-3 gap-2 pt-1">
                    <div className="rounded-xl bg-slate-950/75 border border-slate-800/80 px-3 py-2">
                      <p className="text-[9px] uppercase text-slate-500">Market Cap</p>
                      <p className="font-mono-num text-sm font-bold text-emerald-300">
                        ${fmtCompact(getLaunchMcapUsd(king), 1)}
                      </p>
                    </div>
                    <div className="rounded-xl bg-slate-950/75 border border-slate-800/80 px-3 py-2">
                      <p className="text-[9px] uppercase text-slate-500">V2 Pool Quote</p>
                      <p className="font-mono-num text-sm font-bold text-white truncate">
                        {fmtTokenWei(king.launched ? king.reserveQuote : king.raised, 2)} {king.quoteInfo.symbol}
                      </p>
                    </div>
                    <div className="rounded-xl bg-slate-950/75 border border-slate-800/80 px-3 py-2">
                      <p className="text-[9px] uppercase text-slate-500">Activity</p>
                      <p className="font-mono-num text-sm font-bold text-sky-300">
                        {king.tradeCount} Swaps · {king.noteCount} Notes
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-emerald-400/15 text-xs">
                <div className="flex items-center gap-3 text-[11px] text-slate-400">
                  <span>
                    Dev <span className="font-mono-num text-slate-200">{shortAddr(king.creator, 5, 4)}</span>
                  </span>
                  <button
                    type="button"
                    onClick={(e) => copyAddress(e, king.launched ? king.token : king.launcher)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 font-mono-num text-[10px] text-slate-300 hover:border-emerald-400/40 hover:text-emerald-200 transition"
                  >
                    {copiedAddr === (king.launched ? king.token : king.launcher) ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-400" /> Copied CA
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" /> {shortAddr(king.launched ? king.token : king.launcher, 5, 4)}
                      </>
                    )}
                  </button>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-400/15 border border-emerald-400/35 px-3 py-1.5 font-semibold text-emerald-200">
                  <TrendingUp className="h-3.5 w-3.5" />
                  Trade ${king.symbol} on OHLC Terminal
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </span>
              </div>
            </div>
          ) : (
            <div className="poodfun-card rounded-3xl h-full min-h-56 p-6 animate-pulse bg-slate-900/50" />
          )}
        </div>
      </section>

      {/* 3. Pump.fun-Style Discovery Toolbar: Search + Sort + Pair/Status Filters */}
      <section className="space-y-4">
        <div className="poodfun-card rounded-2xl p-3 space-y-3">
          <div className="flex flex-col md:flex-row items-stretch md:items-center gap-2.5">
            {/* Search Box */}
            <div className="relative flex-1">
              <Search className="h-4 w-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search coin name, $SYMBOL, pair (TSLAon, NVDAon, BNB), or CA..."
                className="poodfun-input w-full rounded-xl pl-10 pr-3.5 py-2 text-xs sm:text-sm"
              />
            </div>

            {/* Sort Pills */}
            <div className="flex items-center gap-1.5 overflow-x-auto">
              {(
                [
                  ['TRENDING', 'Trending', <Flame key="f" className="h-3 w-3" />],
                  ['ALMOST_V2', 'Almost V2', <Zap key="z" className="h-3 w-3" />],
                  ['NEWEST', 'Newest', <Clock key="c" className="h-3 w-3" />],
                  ['MOST_NOTES', 'Most Notes', <Shield key="s" className="h-3 w-3" />],
                ] as [SortMode, string, React.ReactNode][]
              ).map(([k, lbl, ic]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setSortMode(k)}
                  className={`inline-flex items-center gap-1 rounded-xl px-3 py-2 text-xs font-medium whitespace-nowrap transition border ${
                    sortMode === k
                      ? 'border-emerald-400/45 bg-emerald-400/15 text-emerald-200'
                      : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:text-white'
                  }`}
                >
                  {ic}
                  {lbl}
                </button>
              ))}
              <button
                type="button"
                onClick={onRefresh}
                aria-label="Refresh on-chain launches"
                className="rounded-xl border border-slate-800 bg-slate-950/70 p-2 text-slate-300 hover:border-emerald-400/40 hover:text-emerald-300 transition shrink-0"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/70">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['ALL', 'All Pairs'],
                  ['NATIVE', 'BNB'],
                  ['STABLECOIN', 'USDT · USD1'],
                  ['STOCK_RWA', 'Ondo Stocks (TSLA · NVDA · AAPL)'],
                ] as [PairFilter, string][]
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setPairFilter(key)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition border ${
                    pairFilter === key
                      ? 'border-sky-400/45 bg-sky-400/15 text-sky-200'
                      : 'border-slate-800/80 bg-slate-950/50 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              {(
                [
                  ['ALL', 'All Status'],
                  ['LIVE', 'Live V2'],
                  ['FUNDRAISING', 'Curve Open'],
                ] as [StatusFilter, string][]
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setStatusFilter(k)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                    statusFilter === k ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 4. Dense 3-Column Pump.fun / Flap.sh Token Card Board */}
        {loading && launches.length === 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="poodfun-card rounded-3xl p-4 h-56 animate-pulse bg-slate-900/60" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="poodfun-card rounded-3xl p-10 text-center space-y-3">
            <Layers className="h-8 w-8 text-slate-500 mx-auto" />
            <p className="text-sm font-medium text-white">No coins match your filter</p>
            <p className="text-xs text-slate-400">
              Clear your search filter or launch a new Shielded Pool coin right now.
            </p>
            <button
              type="button"
              onClick={() => onNavigate('create')}
              className="poodfun-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs mt-1"
            >
              <Plus className="h-3.5 w-3.5" /> Start a New Coin
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filtered.map((item) => {
              const fillPct = getFillPct(item);
              const isExpired = !item.launched && nowSec !== null && BigInt(nowSec) >= item.saleDeadline;
              const recoupPct =
                item.angelRecoupCap > 0n
                  ? Math.min(
                      (Number(formatEther(item.angelPoolAccrued)) / Number(formatEther(item.angelRecoupCap))) * 100,
                      100
                    )
                  : 0;
              const mcapUsd = getLaunchMcapUsd(item);
              const contractAddr = item.launched ? item.token : item.launcher;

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
                  className="poodfun-card poodfun-card-hover group rounded-3xl p-4 cursor-pointer flex flex-col justify-between gap-3.5 text-left focus:outline-none focus:ring-2 focus:ring-emerald-400/50"
                >
                  {/* Top Row: Square Token Artwork + Core Identity & Market Cap */}
                  <div className="flex items-start gap-3.5">
                    <div className="relative shrink-0">
                      <TokenAvatar
                        src={item.image}
                        symbol={item.symbol}
                        accent={item.accent}
                        sizeClass="h-[88px] w-[88px]"
                        roundedClass="rounded-2xl"
                        textClass="text-lg"
                      />
                      <span
                        className={`absolute -bottom-1.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide border shadow-md ${
                          item.launched
                            ? 'bg-[#061812] text-emerald-300 border-emerald-400/50'
                            : isExpired
                              ? 'bg-[#1f1606] text-amber-200 border-amber-400/50'
                              : 'bg-[#061422] text-sky-300 border-sky-400/50'
                        }`}
                      >
                        {item.launched ? '● Live V2' : isExpired ? 'Expired' : 'Curve'}
                      </span>
                    </div>

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-start justify-between gap-1.5">
                        <div className="min-w-0">
                          <h3 className="text-sm sm:text-[15px] font-bold text-white truncate group-hover:text-emerald-200 transition">
                            {item.name}
                          </h3>
                          <div className="flex items-center gap-1.5 mt-0.5">
                            <span className="font-mono-num text-xs font-semibold text-slate-300">${item.symbol}</span>
                            <span
                              className={`rounded-md px-1.5 py-0.5 text-[9px] font-semibold border ${
                                item.quoteInfo.category === 'STOCK_RWA'
                                  ? 'bg-sky-400/12 text-sky-300 border-sky-400/30'
                                  : item.quoteInfo.category === 'NATIVE'
                                    ? 'bg-emerald-400/12 text-emerald-300 border-emerald-400/30'
                                    : 'bg-teal-400/12 text-teal-200 border-teal-400/30'
                              }`}
                            >
                              {item.quoteInfo.symbol}
                            </span>
                          </div>
                        </div>

                        {/* Quick Social / CA Copy */}
                        <div className="flex items-center gap-1 shrink-0">
                          {item.twitter && (
                            <a
                              href={item.twitter}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="p-1 rounded-lg bg-slate-900/90 border border-slate-800 text-slate-400 hover:text-white"
                              aria-label="X / Twitter"
                            >
                              <Twitter className="h-3 w-3" />
                            </a>
                          )}
                          {item.telegram && (
                            <a
                              href={item.telegram}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="p-1 rounded-lg bg-slate-900/90 border border-slate-800 text-slate-400 hover:text-white"
                              aria-label="Telegram"
                            >
                              <Send className="h-3 w-3" />
                            </a>
                          )}
                          {item.website && (
                            <a
                              href={item.website}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="p-1 rounded-lg bg-slate-900/90 border border-slate-800 text-slate-400 hover:text-white"
                              aria-label="Website"
                            >
                              <Globe className="h-3 w-3" />
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={(e) => copyAddress(e, contractAddr)}
                            title="Copy contract address"
                            className="inline-flex items-center gap-1 rounded-lg bg-slate-900/90 border border-slate-800 px-1.5 py-1 font-mono-num text-[9px] text-slate-400 hover:border-emerald-400/40 hover:text-emerald-200 transition"
                          >
                            {copiedAddr === contractAddr ? (
                              <Check className="h-3 w-3 text-emerald-400" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                      </div>

                      {/* Iconic Pump.fun Market Cap line */}
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-mono-num font-bold text-emerald-300">
                          {item.launched ? 'MC' : 'Open MC'} ${fmtCompact(mcapUsd, 1)}
                        </span>
                        <span className="text-slate-600">·</span>
                        <span className="text-[11px] text-slate-400 truncate">
                          by <span className="font-mono-num text-slate-300">{shortAddr(item.creator, 4, 4)}</span>
                        </span>
                      </div>

                      <p className="text-[11px] text-slate-400 leading-snug line-clamp-2">{item.tagline}</p>
                    </div>
                  </div>

                  {/* Progress / Bonding Curve or V2 Vault Bar */}
                  {item.launched ? (
                    <div className="rounded-2xl bg-slate-950/75 border border-slate-800/80 p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] font-mono-num">
                        <span className="text-slate-400">
                          LP:{' '}
                          <span className="text-white font-semibold">
                            {fmtTokenWei(item.reserveQuote, 3)} {item.quoteInfo.symbol}
                          </span>
                        </span>
                        <span className="text-sky-300 font-semibold">
                          {item.isPhase2AutoSunset ? 'Phase 2 · Sunset' : `Auto-Sunset ${recoupPct.toFixed(1)}%`}
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-slate-900 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-emerald-400 via-teal-300 to-sky-400"
                          style={{ width: `${Math.max(item.isPhase2AutoSunset ? 100 : recoupPct, 4)}%` }}
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-2xl bg-slate-950/75 border border-slate-800/80 p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] font-mono-num">
                        <span className="text-slate-400 inline-flex items-center gap-1">
                          <Lock className="h-2.5 w-2.5 text-sky-300" />
                          {fmtTokenWei(item.raised, 3)} / {fmtTokenWei(item.targetRaise, 3)} {item.quoteInfo.symbol}
                        </span>
                        <span className="text-emerald-300 font-bold">{fillPct.toFixed(0)}%</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-slate-900 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-sky-400 transition-all duration-300"
                          style={{ width: `${Math.max(fillPct, 2)}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Footer Meta & Quick Action */}
                  <div className="flex items-center justify-between pt-2 border-t border-slate-800/75 text-[11px]">
                    <div className="flex items-center gap-2.5 text-slate-400 font-mono-num">
                      <span className="inline-flex items-center gap-1">
                        <Sparkles className="h-3 w-3 text-emerald-300" />
                        <span className="text-slate-200">{item.noteCount}</span> notes
                      </span>
                      {item.launched ? (
                        <span className="inline-flex items-center gap-1">
                          <Zap className="h-3 w-3 text-sky-300" />
                          <span className="text-slate-200">{item.tradeCount}</span> swaps
                        </span>
                      ) : (
                        <span className="text-[10px] text-slate-500">≤2%/24h Guard</span>
                      )}
                    </div>

                    <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-400/10 border border-emerald-400/25 px-2.5 py-1 font-semibold text-emerald-300 group-hover:bg-emerald-400/20 transition">
                      {item.launched ? 'Trade' : isExpired ? 'Refund' : 'Fund LP'}
                      <ArrowUpRight className="h-3 w-3" />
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
