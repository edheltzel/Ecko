import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "../..");

for (const failure of ["unload", "bootout", "both", "echo-unload", "menu-quarantine"] as const) {
  test(`first Echo cutover restores jobs safely after ${failure} failure`, () => {
    const home = mkdtempSync(join(tmpdir(), "ecko-cutover-safety-"));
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
      const agents = join(home, "Library/LaunchAgents");
      for (const label of ["com.echo", "com.echo.menu"]) {
        put(join(agents, `${label}.plist`), label);
        put(join(home, "state", label), "loaded");
      }
      executable("bun", "exit 0");
      executable("curl", "exit 7");
      executable("lsof", "exit 1");
      executable("sleep", "exit 0");
      executable("mv", `if [ "$FAILURE" = menu-quarantine ]; then
  case "$1" in */com.echo.menu.plist) exit 1 ;; esac
fi
exec /bin/mv "$@"`);
      executable("launchctl", `printf '%s\\n' "$*" >> "$HOME/calls"
case "$1" in
  list)
    for label in com.ecko com.echo com.echo.menu; do
      [ ! -f "$HOME/state/$label" ] || echo "111 0 $label"
    done ;;
  load)
    label="$(basename "$2" .plist)"
    touch "$HOME/state/$label" ;;
  bootout)
    case "$2" in
      */com.ecko)
        case "$FAILURE" in bootout|both) exit 1 ;; esac
        rm -f "$HOME/state/com.ecko" ;;
      */com.echo.menu) rm -f "$HOME/state/com.echo.menu" ;;
    esac ;;
  unload)
    case "$2" in
      */com.ecko.plist)
        case "$FAILURE" in unload|both) exit 1 ;; esac
        rm -f "$HOME/state/com.ecko" ;;
      */com.echo.plist)
        [ "$FAILURE" != echo-unload ] || exit 1
        rm -f "$HOME/state/com.echo" ;;
      */com.echo.menu.plist) rm -f "$HOME/state/com.echo.menu" ;;
    esac ;;
esac
exit 0`);
      const result = Bun.spawnSync(["/bin/bash", join(repo, "scripts/install.sh"), "--adapter", "none"], {
        cwd: home,
        env: {
          HOME: home,
          PATH: `${home}/bin:/bin:/usr/bin:/usr/sbin:/sbin`,
          ECKO_SKIP_WORKSPACE_LINK: "1",
          ECKO_CONFIG_FILE: join(home, ".config/ecko/config.json"),
          PORT: "18969",
          FAILURE: failure,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const output = result.stdout.toString() + result.stderr.toString();
      expect(result.exitCode).not.toBe(0);
      const calls = readFileSync(join(home, "calls"), "utf8").split("\n");
      if (failure === "both") {
        expect(existsSync(join(home, "state/com.ecko"))).toBe(true);
        expect(existsSync(join(home, "state/com.echo"))).toBe(false);
        expect(existsSync(join(home, "state/com.echo.menu"))).toBe(false);
        expect(calls).not.toContain(`load ${join(agents, "com.echo.plist")}`);
        expect(calls).not.toContain(`load ${join(agents, "com.echo.menu.plist")}`);
        expect(output).toContain(`launchctl bootout gui/${process.getuid!()}/com.ecko`);
        expect(output).toContain("Echo jobs were not reloaded");
      } else {
        expect(existsSync(join(home, "state/com.ecko"))).toBe(false);
        expect(existsSync(join(home, "state/com.echo"))).toBe(true);
        expect(existsSync(join(home, "state/com.echo.menu"))).toBe(true);
        expect(existsSync(join(agents, "com.ecko.plist"))).toBe(false);
        expect(readdirSync(agents).some(name => name.includes(".migrated-"))).toBe(false);
        if (failure === "echo-unload") {
          expect(calls).not.toContain(`load ${join(agents, "com.echo.plist")}`);
        }
      }
      expect(readFileSync(join(agents, "com.echo.plist"), "utf8")).toBe("com.echo");
      expect(readFileSync(join(agents, "com.echo.menu.plist"), "utf8")).toBe("com.echo.menu");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);
}
