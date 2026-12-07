import { afterEach, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, readdirSync, readlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "../..");
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function sandbox() {
  const home = mkdtempSync(join(tmpdir(), "ecko-upgrade-legacy-"));
  roots.push(home);
  const bin = join(home, "bin");
  mkdirSync(bin);
  const executable = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  executable("bun", `exec ${JSON.stringify(process.execPath)} "$@"`);
  executable("curl", "exit 0");
  executable("launchctl", 'case "$1" in list) echo "111 0 com.ecko" ;; esac\nexit 0');
  executable("lsof", "exit 1");
  executable("sleep", "exit 0");
  const env = { HOME: home, PATH: `${bin}:/bin:/usr/bin:/usr/sbin:/sbin`, ECKO_SKIP_WORKSPACE_LINK: "1" };
  const run = (args: string[], overrides: Record<string, string> = {}) => {
    const result = Bun.spawnSync(args, { cwd: home, env: { ...env, ...overrides }, stdout: "pipe", stderr: "pipe" });
    return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
  };
  return { home, run };
}

function put(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

for (const existing of [false, true]) {
  test(`installer fills missing Ecko files without overwriting existing files (JSON present: ${existing})`, () => {
    const { home, run } = sandbox();
    const legacy = join(home, ".config/echo/config.json");
    const current = join(home, ".config/ecko/config.json");
    const original = JSON.stringify({ ECHO_VOICE_ENABLED: false, ECHO_DEFAULT_TITLE: "Legacy" });
    put(legacy, original);
    put(join(home, ".config/echo/.env"), "ECHO_DEFAULT_TITLE=Old dotenv\n");
    const dotenv = "ELEVENLABS_API_KEY=scratch-only\n";
    put(join(home, ".config/ecko/.env"), dotenv);
    if (existing) put(current, '{"ECKO_VOICE_ENABLED":true,"ECKO_DEFAULT_TITLE":"Current"}');
    const before = existing ? readFileSync(current, "utf8") : null;
    const result = run(["bash", join(repo, "scripts/install.sh"), "--adapter", "none"]);
    expect(result).toMatchObject({ code: 0 });
    expect(readFileSync(legacy, "utf8")).toBe(original);
    expect(JSON.parse(readFileSync(current, "utf8"))).toEqual(existing
      ? { ECKO_VOICE_ENABLED: true, ECKO_DEFAULT_TITLE: "Current" }
      : { ECKO_VOICE_ENABLED: false, ECKO_DEFAULT_TITLE: "Legacy" });
    if (existing) expect(readFileSync(current, "utf8")).toBe(before!);
    expect(readFileSync(join(home, ".config/ecko/.env"), "utf8")).toBe(dotenv);
    expect(existsSync(`${legacy}.bak`)).toBe(false);
    const migrated = readFileSync(current, "utf8");
    expect(run(["bash", join(repo, "scripts/install.sh"), "--adapter", "none"]).code).toBe(0);
    expect(readFileSync(current, "utf8")).toBe(migrated);
    expect(readFileSync(legacy, "utf8")).toBe(original);
  }, 30_000);
}

test("standalone migration never writes through the legacy JSON read fallback", () => {
  const { home, run } = sandbox();
  const legacy = join(home, ".config/echo/config.json");
  const original = '{"ECHO_VOICE_ENABLED":false}';
  put(legacy, original);
  put(join(home, ".config/ecko/.env"), "ELEVENLABS_API_KEY=scratch-only\n");
  expect(run([process.execPath, join(repo, "scripts/migrate-config.ts")]).code).toBe(0);
  expect(readFileSync(legacy, "utf8")).toBe(original);
  expect(JSON.parse(readFileSync(join(home, ".config/ecko/config.json"), "utf8"))).toEqual({ ECKO_VOICE_ENABLED: false });
  expect(existsSync(`${legacy}.bak`)).toBe(false);
});

const registrations = [
  { adapter: "codex", selectors: ["CODEX_HOOKS_FILE", "CODEX_SKILLS_DIR"], paths: ["hooks.json", "skills"], artifact: "hooks.json", marker: "adapters/codex/hook.ts", status: "Codex" },
  { adapter: "grok", selectors: ["GROK_HOOKS_DIR", "GROK_SKILLS_DIR"], paths: ["hooks", "skills"], artifact: "hooks/ecko-voice.json", marker: "adapters/grok/hook.ts", status: "Grok" },
  { adapter: "empryo", selectors: ["EMPRYO_HOOKS_FILE", "EMPRYO_SKILLS_DIR"], paths: ["hooks.json", "skills"], artifact: "hooks.json", marker: "adapters/empryo/hook.ts", status: "Empryo" },
  { adapter: "opencode", selectors: ["OPENCODE_PLUGINS_DIR", "OPENCODE_COMMANDS_DIR", "OPENCODE_CONFIG"], paths: ["plugins", "commands", "config.json"], artifact: "plugins/ecko-voice.ts", marker: "adapters/opencode/plugin.ts", status: "OpenCode" },
  { adapter: "mcp", selectors: ["MCP_CONFIG_PATH"], paths: ["claude.json"], artifact: "claude.json", marker: "adapters/mcp/server.ts", status: "MCP" },
  { adapter: "claudecode", selectors: ["CLAUDE_COMMANDS_DIR"], paths: ["commands"], artifact: "commands/ecko-mute.md", marker: "adapters/claudecode/commands/ecko-mute.md", status: null },
];

for (const registration of registrations) {
  for (const canonical of [false, true]) {
    test(`${registration.adapter} selectors support legacy aliases across discovery, reconcile and removal (canonical wins: ${canonical})`, () => {
      const { home, run } = sandbox();
      const selected = join(home, canonical ? "canonical" : "selected");
      const ignored = join(home, "ignored");
      const env: Record<string, string> = {};
      registration.selectors.forEach((selector, index) => {
        env[`ECHO_${selector}`] = join(canonical ? ignored : selected, registration.paths[index]!);
        if (canonical) env[`ECKO_${selector}`] = join(selected, registration.paths[index]!);
      });
      const artifact = join(selected, registration.artifact);
      if (registration.adapter === "opencode" || registration.adapter === "claudecode") {
        mkdirSync(dirname(artifact), { recursive: true });
        symlinkSync(`/old/clone/${registration.marker}`, artifact);
      } else if (registration.adapter === "mcp") {
        put(artifact, JSON.stringify({ mcpServers: { "echo-converse": { command: "bun", args: [`/old/clone/${registration.marker}`] } } }));
      } else {
        put(artifact, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: `bun '/old/clone/${registration.marker}'` }] }] } }));
      }
      const reconciler = join(repo, `adapters/${registration.adapter}/${registration.adapter === "claudecode" ? "reconcile-commands.ts" : "reconcile.ts"}`);
      const listed = run(["bash", join(repo, "scripts/install.sh"), "--list-installed"], env);
      expect(listed.code).toBe(0);
      expect(listed.out.split("\n")).toContain(registration.adapter);
      expect(run([process.execPath, reconciler, "--check"], env).code).toBe(3);
      expect(run([process.execPath, reconciler], env)).toMatchObject({ code: 0 });
      expect(run([process.execPath, reconciler, "--check"], env).code).toBe(0);
      if (registration.adapter === "opencode") {
        expect(lstatSync(artifact).isSymbolicLink()).toBe(true);
        expect(existsSync(join(selected, "commands/ecko-mode.md"))).toBe(true);
        put(join(selected, "config.json"), JSON.stringify({ plugin: [`/old/clone/${registration.marker}`, "foreign-plugin"] }));
      } else if (registration.adapter !== "claudecode") {
        expect(readFileSync(artifact, "utf8")).not.toContain("/old/clone/");
      }
      if (["codex", "grok", "empryo"].includes(registration.adapter)) expect(existsSync(join(selected, "skills/ecko-mute"))).toBe(true);
      if (registration.status) {
        const status = run(["bash", join(repo, "scripts/status.sh")], env);
        expect(status.code).toBe(0);
        expect(status.out).toMatch(new RegExp(`${registration.status} +registered`));
        expect(status.out).toContain(selected);
      }
      expect(existsSync(ignored)).toBe(false);
      expect(run([process.execPath, reconciler, "--remove", "--check"], env).code).toBe(3);
      expect(run([process.execPath, reconciler, "--remove"], env)).toMatchObject({ code: 0 });
      expect(run([process.execPath, reconciler, "--remove", "--check"], env).code).toBe(0);
      expect(run(["bash", join(repo, "scripts/install.sh"), "--list-installed"], env).out.split("\n")).not.toContain(registration.adapter);
      if (registration.adapter === "opencode") expect(JSON.parse(readFileSync(join(selected, "config.json"), "utf8"))).toEqual({ plugin: ["foreign-plugin"] });
      expect(existsSync(ignored)).toBe(false);
      for (const path of [".codex/hooks.json", ".grok/hooks", ".empryo/hooks.json", ".config/opencode/plugins", ".claude.json", ".claude/commands"]) expect(existsSync(join(home, path))).toBe(false);
    }, 30_000);
  }
}

