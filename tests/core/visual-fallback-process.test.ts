import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("isolated daemon posts no fallback after app ack and exactly one per negative, timeout, or disconnected request", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "ecko-visual-process-"));
  const root = resolve(import.meta.dir, "../..");
  const controller = new AbortController();
  let child: ReturnType<typeof Bun.spawn> | undefined;
  try {
    const recorder = join(scratch, "banner");
    const record = join(scratch, "banners");
    writeFileSync(recorder, `#!/bin/bash\nprintf 'banner\\n' >> ${JSON.stringify(record)}\n`, { mode: 0o755 });
    const config: Record<string, unknown> = { ECKO_OSASCRIPT_BIN: recorder, ECKO_VISUAL_ACK_TIMEOUT_MS: 200, ECKO_AUTOMATION_ENV: "", VOICES_PATH: join(scratch, "voices.json") };
    for (const key of ["MUTE_STATE_PATH", "MODE_STATE_PATH", "BANNER_STATE_PATH", "FEEDBACK_STATE_PATH", "CAPTURE_STATE_PATH", "PLAYBACK_STATE_PATH", "AUDIO_LIFECYCLE_LOG", "RESOLUTION_LOG", "AUDIO_CACHE_DIR", "TTS_CACHE_DIR"]) config[`ECKO_${key}`] = join(scratch, key);
    const voices = await Bun.file(join(root, "core/voices.json")).json();
    for (const provider of Object.values(voices.providers) as { enabled: boolean }[]) provider.enabled = false;
    writeFileSync(join(scratch, "voices.json"), JSON.stringify(voices));
    writeFileSync(join(scratch, "config.json"), JSON.stringify(config));
    child = Bun.spawn([process.execPath, "-e", `const { server } = await import(${JSON.stringify(join(root, "core/server.ts"))}); console.log("VISUAL_TEST_PORT=" + server.port);`], {
      cwd: root, env: { ...process.env, PORT: "0", ECKO_CONFIG_FILE: join(scratch, "config.json"), HOME: scratch }, stdout: "pipe", stderr: "pipe",
    });
    const output = (child.stdout as ReadableStream<Uint8Array>).getReader();
    let text = "";
    let port: string | undefined;
    while (!port) {
      const chunk = await output.read();
      if (chunk.done) throw new Error(`Scratch core exited: ${text}`);
      text += new TextDecoder().decode(chunk.value);
      port = /VISUAL_TEST_PORT=(\d+)/.exec(text)?.[1];
    }
    const base = `http://127.0.0.1:${port}`;
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const response = await fetch(`${base}/events?visual=1`, { signal: controller.signal });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const next = async () => {
      while (true) {
        const end = buffer.indexOf("\n\n");
        if (end >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (!block.startsWith("event: notify\n")) continue;
          return JSON.parse(block.split("\ndata: ")[1]!);
        }
        const chunk = await reader.read();
        if (chunk.done) throw new Error("Scratch visual stream closed");
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    };
    const notify = async () => {
      expect((await post("/notify", { message: "Ecko Test engaged. Beep, boop, bop.", voice_enabled: false })).status).toBe(202);
      return next();
    };
    const count = () => existsSync(record) ? readFileSync(record, "utf8").trim().split("\n").length : 0;
    const waitCount = async (expected: number) => {
      for (let n = 0; n < 100 && count() < expected; n++) await Bun.sleep(10);
      expect(count()).toBe(expected);
    };
    const first = await notify();
    expect((await post(`/visual/${first.id}`, { outcome: "posted", authorization: "authorized" })).status).toBe(200);
    await Bun.sleep(250);
    expect(count()).toBe(0);
    const denied = await notify();
    expect((await post(`/visual/${denied.id}`, { outcome: "denied", authorization: "denied" })).status).toBe(200);
    await waitCount(1);
    const timed = await notify();
    await waitCount(2);
    expect((await post(`/visual/${timed.id}`, { outcome: "posted" })).status).toBe(409);
    await notify();
    await notify();
    controller.abort();
    await waitCount(4);
    await Bun.sleep(250);
    expect(count()).toBe(4);
  } finally {
    controller.abort();
    child?.kill();
    if (child) await child.exited;
    rmSync(scratch, { recursive: true, force: true });
  }
}, 15000);
