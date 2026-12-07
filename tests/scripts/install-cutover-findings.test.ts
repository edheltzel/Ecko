import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "../..");

function withCutover(failure: "large-list" | "health", verify: (home: string, output: string) => void) {
  const home = mkdtempSync(join(tmpdir(), "ecko-cutover-findings-"));
  const put = (path: string, contents: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  };
  const executable = (name: string, body: string) => {
    const path = join(home, "bin", name);
    put(path, `#!/bin/bash\n${body}\n`);
    chmodSync(path, 0o755);
  };
  try {
    for (const label of ["com.echo", "com.echo.menu"]) {
      put(join(home, "Library/LaunchAgents", `${label}.plist`), label);
      put(join(home, "state", label), "loaded");
    }
    put(join(home, "Library/Application Support/echo/payload/current/core/server.ts"), "scratch payload");
    executable("bun", "exit 0");
    executable("lsof", "exit 1");
    executable("sleep", "exit 0");
    executable("curl", '[ -f "$HOME/state/echo-restored" ]');
    executable("launchctl", `printf '%s\\n' "$*" >> "$HOME/calls"
case "$1" in
  list)
    for label in com.ecko com.echo com.echo.menu; do
      [ ! -f "$HOME/state/$label" ] || echo "111 0 $label"
    done
    if [ "$FAILURE" = large-list ] && [ -f "$HOME/state/com.ecko" ]; then
      awk 'BEGIN { for (i = 0; i < 30000; i++) print "222 0 unrelated.long.launch.agent.label." i }'
    fi ;;
  load)
    label="$(basename "$2" .plist)"
    touch "$HOME/state/$label"
    [ "$label" != com.echo ] || touch "$HOME/state/echo-restored" ;;
  bootout)
    case "$2" in
      */com.ecko)
        [ "$FAILURE" != large-list ] || exit 1
        rm -f "$HOME/state/com.ecko" ;;
      */com.echo.menu) rm -f "$HOME/state/com.echo.menu" ;;
    esac ;;
  unload)
    label="$(basename "$2" .plist)"
    if [ "$label" = com.ecko ] && [ "$FAILURE" = large-list ]; then exit 1; fi
    rm -f "$HOME/state/$label" ;;
esac
exit 0`);
    const result = Bun.spawnSync(["/bin/bash", join(repo, "scripts/install.sh"), "--adapter", "none"], {
      cwd: home,
      env: {
        HOME: home,
        PATH: `${home}/bin:/bin:/usr/bin:/usr/sbin:/sbin`,
        ECKO_SKIP_WORKSPACE_LINK: "1",
        ECKO_CONFIG_FILE: join(home, ".config/ecko/config.json"),
        PORT: "18972",
        FAILURE: failure,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).not.toBe(0);
    verify(home, result.stdout.toString() + result.stderr.toString());
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("large launchctl listings never reload Echo while Ecko remains loaded", () => {
  withCutover("large-list", (home, output) => {
    expect(existsSync(join(home, "state/com.ecko"))).toBe(true);
    expect(existsSync(join(home, "state/com.echo"))).toBe(false);
    expect(existsSync(join(home, "state/com.echo.menu"))).toBe(false);
    expect(readFileSync(join(home, "calls"), "utf8").split("\n")).not.toContain(`load ${join(home, "Library/LaunchAgents/com.echo.plist")}`);
    expect(output).toContain("Echo jobs were not reloaded");
  });
}, 30_000);

test("rollback checks health only after restoring the previously loaded Echo daemon", () => {
  withCutover("health", (home, output) => {
    expect(existsSync(join(home, "state/com.ecko"))).toBe(false);
    expect(existsSync(join(home, "state/com.echo"))).toBe(true);
    expect(existsSync(join(home, "state/com.echo.menu"))).toBe(true);
    expect(existsSync(join(home, "state/echo-restored"))).toBe(true);
    expect(output).toContain("Restored the payload that was running before this install");
    expect(output).not.toContain("ROLLBACK INCOMPLETE");
  });
}, 30_000);

