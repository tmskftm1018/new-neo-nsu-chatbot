import { copyFile, cp, mkdir } from "node:fs/promises";
import { build } from "esbuild";

await mkdir("build", { recursive: true });
await build({
  entryPoints: { "embedding-worker":"src/embedding-worker.ts", main: "src/main.ts", "local-server": "src/local-server.ts", "web-server": "src/web-server.ts", "pdf-worker": "src/pdf-worker.ts",
    "campus-ocr-worker": "src/campus-ocr-worker.ts", "hangul-worker": "src/hangul-worker.ts" },
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  outdir: "build",
  outExtension: { ".js": ".mjs" },
  packages: "external",
});
await copyFile("src/preload.cjs", "build/preload.cjs");
await mkdir("build/renderer/ocr", { recursive: true });
for (const [source, name] of [
  ["tesseract.js/dist/worker.min.js", "worker.js"],
  ["tesseract.js/dist/worker.min.js.LICENSE.txt", "worker.LICENSE.txt"],
  ["tesseract.js-core/tesseract-core-lstm.wasm.js", "tesseract-core-lstm.wasm.js"],
  ["tesseract.js-core/tesseract-core-lstm.wasm", "tesseract-core-lstm.wasm"],
  ["tesseract.js-core/LICENSE", "core.LICENSE.txt"],
  ["@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz", "eng.traineddata.gz"],
  ["@tesseract.js-data/kor/4.0.0_best_int/kor.traineddata.gz", "kor.traineddata.gz"],
]) {
  await copyFile(`node_modules/${source}`, `build/renderer/ocr/${name}`);
}
await mkdir("build/renderer/pdf-assets", { recursive: true });
for (const name of ["cmaps", "standard_fonts", "wasm", "LICENSE"]) {
  await cp(`node_modules/pdfjs-dist/${name}`, `build/renderer/pdf-assets/${name}`, { recursive: true });
}
