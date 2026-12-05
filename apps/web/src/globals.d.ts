// Release version of the workspace, injected by Vite (see `define` in
// vite.config.ts) from the workspace-root package.json — the same manifest the
// API's /api/health payload reads. Declared for browser modules that cannot read
// the manifest at runtime; today that is the MSW health handler behind mock mode.
declare const __APP_VERSION__: string;
