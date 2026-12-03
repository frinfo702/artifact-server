import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Separate build: one self-contained IIFE (React + Agentation) that the
// usercontent host injects into artifact pages in review mode.
export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    emptyOutDir: false,
    lib: {
      entry: "src/annotate.tsx",
      formats: ["iife"],
      name: "ArtifactAnnotate",
      fileName: () => "_annotate.js",
    },
  },
});
