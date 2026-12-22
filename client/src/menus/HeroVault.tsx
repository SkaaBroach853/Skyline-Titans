// Hero Vault: browse all 13 heroes, see their powers, buy them with earned
// credits and pick the one to play.
import { useState } from "react";
import { HEROES, HERO_IDS, abilityOf, heroSlots, type HeroId, type Slot } from "@st/shared";
import { buyHero, useProfile } from "../net/api";
import { audio } from "../systems/audio";
import { updateSettings, useSettings } from "../systems/settings";
import { HeroBadge } from "../ui/HeroBadge";
import { HeroPreview } from "./HeroPreview";

const SLOT_KEY: Record<Slot, string> = { primary: "LMB", secondary: "RMB", skill: "E", ultimate: "Q", power: "X" };

function Stat({ label, value, max }: { label: string; value: number; max: number }) {
  return (
    <div className="stat">
      <span>{label}</span>
      <div className="stat-track">
        <div className="stat-fill" style={{ width: `${Math.min(100, (value / max) * 100)}%` }} />
      </div>
    </div>
  );
}

export function HeroVault({ onBack }: { onBack: () => void }) {
  const profile = useProfile();
  const settings = useSettings();
  const [sel, setSel] = useState<HeroId>((HERO_IDS as string[]).includes(settings.lastHero) ? (settings.lastHero as HeroId) : "aegis");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const cfg = HEROES[sel];
  const owned = !!profile?.owned.includes(sel);
  const credits = profile?.credits ?? 0;
  const chosen = settings.lastHero === sel;

  const buy = async () => {
    setErr("");
    setBusy(true);
    try {
      await buyHero(sel);
      audio.play("buy");
      updateSettings({ lastHero: sel });
    } catch (e) {
      audio.play("denied");
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const speed = Math.max(cfg.sprint, cfg.fly?.boost ?? 0);
  return (
    <div className="screen vault">
      <div className="screen-head">
        <button className="btn ghost" onClick={onBack}>
          ← BACK
        </button>
        <h1>HERO VAULT</h1>
        <div className="credits">
          <span className="coin">◈</span>
          {credits.toLocaleString()}
        </div>
      </div>
      <div className="vault-body">
        <div className="hero-grid">
          {HERO_IDS.map((id) => {
            const c = HEROES[id];
            const own = !!profile?.owned.includes(id);
            return (
              <button
                key={id}
                className={`hero-card ${sel === id ? "current" : ""} ${own ? "" : "locked"}`}
                style={{ ["--glow" as string]: c.glow }}
                onClick={() => {
                  audio.play("click");
                  setSel(id);
                  setErr("");
                }}
                onMouseEnter={() => audio.play("hover")}
              >
                <HeroBadge hero={id} size={44} />
                <div className="hc-name">{c.name}</div>
                <div className="hc-role">{c.role}</div>
                <div className="hc-price">{own ? (settings.lastHero === id ? "SELECTED" : "OWNED") : c.price === 0 ? "FREE" : `◈ ${c.price}`}</div>
              </button>
            );
          })}
        </div>
        <div className="hero-detail" style={{ ["--glow" as string]: cfg.glow }}>
          <HeroPreview hero={sel} height={380} />
          <div className="hd-title">
            <h2>{cfg.name}</h2>
            <div className="hd-sub">
              {cfg.title} · <b>{cfg.role}</b> · {cfg.mobility}
            </div>
          </div>
          <p className="hd-desc">{cfg.desc}</p>
          <div className="stats">
            <Stat label="HEALTH" value={cfg.hp} max={700} />
            <Stat label="SPEED" value={speed} max={60} />
            <Stat label="SIZE" value={cfg.height} max={3.4} />
          </div>
          <div className="abilities-list">
            {heroSlots(cfg).map((s) => {
              const a = abilityOf(cfg, s)!;
              return (
                <div key={s} className={`ab-row ${s === "ultimate" ? "ult" : ""}`}>
                  <span className="ab-key">{SLOT_KEY[s]}</span>
                  <div>
                    <b>{a.name}</b>
                    {s !== "ultimate" && <em> · {a.cooldown}s</em>}
                    <div className="muted">{a.desc}</div>
                  </div>
                </div>
              );
            })}
          </div>
          {err && <div className="error">{err}</div>}
          <div className="hd-actions">
            {owned ? (
              <button
                className="btn primary"
                disabled={chosen}
                onClick={() => {
                  audio.play("click");
                  updateSettings({ lastHero: sel });
                }}
              >
                {chosen ? "SELECTED" : "SELECT HERO"}
              </button>
            ) : (
              <button className="btn primary gold" disabled={busy || !profile} onClick={buy}>
                {busy ? "UNLOCKING…" : credits >= cfg.price ? `UNLOCK FOR ◈ ${cfg.price}` : `NEED ◈ ${cfg.price - credits} MORE`}
              </button>
            )}
          </div>
          {!profile && <div className="muted">Connect to the game server to unlock heroes.</div>}
        </div>
      </div>
    </div>
  );
}