test("status finds an OpenCode registration that lives only in the legacy-selected config", () => {
  const { home, run } = sandbox();
  const config = join(home, "selected/config.json");
  put(config, JSON.stringify({ plugin: ["/old/clone/adapters/opencode/plugin.ts"] }));
  const env = { ECHO_OPENCODE_CONFIG: config, ECHO_OPENCODE_PLUGINS_DIR: join(home, "selected/plugins") };
  expect(run(["bash", join(repo, "scripts/install.sh"), "--list-installed"], env).out.split("\n")).toContain("opencode");
  expect(run(["bash", join(repo, "scripts/status.sh")], env).out).toMatch(/OpenCode +registered/);
});

test("shell discovery and the Codex reconciler agree on a padded legacy hooks selector", () => {
  const { home, run } = sandbox();
  const hooks = join(home, "selected/hooks.json");
  put(hooks, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "bun '/old/clone/adapters/codex/hook.ts'" }] }] } }));
  const env = { ECHO_CODEX_HOOKS_FILE: `  ${hooks}  ` };
  expect(run(["bash", join(repo, "scripts/install.sh"), "--list-installed"], env).out.split("\n")).toContain("codex");
  expect(run(["bash", join(repo, "scripts/status.sh")], env).out).toMatch(/Codex +registered/);
});

