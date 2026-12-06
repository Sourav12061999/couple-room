import { bindings, defineConfig, exports } from "cf/config";

const workerName = process.env.COUPLE_WORKER_NAME ?? "couple-watch-room";

export default defineConfig({
  worker: {
    name: workerName,
    entrypoint: "./worker/index.ts",
    compatibilityDate: "2026-12-04",
    env: {
      APP_ENV: bindings.text("production"),
      TEST_MEDIA_ENABLED: bindings.text(process.env.COUPLE_TEST_MEDIA_ENABLED === "true" ? "true" : "false"),
      DB: bindings.d1({
        id: process.env.COUPLE_D1_DATABASE_ID ?? "00000000-0000-4000-8000-000000000000",
        name: "couple-accounts",
      }),
      ROOMS: bindings.durableObject({ worker: workerName, exportName: "WatchRoom" }),
      ASSETS: bindings.assets(),
      EMAIL: bindings.sendEmail(),
      EMAIL_FROM: bindings.secret(),
      OTP_SECRET: bindings.secret(),
      TURN_KEY_ID: bindings.secret(),
      TURN_API_TOKEN: bindings.secret(),
    },
    exports: {
      WatchRoom: exports.durableObject({ storage: "sqlite" }),
    },
    assets: {
      runWorkerFirst: ["/*", "!/media/LICENSE.txt"],
    },
    observability: {
      enabled: true,
      redactQueryString: true,
      traces: { enabled: true },
    },
  },
});
