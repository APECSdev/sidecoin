// apps/wallet/vite.config.ts

import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import tsconfigPaths from "vite-tsconfig-paths";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    vue(),
    tsconfigPaths(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["favicon.svg", "apple-touch-icon.png"],
      manifest: {
        name: "Sidecoin — eCash Drivechains Wallet",
        short_name: "Sidecoin",
        description:
          "Browser wallet for eCash BIP-300/301 Drivechains.",
        theme_color: "#0a0a0a",
        background_color: "#030712",
        display: "standalone",
        orientation: "portrait",
        start_url: "/",
        scope: "/",
        icons: [
          { src: "pwa-192x192.png", sizes: "192x192", type: "image/png" },
          { src: "pwa-512x512.png", sizes: "512x512", type: "image/png" },
          {
            src: "pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
      },
    }),
  ],

  // Rewrite bare `global` references (common in Node-origin SDKs) to globalThis.
  // Pairs with the runtime polyfill in src/polyfills.ts.
  define: {
    global: "globalThis",
  },

  server: {
    port: 5174,
    strictPort: false,
    proxy: {
      // Same-origin bridge to the BitNames node (owner order 2026-12-07).
      // The browser only ever talks to /bitnames-rpc on ITS OWN origin —
      // no CORS, no cross-origin fetch failure class at all. Dev requests
      // are proxied here to the local ssh forward to orch-1
      // (ssh -N -L 127.0.0.1:6012:127.0.0.1:6012 orch-1 -> the Caddy
      // sidecar -> the v0.17.2 node's public RPC on :6002).
      "/bitnames-rpc": {
        target: "http://127.0.0.1:6012",
        changeOrigin: false,
        rewrite: (path) => path.replace(/^\/bitnames-rpc/, ""),
      },
    },
  },

  build: {
    outDir: "dist",
    sourcemap: true,
  },

  test: {
    environment: "happy-dom",
    globals: true,
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      reportsDirectory: "coverage",
      include: ["src/**/*.{ts,vue}"],
      exclude: ["src/main.ts", "src/vite-env.d.ts", "src/style.css"],
    },
  },
});
