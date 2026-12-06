import { afterEach, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

