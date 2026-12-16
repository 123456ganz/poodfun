'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  HistogramSeries,
  PriceScaleMode,
  createChart,
  type AreaData,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import { CandlestickChart, LineChart, RotateCcw } from 'lucide-react';
import { formatEther } from 'viem';
import { fmtCompact, formatUsdPrice, type SwapLogItem } from '@/lib/chain';

type ChartMode = 'candles' | 'line';
type TimeframeKey = '1m' | '5m' | '15m' | '1h' | '4h' | '1D';

const TIMEFRAMES: { key: TimeframeKey; sec: number }[] = [
  { key: '1m', sec: 60 },
  { key: '5m', sec: 300 },
  { key: '15m', sec: 900 },
  { key: '1h', sec: 3600 },
  { key: '4h', sec: 14400 },
  { key: '1D', sec: 86400 },
];

interface BarPoint {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  vol: number;
  buyDom: boolean;
}

export function OhlcChart({
  swaps,
  persistedCandles,
  d1Persisted,
  openPriceQuote,
  quotePriceUsd,
  quoteSymbol,
  tokenSymbol,
  launchedAt,
}: {
  swaps: SwapLogItem[];
  persistedCandles?: Record<TimeframeKey, BarPoint[]> | null;
  d1Persisted?: boolean;
  openPriceQuote: number;
  quotePriceUsd: number;
  quoteSymbol: string;
  tokenSymbol: string;
  launchedAt?: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const areaRef = useRef<ISeriesApi<'Area'> | null>(null);
  const volRef = useRef<ISeriesApi<'Histogram'> | null>(null);

  const [mode, setMode] = useState<ChartMode>('candles');
  const [tf, setTf] = useState<TimeframeKey>('1m');
  const [logScale, setLogScale] = useState(false);
  const [autoScale, setAutoScale] = useState(true);
  const [hoverBar, setHoverBar] = useState<BarPoint | null>(null);

  const bars = useMemo<BarPoint[]>(() => {
    const preAggregated = persistedCandles?.[tf];
    if (preAggregated && preAggregated.length > 0) {
      return [...preAggregated].sort((a, b) => a.time - b.time);
    }

    const scale = Number.isFinite(quotePriceUsd) && quotePriceUsd > 0 ? quotePriceUsd : 1;
    const rawOpen = openPriceQuote * scale;
    const baseOpen = Number.isFinite(rawOpen) && rawOpen > 0 ? rawOpen : 1e-9;
    const bucketSec = TIMEFRAMES.find((x) => x.key === tf)?.sec ?? 60;

    const firstSwapTs = swaps[0]?.timestamp;
    const rawGenesis =
      launchedAt && launchedAt > 0
        ? firstSwapTs && launchedAt >= firstSwapTs
          ? firstSwapTs - bucketSec
          : launchedAt
        : firstSwapTs
          ? firstSwapTs - bucketSec
          : Math.floor(Date.now() / 1000) - bucketSec;

    const genesisBucket = Math.floor(rawGenesis / bucketSec) * bucketSec;

    const barMap = new Map<number, BarPoint>();
    barMap.set(genesisBucket, {
      time: genesisBucket,
      open: baseOpen,
      high: baseOpen,
      low: baseOpen,
      close: baseOpen,
      vol: 0,
      buyDom: true,
    });

    let prevClose = baseOpen;
    let lastTs = genesisBucket;

    for (const s of swaps) {
      const rawClose = s.spotPrice * scale;
      const close = Number.isFinite(rawClose) && rawClose > 0 ? rawClose : prevClose;
      const rawVol = Number(formatEther(s.quoteDelta)) * scale;
      const vol = Number.isFinite(rawVol) && rawVol >= 0 ? rawVol : 0;

      // For 1m view with rapid testnet swaps in the same minute, keep distinct visual bars using real timestamp
      let barTs =
        tf === '1m'
          ? Number.isFinite(s.timestamp) && s.timestamp > genesisBucket
            ? s.timestamp
            : lastTs + 15
          : Math.floor((Number.isFinite(s.timestamp) ? s.timestamp : lastTs + bucketSec) / bucketSec) * bucketSec;
      if (barTs < lastTs) barTs = lastTs;

      const existing = barMap.get(barTs);
      if (existing) {
        existing.high = Math.max(existing.high, close);
        existing.low = Math.min(existing.low, close);
        existing.close = close;
        existing.vol += vol;
        existing.buyDom = existing.close >= existing.open;
      } else {
        barMap.set(barTs, {
          time: barTs,
          open: prevClose,
          high: Math.max(prevClose, close),
          low: Math.min(prevClose, close),
          close,
          vol,
          buyDom: s.isBuy,
        });
      }
      prevClose = close;
      lastTs = barTs;
    }

    return Array.from(barMap.values()).sort((a, b) => a.time - b.time);
  }, [persistedCandles, swaps, openPriceQuote, quotePriceUsd, launchedAt, tf]);

  const barLookupRef = useRef<Map<number, BarPoint>>(new Map());
  useEffect(() => {
    const m = new Map<number, BarPoint>();
    for (const b of bars) m.set(b.time, b);
    barLookupRef.current = m;
  }, [bars]);

  // Create chart instance once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const monoFont =
      typeof window !== 'undefined'
        ? getComputedStyle(document.documentElement).getPropertyValue('--font-geist-mono').trim() ||
          'ui-monospace, monospace'
        : 'ui-monospace, monospace';

    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: '#121827' },
        textColor: '#8391ae',
        fontFamily: monoFont,
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(131, 145, 174, 0.07)' },
        horzLines: { color: 'rgba(131, 145, 174, 0.07)' },
      },
      rightPriceScale: {
        borderColor: '#27324a',
        minimumWidth: 92,
      },
      timeScale: {
        borderColor: '#27324a',
        timeVisible: true,
        secondsVisible: true,
      },
      crosshair: {
        vertLine: { color: 'rgba(92, 200, 245, 0.4)' },
        horzLine: { color: 'rgba(82, 227, 190, 0.4)' },
      },
      height: 390,
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#48dfa8',
      downColor: '#fb7185',
      borderVisible: false,
      wickUpColor: '#48dfa8',
      wickDownColor: '#fb7185',
      priceFormat: {
        type: 'custom',
        minMove: 1e-12,
        formatter: (price: number) => formatUsdPrice(price),
      },
    });

    const areaSeries = chart.addSeries(AreaSeries, {
      lineColor: '#52e3be',
      topColor: 'rgba(82, 227, 190, 0.28)',
      bottomColor: 'rgba(82, 227, 190, 0.0)',
      lineWidth: 2,
      visible: false,
      priceFormat: {
        type: 'custom',
        minMove: 1e-12,
        formatter: (price: number) => formatUsdPrice(price),
      },
    });

    const volSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
      priceLineVisible: false,
      lastValueVisible: false,
    });
    volSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });

    chart.subscribeCrosshairMove((param) => {
      if (!param.time || typeof param.time !== 'number') {
        setHoverBar(null);
        return;
      }
      const match = barLookupRef.current.get(param.time);
      setHoverBar(match ?? null);
    });

    chartRef.current = chart;
    candleRef.current = candleSeries;
    areaRef.current = areaSeries;
    volRef.current = volSeries;

    return () => {
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      areaRef.current = null;
      volRef.current = null;
    };
  }, []);

  // Toggle Candles vs Line series cleanly
  useEffect(() => {
    candleRef.current?.applyOptions({ visible: mode === 'candles' });
    areaRef.current?.applyOptions({ visible: mode === 'line' });
  }, [mode]);

  // Toggle Log / Auto price scale options
  useEffect(() => {
    chartRef.current?.priceScale('right').applyOptions({
      mode: logScale ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
      autoScale,
    });
  }, [logScale, autoScale]);

  // Feed OHLC + Area + Volume data
  useEffect(() => {
    const candleSeries = candleRef.current;
    const areaSeries = areaRef.current;
    const volSeries = volRef.current;
    const chart = chartRef.current;
    if (!candleSeries || !areaSeries || !volSeries || !chart) return;

    const candles: CandlestickData<UTCTimestamp>[] = bars.map((b) => ({
      time: b.time as UTCTimestamp,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
    }));
    const areas: AreaData<UTCTimestamp>[] = bars.map((b) => ({
      time: b.time as UTCTimestamp,
      value: b.close,
    }));
    const volumes: HistogramData<UTCTimestamp>[] = bars.map((b) => ({
      time: b.time as UTCTimestamp,
      value: b.vol,
      color:
        b.vol === 0
          ? 'rgba(92, 200, 245, 0.22)'
          : b.buyDom
            ? 'rgba(72, 223, 168, 0.34)'
            : 'rgba(251, 113, 133, 0.34)',
    }));

    candleSeries.setData(candles);
    areaSeries.setData(areas);
    volSeries.setData(volumes);
    chart.timeScale().fitContent();
  }, [bars]);

  const activeBar = hoverBar ?? bars[bars.length - 1];
  const barDeltaPct =
    activeBar && activeBar.open > 0 ? ((activeBar.close - activeBar.open) / activeBar.open) * 100 : 0;

  return (
    <div className="poodfun-card rounded-[14px] p-3 space-y-2">
      {/* Pro Chart Toolbar (exact usepod.fun rhythm) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {/* Candles / Line segmented pill */}
          <div className="inline-flex items-center rounded-lg bg-[#0b101b] border border-[#27324a] p-0.5">
            <button
              type="button"
              onClick={() => setMode('candles')}
              className={`inline-flex items-center gap-1.5 h-7 rounded-md px-2.5 text-[11px] font-semibold transition-colors ${
                mode === 'candles' ? 'bg-[#222c45] text-[#f7f9ff]' : 'text-[#8391ae] hover:text-[#bcc6dc]'
              }`}
            >
              <CandlestickChart className="h-3.5 w-3.5" /> Candles
            </button>
            <button
              type="button"
              onClick={() => setMode('line')}
              className={`inline-flex items-center gap-1.5 h-7 rounded-md px-2.5 text-[11px] font-semibold transition-colors ${
                mode === 'line' ? 'bg-[#222c45] text-[#f7f9ff]' : 'text-[#8391ae] hover:text-[#bcc6dc]'
              }`}
            >
              <LineChart className="h-3.5 w-3.5" /> Line
            </button>
          </div>

          {/* Timeframe pill strip */}
          <div className="inline-flex items-center rounded-lg bg-[#0b101b] border border-[#27324a] p-0.5">
            {TIMEFRAMES.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setTf(item.key)}
                className={`h-7 rounded-md px-2 font-mono-num text-[11px] font-medium transition-colors ${
                  tf === item.key ? 'bg-[#222c45] text-[#f7f9ff]' : 'text-[#8391ae] hover:text-[#bcc6dc]'
                }`}
              >
                {item.key}
              </button>
            ))}
          </div>
        </div>

        {/* Right chart scale controls */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setLogScale(false);
              setAutoScale(true);
              chartRef.current?.timeScale().fitContent();
            }}
            className="inline-flex items-center gap-1 h-7 rounded-lg border border-[#27324a] bg-[#0b101b] px-2.5 text-[11px] font-medium text-[#8391ae] hover:text-[#f7f9ff] transition-colors"
          >
            <RotateCcw className="h-3 w-3" /> Reset
          </button>
          <button
            type="button"
            onClick={() => setLogScale((v) => !v)}
            className={`h-7 rounded-lg border px-2.5 text-[11px] font-medium transition-colors ${
              logScale
                ? 'border-[#5cc8f5]/45 bg-[#222c45] text-[#f7f9ff]'
                : 'border-[#27324a] bg-[#0b101b] text-[#8391ae] hover:text-[#f7f9ff]'
            }`}
          >
            Log
          </button>
          <button
            type="button"
            onClick={() => setAutoScale((v) => !v)}
            className={`h-7 rounded-lg border px-2.5 text-[11px] font-medium transition-colors ${
              autoScale
                ? 'border-[#52e3be]/45 bg-[#222c45] text-[#f7f9ff]'
                : 'border-[#27324a] bg-[#0b101b] text-[#8391ae] hover:text-[#f7f9ff]'
            }`}
          >
            Auto
          </button>
        </div>
      </div>

      {/* Live OHLCV Legend Strip */}
      {activeBar && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-[11px] font-mono-num">
          <span className="font-semibold text-[#f7f9ff]">
            {tokenSymbol}/{quoteSymbol} · {tf}
          </span>
          <span className="text-[#8391ae]">
            O <span className={barDeltaPct >= 0 ? 'text-[#48dfa8]' : 'text-[#fb7185]'}>{formatUsdPrice(activeBar.open)}</span>
          </span>
          <span className="text-[#8391ae]">
            H <span className={barDeltaPct >= 0 ? 'text-[#48dfa8]' : 'text-[#fb7185]'}>{formatUsdPrice(activeBar.high)}</span>
          </span>
          <span className="text-[#8391ae]">
            L <span className={barDeltaPct >= 0 ? 'text-[#48dfa8]' : 'text-[#fb7185]'}>{formatUsdPrice(activeBar.low)}</span>
          </span>
          <span className="text-[#8391ae]">
            C <span className={barDeltaPct >= 0 ? 'text-[#48dfa8]' : 'text-[#fb7185]'}>{formatUsdPrice(activeBar.close)}</span>
          </span>
          <span className={barDeltaPct >= 0 ? 'text-[#48dfa8]' : 'text-[#fb7185]'}>
            ({barDeltaPct >= 0 ? '+' : ''}
            {barDeltaPct.toFixed(2)}%)
          </span>
          <span className="text-[#8391ae]">
            Vol <span className="text-[#bcc6dc]">${fmtCompact(activeBar.vol, 2)}</span>
          </span>
          <span className="ml-auto inline-flex items-center gap-1.5 text-[10px] text-[#52e3be]">
            {d1Persisted && (
              <span className="rounded-full bg-[#5cc8f5]/15 border border-[#5cc8f5]/35 px-2 py-0.5 text-[9.5px] font-semibold text-[#7dd3fc]">
                D1 Persisted
              </span>
            )}
            <span className="h-1.5 w-1.5 rounded-full bg-[#52e3be] animate-pulse" />
            {swaps.length} Live On-Chain Swaps
          </span>
        </div>
      )}

      {/* Chart Canvas with Translucent Pufferfish Mascot Watermark */}
      <div className="relative w-full h-[390px] rounded-xl overflow-hidden border border-[#27324a]/70">
        <div ref={containerRef} className="w-full h-full" />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-3 bottom-8 flex items-center gap-2 opacity-20 select-none"
        >
          <img src="/poodfun-logo-192.png" alt="" className="h-9 w-9 object-contain" />
          <span className="text-sm font-semibold tracking-tight text-[#f7f9ff]">poodfun</span>
        </div>
      </div>
    </div>
  );
}
