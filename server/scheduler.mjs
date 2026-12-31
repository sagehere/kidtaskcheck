import { logSystemError } from "./api/utils.js";
import { schedulerTick } from "./scheduler-tick.mjs";
import { createRuntimeEnv } from "./runtime-env.mjs";

const intervalMs = Number(process.env.SCHEDULER_INTERVAL_MS || 30 * 60 * 1000);
const env = createRuntimeEnv();
let running = false;

async function tick() {
  if (running) return;
  running = true;
  try {
    const result = await schedulerTick(env);
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error("scheduled refresh failed:", error?.stack || error);
    await logSystemError(env, {
      source: "scheduler",
      message: error?.message || String(error || "scheduled refresh failed"),
      stack: error?.stack || "",
      status: 500
    });
  } finally {
    running = false;
  }
}

await tick();
const timer = setInterval(() => void tick(), intervalMs);

function shutdown(signal) {
  console.log(`scheduler received ${signal}, shutting down...`);
  clearInterval(timer);
  try { env.DB.close(); } catch {}
  process.exit(0);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
