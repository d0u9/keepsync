/// <reference types="vite/client" />
import { expect, it } from "vitest";
import rules from "../AGENTS.md?raw";
import biome from "../biome.json" with { type: "json" };
import ownership from "../docs/ownership.md?raw";

// The rules and the code must name the same things.

const modules = import.meta.glob<object>(["./*.ts", "!./*.test.ts"], { eager: true });
// A glob leaves out the file it is in.
const tests = ["rules.test.ts"].concat(
  Object.keys(import.meta.glob("./*.test.ts")).map((path) => path.slice(2)),
);
const texts = import.meta.glob<string>(["./*.ts", "../*.md", "../docs/**/*.md", "../testdata/**"], {
  eager: true,
  query: "?raw",
  import: "default",
});
const names = Object.keys(modules).map((path) => path.slice(2, -3));

const quoted = (text = "") => [...text.matchAll(/`([^`]+)`/g)].map((m) => String(m[1]));
const section = (title: string) =>
  rules.split(`### ${title}\n`)[1]?.split(/^###? /m)[0] ?? expect.fail(`no section ${title}`);
const rows = (text: string) =>
  text
    .split("\n")
    .filter((line) => line.startsWith("| ") && !line.startsWith("| ---"))
    .slice(1)
    .map((line) => line.split("|").slice(1, -1));

// allowed is what a cell of the module table lets a module import.
function allowed(cell = ""): string[] {
  if (cell.trim() === "none") return [];
  const listed = quoted(cell);
  return cell.includes("all but") ? names.filter((n) => !listed.includes(n)) : listed;
}

it("has one row in the module table for each module", () => {
  const listed = rows(section("Modules")).map(([module]) => quoted(module)[0]);
  expect(listed.sort()).toEqual(names.sort());
});

it("lets Biome allow the imports that the module table names", () => {
  for (const [module, , imports] of rows(section("Modules"))) {
    const [name] = quoted(module);
    const override = biome.overrides.find((o) =>
      Boolean(o.includes[0] === `src/${name}.ts` && o.linter.rules.style.noRestrictedImports),
    );
    const groups = override?.linter.rules.style.noRestrictedImports?.options.patterns ?? [];
    const files = groups.flatMap((p) => p.group).filter((g) => g.includes("./"));
    const wanted = allowed(imports).filter((n) => n !== name);
    expect(files.sort(), name).toEqual(["./**", ...wanted.map((n) => `!./${n}.js`)].sort());
  }
});

it("has an owner in the ownership table for each exported function, class and value", () => {
  const owned = rows(ownership).flatMap(([, use]) => {
    const all = quoted(use);
    const file = all.find((q) => q.startsWith("src/"));
    return all.filter((q) => /^\w+$/.test(q)).map((q) => `${file} ${q}`);
  });
  const exported = Object.entries(modules).flatMap(([path, module]) =>
    Object.keys(module).map((name) => `src/${path.slice(2)} ${name}`),
  );
  expect(owned).toEqual(expect.arrayContaining(exported));
  expect(exported).toEqual(expect.arrayContaining(owned));
});

it("names every guard that exists, and none that does not", () => {
  const named = quoted(section("Guards"));
  const files = named.filter((n) => n.endsWith(".test.ts")).map((n) => n.replace("src/", ""));
  expect(tests).toEqual(expect.arrayContaining(files));
  const wanted = new Set(named.filter((n) => /^no[A-Z]/.test(n)));
  const used = new Set(JSON.stringify(biome).match(/(?<=")no[A-Z]\w+(?=")/g));
  expect(used).toEqual(wanted);
});

it("is written in the Latin script", () => {
  for (const [path, text] of Object.entries(texts)) {
    const other = text.match(/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u);
    expect(other, path).toBeNull();
  }
});
