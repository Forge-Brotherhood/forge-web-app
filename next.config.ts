import type { NextConfig } from "next";
import { withWorkflow } from "workflow/next";

// @ts-ignore - Bundle analyzer doesn't have TypeScript definitions
const withBundleAnalyzer = require('@next/bundle-analyzer')({
  enabled: process.env.ANALYZE === 'true',
});

const nextConfig: NextConfig = {
  reactStrictMode: true,

  // Apple's root certificates, read at runtime to verify App Store purchases.
  outputFileTracingIncludes: {
    "/api/subscription/sync": ["./src/lib/subscription/certs/*"],
    "/api/webhooks/app-store": ["./src/lib/subscription/certs/*"],
    // Church knowledge renders pages in Chromium inside Workflow steps (church-knowledge-phase1-plan.md §3.1).
    // The guide agent's instructions are read at run time inside its Workflow steps.
    "/.well-known/workflow/v1/flow": ["./node_modules/@sparticuz/chromium/bin/**", "./src/lib/guide/agent/prompts/*.md"],
    // The guide eval suite's version is a hash of those instructions.
    "/api/evals/**": ["./src/lib/guide/agent/prompts/*.md"],
  },

  // Chromium finds its binary by a path relative to its own package, so it is not bundled.
  serverExternalPackages: ["@sparticuz/chromium", "playwright-core"],

  // Experimental features for better performance
  experimental: {
    // Better tree shaking and optimization
    optimizePackageImports: ['@mux/mux-player-react', 'lucide-react', '@radix-ui/*'],
    // Enable CSS optimization
    optimizeCss: true,
  },

  // Headers for Universal Links (iOS app association)
  async headers() {
    return [
      {
        source: '/.well-known/apple-app-site-association',
        headers: [
          {
            key: 'Content-Type',
            value: 'application/json',
          },
        ],
      },
    ];
  },
};

export default withWorkflow(withBundleAnalyzer(nextConfig));