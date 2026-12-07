// A line that outlives the playback watchdog is cancelled before the next line
// starts. An isolated daemon runs scratch players that ignore SIGTERM and log
// when each sound starts; the test watches each player's pid to see when it
// really stops, so overlap is measured without reaching a speaker.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const SCRATCH = mkdtempSync(join(tmpdir(), "ecko-watchdog-e2e-"));
const LOG = join(SCRATCH, "played.log");
let daemon: ReturnType<typeof Bun.spawn> | null = null;
let base = "";

function slowPlayer(name: string): string {
  const path = join(SCRATCH, `fake-${name}`);
  writeFileSync(path, `#!/bin/bash
now() { perl -MTime::HiRes=time -e 'printf "%d", time * 1000'; }
id="$$"
echo "start ${name} $id $(now)" >> "${LOG}"
trap '' TERM
sleep 1.65 &
wait $!
`);
  chmodSync(path, 0o755);
  return path;
}

async function until(cond: () => boolean | Promise<boolean>, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await cond())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(25);
  }
}

const ended = new Map<number, number>();

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function starts(): Array<{ pid: number; start: number }> {
  return readFileSync(LOG, "utf-8").trim().split("\n").filter(Boolean).map((line) => {
    const [, , pid, at] = line.split(" ");
    return { pid: Number(pid), start: Number(at) };
  });
}

function watchPlayers(): Timer {
  return setInterval(() => {
    for (const { pid } of starts()) {
      if (!ended.has(pid) && !alive(pid)) ended.set(pid, Date.now());
    }
  }, 5);
}

function windows(): Array<{ start: number; end: number }> {
  return starts()
    .filter(({ pid }) => ended.has(pid))
    .map(({ pid, start }) => ({ start, end: ended.get(pid)! }))
    .sort((a, b) => a.start - b.start);
}

beforeAll(async () => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port;
  probe.stop(true);
  base = `http://localhost:${port}`;
  const voices = JSON.parse(readFileSync(join(ROOT, "core", "voices.json"), "utf-8"));
  voices.providers.edgetts.enabled = false;
  voices.defaultProvider = "say";
  voices.fallbackOrder = ["say"];
  writeFileSync(join(SCRATCH, "voices.json"), JSON.stringify(voices));
  copyFileSync(join(ROOT, "core", "pronunciations.json"), join(SCRATCH, "pronunciations.json"));
  const config: Record<string, unknown> = {
    PORT: port,
    ECKO_AUTOMATION_ENV: "",
    VOICES_PATH: join(SCRATCH, "voices.json"),
    ECKO_PLAY_QUEUE_PLAYER_TIMEOUT_MS: 1000,
    ECKO_SAY_BIN: slowPlayer("say"),
    ECKO_AFPLAY_BIN: slowPlayer("afplay"),
    ECKO_OSASCRIPT_BIN: "/usr/bin/true",
  };
  for (const [key, file] of Object.entries({
    ECKO_MUTE_STATE_PATH: "mute.json", ECKO_MODE_STATE_PATH: "mode.json", ECKO_BANNER_STATE_PATH: "banner.json",
    ECKO_FEEDBACK_STATE_PATH: "feedback.json", ECKO_CAPTURE_STATE_PATH: "rec.json", ECKO_PLAYBACK_STATE_PATH: "playback.json",
    ECKO_AUDIO_CACHE_DIR: "audio-cache", ECKO_AUDIO_LIFECYCLE_LOG: "lifecycle.jsonl", ECKO_RESOLUTION_LOG: "resolution.jsonl",
    ECKO_VOICE_EVENTS_LOG: "voice-events.jsonl", ECKO_TTS_CACHE_DIR: "tts-cache",
  })) config[key] = join(SCRATCH, file);
  writeFileSync(join(SCRATCH, "config.json"), JSON.stringify(config));
  daemon = Bun.spawn(["bun", join(ROOT, "core", "server.ts")], {
    env: { ...process.env, ECKO_CONFIG_FILE: join(SCRATCH, "config.json"), PORT: undefined },
    stdout: "ignore",
    stderr: "ignore",
  });
  await until(async () => (await fetch(`${base}/health`).catch(() => null))?.ok === true, 15_000, "daemon up");
}, 20_000);

afterAll(async () => {
  daemon?.kill();
  await daemon?.exited;
  rmSync(SCRATCH, { recursive: true, force: true });
});

test("a line cancelled by the watchdog stops before the next line plays", async () => {
  const post = (path: string, body: unknown) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  await post("/feedback", { enabled: true });
  writeFileSync(LOG, "");
  const watcher = watchPlayers();
  for (const session of ["first", "second"]) {
    const res = await post("/notify", { message: "Ecko Test engaged. Beep, boop, bop.", slot: "done", session_id: session });
    expect(res.status).toBe(202);
  }
  await until(async () => {
    const health = await (await fetch(`${base}/health`)).json();
    return health.play_queue.depth === 0 && health.play_queue.in_flight_ms === null && windows().length >= 2;
  }, 15_000, "both lines settled");
  await until(() => starts().every(({ pid }) => ended.has(pid)), 5_000, "every player stopped");
  clearInterval(watcher);
  const played = windows();
  for (let i = 1; i < played.length; i++) {
    expect(played[i].start).toBeGreaterThanOrEqual(played[i - 1].end);
  }
}, 20_000);
