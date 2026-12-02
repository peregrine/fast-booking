import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// Name shown on the booking page when OWNER_NAME is not set.
const DEFAULT_OWNER_NAME = "me";

export default defineConfig(({ mode }) => {
  // Empty prefix loads unprefixed vars (OWNER_NAME is also used by the backend).
  const env = loadEnv(mode, process.cwd(), "");
  const ownerName = env.OWNER_NAME?.trim() || DEFAULT_OWNER_NAME;

  return {
    plugins: [
      react(),
      {
        name: "html-owner-name",
        transformIndexHtml(html) {
          return html.replace(/%OWNER_NAME%/g, ownerName);
        },
      },
    ],
    define: {
      __OWNER_NAME__: JSON.stringify(ownerName),
    },
    server: {
      // When running the Vite dev server directly (port 5173), forward API calls to the
      // Netlify functions served by `netlify dev` on 8888.
      proxy: {
        "/api": "http://localhost:8888",
      },
    },
  };
});
