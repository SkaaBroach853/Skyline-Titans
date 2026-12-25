<p align="center"><img src="assets/skyline-titans-logo.svg" alt="Skyline Titans" width="820"></p>

# SKYLINE TITANS

A third-person, open-world superhero brawler that runs in the browser. Pick one of 13 original
heroes and fight other players and AI across a full 3D city: skyscrapers you can climb,
rooftops, a central park, a lake with an island fort and a suspension bridge, and above it all
an orbital station you can reach by flying into space or riding a launch pad. Buildings crack and
collapse under fire, and every parked car can be driven.

The dedicated server runs every fight and pays out **credits**, which you spend in the Hero Vault
to unlock more heroes. There are four difficulties and four modes.

SKYLINE TITANS is a standalone project with its own shared, server and client packages. It uses
its own ports (2600 and 5180), so it can run alongside other games on the same machine.

**Stack:** TypeScript · React 19 + Three.js r187 + Vite 8 (client) · Node.js + Colyseus 0.18
WebSockets (server) · `@st/shared`, a simulation package used by both.

---

## Quick start

You need Node.js 20 or newer. From the repository folder:

```bash
npm install            # once
npm run dev            # game server (:2600) + client (:5180)
```

Open **http://localhost:5180**. Press **Ctrl + C** in that terminal to stop both.

To run the production build on a single port:

```bash
npm run build
npm run start          # → http://localhost:2600
```

---

## How to play

| Key | Action |
| --- | --- |
| WASD | Move (relative to the camera) |
| Mouse | Look and aim |
| Space | Jump and double jump. Hold it in the air to swing (Weaver) or glide (Nullfield); hold it on the ground to charge a super leap (Goliath) |
| Shift | Sprint, or a supersonic boost while flying (pressure rings, and a sonic boom past ~95 m/s) |
| F / Ctrl | Toggle flight / descend (Aegis, Blaze, Tempest, Solara) |
| Left mouse | Primary attack (hold to auto-fire) |
| Right mouse / R | Secondary ability |
| E | Skill (movement or utility) |
| Q | Ultimate. It charges as you deal damage, and slowly over time |
| X / Middle mouse | Power ability, for heroes that have one (Aegis: Twin Lasers) |
| G | Get in or out of the nearest car |
| Driving | W/S throttle and reverse · A/D steer · Space handbrake · Shift nitro |
| Tab | Scoreboard |
| H | Switch hero or buy one mid-match |
| T / Enter | Chat |
| M | Zoom the minimap |
| Esc | Pause and settings |

Goliath, Weaver, Phantom and Blur climb walls: run into a building and keep going. Every
building, rooftop, the Apex Tower, the bridge and the island fort are solid.

### Space, cars and destruction

- **Space.** Gravity fades from 1000 m and is down to 15% above 2200 m, so fliers can climb all
  the way up (the ceiling is 4200 m). Above 1500 m the sky turns to stars, with satellites and
  starships in orbit. The orbital station floats at 2400 m above the park.
- **Launch pads.** Step on the glowing pads in the park or on the Apex Tower roof to ride up to
  the station; flyers can simply hover low over a pad, no need to land. The return pad on the
  station deck brings you back to the park.
- **Cars.** All ~280 parked cars are drivable (G). They have suspension, drifting, nitro and
  damage. Ram heroes and machines, and a car that takes too much damage explodes. Wrecks come
  back after 40 seconds.
