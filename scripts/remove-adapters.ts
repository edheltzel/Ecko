#!/usr/bin/env bun
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { harnessById } from "../shared/extension.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const check = process.argv.includes("--check");
const scripts = [...new Set(process.argv.slice(2).filter((arg) => arg !== "--check"))].flatMap((id) => {
  const harness = harnessById(id);
  if (!harness) throw new Error(`Unknown installed adapter: ${id}`);
  return harness.reconcile.map(({ script }) => script);
});
let pending = false;
for (const script of scripts) {
  const result = Bun.spawnSync([process.execPath, join(root, script), "--remove", "--check"], { cwd: process.cwd(), stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0 && result.exitCode !== 3) process.exit(result.exitCode || 2);
  pending ||= result.exitCode === 3;
}
if (check) process.exit(pending ? 3 : 0);
for (const script of scripts) {
  const result = Bun.spawnSync([process.execPath, join(root, script), "--remove"], { cwd: process.cwd(), stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) process.exit(result.exitCode || 2);
}
