import { afterEach, describe, expect, test as bunTest } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, chmodSync, readlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "../..");
const homes: string[] = [];
const pretty = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const foreignHook = { type: "command", command: "foreign-notifier" };
const fixtures = [
  { id: "claudecode", scripts: ["restore-hooks.ts", "reconcile-commands.ts"], file: ".claude/settings.json", initial: pretty({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [foreignHook] }] }, keep: true }), links: [".claude/commands/ecko-mute.md", ".claude/commands/ecko-mode.md", ".claude/commands/ecko-voice.md"] },
  { id: "jcode", scripts: ["reconcile.ts"], file: ".jcode/config.toml", initial: 'model = "foreign"\n\n[hooks]\nother = "keep-me"\n', links: [".jcode/skills/ecko-mute", ".jcode/skills/ecko-mode"] },
  { id: "grok", scripts: ["reconcile.ts"], file: ".grok/hooks/foreign.json", initial: pretty({ keep: true }), links: [".grok/skills/ecko-mute", ".grok/skills/ecko-mode"], absent: ".grok/hooks/ecko-voice.json" },
  { id: "codex", scripts: ["reconcile.ts"], file: ".codex/hooks.json", initial: pretty({ hooks: { Stop: [{ hooks: [foreignHook] }] }, keep: true }), links: [".codex/skills/ecko-mute", ".codex/skills/ecko-mode"] },
  { id: "mcp", scripts: ["reconcile.ts"], file: ".claude.json", initial: pretty({ mcpServers: { foreign: { command: "foreign" } }, keep: true }), links: [] },
  { id: "pi", scripts: ["reconcile.ts"], file: ".pi/agent/settings.json", initial: pretty({ packages: ["npm:foreign", { source: "npm:filtered", extensions: [] }], keep: true }), links: [] },
  { id: "omp", scripts: ["reconcile.ts"], file: ".omp/agent/extensions/foreign", initial: "keep me\n", links: [".omp/agent/extensions/ecko-voice"] },
  { id: "opencode", scripts: ["reconcile.ts"], file: ".config/opencode/opencode.json", initial: pretty({ plugin: ["foreign-plugin"], keep: true }), links: [".config/opencode/plugins/ecko-voice.ts", ".config/opencode/commands/ecko-mute.md", ".config/opencode/commands/ecko-mode.md"] },
  { id: "empryo", scripts: ["reconcile.ts"], file: ".empryo/hooks.json", initial: pretty({ hooks: { Stop: [{ hooks: [foreignHook] }] }, keep: true }), links: [".empryo/skills/ecko-mute", ".empryo/skills/ecko-mode"] },
];

function home(): string {
  const dir = mkdtempSync(join(tmpdir(), "adapter-remove-"));
  homes.push(dir);
  return dir;
}

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function run(dir: string, script: string, args: string[] = []) {
  return execute(dir, [process.execPath, join(repo, script), ...args]);
}

function snapshot(dir: string): Record<string, string> {
  const result: Record<string, string> = {};
  function visit(path: string) {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) visit(full);
      else result[full.slice(dir.length)] = entry.isSymbolicLink() ? `link:${readlinkSync(full)}` : readFileSync(full, "utf8");
    }
  }
  visit(dir);
  return result;
}

