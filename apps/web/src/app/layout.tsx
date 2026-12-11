import type { Metadata, Viewport } from 'next';
import { Toaster } from 'sonner';
import { ThemeProvider } from '@/components/app/theme';
import './globals.css';

export const metadata: Metadata = {
  title: {
    default: 'EstateLine — AI phone receptionist for real estate',
    template: '%s · EstateLine',
  },
  description:
    'Never miss a lead call again. EstateLine answers every call, qualifies buyers and books showings on your calendar.',
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#0b2545' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-dvh antialiased">
        <ThemeProvider>
          {children}
          <Toaster
            position="top-right"
            richColors
            closeButton
            toastOptions={{ className: 'font-sans' }}
          />
        </ThemeProvider>
      </body>
    </html>
  );
}