for (const adapter of ["codex", "empryo", "grok"]) {
  test(`${adapter} derives skills from a legacy hooks selector when no skills selector is set`, () => {
    const { home, run } = sandbox();
    const hooks = join(home, "selected", adapter === "grok" ? "hooks" : "hooks.json");
    const selector = `ECHO_${adapter.toUpperCase()}_HOOKS_${adapter === "grok" ? "DIR" : "FILE"}`;
    const reconciler = join(repo, `adapters/${adapter}/reconcile.ts`);
    expect(run([process.execPath, reconciler], { [selector]: hooks }).code).toBe(0);
    expect(existsSync(join(home, "selected/skills/ecko-mute"))).toBe(true);
    expect(run([process.execPath, reconciler, "--remove"], { [selector]: hooks }).code).toBe(0);
    expect(existsSync(join(home, "selected/skills/ecko-mute"))).toBe(false);
  });
}

for (const selector of ["ECKO_CONFIG_FILE", "ECHO_CONFIG_FILE"]) {
  test(`shell preserves the raw ${selector} path and environment values`, () => {
    const { home, run } = sandbox();
    const config = join(home, "selected/config.json");
    put(config, '{"PORT":18764}');
    const selected = `  ${config}  `;
    const result = run(["bash", "-c", '. "$1"; printf "%s\\n%s\\n%s" "$(ecko_config_path)" "$ECKO_PORT" "$(ecko_env_value PORT)"', "bash", join(repo, "scripts/ecko-port.sh")], { [selector]: selected, PORT: " 18765 " });
    expect(result.code).toBe(0);
    expect(result.out).toBe(`${selected}\n 18765 \n 18765 `);
    const ts = run([process.execPath, "-e", `import { eckoConfigPath } from ${JSON.stringify(join(repo, "shared/ecko-env.ts"))}; process.stdout.write(eckoConfigPath(process.env.HOME, process.env));`], { [selector]: selected });
    expect(ts.out).toBe(selected);
  });
}