afterEach(() => { for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("adapter deregistration via scratch HOME", () => {
  for (const fixture of fixtures) {
    test(`${fixture.id}: install, check, remove, repeat; preserve foreign content and config symlinks`, () => {
      const dir = home();
      const config = join(dir, fixture.file);
      const real = join(dir, "dotfiles", "original");
      put(real, fixture.initial);
      mkdirSync(dirname(config), { recursive: true });
      symlinkSync(real, config);
      for (const script of fixture.scripts) {
        const result = run(dir, `adapters/${fixture.id}/${script}`);
        expect(result.exitCode, result.stderr.toString()).toBe(0);
      }
      for (const link of fixture.links) expect(lstatSync(join(dir, link)).isSymbolicLink()).toBe(true);
      for (const script of fixture.scripts) {
        const before = snapshot(dir);
        const result = run(dir, `adapters/${fixture.id}/${script}`, ["--remove", "--check"]);
        expect(result.exitCode, result.stderr.toString()).toBe(3);
        expect(snapshot(dir)).toEqual(before);
      }
      for (const script of fixture.scripts) {
        const result = run(dir, `adapters/${fixture.id}/${script}`, ["--remove"]);
        expect(result.exitCode, result.stderr.toString()).toBe(0);
      }
      expect(readFileSync(config, "utf8")).toBe(fixture.initial);
      expect(lstatSync(config).isSymbolicLink()).toBe(true);
      for (const link of fixture.links) expect(existsSync(join(dir, link))).toBe(false);
      if (fixture.absent) expect(existsSync(join(dir, fixture.absent))).toBe(false);
      for (const script of fixture.scripts) {
        const before = snapshot(dir);
        expect(run(dir, `adapters/${fixture.id}/${script}`, ["--remove", "--check"]).exitCode).toBe(0);
        expect(run(dir, `adapters/${fixture.id}/${script}`, ["--remove"]).exitCode).toBe(0);
        expect(snapshot(dir)).toEqual(before);
      }
    });
    test(`${fixture.id}: removing from a clean HOME is a no-op`, () => {
      const dir = home();
      for (const script of fixture.scripts) expect(run(dir, `adapters/${fixture.id}/${script}`, ["--remove"]).exitCode).toBe(0);
      expect(snapshot(dir)).toEqual({});
    });
  }
});

describe("deregistration ownership", () => {
  for (const fixture of fixtures) {
    test(`${fixture.id}: preserves foreign occupants of owned names`, () => {
      const dir = home();
      put(join(dir, fixture.file), fixture.initial);
      for (const link of fixture.links) put(join(dir, link), "foreign content\n");
      const before = snapshot(dir);
      for (const script of fixture.scripts) {
        expect(run(dir, `adapters/${fixture.id}/${script}`, ["--remove", "--check"]).exitCode).toBe(0);
        expect(run(dir, `adapters/${fixture.id}/${script}`, ["--remove"]).exitCode).toBe(0);
      }
      expect(snapshot(dir)).toEqual(before);
    });
    test(`${fixture.id}: removes stale and pre-rename owned links only`, () => {
      const dir = home();
      for (const link of fixture.links) {
        const current = join(dir, link);
        const legacy = current.replace(/ecko-/g, "echo-");
        mkdirSync(dirname(current), { recursive: true });
        let source = `/gone/adapters/${fixture.id}/`;
        source += fixture.id === "omp" ? "" : fixture.id === "opencode" && link.includes("plugins/") ? "plugin.ts" : link.includes("commands/") ? `commands/${current.split("/").pop()}` : `skills/${current.split("/").pop()}`;
        symlinkSync(source, current);
        symlinkSync(source.replace(/ecko-/g, "echo-"), legacy);
        put(`${current}.foreign`, "untouched");
      }
      for (const script of fixture.scripts) expect(run(dir, `adapters/${fixture.id}/${script}`, ["--remove"]).exitCode).toBe(0);
      expect(Object.keys(snapshot(dir)).every((path) => path.endsWith(".foreign"))).toBe(true);
    });
  }

  test("MCP removes aliases and legacy registrations but preserves a foreign canonical name", () => {
    const dir = home();
    const config = join(dir, ".claude.json");
    put(config, pretty({ mcpServers: { "ecko-converse": { command: "foreign" }, "echo-converse": { args: ["/gone/adapters/mcp/server.ts"] }, alias: { args: ["/another/adapters/mcp/server.ts"] } } }));
    expect(run(dir, "adapters/mcp/reconcile.ts", ["--remove"]).exitCode).toBe(0);
    expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({ mcpServers: { "ecko-converse": { command: "foreign" } } });
  });

  test("Grok removes only its commands in a mixed, symlinked hook file", () => {
    const dir = home();
    const path = join(dir, ".grok/hooks/ecko-voice.json");
    const real = join(dir, "dotfiles/grok.json");
    put(real, pretty({ hooks: { Stop: [{ hooks: [foreignHook, { command: "bun '/gone/adapters/grok/hook.ts'" }] }] }, keep: true }));
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(real, path);
    expect(run(dir, "adapters/grok/reconcile.ts", ["--remove"]).exitCode).toBe(0);
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(real, "utf8"))).toEqual({ hooks: { Stop: [{ hooks: [foreignHook] }] }, keep: true });
  });
});
function execute(dir: string, command: string[], cwd = dir) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ECKO_|ECHO_|PAI_SETTINGS_PATH|PI_SETTINGS_PATH|OMP_EXTENSIONS_DIR|JCODE_|GROK_HOME|CODEX_HOME|XDG_CONFIG_HOME)/.test(key)));
  return Bun.spawnSync(command, { cwd, env: { ...env, HOME: dir, XDG_CONFIG_HOME: join(dir, ".config"), ECKO_CONFIG_FILE: join(dir, ".config/ecko/config.json"), ECKO_SHIM_SYSTEM_PREFIX: join(dir, "system-bin"), ECKO_SKIP_WORKSPACE_LINK: "1", PATH: `${join(dir, "bin")}:${process.env.PATH}` }, stdout: "pipe", stderr: "pipe" });
}
function stubLifecycle(dir: string): void {
  for (const name of ["launchctl", "lsof"]) {
    const path = join(dir, "bin", name);
    put(path, `#!/bin/sh\nprintf '%s\\n' '${name}' >> "$HOME/lifecycle-called"\nexit 1\n`);
    chmodSync(path, 0o755);
  }
}

