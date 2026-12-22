// Small hero emblem used in the HUD, scoreboard, kill feed and menus.
import { HEROES, type HeroId } from "@st/shared";

const GLYPH: Record<HeroId, string> = {
  aegis: "◆",
  goliath: "✊",
  weaver: "✶",
  volt: "ϟ",
  frostbite: "❄",
  blaze: "▲",
  phantom: "◐",
  tempest: "≋",
  blur: "»",
  ranger: "➶",
  nullfield: "◎",
  shard: "⬢",
  solara: "☀",
};

export function HeroBadge({ hero, size = 34, ring }: { hero: HeroId; size?: number; ring?: string }) {
  const h = HEROES[hero];
  return (
    <span
      className="hero-badge"
      style={{
        width: size,
        height: size,
        fontSize: size * 0.5,
        background: `radial-gradient(circle at 35% 30%, ${h.glow} 0%, ${h.accent} 38%, ${h.color} 75%)`,
        boxShadow: ring ? `0 0 0 2px ${ring}, 0 0 12px ${h.glow}66` : `0 0 10px ${h.glow}55`,
      }}
      title={h.name}
    >
      {GLYPH[hero]}
    </span>
  );
}
