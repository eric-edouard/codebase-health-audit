import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import preact from "@preact/preset-vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const rootDir = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: rootDir,
  plugins: [preact(), tailwindcss()],
  build: {
    outDir: resolve(rootDir, "dist"),
    emptyOutDir: false,
  },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:4173",
    },
  },
});