describe("cli/ecko uninstall inventory dispatch", () => {
  test("previews all adapters without lifecycle calls, then removes every registration", () => {
    const dir = home();
    stubLifecycle(dir);
    for (const fixture of fixtures) {
      put(join(dir, fixture.file), fixture.initial);
      for (const script of fixture.scripts) expect(run(dir, `adapters/${fixture.id}/${script}`).exitCode).toBe(0);
    }
    const inventory = execute(dir, ["bash", join(repo, "scripts/install.sh"), "--list-installed"]);
    expect(inventory.stdout.toString().trim().split("\n").sort()).toEqual(fixtures.map(({ id }) => id).sort());
    const before = snapshot(dir);
    const preview = execute(dir, ["bash", join(repo, "cli/ecko"), "uninstall", "--check"]);
    expect(preview.exitCode, preview.stderr.toString()).toBe(0);
    expect(snapshot(dir)).toEqual(before);
    const result = execute(dir, ["bash", join(repo, "cli/ecko"), "uninstall"]);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(execute(dir, ["bash", join(repo, "scripts/install.sh"), "--list-installed"]).stdout.toString()).toBe("");
    for (const fixture of fixtures) {
      expect(readFileSync(join(dir, fixture.file), "utf8")).toBe(fixture.initial);
      for (const link of fixture.links) expect(existsSync(join(dir, link))).toBe(false);
    }
  });

  test("without Bun, an alias-linked registration stops uninstall instead of being skipped", () => {
    const dir = home();
    stubLifecycle(dir);
    const outside = join(dir, "elsewhere/adapters/codex/skills/ecko-mute");
    mkdirSync(outside, { recursive: true });
    mkdirSync(join(dir, ".codex/skills"), { recursive: true });
    symlinkSync(join(dir, "alias"), join(dir, ".codex/skills/ecko-mute"));
    symlinkSync(outside, join(dir, "alias"));
    const tools = join(dir, "no-bun");
    for (const name of ["bash", "dirname", "readlink", "grep", "sed", "cat", "printf", "env", "uname", "mkdir"]) {
      const found = Bun.which(name);
      if (found) { mkdirSync(tools, { recursive: true }); symlinkSync(found, join(tools, name)); }
    }
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ECKO_|ECHO_)/.test(key)));
    const result = Bun.spawnSync(["/bin/bash", join(repo, "scripts/uninstall.sh"), "--check"], { cwd: dir, env: { ...env, HOME: dir, ECKO_CONFIG_FILE: join(dir, ".config/ecko/config.json"), PATH: `${join(dir, "bin")}:${tools}` }, stdout: "pipe", stderr: "pipe" });
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain("Bun is required to remove adapter registrations");
  });

  test("--keep-registrations leaves host configs and links untouched", () => {
    const dir = home();
    stubLifecycle(dir);
    expect(run(dir, "adapters/omp/reconcile.ts").exitCode).toBe(0);
    const link = join(dir, ".omp/agent/extensions/ecko-voice");
    const before = readlinkSync(link);
    const result = execute(dir, ["bash", join(repo, "cli/ecko"), "uninstall", "--keep-registrations"]);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(readlinkSync(link)).toBe(before);
  });

  test("skill-only and mode-only leftovers remain discoverable for removal", () => {
    const dir = home();
    stubLifecycle(dir);
    for (const fixture of fixtures.filter(({ links }) => links.length > 1)) {
      const link = fixture.links.find((path) => path.includes("ecko-mode"))!;
      const destination = join(dir, link);
      mkdirSync(dirname(destination), { recursive: true });
      const part = link.includes("commands/") ? "commands/ecko-mode.md" : "skills/ecko-mode";
      symlinkSync(`/gone/adapters/${fixture.id}/${part}`, destination);
    }
    const result = execute(dir, ["bash", join(repo, "cli/ecko"), "uninstall"]);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(Object.keys(snapshot(dir)).filter((path) => path.includes("ecko-mode"))).toEqual([]);
  });
});
test("canonical registrations spelled through alias links are removed", () => {
  for (const fixture of fixtures.filter(({ links }) => links.length > 0)) {
    const dir = home();
    for (const [index, link] of fixture.links.entries()) {
      const source = fixture.id === "omp" ? join(repo, "adapters/omp") : fixture.id === "opencode" && link.includes("plugins/") ? join(repo, "adapters/opencode/plugin.ts") : join(repo, "adapters", fixture.id, link.includes("commands/") ? "commands" : "skills", link.split("/").pop()!);
      const alias = join(dir, `alias-${index}`);
      symlinkSync(source, alias);
      mkdirSync(dirname(join(dir, link)), { recursive: true });
      symlinkSync(alias, join(dir, link));
    }
    for (const script of fixture.scripts) expect(run(dir, `adapters/${fixture.id}/${script}`, ["--remove"]).exitCode).toBe(0);
    for (const link of fixture.links) expect(existsSync(join(dir, link))).toBe(false);
  }
});

