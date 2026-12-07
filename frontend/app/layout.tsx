import { PendingSaveRunner } from "@/components/ideas/save-shared-note";
import type { Metadata, Viewport } from "next";
import "./globals.css";
import { startupImages } from "@/lib/splash";
import { CursorThemer } from "@/components/theme/cursor-themer";
import { ThemeProvider } from "@/components/theme/theme-provider";
import { BiometricGate } from "@/components/auth/biometric-gate";
import { SyncStatus } from "@/components/layout/sync-status";
import { Providers } from "@/components/providers";
import { PlayerBar } from "@/components/music/player-bar";
import { RetroCat } from "@/components/theme/retro-cat";
import { Toaster } from "sonner";

export const metadata: Metadata = {
  title: "Think Tank",
  description: "Personal idea capture",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    // Not "black-translucent": on iOS 26 and later that blurs the top of an
    // installed app. With "default" the status bar takes the header's colour.
    statusBarStyle: "default",
    title: "Think Tank",
    startupImage: startupImages,
  },
  // iOS only shows the launch images with its own spelling of this tag.
  other: { "apple-mobile-web-app-capable": "yes" },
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
            __html: `(function(){try{var t=localStorage.getItem("think-tank-theme");if(t)document.documentElement.setAttribute("data-theme",t);else document.documentElement.setAttribute("data-theme","minimal-dark")}catch(e){document.documentElement.setAttribute("data-theme","minimal-dark")}})();try{if(sessionStorage.getItem("tt-intro")||location.search.indexOf("capture=")>-1)document.documentElement.classList.add("tt-no-intro");sessionStorage.setItem("tt-intro","1")}catch(e){}if(navigator.standalone){var r=document.documentElement;r.classList.add("tt-ios-app");var h=screen.height-window.innerHeight;if(h>0&&h<80)r.style.setProperty("--tt-status",h+"px")}if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js',{scope:'/'}).catch(function(){});`,
          }}
        />
      </head>
      <body>
        {/* Opening animation: plain HTML and CSS, so it shows before any code runs. */}
        <div id="tt-intro" aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon-192.png" alt="" />
          <p>think tank</p>
        </div>
        <ThemeProvider>
          <Providers>
            <BiometricGate>
              {children}
            </BiometricGate>
            <SyncStatus />
            <PlayerBar />
            <PendingSaveRunner />
            <RetroCat />
            <CursorThemer />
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