for (const registration of registrations) {
  for (const canonical of [false, true]) {
    test(`${registration.adapter} removes padded registration selectors (canonical: ${canonical})`, () => {
      const { home, run } = sandbox();
      const selected = join(home, "selected");
      const env = Object.fromEntries(registration.selectors.map((selector, index) => [
        `${canonical ? "ECKO" : "ECHO"}_${selector}`, ` \t${join(selected, registration.paths[index]!)} \t`,
      ]));
      const artifact = join(selected, registration.artifact);
      if (["opencode", "claudecode"].includes(registration.adapter)) {
        mkdirSync(dirname(artifact), { recursive: true });
        symlinkSync(`/old/clone/${registration.marker}`, artifact);
      } else if (registration.adapter === "mcp") {
        put(artifact, JSON.stringify({ mcpServers: { "echo-converse": { command: "bun", args: [`/old/clone/${registration.marker}`] } } }));
      } else {
        put(artifact, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: `bun '/old/clone/${registration.marker}'` }] }] } }));
      }
      if (registration.adapter === "opencode") put(join(selected, "config.json"), JSON.stringify({ plugin: [`/old/clone/${registration.marker}`, "foreign"] }));
      const reconciler = join(repo, `adapters/${registration.adapter}/${registration.adapter === "claudecode" ? "reconcile-commands.ts" : "reconcile.ts"}`);
      expect(run(["bash", join(repo, "scripts/install.sh"), "--list-installed"], env).out.split("\n")).toContain(registration.adapter);
      expect(run([process.execPath, reconciler, "--remove", "--check"], env).code).toBe(3);
      expect(run([process.execPath, reconciler, "--remove"], env)).toMatchObject({ code: 0 });
      expect(run(["bash", join(repo, "scripts/install.sh"), "--list-installed"], env).out.split("\n")).not.toContain(registration.adapter);
      if (registration.adapter === "opencode") expect(JSON.parse(readFileSync(join(selected, "config.json"), "utf8"))).toEqual({ plugin: ["foreign"] });
    });
  }
}

const hostSelectors = [
  { adapter: "pi", reconciler: "reconcile.ts", selector: "PI_SETTINGS_PATH", suffix: "", defaultPath: ".pi/agent/settings.json", marker: "adapters/pi" },
  { adapter: "omp", reconciler: "reconcile.ts", selector: "OMP_EXTENSIONS_DIR", suffix: "ecko-voice", defaultPath: ".omp/agent/extensions/ecko-voice", marker: "adapters/omp" },
  { adapter: "jcode", reconciler: "reconcile.ts", selector: "JCODE_CONFIG_PATH", suffix: "", defaultPath: ".jcode/config.toml", marker: "adapters/jcode/hook.ts" },
  { adapter: "jcode", reconciler: "reconcile.ts", selector: "JCODE_HOME", suffix: "config.toml", defaultPath: ".jcode/config.toml", marker: "adapters/jcode/hook.ts" },
  { adapter: "codex", reconciler: "reconcile.ts", selector: "CODEX_HOME", suffix: "hooks.json", defaultPath: ".codex/hooks.json", marker: "adapters/codex/hook.ts" },
  { adapter: "grok", reconciler: "reconcile.ts", selector: "GROK_HOME", suffix: "hooks/ecko-voice.json", defaultPath: ".grok/hooks/ecko-voice.json", marker: "adapters/grok/hook.ts" },
  { adapter: "opencode", reconciler: "reconcile.ts", selector: "XDG_CONFIG_HOME", suffix: "opencode/plugins/ecko-voice.ts", defaultPath: ".config/opencode/plugins/ecko-voice.ts", marker: "adapters/opencode/plugin.ts" },
];
for (const entry of hostSelectors) {
  for (const value of ["padded", "", " \t "]) {
    test(`${entry.selector} trims and treats blank as unset (${JSON.stringify(value)})`, () => {
      const { home, run } = sandbox();
      const selected = join(home, "selected");
      const artifact = value === "padded" ? join(selected, entry.suffix) : join(home, entry.defaultPath);
      const env = { [entry.selector]: value === "padded" ? ` \t${selected} \t` : value };
      if (["omp", "opencode"].includes(entry.adapter)) {
        mkdirSync(dirname(artifact), { recursive: true });
        symlinkSync(`/old/clone/${entry.marker}`, artifact);
      } else if (entry.adapter === "jcode") {
        put(artifact, `[hooks]\nturn_end = "'/old/clone/${entry.marker}'"\n`);
      } else if (entry.adapter === "pi") {
        put(artifact, JSON.stringify({ packages: [`/old/clone/${entry.marker}`] }));
      } else {
        put(artifact, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: `bun '/old/clone/${entry.marker}'` }] }] } }));
      }
      expect(run(["bash", join(repo, "scripts/install.sh"), "--list-installed"], env).out.split("\n")).toContain(entry.adapter);
      const reconciler = join(repo, `adapters/${entry.adapter}/${entry.reconciler}`);
      expect(run([process.execPath, reconciler, "--remove", "--check"], env).code).toBe(3);
      expect(run([process.execPath, reconciler, "--remove"], env).code).toBe(0);
      expect(run(["bash", join(repo, "scripts/install.sh"), "--list-installed"], env).out.split("\n")).not.toContain(entry.adapter);
    });
  }
}