test("unsafe adapter config aborts uninstall before any host or lifecycle mutation", () => {
  const dir = home();
  stubLifecycle(dir);
  expect(run(dir, "adapters/omp/reconcile.ts").exitCode).toBe(0);
  put(join(dir, ".grok/hooks/ecko-voice.json"), '{ broken: adapters/grok/hook.ts');
  const before = snapshot(dir);
  const result = execute(dir, ["bash", join(repo, "cli/ecko"), "uninstall"]);
  expect(result.exitCode).toBe(2);
  expect(result.stderr.toString()).toContain("service and payload have not been removed");
  expect(snapshot(dir)).toEqual(before);
});

test("foreign symlink occupants are never unlinked", () => {
  for (const fixture of fixtures.filter(({ links }) => links.length > 0)) {
    const dir = home();
    const foreign = join(dir, "foreign");
    put(foreign, "foreign");
    for (const link of fixture.links) {
      mkdirSync(dirname(join(dir, link)), { recursive: true });
      symlinkSync(foreign, join(dir, link));
    }
    const before = snapshot(dir);
    for (const script of fixture.scripts) expect(run(dir, `adapters/${fixture.id}/${script}`, ["--remove"]).exitCode).toBe(0);
    expect(snapshot(dir)).toEqual(before);
  }
});

test("stale hooks on arbitrary events are removed while foreign empty groups survive", () => {
  for (const id of ["claudecode", "codex", "empryo"]) {
    const dir = home();
    const file = id === "claudecode" ? ".claude/settings.json" : `.${id}/hooks.json`;
    const command = id === "claudecode" ? "/gone/adapters/claudecode/hooks/Old.hook.ts" : `bun '/gone/adapters/${id}/hook.ts'`;
    put(join(dir, file), pretty({ hooks: { CustomEvent: [{ hooks: [{ command }, foreignHook] }, { matcher: "foreign-empty", hooks: [] }] }, keep: true }));
    expect(run(dir, `adapters/${id}/${id === "claudecode" ? "restore-hooks.ts" : "reconcile.ts"}`, ["--remove"]).exitCode).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, file), "utf8"))).toEqual({ hooks: { CustomEvent: [{ hooks: [foreignHook] }, { matcher: "foreign-empty", hooks: [] }] }, keep: true });
  }
});

