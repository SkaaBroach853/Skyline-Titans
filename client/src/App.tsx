// SKYLINE TITANS app shell: one persistent 3D engine (menu flyover behind the
// menus, then the live match), menu screens, and the in-match HUD.
import { useEffect, useRef, useState } from "react";
import { getCity } from "@st/shared";
import { Engine } from "./engine/Engine";
import { Game } from "./game/Game";
import { Hud } from "./hud/Hud";
import { HudStore } from "./hud/store";
import { HeroVault } from "./menus/HeroVault";
import { HowToPlay, MainMenu, SettingsScreen } from "./menus/Menus";
import { PlayMenu, type PlayChoice } from "./menus/PlayMenu";
import { checkServer, joinRoom, loadProfile } from "./net/api";
import { audio } from "./systems/audio";
import { getSettings, subscribeSettings, updateSettings } from "./systems/settings";

type Screen = "main" | "play" | "vault" | "settings" | "howto" | "game";

export function App() {
  const host = useRef<HTMLDivElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const gameRef = useRef<Game | null>(null);
  const [screen, setScreen] = useState<Screen>("main");
  const [store, setStore] = useState<HudStore | null>(null);
  const [server, setServer] = useState<"checking" | "online" | "offline">("checking");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [webglError, setWebglError] = useState("");

  // Engine + menu flyover camera.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let engine: Engine;
    try {
      engine = new Engine(el, getSettings().quality);
    } catch (e) {
      setWebglError(e instanceof Error ? e.message : String(e));
      return;
    }
    engineRef.current = engine;
    engine.setFov(getSettings().fov);
    const city = getCity();
    const off = engine.onUpdate((_dt, time) => {
      if (gameRef.current) return;
      // Slow orbit above the skyline (towers reach 225 m; the Apex 296 m), looking at the Apex Tower.
      const a = time * 0.04;
      const r = 340 + Math.sin(time * 0.07) * 40;
      const cx = city.apex.x;
      const cz = city.apex.z;
      engine.camera.position.set(cx + Math.sin(a) * r, 255 + Math.sin(time * 0.11) * 15, cz + Math.cos(a) * r);
      engine.camera.lookAt(cx, 120, cz);
      engine.focus.set(cx + Math.sin(a) * r * 0.5, 0, cz + Math.cos(a) * r * 0.5);
    });
    let q = getSettings().quality;
    const unsub = subscribeSettings(() => {
      const s = getSettings();
      if (s.quality !== q) {
        q = s.quality;
        engine.applyQuality(q);
      }
      engine.setFov(s.fov);
    });
    engine.start();
    return () => {
      off();
      unsub();
      gameRef.current?.dispose();
      gameRef.current = null;
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  // Server status + profile.
  useEffect(() => {
    let alive = true;
    const probe = async () => {
      const ok = await checkServer();
      if (!alive) return;
      setServer(ok ? "online" : "offline");
      if (ok) loadProfile(getSettings().name || undefined).catch(() => undefined);
    };
    if (server !== "online") void probe();
    const id = setInterval(() => {
      if (server !== "online") void probe();
    }, 4000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [server]);

  // Unlock audio on the first interaction (browsers require a gesture).
  useEffect(() => {
    const unlock = () => {
      audio.unlock();
      audio.startMusic();
    };
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  const exitGame = () => {
    gameRef.current?.dispose();
    gameRef.current = null;
    setStore(null);
    setScreen("main");
    audio.setIntensity(0);
    loadProfile().catch(() => undefined);
  };

  const play = async (c: PlayChoice) => {
    const engine = engineRef.current;
    if (!engine || !host.current) return;
    setBusy(true);
    setError("");
    updateSettings({ lastHero: c.hero, lastMode: c.mode, lastDifficulty: c.difficulty });
    try {
      const room = await joinRoom(c.how, { name: getSettings().name || "Hero", hero: c.hero, mode: c.mode, difficulty: c.difficulty });
      const hud = new HudStore();
      const game = new Game(engine, room, hud, host.current, exitGame);
      gameRef.current = game;
      setStore(hud);
      setScreen("game");
    } catch (e) {
      audio.play("denied");
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const back = () => {
    audio.play("click");
    setError("");
    setScreen("main");
  };

  return (
    <div className="app">
      <div className="viewport" ref={host} />
      {webglError && (
        <div className="screen center">
          <div className="modal">
            <h2>WebGL unavailable</h2>
            <p>SKYLINE TITANS needs a browser with WebGL 2 and hardware acceleration enabled.</p>
            <p className="muted small">{webglError}</p>
          </div>
        </div>
      )}
      {screen !== "game" && <div className="menu-shade" />}
      {screen === "main" && <MainMenu go={setScreen} server={server} />}
      {screen === "play" && <PlayMenu onBack={back} onPlay={play} busy={busy} error={error} />}
      {screen === "vault" && <HeroVault onBack={back} />}
      {screen === "settings" && <SettingsScreen onBack={back} />}
      {screen === "howto" && <HowToPlay onBack={back} />}
      {screen === "game" && store && gameRef.current && <Hud store={store} game={gameRef.current} />}
    </div>
  );
}