- **Traffic.** 32 cars drive the streets of the city, Northgate and the Foundry on their own (the
  district streets join the city's grid, so cars drive in and out): they keep to the right-hand lane, turn at
  intersections, stop at red lights and brake for cars and people in front of them. Crash into
  them, blow them up or pull out the driver and take the car (G, from up to 7 m away). Cars are
  solid to each other: your car bounces off the ones you hit.
- **Traffic lights.** The server runs the lights from the match clock, and every player's lamps
  use the same clock, so everyone sees the colours the cars obey. Cars stop at the line on red (and
  on amber if they can stop in time) and queue behind each other.
- **Pedestrians.** People walk the sidewalks and cross at corners. Fights and explosions make
  them run. They can be hurt and killed by any attack or a speeding car; new people show up later
  out of sight.
- **The wider world.** The map is 3 km across. Around the city: the snowy Frostpeak mountains,
  Silver Falls pouring into a river canyon, pine hills and Mirror Lake in the west, the Downs wind
  farm in the south, and Sunset Beach with the Beacon Point lighthouse on the east coast. Three
  highways lead out of the city.
- **Districts.** Five built-up areas outside the core, all with solid, destructible buildings:
  Northgate (towers and an arena), the Foundry industrial zone, Sunset Port (a container ship,
  gantry cranes and a container yard), Pinewood Heights (a suburb of houses) and Coast Airfield
  (runway, terminal, hangars and airliners).
- **Sky and space.** 3D cumulus clouds drift over the map and cast moving shadows. Fly into one
  and the view whites out; fly through fast and you punch a tunnel that slowly fills back in. In
  orbit: gold-foil relay satellites, a survey telescope, a power truss whose solar arrays track
  the sun, a tumbling spent stage, and starships with flashing thrusters.
- **Water.** Lakes and the bay mirror the city (planar reflection, Medium and High). The sea gets
  whitecaps where the waves fold, and sunlight caustics ripple over the shallow bed. Cars float and
  bob; a car that fills with water sinks instead of exploding.
- **Rendering.** ACES filmic tone mapping, a real sun disc with a blue sky around it, bloom only
  on things that glow, ambient occlusion and soft shadows (Medium and High), and a rim light that
  outlines heroes, machines and cars. Low quality keeps none of the extra passes.
- **City detail.** Traffic signals that cycle red, amber and green, stop signs, street-name signs,
  sidewalk trees, benches, hydrants and bus shelters. Asphalt has patches, cracks, manholes and
  crosswalks. Building windows have depth, frames and sills, and rooftops have parapets,
  air-conditioning units, water tanks and antenna masts.
- **Explosions.** A white flash, a shockwave that bends the view, a fireball rolling into black
  smoke, a dust ring, flying rock debris, embers and a smoke column that lingers. Wrecked cars keep
  burning. Thrusters kick up dust or spray when hovering low.
- **Destruction.** Buildings take damage from every attack that hits them. They scorch, crack and
  burn, and collapse into rubble when destroyed (the Apex Tower is indestructible). Collapsed
  buildings are rebuilt after 4 minutes, and damaged ones slowly repair when left alone. The
  server owns all of this, so every player sees the same city.

### Heroes

| Hero | Role | Mobility | Price | Abilities (LMB · RMB · E · **Q**) |
| --- | --- | --- | --- | --- |
| AEGIS | Assault | Flight · supersonic twin boosters | Free | Repulsor Blast · Shoulder Battery · Thruster Dash · **Core Beam** · X: Twin Lasers |
| GOLIATH | Bruiser | Charged super-leap · wall climb | Free | Haymaker · Thunder Clap · Meteor Leap · **Rampage** |
| WEAVER | Skirmisher | Line-swing · wall crawl · double jump | Free | Silk Strike · Silk Shot · Line Zip · **Silk Storm** |
| VOLT | Assault | Fast runner · double jump · blink | ◈ 1200 | Arc Bolt · Chain Lightning · Flash Step · **Thunderhead** |
| FROSTBITE | Controller | Ice slide · double jump | ◈ 1200 | Ice Shard · Frost Nova · Glacier Slide · **Absolute Zero** |
| BLAZE | Assault | Flight · afterburner | ◈ 1500 | Fireball · Flame Wave · Afterburner · **Supernova** |
| PHANTOM | Skirmisher | Shadow step · wall crawl · double jump | ◈ 1800 | Shadow Daggers · Umbral Strike · Shadow Step · **Eclipse** |
| TEMPEST | Controller | Flight · tailwind | ◈ 1500 | Gale Blade · Updraft · Tailwind · **Cyclone** |
| BLUR | Skirmisher | Super speed · wall run · double jump | ◈ 2000 | Rapid Jabs · Sonic Punch · Lightspeed Dash · **Overclock** |
| RANGER | Marksman | Grapple hook · double jump | ◈ 1000 | Energy Arrow · Scatter Volley · Grapple Hook · **Arrow Storm** |
| NULLFIELD | Controller | Gravity glide · levitate | ◈ 2500 | Graviton Orb · Singularity · Levitate · **Event Horizon** |
| SHARD | Tank | Crystal charge | ◈ 2200 | Crystal Spike · Prism Shield · Crystal Charge · **Diamond Storm** |
| SOLARA | Support | Flight | ◈ 3000 | Sunlance · Radiance · Solar Flare · **Dawnbreaker** |

Flight boost speed is doubled for every flier. Aegis has back-mounted shoulder pods that fold
up to fire six homing missiles, and wrist lasers for its extra power slot.

All heroes are original characters. Status effects include slow, freeze, snare, burn and stun.
Buffs include rampage, overclock, cloak and shield.

### Modes

- **Free Roam:** the city never closes. Rogue machines patrol the streets, a Warden mech appears
  every five minutes, and you can fight any player you meet.
- **Deathmatch:** every hero for themselves. First to 20 KOs, or the top score after 8 minutes.
- **Team Battle:** two squads. First team to 30 KOs, or the leader after 10 minutes.
- **Siege (co-op):** hold the city against 10 waves of machines, ending with Warden mechs. AI
  defenders fill empty slots, and the team shares a pool of respawns.

AI heroes fill every room, so you can play any mode alone. A new match starts automatically
14 seconds after the results screen.

### Difficulty

| | Enemy accuracy / reactions | Enemy HP × | Enemy damage × | Enemy count × | Credits × |
| --- | --- | --- | --- | --- | --- |
| Easy | slow, inaccurate | 0.7 | 0.55 | 0.6 | 0.75 |
| Medium | fair | 1.0 | 1.0 | 1.0 | 1.0 |
| Hard | accurate, aggressive | 1.35 | 1.3 | 1.4 | 1.4 |
| Extreme | relentless | 1.8 | 1.6 | 1.9 | 2.0 |

### Credits and unlocking heroes

New players start with ◈ 600 and the three free heroes. The server pays credits for:

- KOs: ◈ 120 for a player, ◈ 70 for an AI hero, ◈ 40 for an assist;
- machines: Hunter Drone ◈ 20, Riot Trooper ◈ 30, Crusher Bot ◈ 65, Warden Mech ◈ 450;
- Siege waves, ◈ 80 each;
- a match win, ◈ 350;
- time in the city, ◈ 15 per minute.

Every payout is multiplied by the difficulty. Spend credits in the **Hero Vault** or with **H**
during a match.

Profiles are stored on the server, keyed by a random token saved in your browser (`st-token`
in localStorage). Clearing site data starts a new profile.

---

## Multiplayer

- **Play → Private Room** creates a room with a 5-letter code. Friends enter the code in
  **Join by code**. You can also play in it alone with AI heroes.
- **Quick Play** joins a public room with the same mode and difficulty, or creates one.
- **Public Rooms** lists the open public rooms and refreshes every 5 seconds.
- Up to 10 players per room. AI heroes leave as players join.

**Server authority**
- The server simulates combat at 30 Hz: every hit, every point of damage, each KO and every
  credit.
- Clients predict their own movement with the same physics code the server runs. The server
  checks each position against the hero's speed and the city's geometry, and corrects any
  client that moves too far or walks through a wall.
- Purchases are checked against the server-side balance.

---

## Project layout

```
skyline-titans/
  shared/   @st/shared: hero/mode/difficulty config, city generator, collision world,
            movement physics, the full match simulation (combat, AI, machines, modes), protocol
  server/   @st/server: Colyseus room (TitanRoom), state schema, profile store, HTTP API
  client/   @st/client: React menus, Three.js engine, city renderer, procedural hero and
            machine models, effects, HUD, synthesized audio
  scripts/  dev.mjs (server + client together), browser-check.mjs (two-player browser test)
```

The city is generated deterministically from a fixed seed, so the server and every client
build the same buildings and collision geometry.

---

## Configuration

| Variable | Where | Default | Purpose |
| --- | --- | --- | --- |
| `PORT` | server | `2600` | HTTP + WebSocket port |
| `HOST` | server | `0.0.0.0` | Bind address |
| `TITANS_DATA` | server | `server/data/profiles.json` | Profile store file |
| `CLIENT_DIST` | server | `client/dist` | Built client to serve |
| `VITE_TITANS_SERVER` | client build | same origin | Game server URL, for split hosting |

You can also point a client at another server with `?server=https://host:port`.

---

## Deployment

**Single process:**

```bash
npm ci
npm run build
PORT=8080 npm run start
```

**Behind nginx (HTTPS):** pass WebSocket upgrades through:

```nginx
location / {
  proxy_pass http://127.0.0.1:8080;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
  proxy_read_timeout 3600s;
}
```

**Docker:** build from the repository folder. This was not built here, because Docker isn't
installed.

```bash
docker build -t skyline-titans .
docker run -p 8080:2600 -v titans-data:/data skyline-titans
```

**Split hosting:** build the client with
`VITE_TITANS_SERVER=https://your-server npm run build -w client`, host
`client/dist` anywhere, and run the server separately.

Rooms live in memory, so run **one server instance**. Profiles are written to a JSON file;
keep it on a persistent volume.

---

## Testing

```bash
npm run typecheck   # all three packages
npm run test        # simulation tests + server room tests
```

The tests cover:

- the city generator;
- movement physics, including jumping, flying, climbing and the super leap;
- the network protocol;
- combat, KO credits and respawning;
- the anti-cheat checks;
- complete AI deathmatch and siege matches;
- the team KO limit;
- the private-room join flow and quick-play grouping.
