// Main menu, settings and how-to-play screens.
import { useState } from "react";
import { CREDITS, DIFFICULTIES, DIFFICULTY, HEROES, HERO_IDS, MACHINES, MODES, MODE_IDS } from "@st/shared";
import { useProfile } from "../net/api";
import { audio } from "../systems/audio";
import { QUALITIES, updateSettings, useSettings } from "../systems/settings";
import { HeroBadge } from "../ui/HeroBadge";

export function MainMenu({ go, server }: { go: (s: "play" | "vault" | "settings" | "howto") => void; server: "checking" | "online" | "offline" }) {
  const profile = useProfile();
  const s = useSettings();
  const [name, setName] = useState(s.name);
  const hero = HERO_IDS.includes(s.lastHero as never) ? (s.lastHero as (typeof HERO_IDS)[number]) : "aegis";
  const click = (to: "play" | "vault" | "settings" | "howto") => () => {
    audio.unlock();
    audio.play("click");
    if (name.trim() !== s.name) updateSettings({ name: name.trim() });
    go(to);
  };
  return (
    <div className="screen main-menu">
      <div className="logo">
        <div className="logo-top">SKYLINE</div>
        <div className="logo-main">TITANS</div>
        <div className="logo-tag">OPEN-WORLD HERO BRAWLER</div>
      </div>
      <div className="mm-body">
        <div className="mm-buttons">
          <button className="btn primary huge" onClick={click("play")} onMouseEnter={() => audio.play("hover")} disabled={server === "offline"}>
            PLAY
          </button>
          <button className="btn huge" onClick={click("vault")} onMouseEnter={() => audio.play("hover")}>
            HERO VAULT
          </button>
          <button className="btn huge" onClick={click("settings")} onMouseEnter={() => audio.play("hover")}>
            SETTINGS
          </button>
          <button className="btn huge" onClick={click("howto")} onMouseEnter={() => audio.play("hover")}>
            HOW TO PLAY
          </button>
        </div>
        <div className="profile-card">
          <div className="pc-row">
            <HeroBadge hero={hero} size={54} />
            <div>
              <label className="muted small">HERO NAME</label>
              <input className="name-input" value={name} maxLength={16} placeholder="Enter a name" onChange={(e) => setName(e.target.value)} onBlur={() => updateSettings({ name: name.trim() })} />
            </div>
          </div>
          {profile ? (
            <div className="pc-stats">
              <div>
                <b>{profile.level}</b>
                <span>LEVEL</span>
              </div>
              <div className="gold">
                <b>◈ {profile.credits.toLocaleString()}</b>
                <span>CREDITS</span>
              </div>
              <div>
                <b>
                  {profile.owned.length}/{HERO_IDS.length}
                </b>
                <span>HEROES</span>
              </div>
              <div>
                <b>{profile.kos}</b>
                <span>KOs</span>
              </div>
            </div>
          ) : (
            <div className="muted small">{server === "checking" ? "Connecting to the server…" : "Offline"}</div>
          )}
          <div className={`server-status ${server}`}>
            <span className="dot" />
            {server === "online" ? "SERVER ONLINE" : server === "checking" ? "CONNECTING…" : "SERVER OFFLINE — run: npm run dev:titans"}
          </div>
        </div>
      </div>
      <div className="mm-foot">Original heroes · authoritative multiplayer · WASD + mouse</div>
    </div>
  );
}

