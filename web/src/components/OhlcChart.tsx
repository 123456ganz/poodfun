'use client';

import { useEffect, useRef } from 'react';
import {
  CandlestickSeries,
  ColorType,
  HistogramSeries,
  createChart,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import { formatEther } from 'viem';
import type { SwapLogItem } from '@/lib/chain';

function formatSubCentPrice(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return '$0';
  if (p >= 1) return `$${p.toFixed(4)}`;
  if (p >= 0.001) return `$${p.toFixed(6)}`;
  return `$${p.toExponential(2)}`;
}

export function OhlcChart({
  swaps,
  openPriceQuote,
  quotePriceUsd,
  quoteSymbol,
  tokenSymbol,
  launchedAt,
}: {
  swaps: SwapLogItem[];
  openPriceQuote: number;
  quotePriceUsd: number;
  quoteSymbol: string;
  tokenSymbol: string;
  launchedAt?: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volRef = useRef<ISeriesApi<'Histogram'> | null>(null);

  // Create chart instance once (reused cleanly across swap refreshes without wiping zoom/pan!)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const monoFont =
      typeof window !== 'undefined'
        ? getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'ui-monospace, monospace'
        : 'ui-monospace, monospace';

    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: '#060c18' },
        textColor: '#94a3b8',
        fontFamily: monoFont,
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(148, 163, 184, 0.08)' },
        horzLines: { color: 'rgba(148, 163, 184, 0.08)' },
      },
      rightPriceScale: {
        borderColor: 'rgba(148, 163, 184, 0.14)',
      },
      timeScale: {
        borderColor: 'rgba(148, 163, 184, 0.14)',
        timeVisible: true,
        secondsVisible: true,
      },
      crosshair: {
        vertLine: { color: 'rgba(16, 245, 160, 0.45)' },
        horzLine: { color: 'rgba(56, 189, 248, 0.45)' },
      },
      height: 310,
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#10F5A0',
      downColor: '#F43F5E',
      borderVisible: false,
      wickUpColor: '#10F5A0',
      wickDownColor: '#F43F5E',
      priceFormat: {
        type: 'custom',
        minMove: 1e-12,
        formatter: (price: number) => formatSubCentPrice(price),
      },
    });

    const volSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.8, bottom: 0 },
    });

    chartRef.current = chart;
    candleRef.current = candleSeries;
    volRef.current = volSeries;

    return () => {
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      volRef.current = null;
    };
  }, []);

  // Update live data series smoothly whenever swaps or active token changes
  useEffect(() => {
    const candleSeries = candleRef.current;
    const volSeries = volRef.current;
    const chart = chartRef.current;
    if (!candleSeries || !volSeries || !chart) return;

    const scale = Number.isFinite(quotePriceUsd) && quotePriceUsd > 0 ? quotePriceUsd : 1;
    const rawOpen = openPriceQuote * scale;
    const baseOpen = Number.isFinite(rawOpen) && rawOpen > 0 ? rawOpen : 1e-9;

    const firstSwapTs = swaps[0]?.timestamp;
    const genesisTs =
      launchedAt && launchedAt > 0
        ? firstSwapTs && launchedAt >= firstSwapTs
          ? firstSwapTs - 60
          : launchedAt
        : firstSwapTs
          ? firstSwapTs - 60
          : Math.floor(Date.now() / 1000) - 60;

    // Aggregate authentic on-chain swaps into strictly ascending unique timestamp bars
    const barMap = new Map<number, { open: number; high: number; low: number; close: number; vol: number; buyDom: boolean }>();
    barMap.set(genesisTs, {
      open: baseOpen,
      high: baseOpen,
      low: baseOpen,
      close: baseOpen,
      vol: 0,
      buyDom: true,
    });

    let prevClose = baseOpen;
    let lastTs = genesisTs;

    for (const s of swaps) {
      const rawClose = s.spotPrice * scale;
      const close = Number.isFinite(rawClose) && rawClose > 0 ? rawClose : prevClose;
      const rawVol = Number(formatEther(s.quoteDelta)) * scale;
      const vol = Number.isFinite(rawVol) && rawVol >= 0 ? rawVol : 0;

      // Ensure unique monotonic timestamp (>= genesisTs + 1)
      let barTs = Number.isFinite(s.timestamp) && s.timestamp > genesisTs ? s.timestamp : lastTs + 15;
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

    const sortedTs = Array.from(barMap.keys()).sort((a, b) => a - b);
    const candles: CandlestickData<UTCTimestamp>[] = sortedTs.map((t) => {
      const b = barMap.get(t)!;
      return { time: t as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close };
    });
    const volumes: HistogramData<UTCTimestamp>[] = sortedTs.map((t) => {
      const b = barMap.get(t)!;
      return {
        time: t as UTCTimestamp,
        value: b.vol,
        color: b.vol === 0 ? 'rgba(56, 189, 248, 0.25)' : b.buyDom ? 'rgba(16, 245, 160, 0.35)' : 'rgba(244, 63, 94, 0.35)',
      };
    });

    candleSeries.setData(candles);
    volSeries.setData(volumes);
    chart.timeScale().fitContent();
  }, [swaps, openPriceQuote, quotePriceUsd, launchedAt]);

  return (
    <div className="poodfun-card rounded-3xl p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.16em] text-sky-300/90 font-medium">
            Live On-Chain V2 AMM OHLC · TradingView Lightweight Charts
          </p>
          <h3 className="text-base font-semibold text-white">
            {tokenSymbol} / {quoteSymbol}{' '}
            <span className="text-slate-400 font-normal text-xs">(USD Indexed · {swaps.length} Live Swaps)</span>
          </h3>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
          Real BSC Testnet Logs
        </span>
      </div>
      <div ref={containerRef} className="w-full h-[310px] rounded-2xl overflow-hidden border border-slate-800/80" />
    </div>
  );
}
