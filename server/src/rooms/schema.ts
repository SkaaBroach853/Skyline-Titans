// Synchronised SKYLINE TITANS room state. The client decodes it through
// schema reflection, so these definitions only live on the server.
import { schema, t, type SchemaType } from "@colyseus/schema";

export const HeroState = schema(
  {
    name: t.string(),
    hero: t.string(),
    team: t.int8().default(-1),
    bot: t.boolean(),
    level: t.uint16().default(1),
    x: t.float32(),
    y: t.float32(),
    z: t.float32(),
    vx: t.float32(),
    vy: t.float32(),
    vz: t.float32(),
    yaw: t.float32(),
    pitch: t.float32(),
    mode: t.string().default("ground"),
    ax: t.float32(),
    ay: t.float32(),
    az: t.float32(),
    hp: t.float32(),
    maxHp: t.float32(),
    alive: t.boolean().default(true),
    respawn: t.float32(),
    flags: t.uint16(),
    ult: t.float32(),
    kills: t.uint16(),
    deaths: t.uint16(),
    assists: t.uint16(),
    score: t.int32(),
    earned: t.int32(),
    epoch: t.uint32(),
    connected: t.boolean().default(true),
    vehicle: t.int16().default(-1),
  },
  "HeroState",
);
export type HeroState = SchemaType<typeof HeroState>;

export const MachineState = schema(
  {
    kind: t.string(),
    x: t.float32(),
    y: t.float32(),
    z: t.float32(),
    vx: t.float32(),
    vy: t.float32(),
    vz: t.float32(),
    yaw: t.float32(),
    hp: t.float32(),
    maxHp: t.float32(),
    flags: t.uint16(),
  },
  "MachineState",
);
export type MachineState = SchemaType<typeof MachineState>;

export const ProjState = schema(
  {
    key: t.string(),
    owner: t.string(),
    x: t.float32(),
    y: t.float32(),
    z: t.float32(),
    vx: t.float32(),
    vy: t.float32(),
    vz: t.float32(),
    r: t.float32(),
  },
  "ProjState",
);
export type ProjState = SchemaType<typeof ProjState>;

export const AreaState = schema(
  {
    key: t.string(),
    x: t.float32(),
    y: t.float32(),
    z: t.float32(),
    radius: t.float32(),
    left: t.float32(),
  },
  "AreaState",
);
export type AreaState = SchemaType<typeof AreaState>;

export const VehicleState = schema(
  {
    x: t.float32(),
    y: t.float32(),
    z: t.float32(),
    yaw: t.float32(),
    pitch: t.float32(),
    roll: t.float32(),
    speed: t.float32(),
    steer: t.float32(),
    hp: t.float32(),
    driver: t.string(),
    wrecked: t.boolean(),
    flipped: t.boolean(),
  },
  "VehicleState",
);
export type VehicleState = SchemaType<typeof VehicleState>;

/**
 * A pedestrian. Positions are decimetres in int16 (±3.2 km) and the heading is
 * 1/256 of a turn, so a crowd of ~60 costs very little bandwidth.
 */
export const CivState = schema(
  {
    x: t.int16(),
    y: t.int16(),
    z: t.int16(),
    yaw: t.uint8(),
    /** 0 walk, 1 run, 2 dead, 3 gone, 4 standing. */
    st: t.uint8(),
    kind: t.uint8(),
  },
  "CivState",
);
export type CivState = SchemaType<typeof CivState>;

export const MatchState = schema(
  {
    mode: t.string().default("freeroam"),
    difficulty: t.string().default("medium"),
    phase: t.string().default("playing"),
    elapsed: t.float32(),
    timeLeft: t.float32().default(-1),
    wave: t.uint16(),
    waves: t.uint16(),
    lives: t.int16().default(-1),
    intermission: t.float32(),
    team0: t.uint16(),
    team1: t.uint16(),
    koLimit: t.uint16(),
    endReason: t.string(),
    winner: t.string(),
    /** Seconds until the next match starts (after results). */
    restartIn: t.float32(),
    round: t.uint16(),
  },
  "MatchState",
);
export type MatchState = SchemaType<typeof MatchState>;

export const RoomState = schema(
  {
    code: t.string(),
    isPrivate: t.boolean(),
    hostId: t.string(),
    match: MatchState,
    heroes: t.map(HeroState),
    machines: t.map(MachineState),
    projs: t.map(ProjState),
    areas: t.map(AreaState),
    vehicles: t.map(VehicleState),
    civs: t.map(CivState),
    /** Damaged structures: root box id -> 0..99 damage %, 100 = collapsed. */
    structures: t.map("uint8"),
  },
  "RoomState",
);
export type RoomState = SchemaType<typeof RoomState>;
