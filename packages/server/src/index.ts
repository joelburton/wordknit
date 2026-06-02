/**
 * Connections server entrypoint.
 *
 *   1. Open SQLite + run pending migrations (eager so a bad migration
 *      fails boot, not first request).
 *   2. Boot Fastify, register cookie + websocket plugins.
 *   3. Mount /api routes (just /api/health for Phase 0).
 *   4. In production, serve the built client static files with an SPA
 *      fallback so deep links resolve to index.html.
 */

import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import staticPlugin from "@fastify/static";
import websocket from "@fastify/websocket";
import { registerAuthMiddleware, registerAuthRoutes } from "./authRoutes.js";
import { getDb } from "./db.js";
import { registerHttpRoutes } from "./http.js";
import { BoardStore } from "./store.js";
import { registerWsRoutes } from "./ws.js";

const app = Fastify({ logger: true });

const db = getDb();
app.log.info(
  { schemaVersion: (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version },
  "sqlite ready",
);

await app.register(cookie);
// Session middleware: resolves req.user on every request. Registered
// before route handlers so they can read it.
registerAuthMiddleware(app, db);
await app.register(websocket);

const store = new BoardStore(db);
registerAuthRoutes(app, db);
registerHttpRoutes(app, { db, store });
registerWsRoutes(app, { db, store });

// Drain dirty cached boards on graceful shutdown.
const onShutdown = (signal: string) => {
  app.log.info({ signal }, "shutdown: flushing boards");
  store.flushAll();
  void app.close().then(() => process.exit(0));
};
process.on("SIGTERM", () => onShutdown("SIGTERM"));
process.on("SIGINT", () => onShutdown("SIGINT"));

const here = dirname(fileURLToPath(import.meta.url));
const isProd = process.env.NODE_ENV === "production";
const clientDist = process.env.CLIENT_DIST ?? resolve(here, "..", "..", "client", "dist");
if (isProd) {
  if (!existsSync(clientDist)) {
    app.log.error({ clientDist }, "CLIENT_DIST does not exist; run `npm run build` first");
    process.exit(1);
  }
  await app.register(staticPlugin, { root: clientDist });
  app.setNotFoundHandler((req, reply) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return reply.code(404).send({ error: "not found" });
    }
    if (req.url.startsWith("/api/") || req.url.startsWith("/ws/")) {
      return reply.code(404).send({ error: "not found" });
    }
    return reply.sendFile("index.html");
  });
  app.log.info({ clientDist }, "serving client static files");
}

const port = Number(process.env.PORT ?? 3001);
const host = process.env.HOST ?? "127.0.0.1";
app.listen({ port, host }).catch((err: unknown) => {
  if (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "EADDRINUSE"
  ) {
    const RED = "\x1b[31m";
    const BOLD = "\x1b[1m";
    const RESET = "\x1b[0m";
    process.stderr.write(
      `\n${RED}${BOLD}` +
        `══════════════════════════════════════════════════════════\n` +
        `  ERROR: Port ${port} is already in use.\n` +
        `  Another dev server is probably still running.\n` +
        `\n` +
        `  Find it:  lsof -iTCP:${port} -sTCP:LISTEN\n` +
        `  Kill it:  kill <pid>\n` +
        `══════════════════════════════════════════════════════════\n` +
        `${RESET}\n`,
    );
  } else {
    app.log.error(err);
  }
  process.exit(1);
});
