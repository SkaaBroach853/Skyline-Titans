// Two-player browser test for SKYLINE TITANS against a running client + server.
// A walks the menus (vault, settings, how-to), creates a private room, moves,
// jumps and attacks; B joins with the room code; both must see each other.
// Usage: node scripts/browser-check.mjs [outDir] [clientUrl]
import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const outDir = process.argv[2] ?? "test-artifacts/titans";
const url = process.argv[3] ?? "http://localhost:5180/";
const executablePath = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
]
  .filter(Boolean)
  .find((p) => fs.existsSync(p));
if (!executablePath) {
  console.error("No Chrome/Edge executable found. Set CHROME_PATH.");
  process.exit(2);
}
fs.mkdirSync(outDir, { recursive: true });

const quality = process.env.QUALITY ?? "low";
const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required"],
});
const errors = [];
const report = {};
const step = (name) => console.log(`· ${name}`);
const shot = (page, name) => page.screenshot({ path: path.join(outDir, `${name}.png`) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function player(label, name) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await ctx.addInitScript(
    ([n, q]) => {
      localStorage.setItem("st-settings-v1", JSON.stringify({ name: n, quality: q, master: 0, music: 0, showFps: true }));
      localStorage.setItem("st-test", "1");
    },
    [name, quality],
  );
  const page = await ctx.newPage();
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`[${label}] ${m.text()}`);
  });
  page.on("pageerror", (e) => errors.push(`[${label}] pageerror ${e.message}`));
  await page.goto(url, { waitUntil: "domcontentloaded" });
  return page;
}

async function enterGame(page) {
  await page.waitForSelector(".hud .hero-panel", { timeout: 45000 });
  // Pointer lock needs a click on the canvas.
  await page.mouse.click(640, 360);
  await sleep(600);
  return page.evaluate(() => !!document.pointerLockElement);
}

