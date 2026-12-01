/// <reference types="vite/client" />

// Owner's display name, injected at build time from the OWNER_NAME env var
// (defined in vite.config.ts). Defaults to "me" when OWNER_NAME is unset.
declare const __OWNER_NAME__: string;
