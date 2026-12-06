import type { NextConfig } from "next";

// Sent with every response. Not a Content-Security-Policy: uploads already
// carry their own sandbox CSP from Flask, and one here would clash with it.
const SECURITY_HEADERS = [
  // No other site may show Think Tank inside a frame (clickjacking).
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Opening a link from a note doesn't tell that site which note it came from.
  { key: "Referrer-Policy", value: "same-origin" },
  // HTTPS only once seen over HTTPS (Tailscale Funnel); ignored on plain http.
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  // Only the browser features the app uses (voice memos, camera, location,
  // Face ID, sharing, copying), and only for itself.
  {
    key: "Permissions-Policy",
    value: [
      "camera=(self)", "microphone=(self)", "geolocation=(self)",
      "publickey-credentials-get=(self)", "publickey-credentials-create=(self)",
      "web-share=(self)", "clipboard-write=(self)",
      "payment=()", "usb=()", "serial=()", "bluetooth=()", "hid=()", "midi=()",
      "browsing-topics=()", "display-capture=()",
    ].join(", "),
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      { source: "/admin", headers: [{ key: "Cache-Control", value: "private, no-store" }] },
    ];
  },
  allowedDevOrigins: ["100.124.163.12"],
  devIndicators: false,
  experimental: {
    proxyClientMaxBodySize: "500mb",
    // Next 15+ defaults the dynamic client-cache TTL to 0, so dynamic routes
    // like /recap/[date] were re-fetched from the server on every single visit
    // — including back-then-forward. Caching the router segments is safe here
    // because these pages render no server data: everything on screen comes
    // from SWR on the client, so a reused shell can't show stale content.
    staleTimes: {
      dynamic: 300,
      static: 300,
    },
  },
};

export default nextConfig;
