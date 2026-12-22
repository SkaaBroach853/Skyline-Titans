// `npm run dev`: runs the game server (tsx watch, :2600) and the Vite client
// (:5180) together with prefixed output. Ctrl+C stops both.
import { spawn } from "node:child_process";

const procs = [
  { name: "server", color: "\x1b[35m", args: ["run", "dev", "-w", "server"] },
  { name: "client", color: "\x1b[36m", args: ["run", "dev", "-w", "client"] },
];
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const children = [];
let stopping = false;

function pipe(stream, prefix) {
  let buf = "";
  stream.on("data", (chunk) => {
    buf += chunk.toString();
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? "";
    for (const line of lines) process.stdout.write(`${prefix} ${line}\n`);
  });
}

for (const p of procs) {
  const child = spawn(npm, p.args, { stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32", env: { ...process.env, FORCE_COLOR: "1" } });
  const prefix = `${p.color}[${p.name}]\x1b[0m`;
  pipe(child.stdout, prefix);
  pipe(child.stderr, prefix);
  child.on("exit", (code) => {
    process.stdout.write(`${prefix} exited with code ${code}\n`);
    if (!stopping) stop(code ?? 1);
  });
  children.push(child);
}

console.log("\n  SKYLINE TITANS — dev\n  game    http://localhost:5180\n  server  ws://localhost:2600  (health: http://localhost:2600/api/health)\n");

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const c of children) {
    if (c.exitCode !== null) continue;
    if (process.platform === "win32") spawn("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" });
    else c.kill("SIGINT");
  }
  setTimeout(() => process.exit(code), 500);
}

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
