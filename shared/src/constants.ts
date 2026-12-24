// Global tuning for SKYLINE TITANS. Hero- and mode-specific data lives in
// config/; everything here is shared by the client and the server.

export const NET = {
  ROOM_NAME: "titans_world",
  DEFAULT_PORT: 2600,
  SERVER_TICK_HZ: 30,
  PATCH_MS: 50,
  INPUT_HZ: 20,
  INTERP_DELAY_MS: 100,
  MAX_PLAYERS: 10,
  ROOM_CODE_LENGTH: 5,
} as const;

export const WORLD = {
  /** Playable area is [-HALF, HALF] on X and Z. */
  HALF: 1500,
  /** City core extent: streets and buildings inside [-CITY, CITY]. */
  CITY: 480,
  /** Distance between street centre lines. */
  BLOCK: 80,
  STREET: 18,
  SIDEWALK: 4,
  WATER_Y: -1.2,
  /** Highest reachable altitude (low orbit; the station deck is at 2400 m). */
  CEILING: 4200,
  /** Gravity starts thinning at GRAVITY_FADE_START and bottoms out at GRAVITY_FADE_END. */
  GRAVITY_FADE_START: 1000,
  GRAVITY_FADE_END: 2200,
  SPACE_GRAVITY: 0.15,
  /** Altitude where the sky turns black and the HUD calls it space. */
  SPACE_ALT: 1500,
  /** Fixed layout seed: every client and server builds the same city. */
  SEED: 20261221,
} as const;

export const PHYS = {
  GRAVITY: 26,
  STEP: 0.6,
  AIR_CONTROL: 0.35,
  GROUND_ACCEL: 70,
  FRICTION: 12,
  FLY_ACCEL: 55,
  FLY_DRAG: 2.2,
  SWING_RANGE: 95,
  SWING_PULL: 28,
  CLIMB_SPEED: 9,
  WATER_SPEED: 0.45,
  MAX_FALL: 90,
} as const;

export const COMBAT = {
  RESPAWN_TIME: 5,
  /** Seconds after the last hit in which an assist / KO credit still counts. */
  CREDIT_WINDOW: 10,
  ULT_MAX: 100,
  /** Ultimate charge per point of damage dealt. */
  ULT_PER_DAMAGE: 0.14,
  ULT_PER_SEC: 0.6,
  SPAWN_PROTECTION: 2.5,
  /** Server cast tolerance against client cooldown clocks (s). */
  CAST_TOLERANCE: 0.08,
} as const;

export const CREDITS = {
  START: 600,
  KO_PLAYER: 120,
  KO_BOT_HERO: 70,
  ASSIST: 40,
  WIN: 350,
  /** Per minute of play (any mode). */
  PER_MINUTE: 15,
  WAVE: 80,
} as const;