for (const registration of registrations) {
  test(`${registration.adapter} whitespace-only canonical selectors suppress legacy aliases and use defaults`, () => {
    const { home, run } = sandbox();
    const env = Object.fromEntries(registration.selectors.flatMap((selector) => [[`ECKO_${selector}`, " \t "], [`ECHO_${selector}`, join(home, "ignored")]]));
    const reconciler = join(repo, `adapters/${registration.adapter}/${registration.adapter === "claudecode" ? "reconcile-commands.ts" : "reconcile.ts"}`);
    expect(run([process.execPath, reconciler]).code).toBe(0);
    expect(run([process.execPath, reconciler, "--remove", "--check"], env).code).toBe(3);
    expect(run([process.execPath, reconciler, "--remove"], env).code).toBe(0);
    expect(run([process.execPath, reconciler, "--remove", "--check"]).code).toBe(0);
    expect(existsSync(join(home, "ignored"))).toBe(false);
  });
}

for (const value of ["padded", "", " \t "]) {
  test(`Claude hook settings selector trims and defaults (${JSON.stringify(value)})`, () => {
    const { home, run } = sandbox();
    const config = join(home, value === "padded" ? "selected.json" : ".claude/settings.json");
    put(config, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "/old/clone/adapters/claudecode/hooks/VoiceCompletion.hook.ts" }] }] } }));
    const env = { PAI_SETTINGS_PATH: value === "padded" ? ` \t${config} \t` : value };
    expect(run(["bash", join(repo, "scripts/install.sh"), "--list-installed"], env).out.split("\n")).toContain("claudecode");
    const reconciler = join(repo, "adapters/claudecode/restore-hooks.ts");
    expect(run([process.execPath, reconciler, "--remove", "--check"], env).code).toBe(3);
    expect(run([process.execPath, reconciler, "--remove"], env).code).toBe(0);
    expect(run(["bash", join(repo, "scripts/install.sh"), "--list-installed"], env).out.split("\n")).not.toContain("claudecode");
  });
}

for (const fixture of [
  { adapter: "omp", label: "omp", path: ".omp/agent/extensions/echo-voice", marker: "adapters/omp", link: true },
  { adapter: "opencode", label: "OpenCode", path: ".config/opencode/plugins/echo-voice.ts", marker: "adapters/opencode/plugin.ts", link: true },
  { adapter: "opencode", label: "OpenCode", path: ".config/opencode/commands/echo-mute.md", marker: "adapters/opencode/commands/ecko-mute.md", link: true },
  { adapter: "grok", label: "Grok", path: ".grok/hooks/echo-voice.json", marker: "adapters/grok/hook.ts", link: false },
  { adapter: "grok", label: "Grok", path: ".grok/hooks/echo-voice.json", marker: "adapters/grok/hook.ts", link: true },
]) {
  test(`status matches discovery for legacy ${fixture.path} (symlink: ${fixture.link})`, () => {
    const { home, run } = sandbox();
    const artifact = join(home, fixture.path);
    mkdirSync(dirname(artifact), { recursive: true });
    if (fixture.link) symlinkSync(`/old/clone/${fixture.marker}`, artifact);
    else put(artifact, JSON.stringify({ hooks: [{ command: `bun /old/clone/${fixture.marker}` }] }));
    expect(run(["bash", join(repo, "scripts/install.sh"), "--list-installed"]).out.split("\n")).toContain(fixture.adapter);
    expect(run(["bash", join(repo, "scripts/status.sh")]).out).toMatch(new RegExp(`${fixture.label} +registered`));
  });
}

test("status ignores foreign legacy Grok JSON", () => {
  const { home, run } = sandbox();
  put(join(home, ".grok/hooks/echo-voice.json"), '{"command":"foreign-hook"}');
  expect(run(["bash", join(repo, "scripts/status.sh")]).out).toMatch(/Grok +not registered/);
});

for (const installer of [false, true]) {
  test(`migration refuses an Ecko config directory symlink into Echo (installer: ${installer})`, () => {
    const { home, run } = sandbox();
    const legacy = join(home, ".config/echo");
    const original = '{"ECHO_DEFAULT_TITLE":"Untouched"}';
    put(join(legacy, "config.json"), original);
    symlinkSync("echo", join(home, ".config/ecko"));
    const args = installer ? ["bash", join(repo, "scripts/install.sh"), "--adapter", "none"] : [process.execPath, join(repo, "scripts/migrate-config.ts")];
    const result = run(args);
    expect(result.code).not.toBe(0);
    expect(result.err).toMatch(/refus.*legacy Echo/i);
    expect(readFileSync(join(legacy, "config.json"), "utf8")).toBe(original);
    expect(readdirSync(legacy)).toEqual(["config.json"]);
    expect(readlinkSync(join(home, ".config/ecko"))).toBe("echo");
  });
}

