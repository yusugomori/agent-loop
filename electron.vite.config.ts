import { resolve } from "node:path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";

export default defineConfig({
  main: {
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: resolve(__dirname, "src/electron/main.ts"),
        output: {
          entryFileNames: "main.js",
          inlineDynamicImports: true
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: resolve(__dirname, "src/electron/preload.ts"),
        output: {
          entryFileNames: "preload.cjs",
          format: "cjs"
        }
      }
    }
  },
  renderer: {
    root: resolve(__dirname, "src/electron/renderer"),
    build: {
      rollupOptions: {
        input: resolve(__dirname, "src/electron/renderer/index.html")
      }
    }
  }
});