try {
  const A = await player("A", "Falcon");
  await A.waitForSelector(".server-status.online", { timeout: 120000 });
  await sleep(2500);
  await shot(A, "01-main-menu");
  report.profile = await A.locator(".pc-stats").innerText();

  step("Hero Vault");
  await A.getByRole("button", { name: "HERO VAULT" }).click();
  await A.waitForSelector(".hero-preview canvas", { timeout: 15000 });
  await A.locator(".hero-card", { hasText: "SOLARA" }).click();
  await sleep(1800);
  await shot(A, "02-vault-solara");
  report.vaultBuyButton = await A.locator(".hd-actions .btn").innerText();
  await A.locator(".hero-card", { hasText: "GOLIATH" }).click();
  await sleep(1500);
  await shot(A, "03-vault-goliath");
  await A.getByRole("button", { name: "← BACK" }).click();

  step("Settings + How to play");
  await A.getByRole("button", { name: "SETTINGS" }).click();
  await A.waitForSelector(".settings-panel");
  await A.getByRole("button", { name: "← BACK" }).click();
  await A.getByRole("button", { name: "HOW TO PLAY" }).click();
  await A.waitForSelector(".howto-grid");
  await shot(A, "04-howto");
  await A.getByRole("button", { name: "← BACK" }).click();

  step("A creates a private Free Roam room as Aegis");
  await A.getByRole("button", { name: "PLAY", exact: true }).click();
  await A.locator(".hero-pill", { hasText: "AEGIS" }).click();
  await A.locator(".mode-card", { hasText: "FREE ROAM" }).click();
  await A.locator(".diff-btn", { hasText: "MEDIUM" }).click();
  await shot(A, "05-play-menu");
  await A.getByRole("button", { name: /PRIVATE ROOM/ }).click();
  report.aLocked = await enterGame(A);
  await sleep(2500);
  await shot(A, "06-in-game-A");
  const label = await A.locator(".map-label").innerText();
  const code = (label.match(/ROOM ([A-Z0-9]+)/) || [])[1];
  report.code = code;
  if (!code) throw new Error(`No room code in map label: "${label}"`);

  step("A moves, sprints, jumps, flies and attacks");
  const startInfo = await A.locator(".move-info").innerText();
  await A.keyboard.down("KeyW");
  await A.keyboard.down("ShiftLeft");
  await sleep(1500);
  await A.keyboard.press("Space");
  await sleep(500);
  await A.keyboard.up("ShiftLeft");
  report.moveInfoRunning = await A.locator(".move-info").innerText();
  await A.keyboard.press("KeyF");
  await A.keyboard.down("Space");
  await sleep(1200);
  await A.keyboard.up("Space");
  report.moveInfoFlying = await A.locator(".move-info").innerText();
  await A.keyboard.up("KeyW");
  await A.mouse.move(700, 340);
  await A.mouse.down();
  await sleep(900);
  await A.mouse.up();
  await A.mouse.click(640, 360, { button: "right" });
  await A.keyboard.press("KeyE");
  await sleep(700);
  await shot(A, "07-A-combat");
  report.moveInfoStart = startInfo;
  report.abilitiesOnCooldown = await A.locator(".ability .ab-cd").count();

  step("B joins with the room code as Weaver");
  const B = await player("B", "Kestrel");
  await B.waitForSelector(".server-status.online", { timeout: 120000 });
  await B.getByRole("button", { name: "PLAY", exact: true }).click();
  await B.locator(".hero-pill", { hasText: "WEAVER" }).click();
  await B.locator(".join-code input").fill(code);
  await B.getByRole("button", { name: "JOIN", exact: true }).click();
  report.bLocked = await enterGame(B);
  await sleep(3000);
  await shot(B, "08-in-game-B");

  step("Scoreboards list both players");
  await A.keyboard.down("Tab");
  await sleep(400);
  const boardA = await A.locator(".scoreboard").innerText();
  await shot(A, "09-scoreboard-A");
  await A.keyboard.up("Tab");
  await B.keyboard.down("Tab");
  await sleep(400);
  const boardB = await B.locator(".scoreboard").innerText();
  await B.keyboard.up("Tab");
  report.aSeesB = boardA.includes("Kestrel");
  report.bSeesA = boardB.includes("Falcon");
  report.botsInBoard = (boardA.match(/\bAI\b/g) || []).length;

  step("Chat from B reaches A");
  await B.keyboard.press("KeyT");
  await sleep(200);
  await B.keyboard.type("hello from B");
  await B.keyboard.press("Enter");
  await sleep(1200);
  report.chatSeenByA = (await A.locator(".chat-lines").innerText()).includes("hello from B");

  step("Hero switch menu");
  await A.keyboard.press("KeyH");
  await sleep(500);
  report.heroSwitchOpen = await A.locator(".hero-grid.compact").isVisible();
  await shot(A, "10-hero-switch");
  await A.keyboard.press("KeyH");
  await sleep(300);
  // Re-capture the mouse (closing the menu releases pointer lock).
  await A.mouse.click(640, 360);
  await sleep(500);
  report.heroSwitchClosed = !(await A.locator(".hero-grid.compact").isVisible());

  step("A fires Twin Lasers (X)");
  report.abilitySlotsA = await A.locator(".abilities .ability").count();
  await A.keyboard.press("KeyX");
  await sleep(500);
  await shot(A, "10b-twin-lasers");
  report.powerOnCooldown = (await A.locator(".abilities .ability .ab-cd").count()) > 0;
  await sleep(1500);

  step("A lands, walks to the nearest car and drives it");
  const pos0 = await A.evaluate(() => window.__st.pos());
  if (pos0.mode === "fly") await A.keyboard.press("KeyF");
  await sleep(2500);
  {
    // city life: pedestrians on the sidewalks and traffic on the streets
    const c = await A.evaluate(() => window.__st.city());
    report.pedestrians = c.civs;
    report.pedestriansAlive = c.alive;
    report.trafficMoving = c.moving;
    report.nearestPedestrian = c.near ? Math.round(c.near.d) : null;
    if (c.near) await A.evaluate(([x, z]) => window.__st.face(x, z), [c.near.x, c.near.z]);
    await sleep(400);
    await shot(A, "10a-street-life");
  }
  await A.keyboard.down("KeyW");
  let car = null;
  const t0 = Date.now();
  let lastD = Infinity;
  let lastT = Date.now();
  while (Date.now() - t0 < 30000) {
    car = await A.evaluate(() => window.__st.nearestCar());
    if (!car) break;
    if (car.d < 4.5) break;
    await A.evaluate(([x, z]) => window.__st.face(x, z), [car.x, car.z]);
    // not getting closer (bench, hydrant, another car): side-step around it
    // (Space would make a flyer take off)
    if (Date.now() - lastT > 1500) {
      if (car.d > lastD - 1) {
        await A.keyboard.down("KeyA");
        await sleep(600);
        await A.keyboard.up("KeyA");
      }
      lastD = car.d;
      lastT = Date.now();
    }
    await sleep(150);
  }
  await A.keyboard.up("KeyW");
  if ((await A.evaluate(() => window.__st.pos())).mode === "fly") {
    await A.keyboard.press("KeyF");
    await sleep(1500);
  }
  await sleep(300);
  report.carDistance = car ? Math.round(car.d * 10) / 10 : null;
  report.heroAtCar = await A.evaluate(() => window.__st.pos());
  report.carPrompt = await A.locator(".ctx-prompt").innerText().catch(() => "");
  await A.keyboard.press("KeyG");
  await sleep(1200);
  report.drivingCar = await A.evaluate(() => window.__st.driving());
  report.drivePanel = await A.locator(".drive-panel").isVisible();
  if (report.drivingCar >= 0) {
    // back out of the parking spot first (it may face a wall or another car)
    await A.keyboard.down("KeyS");
    await sleep(1600);
    report.carReverseSpeed = Math.round(await A.evaluate(() => window.__st.carSpeed()));
    await A.keyboard.up("KeyS");
    await A.keyboard.down("KeyW");
    await A.keyboard.down("ShiftLeft");
    let top = 0;
    for (let k = 0; k < 10; k++) {
      await sleep(300);
      top = Math.max(top, await A.evaluate(() => window.__st.carSpeed()));
    }
    report.carSpeed = Math.round(top);
    await A.keyboard.down("KeyD");
    await sleep(700);
    await shot(A, "10c-driving");
    await A.keyboard.up("KeyD");
    await A.keyboard.up("ShiftLeft");
    await A.keyboard.up("KeyW");
    await A.keyboard.down("KeyS");
    await sleep(1500);
    await A.keyboard.up("KeyS");
    await A.keyboard.press("KeyG");
    await sleep(1200);
    report.exitedCar = (await A.evaluate(() => window.__st.driving())) < 0;
  }

  step("A flies to the park launch pad and rides it to orbit");
  {
    const pad = (await A.evaluate(() => window.__st.pads())).find((p) => p.id === 0);
    // take off and climb above the rooftops so no tower is in the way
    if ((await A.evaluate(() => window.__st.pos())).mode !== "fly") await A.keyboard.press("KeyF");
    await A.keyboard.down("Space");
    const tc = Date.now();
    while (Date.now() - tc < 15000 && (await A.evaluate(() => window.__st.pos())).y < pad.y + 230) await sleep(150);
    await A.keyboard.up("Space");
    await A.keyboard.down("KeyW");
    await A.keyboard.down("ShiftLeft");
    let maxY = 0;
    let over = false;
    let sprint = true;
    const t1 = Date.now();
    while (Date.now() - t1 < 60000) {
      const p = await A.evaluate(() => window.__st.pos());
      maxY = Math.max(maxY, p.y);
      if (p.y > 1500) break;
      const d = Math.hypot(pad.x - p.x, pad.z - p.z);
      await A.evaluate(([x, z]) => window.__st.face(x, z), [pad.x, pad.z]);
      if (sprint && d < 90) {
        await A.keyboard.up("ShiftLeft");
        sprint = false;
      }
      // close in with short taps, then come straight down onto the pad
      // (hovering low over it triggers the launch)
      if (d < 30) {
        await A.keyboard.up("KeyW");
        if (d > 2) {
          await A.keyboard.down("KeyW");
          await sleep(d > 10 ? 160 : 70);
          await A.keyboard.up("KeyW");
        }
        if (d < 6 && !over) {
          await A.keyboard.down("ControlLeft");
          over = true;
        }
      }
      await sleep(120);
    }
    await A.keyboard.up("ControlLeft");
    await A.keyboard.up("KeyW");
    await A.keyboard.up("ShiftLeft");
    report.launchMaxAltitude = Math.round(maxY);
    await sleep(1500);
    await shot(A, "10d-orbit");
    report.spaceTag = await A.locator(".space-tag").count();
  }

  step("Let the city run");
  await sleep(8000);
  await shot(A, "11-A-later");
  report.fpsA = await A.locator(".fps").innerText().catch(() => "");
  report.creditsA = await A.locator(".credits-panel .credits").innerText();

  step("A leaves via pause menu");
  await A.keyboard.press("Escape");
  await sleep(500);
  const leave = A.getByRole("button", { name: /LEAVE/ });
  if (await leave.count()) {
    await leave.first().click();
    await A.waitForSelector(".main-menu", { timeout: 10000 });
    report.backToMenu = true;
  }
} catch (e) {
  errors.push(`script: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  console.log(JSON.stringify(report, null, 2));
  console.log(errors.length ? `ERRORS (${errors.length}):\n${errors.join("\n")}` : "0 console errors");
  await browser.close();
  process.exit(errors.length ? 1 : 0);
}
