import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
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
