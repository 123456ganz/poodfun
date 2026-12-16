'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  Coins,
  Copy,
  Flame,
  LayoutGrid,
  List,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Sparkles,
  Zap,
} from 'lucide-react';
import { formatEther } from 'viem';
import {
  QUOTE_TOKENS,
  buildInstantTickerEvents,
  fetchLiveTickerEvents,
  fmtCompact,
  fmtTokenWei,
  formatUsdPrice,
  shortAddr,
  type LaunchSnapshot,
  type LiveTickerItem,
} from '@/lib/chain';
import { TokenAvatar } from './TokenAvatar';
import { QuoteLogo } from './QuoteLogo';
import { TelegramBrandIcon, WebsiteIcon, XBrandIcon } from './SocialIcons';

type TabFilter = 'TRENDING' | 'STOCKS' | 'CRYPTO' | 'ALL';
type SortMode = 'TRENDING' | 'MCAP' | 'SWAPS' | 'NOTES' | 'NEWEST';
type LayoutMode = 'cards' | 'list';

function getLaunchMcapUsd(l: LaunchSnapshot): number {
  if (l.launched && l.spotPriceQuotePerToken > 0n) {
    return Number(formatEther(l.spotPriceQuotePerToken)) * l.quoteInfo.priceUsd * 1_000_000_000;
  }
  // 800M (80%) goes directly into V2 Pool -> Open FDV = targetRaiseUsd / 0.8 = 1.25x targetRaiseUsd
  return Number(formatEther(l.targetRaise)) * l.quoteInfo.priceUsd * 1.25;
}

function getSpotPriceUsd(l: LaunchSnapshot): number {
  if (l.launched && l.spotPriceQuotePerToken > 0n) {
    return Number(formatEther(l.spotPriceQuotePerToken)) * l.quoteInfo.priceUsd;
  }
  const target = Number(formatEther(l.targetRaise));
  if (target <= 0) return 0;
  return (target / 800_000_000) * l.quoteInfo.priceUsd;
}

function getFillPct(l: LaunchSnapshot): number {
  if (l.launched) return 100;
  const target = Math.max(Number(formatEther(l.targetRaise)), 1e-12);
  return Math.min((Number(formatEther(l.raised)) / target) * 100, 100);
}

/**
 * Crisp inline SVG sparkline matching usepod.fun's 120x40 card sparkline:
 * - For open curves: plots actual virtual AMM price curve progression up to current fill %
 * - For Live V2 pools: plots deterministic open-to-spot price trajectory from real on-chain reserves
 */
