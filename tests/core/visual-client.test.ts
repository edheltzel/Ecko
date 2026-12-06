import { afterEach, describe, expect, test } from "bun:test";
import { waitFor } from "./poll.ts";

process.env.PORT = "0";
const { server } = await import("../../core/server.ts");
const base = `http://127.0.0.1:${server.port}`;
const controllers: AbortController[] = [];
const health = async () => (await fetch(`${base}/health`)).json();
const post = (path: string, body: unknown, headers = {}) => fetch(`${base}${path}`, {
  method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": crypto.randomUUID(), ...headers }, body: JSON.stringify(body),
});
const notify = (extra = {}) => post("/notify", { title: "Ecko Test", message: "Ecko Test engaged. Beep, boop, bop.", voice_enabled: false, ...extra });

async function connect(visual = true) {
  const controller = new AbortController();
  controllers.push(controller);
  const response = await fetch(`${base}/events${visual ? "?visual=1" : ""}`, { signal: controller.signal });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  const events: { name: string; data: Record<string, any> }[] = [];
  let ended = false;
  void (async () => {
    let buffer = "";
    const decoder = new TextDecoder();
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) return;
        buffer += decoder.decode(chunk.value, { stream: true });
        let end: number;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const name = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (name && data) events.push({ name, data: JSON.parse(data) });
        }
      }
    } catch {} finally { ended = true; }
  })();
  await waitFor(() => events.some(e => e.name === "state"));
  return { controller, events, get ended() { return ended; }, next: async () => {
    await waitFor(() => events.some(e => e.name === "notify"));
    return events.splice(events.findIndex(e => e.name === "notify"), 1)[0]!.data;
  } };
}

async function visualIs(route: string, reason?: string) {
  const deadline = Date.now() + 5000;
  do {
    const seen = await health();
    if (seen.visual?.route === route && (!reason || seen.visual.reason === reason)) return seen;
    await Bun.sleep(50);
  } while (Date.now() < deadline);
  throw new Error(`Expected visual ${route} ${reason ?? ""}`);
}

