import { cloudflare } from "@cloudflare/vite-plugin";
import { bindings } from "cf/config";
import { defineConfig } from "vite";

export default defineConfig(({ command, isPreview }) => ({
  plugins: [cloudflare({
    config: (config) => command === "serve" && !isPreview
      ? {
        ...config,
        worker: {
          ...config.worker,
          env: { ...config.worker.env, APP_ENV: bindings.text("local") },
        },
      }
      : config,
  })],
  server: {
    host: "127.0.0.1",
    port: 8787,
    strictPort: true,
  },
}));
