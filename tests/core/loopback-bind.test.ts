import { expect, test } from "bun:test";
import { networkInterfaces } from "node:os";

process.env.PORT = "0";
const { server } = await import("../../core/server.ts");

test("the daemon listens on loopback only", async () => {
  const port = (server as any).port;
  expect((await fetch(`http://127.0.0.1:${port}/health`)).ok).toBe(true);
  expect((await fetch(`http://localhost:${port}/health`)).ok).toBe(true);
  const lan = Object.values(networkInterfaces()).flat().find((a) => a && a.family === "IPv4" && !a.internal);
  if (!lan) return;
  await expect(fetch(`http://${lan.address}:${port}/health`, { signal: AbortSignal.timeout(2000) })).rejects.toThrow();
});