test("OpenCode prunes every global plugin layer, preserving foreign tuple options", () => {
  const dir = home();
  for (const name of ["config.json", "opencode.json", "opencode.jsonc"]) {
    put(join(dir, ".config/opencode", name), pretty({ plugin: ["foreign", ["foreign-tuple", { keep: true }], ["file:///gone/adapters/opencode/plugin.ts", {}]], keep: true }));
  }
  expect(run(dir, "adapters/opencode/reconcile.ts", ["--remove"]).exitCode).toBe(0);
  for (const name of ["config.json", "opencode.json", "opencode.jsonc"]) {
    expect(JSON.parse(readFileSync(join(dir, ".config/opencode", name), "utf8"))).toEqual({ plugin: ["foreign", ["foreign-tuple", { keep: true }]], keep: true });
  }
});
function test(name: string, body: () => void): void {
  bunTest(name, body, 30_000);
}

for (const globalInstalled of [false, true]) {
  test(`Codex uninstall from an external project removes local hooks and global hooks (${globalInstalled})`, () => {
    const dir = home();
    const project = join(dir, "external-project");
    const local = join(project, ".codex/hooks.json");
    const global = join(dir, ".codex/hooks.json");
    const initial = pretty({ hooks: { Stop: [{ hooks: [foreignHook] }] }, keep: true });
    stubLifecycle(dir);
    put(local, initial);
    put(global, initial);
    if (globalInstalled) expect(run(dir, "adapters/codex/reconcile.ts").exitCode).toBe(0);
    const installed = execute(dir, [process.execPath, join(repo, "adapters/codex/reconcile.ts")], project);
    expect(installed.exitCode, installed.stderr.toString()).toBe(0);
    expect(readFileSync(local, "utf8")).toContain("adapters/codex/hook.ts");
    for (const skill of ["ecko-mute", "ecko-mode"]) rmSync(join(dir, ".codex/skills", skill));
    const inventory = execute(dir, ["bash", join(repo, "scripts/install.sh"), "--list-installed"], project);
    expect(inventory.stdout.toString().trim()).toBe("codex");
    const before = snapshot(dir);
    const preview = execute(dir, ["bash", join(repo, "cli/ecko"), "uninstall", "--check"], project);
    expect(preview.exitCode, preview.stderr.toString()).toBe(0);
    expect(preview.stdout.toString()).toContain(local);
    if (globalInstalled) expect(preview.stdout.toString()).toContain(global);
    expect(snapshot(dir)).toEqual(before);
    const removed = execute(dir, ["bash", join(repo, "cli/ecko"), "uninstall"], project);
    expect(removed.exitCode, removed.stderr.toString()).toBe(0);
    expect(readFileSync(local, "utf8")).toBe(initial);
    expect(readFileSync(global, "utf8")).toBe(initial);
    expect(execute(dir, ["bash", join(repo, "scripts/install.sh"), "--list-installed"], project).stdout.toString()).toBe("");
  });
}

