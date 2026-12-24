import { Hono } from "hono";
import { createApp } from "./create-app.js";
import { ConfigError, loadConfig } from "./config.js";

/**
 * Vercel entry point: Vercel detects the default-exported Hono app and serves
 * it from a single Node.js function.
 */
function build(): Hono {
  try {
    return createApp({ config: loadConfig() });
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    // Keep the deployment up and say exactly what is missing instead of crashing.
    console.error(err.message);
    const app = new Hono();
    app.all("*", (c) => c.json({ error: "server_misconfigured", error_description: err.message }, 500));
    return app;
  }
}

const app = build();
export default app;
