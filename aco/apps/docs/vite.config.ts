import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  base: "./",
  plugins: [
    react(),
    {
      name: "docs-preload-editor",
      transformIndexHtml(_, { bundle, chunk: entry }) {
        // Fetch the editor and sync code alongside the home page, without joining a document.
        const files = new Set<string>();
        for (const chunk of Object.values(bundle ?? {})) {
          if (chunk.type !== "chunk" || !chunk.facadeModuleId?.match(/\/src\/client\/(editor|liveDoc)\.ts$/)) continue;
          files.add(chunk.fileName);
          // Only sync dependencies are needed for the first readable paragraphs.
          // Vite fetches the remaining editor dependencies once the list is visible.
          if (!chunk.facadeModuleId.endsWith("/liveDoc.ts")) continue;
          for (const file of chunk.imports) {
            if (file !== entry?.fileName && !entry?.imports.includes(file)) files.add(file);
          }
        }
        return Array.from(files, (file) => ({
          tag: "link",
          injectTo: "head" as const,
          attrs: { rel: "modulepreload", crossorigin: true, fetchpriority: "low", href: `./${file}` },
        }));
      },
    },
  ],
  resolve: {
    dedupe: ["react", "react-dom", "fflate"],
    alias: {
      "@drawnix/drawnix": fileURLToPath(new URL("./vendor/drawnix/src/index.ts", import.meta.url)),
      "@plait-board/react-board": fileURLToPath(new URL("./vendor/react-board/src/index.ts", import.meta.url)),
      "@plait-board/react-text": fileURLToPath(new URL("./vendor/react-text/src/index.ts", import.meta.url)),
    },
  },
  build: {
    outDir: "dist",
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "react", test: /\/node_modules\/(react|react-dom|scheduler)\// },
            { name: "highlight", test: /\/node_modules\/(lowlight|highlight\.js)\// },
            { name: "prosemirror", test: /\/node_modules\/prosemirror-[^/]+\// },
          ],
        },
      },
    },
  },
  server: {
    port: 5180,
    proxy: {
      "/api": "http://127.0.0.1:38915",
      "/mcp": "http://127.0.0.1:38915",
      "/collab": { target: "ws://127.0.0.1:38915", ws: true },
    },
  },
});
