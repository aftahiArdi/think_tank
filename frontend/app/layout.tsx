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
import { THEMES } from "@/lib/themes";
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

// Each theme's intro family and art, for the head script: the opening intro takes
// its look before any app code runs (see #tt-intro in globals.css).
const INTRO = JSON.stringify(Object.fromEntries(THEMES.map((t) => [t.name, [t.style, t.art ?? ""]])));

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
            __html: `(function(){var d=document.documentElement,t="minimal-dark";try{t=localStorage.getItem("think-tank-theme")||t}catch(e){}d.setAttribute("data-theme",t);var k=${INTRO}[t];if(k){d.setAttribute("data-tt-style",k[0]);if(k[1])d.style.setProperty("--tt-intro-art","url("+k[1]+")")}})();try{if(sessionStorage.getItem("tt-intro")||location.search.indexOf("capture=")>-1)document.documentElement.classList.add("tt-no-intro");sessionStorage.setItem("tt-intro","1")}catch(e){}if(navigator.standalone){var r=document.documentElement;r.classList.add("tt-ios-app");var h=screen.height-window.innerHeight;if(h>0&&h<80)r.style.setProperty("--tt-status",h+"px")}if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js',{scope:'/'}).catch(function(){});`,
          }}
        />
      </head>
      <body>
        {/* Opening animation: plain HTML and CSS, so it shows before any code runs. */}
        <div id="tt-intro" aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon-192.png" alt="" />
          <p><b><span>think tank</span><i /></b></p>
        </div>
        {/* Aero / Aero Pool aquarium: hidden (no animation cost) in every other theme. */}
        <div className="tt-aquarium" aria-hidden="true">
          <i className="f1"><b><u /><u /></b></i>
          <i className="f2"><b><u /><u /></b></i>
          <i className="f3"><b><u /><u /></b></i>
          <i className="f4"><b><u /><u /></b></i>
          <s /><s /><s /><s /><s /><s /><s />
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
