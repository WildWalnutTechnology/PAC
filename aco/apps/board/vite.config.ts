import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  base: "./",
  plugins: [react()],
  resolve: {
    dedupe: ["react", "react-dom", "fflate"],
    alias: {
      "@drawnix/drawnix": fileURLToPath(new URL("./vendor/drawnix/src/index.ts", import.meta.url)),
      "@plait-board/react-board": fileURLToPath(new URL("./vendor/react-board/src/index.ts", import.meta.url)),
      "@plait-board/react-text": fileURLToPath(new URL("./vendor/react-text/src/index.ts", import.meta.url)),
    },
  },
  build: { outDir: "dist" },
  server: {
    port: 5181,
    proxy: {
      "/api": "http://127.0.0.1:38916",
      "/mcp": "http://127.0.0.1:38916",
    },
  },
});
