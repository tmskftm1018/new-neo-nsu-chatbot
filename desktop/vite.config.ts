import { defineConfig } from "vite";

export default defineConfig({
  root: "src/renderer",
  base: "./",
  build: { outDir: "../../build/renderer", emptyOutDir: true, assetsInlineLimit: 0 },
});
