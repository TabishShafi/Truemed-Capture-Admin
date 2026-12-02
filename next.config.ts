import type { NextConfig } from "next";

// Everything on this origin is behind a session and is patient data. The CSP
// is deliberately permissive about inline script/style — Next's own bootstrap
// scripts and this app's inline styles need it — and strict about everything
// else: no framing by other sites, no foreign scripts, no foreign connections.
const SECURITY_HEADERS = [
  // SAMEORIGIN, not DENY: the source-document viewer falls back to embedding
  // this app's own /api/requisitions/:id/image PDF in the page when a record
  // has no cached page renders, and DENY blocks that too — Chrome reports it as
  // "localhost refused to connect". Other sites still cannot frame us.
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  {
    key: "Content-Security-Policy",
    value:
      "default-src 'self'; " +
      `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}; ` +
      "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; " +
      "connect-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'",
  },
];

const nextConfig: NextConfig = {
  // next/image is not used anywhere, so /_next/image was an unauthenticated
  // endpoint feeding sharp/libvips for nothing (GHSA-2xp9-vwfh-vxw4). Off
  // removes the route entirely.
  images: { unoptimized: true },
  poweredByHeader: false,
  async headers() {
    return [{ source: "/(.*)", headers: SECURITY_HEADERS }];
  },
  // The proxy's default body cap is 10 MB; a compendium spreadsheet upload can be larger.
  experimental: { proxyClientMaxBodySize: "50mb" },
  // Pinned rather than inferred. Next derives `[project]` — the prefix on every
  // module id in the client reference manifest — by walking up from cwd looking
  // for a lockfile. This app sits inside a multi-project folder, so a lockfile
  // appearing or disappearing one level up silently moves the root, the RSC
  // graph and the client manifest end up keyed differently, and every page dies
  // with "Could not find the module ... in the React Client Manifest".
  // Setting this also sets `outputFileTracingRoot` to the same value.
  turbopack: {
    root: __dirname,
  },
  // Self-contained server bundle for the container image — node_modules are
  // trace-pruned into .next/standalone, including the externals above.
  // NEXT_STANDALONE=0 (set only by .env.test) turns this off so the test
  // harness can run `next start`, which refuses a standalone build.
  output: process.env.NEXT_STANDALONE === "0" ? undefined : "standalone",
  // The test build lives beside, not inside, the dev server's .next — the two
  // share files otherwise, and a `next dev` run as root once left .next
  // unwritable for the test build (set only by .env.test).
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // The barcode reader's wasm is read from disk by path (lib/barcodeSplit.ts),
  // which file tracing cannot see, so it is named outright.
  // The CPU worker (lib/cpuPool.ts) is loaded from disk, not bundled, and the
  // barcode reader's wasm is read by path — neither is visible to tracing.
};

export default nextConfig;
