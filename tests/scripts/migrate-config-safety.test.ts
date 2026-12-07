import { afterEach, expect, test } from "bun:test";
import { realpathSync, statSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "../..");
const homes: string[] = [];

function put(path: string, contents: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
}

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "ecko-migration-safety-"));
  homes.push(home);
  for (const [name, body] of Object.entries({
    bun: `exec ${JSON.stringify(process.execPath)} "$@"`,
    curl: "exit 0",
    launchctl: 'case "$1" in list) echo "111 0 com.ecko" ;; esac\nexit 0',
    lsof: "exit 1",
    sleep: "exit 0",
  })) {
    const path = join(home, "bin", name);
    put(path, `#!/bin/bash\n${body}\n`);
    chmodSync(path, 0o755);
  }
  return {
    home,
    legacy: join(home, ".config/echo"),
    current: join(home, ".config/ecko"),
    run(install = true, overrides: Record<string, string> = {}) {
      const result = Bun.spawnSync(install
        ? ["bash", join(repo, "scripts/install.sh"), "--adapter", "none"]
        : [process.execPath, join(repo, "scripts/migrate-config.ts")], {
        cwd: home,
        env: { HOME: home, PATH: `${home}/bin:/bin:/usr/bin:/usr/sbin:/sbin`, ECKO_SKIP_WORKSPACE_LINK: "1", PORT: "18968", ...overrides },
        stdout: "pipe",
        stderr: "pipe",
      });
      return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
    },
  };
}

afterEach(() => {
  for (const home of homes.splice(0)) {
    const current = join(home, ".config/ecko");
    if (existsSync(current) && !lstatSync(current).isSymbolicLink()) chmodSync(current, 0o755);
    rmSync(home, { recursive: true, force: true });
  }
});

test("backup symlinks never overwrite the Echo original and a unique backup is reported", () => {
  const f = fixture();
  const original = '{"ECHO_DEFAULT_TITLE":"Legacy original"}';
  const current = '{"ECHO_DEFAULT_TITLE":"Current"}';
  put(join(f.legacy, "config.json"), original);
  put(join(f.current, "config.json"), current);
  symlinkSync("../echo/config.json", join(f.current, "config.json.bak"));
  const result = f.run(false);
  expect(readFileSync(join(f.legacy, "config.json"), "utf8")).toBe(original);
  expect(result.code).toBe(0);
  expect(JSON.parse(readFileSync(join(f.current, "config.json"), "utf8"))).toEqual({ ECKO_DEFAULT_TITLE: "Current" });
  const backup = readdirSync(f.current).find(name => name.startsWith("config.json.bak."));
  expect(backup).toBeDefined();
  expect(readFileSync(join(f.current, backup!), "utf8")).toBe(current);
  expect(result.output).toContain(join(f.current, backup!));
  expect(lstatSync(join(f.current, "config.json.bak")).isSymbolicLink()).toBe(true);
});

test("external config selectors cannot bypass validation of the copied config directory", () => {
  const f = fixture();
  put(join(f.legacy, "config.json"), '{"ECHO_DEFAULT_TITLE":"Legacy"}');
  put(join(f.legacy, ".env"), "ELEVENLABS_API_KEY=scratch-secret\n");
  const support = join(f.home, "Library/Application Support/echo");
  mkdirSync(support, { recursive: true });
  symlinkSync(support, f.current);
  const selected = join(f.home, "selected/config.json");
  put(selected, '{"ECKO_DEFAULT_TITLE":"Selected"}');
  const result = f.run(true, { ECKO_CONFIG_FILE: selected });
  expect(readdirSync(support)).toEqual([]);
  expect(result.code).toBe(1);
  expect(result.output).toContain("Refusing config migration");
  expect(existsSync(join(f.home, "Library/Application Support/ecko"))).toBe(false);
});

test("legacy config symlinks into Echo storage are copied as Ecko files and leave Echo untouched", () => {
  const f = fixture();
  const original = '{"ECHO_DEFAULT_TITLE":"Untouched"}';
  put(join(f.legacy, "selected.json"), original);
  put(join(f.legacy, ".env"), "ECHO_DEFAULT_TITLE=Legacy\n");
  symlinkSync(join(f.legacy, "selected.json"), join(f.legacy, "config.json"));
  const result = f.run();
  expect(result.code).toBe(0);
  expect(lstatSync(join(f.current, "config.json")).isSymbolicLink()).toBe(false);
  expect(JSON.parse(readFileSync(join(f.current, "config.json"), "utf8"))).toEqual({ ECKO_DEFAULT_TITLE: "Untouched" });
  expect(readFileSync(join(f.legacy, "selected.json"), "utf8")).toBe(original);
  expect(lstatSync(join(f.legacy, "config.json")).isSymbolicLink()).toBe(true);
});

test("read-only copy destinations gracefully skip migration without partial files", () => {
  const f = fixture();
  put(join(f.legacy, "config.json"), '{"ECHO_DEFAULT_TITLE":"Legacy"}');
  put(join(f.legacy, ".env"), "ECHO_DEFAULT_TITLE=Legacy\n");
  mkdirSync(f.current, { recursive: true });
  chmodSync(f.current, 0o555);
  const result = f.run();
  expect(result.code).toBe(0);
  expect(result.output).toContain("Skipping config migration");
  expect(readdirSync(f.current)).toEqual([]);
  expect(readdirSync(dirname(f.current)).sort()).toEqual(["echo", "ecko"]);
});

