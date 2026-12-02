import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ThemeProvider } from "@/components/theme/theme-provider";
import { BiometricGate } from "@/components/auth/biometric-gate";
import { SyncStatus } from "@/components/layout/sync-status";
import { Providers } from "@/components/providers";
import { Toaster } from "sonner";

export const metadata: Metadata = {
  title: "Think Tank",
  description: "Personal idea capture",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Think Tank",
  },
  icons: {
    icon: "/icon.svg",
    apple: "/apple-touch-icon.png",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#0a0a0a",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem("think-tank-theme");if(t)document.documentElement.setAttribute("data-theme",t);else document.documentElement.setAttribute("data-theme","minimal-dark")}catch(e){document.documentElement.setAttribute("data-theme","minimal-dark")}})();if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js',{scope:'/'}).catch(function(){});`,
          }}
        />
      </head>
      <body>
        <ThemeProvider>
          <Providers>
            <BiometricGate>
              {children}
            </BiometricGate>
            <SyncStatus />
          </Providers>
          <Toaster
            position="top-center"
            mobileOffset={{ top: "calc(env(safe-area-inset-top) + 8px)" }}
            gap={8}
            toastOptions={{
              style: {
                background: "var(--card)",
                color: "var(--foreground)",
                border: "1px solid var(--border)",
                borderRadius: 14,
                boxShadow: "0 10px 30px -10px rgba(0,0,0,0.45)",
              },
            }}
          />
        </ThemeProvider>
      </body>
    </html>
  );
}
