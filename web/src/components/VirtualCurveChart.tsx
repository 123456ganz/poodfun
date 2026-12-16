'use client';

import { useId } from 'react';
import { formatEther } from 'viem';
import { formatSubDecimal } from '@/lib/chain';

export function VirtualCurveChart({
  raised,
  targetRaise,
  previewDeposit,
  quoteSymbol,
}: {
  raised: bigint;
  targetRaise: bigint;
  previewDeposit: bigint;
  quoteSymbol: string;
}) {
  const uid = useId().replace(/:/g, '');
  const fillGradId = `poodfunFillGrad_${uid}`;
  const previewGradId = `poodfunPreviewGrad_${uid}`;

  const targetNum = Math.max(Number(formatEther(targetRaise)), 1e-12);
  const raisedNum = Math.min(Number(formatEther(raised)), targetNum);
  const previewEndNum = Math.min(raisedNum + Math.max(Number(formatEther(previewDeposit)), 0), targetNum);

  const raisedFrac = raisedNum / targetNum;
  const previewFrac = previewEndNum / targetNum;

  const W = 640;
  const H = 230;
  const padL = 44;
  const padR = 20;
  const padT = 22;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const priceNorm = (f: number) => ((0.4 + f) * (0.4 + f)) / 2.1;
  const xAt = (f: number) => padL + f * plotW;
  const yAt = (p: number) => padT + (1 - Math.min(p / 1.12, 1)) * plotH;

  const samples = 48;
  const curvePts: string[] = [];
  for (let i = 0; i <= samples; i++) {
    const f = i / samples;
    curvePts.push(`${xAt(f).toFixed(1)},${yAt(priceNorm(f)).toFixed(1)}`);
  }

  const buildAreaPath = (fStart: number, fEnd: number) => {
    if (fEnd <= fStart) return '';
    const steps = 24;
    const pts: string[] = [`M ${xAt(fStart).toFixed(1)} ${(padT + plotH).toFixed(1)}`];
    for (let i = 0; i <= steps; i++) {
      const f = fStart + ((fEnd - fStart) * i) / steps;
      pts.push(`L ${xAt(f).toFixed(1)} ${yAt(priceNorm(f)).toFixed(1)}`);
    }
    pts.push(`L ${xAt(fEnd).toFixed(1)} ${(padT + plotH).toFixed(1)} Z`);
    return pts.join(' ');
  };

  const v2OpenY = yAt(1.0);
  const currentX = xAt(raisedFrac);
  const currentY = yAt(priceNorm(raisedFrac));
  const previewX = xAt(previewFrac);
  const previewY = yAt(priceNorm(previewFrac));

  const formatTick = (val: number) => {
    if (val === 0) return '0';
    if (val < 0.001) return formatSubDecimal(val, 3);
    if (val < 1) return val.toLocaleString('en-US', { maximumFractionDigits: 4 });
    return val.toLocaleString('en-US', { maximumFractionDigits: 1 });
  };

  return (
    <div className="poodfun-card rounded-3xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.16em] text-emerald-300/90 font-medium">
            Shielded Virtual AMM Curve · <span className="normal-case">x · y = k (α = 0.40)</span>
          </p>
          <h3 className="text-base font-semibold text-white mt-0.5">
            100M Ghost LP Bonus Curve · Launches 800M (80%) Directly Into Public V2 Pool
          </h3>
        </div>
        <div className="flex items-center gap-3 text-[11px]">
          <span className="inline-flex items-center gap-1.5 text-emerald-300">
            <span className="h-2 w-2 rounded-full bg-emerald-400" /> Filled ({(raisedFrac * 100).toFixed(1)}%)
          </span>
          {previewDeposit > 0n && (
            <span className="inline-flex items-center gap-1.5 text-sky-300">
              <span className="h-2 w-2 rounded-full bg-sky-400" /> Your Tranches
            </span>
          )}
        </div>
      </div>

      <div className="w-full overflow-hidden rounded-2xl bg-slate-950/75 border border-slate-800/80 p-2">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`Shielded Virtual AMM Curve for ${quoteSymbol} showing ${(raisedFrac * 100).toFixed(1)}% filled`}
          className="w-full h-auto block"
        >
          <defs>
            <linearGradient id={fillGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#10F5A0" stopOpacity="0.42" />
              <stop offset="100%" stopColor="#10F5A0" stopOpacity="0.03" />
            </linearGradient>
            <linearGradient id={previewGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.52" />
              <stop offset="100%" stopColor="#38BDF8" stopOpacity="0.06" />
            </linearGradient>
          </defs>

          {[0.25, 0.5, 0.75].map((g) => {
            const y = yAt(g);
            return (
              <g key={g}>
                <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="rgba(148,163,184,0.1)" strokeDasharray="3 4" />
                <text x={padL - 8} y={y + 3} textAnchor="end" fill="#64748b" fontSize="9.5" fontFamily="monospace">
                  {(g * 100).toFixed(0)}%
                </text>
              </g>
            );
          })}

          <line
            x1={padL}
            y1={v2OpenY}
            x2={W - padR}
            y2={v2OpenY}
            stroke="#38BDF8"
            strokeWidth="1.25"
            strokeDasharray="5 4"
            opacity="0.85"
          />
          <text x={W - padR - 4} y={v2OpenY - 6} textAnchor="end" fill="#7dd3fc" fontSize="10" fontFamily="monospace">
            Graduation Trigger (100% LP Seeded) — Opens 800M (80%) Burned-LP V2 Pool Immediately
          </text>

          {raisedFrac > 0 && <path d={buildAreaPath(0, raisedFrac)} fill={`url(#${fillGradId})`} />}
          {previewFrac > raisedFrac && <path d={buildAreaPath(raisedFrac, previewFrac)} fill={`url(#${previewGradId})`} />}

          <polyline fill="none" stroke="#10F5A0" strokeWidth="2.4" strokeLinejoin="round" points={curvePts.join(' ')} />

          <circle cx={currentX} cy={currentY} r="5" fill="#10F5A0" stroke="#050912" strokeWidth="2" />
          {previewFrac > raisedFrac && (
            <circle cx={previewX} cy={previewY} r="5" fill="#38BDF8" stroke="#050912" strokeWidth="2" />
          )}

          {[0, 0.25, 0.5, 0.75, 1].map((t) => (
            <text
              key={t}
              x={xAt(t)}
              y={H - 9}
              textAnchor={t === 0 ? 'start' : t === 1 ? 'end' : 'middle'}
              fill="#94a3b8"
              fontSize="10"
              fontFamily="monospace"
            >
              {formatTick(targetNum * t)} {quoteSymbol}
            </text>
          ))}
        </svg>
      </div>

      <div className="grid grid-cols-3 gap-3 mt-3 text-xs">
        <div className="rounded-2xl bg-slate-950/60 border border-slate-800/70 px-3.5 py-2.5">
          <p className="text-[10px] uppercase tracking-wider text-slate-500">Earliest 10% Angel</p>
          <p className="font-mono-num font-semibold text-emerald-300 mt-0.5">28M Tokens (2.8%)</p>
          <p className="text-[10px] text-slate-400">Biggest share of 100M pool</p>
        </div>
        <div className="rounded-2xl bg-slate-950/60 border border-slate-800/70 px-3.5 py-2.5">
          <p className="text-[10px] uppercase tracking-wider text-slate-500">Cash LP Payback</p>
          <p className="font-mono-num font-semibold text-white mt-0.5">1.5&times; Principal</p>
          <p className="text-[10px] text-slate-400">60% Phase 1 tax + 10% bonus</p>
        </div>
        <div className="rounded-2xl bg-slate-950/60 border border-slate-800/70 px-3.5 py-2.5">
          <p className="text-[10px] uppercase tracking-wider text-slate-500">Public V2 Float</p>
          <p className="font-mono-num font-semibold text-sky-300 mt-0.5">800M (80%)</p>
          <p className="text-[10px] text-slate-400">Healthy holder launch</p>
        </div>
      </div>
    </div>
  );
}
