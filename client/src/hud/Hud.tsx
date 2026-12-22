// In-match HUD (React). Reads the HudStore snapshot published by the Game.
import { useEffect, useRef, useState } from "react";
import { DIFFICULTY, FLAG, HEROES, HERO_IDS, MODES, abilityOf, heroSlots, type HeroId, type Slot } from "@st/shared";
import type { Game } from "../game/Game";
import { HeroBadge } from "../ui/HeroBadge";
import { buyHero, useProfile } from "../net/api";
import { audio } from "../systems/audio";
import { updateSettings, useSettings } from "../systems/settings";
import { useHud, type HudSnapshot, type HudStore } from "./store";

const SLOT_KEY: Record<Slot, string> = { primary: "LMB", secondary: "RMB", skill: "E", ultimate: "Q", power: "X" };
const TEAM_NAMES = ["ALPHA", "BRAVO"];
const TEAM_COLORS = ["#4fb3ff", "#ff6b5b"];

function fmtTime(s: number) {
  if (s < 0) return "∞";
  const m = Math.floor(s / 60);
  const ss = Math.floor(s % 60);
  return `${m}:${ss.toString().padStart(2, "0")}`;
}

function useNow(hz = 20) {
  const [, set] = useState(0);
  useEffect(() => {
    const id = setInterval(() => set((n) => n + 1), 1000 / hz);
    return () => clearInterval(id);
  }, [hz]);
  return performance.now();
}

