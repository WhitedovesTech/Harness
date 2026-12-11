import * as Effect from "effect/Effect";
import { loadConfig } from "./config.ts";
import { isControlError } from "./errors.ts";
import { createControlServer } from "./http.ts";

const config = loadConfig(process.env);
const control = await createControlServer(config).catch((error: unknown) => {
  if (isControlError(error) && error.code === "unavailable") {
    throw new Error("Set ADMIN_EMAIL and ADMIN_PASSWORD to bootstrap the first admin.");
  }
  throw error;
});
try {
  await control.listen();
} catch (error) {
  await control.close();
  throw error;
}

Effect.runSync(
  Effect.logInfo(
    "Ocean Control listening at " +
      config.origin +
      " (bind " +
      config.host +
      ":" +
      config.port +
      ")",
  ),
);
const stop = () => {
  process.removeListener("SIGTERM", stop);
  process.removeListener("SIGINT", stop);
  void control.close().catch(() => {
    Effect.runSync(Effect.logError("Ocean Control could not close cleanly."));
    process.exitCode = 1;
  });
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
