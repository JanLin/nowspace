/// <reference types="vite/client" />

// Injected at build time by vite.config.ts from package.json — the single
// source of truth for the app version (tauri.conf.json reads it too).
declare const __APP_VERSION__: string;
// ISO timestamp of the build, and the commit it was built from ("" when git
// is not available). Together they say which bundle you are actually running.
declare const __BUILD_TIME__: string;
declare const __BUILD_COMMIT__: string;
declare const __API_BASE__: string;
declare const __IS_TAURI__: boolean;
