// SKYLINE TITANS dedicated game server: Colyseus over WebSockets plus a small
// HTTP API (health, public room browser, room-code lookup, player profile and
// the Hero Vault shop). In production it also serves the built client.
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { Server, matchMaker } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { NET, type PublicRoomInfo } from "@st/shared";
import { ProfileStore, getProfiles } from "./profiles";
import { TitanRoom, type RoomMetadata } from "./rooms/TitanRoom";

const port = Number(process.env.PORT) || NET.DEFAULT_PORT;
const host = process.env.HOST || "0.0.0.0";
const here = path.dirname(fileURLToPath(import.meta.url));
const clientDist = process.env.CLIENT_DIST || [path.resolve(here, "../../client/dist"), path.resolve(here, "../client/dist")].find((p) => existsSync(p));
const profiles = getProfiles();

function cors(_req: express.Request, res: express.Response, next: express.NextFunction) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  next();
}

const server = new Server({
  transport: new WebSocketTransport({ pingInterval: 4000, pingMaxRetries: 3 }),
  gracefullyShutdown: true,
  express: (app) => {
    app.use("/api", cors);
    app.options("/api/{*any}", (_req, res) => {
      res.sendStatus(204);
    });
    app.use("/api", express.json({ limit: "4kb" }));

    app.get("/api/health", (_req, res) => {
      res.json({ ok: true, name: "skyline-titans", uptime: Math.round(process.uptime()) });
    });

    // Public room browser: only listed, non-private rooms.
    app.get("/api/rooms", async (_req, res) => {
      try {
        const rooms = await matchMaker.query({ name: NET.ROOM_NAME });
        const list: PublicRoomInfo[] = rooms
          .filter((r) => !r.private)
          .map((r) => {
            const m = (r.metadata ?? {}) as Partial<RoomMetadata>;
            return { roomId: r.roomId, clients: r.clients, maxClients: r.maxClients, mode: m.mode ?? "freeroam", difficulty: m.difficulty ?? "medium", host: m.host ?? "" };
          })
          .sort((a, b) => b.clients - a.clients);
        res.json(list);
      } catch (err) {
        res.status(500).json({ error: String(err) });
      }
    });

    app.get("/api/rooms/:code", async (req, res) => {
      const code = String(req.params.code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
      const rooms = code ? await matchMaker.query({ name: NET.ROOM_NAME, roomId: code }) : [];
      const r = rooms[0];
      if (!r) {
        res.status(404).json({ error: "Room not found" });
        return;
      }
      const m = (r.metadata ?? {}) as Partial<RoomMetadata>;
      res.json({ roomId: r.roomId, clients: r.clients, maxClients: r.maxClients, full: r.clients >= r.maxClients, mode: m.mode, difficulty: m.difficulty });
    });

    // Player profile: created on first visit with the starting credits and starter heroes.
    app.post("/api/profile", (req, res) => {
      const { token, name } = (req.body ?? {}) as { token?: unknown; name?: unknown };
      if (!ProfileStore.validToken(token)) {
        res.status(400).json({ error: "Invalid token" });
        return;
      }
      res.json(profiles.view(profiles.ensure(token, name)));
    });

    // Hero Vault purchase, paid with credits earned in matches.
    app.post("/api/buy", (req, res) => {
      const { token, hero } = (req.body ?? {}) as { token?: unknown; hero?: unknown };
      if (!ProfileStore.validToken(token)) {
        res.status(400).json({ error: "Invalid token" });
        return;
      }
      const r = profiles.buy(token, hero);
      if (!r.ok) {
        res.status(400).json({ error: r.error });
        return;
      }
      res.json(profiles.view(r.profile));
    });

    if (clientDist) {
      app.use(express.static(clientDist, { index: "index.html", maxAge: "1h" }));
      app.get("/{*any}", (req, res, next) => {
        if (req.path.startsWith("/api") || req.path.startsWith("/matchmake")) return next();
        res.sendFile(path.join(clientDist, "index.html"));
      });
    }
  },
});

// Public quick play groups players by mode and difficulty.
server.define(NET.ROOM_NAME, TitanRoom).filterBy(["mode", "difficulty"]);

await server.listen(port, host);
console.log(`[titans] game server listening on ws://${host}:${port}`);
if (clientDist) console.log(`[titans] serving client from ${clientDist}`);
else console.log("[titans] client build not found — run `npm run build:titans` to serve the game from this server");

for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => profiles.flush());