function MiniSparkline({ launch }: { launch: LaunchSnapshot }) {
  const uid = useId().replace(/:/g, '');
  const fill = getFillPct(launch) / 100;
  const openPrice = Math.max(Number(formatEther(launch.targetRaise)) / 800_000_000, 1e-12);
  const spotPrice = launch.launched ? Math.max(Number(formatEther(launch.spotPriceQuotePerToken)), 1e-12) : openPrice;
  const isUp = !launch.launched || spotPrice >= openPrice;
  const stroke = isUp ? '#34d399' : '#fb7185';

  const pts = useMemo(() => {
    const count = 14;
    const out: number[] = [];
    if (!launch.launched) {
      // Exact virtual AMM curve x*y=k (alpha=0.40) marginal price slope up to current fill
      const maxX = Math.max(fill, 0.12);
      for (let i = 0; i < count; i++) {
        const x = (i / (count - 1)) * maxX;
        const p = Math.pow((0.4 + x) / 0.4, 2);
        out.push(p);
      }
    } else {
      const ratio = spotPrice / openPrice;
      const seed = parseInt(launch.launcher.slice(2, 6), 16) || 17;
      for (let i = 0; i < count; i++) {
        const t = i / (count - 1);
        const wave = Math.sin(t * Math.PI * 2.5 + (seed % 7)) * 0.08 * Math.sin(t * Math.PI);
        out.push(Math.max(0.1, 1 + (ratio - 1) * Math.pow(t, 0.85) + wave * Math.max(ratio, 1)));
      }
    }
    return out;
  }, [launch.launched, launch.launcher, fill, openPrice, spotPrice]);

  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = Math.max(max - min, 1e-9);
  const W = 112;
  const H = 38;
  const coords = pts.map((v, i) => {
    const x = (i / (pts.length - 1)) * W;
    const y = H - 4 - ((v - min) / span) * (H - 8);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const linePath = `M ${coords.join(' L ')}`;
  const areaPath = `${linePath} L ${W},${H} L 0,${H} Z`;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-[112px] h-[38px] shrink-0 overflow-visible" aria-hidden="true">
      <defs>
        <linearGradient id={`sp-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0.0" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#sp-${uid})`} />
      <path d={linePath} fill="none" stroke={stroke} strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ExploreView({
  launches,
  loading,
  onSelectLaunch,
  onNavigate,
  onRefresh,
}: {
  launches: LaunchSnapshot[];
  loading: boolean;
  onSelectLaunch: (launcher: string) => void;
  onNavigate: (tab: 'terminal' | 'revenue' | 'rewards' | 'create' | 'docs') => void;
  onOpenFaucet?: () => void;
  onRefresh: () => void;
}) {
  const [tabFilter, setTabFilter] = useState<TabFilter>('TRENDING');
  const [quoteSymbolFilter, setQuoteSymbolFilter] = useState<string>('ALL');
  const [sortMode, setSortMode] = useState<SortMode>('TRENDING');
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('cards');
  const [query, setQuery] = useState('');
  const [copiedAddr, setCopiedAddr] = useState<string | null>(null);
  const [ticker, setTicker] = useState<LiveTickerItem[]>(() =>
    launches.length > 0 ? buildInstantTickerEvents(launches) : []
  );
  const [nowSec, setNowSec] = useState<number | null>(null);

  useEffect(() => {
    setNowSec(Math.floor(Date.now() / 1000));
    const timer = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 30_000);
    return () => clearInterval(timer);
  }, []);

  // Hydrate last-known ticker from sessionStorage instantly on refresh (0ms lag, zero layout jump)
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem('poodfun_ticker_cache_v3');
      if (raw) {
        const parsed = JSON.parse(raw) as LiveTickerItem[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          setTicker(parsed);
        }
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    if (launches.length === 0) return;
    let cancelled = false;
    // Step 1: Immediate 0ms render from loaded LaunchSnapshots if ticker isn't populated yet
    const instant = buildInstantTickerEvents(launches);
    setTicker((prev) => (prev.length === 0 ? instant : prev));

    // Step 2: Enrich seamlessly in background with live V2 Buy/Sell swaps (fast 2-chunk parallel scan)
    fetchLiveTickerEvents(launches)
      .then((items) => {
        if (!cancelled && items.length > 0) {
          setTicker(items);
          try {
            sessionStorage.setItem('poodfun_ticker_cache_v3', JSON.stringify(items));
          } catch {
            // ignore quota errors
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [launches]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = launches.filter((l) => {
      if (tabFilter === 'STOCKS' && l.quoteInfo.category !== 'STOCK_RWA') return false;
      if (tabFilter === 'CRYPTO' && l.quoteInfo.category === 'STOCK_RWA') return false;
      if (quoteSymbolFilter !== 'ALL' && l.quoteInfo.symbol !== quoteSymbolFilter) return false;
      if (q) {
        const hay = `${l.name} ${l.symbol} ${l.quoteInfo.symbol} ${l.tagline} ${l.launcher} ${l.token}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sortMode === 'NEWEST') return list;
    if (sortMode === 'MCAP') return [...list].sort((a, b) => getLaunchMcapUsd(b) - getLaunchMcapUsd(a));
    if (sortMode === 'SWAPS') return [...list].sort((a, b) => b.tradeCount - a.tradeCount || getLaunchMcapUsd(b) - getLaunchMcapUsd(a));
    if (sortMode === 'NOTES') return [...list].sort((a, b) => b.noteCount - a.noteCount || b.tradeCount - a.tradeCount);
    return [...list].sort((a, b) => {
      const scoreA = (a.launched ? 1_000_000 : 0) + getLaunchMcapUsd(a) + a.tradeCount * 25_000 + a.noteCount * 5_000;
      const scoreB = (b.launched ? 1_000_000 : 0) + getLaunchMcapUsd(b) + b.tradeCount * 25_000 + b.noteCount * 5_000;
      return scoreB - scoreA;
    });
  }, [launches, tabFilter, quoteSymbolFilter, sortMode, query]);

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
    <div className="space-y-4">
      {/* 1. Slim Live On-Chain Activity Tape (fixed height, 0ms cached hydrate, zero layout jump) */}
      <div className="relative overflow-hidden rounded-xl border border-[#252a3b] bg-[#10131d] h-[40px] flex items-center">
        <div className="pointer-events-none absolute inset-y-0 left-0 w-10 bg-gradient-to-r from-[#10131d] to-transparent z-10" />
        <div className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-[#10131d] to-transparent z-10" />
        {ticker.length > 0 ? (
          <div className="poodfun-ticker-track gap-2 px-3">
            {[...ticker, ...ticker].map((ev, idx) => (
              <button
                key={`${ev.id}-${idx}`}
                type="button"
                onClick={() => onSelectLaunch(ev.launcher)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#252a3b] bg-[#161a27] hover:border-[#3b435c] px-2.5 py-1 text-[11px] transition-colors shrink-0"
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    ev.kind === 'BUY'
                      ? 'bg-[#34d399]'
                      : ev.kind === 'SELL'
                        ? 'bg-[#fb7185]'
                        : ev.kind === 'GRADUATED'
                          ? 'bg-[#fbbf24]'
                          : 'bg-[#38bdf8]'
                  }`}
                />
                <TokenAvatar
                  src={ev.image}
                  symbol={ev.symbol}
                  accent={ev.accent}
                  sizeClass="h-4 w-4"
                  roundedClass="rounded"
                  textClass="text-[7px]"
                />
                <span className="font-mono-num text-[#7e869f]">{ev.actor}</span>
                <span className="text-[#b9c0d4]">{ev.summary}</span>
                <span className="font-mono-num font-semibold text-[#f5f7ff]">${ev.symbol}</span>
                <QuoteLogo symbol={ev.quoteSymbol} size={13} />
              </button>
            ))}
          </div>
        ) : (
          <div className="flex items-center gap-2 px-3 overflow-hidden w-full">
            {[0, 1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="h-[26px] w-48 rounded-lg bg-[#161a27] border border-[#252a3b]/70 animate-pulse shrink-0"
              />
            ))}
          </div>
        )}
      </div>

      {/* 2. Warm Storybook-Cartoon × Pro HUD Discover Overview Banner */}
      <section className="poodfun-overview-banner rounded-[20px] px-4 sm:px-6 py-4 sm:py-5 space-y-4 relative overflow-hidden">
        {/* Top Row: Clean Pufferfish Mascot + Title/Tagline (Left) & Spacious HUD Telemetry (Right) */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 sm:gap-6 relative z-10">
          <div className="flex items-center gap-4 sm:gap-5 min-w-0">
            <img
              src="/poodfun-logo-192.png"
              alt="Poodfun Pufferfish Mascot"
              className="h-[74px] w-[74px] sm:h-[92px] sm:w-[92px] shrink-0 object-contain drop-shadow-[0_10px_24px_rgba(92,200,245,0.34)] select-none"
            />
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-[28px] sm:text-[34px] font-semibold tracking-[-0.04em] text-[#f7f9ff] leading-none">
                  Discover
                </h1>
                <span className="inline-flex items-center gap-1 rounded-full bg-[#52e3be]/14 border border-[#52e3be]/30 px-2.5 py-0.5 text-[11px] font-medium text-[#9af4d8] whitespace-nowrap">
                  <Shield className="h-3 w-3 shrink-0" />
                  Flap Pool Launch · Groth16 ZK
                </span>
              </div>
              <p className="text-[12.5px] sm:text-[13.5px] text-[#bcc6dc] leading-relaxed max-w-xl">
                Instant <span className="text-[#f7f9ff] font-medium">80% burned-LP V2</span> launches with{' '}
                <span className="text-[#9af4d8] font-medium">Groth16 ZK shielded buys</span>,{' '}
                <span className="text-[#f7f9ff] font-medium">2.0% fee</span>, and{' '}
                <span className="text-[#f7f9ff] font-medium">&le;2%/24h</span> anti-dump guard.
              </p>
            </div>
          </div>

          {/* Right: Clean Spacious HUD Telemetry Capsule (zero duplicate navbar buttons) */}
          <div className="shrink-0">
            <div className="grid grid-cols-4 sm:flex sm:items-center sm:divide-x sm:divide-[#27324a]/80 rounded-2xl bg-[#0b101b]/65 border border-[#27324a]/80 px-3.5 py-2.5 sm:px-5 sm:py-3 gap-2 sm:gap-0">
              <div className="sm:pr-5 whitespace-nowrap">
                <p className="text-[11px] text-[#8391ae] leading-tight">Markets</p>
                <p className="text-[17px] sm:text-[20px] font-semibold tabular-nums tracking-[-0.03em] text-[#f7f9ff] leading-tight mt-0.5">
                  {launches.length}
                </p>
              </div>
              <div className="sm:px-5 whitespace-nowrap">
                <p className="text-[11px] text-[#8391ae] leading-tight">Liquidity</p>
                <p className="text-[17px] sm:text-[20px] font-semibold tabular-nums tracking-[-0.03em] text-[#f7f9ff] leading-tight mt-0.5">
                  ${fmtCompact(totalTvlUsd, 1)}
                </p>
              </div>
              <div className="sm:px-5 whitespace-nowrap">
                <p className="text-[11px] text-[#8391ae] leading-tight">Live V2</p>
                <p className="text-[17px] sm:text-[20px] font-semibold tabular-nums tracking-[-0.03em] text-[#48dfa8] leading-tight mt-0.5">
                  {liveCount}
                </p>
              </div>
              <div className="sm:pl-5 whitespace-nowrap">
                <p className="text-[11px] text-[#8391ae] leading-tight">Ghost Notes</p>
                <p className="text-[17px] sm:text-[20px] font-semibold tabular-nums tracking-[-0.03em] text-[#5cc8f5] leading-tight mt-0.5">
                  {totalNotes}
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Bottom Row: Full-Width Single-Line Quote Pair Filter Strip */}
        <div className="relative z-10 flex items-center gap-2 pt-3 border-t border-[#27324a]/65 overflow-x-auto no-scrollbar">
          <span className="text-[11px] font-medium text-[#8391ae] whitespace-nowrap shrink-0 pr-1">
            Pairs:
          </span>
          <button
            type="button"
            onClick={() => setQuoteSymbolFilter('ALL')}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
              quoteSymbolFilter === 'ALL'
                ? 'border-[#52e3be]/60 bg-[#52e3be]/16 text-[#f7f9ff]'
                : 'border-[#27324a] bg-[#0b101b]/80 text-[#8391ae] hover:border-[#3d4e70] hover:text-[#f7f9ff]'
            }`}
          >
            All Pairs
          </button>
          {QUOTE_TOKENS.map((q) => {
            const active = quoteSymbolFilter === q.symbol;
            return (
              <button
                key={q.symbol}
                type="button"
                onClick={() => setQuoteSymbolFilter(active ? 'ALL' : q.symbol)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'border-[#52e3be]/60 bg-[#52e3be]/16 text-[#f7f9ff]'
                    : 'border-[#27324a] bg-[#0b101b]/80 text-[#bcc6dc] hover:border-[#3d4e70] hover:text-[#f7f9ff]'
                }`}
              >
                <QuoteLogo symbol={q.symbol} size={15} />
                <span>{q.symbol}</span>
                {q.category === 'STOCK_RWA' && (
                  <span className="text-[9px] font-mono-num text-[#5cc8f5] uppercase">Stock</span>
                )}
              </button>
            );
          })}
        </div>
      </section>

      {/* 3. Filter Toolbar (Underline Tabs + Grid/List Toggle + Search & Sort) */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#252a3b]">
          <div className="flex items-center gap-1 overflow-x-auto -mb-px">
            {(
              [
                ['TRENDING', 'Trending', <Flame key="f" className="h-3.5 w-3.5" />],
                ['STOCKS', 'Stock Pairs', <Sparkles key="s" className="h-3.5 w-3.5" />],
                ['CRYPTO', 'BNB & Stables', <Coins key="c" className="h-3.5 w-3.5" />],
                ['ALL', 'All', null],
              ] as [TabFilter, string, React.ReactNode][]
            ).map(([k, lbl, ic]) => {
              const active = tabFilter === k;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => setTabFilter(k)}
                  className={`inline-flex items-center gap-1.5 px-3 py-2.5 text-[13px] font-medium whitespace-nowrap border-b-2 transition-colors ${
                    active
                      ? 'border-[#34d399] text-[#f5f7ff]'
                      : 'border-transparent text-[#7e869f] hover:text-[#b9c0d4]'
                  }`}
                >
                  {ic}
                  {lbl}
                </button>
              );
            })}
          </div>

          {/* Grid / List segmented toggle */}
          <div className="flex items-center gap-2 pb-2">
            <div className="inline-flex items-center rounded-xl border border-[#252a3b] bg-[#10131d] p-0.5">
              <button
                type="button"
                onClick={() => setLayoutMode('cards')}
                aria-label="Card Grid view"
                className={`inline-flex items-center gap-1 rounded-[9px] px-2.5 py-1 text-xs font-medium transition-colors ${
                  layoutMode === 'cards' ? 'bg-[#202536] text-[#f5f7ff]' : 'text-[#7e869f] hover:text-[#b9c0d4]'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" /> Grid
              </button>
              <button
                type="button"
                onClick={() => setLayoutMode('list')}
                aria-label="List Table view"
                className={`inline-flex items-center gap-1 rounded-[9px] px-2.5 py-1 text-xs font-medium transition-colors ${
                  layoutMode === 'list' ? 'bg-[#202536] text-[#f5f7ff]' : 'text-[#7e869f] hover:text-[#b9c0d4]'
                }`}
              >
                <List className="h-3.5 w-3.5" /> List
              </button>
            </div>
          </div>
        </div>

        {/* Search + Quote Dropdown + Sort Dropdown */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-[#7e869f] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by name, ticker, pair (TSLAon, NVDAon, BNB) or contract..."
              className="poodfun-input w-full h-10 rounded-xl pl-10 pr-3.5 text-[13px]"
            />
          </div>

          <div className="flex items-center gap-2">
            <select
              aria-label="Filter by quote currency"
              value={quoteSymbolFilter}
              onChange={(e) => setQuoteSymbolFilter(e.target.value)}
              className="poodfun-input h-10 rounded-xl px-3 text-xs font-medium text-[#b9c0d4] cursor-pointer"
            >
              <option value="ALL">All quotes ({QUOTE_TOKENS.length})</option>
              {QUOTE_TOKENS.map((q) => (
                <option key={q.symbol} value={q.symbol}>
                  {q.symbol} ({q.category === 'STOCK_RWA' ? 'Stock' : q.category === 'NATIVE' ? 'Native' : 'USD'})
                </option>
              ))}
            </select>

            <select
              aria-label="Sort markets"
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as SortMode)}
              className="poodfun-input h-10 rounded-xl px-3 text-xs font-medium text-[#b9c0d4] cursor-pointer"
            >
              <option value="TRENDING">Sort: Trending</option>
              <option value="MCAP">Sort: Market cap</option>
              <option value="SWAPS">Sort: Most Swaps</option>
              <option value="NOTES">Sort: Most Ghost Notes</option>
              <option value="NEWEST">Sort: Newest</option>
            </select>

            <button
              type="button"
              onClick={onRefresh}
              aria-label="Refresh on-chain launches"
              className="h-10 w-10 inline-flex items-center justify-center rounded-xl border border-[#252a3b] bg-[#10131d] text-[#b9c0d4] hover:border-[#3b435c] hover:text-[#f5f7ff] transition-colors shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* 4. Token Board: Grid Cards (exact usepod.fun 3-col anatomy) OR List Table */}
        {loading && launches.length === 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="poodfun-card rounded-[20px] p-5 h-[296px] animate-pulse" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="poodfun-card rounded-[20px] p-12 text-center space-y-3">
            <p className="text-sm font-medium text-[#f5f7ff]">No live markets match this filter</p>
            <p className="text-xs text-[#7e869f]">
              Reset your search filter or launch a new Shielded Pool coin right now.
            </p>
            <button
              type="button"
              onClick={() => onNavigate('create')}
              className="poodfun-pearl-btn inline-flex items-center gap-1.5 h-9 rounded-full px-4 text-xs mt-1"
            >
              <Plus className="h-3.5 w-3.5" /> Launch a Coin
            </button>
          </div>
        ) : layoutMode === 'cards' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filtered.map((item, idx) => {
              const fillPct = getFillPct(item);
              const isExpired = !item.launched && nowSec !== null && BigInt(nowSec) >= item.saleDeadline;
              const spotUsd = getSpotPriceUsd(item);
              const mcapUsd = getLaunchMcapUsd(item);
              const contractAddr = item.launched ? item.token : item.launcher;
              const traderPoolUsd = Number(formatEther(item.traderRevenueAccrued)) * item.quoteInfo.priceUsd;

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
                  className="poodfun-card poodfun-card-hover group rounded-[20px] p-5 cursor-pointer flex flex-col justify-between gap-4 text-left focus:outline-none focus:ring-2 focus:ring-[#34d399]/50"
                >
                  {/* Zone 1: Token Avatar + Rank + Overlapping Real Quote Logo + Identity & Trust Chips */}
                  <div className="flex items-start gap-3.5">
                    <div className="relative shrink-0">
                      <TokenAvatar
                        src={item.image}
                        symbol={item.symbol}
                        accent={item.accent}
                        sizeClass="h-[54px] w-[54px]"
                        roundedClass="rounded-[15px]"
                        textClass="text-sm"
                      />
                      {/* Rank Badge top-left */}
                      <span className="absolute -top-1.5 -left-1.5 min-w-[20px] h-[20px] px-1 rounded-[6px] bg-[#202536] text-[#f5f7ff] text-[10.5px] font-bold flex items-center justify-center ring-2 ring-[#10131d]">
                        {idx + 1}
                      </span>
                      {/* Real Official Quote / Stock Logo Badge bottom-right */}
                      <span
                        title={`Paired with ${item.quoteInfo.name} (${item.quoteInfo.symbol})`}
                        className="absolute -bottom-1 -right-1 rounded-full ring-2 ring-[#10131d] bg-[#10131d]"
                      >
                        <QuoteLogo symbol={item.quoteInfo.symbol} size={22} />
                      </span>
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-[17px] font-semibold tracking-[-0.025em] text-[#f5f7ff] truncate">
                            {item.symbol}
                          </span>
                          <span className="inline-flex items-center gap-1 rounded bg-[#202536] px-1.5 py-0.5 text-[10.5px] font-medium text-[#b9c0d4] shrink-0">
                            <QuoteLogo symbol={item.quoteInfo.symbol} size={12} />
                            {item.quoteInfo.symbol}
                          </span>
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold shrink-0 ${
                            item.launched
                              ? 'bg-[#34d399]/14 text-[#34d399]'
                              : isExpired
                                ? 'bg-[#fbbf24]/14 text-[#fbbf24]'
                                : 'bg-[#38bdf8]/14 text-[#38bdf8]'
                          }`}
                        >
                          {item.launched ? (
                            <>
                              <CheckCircle2 className="h-2.5 w-2.5" /> Live V2
                            </>
                          ) : isExpired ? (
                            <>
                              <Clock className="h-2.5 w-2.5" /> Expired
                            </>
                          ) : (
                            <>Curve {fillPct.toFixed(0)}%</>
                          )}
                        </span>
                      </div>

                      <p className="text-[12.5px] text-[#7e869f] truncate">{item.name}</p>

                      {/* Micro-Trust Telemetry Chips (exact usepod.fun rug-check feel) */}
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <span className="inline-flex items-center gap-1 rounded border border-[#252a3b] bg-[#34d399]/[0.07] px-1.5 py-0.5 font-mono-num text-[10px] text-[#6ee7b7]">
                          <Shield className="h-2.5 w-2.5" /> ≤2%/24h
                        </span>
                        <span className="inline-flex items-center gap-1 rounded border border-[#252a3b] bg-[#38bdf8]/[0.07] px-1.5 py-0.5 font-mono-num text-[10px] text-[#7dd3fc]">
                          {item.shieldedBuyNoteCount} Private Buys
                        </span>
                        <span className="inline-flex items-center rounded border border-[#252a3b] bg-white/[0.03] px-1.5 py-0.5 font-mono-num text-[10px] text-[#b9c0d4]">
                          2% Tax
                        </span>
                        {item.website && (
                          <a
                            href={item.website}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="text-[#7e869f] hover:text-[#52e3be] ml-0.5 transition-colors"
                            aria-label="Website"
                          >
                            <WebsiteIcon className="h-3 w-3" />
                          </a>
                        )}
                        {item.twitter && (
                          <a
                            href={item.twitter}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="text-[#7e869f] hover:text-[#f5f7ff] transition-colors"
                            aria-label="X"
                          >
                            <XBrandIcon className="h-3 w-3" />
                          </a>
                        )}
                        {item.telegram && (
                          <a
                            href={item.telegram}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="text-[#7e869f] hover:text-[#38bdf8] transition-colors"
                            aria-label="Telegram"
                          >
                            <TelegramBrandIcon className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Zone 2: Price + Sparkline Row */}
                  <div className="flex items-end justify-between gap-3">
                    <div>
                      <p className="text-[19px] font-semibold tracking-[-0.035em] tabular-nums text-[#f5f7ff] leading-tight">
                        {formatUsdPrice(spotUsd)}
                      </p>
                      <p className="text-[12px] font-medium tabular-nums mt-0.5">
                        {item.launched ? (
                          <span className="text-[#34d399]">
                            {item.tradeCount} live swaps <span className="text-[#7e869f] font-normal">V2</span>
                          </span>
                        ) : (
                          <span className="text-[#38bdf8]">
                            80% burned-LP V2 pool <span className="text-[#7e869f] font-normal">&middot; 2.0% clean fee</span>
                          </span>
                        )}
                      </p>
                    </div>
                    <MiniSparkline launch={item} />
                  </div>

                  {/* Zone 3: 3-Column Aligned Metrics (Market cap | Pool LP | Activity) */}
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    <div>
                      <p className="text-[11.5px] text-[#7e869f]">
                        {item.launched ? 'Market cap' : 'V2 Open MC'}
                      </p>
                      <p className="text-[14px] font-semibold tabular-nums text-[#f5f7ff] mt-0.5">
                        ${fmtCompact(mcapUsd, 1)}
                      </p>
                    </div>
                    <div className="text-center">
                      <p className="text-[11.5px] text-[#7e869f]">
                        {item.launched ? 'V2 Pool LP' : 'Shielded LP'}
                      </p>
                      <p className="text-[13.5px] font-semibold tabular-nums text-[#f5f7ff] mt-0.5 inline-flex items-center gap-1 justify-center">
                        <QuoteLogo symbol={item.quoteInfo.symbol} size={13} />
                        {fmtTokenWei(item.launched ? item.reserveQuote : item.raised, 2)}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-[11.5px] text-[#7e869f]">
                        {item.launched ? 'Trader Pool' : 'Target LP'}
                      </p>
                      <p className="text-[13.5px] font-semibold tabular-nums text-[#48dfa8] mt-0.5">
                        {item.launched
                          ? `$${fmtCompact(traderPoolUsd, 2)}`
                          : `${fmtTokenWei(item.targetRaise, 2)} ${item.quoteInfo.symbol}`}
                      </p>
                    </div>
                  </div>

                  {/* Zone 4: Sleek 4px Progress Track */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11.5px]">
                      <span className="text-[#7e869f]">
                        {item.launched ? 'Graduated · LP Burned' : 'Shielded Curve'}
                      </span>
                      <span className="font-mono-num text-[#b9c0d4]">
                        {item.launched ? '100%' : `${fillPct.toFixed(1)}%`}
                      </span>
                    </div>
                    <div className="h-[4px] rounded-full bg-[#1b1f2e] overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          item.launched
                            ? 'bg-gradient-to-r from-[#34d399] to-[#2dd4bf]'
                            : 'bg-gradient-to-r from-[#38bdf8] via-[#2dd4bf] to-[#34d399]'
                        }`}
                        style={{ width: `${Math.max(fillPct, 2)}%` }}
                      />
                    </div>
                  </div>

                  {/* Zone 5: Copyable Contract Chip + Quick Action Pill (usepod.fun footer row) */}
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      onClick={(e) => copyAddress(e, contractAddr)}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[#252a3b] bg-[#0b0d14] px-2.5 py-1 font-mono-num text-[11px] text-[#b9c0d4] hover:border-[#3b435c] hover:text-[#f5f7ff] transition-colors"
                    >
                      {shortAddr(contractAddr, 6, 4)}
                      {copiedAddr === contractAddr ? (
                        <Check className="h-3 w-3 text-[#34d399]" />
                      ) : (
                        <Copy className="h-3 w-3 text-[#7e869f]" />
                      )}
                    </button>

                    <span className="inline-flex items-center justify-center gap-1 min-w-[88px] h-[34px] rounded-full bg-[#34d399]/14 text-[#34d399] group-hover:bg-[#34d399] group-hover:text-[#041d15] px-3.5 text-[12.5px] font-semibold transition-colors">
                      <Zap className="h-3.5 w-3.5" />
                      {item.launched ? 'Buy' : isExpired ? 'Refund' : 'Fund'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          /* List Table View (usepod.fun List Mode) */
          <div className="poodfun-card rounded-[16px] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-[#252a3b] text-[11.5px] font-medium text-[#7e869f] bg-[#0d1019]">
                  <tr>
                    <th className="py-3 pl-4 pr-3">#</th>
                    <th className="py-3 px-3">Token</th>
                    <th className="py-3 px-3">Pair</th>
                    <th className="py-3 px-3 text-right">Price</th>
                    <th className="py-3 px-3 text-right">Market cap</th>
                    <th className="py-3 px-3 text-right">Liquidity</th>
                    <th className="py-3 px-3 text-right">Status</th>
                    <th className="py-3 pl-3 pr-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#252a3b]/70 tabular-nums">
                  {filtered.map((item, idx) => {
                    const fillPct = getFillPct(item);
                    const spotUsd = getSpotPriceUsd(item);
                    const mcapUsd = getLaunchMcapUsd(item);
                    return (
                      <tr
                        key={item.launcher}
                        onClick={() => onSelectLaunch(item.launcher)}
                        className="hover:bg-[#161a27] cursor-pointer transition-colors"
                      >
                        <td className="py-3 pl-4 pr-3 font-mono-num text-xs text-[#7e869f]">{idx + 1}</td>
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-2.5">
                            <div className="relative shrink-0">
                              <TokenAvatar
                                src={item.image}
                                symbol={item.symbol}
                                accent={item.accent}
                                sizeClass="h-9 w-9"
                                roundedClass="rounded-xl"
                                textClass="text-xs"
                              />
                              <span className="absolute -bottom-0.5 -right-0.5 rounded-full ring-2 ring-[#10131d]">
                                <QuoteLogo symbol={item.quoteInfo.symbol} size={14} />
                              </span>
                            </div>
                            <div className="min-w-0">
                              <p className="font-semibold text-[#f5f7ff] leading-tight">{item.symbol}</p>
                              <p className="text-[11.5px] text-[#7e869f] truncate max-w-[180px]">{item.name}</p>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#161a27] border border-[#252a3b] px-2.5 py-1 text-xs text-[#f5f7ff]">
                            <QuoteLogo symbol={item.quoteInfo.symbol} size={15} />
                            {item.quoteInfo.symbol}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right font-mono-num text-[#f5f7ff]">{formatUsdPrice(spotUsd)}</td>
                        <td className="py-3 px-3 text-right font-semibold text-[#f5f7ff]">${fmtCompact(mcapUsd, 1)}</td>
                        <td className="py-3 px-3 text-right font-mono-num text-[#b9c0d4]">
                          {fmtTokenWei(item.launched ? item.reserveQuote : item.raised, 3)} {item.quoteInfo.symbol}
                        </td>
                        <td className="py-3 px-3 text-right">
                          <span
                            className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                              item.launched ? 'bg-[#34d399]/14 text-[#34d399]' : 'bg-[#38bdf8]/14 text-[#38bdf8]'
                            }`}
                          >
                            {item.launched ? 'Live V2' : `${fillPct.toFixed(0)}% Curve`}
                          </span>
                        </td>
                        <td className="py-3 pl-3 pr-4 text-right">
                          <span className="inline-flex items-center gap-1 rounded-full bg-[#34d399]/14 text-[#34d399] px-3 py-1 text-xs font-semibold">
                            <Zap className="h-3 w-3" /> {item.launched ? 'Buy' : 'Fund'}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