export function Hud({ store, game }: { store: HudStore; game: Game }) {
  const h = useHud(store);
  const now = useNow(20);
  const mapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = mapRef.current;
    if (el && !el.contains(game.minimap.canvas)) el.appendChild(game.minimap.canvas);
  }, [game]);

  const me = h.me;
  const cfg = me ? HEROES[me.hero] : null;
  const dmgFlash = Math.max(0, 1 - (now - h.damageAt) / 450);
  const hit = now - h.hitMarkerAt < 160;
  const kill = now - h.killMarkerAt < 500;
  const lowHp = me ? me.hp / Math.max(1, me.maxHp) < 0.3 && me.alive : false;

  return (
    <div className="hud">
      <div className="vignette" style={{ opacity: Math.max(dmgFlash * 0.85, lowHp ? 0.35 + 0.15 * Math.sin(now / 160) : 0) }} />

      {/* Crosshair */}
      {me?.alive && !h.result && (
        <div className={`crosshair ${hit ? "hit" : ""} ${kill ? "kill" : ""}`}>
          <span className="ch-dot" />
          <span className="ch-l t" />
          <span className="ch-l b" />
          <span className="ch-l l" />
          <span className="ch-l r" />
          <span className="ch-x" />
        </div>
      )}

      <MatchBar h={h} />
      <Banner h={h} now={now} />
      {h.boss && (
        <div className="boss-bar">
          <div className="boss-name">{h.boss.name.toUpperCase()}</div>
          <div className="boss-track">
            <div className="boss-fill" style={{ width: `${(h.boss.hp / Math.max(1, h.boss.maxHp)) * 100}%` }} />
          </div>
        </div>
      )}

      <KillFeed h={h} />

      {/* Credits */}
      <div className="credits-panel">
        <div className="credits">
          <span className="coin">◈</span>
          {h.credits.toLocaleString()}
        </div>
        {me && <div className="earned">+{me.earned} this match</div>}
        <div className="toasts">
          {h.toasts.map((t) => (
            <div key={t.id} className="toast" style={{ opacity: Math.max(0, 1 - (now - t.at - 2400) / 800) }}>
              <b>+{t.amount}</b> {t.text}
            </div>
          ))}
        </div>
      </div>

      {/* Hero / health */}
      {me && cfg && (
        <div className="hero-panel">
          <HeroBadge hero={me.hero} size={58} ring={h.match?.mode === "team" ? TEAM_COLORS[me.team] : undefined} />
          <div className="hero-info">
            <div className="hero-name">
              {cfg.name} <span className="hero-player">{me.name}</span>
            </div>
            <div className="hp-track">
              <div className="hp-fill" style={{ width: `${(me.hp / Math.max(1, me.maxHp)) * 100}%`, background: `linear-gradient(90deg, ${cfg.glow}, ${cfg.accent})` }} />
              <div className="hp-text">
                {Math.ceil(me.hp)} / {me.maxHp}
              </div>
            </div>
            <StatusChips flags={me.flags} />
            <div className="move-info">
              {h.space && <span className="space-tag">SPACE · </span>}
              {me.mode.toUpperCase()} · {Math.round(me.speed * 3.6)} km/h · ALT {Math.max(0, Math.round(me.altitude))} m{me.charge > 0.05 && <span className="charge"> · LEAP {Math.round((me.charge / 1.2) * 100)}%</span>}
            </div>
          </div>
        </div>
      )}

      {h.prompt && me?.alive && <div className="ctx-prompt">{h.prompt}</div>}

      {h.drive && (
        <div className="drive-panel">
          <div className="drive-speed">
            {Math.round(h.drive.speed * 3.6)}
            <span>km/h</span>
          </div>
          <div className="drive-gear">{h.drive.gear}</div>
          <div className="drive-hp">
            <div className="drive-hp-fill" style={{ width: `${Math.max(0, (h.drive.hp / Math.max(1, h.drive.maxHp)) * 100)}%`, background: h.drive.hp / h.drive.maxHp < 0.3 ? "#ff4a3a" : "#7ee0ff" }} />
          </div>
          <div className="drive-keys">W/S throttle · A/D steer · SPACE handbrake · SHIFT nitro{h.drive.nitro ? " ●" : ""} · G exit</div>
        </div>
      )}

      {/* Abilities */}
      {me && cfg && !h.drive && (
        <div className="abilities">
          {heroSlots(cfg).map((s) => {
            const a = abilityOf(cfg, s)!;
            const cd = h.cds[s] ?? { left: 0, total: 1 };
            const isUlt = s === "ultimate";
            const ready = isUlt ? me.ult >= 99.5 : cd.left <= 0;
            const frac = isUlt ? Math.min(1, me.ult / 100) : 1 - cd.left / Math.max(0.01, cd.total);
            return (
              <div key={s} className={`ability ${isUlt ? "ult" : ""} ${ready ? "ready" : ""}`} style={{ ["--glow" as string]: cfg.glow }}>
                <div className="ab-sweep" style={{ background: `conic-gradient(transparent ${frac * 360}deg, rgba(5,8,16,0.72) 0)` }} />
                <div className="ab-key">{SLOT_KEY[s]}</div>
                <div className="ab-name">{a.name}</div>
                {!ready && !isUlt && cd.left > 0 && <div className="ab-cd">{cd.left < 1 ? cd.left.toFixed(1) : Math.ceil(cd.left)}</div>}
                {isUlt && !ready && <div className="ab-cd small">{Math.floor(me.ult)}%</div>}
              </div>
            );
          })}
        </div>
      )}

      <div className="minimap" ref={mapRef}>
        <div className="map-label">{h.code ? `ROOM ${h.code}${h.isPrivate ? " · PRIVATE" : ""}` : ""}</div>
      </div>
      <div className="hint-bar">
        WASD move · SPACE jump{cfg?.swing ? " (hold in air: swing)" : ""}
        {cfg?.chargeJump ? " (hold: super leap)" : ""}
        {cfg?.glide ? " (hold: glide)" : ""} · SHIFT sprint{cfg?.fly ? " · F fly · CTRL descend" : ""}
        {cfg?.climb ? " · run into walls to climb" : ""}
        {cfg && heroSlots(cfg).includes("power") ? " · X / MMB power" : ""} · G drive car · TAB scores · H heroes · T chat · M map
      </div>

      <Fps h={h} />

      <Chat h={h} game={game} store={store} />

      {me && !me.alive && !h.result && (
        <div className="ko-overlay">
          <div className="ko-title">KNOCKED OUT</div>
          <div className="ko-sub">{h.match?.mode === "siege" && (h.match?.lives ?? 1) <= 0 ? "No team respawns left. Hold on, defenders!" : `Back in ${Math.max(0, Math.ceil(me.respawn))}s`}</div>
          <div className="ko-hint">Press H to switch hero</div>
        </div>
      )}

      {h.showBoard && <Scoreboard h={h} />}
      {h.showHeroes && <HeroSwitch h={h} game={game} store={store} />}
      {h.result && <Results h={h} game={game} />}
      {h.paused && !h.result && !h.showHeroes && !h.disconnected && <Pause game={game} />}
      {!h.locked && !h.paused && !h.showHeroes && !h.chatOpen && !h.result && !h.disconnected && (
        <div className="click-to-play" onClick={() => game.resume()}>
          CLICK TO PLAY
        </div>
      )}
      {h.disconnected && (
        <div className="modal-back">
          <div className="modal">
            <h2>DISCONNECTED</h2>
            <p>{h.disconnected}</p>
            <button className="btn primary" onClick={() => game.leave()}>
              BACK TO MENU
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Fps({ h }: { h: HudSnapshot }) {
  const s = useSettings();
  if (!s.showFps) return null;
  return (
    <div className="fps">
      {h.fps} FPS · {h.drawCalls} calls
    </div>
  );
}

function StatusChips({ flags }: { flags: number }) {
  const chips: [number, string, string][] = [
    [FLAG.FREEZE, "FROZEN", "#9ff3ff"],
    [FLAG.STUN, "STUNNED", "#ffe066"],
    [FLAG.SNARE, "SNARED", "#e8fbff"],
    [FLAG.SLOW, "SLOWED", "#7fb8ff"],
    [FLAG.BURN, "BURNING", "#ff8a3c"],
    [FLAG.RAMPAGE, "RAMPAGE", "#ffb347"],
    [FLAG.OVERCLOCK, "OVERCLOCK", "#c6ff3d"],
    [FLAG.CLOAK, "CLOAKED", "#b48cff"],
    [FLAG.SHIELD, "SHIELDED", "#c4fff8"],
    [FLAG.PROTECT, "SPAWN SHIELD", "#ffffff"],
  ];
  return (
    <div className="chips">
      {chips
        .filter(([f]) => flags & f)
        .map(([, label, color]) => (
          <span key={label} className="chip" style={{ color, borderColor: color }}>
            {label}
          </span>
        ))}
    </div>
  );
}

function MatchBar({ h }: { h: HudSnapshot }) {
  const m = h.match;
  if (!m) return null;
  const mode = MODES[m.mode];
  const diff = DIFFICULTY[m.difficulty];
  return (
    <div className="match-bar">
      <div className="mb-mode">
        {mode?.label ?? m.mode} <span className={`diff diff-${m.difficulty}`}>{diff?.label}</span>
      </div>
      {m.mode === "team" ? (
        <div className="mb-teams">
          <span style={{ color: TEAM_COLORS[0] }}>
            {TEAM_NAMES[0]} {m.team0}
          </span>
          <span className="mb-time">{fmtTime(m.timeLeft)}</span>
          <span style={{ color: TEAM_COLORS[1] }}>
            {m.team1} {TEAM_NAMES[1]}
          </span>
        </div>
      ) : m.mode === "siege" ? (
        <div className="mb-teams">
          <span>
            WAVE {m.wave}/{m.waves}
          </span>
          <span className="mb-time">{m.intermission > 0 && m.phase === "playing" ? `NEXT ${Math.ceil(m.intermission)}s` : `${h.machines} LEFT`}</span>
          <span>♥ {m.lives}</span>
        </div>
      ) : m.mode === "deathmatch" ? (
        <div className="mb-teams">
          <span>FIRST TO {m.koLimit}</span>
          <span className="mb-time">{fmtTime(m.timeLeft)}</span>
          <span>LEAD {h.players[0]?.kills ?? 0}</span>
        </div>
      ) : (
        <div className="mb-teams">
          <span>{h.players.filter((p) => !p.bot).length} HEROES</span>
          <span className="mb-time">{fmtTime(m.elapsed)}</span>
          <span>{h.machines} MACHINES</span>
        </div>
      )}
    </div>
  );
}

function Banner({ h, now }: { h: HudSnapshot; now: number }) {
  const b = h.banner;
  if (!b) return null;
  const t = (now - b.at) / 1000;
  const op = t < 0.2 ? t / 0.2 : t > b.duration - 0.5 ? Math.max(0, (b.duration - t) / 0.5) : 1;
  return (
    <div className={`banner tone-${b.tone}`} style={{ opacity: op, transform: `translateX(-50%) scale(${0.9 + 0.1 * Math.min(1, t / 0.2)})` }}>
      <div className="banner-title">{b.title}</div>
      {b.sub && <div className="banner-sub">{b.sub}</div>}
    </div>
  );
}

function KillFeed({ h }: { h: HudSnapshot }) {
  return (
    <div className="killfeed">
      {h.feed.map((f) => (
        <div key={f.id} className={`kf ${f.mine ? "mine" : ""} ${f.meVictim ? "victim" : ""}`}>
          {f.killerHero && <HeroBadge hero={f.killerHero} size={20} />}
          <span className="kf-name" style={{ color: f.killerTeam >= 0 && h.match?.mode === "team" ? TEAM_COLORS[f.killerTeam] : undefined }}>
            {f.killer}
          </span>
          <span className="kf-icon">✖</span>
          {f.victimHero && <HeroBadge hero={f.victimHero} size={20} />}
          <span className="kf-name" style={{ color: f.victimTeam >= 0 && h.match?.mode === "team" ? TEAM_COLORS[f.victimTeam] : undefined }}>
            {f.victim}
          </span>
        </div>
      ))}
    </div>
  );
}

function Scoreboard({ h }: { h: HudSnapshot }) {
  const teams = h.match?.mode === "team";
  const groups = teams ? [0, 1].map((t) => h.players.filter((p) => p.team === t)) : [h.players];
  return (
    <div className="scoreboard">
      <div className="sb-head">
        <span>{h.match ? MODES[h.match.mode]?.label : ""}</span>
        <span>ROOM {h.code}</span>
      </div>
      {groups.map((g, gi) => (
        <table key={gi} className="sb-table">
          <thead>
            <tr style={teams ? { color: TEAM_COLORS[gi] } : undefined}>
              <th>{teams ? `${TEAM_NAMES[gi]} · ${gi === 0 ? h.match?.team0 : h.match?.team1}` : "HERO"}</th>
              <th>KO</th>
              <th>DOWN</th>
              <th>AST</th>
              <th>SCORE</th>
            </tr>
          </thead>
          <tbody>
            {g.map((p) => (
              <tr key={p.id} className={`${p.me ? "me" : ""} ${p.alive ? "" : "dead"}`}>
                <td>
                  <HeroBadge hero={p.hero} size={22} /> {p.name}
                  {p.bot && <span className="bot-tag">AI</span>}
                  {!p.connected && <span className="bot-tag">…</span>}
                </td>
                <td>{p.kills}</td>
                <td>{p.deaths}</td>
                <td>{p.assists}</td>
                <td>{p.score}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ))}
    </div>
  );
}

function HeroSwitch({ h, game, store }: { h: HudSnapshot; game: Game; store: HudStore }) {
  const profile = useProfile();
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const close = () => {
    store.draft.showHeroes = false;
    store.publish();
    game.resume();
  };
  const pick = async (id: HeroId) => {
    audio.play("click");
    setErr("");
    if (profile?.owned.includes(id)) {
      game.switchHero(id);
      updateSettings({ lastHero: id });
      close();
      return;
    }
    setBusy(id);
    try {
      await buyHero(id);
      audio.play("buy");
      store.draft.credits = (profile?.credits ?? 0) - HEROES[id].price;
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      audio.play("denied");
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal wide">
        <div className="modal-head">
          <h2>CHOOSE YOUR HERO</h2>
          <div className="credits small">
            <span className="coin">◈</span>
            {(profile?.credits ?? h.credits).toLocaleString()}
          </div>
        </div>
        <p className="muted">Switching redeploys you at a safe spot. Locked heroes can be bought here with the credits you earn.</p>
        <div className="hero-grid compact">
          {HERO_IDS.map((id) => {
            const c = HEROES[id];
            const owned = !!profile?.owned.includes(id);
            const current = h.me?.hero === id;
            const afford = (profile?.credits ?? 0) >= c.price;
            return (
              <button key={id} className={`hero-card ${current ? "current" : ""} ${owned ? "" : "locked"}`} disabled={current || busy !== ""} onClick={() => pick(id)} style={{ ["--glow" as string]: c.glow }}>
                <HeroBadge hero={id} size={40} />
                <div className="hc-name">{c.name}</div>
                <div className="hc-role">{c.role}</div>
                <div className="hc-price">{current ? "IN USE" : owned ? "SELECT" : busy === id ? "…" : afford ? `BUY ◈${c.price}` : `◈${c.price}`}</div>
              </button>
            );
          })}
        </div>
        {err && <div className="error">{err}</div>}
        <div className="modal-actions">
          <button className="btn" onClick={close}>
            CLOSE (H)
          </button>
        </div>
      </div>
    </div>
  );
}

function Chat({ h, game, store }: { h: HudSnapshot; game: Game; store: HudStore }) {
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const now = performance.now();
  useEffect(() => {
    if (h.chatOpen) setTimeout(() => inputRef.current?.focus(), 0);
  }, [h.chatOpen]);
  const close = () => {
    store.draft.chatOpen = false;
    store.publish();
    setText("");
    game.resume();
  };
  const lines = h.chatOpen ? h.chat.slice(-12) : h.chat.filter((c) => now - c.at < 9000).slice(-6);
  return (
    <div className={`chat ${h.chatOpen ? "open" : ""}`}>
      <div className="chat-lines">
        {lines.map((c) => (
          <div key={c.id} className={`chat-line ${c.kind}`}>
            {c.kind === "chat" ? (
              <>
                <b style={{ color: c.team !== undefined && c.team >= 0 && h.match?.mode === "team" ? TEAM_COLORS[c.team] : undefined }}>{c.name}:</b> {c.text}
              </>
            ) : (
              c.text
            )}
          </div>
        ))}
      </div>
      {h.chatOpen && (
        <input
          ref={inputRef}
          className="chat-input"
          value={text}
          maxLength={140}
          placeholder="Say something… (Enter to send, Esc to cancel)"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              game.sendChat(text);
              close();
            } else if (e.key === "Escape") close();
          }}
        />
      )}
    </div>
  );
}

function Pause({ game }: { game: Game }) {
  const s = useSettings();
  return (
    <div className="modal-back">
      <div className="modal">
        <h2>PAUSED</h2>
        <p className="muted">The city keeps moving — you are still in the match.</p>
        <label className="setting">
          <span>Mouse sensitivity</span>
          <input type="range" min={0.2} max={3} step={0.05} value={s.sensitivity} onChange={(e) => updateSettings({ sensitivity: Number(e.target.value) })} />
          <em>{s.sensitivity.toFixed(2)}</em>
        </label>
        <label className="setting">
          <span>Master volume</span>
          <input type="range" min={0} max={1} step={0.05} value={s.master} onChange={(e) => updateSettings({ master: Number(e.target.value) })} />
          <em>{Math.round(s.master * 100)}%</em>
        </label>
        <label className="setting">
          <span>Music</span>
          <input type="range" min={0} max={1} step={0.05} value={s.music} onChange={(e) => updateSettings({ music: Number(e.target.value) })} />
          <em>{Math.round(s.music * 100)}%</em>
        </label>
        <label className="setting check">
          <input type="checkbox" checked={s.invertY} onChange={(e) => updateSettings({ invertY: e.target.checked })} />
          <span>Invert mouse Y</span>
        </label>
        <label className="setting check">
          <input type="checkbox" checked={s.showFps} onChange={(e) => updateSettings({ showFps: e.target.checked })} />
          <span>Show FPS</span>
        </label>
        <div className="modal-actions">
          <button className="btn primary" onClick={() => game.resume()}>
            RESUME
          </button>
          <button className="btn danger" onClick={() => game.leave()}>
            LEAVE MATCH
          </button>
        </div>
      </div>
    </div>
  );
}

function Results({ h, game }: { h: HudSnapshot; game: Game }) {
  const r = h.result!;
  const me = r.players.find((p) => p.id === h.me?.id);
  const title =
    r.mode === "siege" ? (r.success ? "CITY DEFENDED" : "THE CITY HAS FALLEN") : r.mode === "team" ? (r.winner === "DRAW" ? "DRAW" : `${r.winner} WINS`) : r.winner ? `${r.winner.toUpperCase()} WINS` : "MATCH OVER";
  return (
    <div className="modal-back">
      <div className="modal wide results">
        <h1 className="res-title">{title}</h1>
        <div className="res-sub">
          {MODES[r.mode].label} · {DIFFICULTY[r.difficulty].label}
          {r.mode === "siege" && ` · reached wave ${r.wave}`}
          {r.mode === "team" && ` · ${r.team0} – ${r.team1}`}
        </div>
        {me && (
          <div className="res-me">
            <div>
              <b>{me.kills}</b>
              <span>KOs</span>
            </div>
            <div>
              <b>{me.assists}</b>
              <span>ASSISTS</span>
            </div>
            <div>
              <b>{me.deaths}</b>
              <span>DOWNS</span>
            </div>
            <div className="gold">
              <b>◈ {me.earned}</b>
              <span>CREDITS EARNED</span>
            </div>
          </div>
        )}
        <table className="sb-table">
          <thead>
            <tr>
              <th>#</th>
              <th>HERO</th>
              <th>KO</th>
              <th>DOWN</th>
              <th>SCORE</th>
            </tr>
          </thead>
          <tbody>
            {r.players.slice(0, 10).map((p, i) => (
              <tr key={p.id} className={p.id === h.me?.id ? "me" : ""}>
                <td>{i + 1}</td>
                <td>
                  <HeroBadge hero={p.hero} size={22} /> {p.name}
                  {p.bot && <span className="bot-tag">AI</span>}
                </td>
                <td>{p.kills}</td>
                <td>{p.deaths}</td>
                <td>{p.score}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="res-next">Next match in {Math.max(0, Math.ceil(h.match?.restartIn ?? 0))}s</div>
        <div className="modal-actions">
          <button className="btn danger" onClick={() => game.leave()}>
            LEAVE
          </button>
        </div>
      </div>
    </div>
  );
}
