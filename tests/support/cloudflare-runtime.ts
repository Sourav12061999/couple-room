import { createTestServer } from "@cloudflare/test-server";
import { bindings } from "cf/config";

export async function startCloudflareRuntime({ production = false } = {}) {
  // Never reach the real title catalog from a test, whatever is in .dev.vars.
  process.env.STREAMING_API_KEY = "";
  const server = createTestServer({
    workers: [{
      projectDir: new URL("../../", import.meta.url),
      envOverrides: {
        DB: bindings.d1(),
        OTP_SECRET: bindings.text("test-suite-otp-secret"),
        EMAIL_FROM: bindings.text(""),
        TURN_KEY_ID: bindings.text(""),
        TURN_API_TOKEN: bindings.text(""),
        ...(!production && { APP_ENV: bindings.text("local") }),
      },
    }],
  });
  try {
    await server.listen();
    await server.getWorker("couple-watch-room").applyD1Migrations("DB");
    return { dispatchFetch: server.fetch.bind(server), dispose: () => server.close() };
  } catch (error) {
    await server.close();
    throw error;
  }
}
