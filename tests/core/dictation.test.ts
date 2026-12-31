import { afterAll, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { dictationRequest } from "../../core/dictation";
import { idleCapture, captureReservationView, markPlaybackCompleted, releaseCaptureReservationById, trackPlayback } from "../../core/playback-reservation";

const scratch = dirname(process.env.ECKO_CONFIG_FILE!);
const priorCapture = process.env.ECKO_CAPTURE_STATE_PATH!;
const priorMute = process.env.ECKO_MUTE_STATE_PATH!;
process.env.ECKO_CAPTURE_STATE_PATH = join(scratch, "dictation-test-external.json");
process.env.ECKO_MUTE_STATE_PATH = join(scratch, "dictation-test-mute.json");
afterAll(() => {
  process.env.ECKO_CAPTURE_STATE_PATH = priorCapture;
  process.env.ECKO_MUTE_STATE_PATH = priorMute;
});

process.env.PORT = "0";
const { server } = await import("../../core/server");
const base = "http://127.0.0.1:" + server.port;
const headers = { "Content-Type": "application/json", "X-Ecko-Local": "1" };
const settings = "/dashboard/dictation";
const idle = "/capture/idle";
const post = (body: object, path = idle, extra = {}) => fetch(base + path, {
  method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body),
});
const attempt = () => ({ id: crypto.randomUUID(), pid: process.pid });

test("private vocabulary is bounded and usage counts a granted final only once", async () => {
  expect((await post({}, settings, { Origin: "https://example.org" })).status).toBe(403);
  expect((await post({}, settings, { "X-Ecko-Local": "" })).status).toBe(403);
  const initial = await (await post({}, settings)).json();
  expect(initial).toEqual({ shortcut: "rightOption", vocabulary: [], words: 0, appearance: "original", accent: "neutral", afterDictation: "review", cleanup: false });
  const save = { shortcut: "rightControl", vocabulary: ["Ecko", "Atlas"] };
  expect((await post({ ...save, vocabulary: Array(101).fill("x") }, settings)).status).toBe(400);
  expect((await post({ ...save, shortcut: "x" }, settings)).status).toBe(400);
  expect((await post({ ...save, words: 999 }, settings)).status).toBe(400);
  expect((await post(save, settings)).status).toBe(200);
  const owner = attempt();
  const request = (action: string, words = 0) => post({ ...owner, action, words });
  try {
    expect((await request("acquire")).status).toBe(200);
    expect(captureReservationView()).toEqual({ held: true });
    expect((await request("check")).status).toBe(200);
    expect((await post({ ...attempt(), action: "acquire" })).status).toBe(409);
    expect((await post({ ...attempt(), action: "release", words: 7 })).status).toBe(409);
    expect((await request("release", 4)).status).toBe(200);
    expect((await request("release", 4)).status).toBe(409);
    const path = join(dirname(process.env.ECKO_CONFIG_FILE!), "dictation.json");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ ...save, words: 4, appearance: "original", accent: "neutral", afterDictation: "review", cleanup: false });
    writeFileSync(path, JSON.stringify({ ...save, words: 4 }));
    expect(await (await post({}, settings)).json()).toEqual({ ...save, words: 4, appearance: "original", accent: "neutral", afterDictation: "review", cleanup: false });
    for (const invalid of [{ appearance: "invalid" }, { accent: null }, { afterDictation: "send" }, { cleanup: "true" }, { words: 0 }, { foo: "value" }]) {
      expect((await post(invalid, settings)).status).toBe(400);
    }
    expect((await post({ appearance: "aurora" }, settings)).status).toBe(200);
    for (const afterDictation of ["copy", "insert"]) {
      expect((await post({ afterDictation }, settings)).status).toBe(200);
      expect((await (await post({}, settings)).json()).afterDictation).toBe(afterDictation);
    }
    expect((await post({ accent: "mint", afterDictation: "paste", cleanup: true }, settings)).status).toBe(200);
    expect(await (await post({ ...save, shortcut: "leftControl" }, settings)).json()).toEqual({
      vocabulary: save.vocabulary, shortcut: "leftControl", words: 4, appearance: "aurora", accent: "mint", afterDictation: "paste", cleanup: true,
    });
  } finally { await request("release"); }
});

test("lost responses, mic mute, active guard, and a completed question prevent an idle grant", async () => {
  const owner = attempt();
  const request = () => post({ ...owner, action: "acquire" });
  const question = crypto.randomUUID();
  const guard = process.env.ECKO_CAPTURE_STATE_PATH!;
  try {
    trackPlayback(question, { reservation_id: question, owner_pid: process.pid, lease_ms: 5000 });
    markPlaybackCompleted(question, true);
    expect((await request()).status).toBe(409);
    expect(releaseCaptureReservationById(question).matched).toBe(true);
    writeFileSync(guard, JSON.stringify({ state: "recording", pid: process.pid, updated_at: new Date().toISOString() }));
    expect((await request()).status).toBe(409);
    writeFileSync(guard, "{}");
    await post({ muted: true, scope: "mic" }, "/mute");
    expect((await request()).status).toBe(409);
    await post({ muted: false }, "/mute");
    expect((await post({ ...owner, action: "release" })).status).toBe(200);
    expect((await request()).status).toBe(409);
  } finally {
    releaseCaptureReservationById(question);
    await post({ ...owner, action: "release" });
    writeFileSync(guard, "{}");
    await post({ muted: false }, "/mute");
  }
});

