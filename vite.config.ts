import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

// Render the same SVG components in Electron's main process. The sandboxed
// overlay only receives markup, just like the OpenCode floating window.
export default defineConfig({
  plugins: [solid({ ssr: true })],
  ssr: { noExternal: true, external: ["electron"] },
  build: {
    ssr: "src/main.ts",
    rollupOptions: { output: { format: "cjs", entryFileNames: "main.cjs" } },
  },
});
