import { createHash } from "node:crypto";
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * F-08: production builds ship a Content-Security-Policy so a stray script cannot read the burner key from localStorage.
 * script-src is 'self' only; connect-src is limited to this site plus the RPC and faucet origins from the build env.
 * It is injected at build time only, because the Vite dev server needs inline scripts for hot reload.
 */
function csp(mode: string): Plugin {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const origin = (u: string | undefined, fallback: string) => new URL(u ?? fallback).origin;
  const rpc = origin(env.VITE_RPC_URL, "https://api.devnet.solana.com");
  const oracle = origin(env.VITE_ORACLE_RPC_URL, "https://api.devnet.solana.com");
  const faucet = origin(env.VITE_FAUCET_URL, "https://pm-amm-devnet.vercel.app");
  // web3.js derives the websocket endpoint from the RPC URL: same host and scheme, and the port + 1 when one is given
  // (a local validator serves its websocket on RPC port + 1). On devnet there is no explicit port, so it is just wss://host.
  const ws = (o: string) => {
    const u = new URL(o);
    u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
    if (u.port) u.port = String(Number(u.port) + 1);
    return u.origin;
  };
  const connect = [...new Set(["'self'", rpc, ws(rpc), oracle, ws(oracle), faucet])].join(" ");
  return {
    name: "autocall-csp",
    apply: "build",
    transformIndexHtml: (html) => {
      const hashes = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => {
        const d = createHash("sha256").update(m[1], "utf8").digest("base64");
        return `'sha256-${d}'`;
      });
      const policy = [
        "default-src 'none'",
        `script-src ${["'self'", ...hashes].join(" ")}`,
        `connect-src ${connect}`,
        "style-src 'self' 'unsafe-inline'", // React inline style attributes
        "img-src 'self' data:",
        "base-uri 'none'",
        "form-action 'none'",
      ].join("; ");
      return html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
    },
  };
}

// GitHub Pages project site lives at https://<user>.github.io/<repo>/
// Local dev and `vite preview` stay at `/`. CI sets PAGES_BASE=/autocall/
export default defineConfig(({ mode }) => ({
  base: process.env.PAGES_BASE || "/",
  plugins: [react(), csp(mode)],
  define: { "process.env": {} },
  optimizeDeps: { include: ["@anchor-lang/core", "@pm-amm/sdk", "buffer"] },
}));
