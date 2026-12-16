import type { Metadata } from 'next';
import { Geist, Geist_Mono } from 'next/font/google';
import './globals.css';

const geistSans = Geist({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-geist-sans',
  display: 'swap',
});

const geistMono = Geist_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-geist-mono',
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
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} dark`}>
      <body className="poodfun-backdrop min-h-screen text-[#f5f7ff] antialiased selection:bg-emerald-400/25 selection:text-emerald-200">
        {children}
      </body>
    </html>
  );
}
