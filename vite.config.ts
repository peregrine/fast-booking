import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    // When running the Vite dev server directly (port 5173), forward API calls to the
    // Netlify functions served by `netlify dev` on 8888.
    proxy: {
      "/api": "http://localhost:8888",
    },
  },
});
