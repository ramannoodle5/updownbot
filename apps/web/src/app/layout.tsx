import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Inter } from 'next/font/google';
import { SiteFooter } from '../components/SiteFooter';
import { SiteHeader } from '../components/SiteHeader';
import { Suspense } from 'react';
import { LoginButton, NavAuth } from '../components/NavAuth';
import './globals.css';

const inter = Inter({ variable: '--font-inter', subsets: ['latin'], display: 'swap' });

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000'),
  title: { default: 'DexUp: graded BTC Up/Down callouts for Polymarket', template: '%s · DexUp' },
  description:
    'Graded UP/DOWN callouts for Polymarket’s Bitcoin 5-minute and 15-minute markets, posted only when the price is worth it. Every call is on the public record.',
};

export const viewport: Viewport = { themeColor: '#0B0712', colorScheme: 'dark' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        <SiteHeader auth={<Suspense fallback={<LoginButton />}><NavAuth /></Suspense>} />
        <main className="flex-1">{children}</main>
        <SiteFooter />
      </body>
    </html>
  );
}
