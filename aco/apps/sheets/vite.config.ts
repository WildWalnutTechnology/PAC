import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "./",
  plugins: [react()],
  build: {
    outDir: "dist",
    chunkSizeWarningLimit: 1200,
    modulePreload: {
      // WebKit 会沿用失败的 modulepreload。编辑器由 import() 直接请求，样式仍由 Vite 加载。
      resolveDependencies(file, deps, { hostType }) {
        return hostType === "js" && /(?:^|\/)Editor-.*\.js$/.test(file) ? deps.filter((dep) => dep !== file) : deps;
      },
    },
  },
  server: {
    port: 5181,
    proxy: {
      "/api": "http://127.0.0.1:3822",
      "/mcp": "http://127.0.0.1:3822",
    },
  },
});
