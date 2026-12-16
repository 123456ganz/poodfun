'use client';

/**
 * Crisp authentic vector emblems for every supported Flap / Poodfun quote asset:
 * Native BNB, Tether USDT, World Liberty USD1, and Ondo Tokenized Stocks (TSLAon, NVDAon, AAPLon).
 */
export function QuoteLogo({
  symbol,
  size = 20,
  className = '',
}: {
  symbol: string;
  size?: number;
  className?: string;
}) {
  const key = symbol.toUpperCase();

  // Official BNB Chain Diamond Emblem (#F3BA2F)
  if (key === 'TBNB' || key === 'BNB') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        fill="none"
        aria-label="BNB"
        className={`shrink-0 rounded-full ${className}`}
      >
        <circle cx="16" cy="16" r="16" fill="#F3BA2F" />
        <path
          d="M12.116 14.404L16 10.52l3.886 3.886 2.26-2.26L16 6l-6.144 6.144 2.26 2.26zM6 16l2.26-2.26L10.52 16l-2.26 2.26L6 16zm6.116 1.596L16 21.48l3.886-3.886 2.26 2.259L16 26l-6.144-6.144-.003-.003 2.263-2.257zM21.48 16l2.26-2.26L26 16l-2.26 2.26L21.48 16zm-3.188-.002h.002V16L16 18.294l-2.291-2.29-.004-.004.004-.003.401-.402.195-.195L16 13.706l2.293 2.293z"
          fill="#FFFFFF"
        />
      </svg>
    );
  }

  // Official Tether USDT Emblem (#26A17B)
  if (key === 'TUSDT' || key === 'USDT') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        fill="none"
        aria-label="USDT"
        className={`shrink-0 rounded-full ${className}`}
      >
        <circle cx="16" cy="16" r="16" fill="#26A17B" />
        <path
          d="M17.922 17.383v-.002c-.11.008-.677.042-1.942.042-1.01 0-1.721-.03-1.971-.042v.003c-3.888-.171-6.79-.848-6.79-1.658 0-.809 2.902-1.486 6.79-1.66v2.644c.254.018.982.061 1.988.061 1.207 0 1.812-.05 1.925-.06v-2.643c3.88.173 6.775.85 6.775 1.658 0 .81-2.895 1.485-6.775 1.657m0-3.59v-2.366h5.414V7.819H8.595v3.608h5.414v2.365c-4.4.202-7.709 1.074-7.709 2.118 0 1.044 3.309 1.915 7.709 2.118v7.582h3.913v-7.584c4.393-.202 7.694-1.073 7.694-2.116 0-1.043-3.301-1.914-7.694-2.117"
          fill="#FFFFFF"
        />
      </svg>
    );
  }

  // World Liberty USD1 Coin Emblem (Gold-bordered Institutional Emblem)
  if (key === 'TUSD1' || key === 'USD1') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        fill="none"
        aria-label="USD1"
        className={`shrink-0 rounded-full ${className}`}
      >
        <circle cx="16" cy="16" r="16" fill="#171C2B" />
        <circle cx="16" cy="16" r="14" stroke="#EAB308" strokeWidth="1.8" />
        <path
          d="M16.9 9.2h-2.1l-3.1 2.2 1.1 1.8 1.8-1.2v8.2h-2.6V22h7.6v-1.8h-2.7V9.2z"
          fill="#FDE047"
        />
        <circle cx="22.5" cy="10.2" r="2" fill="#EAB308" />
      </svg>
    );
  }

  // Tesla Stock Token (TSLAon) — Authentic Crimson Tesla "T" Mark
  if (key.includes('TSLA')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        fill="none"
        aria-label="TSLAon"
        className={`shrink-0 rounded-full ${className}`}
      >
        <circle cx="16" cy="16" r="16" fill="#CC0000" />
        <path
          d="M7.2 10.6c2.7-1.1 5.7-1.6 8.8-1.6 3.1 0 6.1.5 8.8 1.6l-.8 1.4c-2.5-.9-5.2-1.3-8-1.3s-5.5.4-8 1.3l-.8-1.4z"
          fill="#FFFFFF"
        />
        <path
          d="M8.7 12.6c2.1-.7 4.4-1.1 6.7-1.1l.6 1.5.6-1.5c2.3 0 4.6.4 6.7 1.1l-.9 1.6c-1.4-.4-2.8-.7-4.3-.8L16 24.4l-2.1-11c-1.5.1-2.9.4-4.3.8l-.9-1.6z"
          fill="#FFFFFF"
        />
      </svg>
    );
  }

  // NVIDIA Stock Token (NVDAon) — Authentic NVIDIA Green Eye Spiral Mark
  if (key.includes('NVDA')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        fill="none"
        aria-label="NVDAon"
        className={`shrink-0 rounded-full ${className}`}
      >
        <circle cx="16" cy="16" r="16" fill="#76B900" />
        <path
          d="M15.6 11.1c3.7 0 6.5 2 7.8 4.9-1.3 2.9-4.1 4.9-7.8 4.9-2.8 0-5.1-1.3-6.5-3.4 1.3-1.4 3.1-2.4 5.2-2.6v1.6c-1.1.2-2 .7-2.7 1.4 1 1 2.4 1.6 4 1.6 2.6 0 4.6-1.3 5.6-3.5-1-2.2-3-3.5-5.6-3.5-2.9 0-5.5 1.8-6.8 4.4l-1.5-1.1c1.7-3.2 4.8-4.7 8.3-4.7z"
          fill="#FFFFFF"
        />
        <circle cx="15.8" cy="16" r="2.1" fill="#FFFFFF" />
      </svg>
    );
  }

  // Apple Stock Token (AAPLon) — Authentic Brushed Silver Apple Silhouette
  if (key.includes('AAPL')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        fill="none"
        aria-label="AAPLon"
        className={`shrink-0 rounded-full ${className}`}
      >
        <circle cx="16" cy="16" r="16" fill="#1C2130" />
        <circle cx="16" cy="16" r="15" stroke="#475569" strokeWidth="1" />
        <path
          d="M18.9 7.8c.7-.9 1.2-2 1-3.2-1 .1-2.3.7-3 1.6-.6.8-1.2 1.9-1 3.1 1.2.1 2.3-.6 3-1.5z"
          fill="#E2E8F0"
        />
        <path
          d="M21.9 17.5c0-2.1 1.7-3.1 1.8-3.2-1-1.5-2.5-1.7-3.1-1.7-1.3-.1-2.6.8-3.2.8-.7 0-1.7-.8-2.9-.8-1.5 0-2.9.9-3.6 2.2-1.6 2.7-.4 6.7 1.1 8.9.7 1.1 1.6 2.3 2.8 2.2 1.1 0 1.6-.7 2.9-.7 1.3 0 1.7.7 2.9.7 1.2 0 2-1.1 2.7-2.2.9-1.3 1.2-2.5 1.2-2.6-.1 0-2.6-1-2.6-3.6z"
          fill="#F8FAFC"
        />
      </svg>
    );
  }

  // Generic fallback quote coin badge
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-label={symbol}
      className={`shrink-0 rounded-full ${className}`}
    >
      <circle cx="16" cy="16" r="16" fill="#252A3B" />
      <text
        x="16"
        y="20"
        textAnchor="middle"
        fill="#E2E8F0"
        fontSize="11"
        fontWeight="700"
        fontFamily="monospace"
      >
        {key.slice(0, 3)}
      </text>
    </svg>
  );
}