test("dangling nested Echo links are skipped and nothing is written into Echo support storage", () => {
  const f = fixture();
  put(join(f.legacy, "config.json"), '{"ECHO_DEFAULT_TITLE":"Legacy"}');
  mkdirSync(join(f.legacy, "nested"));
  const support = join(f.home, "Library/Application Support/echo");
  mkdirSync(support, { recursive: true });
  symlinkSync(join(support, "missing.json"), join(f.legacy, "nested/state.json"));
  const result = f.run(false);
  expect(result.code).toBe(0);
  expect(existsSync(join(f.current, "nested/state.json"))).toBe(false);
  expect(readdirSync(support)).toEqual([]);
});

test("existing backups are preserved across later migrations", () => {
  const f = fixture();
  put(join(f.current, "config.json"), '{"ECHO_DEFAULT_TITLE":"Current"}');
  put(join(f.current, "config.json.bak"), "first backup");
  const result = f.run(false);
  expect(result.code).toBe(0);
  expect(readFileSync(join(f.current, "config.json.bak"), "utf8")).toBe("first backup");
  expect(readdirSync(f.current).filter(name => name.startsWith("config.json.bak.")).length).toBe(1);
});

test("ordinary Echo config directories migrate once and keep dotfiles and originals", () => {
  const f = fixture();
  const original = '{"ECHO_DEFAULT_TITLE":"Legacy","PORT":18969}';
  put(join(f.legacy, "config.json"), original);
  put(join(f.legacy, ".env"), "ELEVENLABS_API_KEY=scratch-secret\n");
  put(join(f.legacy, "nested/retained.txt"), "retained");
  expect(f.run().code).toBe(0);
  expect(readFileSync(join(f.legacy, "config.json"), "utf8")).toBe(original);
  expect(readFileSync(join(f.current, "config.json.bak"), "utf8")).toBe(original);
  expect(JSON.parse(readFileSync(join(f.current, "config.json"), "utf8"))).toEqual({ ECKO_DEFAULT_TITLE: "Legacy", PORT: 18969 });
  expect(readFileSync(join(f.current, ".env"), "utf8")).toBe("ELEVENLABS_API_KEY=scratch-secret\n");
  expect(readFileSync(join(f.current, "nested/retained.txt"), "utf8")).toBe("retained");
  expect(f.run().code).toBe(0);
  expect(readdirSync(f.current).sort()).toEqual([".env", "config.json", "config.json.bak", "nested"]);
});

test("an external config link is copied into Ecko without rewriting its target", () => {
  const f = fixture();
  const selected = join(f.home, "selected/config.json");
  const original = '{"ECHO_DEFAULT_TITLE":"Selected"}';
  put(selected, original);
  mkdirSync(f.legacy, { recursive: true });
  symlinkSync(selected, join(f.legacy, "config.json"));
  const result = f.run(false);
  expect(result.code).toBe(0);
  expect(lstatSync(join(f.current, "config.json")).isSymbolicLink()).toBe(false);
  expect(JSON.parse(readFileSync(join(f.current, "config.json"), "utf8"))).toEqual({ ECKO_DEFAULT_TITLE: "Selected" });
  expect(readFileSync(selected, "utf8")).toBe(original);
});

test("a write failure inside a copied read-only directory rolls back all copied entries", () => {
  const f = fixture();
  const oldNested = join(f.legacy, "nested");
  const currentNested = join(f.current, "nested");
  put(join(oldNested, "config.json"), '{"ECHO_DEFAULT_TITLE":"Selected"}');
  put(join(f.legacy, ".env"), "ECHO_DEFAULT_TITLE=Legacy\n");
  chmodSync(oldNested, 0o555);
  try {
    const result = f.run(false, { ECKO_CONFIG_FILE: join(currentNested, "config.json") });
    expect(result.code).toBe(0);
    expect(result.output).toContain("Skipping config migration");
    expect(existsSync(f.current) ? readdirSync(f.current) : []).toEqual([]);
    expect(readdirSync(dirname(f.current))).toEqual(["echo"]);
  } finally {
    chmodSync(oldNested, 0o755);
    if (existsSync(currentNested)) chmodSync(currentNested, 0o755);
  }
});

test("a copied relative link cannot reach Echo storage through an Ecko-side bridge", () => {
  const f = fixture();
  const dotfiles = join(f.home, "dotfiles");
  put(join(dotfiles, "config.json"), '{"ECHO_DEFAULT_TITLE":"Dotfiles"}');
  put(join(f.legacy, "inner/config.json"), '{"ECHO_DEFAULT_TITLE":"Echo inner"}');
  symlinkSync(join(dotfiles, "sub"), join(f.legacy, "bridge"));
  mkdirSync(join(dotfiles, "sub"), { recursive: true });
  symlinkSync("bridge/../config.json", join(f.legacy, "config.json"));
  mkdirSync(f.current, { recursive: true });
  symlinkSync(join(f.legacy, "inner"), join(f.current, "bridge"));
  const result = f.run(false);
  expect(readFileSync(join(f.legacy, "inner/config.json"), "utf8")).toBe('{"ECHO_DEFAULT_TITLE":"Echo inner"}');
  if (result.code === 0 && existsSync(join(f.current, "config.json"))) {
    expect(realpathSync(join(f.current, "config.json")).startsWith(realpathSync(f.legacy))).toBe(false);
  }
});

