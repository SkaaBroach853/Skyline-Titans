// Match setup: hero, mode and difficulty, then solo / quick play / private
// room / join by code / public room browser.
import { useEffect, useState } from "react";
import { DIFFICULTIES, DIFFICULTY, HEROES, HERO_IDS, MODES, MODE_IDS, type Difficulty, type HeroId, type ModeId, type PublicRoomInfo } from "@st/shared";
import { listRooms, normalizeCode, useProfile, type JoinKind } from "../net/api";
import { audio } from "../systems/audio";
import { updateSettings, useSettings } from "../systems/settings";
import { HeroBadge } from "../ui/HeroBadge";

export interface PlayChoice {
  hero: HeroId;
  mode: ModeId;
  difficulty: Difficulty;
  how: JoinKind;
}

const MODE_ICON: Record<ModeId, string> = { freeroam: "🏙", deathmatch: "⚔", team: "⚑", siege: "🛡" };

export function PlayMenu({ onBack, onPlay, busy, error }: { onBack: () => void; onPlay: (c: PlayChoice) => void; busy: boolean; error: string }) {
  const s = useSettings();
  const profile = useProfile();
  const owned = profile?.owned ?? ["aegis", "goliath", "weaver"];
  const hero: HeroId = owned.includes(s.lastHero as HeroId) ? (s.lastHero as HeroId) : (owned[0] as HeroId);
  const mode: ModeId = (MODE_IDS as string[]).includes(s.lastMode) ? (s.lastMode as ModeId) : "freeroam";
  const diff: Difficulty = (DIFFICULTIES as string[]).includes(s.lastDifficulty) ? (s.lastDifficulty as Difficulty) : "medium";
  const [code, setCode] = useState("");
  const [rooms, setRooms] = useState<PublicRoomInfo[] | null>(null);
  const [roomsErr, setRoomsErr] = useState("");

  const refresh = async () => {
    setRoomsErr("");
    try {
      setRooms(await listRooms());
    } catch (e) {
      setRoomsErr(e instanceof Error ? e.message : String(e));
      setRooms([]);
    }
  };
  useEffect(() => {
    void refresh();
    const id = setInterval(refresh, 5000);
    return () => clearInterval(id);
  }, []);

  const go = (how: JoinKind, m = mode, d = diff) => {
    audio.play("click");
    onPlay({ hero, mode: m, difficulty: d, how });
  };

  return (
    <div className="screen play">
      <div className="screen-head">
        <button className="btn ghost" onClick={onBack}>
          ← BACK
        </button>
        <h1>PLAY</h1>
        <div />
      </div>
      <div className="play-body">
        <section className="panel">
          <h3>HERO</h3>
          <div className="hero-strip">
            {HERO_IDS.filter((id) => owned.includes(id)).map((id) => (
              <button key={id} className={`hero-pill ${hero === id ? "on" : ""}`} onClick={() => updateSettings({ lastHero: id })} onMouseEnter={() => audio.play("hover")}>
                <HeroBadge hero={id} size={30} />
                <span>{HEROES[id].name}</span>
              </button>
            ))}
          </div>
          <div className="muted small">Unlock more heroes in the Hero Vault with the credits you earn in matches.</div>
        </section>

        <section className="panel">
          <h3>MODE</h3>
          <div className="mode-grid">
            {MODE_IDS.map((id) => (
              <button key={id} className={`mode-card ${mode === id ? "on" : ""}`} onClick={() => updateSettings({ lastMode: id })} onMouseEnter={() => audio.play("hover")}>
                <div className="mc-icon">{MODE_ICON[id]}</div>
                <div className="mc-name">{MODES[id].label}</div>
                <div className="mc-desc">{MODES[id].desc}</div>
              </button>
            ))}
          </div>
          <h3>DIFFICULTY</h3>
          <div className="diff-row">
            {DIFFICULTIES.map((d) => (
              <button key={d} className={`diff-btn diff-${d} ${diff === d ? "on" : ""}`} onClick={() => updateSettings({ lastDifficulty: d })} title={DIFFICULTY[d].desc}>
                {DIFFICULTY[d].label}
              </button>
            ))}
          </div>
          <div className="muted small">{DIFFICULTY[diff].desc}</div>
        </section>

        <section className="panel actions">
          <button className="btn primary big" disabled={busy} onClick={() => go({ kind: "create", private: true })}>
            PRIVATE ROOM
            <small>Play solo against AI heroes, or share the room code with friends</small>
          </button>
          <button className="btn primary big gold" disabled={busy} onClick={() => go({ kind: "quick" })}>
            QUICK PLAY
            <small>Join a public {MODES[mode].label.toLowerCase()} room on {DIFFICULTY[diff].label.toLowerCase()}</small>
          </button>
          <div className="join-code">
            <input value={code} maxLength={8} placeholder="ROOM CODE" onChange={(e) => setCode(normalizeCode(e.target.value))} onKeyDown={(e) => e.key === "Enter" && code && go({ kind: "code", code })} />
            <button className="btn" disabled={busy || code.length < 5} onClick={() => go({ kind: "code", code })}>
              JOIN
            </button>
          </div>
          {busy && <div className="muted">Connecting…</div>}
          {error && <div className="error">{error}</div>}
        </section>

        <section className="panel rooms">
          <div className="rooms-head">
            <h3>PUBLIC ROOMS</h3>
            <button className="btn ghost small" onClick={refresh}>
              REFRESH
            </button>
          </div>
          {roomsErr && <div className="error small">{roomsErr}</div>}
          {rooms && rooms.length === 0 && !roomsErr && <div className="muted">No public rooms yet. Start one with Quick Play.</div>}
          <div className="room-list">
            {rooms?.map((r) => (
              <button key={r.roomId} className="room-row" disabled={busy || r.clients >= r.maxClients} onClick={() => go({ kind: "code", code: r.roomId }, r.mode, r.difficulty)}>
                <span className="rr-mode">{MODES[r.mode]?.label ?? r.mode}</span>
                <span className={`diff diff-${r.difficulty}`}>{DIFFICULTY[r.difficulty]?.label}</span>
                <span className="rr-host">{r.host}</span>
                <span className="rr-count">
                  {r.clients}/{r.maxClients}
                </span>
                <span className="rr-code">{r.roomId}</span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
