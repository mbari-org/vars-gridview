/// <reference types="vitest/config" />
import { fileURLToPath, URL } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

// The Python package serves the built app from server/static.
const outDir = fileURLToPath(
  new URL("../src/vars_gridview/server/static", import.meta.url),
);

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    proxy: { "/api": "http://127.0.0.1:8000" },
  },
  build: { outDir, emptyOutDir: true },
  test: { environment: "jsdom" },
});