export function SettingsScreen({ onBack }: { onBack: () => void }) {
  const s = useSettings();
  return (
    <div className="screen settings">
      <div className="screen-head">
        <button className="btn ghost" onClick={onBack}>
          ← BACK
        </button>
        <h1>SETTINGS</h1>
        <div />
      </div>
      <div className="panel settings-panel">
        <h3>GRAPHICS</h3>
        <div className="setting">
          <span>Quality</span>
          <div className="seg">
            {QUALITIES.map((q) => (
              <button key={q} className={s.quality === q ? "on" : ""} onClick={() => updateSettings({ quality: q })}>
                {q.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
        <label className="setting">
          <span>Field of view</span>
          <input type="range" min={55} max={95} step={1} value={s.fov} onChange={(e) => updateSettings({ fov: Number(e.target.value) })} />
          <em>{s.fov}°</em>
        </label>
        <label className="setting check">
          <input type="checkbox" checked={s.cameraShake} onChange={(e) => updateSettings({ cameraShake: e.target.checked })} />
          <span>Camera shake</span>
        </label>
        <label className="setting check">
          <input type="checkbox" checked={s.showFps} onChange={(e) => updateSettings({ showFps: e.target.checked })} />
          <span>Show FPS counter</span>
        </label>
        <h3>CONTROLS</h3>
        <label className="setting">
          <span>Mouse sensitivity</span>
          <input type="range" min={0.2} max={3} step={0.05} value={s.sensitivity} onChange={(e) => updateSettings({ sensitivity: Number(e.target.value) })} />
          <em>{s.sensitivity.toFixed(2)}</em>
        </label>
        <label className="setting check">
          <input type="checkbox" checked={s.invertY} onChange={(e) => updateSettings({ invertY: e.target.checked })} />
          <span>Invert mouse Y</span>
        </label>
        <h3>AUDIO</h3>
        {(
          [
            ["master", "Master volume"],
            ["sfx", "Effects"],
            ["music", "Music"],
          ] as const
        ).map(([k, label]) => (
          <label key={k} className="setting">
            <span>{label}</span>
            <input type="range" min={0} max={1} step={0.05} value={s[k]} onChange={(e) => updateSettings({ [k]: Number(e.target.value) })} />
            <em>{Math.round(s[k] * 100)}%</em>
          </label>
        ))}
      </div>
    </div>
  );
}

export function HowToPlay({ onBack }: { onBack: () => void }) {
  return (
    <div className="screen howto">
      <div className="screen-head">
        <button className="btn ghost" onClick={onBack}>
          ← BACK
        </button>
        <h1>HOW TO PLAY</h1>
        <div />
      </div>
      <div className="howto-grid">
        <section className="panel">
          <h3>CONTROLS</h3>
          <table className="keys">
            <tbody>
              {[
                ["WASD", "Move (camera-relative)"],
                ["Mouse", "Look / aim"],
                ["Space", "Jump · double jump · hold to swing (Weaver), charge a super leap (Goliath) or glide"],
                ["Shift", "Sprint / supersonic flight boost (sonic boom past ~340 km/h)"],
                ["F", "Toggle flight (flying heroes)"],
                ["Ctrl / C", "Descend while flying"],
                ["Left mouse", "Primary attack (hold for auto-fire)"],
                ["Right mouse / R", "Secondary ability"],
                ["E", "Skill (movement / utility)"],
                ["Q", "Ultimate — charges by dealing damage"],
                ["X / Middle mouse", "Power ability (Aegis: Twin Lasers)"],
                ["G", "Get in / out of the nearest car"],
                ["Driving", "W/S throttle & reverse · A/D steer · Space handbrake · Shift nitro"],
                ["Tab", "Scoreboard"],
                ["H", "Switch / buy heroes mid-match"],
                ["T / Enter", "Chat"],
                ["M", "Zoom the minimap"],
                ["Esc", "Pause menu"],
              ].map(([k, v]) => (
                <tr key={k}>
                  <td>
                    <kbd>{k}</kbd>
                  </td>
                  <td>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">Climbers (Goliath, Weaver, Phantom, Blur) scale buildings by running into walls. Everything you can see is solid: rooftops, the Apex Tower, the bridge and the island fort.</p>
          <p className="muted small">
            <b>Space.</b> Fliers can climb all the way to orbit (gravity fades with altitude). Anyone can step on the glowing launch pads in the park or on the Apex Tower roof to ride up to the orbital station, and take the return pad home.
          </p>
          <p className="muted small">
            <b>Destruction.</b> Buildings crack, scorch and burn as they take damage and collapse into rubble when destroyed. They are rebuilt a few minutes later. Every parked car can be driven, rammed and blown up.
          </p>
        </section>
        <section className="panel">
          <h3>MODES</h3>
          {MODE_IDS.map((m) => (
            <p key={m}>
              <b>{MODES[m].label}.</b> {MODES[m].desc}
            </p>
          ))}
          <h3>DIFFICULTY</h3>
          {DIFFICULTIES.map((d) => (
            <p key={d}>
              <b className={`diff diff-${d}`}>{DIFFICULTY[d].label}</b> {DIFFICULTY[d].desc} Credit rewards ×{DIFFICULTY[d].credits}.
            </p>
          ))}
        </section>
        <section className="panel">
          <h3>CREDITS &amp; HEROES</h3>
          <p>
            Every new player starts with <b>◈ {CREDITS.START}</b> and three heroes: {["aegis", "goliath", "weaver"].map((h) => HEROES[h as "aegis"].name).join(", ")}. Earn credits by playing — the server pays them out, they can't be faked:
          </p>
          <ul>
            <li>Knock out a player: ◈ {CREDITS.KO_PLAYER} · an AI hero: ◈ {CREDITS.KO_BOT_HERO} · assist: ◈ {CREDITS.ASSIST}</li>
            <li>
              Machines: {Object.values(MACHINES)
                .map((m) => `${m.name} ◈${m.credits}`)
                .join(" · ")}
            </li>
            <li>Siege wave cleared: ◈ {CREDITS.WAVE} · match victory: ◈ {CREDITS.WIN} · every minute in the city: ◈ {CREDITS.PER_MINUTE}</li>
            <li>Harder difficulties multiply every reward.</li>
          </ul>
          <p>Spend them in the Hero Vault (or press H in a match) to unlock the other ten heroes.</p>
          <div className="howto-heroes">
            {HERO_IDS.map((id) => (
              <div key={id} className="hh">
                <HeroBadge hero={id} size={28} />
                <span>
                  <b>{HEROES[id].name}</b> {HEROES[id].price ? `◈${HEROES[id].price}` : "FREE"}
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