for (const id of ["empryo", "codex", "grok", "claudecode"]) {
  test(`${id}: removes only the actual hook script argument, not foreign command text`, () => {
    const dir = home();
    const marker = id === "claudecode" ? "adapters/claudecode/hooks/Old.hook.ts" : `adapters/${id}/hook.ts`;
    const file = id === "grok" ? ".grok/hooks/ecko-voice.json" : id === "claudecode" ? ".claude/settings.json" : `.${id}/hooks.json`;
    const path = join(dir, file);
    const foreign = [
      `bun /tools/${marker}-helper.ts`,
      `logger ${marker}`,
      `logger /tools/${marker}`,
      `bun /tools/not-${marker}`,
    ].map((command) => ({ type: "command", command }));
    const owned = [
      `bun '/gone/old clone/${marker}'`,
      `bun "/gone/old clone/${marker}"`,
      `bun '/gone/old'\\''s clone/${marker}'`,
      `bun /gone/${marker} --legacy`,
    ].map((command) => ({ type: "command", command }));
    put(path, pretty({ hooks: { Stop: [{ hooks: [...foreign, ...owned] }] }, keep: true }));
    const script = `adapters/${id}/${id === "claudecode" ? "restore-hooks.ts" : "reconcile.ts"}`;
    const before = snapshot(dir);
    expect(run(dir, script, ["--remove", "--check"]).exitCode).toBe(3);
    expect(snapshot(dir)).toEqual(before);
    expect(run(dir, script, ["--remove"]).exitCode).toBe(0);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ hooks: { Stop: [{ hooks: foreign }] }, keep: true });
    const removed = snapshot(dir);
    expect(run(dir, script, ["--remove", "--check"]).exitCode).toBe(0);
    expect(run(dir, script, ["--remove"]).exitCode).toBe(0);
    expect(snapshot(dir)).toEqual(removed);
  });
}

test("Jcode preserves foreign commands mentioning its hook path", () => {
  const dir = home();
  const path = join(dir, ".jcode/config.toml");
  for (const command of ["bun /tools/adapters/jcode/hook.ts-helper.ts", "logger adapters/jcode/hook.ts", "logger /tools/adapters/jcode/hook.ts"]) {
    const initial = `[hooks]\nturn_end = ${JSON.stringify(command)}\n`;
    put(path, initial);
    expect(run(dir, "adapters/jcode/reconcile.ts", ["--remove", "--check"]).exitCode).toBe(0);
    expect(run(dir, "adapters/jcode/reconcile.ts", ["--remove"]).exitCode).toBe(0);
    expect(readFileSync(path, "utf8")).toBe(initial);
  }
});

for (const fixture of fixtures.filter(({ links }) => links.length > 0)) {
  test(`${fixture.id}: uninstall inventory includes alias-linked registration leftovers`, () => {
    const dir = home();
    stubLifecycle(dir);
    for (const [index, link] of fixture.links.entries()) {
      const source = fixture.id === "omp" ? join(repo, "adapters/omp") : fixture.id === "opencode" && link.includes("plugins/") ? join(repo, "adapters/opencode/plugin.ts") : join(repo, "adapters", fixture.id, link.includes("commands/") ? "commands" : "skills", link.split("/").pop()!);
      const alias = join(dir, `registration-alias-${index}`);
      symlinkSync(source, alias);
      mkdirSync(dirname(join(dir, link)), { recursive: true });
      symlinkSync(alias, join(dir, link));
    }
    const before = snapshot(dir);
    expect(fixture.scripts.some((script) => run(dir, `adapters/${fixture.id}/${script}`, ["--remove", "--check"]).exitCode === 3)).toBe(true);
    const inventory = execute(dir, ["bash", join(repo, "scripts/install.sh"), "--list-installed"]);
    expect(inventory.exitCode, inventory.stderr.toString()).toBe(0);
    expect(inventory.stdout.toString().trim()).toBe(fixture.id);
    const preview = execute(dir, ["bash", join(repo, "cli/ecko"), "uninstall", "--check"]);
    expect(preview.exitCode, preview.stderr.toString()).toBe(0);
    for (const link of fixture.links) expect(preview.stdout.toString()).toContain(join(dir, link));
    expect(snapshot(dir)).toEqual(before);
    const removed = execute(dir, ["bash", join(repo, "cli/ecko"), "uninstall"]);
    expect(removed.exitCode, removed.stderr.toString()).toBe(0);
    for (const [index, link] of fixture.links.entries()) {
      expect(existsSync(join(dir, link))).toBe(false);
      expect(lstatSync(join(dir, `registration-alias-${index}`)).isSymbolicLink()).toBe(true);
    }
    expect(execute(dir, ["bash", join(repo, "scripts/install.sh"), "--list-installed"]).stdout.toString()).toBe("");
  });
}
