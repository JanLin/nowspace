import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const host = process.env.TAURI_DEV_HOST;
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8'));

// When this bundle was built, and from what. The version alone cannot tell
// two builds apart — a branch build and the deployment both say 0.8.15 — and
// "is the fix on my phone yet?" is a question about the BUILD, not the
// release. Settings shows both; the commit is what pins it exactly.
const buildTime = new Date().toISOString();
const buildCommit = (() => {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString().trim();
  } catch {
    // No git in the build image, or a tarball: the timestamp still identifies it.
    return '';
  }
})();

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      // The deployed assets advertise their version so a running app can
      // detect that the server was updated and offer a restart.
      name: "emit-version-json",
      generateBundle() {
        // built/commit ride along so a deployment can be identified without
        // opening it — `curl <host>/version.json` answers "which build is on
        // the mini?". Older apps read only `version` and ignore the rest.
        this.emitFile({
          type: "asset",
          fileName: "version.json",
          source: JSON.stringify({ version, built: buildTime, commit: buildCommit }),
        });
      },
    },
  ],
  // An extension ships a built bundle with react external, so its dist/
  // carries bare `react` and `react/jsx-runtime` imports. It is installed by
  // path and symlinked in, and Vite resolves through the symlink — so node
  // resolution walks up from the extension's own directory and never reaches
  // this app's node_modules. Without this the build fails outright, and the
  // obvious workaround (installing react beside the extension) is what gives
  // you two Reacts and hooks that throw. Resolve them from here instead.
  resolve: {
    dedupe: ["react", "react-dom"],
  },
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __BUILD_TIME__: JSON.stringify(buildTime),
    __BUILD_COMMIT__: JSON.stringify(buildCommit),
    // Tauri builds bake in the sidecar address; plain web builds stay
    // same-origin (the backend serves the SPA itself).
    __API_BASE__: JSON.stringify(process.env.TAURI_ENV_PLATFORM ? "http://localhost:8000" : ""),
    __IS_TAURI__: JSON.stringify(!!process.env.TAURI_ENV_PLATFORM),
  },
  // prevent vite from obscuring rust errors
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    proxy: {
      '/api': {
        // NOWSPACE_API_TARGET lets a staging instance proxy to a backend on
        // a different port (e.g. 8100) without touching this file
        target: process.env.NOWSPACE_API_TARGET || 'http://localhost:8000',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
})