test("a dotfiles-linked Echo config is copied into Ecko and the shared file is never rewritten", () => {
  const f = fixture();
  const shared = join(f.home, "dotfiles/echo/config.json");
  put(shared, '{"ECHO_DEFAULT_TITLE":"Dotfiles"}');
  mkdirSync(f.legacy, { recursive: true });
  symlinkSync("../../dotfiles/echo/config.json", join(f.legacy, "config.json"));
  expect(f.run(false).code).toBe(0);
  expect(readFileSync(shared, "utf8")).toBe('{"ECHO_DEFAULT_TITLE":"Dotfiles"}');
  expect(lstatSync(join(f.current, "config.json")).isSymbolicLink()).toBe(false);
  expect(JSON.parse(readFileSync(join(f.current, "config.json"), "utf8"))).toEqual({ ECKO_DEFAULT_TITLE: "Dotfiles" });
  expect(f.run(false).code).toBe(0);
  expect(readFileSync(shared, "utf8")).toBe('{"ECHO_DEFAULT_TITLE":"Dotfiles"}');
});

test("migration never writes through a copied Echo link target", () => {
  const f = fixture();
  const dotfiles = join(f.home, "dotfiles");
  put(join(dotfiles, "echo-side/config.json"), '{"ECHO_DEFAULT_TITLE":"Echo side"}');
  put(join(dotfiles, "ecko-side/config.json"), '{"ECHO_DEFAULT_TITLE":"Ecko side"}');
  mkdirSync(f.legacy, { recursive: true });
  symlinkSync(join(dotfiles, "echo-side"), join(f.legacy, "bridge"));
  symlinkSync("bridge/config.json", join(f.legacy, "config.json"));
  mkdirSync(f.current, { recursive: true });
  symlinkSync(join(dotfiles, "ecko-side"), join(f.current, "bridge"));
  const result = f.run(false);
  expect(result.code).toBe(0);
  expect(lstatSync(join(f.current, "config.json")).isSymbolicLink()).toBe(false);
  expect(readFileSync(join(dotfiles, "echo-side/config.json"), "utf8")).toBe('{"ECHO_DEFAULT_TITLE":"Echo side"}');
  expect(readFileSync(join(dotfiles, "ecko-side/config.json"), "utf8")).toBe('{"ECHO_DEFAULT_TITLE":"Ecko side"}');
  expect(JSON.parse(readFileSync(join(f.current, "config.json"), "utf8"))).toEqual({ ECKO_DEFAULT_TITLE: "Echo side" });
});

function migrateWithUmask(home: string) {
  return Bun.spawnSync(["/bin/bash", "-c", `umask 022; exec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(repo, "scripts/migrate-config.ts"))}`], {
    cwd: home,
    env: { HOME: home, PATH: "/bin:/usr/bin" },
    stdout: "pipe",
    stderr: "pipe",
  });
}

test("a private Echo config directory never becomes a readable Ecko one", () => {
  const f = fixture();
  put(join(f.legacy, "config.json"), '{"ECHO_DEFAULT_TITLE":"Private"}');
  put(join(f.legacy, ".env"), "ELEVENLABS_API_KEY=scratch-only\n");
  chmodSync(join(f.legacy, ".env"), 0o644);
  chmodSync(f.legacy, 0o700);
  expect(migrateWithUmask(f.home).exitCode).toBe(0);
  expect(statSync(f.current).mode & 0o777).toBe(0o700);
  expect(statSync(join(f.current, ".env")).mode & 0o777).toBe(0o600);
});

test("a copied .env is owner-only even inside an existing shared Ecko directory", () => {
  const f = fixture();
  put(join(f.legacy, ".env"), "ELEVENLABS_API_KEY=scratch-only\n");
  chmodSync(join(f.legacy, ".env"), 0o644);
  chmodSync(f.legacy, 0o700);
  mkdirSync(f.current, { recursive: true });
  chmodSync(f.current, 0o755);
  put(join(f.current, "config.json"), "{}");
  expect(migrateWithUmask(f.home).exitCode).toBe(0);
  expect(statSync(join(f.current, ".env")).mode & 0o777).toBe(0o600);
});

test("a nested copied .env is owner-only too", () => {
  const f = fixture();
  put(join(f.legacy, "profiles/work/.env"), "ELEVENLABS_API_KEY=scratch-only\n");
  chmodSync(join(f.legacy, "profiles/work/.env"), 0o644);
  expect(migrateWithUmask(f.home).exitCode).toBe(0);
  expect(statSync(join(f.current, "profiles/work/.env")).mode & 0o777).toBe(0o600);
});