afterEach(async () => {
    await cleanup();
});
describe("native visual delivery", () => {
  test("authorized ack routes to app and exposes client health", async () => {
    const client = await connect();
    expect((await notify({ message: "[happy] Ecko Test", slot: "done" })).status).toBe(202);
    const event = await client.next();
    expect(event.body).toBe("Ecko Test");
    expect(event.slot).toBe("done");
    expect(Date.parse(event.expires_at)).toBeGreaterThan(Date.now());
    expect((await post(`/visual/${event.id}`, { outcome: "posted", authorization: "authorized", listed: true })).status).toBe(200);
    const state = await visualIs("app");
    expect(state.visual.outcome).toBe("posted");
    expect(state.visual_client).toMatchObject({ connected: true, authorization: "authorized" });
    expect(state.visual_client.last_ack_at).toBeString();
  });

  for (const outcome of ["denied", "failed", "expired"]) {
    test(`${outcome} ack falls back immediately`, async () => {
      const client = await connect();
      await notify();
      const event = await client.next();
      expect((await post(`/visual/${event.id}`, { outcome, authorization: "denied", detail: "test" })).status).toBe(200);
      expect((await visualIs("osascript", `app-${outcome}`)).visual.outcome).toBe("posted");
    });
  }

  test("timeout falls back and rejects late and duplicate acknowledgements", async () => {
    const client = await connect();
    await notify();
    const event = await client.next();
    await visualIs("osascript", "app-timeout");
    expect((await post(`/visual/${event.id}`, { outcome: "posted" })).status).toBe(409);
    expect((await post(`/visual/${event.id}`, { outcome: "expired" })).status).toBe(409);
  });

  test("disconnect fails all pending requests over", async () => {
    const client = await connect();
    await notify();
    const event = await client.next();
    client.controller.abort();
    await visualIs("osascript", "app-disconnected");
    expect((await post(`/visual/${event.id}`, { outcome: "posted" })).status).toBe(409);
  });

  test("only the newest visual subscriber gets notify; state-only readers do not", async () => {
    const old = await connect();
    const plain = await connect(false);
    const current = await connect();
    old.controller.abort();
    await notify();
    const event = await current.next();
    expect(old.events.some(e => e.name === "notify")).toBe(false);
    expect(plain.events.some(e => e.name === "notify")).toBe(false);
    expect((await post(`/visual/${event.id}`, { outcome: "posted", authorization: "authorized" })).status).toBe(200);
  });

  test("replacing a client fails its pending requests over", async () => {
    const old = await connect();
    await notify();
    const event = await old.next();
    await connect();
    await visualIs("osascript", "app-disconnected");
    expect((await post(`/visual/${event.id}`, { outcome: "posted" })).status).toBe(409);
  });

  test("foreign origins cannot subscribe or acknowledge", async () => {
    expect((await fetch(`${base}/events?visual=1`, { headers: { Origin: "https://evil.example" } })).status).toBe(403);
    expect((await post(`/visual/${crypto.randomUUID()}`, { outcome: "posted" }, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await post(`/visual/${crypto.randomUUID()}`, { outcome: "posted" }, { Host: "evil.example" })).status).toBe(403);
  });

  test("acks validate bodies, preserve pending work, and do not share notify limits", async () => {
    const client = await connect();
    await notify();
    const event = await client.next();
    expect((await post(`/visual/${event.id}`, { outcome: "unknown" })).status).toBe(400);
    expect((await post(`/visual/${event.id}`, { outcome: "posted", authorization: "garbage" })).status).toBe(400);
    for (let n = 0; n < 15; n++) {
      expect((await post(`/visual/${crypto.randomUUID()}`, { outcome: "posted" }, { "X-Forwarded-For": "visual-budget" })).status).toBe(404);
    }
    expect((await post(`/visual/${event.id}`, { outcome: "posted", authorization: "authorized" })).status).toBe(200);
    expect((await post(`/visual/${event.id}`, { outcome: "posted" })).status).toBe(200);
  });

  test("native marker and banner switch bypass the app", async () => {
    const client = await connect();
    await notify({ visual_delivery: "native" });
    expect((await health()).visual.route).toBe("native");
    await post("/banner", { enabled: false });
    await notify();
    expect((await health()).visual.outcome).toBe("disabled");
    expect(client.events.some(e => e.name === "notify")).toBe(false);
  });
    test("focus hints are forwarded only after validation", async () => {
      const client = await connect();
      const focus = { app: "com.apple.Terminal", herdr: { socket: "/Users/test/.config/herdr/sessions/a/herdr.sock", pane_id: "pane-12" }, tmux: { pane: "%1" } };
      expect((await notify({ focus })).status).toBe(202);
      const event = await client.next();
      expect(event.focus).toEqual(focus);
      await post(`/visual/${event.id}`, { outcome: "posted", authorization: "authorized" });
      for (const invalid of [null, [], { app: "com.apple.Terminal;open" }, { tmux: { pane: "%1;open" } }, { herdr: { socket: "/tmp/a", pane_id: "../pane" } }]) {
        expect((await notify({ focus: invalid })).status).toBe(400);
      }
      expect(client.events.some(e => e.name === "notify")).toBe(false);
    });
});
describe("visual subscription browser boundary", () => {
  const browserHeaders: Record<string, string>[] = [
    { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "empty" },
    { "Sec-Fetch-Site": "same-site", "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "empty" },
    { "Sec-Fetch-Site": "none", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" },
    { "Sec-Fetch-Mode": "no-cors" },
    { "Sec-Fetch-Dest": "image" },
    { Origin: "null" },
    { Origin: "" },
    { Origin: "http://127.0.0.1:12345" },
  ];
  for (const headers of browserHeaders) {
    test(`browser headers cannot displace or ack a native client: ${JSON.stringify(headers)}`, async () => {
      const client = await connect();
      const controller = new AbortController();
      controllers.push(controller);
      const response = await fetch(`${base}/events?visual=1`, { headers, signal: controller.signal });
      controller.abort();
      expect(response.status).toBe(403);
      await notify();
      const event = await client.next();
      expect((await post(`/visual/${event.id}`, { outcome: "posted" }, headers)).status).toBe(403);
      expect((await post(`/visual/${event.id}`, { outcome: "posted", authorization: "authorized" })).status).toBe(200);
      expect(client.ended).toBe(false);
      await visualIs("app");
    });
  }

  test("same-origin browser metadata is allowed on subscribe and ack", async () => {
    const headers = { Origin: base, "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "empty" };
    const controller = new AbortController();
    controllers.push(controller);
    const response = await fetch(`${base}/events?visual=1`, { headers, signal: controller.signal });
    expect(response.status).toBe(200);
    expect((await post(`/visual/${crypto.randomUUID()}`, { outcome: "posted" }, headers)).status).toBe(404);
    controller.abort();
  });

  test("displacing a visual client ends its stream but leaves dashboard streams open", async () => {
    const old = await connect();
    const dashboard = await connect(false);
    const current = await connect();
    await waitFor(() => old.ended, 1000, "displaced visual stream EOF");
    expect(dashboard.ended).toBe(false);
    old.controller.abort();
    await notify();
    const event = await current.next();
    expect((await post(`/visual/${event.id}`, { outcome: "posted", authorization: "authorized" })).status).toBe(200);
    await visualIs("app");
  });
});

describe("visual acknowledgement browser boundary", () => {
  for (const headers of [
    { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "empty" },
    { "Sec-Fetch-Site": "same-site", "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "empty" },
    { "Sec-Fetch-Mode": "no-cors" },
    { "Sec-Fetch-Dest": "empty" },
  ]) {
    test(`originless browser ack preserves pending native delivery: ${JSON.stringify(headers)}`, async () => {
      const client = await connect();
      await notify();
      const event = await client.next();
      expect((await post(`/visual/${event.id}`, { outcome: "posted" }, headers)).status).toBe(403);
      expect((await post(`/visual/${event.id}`, { outcome: "posted", authorization: "authorized" })).status).toBe(200);
      await visualIs("app");
    });
  }
});
async function cleanup() {
  controllers.splice(0).forEach(c => c.abort());
  await post("/banner", { enabled: true });
  for (let n = 0; n < 20; n++) {
    if (!(await health()).visual_client?.connected) return;
    await Bun.sleep(25);
  }
  throw new Error("Visual client did not disconnect");
}
