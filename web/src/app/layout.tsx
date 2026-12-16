import type { Metadata } from 'next';
import { Space_Grotesk, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const spaceGrotesk = Space_Grotesk({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-space',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Poodfun — Shielded Liquidity. Unbreakable Charts.',
  description:
    'Privacy-powered Flap Pool Launch protocol on BNB Chain. Shielded Virtual Curve LP fundraising, fixed-denomination Ghost Bearer Notes, EIP-712 stealth claims, multi-pair RWA tokenized stocks, and <=2% V2 pool-depth anti-dump vesting.',
  icons: {
    icon: '/poodfun-logo-192.png',
    apple: '/poodfun-logo-192.png',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${spaceGrotesk.variable} ${jetbrainsMono.variable} dark`}>
      <body className="poodfun-backdrop min-h-screen text-slate-50 antialiased selection:bg-emerald-400/25 selection:text-emerald-200">
        {children}
      </body>
    </html>
  );
}
