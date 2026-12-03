import type { Metadata, Viewport } from 'next';

export const metadata: Metadata = {
  title: 'My college bus',
  description: 'See your college bus live and when it reaches your stop',
  manifest: '/student.webmanifest',
  appleWebApp: { capable: true, title: 'My bus', statusBarStyle: 'default' },
  // A private page: never in search results.
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: '#155EEF', width: 'device-width', initialScale: 1 };

export default function StudentLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return children;
}
