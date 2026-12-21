import { withSentryConfig } from '@sentry/nextjs';
import { ethers } from 'ethers';

// M9: no address logging. A previous revision derived and printed the admin
// signer address at build time; even dev-only, log lines naming privileged
// signers don't belong in build config. Key validity is surfaced without
// ever printing the address.

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Consolidated from the removed next.config.ts (which Next never loaded:
  // CONFIG_FILES order is js > mjs > ts, so this .mjs is authoritative).
  // Prisma must stay external to the server bundle, not bundled raw.
  serverExternalPackages: ['@prisma/client'],
  // Do not advertise the framework via X-Powered-By.
  poweredByHeader: false,
  typescript: {
    // tsc --noEmit is now clean repo-wide (was 113 errors when this flag
    // was added) — keep the gate ON so type regressions fail the build.
    ignoreBuildErrors: false,
  },
  async headers() {
    return [
      {
        source: '/_next/webpack-hmr',
        headers: [{ key: 'Access-Control-Allow-Origin', value: '*' }],
      },
      // Site-wide clickjacking protection. Nothing was set here before —
      // every page (dashboard, login, merchant settings, escrow actions,
      // etc.) was embeddable in an arbitrary external iframe with zero
      // restriction. CSP frame-ancestors alone (no X-Frame-Options) is
      // used deliberately — mixing the two risks conflicting behavior in
      // older browsers, and frame-ancestors supersedes XFO everywhere that
      // matters today.
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
        ],
      },
      // Embed checkout route is meant to be framed on arbitrary merchant
      // domains we don't know ahead of time — this rule is listed after
      // the catch-all above and matches more specifically, so it overrides
      // the frame-ancestors value for this path only (Next.js applies the
      // later, more specific matching rule's value for a shared header key).
      {
        source: '/checkout/embed/:reference*',
        headers: [
          { key: 'Content-Security-Policy', value: 'frame-ancestors *' },
        ],
      },
    ];
  },
  // Next 16's default `next build` uses Turbopack, which does NOT read the
  // webpack() function below at all — this is the Turbopack-native
  // equivalent for @x402/svm (still genuinely unused/uninstalled — only
  // ever reached via a dynamic import() that's already runtime-guarded).
  // @solana/kit itself is now a real installed dependency (see
  // package.json) rather than aliased, since Circle's SDK does static
  // named imports from it that a stub can't safely satisfy once Next
  // treats the importing package as external.
  turbopack: {
    resolveAlias: {
      '@x402/svm': './stubs/dynamic-import-stub.mjs',
    },
  },
  webpack: (config, { webpack }) => {
    // @coinbase/cdp-sdk (pulled in transitively via wagmi's Coinbase Smart
    // Wallet connector) lazy-loads Solana x402 support through its own
    // `importX402Dependency()` helper, which already try/catches the import
    // at runtime — we don't use Solana anywhere in this app, and the
    // package isn't installed. Webpack still tries to statically resolve
    // it at build time and hard-fails since there's nothing there to find.
    // Tell webpack to skip it entirely; the runtime guard handles the rest.
    config.plugins.push(
      new webpack.IgnorePlugin({
        resourceRegExp: /^@x402\/svm(\/.*)?$/,
      })
    );

    config.plugins.push(
      new webpack.IgnorePlugin({
        resourceRegExp: /^accounts$/,
      })
    );

    return config;
  },
};

export default withSentryConfig(nextConfig, {
  // For all available options, see:
  // https://www.npmjs.com/package/@sentry/webpack-plugin#options

  org: 'flarehq',

  project: 'javascript-nextjs',

  // Only print logs for uploading source maps in CI
  silent: !process.env.CI,

  // For all available options, see:
  // https://docs.sentry.io/platforms/javascript/guides/nextjs/manual-setup/

  // Upload a larger set of source maps for prettier stack traces (increases build time)
  widenClientFileUpload: true,

  // Uncomment to route browser requests to Sentry through a Next.js rewrite to circumvent ad-blockers.
  // This can increase your server load as well as your hosting bill.
  // Note: Check that the configured route will not match with your Next.js middleware, otherwise reporting of client-
  // side errors will fail.
  // tunnelRoute: "/monitoring",

  webpack: {
    // Enables automatic instrumentation of Vercel Cron Monitors. (Does not yet work with App Router route handlers.)
    // See the following for more information:
    // https://docs.sentry.io/product/crons/
    // https://vercel.com/docs/cron-jobs
    automaticVercelMonitors: true,

    // Tree-shaking options for reducing bundle size
    treeshake: {
      // Automatically tree-shake Sentry logger statements to reduce bundle size
      removeDebugLogging: true,
    },
  },
});
