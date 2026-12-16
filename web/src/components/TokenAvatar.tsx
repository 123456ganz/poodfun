'use client';

import { useState } from 'react';

export function TokenAvatar({
  src,
  symbol,
  accent = '#10F5A0',
  sizeClass = 'h-16 w-16',
  roundedClass = 'rounded-2xl',
  textClass = 'text-base',
}: {
  src?: string | null;
  symbol: string;
  accent?: string;
  sizeClass?: string;
  roundedClass?: string;
  textClass?: string;
}) {
  const [failed, setFailed] = useState(false);

  if (src && !failed) {
    return (
      <div
        className={`${sizeClass} ${roundedClass} relative overflow-hidden shrink-0 border border-slate-700/80 bg-[#071022] shadow-lg`}
      >
        <img
          src={src}
          alt={symbol}
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  return (
    <div
      className={`${sizeClass} ${roundedClass} flex items-center justify-center font-mono-num font-bold ${textClass} text-slate-950 shrink-0 shadow-lg border border-white/10`}
      style={{
        background: `linear-gradient(135deg, ${accent} 0%, #38BDF8 100%)`,
      }}
    >
      {(symbol || 'NEW').slice(0, 4)}
    </div>
  );
}
