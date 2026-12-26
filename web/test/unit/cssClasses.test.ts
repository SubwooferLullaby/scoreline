/**
 * Every class a component asks a CSS module for exists there. TypeScript
 * can't say (a module's classes are a plain record), and a class deleted while
 * something still wears it fails nothing else: the page just loses its layout.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";

const src = resolve(import.meta.dirname, "../../src");
const files = readdirSync(src, { recursive: true, encoding: "utf8" }).map((f) => join(src, f));
const read = (file: string) => readFileSync(file, "utf8");

const defined = new Map(
  files
    .filter((f) => f.endsWith(".module.css"))
    .map((f) => {
      const css = read(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/"[^"]*"/g, "");
      return [f, new Set([...css.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]!))] as const;
    }),
);
const code = files.filter((f) => /\.tsx?$/.test(f)).map((file) => ({ file, text: read(file) }));

/** What each file calls the modules it imports: `import styles from "./X.module.css"`. */
const imports = (file: string, text: string) =>
  [...text.matchAll(/import (\w+) from "([^"]+\.module\.css)"/g)].map((m) => ({ name: m[1]!, module: resolve(dirname(file), m[2]!) }));

/** Modules shared under another name: `export { styles as partStyles }`, `export const formStyles = styles`. */
const shared = new Map(
  code.flatMap(({ file, text }) =>
    imports(file, text).flatMap(({ name, module }) => [...text.matchAll(new RegExp(`\\b${name} as (\\w+)|export const (\\w+) = ${name};`, "g"))].map((m) => [(m[1] ?? m[2])!, module] as const)),
  ),
);

it("no component wears a class its stylesheet doesn't have", () => {
  const missing: string[] = [];
  let checked = 0;
  for (const { file, text } of code) {
    const own = imports(file, text);
    for (const { name, module } of [...own, ...[...shared].map(([name, module]) => ({ name, module }))]) {
      for (const [, cls] of text.matchAll(new RegExp(`\\b${name}\\.([A-Za-z_]\\w*)`, "g"))) {
        checked += 1;
        if (!defined.get(module)?.has(cls!)) missing.push(`${file.slice(src.length + 1)}: ${name}.${cls}`);
      }
    }
  }
  expect(shared.size).toBeGreaterThan(1);
  expect(checked).toBeGreaterThan(2000);
  expect(missing).toEqual([]);
});
