import { chmodSync, lstatSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { planLegacySymlinkPrune, type LegacyLinkPlan } from "./owned-symlink.ts";

export function registrationCommandPath(command: unknown): string | null {
  if (typeof command !== "string") return null;
  const words: string[] = [];
  let rest = command.trim();
  while (rest) {
    const token = /^(?:'[^']*'|"(?:\\[\s\S]|[^"\\$`])*"|\\[\s\S]|[^\s'"\\;&|<>()$`])+/.exec(rest)?.[0];
    if (!token) return null;
    words.push(token.replace(/'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])/g, (_, single, double, escaped) =>
      single ?? (double === undefined ? escaped : double.replace(/\\(["\\$`])/g, "$1")),
    ));
    rest = rest.slice(token.length);
    if (rest && !/^\s/.test(rest)) return null;
    rest = rest.trimStart();
  }
  if (/(^|\/)bun$/.test(words[0] ?? "")) return words[words[1] === "run" ? 2 : 1] ?? null;
  return words.length === 1 ? words[0]! : null;
}


export type RegistrationFileRemoval = { path: string; update: (text: string) => string | null };

export function jsonRegistrationRemoval(update: (doc: Record<string, any>) => void): (text: string) => string {
  return (text) => {
    const doc = JSON.parse(text);
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error("registration config must be a JSON object");
    const before = JSON.stringify(doc);
    update(doc);
    return JSON.stringify(doc) === before ? text : `${JSON.stringify(doc, null, 2)}\n`;
  };
}

export function pruneHookCommands(doc: Record<string, any>, owns: (command: unknown) => boolean): void {
  if (!doc.hooks || typeof doc.hooks !== "object" || Array.isArray(doc.hooks)) return;
  for (const [event, groups] of Object.entries(doc.hooks)) {
    if (!Array.isArray(groups)) continue;
    let removed = false;
    const remaining = groups.filter((group) => {
      if (!Array.isArray(group?.hooks)) return true;
      const hooks = group.hooks.filter((hook: { command?: unknown } | null) => !owns(hook?.command));
      if (hooks.length === group.hooks.length) return true;
      removed = true;
      group.hooks = hooks;
      return hooks.length > 0;
    });
    if (!removed) continue;
    if (remaining.length === 0) delete doc.hooks[event];
    else doc.hooks[event] = remaining;
  }
}

export function skillRemovalPlans(directory: string, host: string, adapterDirectory = dirname(realpathSync(process.argv[1]!))): Array<LegacyLinkPlan | null> {
  return ["ecko-mute", "ecko-mode", "echo-mute", "echo-mode"].map((name) =>
    registrationLinkRemoval(join(directory, name), join(adapterDirectory, "skills", name), (target) => new RegExp(`(^|/)adapters/${host}/skills/${name}/?$`).test(target)),
  );
}

export function removeRegistrations(options: {
  files?: RegistrationFileRemoval[];
  links?: Array<LegacyLinkPlan | null>;
  check?: boolean;
}): never {
  try {
    const files = (options.files ?? []).flatMap(({ path, update }) => {
      try {
        lstatSync(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      }
      const real = realpathSync(path);
      const before = readFileSync(real, "utf8");
      const after = update(before);
      return after === before ? [] : [{ path, real, after }];
    });
    const links = (options.links ?? []).filter((plan): plan is LegacyLinkPlan => plan !== null);
    const changed = files.length > 0 || links.length > 0;
    for (const file of files) console.log(`${options.check ? "would remove" : "remove"} registration: ${file.path}`);
    for (const link of links) console.log(`${options.check ? "would remove" : "remove"} link: ${link.destination}`);
    if (options.check) process.exit(changed ? 3 : 0);
    for (const { path, real, after } of files) {
      if (after === null) {
        unlinkSync(path);
        continue;
      }
      const temporary = `${real}.remove-${process.pid}`;
      writeFileSync(temporary, after, { mode: statSync(real).mode & 0o777 });
      chmodSync(temporary, statSync(real).mode & 0o777);
      renameSync(temporary, real);
    }
    for (const link of links) unlinkSync(link.destination);
    process.exit(0);
  } catch (error) {
    console.error(`FATAL: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}
export function registrationLinkRemoval(destination: string, source: string, owns: (target: string) => boolean): LegacyLinkPlan | null {
  return planLegacySymlinkPrune(destination, (target) => {
    if (owns(target)) return true;
    try {
      return realpathSync(resolve(dirname(destination), target)) === realpathSync(source);
    } catch {
      return false;
    }
  });
}