test("an idle grant rejects aliases of the private guard before the host can write", async () => {
  const previous = process.env.ECKO_CAPTURE_STATE_PATH!;
  const local = process.env.ECKO_CONFIG_FILE! + ".dictation-capture.json";
  const parent = join(scratch, "linked-parent");
  const link = join(scratch, "linked-guard");
  const hard = join(scratch, "hard-guard");
  const acquire = async (external: string) => {
    process.env.ECKO_CAPTURE_STATE_PATH = external;
    const owner = attempt();
    try {
      return (await post({ ...owner, action: "acquire" })).status;
    } finally {
      await post({ ...owner, action: "release" });
    }
  };
  try {
    symlinkSync(scratch, parent, "dir");
    symlinkSync(local, link);
    const paths = [local, scratch + "/./" + basename(local), join(parent, basename(local)), link];
    if (process.platform === "darwin") paths.push(join(scratch, basename(local).toUpperCase()));
    const absent = [];
    for (const path of paths) absent.push(await acquire(path));
    expect(existsSync(local)).toBe(false);
    writeFileSync(local, "{}", { flag: "wx" });
    linkSync(local, hard);
    const present = [];
    for (const path of [...paths, hard]) present.push(await acquire(path));
    expect(readFileSync(local, "utf8")).toBe("{}");
    expect(absent).toEqual(paths.map(() => 409));
    expect(present).toEqual([...paths, hard].map(() => 409));
  } finally {
    process.env.ECKO_CAPTURE_STATE_PATH = previous;
    for (const path of [parent, link, hard, local]) {
      try { unlinkSync(path); } catch {}
    }
  }
});

test("an external capture during dictation revokes checks without overwriting either guard", async () => {
  const owner = attempt();
  const external = process.env.ECKO_CAPTURE_STATE_PATH!;
  const local = process.env.ECKO_CONFIG_FILE! + ".dictation-capture.json";
  const recording = JSON.stringify({ state: "recording", pid: process.pid, updated_at: new Date().toISOString() });
  try {
    const grant = await (await post({ ...owner, action: "acquire" })).json();
    expect(grant.guard).toBe(local);
    expect(grant.expires).toBeGreaterThan(Date.now());
    expect(grant.expires).toBeLessThanOrEqual(Date.now() + 60_000);
    writeFileSync(local, recording);
    expect((await post({ ...owner, action: "check" })).status).toBe(200);
    writeFileSync(external, recording);
    expect((await post({ ...owner, action: "check" })).status).toBe(409);
    writeFileSync(local, "{}");
    await post({ ...owner, action: "release" });
    expect(readFileSync(external, "utf8")).toBe(recording);
  } finally {
    writeFileSync(external, "{}");
    writeFileSync(local, "{}");
    await post({ ...owner, action: "release" });
  }
});

test("expired grants are not renewable and idle cleanup floods are bounded independently of converse", () => {
  const realNow = Date.now;
  let now = realNow() - 600_000;
  Date.now = () => now;
  const { id, pid } = attempt();
  try {
    expect(idleCapture("acquire", id, pid)).toBe(now + 60_000);
    now += 60_001;
    expect(idleCapture("check", id, pid)).toBeNull();
    for (let i = 0; i < 520; ++i) idleCapture("release", crypto.randomUUID(), pid);
    expect(idleCapture("acquire", id, pid)).toBeNull();
    now += 60_001;
    expect(idleCapture("acquire", id, pid)).toBe(now + 60_000);
  } finally {
    idleCapture("release", id, pid);
    Date.now = realNow;
  }
});

test("a rejected release word count keeps the grant for a valid retry", async () => {
  const owner = attempt();
  try {
    expect((await post({ ...owner, action: "acquire" })).status).toBe(200);
    expect((await post({ ...owner, action: "release", words: -1 })).status).toBe(400);
    expect(captureReservationView()).toEqual({ held: true });
    expect((await post({ ...owner, action: "release", words: 0 })).status).toBe(200);
  } finally { await post({ ...owner, action: "release" }); }
});

const direct = (config: string, body: object, isSettings = false) => {
  const text = JSON.stringify(body);
  return dictationRequest(new Request("http://localhost/", {
    method: "POST", body: text, headers: { "Content-Type": "application/json", "Content-Length": String(text.length) },
  }), isSettings, config, () => false);
};