for (const existing of [false, true]) {
  test(`migration writes through a safe config file symlink (target exists: ${existing})`, () => {
    const { home, run } = sandbox();
    const current = join(home, ".config/ecko/config.json");
    const target = join(home, "dotfiles/ecko.json");
    const original = '{"ECHO_DEFAULT_TITLE":"Dotfiles"}';
    put(join(home, ".config/ecko/.env"), "PORT=18768\n");
    if (existing) put(target, original);
    symlinkSync("../../dotfiles/ecko.json", current);
    const result = run([process.execPath, join(repo, "scripts/migrate-config.ts")]);
    expect(result.code).toBe(0);
    expect(lstatSync(current).isSymbolicLink()).toBe(true);
    expect(readlinkSync(current)).toBe("../../dotfiles/ecko.json");
    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual(existing ? { ECKO_DEFAULT_TITLE: "Dotfiles", PORT: "18768" } : { PORT: "18768" });
    if (existing) expect(readFileSync(`${target}.bak`, "utf8")).toBe(original);
    const before = readFileSync(target, "utf8");
    expect(run([process.execPath, join(repo, "scripts/migrate-config.ts")]).code).toBe(0);
    expect(readFileSync(target, "utf8")).toBe(before);
  });
}

for (const destination of ["file-link", "parent-link", "missing-target", "explicit", "support-link"]) {
  test(`migration refuses legacy Echo storage through ${destination}`, () => {
    const { home, run } = sandbox();
    const legacy = join(home, destination === "support-link" ? "Library/Application Support/echo" : ".config/echo");
    const original = '{"ECHO_DEFAULT_TITLE":"Untouched"}';
    put(join(legacy, "config.json"), original);
    put(join(home, ".config/ecko/.env"), "PORT=18768\n");
    const current = join(home, ".config/ecko/config.json");
    const env: Record<string, string> = {};
    if (destination === "parent-link") {
      symlinkSync(legacy, join(home, "selected"));
      symlinkSync(join(home, "selected/config.json"), current);
    } else if (destination === "explicit") {
      env.ECKO_CONFIG_FILE = join(legacy, "config.json");
    } else {
      symlinkSync(join(legacy, destination === "missing-target" ? "nested/missing.json" : "config.json"), current);
    }
    const result = run([process.execPath, join(repo, "scripts/migrate-config.ts")], env);
    expect(result.code).not.toBe(0);
    expect(result.err).toMatch(/refus.*legacy Echo/i);
    expect(readFileSync(join(legacy, "config.json"), "utf8")).toBe(original);
    expect(readdirSync(legacy)).toEqual(["config.json"]);
    if (destination !== "explicit") expect(lstatSync(current).isSymbolicLink()).toBe(true);
  });
}

test("installer rejects an unsafe migration destination before copying legacy state", () => {
  const { home, run } = sandbox();
  put(join(home, ".config/echo/config.json"), '{"ECHO_DEFAULT_TITLE":"Untouched"}');
  put(join(home, "Library/Application Support/echo/mute.json"), '{"muted":true}');
  symlinkSync("echo", join(home, ".config/ecko"));
  const result = run(["bash", join(repo, "scripts/install.sh"), "--adapter", "none"]);
  expect(result.code).not.toBe(0);
  expect(result.err).toMatch(/refus.*legacy Echo/i);
  expect(existsSync(join(home, "Library/Application Support/ecko"))).toBe(false);
});

test("installer copies no legacy config file when the Ecko config.json points into Echo storage", () => {
  const { home, run } = sandbox();
  put(join(home, ".config/echo/config.json"), '{"ECHO_DEFAULT_TITLE":"Untouched"}');
  put(join(home, ".config/echo/.env"), "ELEVENLABS_API_KEY=scratch-only\n");
  mkdirSync(join(home, ".config/ecko"), { recursive: true });
  symlinkSync(join(home, ".config/echo/config.json"), join(home, ".config/ecko/config.json"));
  const result = run(["bash", join(repo, "scripts/install.sh"), "--adapter", "none"]);
  expect(result.code).not.toBe(0);
  expect(result.err).toMatch(/refus.*legacy Echo/i);
  expect(readdirSync(join(home, ".config/ecko"))).toEqual(["config.json"]);
});



