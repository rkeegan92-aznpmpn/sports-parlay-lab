import './globals.css';
import type { Metadata, Viewport } from 'next';
import {SportsNavigation} from './components/SportsNavigation';
import {InstallWorker} from './components/InstallWorker';
export const metadata: Metadata = {
  title: 'Sports Parlay Lab',
  description: 'Sports projection research and practice paper tickets.',
  applicationName: 'Sports Parlay Lab',
  manifest: '/manifest.webmanifest',
  icons: { icon: '/icon.svg' },
  appleWebApp: { capable: true, title: 'Parlay Lab', statusBarStyle: 'black-translucent' },
};
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#0b1220',
};
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}<SportsNavigation/><InstallWorker/></body></html>;
}