test("an alias through a missing config folder or a dangling link is refused before acquisition", async () => {
  const previous = process.env.ECKO_CAPTURE_STATE_PATH!;
  const dir = mkdtempSync(join(scratch, "alias-"));
  const real = join(dir, "real");
  const alias = join(dir, "alias");
  mkdirSync(real);
  symlinkSync(real, alias, "dir");
  symlinkSync(join(dir, "nowhere"), join(dir, "dangling"), "dir");
  const config = join(real, "missing", "config.json");
  const statuses = [];
  try {
    for (const external of [join(alias, "missing", "config.json.dictation-capture.json"), join(dir, "dangling", "capture.json")]) {
      process.env.ECKO_CAPTURE_STATE_PATH = external;
      const owner = attempt();
      statuses.push((await direct(config, { ...owner, action: "acquire" })).status);
      await direct(config, { ...owner, action: "release" });
    }
    expect(statuses).toEqual([409, 409]);
    expect(existsSync(join(real, "missing"))).toBe(false);
  } finally {
    process.env.ECKO_CAPTURE_STATE_PATH = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("settings and guard paths stay separate through symlinks and parent traversal", async () => {
  const previous = process.env.ECKO_CAPTURE_STATE_PATH!;
  const dir = mkdtempSync(join(scratch, "external-"));
  const config = join(dir, "real", "config.json");
  const owner = attempt();
  try {
    mkdirSync(join(dir, "real", "child"), { recursive: true });
    symlinkSync(join(dir, "real", "child"), join(dir, "alias"), "dir");
    process.env.ECKO_CAPTURE_STATE_PATH = join(dir, "real", "dictation.json");
    expect((await direct(config, { cleanup: true }, true)).status).toBe(409);
    expect(existsSync(process.env.ECKO_CAPTURE_STATE_PATH)).toBe(false);
    process.env.ECKO_CAPTURE_STATE_PATH = dir + "/alias/../config.json.dictation-capture.json";
    expect((await direct(config, { ...owner, action: "acquire" })).status).toBe(409);
  } finally {
    process.env.ECKO_CAPTURE_STATE_PATH = previous;
    await direct(config, { ...owner, action: "release" });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pipe at the preferences path cannot hang the settings reader", () => {
  const dir = mkdtempSync(join(scratch, "pipe-"));
  const fifo = join(dir, "dictation.json");
  try {
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
    const result = Bun.spawnSync([process.execPath, "-e",
      `import { dictationRequest } from "./core/dictation";
       const req = new Request("http://localhost/", { method: "POST", body: "{}", headers: { "Content-Length": "2" } });
       const response = await dictationRequest(req, true, process.env.ECKO_CONFIG_FILE, () => false);
       console.log(response.status);`], {
      cwd: join(import.meta.dir, "../.."), timeout: 3000,
      env: { ...process.env, ECKO_CONFIG_FILE: join(dir, "config.json"), ECKO_CAPTURE_STATE_PATH: fifo },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString().trim()).toBe("500");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a missing ancestor cannot mask a future guard alias through parent traversal", async () => {
  const previous = process.env.ECKO_CAPTURE_STATE_PATH!;
  const dir = mkdtempSync(join(scratch, "prospective-"));
  try {
    symlinkSync(join(dir, "new"), join(dir, "linked"), "dir");
    process.env.ECKO_CAPTURE_STATE_PATH = dir + "/new/../linked/dictation.json";
    expect((await direct(join(dir, "new/config.json"), { cleanup: true }, true)).status).toBe(409);
    expect(existsSync(join(dir, "new"))).toBe(false);
  } finally {
    process.env.ECKO_CAPTURE_STATE_PATH = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unresolved external guard cannot strand a grant or block settings reads", async () => {
  const previous = process.env.ECKO_CAPTURE_STATE_PATH!;
  const dir = mkdtempSync(join(scratch, "guard-release-"));
  const config = join(dir, "config.json");
  const external = join(dir, "external");
  const owner = attempt();
  try {
    process.env.ECKO_CAPTURE_STATE_PATH = external;
    expect((await direct(config, { ...owner, action: "acquire" })).status).toBe(200);
    symlinkSync(join(dir, "missing"), external);
    expect((await direct(config, { ...owner, action: "release", words: 2 })).status).toBe(409);
    expect(captureReservationView()).toEqual({ held: false });
    expect((await direct(config, {}, true)).status).toBe(200);
    expect((await direct(config, { cleanup: true }, true)).status).toBe(409);
    expect(existsSync(join(dir, "dictation.json"))).toBe(false);
  } finally {
    process.env.ECKO_CAPTURE_STATE_PATH = previous;
    await direct(config, { ...owner, action: "release" });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("settings storage never overwrites a config file named dictation.json", async () => {
  const dir = mkdtempSync(join(scratch, "collide-"));
  const config = join(dir, "dictation.json");
  writeFileSync(config, '{"PORT":3246}');
  try {
    expect((await direct(config, {}, true)).status).toBe(409);
    expect((await direct(config, { shortcut: "leftControl" }, true)).status).toBe(409);
    expect((await direct(config, { ...attempt(), action: "release", words: 3 })).status).toBe(409);
    expect(readFileSync(config, "utf8")).toBe('{"PORT":3246}');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
