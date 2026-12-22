// The SKYLINE TITANS roster: thirteen original heroes. Each hero is pure
// data - stats, movement traits and four abilities - executed by the shared
// simulation (server) and mirrored by the client for prediction and effects.

export type HeroId =
  | "aegis"
  | "goliath"
  | "weaver"
  | "volt"
  | "frostbite"
  | "blaze"
  | "phantom"
  | "tempest"
  | "blur"
  | "ranger"
  | "nullfield"
  | "shard"
  | "solara";

/** The four ability slots every hero has. */
export type CoreSlot = "primary" | "secondary" | "skill" | "ultimate";
/** Plus the optional fifth "power" slot (X / middle mouse) some heroes carry. */
export type Slot = CoreSlot | "power";
export const SLOTS: readonly CoreSlot[] = ["primary", "secondary", "skill", "ultimate"];
export const ALL_SLOTS: readonly Slot[] = ["primary", "secondary", "skill", "ultimate", "power"];

export type StatusKind = "slow" | "freeze" | "snare" | "burn" | "stun";
export interface StatusApply {
  kind: StatusKind;
  time: number;
  /** slow: fraction of speed removed; burn: damage per second. */
  power?: number;
}

export type BuffKind = "rampage" | "overclock" | "cloak" | "shield";

export type AbilityKind =
  | "projectile"
  | "hitscan"
  | "melee"
  | "cone"
  | "aoe"
  | "dash"
  | "blink"
  | "grapple"
  | "leap"
  | "buff"
  | "heal"
  | "beam"
  | "burst"
  | "levitate";

export interface Ability {
  name: string;
  kind: AbilityKind;
  /** Seconds. Ultimates use charge instead (COMBAT.ULT_MAX). */
  cooldown: number;
  desc: string;
  damage?: number;
  range?: number;
  /** Area radius (aoe / explosion / cone length). */
  radius?: number;
  /** Projectile speed (m/s). */
  speed?: number;
  gravity?: number;
  count?: number;
  /** Spread between projectiles (degrees). */
  spread?: number;
  /** Homing turn rate (rad/s). */
  homing?: number;
  projRadius?: number;
  knock?: number;
  knockUp?: number;
  status?: StatusApply;
  /** Hitscan chain jumps. */
  chain?: number;
  /** Where an area ability is centred. */
  at?: "self" | "target";
  /** Lingering area / channel duration (s). */
  duration?: number;
  /** Pull strength toward the area centre (m/s). */
  pull?: number;
  /** Melee / cone arc (degrees). */
  arc?: number;
  /** Dash / blink / grapple / leap distance or impulse. */
  distance?: number;
  /** Damage dealt along a dash path. */
  pathDamage?: number;
  buff?: BuffKind;
  heal?: number;
}

export interface HeroConfig {
  id: HeroId;
  name: string;
  title: string;
  role: "Assault" | "Bruiser" | "Skirmisher" | "Controller" | "Support" | "Tank" | "Marksman";
  desc: string;
  /** Credits; 0 = free starter hero. */
  price: number;
  color: string;
  accent: string;
  glow: string;
  hp: number;
  radius: number;
  height: number;
  run: number;
  sprint: number;
  jump: number;
  doubleJump: boolean;
  /** Free flight (toggle). */
  fly?: { speed: number; boost: number };
  climb: boolean;
  swing: boolean;
  glide: boolean;
  /** Hold jump to charge a super leap. */
  chargeJump: boolean;
  /** Knockback resistance (1 = normal). */
  mass: number;
  /** Movement summary for menus. */
  mobility: string;
  abilities: Record<CoreSlot, Ability> & { power?: Ability };
}

/** The hero's ability in a slot (undefined for an empty power slot). */
export function abilityOf(h: HeroConfig, slot: Slot): Ability | undefined {
  return h.abilities[slot];
}

/** Slots this hero can use, in HUD order. */
export function heroSlots(h: HeroConfig): Slot[] {
  return h.abilities.power ? [...SLOTS, "power"] : [...SLOTS];
}

