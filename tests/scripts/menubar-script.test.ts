// scripts/menubar.sh with stubbed swift, codesign, and launchctl in a scratch
// HOME. Never builds the real app and never touches a real LaunchAgent.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const SCRIPT = join(import.meta.dir, "../../scripts/menubar.sh");
const CLI = join(import.meta.dir, "../../cli/ecko");
const REPO = join(import.meta.dir, "../..");
const LOCK_PROBE = `/usr/bin/perl -MFcntl=:flock -e 'open(my $d, "<", $ENV{LOCK}) or die $!; exit(flock($d, LOCK_EX | LOCK_NB) ? 0 : 75)'`;
const VERSION = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")).version as string;

let root = "";

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

function setup(loaded = false) {
  root = mkdtempSync(join(tmpdir(), "ecko-menubar-"));
  const home = join(root, "home");
  const bin = join(root, "bin");
  const built = join(root, "built");
  const log = join(root, "calls.log");
  mkdirSync(home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(built, { recursive: true });
  writeFileSync(join(built, "EckoDictation"), "#!/bin/bash\n", { mode: 0o755 });
  writeFileSync(join(built, "EckoMenu"), `#!/bin/bash
echo "app $*" >> ${JSON.stringify(log)}
case "$2" in
 legacy-status) awk -F'"' -v label="\${3:-com.ecko.menu}" '$2 == label && $3 == " => disabled" { disabled=1 } END { print disabled ? "off" : "on" }' ;;
 status) if [ -f "$HOME/login-on" ]; then echo on; else echo off; fi ;;
 on) [ "$FAIL_REGISTER" != 1 ] || exit 1; touch "$HOME/login-on" ;;
 off) [ "$FAIL_UNREGISTER" != 1 ] || exit 1; rm -f "$HOME/login-on" ;;
 running) [ "$WAS_RUNNING" = 1 ] ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(bin, "open"), `#!/bin/bash\necho "open $*" >> ${JSON.stringify(log)}\n`, { mode: 0o755 });
  writeFileSync(join(bin, "swift"), `#!/bin/bash
echo "swift $*" >> ${JSON.stringify(log)}
case "$*" in *--show-bin-path*) echo ${JSON.stringify(built)} ;; esac
`, { mode: 0o755 });
  writeFileSync(join(bin, "codesign"), `#!/bin/bash
echo "codesign $*" >> ${JSON.stringify(log)}
`, { mode: 0o755 });
  writeFileSync(join(bin, "launchctl"), `#!/bin/bash
echo "launchctl $*" >> ${JSON.stringify(log)}
if [ "$1" = print ]; then [ "$LEGACY_RUNNING" != 1 ] || echo "  pid = 123"; exit ${loaded ? 0 : 113}; fi
if [ "$1" = print-disabled ]; then echo "$LEGACY_STATE"; fi
`, { mode: 0o755 });
  writeFileSync(join(bin, "lsregister"), `#!/bin/bash\necho "lsregister $*" >> ${JSON.stringify(log)}\n`, { mode: 0o755 });
  const system = join(root, "system");
  mkdirSync(system, { recursive: true });
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, ECKO_SHIM_SYSTEM_PREFIX: system, ECKO_LSREGISTER_BIN: join(bin, "lsregister") };
  return { home, env, log };
}

function readPlist(path: string): Record<string, unknown> {
  const python = Bun.which("python3");
  if (!python) throw new Error("python3 is required to parse the generated Info.plist files in this test; install Python 3 and rerun.");
  const parsed = Bun.spawnSync([python, "-I", "-c", "import json, plistlib, sys; print(json.dumps(plistlib.load(open(sys.argv[1], 'rb'))))", path]);
  if (parsed.exitCode !== 0) throw new Error(`invalid plist ${path}: ${parsed.stderr.toString()}`);
  return JSON.parse(parsed.stdout.toString());
}

async function run(bin: string, args: string[], env: Record<string, string>) {
  const proc = Bun.spawn(["/bin/bash", bin, ...args], { env, stdout: "pipe", stderr: "pipe" });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

describe("scripts/menubar.sh", () => {
  test("install builds, assembles an LSUIElement app, signs it, and registers the app itself for Open at Login", async () => {
    const { home, env, log } = setup();
    const result = await run(SCRIPT, ["install"], env);
    expect(result.exitCode).toBe(0);
    const app = join(home, "Library/Application Support/ecko/Ecko.app");
    expect(existsSync(join(app, "Contents/MacOS/EckoMenu"))).toBe(true);
    const info = readPlist(join(app, "Contents/Info.plist"));
    expect(info.NSMicrophoneUsageDescription).toBeUndefined();
    expect(info.NSSpeechRecognitionUsageDescription).toBeUndefined();
    const host = join(app, "Contents/Helpers/Ecko Dictation.app/Contents");
    expect(existsSync(join(host, "MacOS/EckoDictation"))).toBe(true);
    const hostInfo = readPlist(join(host, "Info.plist"));
    expect(hostInfo.CFBundleIdentifier).toBe("com.ecko.dictation");
    expect(hostInfo.NSMicrophoneUsageDescription).toBeString();
    expect(hostInfo.NSMicrophoneUsageDescription).not.toBe("");
    expect(hostInfo.NSSpeechRecognitionUsageDescription).toBeString();
    expect(hostInfo.NSSpeechRecognitionUsageDescription).not.toBe("");
    expect(hostInfo.LSUIElement).toBe(true);
    expect(info.LSUIElement).toBe(true);
    expect(info.CFBundleIconFile).toBe("AppIcon");
    expect(existsSync(join(app, "Contents/Resources/AppIcon.icns"))).toBe(true);
    expect(info.CFBundleIdentifier).toBe("com.ecko.menu");
    expect(existsSync(join(home, "Library/LaunchAgents/com.ecko.menu.plist"))).toBe(false);
    const calls = readFileSync(log, "utf8");
    expect(calls).toContain("swift build -c release");
    const signed = calls.split("\n").filter(line => line.startsWith("codesign --force --sign - "));
    expect(signed).toHaveLength(2);
    expect(signed[1]).toContain("/.menubar.");
    expect(signed[0]).toBe(`${signed[1]}/Contents/Helpers/Ecko Dictation.app`);
    expect(calls).toContain(`lsregister -f ${app}`);
    expect(calls.indexOf("codesign ")).toBeLessThan(calls.indexOf("lsregister -f"));
    expect(calls).toContain("app --login-item on");
    expect(calls).toContain(`open ${app}`);
    expect(calls).not.toContain("launchctl bootstrap");
    expect(calls).not.toMatch(/com\.ecko\.plist/);
    expect(calls).not.toMatch(/com\.ecko(\s|$)/m);
  });

  test("install bundles the command line tool launcher and the shim installer", async () => {
    const { home, env } = setup();
    expect((await run(SCRIPT, ["install"], env)).exitCode).toBe(0);
    const resources = join(home, "Library/Application Support/ecko/Ecko.app/Contents/Resources");
    expect(readFileSync(join(resources, "cli-name"), "utf8").trim()).toBe("ecko");
    expect(readFileSync(join(resources, "ecko-source"), "utf8").trim()).toBe(REPO);
    expect(existsSync(join(resources, "cli-shim.sh"))).toBe(true);
    const launcher = join(resources, "bin/ecko");
    const version = Bun.spawnSync([launcher, "--version"], { env });
    expect(version.stdout.toString().trim()).toBe(VERSION);
    for (const alias of ["ecko-cli", "agent-echo"]) {
      const result = Bun.spawnSync([join(resources, "bin", alias), "--version"], { env });
      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString().trim()).toBe(VERSION);
    }
    const prefix = join(root, "prefix");
    const shim = await run(join(resources, "cli-shim.sh"), ["install", "--prefix", prefix], env);
    expect(shim.exitCode).toBe(0);
    expect(readlinkSync(join(prefix, "ecko"))).toBe(launcher);
    const viaLink = Bun.spawnSync([join(prefix, "ecko"), "--version"], { env });
    expect(viaLink.stdout.toString().trim()).toBe(VERSION);
  });

  test("uninstall prunes a command line tool link left pointing into the removed app", async () => {
    const { home, env } = setup();
    await run(SCRIPT, ["install"], env);
    const resources = join(home, "Library/Application Support/ecko/Ecko.app/Contents/Resources");
    const prefix = join(root, "prefix");
    const withPrefix = { ...env, ECKO_SHIM_PREFIX: prefix };
    expect((await run(join(resources, "cli-shim.sh"), ["install"], withPrefix)).exitCode).toBe(0);
    expect((await run(SCRIPT, ["uninstall"], withPrefix)).exitCode).toBe(0);
    expect(() => lstatSync(join(prefix, "ecko"))).toThrow();
  });

  for (const setting of ["enabled", "disabled"]) {
    test(`migrates a ${setting} legacy job, then respects an external Open at Login change`, async () => {
      const { home, env, log } = setup();
      const plist = join(home, "Library/LaunchAgents/com.ecko.menu.plist");
      mkdirSync(join(home, "Library/LaunchAgents"), { recursive: true });
      writeFileSync(plist, "legacy");
      expect((await run(SCRIPT, ["install"], { ...env, LEGACY_STATE: `"com.ecko.menu" => ${setting}` })).exitCode).toBe(0);
      expect(existsSync(plist)).toBe(false);
      const registration = join(home, "login-on");
      expect(existsSync(registration)).toBe(setting === "enabled");
      if (setting === "enabled") rmSync(registration); else writeFileSync(registration, "on");
      expect((await run(SCRIPT, ["install"], env)).exitCode).toBe(0);
      expect(existsSync(registration)).toBe(setting !== "enabled");
      expect(readFileSync(log, "utf8")).toContain("app --login-item quit");
    });
  }

  test("a disabled pre-rename Echo login item stays off", async () => {
    const { home, env } = setup();
    const agents = join(home, "Library/LaunchAgents");
    mkdirSync(agents, { recursive: true });
    writeFileSync(join(agents, "com.echo.menu.plist"), "legacy");
    const result = await run(SCRIPT, ["install"], { ...env, LEGACY_STATE: '"com.ecko.menu" => enabled\n"com.echo.menu" => disabled' });
    expect(result.exitCode).toBe(0);
    expect(existsSync(join(home, "login-on"))).toBe(false);
  });

  test("a failed reinstall reopens the previously running native app", async () => {
    const { home, env, log } = setup();
    expect((await run(SCRIPT, ["install"], env)).exitCode).toBe(0);
    writeFileSync(log, "");
    expect((await run(SCRIPT, ["install"], { ...env, WAS_RUNNING: "1", FAIL_REGISTER: "1" })).exitCode).not.toBe(0);
    expect(readFileSync(log, "utf8")).toContain(`open ${home}/Library/Application Support/ecko/Ecko.app`);
  });

  test("uninstall retires a pending Echo menu migration without an Ecko app", async () => {
    const { home, env } = setup();
    const agents = join(home, "Library/LaunchAgents");
    const pending = join(agents, "com.echo.menu.plist.migrated-pending");
    mkdirSync(agents, { recursive: true });
    writeFileSync(pending, "legacy");
    const oldApp = join(home, "Library/Application Support/echo/EchoMenu.app");
    mkdirSync(oldApp, { recursive: true });
    const stubRm = join(root, "bin/rm");
    writeFileSync(stubRm, `#!/bin/bash\nif [[ "$*" == *EchoMenu.app* ]]; then exit 1; fi\nexec /bin/rm "$@"\n`, { mode: 0o755 });
    const script = join(REPO, "scripts/uninstall.sh");
    expect((await run(script, ["--keep-registrations", "--check"], env)).stdout).toContain("would retire pending Echo menu migration");
    expect(existsSync(pending)).toBe(true);
    expect((await run(script, ["--keep-registrations"], env)).exitCode).not.toBe(0);
    expect(existsSync(pending)).toBe(true);
    rmSync(stubRm);
    expect((await run(script, ["--keep-registrations"], env)).exitCode).toBe(0);
    expect(existsSync(pending)).toBe(false);
    const archives = readdirSync(agents).filter(name => name.startsWith("com.echo.menu.plist.migrated-"));
    expect(archives).toHaveLength(1);
    expect(archives[0]).not.toContain("$");
    expect(readFileSync(join(agents, archives[0]), "utf8")).toBe("legacy");
  });

  test("failed native menu removal preserves the daemon and payload", async () => {
    const { home, env } = setup();
    const plist = join(home, "Library/LaunchAgents/com.ecko.plist");
    const payload = join(home, "Library/Application Support/ecko/payload");
    mkdirSync(join(home, "Library/LaunchAgents"), { recursive: true });
    mkdirSync(payload, { recursive: true });
    writeFileSync(plist, "daemon");
    expect((await run(SCRIPT, ["install"], env)).exitCode).toBe(0);
    expect((await run(join(REPO, "scripts/uninstall.sh"), ["--keep-registrations"], { ...env, FAIL_UNREGISTER: "1" })).exitCode).not.toBe(0);
    expect(existsSync(plist)).toBe(true);
    expect(existsSync(payload)).toBe(true);
  });

  test.each(["missing", "unsafe"])("uninstall preserves the menu when adapter preflight is %s", async scenario => {
    const { home, env, log } = setup();
    const extension = join(home, ".omp/agent/extensions/ecko-voice");
    mkdirSync(dirname(extension), { recursive: true });
    symlinkSync(join(REPO, "adapters/omp"), extension);
    if (scenario === "unsafe") writeFileSync(join(root, "bin/bun"), "#!/bin/bash\nexit 2\n", { mode: 0o755 });
    expect((await run(SCRIPT, ["install"], env)).exitCode).toBe(0);
    const result = await run(join(REPO, "scripts/uninstall.sh"), [], env);
    expect(result.exitCode).toBe(2);
    expect(existsSync(join(home, "Library/Application Support/ecko/Ecko.app"))).toBe(true);
    expect(readFileSync(log, "utf8")).not.toContain("--login-item off");
    expect(lstatSync(extension).isSymbolicLink()).toBe(true);
  });

  test("a failed native menu removal keeps adapter registrations on a default uninstall", async () => {
    const { home, env, log } = setup();
    const plist = join(home, "Library/LaunchAgents/com.ecko.plist");
    const extension = join(home, ".omp/agent/extensions/ecko-voice");
    mkdirSync(dirname(extension), { recursive: true });
    mkdirSync(dirname(plist), { recursive: true });
    writeFileSync(plist, "daemon");
    symlinkSync(join(REPO, "adapters/omp"), extension);
    writeFileSync(join(root, "bin/bun"), `#!/bin/bash\necho "bun $*" >> ${JSON.stringify(log)}\n`, { mode: 0o755 });
    expect((await run(SCRIPT, ["install"], env)).exitCode).toBe(0);
    const result = await run(join(REPO, "scripts/uninstall.sh"), [], { ...env, FAIL_UNREGISTER: "1" });
    expect(result.exitCode).not.toBe(0);
    expect(readFileSync(log, "utf8")).not.toMatch(/remove-adapters\.ts omp$/m);
    expect(lstatSync(extension).isSymbolicLink()).toBe(true);
    expect(existsSync(plist)).toBe(true);
    const check = await run(join(REPO, "scripts/uninstall.sh"), ["--check"], { ...env, FAIL_UNREGISTER: "1" });
    expect(check.exitCode).toBe(0);
    expect(readFileSync(log, "utf8")).toContain("remove-adapters.ts omp --check");
  });

  test("a failed native registration keeps the old menu agent and bundle", async () => {
    const { home, env, log } = setup(true);
    const app = join(home, "Library/Application Support/ecko/Ecko.app");
    const plist = join(home, "Library/LaunchAgents/com.ecko.menu.plist");
    mkdirSync(app, { recursive: true });
    mkdirSync(join(home, "Library/LaunchAgents"), { recursive: true });
    writeFileSync(join(app, "previous"), "previous");
    writeFileSync(plist, "legacy");
    const result = await run(SCRIPT, ["install"], { ...env, FAIL_REGISTER: "1" });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("Reverting");
    expect(existsSync(join(app, "previous"))).toBe(true);
    expect(existsSync(plist)).toBe(true);
    expect(readFileSync(log, "utf8")).toMatch(/launchctl bootstrap gui\/\d+ .*com\.ecko\.menu\.plist/);
  });

  test("failed migration reopens a running legacy menu without enabling login", async () => {
    const { home, env, log } = setup(true);
    const agents = join(home, "Library/LaunchAgents");
    mkdirSync(agents, { recursive: true });
    mkdirSync(join(home, "Library/Application Support/ecko/Ecko.app"), { recursive: true });
    writeFileSync(join(agents, "com.ecko.menu.plist"), "legacy");
    const result = await run(SCRIPT, ["install"], { ...env, LEGACY_STATE: '"com.ecko.menu" => disabled', LEGACY_RUNNING: "1", FAIL_UNREGISTER: "1" });
    expect(result.exitCode).not.toBe(0);
    const calls = readFileSync(log, "utf8");
    expect(calls).toContain(`open ${home}/Library/Application Support/ecko/Ecko.app`);
    expect(calls).not.toContain("launchctl bootstrap");
  });

  test("refuses replacement and removal while the installed Dictation executable is in use", async () => {
    const { home, env } = setup();
    expect((await run(SCRIPT, ["install"], env)).exitCode).toBe(0);
    const host = join(home, "Library/Application Support/ecko/Ecko.app/Contents/Helpers/Ecko Dictation.app/Contents/MacOS/EckoDictation");
    writeFileSync(join(root, "bin/lsof"), '#!/bin/bash\n[ "$2" = "$HOST_BIN" ] || exit 1\necho 123\n', { mode: 0o755 });
    for (const operation of ["uninstall", "install"]) {
      const result = await run(SCRIPT, [operation], { ...env, HOST_BIN: host });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Quit Ecko Dictation");
      expect(existsSync(host)).toBe(true);
    }
  });

  test.skipIf(process.platform !== "darwin")("a launch after the running-app probe cannot acquire the maintenance lock", async () => {
    const { home, env } = setup();
    const lock = join(home, "Library/Application Support/ecko");
    const probe = join(root, "probe");
    expect((await run(SCRIPT, ["install"], env)).exitCode).toBe(0);
    writeFileSync(join(root, "bin/launchctl"), `#!/bin/bash
if [[ "$1" == bootout ]]; then
  ${LOCK_PROBE}
  echo "$?" >> "$PROBE"
fi
[ "$1" != print ]
`, { mode: 0o755 });
    for (const operation of ["install", "uninstall"]) {
      writeFileSync(probe, "");
      expect((await run(SCRIPT, [operation], { ...env, LOCK: lock, PROBE: probe })).exitCode).toBe(0);
      expect(readFileSync(probe, "utf8").trim()).toBe("75");
      expect(Bun.spawnSync(["/bin/bash", "-c", LOCK_PROBE], { env: { ...env, LOCK: lock } }).exitCode).toBe(0);
    }
  });

  test.skipIf(process.platform !== "darwin")("initial installation locks before the executable exists and uninstall owns the lock before service changes", async () => {
    const { home, env } = setup();
    const lock = join(home, "Library/Application Support/ecko");
    const probe = join(root, "probe");
    const environment = { ...env, LOCK: lock, PROBE: probe };
    writeFileSync(join(root, "bin/launchctl"), ["#!/bin/bash", 'if [[ "$1" == list || "$1" == bootout ]]; then',
      LOCK_PROBE, '  echo "$1 $?" >> "$PROBE"', "fi", '[ "$1" != print ]', ""].join("\n"), { mode: 0o755 });
    writeFileSync(join(root, "bin/lsof"), "#!/bin/bash\nexit 1\n", { mode: 0o755 });
    expect((await run(SCRIPT, ["install"], environment)).exitCode).toBe(0);
    const result = await run(join(REPO, "scripts/uninstall.sh"), ["--keep-registrations"], environment);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(readFileSync(probe, "utf8").trim().split("\n")).toEqual(["bootout 75", "bootout 75", "list 75"]);
  });

  test("install again replaces the running copy", async () => {
    const { env, log } = setup(true);
    expect((await run(SCRIPT, ["install"], env)).exitCode).toBe(0);
    expect(readFileSync(log, "utf8")).toMatch(/launchctl bootout gui\/\d+\/com\.ecko\.menu/);
  });

  test("uninstall removes the app and its LaunchAgent, nothing else", async () => {
    const { home, env, log } = setup();
    await run(SCRIPT, ["install"], env);
    mkdirSync(join(home, "Library/LaunchAgents"), { recursive: true });
    const daemonPlist = join(home, "Library/LaunchAgents/com.ecko.plist");
    writeFileSync(daemonPlist, "daemon");
    const result = await run(SCRIPT, ["uninstall"], env);
    expect(result.exitCode).toBe(0);
    expect(readFileSync(log, "utf8")).toContain(`lsregister -u ${join(home, "Library/Application Support/ecko/Ecko.app")}`);
    expect(existsSync(join(home, "Library/Application Support/ecko/Ecko.app"))).toBe(false);
    expect(existsSync(join(home, "Library/LaunchAgents/com.ecko.menu.plist"))).toBe(false);
    expect(readFileSync(daemonPlist, "utf8")).toBe("daemon");
    expect(existsSync(join(home, "login-on"))).toBe(false);
  });

  test("status reports not installed with the recovery command", async () => {
    const { env } = setup();
    const result = await run(SCRIPT, ["status"], env);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("not installed");
    expect(result.stdout).toContain("cli/ecko menubar install");
  });

  test("install without a Swift toolchain fails with the fix", async () => {
    const { env } = setup();
    rmSync(join(root, "bin/swift"));
    const result = await run(SCRIPT, ["install"], { ...env, PATH: `${join(root, "bin")}:/bin` });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("xcode-select --install");
  });

  test("an unknown argument prints usage", async () => {
    const { env } = setup();
    expect((await run(SCRIPT, ["banana"], env)).exitCode).toBe(2);
  });

  test("cli/ecko menubar delegates to the script", async () => {
    const { env } = setup();
    const result = await run(CLI, ["menubar", "status"], env);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Menu bar app:");
  });
});
