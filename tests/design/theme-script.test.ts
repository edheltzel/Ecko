import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

const KEY = "k";

function fromSource(path: string, re: RegExp): string {
  const m = readFileSync(path, "utf8").match(re);
  if (!m) throw new Error("script not found in " + path);
  return new Function("storageKey", "return \`" + m[1] + "\`")(KEY);
}

const themeScript = (_key: string) => fromSource("design/patterns/react/patterns.tsx", /return \`(.*)\`;\n\}/);
const astroScript = () => fromSource("design/patterns/astro/ThemeScript.astro", /const code = \`(.*)\`;/);

function run(script: string, storage: "throw" | string | null, dark: boolean): string | undefined {
  const doc = { documentElement: { dataset: {} as Record<string, string> } };
  const localStorage = {
    getItem() {
      if (storage === "throw") throw new Error("blocked");
      return storage;
    },
  };
  const matchMedia = () => ({ matches: dark });
  const context = createContext({ localStorage, matchMedia, document: doc });
  runInContext('var t = "light";', context);
  runInContext(script, context);
  return doc.documentElement.dataset.theme;
}

test("blocked storage falls back to a dark OS", () => {
  expect(run(themeScript(KEY), "throw", true)).toBe("dark");
});
test("a preexisting global t does not leak into the theme", () => {
  expect(run(themeScript(KEY), "throw", true)).toBe("dark");
  expect(run(themeScript(KEY), null, true)).toBe("dark");
});
test("blocked storage falls back to a light OS", () => {
  expect(run(themeScript(KEY), "throw", false)).toBe("light");
});
test("stored light or dark wins over the OS", () => {
  expect(run(themeScript(KEY), "light", true)).toBe("light");
  expect(run(themeScript(KEY), "dark", false)).toBe("dark");
});
test("an invalid stored value follows the OS", () => {
  expect(run(themeScript(KEY), "blue", true)).toBe("dark");
  expect(run(themeScript(KEY), "blue", false)).toBe("light");
});
test("empty storage follows the OS", () => {
  expect(run(themeScript(KEY), null, true)).toBe("dark");
});
test("the Astro script matches the React script", () => {
  expect(astroScript()).toBe(themeScript(KEY));
});
test("the sample input keeps the focus-visible outline", () => {
  const css = readFileSync("design/patterns/patterns.css", "utf8");
  const rule = css.split("\n").find((l) => l.startsWith(".input:focus"))!;
  expect(rule).not.toContain("outline: none");
});