const H = (c: HeroConfig) => c;

export const HEROES: Record<HeroId, HeroConfig> = {
  aegis: H({
    id: "aegis",
    name: "AEGIS",
    title: "The Armored Sentinel",
    role: "Assault",
    desc: "An inventor sealed in a flying combat suit. Breaks the sound barrier on twin boosters and hammers targets with repulsors, back-mounted missiles and wrist lasers.",
    price: 0,
    color: "#3b4656",
    accent: "#c9d3df",
    glow: "#55e6ff",
    hp: 360,
    radius: 0.45,
    height: 1.95,
    run: 10,
    sprint: 15,
    jump: 13,
    doubleJump: false,
    fly: { speed: 40, boost: 124 },
    climb: false,
    swing: false,
    glide: false,
    chargeJump: false,
    mass: 1.2,
    mobility: "Flight · supersonic twin boosters",
    abilities: {
      primary: { name: "Repulsor Blast", kind: "projectile", cooldown: 0.24, damage: 26, speed: 170, projRadius: 0.4, knock: 4, range: 240, desc: "Rapid palm-mounted energy bolts." },
      secondary: { name: "Shoulder Battery", kind: "projectile", cooldown: 6, damage: 18, speed: 78, count: 6, spread: 12, homing: 3.6, radius: 4, knock: 7, range: 280, desc: "Launch pods fold up out of the back and fire six homing missiles." },
      skill: { name: "Thruster Dash", kind: "dash", cooldown: 4.5, distance: 60, desc: "A burst of thrust in the aim direction." },
      ultimate: { name: "Core Beam", kind: "beam", cooldown: 0, damage: 230, range: 170, duration: 2.4, desc: "Channel a devastating chest-core beam (damage per second)." },
      power: { name: "Twin Lasers", kind: "beam", cooldown: 9, damage: 85, range: 150, duration: 1.6, desc: "Wrist emitters sweep two cutting lasers along the aim line (damage per second). Press X or the middle mouse button." },
    },
  }),
  goliath: H({
    id: "goliath",
    name: "GOLIATH",
    title: "The Living Avalanche",
    role: "Bruiser",
    desc: "A scientist turned into a towering colossus of stone-hard muscle. Leaps across blocks and flattens anything that stands still.",
    price: 0,
    color: "#6d6a7d",
    accent: "#3a3348",
    glow: "#ffb347",
    hp: 680,
    radius: 0.85,
    height: 3.3,
    run: 11,
    sprint: 16,
    jump: 17,
    doubleJump: false,
    climb: true,
    swing: false,
    glide: false,
    chargeJump: true,
    mass: 2.6,
    mobility: "Charged super-leap · wall climb",
    abilities: {
      primary: { name: "Haymaker", kind: "melee", cooldown: 0.7, damage: 58, range: 4.8, arc: 80, knock: 20, knockUp: 6, desc: "Earth-shaking punches." },
      secondary: { name: "Thunder Clap", kind: "cone", cooldown: 6, damage: 42, radius: 15, arc: 70, knock: 26, knockUp: 8, desc: "A clap that blasts a shockwave forward." },
      skill: { name: "Meteor Leap", kind: "leap", cooldown: 9, distance: 75, damage: 75, radius: 9, knock: 24, knockUp: 10, desc: "Leap to the aim point and crater the landing zone." },
      ultimate: { name: "Rampage", kind: "buff", cooldown: 0, buff: "rampage", duration: 9, desc: "Grow larger: +60% damage, -50% damage taken, +30% speed." },
    },
  }),
  weaver: H({
    id: "weaver",
    name: "WEAVER",
    title: "The Silk Phantom",
    role: "Skirmisher",
    desc: "An acrobat who spins energy-silk lines between skyscrapers, crawls up walls and ties up opponents.",
    price: 0,
    color: "#1c7f86",
    accent: "#111418",
    glow: "#d7fbff",
    hp: 290,
    radius: 0.4,
    height: 1.8,
    run: 12,
    sprint: 18,
    jump: 15,
    doubleJump: true,
    climb: true,
    swing: true,
    glide: false,
    chargeJump: false,
    mass: 0.9,
    mobility: "Line-swing · wall crawl · double jump",
    abilities: {
      primary: { name: "Silk Strike", kind: "melee", cooldown: 0.38, damage: 30, range: 3.8, arc: 70, knock: 6, desc: "Fast acrobatic kicks and punches." },
      secondary: { name: "Silk Shot", kind: "projectile", cooldown: 4, damage: 14, speed: 95, projRadius: 0.5, range: 120, status: { kind: "snare", time: 1.6 }, desc: "Pins the target in place." },
      skill: { name: "Line Zip", kind: "grapple", cooldown: 3, distance: 85, desc: "Fire a line and yank yourself to the aim point." },
      ultimate: { name: "Silk Storm", kind: "aoe", cooldown: 0, at: "self", damage: 70, radius: 18, status: { kind: "snare", time: 3 }, desc: "Cocoon every enemy nearby." },
    },
  }),
  volt: H({
    id: "volt",
    name: "VOLT",
    title: "The Living Storm",
    role: "Assault",
    desc: "A lineworker who survived a superstorm and now channels it. Fast, flashy and lethal at mid range.",
    price: 1200,
    color: "#2a2f6b",
    accent: "#f5f06a",
    glow: "#8fd0ff",
    hp: 270,
    radius: 0.4,
    height: 1.82,
    run: 14,
    sprint: 22,
    jump: 15,
    doubleJump: true,
    climb: false,
    swing: false,
    glide: false,
    chargeJump: false,
    mass: 1,
    mobility: "Fast runner · double jump · blink",
    abilities: {
      primary: { name: "Arc Bolt", kind: "hitscan", cooldown: 0.3, damage: 18, range: 75, desc: "Instant lightning strike." },
      secondary: { name: "Chain Lightning", kind: "hitscan", cooldown: 5, damage: 42, range: 65, chain: 3, desc: "Arcs to up to three more enemies." },
      skill: { name: "Flash Step", kind: "blink", cooldown: 4, distance: 30, desc: "Teleport along your aim." },
      ultimate: { name: "Thunderhead", kind: "aoe", cooldown: 0, at: "target", damage: 210, radius: 16, duration: 3, range: 120, status: { kind: "stun", time: 0.4 }, desc: "Call down a storm cell at the aim point." },
    },
  }),
  frostbite: H({
    id: "frostbite",
    name: "FROSTBITE",
    title: "The Winter Warden",
    role: "Controller",
    desc: "A polar researcher bonded with an ancient glacier. Slows, freezes and shatters.",
    price: 1200,
    color: "#d9eef7",
    accent: "#3e7fb5",
    glow: "#9ff3ff",
    hp: 310,
    radius: 0.42,
    height: 1.85,
    run: 11,
    sprint: 17,
    jump: 14,
    doubleJump: true,
    climb: false,
    swing: false,
    glide: false,
    chargeJump: false,
    mass: 1.1,
    mobility: "Ice slide · double jump",
    abilities: {
      primary: { name: "Ice Shard", kind: "projectile", cooldown: 0.35, damage: 21, speed: 115, projRadius: 0.35, range: 160, status: { kind: "slow", time: 1.6, power: 0.3 }, desc: "Chilling shards that slow." },
      secondary: { name: "Frost Nova", kind: "aoe", cooldown: 8, at: "self", damage: 30, radius: 11, status: { kind: "freeze", time: 1.6 }, desc: "Freeze everything around you." },
      skill: { name: "Glacier Slide", kind: "dash", cooldown: 5, distance: 38, desc: "Skate forward on a ribbon of ice." },
      ultimate: { name: "Absolute Zero", kind: "projectile", cooldown: 0, damage: 130, speed: 60, projRadius: 1.2, radius: 15, range: 200, status: { kind: "freeze", time: 3 }, desc: "A frozen comet that flash-freezes a district." },
    },
  }),
  blaze: H({
    id: "blaze",
    name: "BLAZE",
    title: "The Human Comet",
    role: "Assault",
    desc: "A stunt pilot wreathed in living flame. Flies fast and leaves fires burning behind.",
    price: 1500,
    color: "#3a1c14",
    accent: "#ff6a1f",
    glow: "#ffb347",
    hp: 280,
    radius: 0.42,
    height: 1.84,
    run: 11,
    sprint: 17,
    jump: 14,
    doubleJump: false,
    fly: { speed: 36, boost: 128 },
    climb: false,
    swing: false,
    glide: false,
    chargeJump: false,
    mass: 1,
    mobility: "Flight · afterburner",
    abilities: {
      primary: { name: "Fireball", kind: "projectile", cooldown: 0.5, damage: 26, speed: 90, projRadius: 0.5, radius: 2.8, knock: 5, range: 180, status: { kind: "burn", time: 2, power: 8 }, desc: "Explosive fireballs that ignite." },
      secondary: { name: "Flame Wave", kind: "cone", cooldown: 5, damage: 36, radius: 13, arc: 60, knock: 10, status: { kind: "burn", time: 3, power: 9 }, desc: "A sweeping wall of fire." },
      skill: { name: "Afterburner", kind: "dash", cooldown: 5, distance: 44, desc: "Blast forward on a jet of flame." },
      ultimate: { name: "Supernova", kind: "aoe", cooldown: 0, at: "self", damage: 160, radius: 20, knock: 30, knockUp: 12, status: { kind: "burn", time: 3, power: 12 }, desc: "Detonate in a blinding fireball." },
    },
  }),
  phantom: H({
    id: "phantom",
    name: "PHANTOM",
    title: "The Shadow Between",
    role: "Skirmisher",
    desc: "A thief who stepped through a door that wasn't there. Teleports, vanishes and strikes from behind.",
    price: 1800,
    color: "#17121f",
    accent: "#6d3bd1",
    glow: "#b48cff",
    hp: 240,
    radius: 0.4,
    height: 1.8,
    run: 13,
    sprint: 19,
    jump: 15,
    doubleJump: true,
    climb: true,
    swing: false,
    glide: false,
    chargeJump: false,
    mass: 0.9,
    mobility: "Shadow step · wall crawl · double jump",
    abilities: {
      primary: { name: "Shadow Daggers", kind: "projectile", cooldown: 0.6, damage: 13, speed: 125, projRadius: 0.25, count: 3, spread: 4, range: 140, desc: "A fan of thrown shadow blades." },
      secondary: { name: "Umbral Strike", kind: "melee", cooldown: 3, damage: 75, range: 4.2, arc: 60, knock: 8, desc: "A heavy close-range slash." },
      skill: { name: "Shadow Step", kind: "blink", cooldown: 3.5, distance: 42, desc: "Teleport through the dark." },
      ultimate: { name: "Eclipse", kind: "buff", cooldown: 0, buff: "cloak", duration: 6, desc: "Become nearly invisible and deal +50% damage." },
    },
  }),
  tempest: H({
    id: "tempest",
    name: "TEMPEST",
    title: "Queen of the Gale",
    role: "Controller",
    desc: "A meteorologist who rides the jet stream. Flings enemies around the sky.",
    price: 1500,
    color: "#e7e2f0",
    accent: "#4fb39c",
    glow: "#b8fff0",
    hp: 260,
    radius: 0.4,
    height: 1.82,
    run: 11,
    sprint: 17,
    jump: 14,
    doubleJump: false,
    fly: { speed: 40, boost: 132 },
    climb: false,
    swing: false,
    glide: false,
    chargeJump: false,
    mass: 0.9,
    mobility: "Flight · tailwind",
    abilities: {
      primary: { name: "Gale Blade", kind: "projectile", cooldown: 0.35, damage: 18, speed: 125, projRadius: 0.45, knock: 7, range: 170, desc: "Cutting blades of wind that push." },
      secondary: { name: "Updraft", kind: "aoe", cooldown: 6, at: "self", damage: 16, radius: 10, knockUp: 26, desc: "Launch nearby enemies into the sky." },
      skill: { name: "Tailwind", kind: "dash", cooldown: 4, distance: 52, desc: "Ride a gust forward." },
      ultimate: { name: "Cyclone", kind: "aoe", cooldown: 0, at: "target", damage: 130, radius: 18, duration: 4, pull: 14, range: 130, desc: "A vortex that drags enemies in." },
    },
  }),
  blur: H({
    id: "blur",
    name: "BLUR",
    title: "The Cobalt Streak",
    role: "Skirmisher",
    desc: "A courier who outran a particle-accelerator blast. Runs up skyscrapers and hits a hundred times a second.",
    price: 2000,
    color: "#1d3fa8",
    accent: "#c6ff3d",
    glow: "#eaffb0",
    hp: 250,
    radius: 0.4,
    height: 1.8,
    run: 26,
    sprint: 44,
    jump: 16,
    doubleJump: true,
    climb: true,
    swing: false,
    glide: false,
    chargeJump: false,
    mass: 0.9,
    mobility: "Super speed · wall run · double jump",
    abilities: {
      primary: { name: "Rapid Jabs", kind: "melee", cooldown: 0.15, damage: 14, range: 3.6, arc: 70, desc: "A flurry of punches." },
      secondary: { name: "Sonic Punch", kind: "melee", cooldown: 4, damage: 48, range: 5.2, arc: 60, knock: 32, knockUp: 6, desc: "A supersonic haymaker." },
      skill: { name: "Lightspeed Dash", kind: "dash", cooldown: 4, distance: 64, pathDamage: 32, desc: "Dash through enemies, striking every one." },
      ultimate: { name: "Overclock", kind: "buff", cooldown: 0, buff: "overclock", duration: 7, desc: "+60% speed, cooldowns recover 3x faster." },
    },
  }),
  ranger: H({
    id: "ranger",
    name: "RANGER",
    title: "The Last Marksman",
    role: "Marksman",
    desc: "A park warden with a compound bow of her own design and an unerring eye.",
    price: 1000,
    color: "#3f4a2c",
    accent: "#c08a3e",
    glow: "#ffe2a6",
    hp: 260,
    radius: 0.4,
    height: 1.8,
    run: 12,
    sprint: 18,
    jump: 15,
    doubleJump: true,
    climb: false,
    swing: false,
    glide: false,
    chargeJump: false,
    mass: 1,
    mobility: "Grapple hook · double jump",
    abilities: {
      primary: { name: "Energy Arrow", kind: "projectile", cooldown: 0.6, damage: 36, speed: 170, gravity: 4, projRadius: 0.25, range: 260, desc: "Heavy, precise long-range arrows." },
      secondary: { name: "Scatter Volley", kind: "projectile", cooldown: 5, damage: 15, speed: 140, count: 5, spread: 6, projRadius: 0.25, range: 160, desc: "Five arrows in a fan." },
      skill: { name: "Grapple Hook", kind: "grapple", cooldown: 4, distance: 75, desc: "Hook a surface and reel in." },
      ultimate: { name: "Arrow Storm", kind: "aoe", cooldown: 0, at: "target", damage: 190, radius: 14, duration: 3, range: 160, desc: "Rain arrows on the aim point." },
    },
  }),
  nullfield: H({
    id: "nullfield",
    name: "NULLFIELD",
    title: "Master of Mass",
    role: "Controller",
    desc: "A physicist who can bend gravity. Floats on command and collapses space around enemies.",
    price: 2500,
    color: "#20232b",
    accent: "#7a5cff",
    glow: "#c7b8ff",
    hp: 290,
    radius: 0.42,
    height: 1.84,
    run: 11,
    sprint: 16,
    jump: 14,
    doubleJump: false,
    climb: false,
    swing: false,
    glide: true,
    chargeJump: false,
    mass: 1.4,
    mobility: "Gravity glide · levitate",
    abilities: {
      primary: { name: "Graviton Orb", kind: "projectile", cooldown: 0.55, damage: 24, speed: 75, projRadius: 0.6, radius: 3.2, knock: 4, range: 170, desc: "Dense orbs that burst on contact." },
      secondary: { name: "Singularity", kind: "aoe", cooldown: 8, at: "target", damage: 45, radius: 11, duration: 2.5, pull: 16, range: 110, desc: "A small black hole that pulls enemies in." },
      skill: { name: "Levitate", kind: "levitate", cooldown: 4, distance: 26, desc: "Shoot upward and glide." },
      ultimate: { name: "Event Horizon", kind: "aoe", cooldown: 0, at: "self", damage: 140, radius: 22, status: { kind: "stun", time: 1.6 }, knockUp: -20, desc: "Crush everything nearby to the ground." },
    },
  }),
  shard: H({
    id: "shard",
    name: "SHARD",
    title: "The Crystal Bastion",
    role: "Tank",
    desc: "A geologist encased in living crystal. Nearly unbreakable and scatters razor fragments.",
    price: 2200,
    color: "#5fd3c9",
    accent: "#1d4f63",
    glow: "#c4fff8",
    hp: 500,
    radius: 0.55,
    height: 2.1,
    run: 10,
    sprint: 14,
    jump: 14,
    doubleJump: false,
    climb: false,
    swing: false,
    glide: false,
    chargeJump: false,
    mass: 2,
    mobility: "Crystal charge",
    abilities: {
      primary: { name: "Crystal Spike", kind: "projectile", cooldown: 0.6, damage: 30, speed: 105, projRadius: 0.4, range: 150, knock: 4, desc: "Hurl a jagged spike." },
      secondary: { name: "Prism Shield", kind: "buff", cooldown: 9, buff: "shield", duration: 4, desc: "Take 70% less damage for 4 seconds." },
      skill: { name: "Crystal Charge", kind: "dash", cooldown: 6, distance: 34, pathDamage: 42, knock: 20, desc: "Barrel forward, flattening enemies." },
      ultimate: { name: "Diamond Storm", kind: "burst", cooldown: 0, damage: 28, speed: 80, count: 18, projRadius: 0.4, range: 70, desc: "Explode into a ring of crystal shrapnel." },
    },
  }),
  solara: H({
    id: "solara",
    name: "SOLARA",
    title: "Dawn's Herald",
    role: "Support",
    desc: "A solar engineer who became a living star. Flies, burns enemies with light and restores her allies.",
    price: 3000,
    color: "#f6efe0",
    accent: "#e0a526",
    glow: "#ffe08a",
    hp: 280,
    radius: 0.42,
    height: 1.84,
    run: 11,
    sprint: 17,
    jump: 14,
    doubleJump: false,
    fly: { speed: 36, boost: 120 },
    climb: false,
    swing: false,
    glide: false,
    chargeJump: false,
    mass: 1,
    mobility: "Flight",
    abilities: {
      primary: { name: "Sunlance", kind: "hitscan", cooldown: 0.4, damage: 16, range: 95, desc: "Precise beams of sunlight." },
      secondary: { name: "Radiance", kind: "heal", cooldown: 8, heal: 70, radius: 14, desc: "Heal yourself and nearby allies." },
      skill: { name: "Solar Flare", kind: "aoe", cooldown: 6, at: "self", damage: 32, radius: 9, knock: 14, status: { kind: "stun", time: 0.6 }, desc: "A dazzling burst that stuns." },
      ultimate: { name: "Dawnbreaker", kind: "heal", cooldown: 0, heal: 400, radius: 32, damage: 90, desc: "Fully restore allies and scorch enemies around you." },
    },
  }),
};

export const HERO_IDS = Object.keys(HEROES) as HeroId[];
export const STARTER_HEROES: readonly HeroId[] = HERO_IDS.filter((id) => HEROES[id].price === 0);

export function isHeroId(v: unknown): v is HeroId {
  return typeof v === "string" && v in HEROES;
}
