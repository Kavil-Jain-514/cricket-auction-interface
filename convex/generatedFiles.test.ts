// @vitest-environment node
// AUDIT 2026-12 F-18: convex/_generated is committed with the change that
// needs it. A module added without running `npx convex dev` (or
// `npx convex codegen`) is missing from api.d.ts: `api.thatModule` doesn't
// typecheck for anyone who checks out the branch, and deploys differ from
// what was reviewed. This checks the committed api.d.ts lists exactly the
// modules Convex would generate it for, without needing a deployment.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, test } from "vitest";

const CONVEX_DIR = join(process.cwd(), "convex");
const ENTRY_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];

/**
 * The modules Convex bundles, by the rules of its own bundler
 * (convex/dist/cjs/bundler entryPoints): every JS/TS file under convex/
 * except _generated/, schema, dotfiles, names with more than one dot (tests,
 * auth.config) or a space, and TypeScript files with no import or export.
 */
function convexModules(dir = CONVEX_DIR): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const rel = relative(CONVEX_DIR, path);
    if (statSync(path).isDirectory()) {
      if (rel === "_generated") continue;
      out.push(...convexModules(path));
      continue;
    }
    const ext = ENTRY_EXTENSIONS.find((e) => name.endsWith(e));
    if (!ext) continue;
    if (name.startsWith(".") || name.startsWith("#")) continue;
    if (name === "schema.ts" || name === "schema.js") continue;
    if ((name.match(/\./g) ?? []).length > 1) continue;
    if (rel.includes(" ")) continue;
    if ((ext === ".ts" || ext === ".tsx") && !/^\s{0,100}(import|export)/m.test(readFileSync(path, "utf8"))) continue;
    out.push(rel.slice(0, -ext.length).split(sep).join("/"));
  }
  return out.sort();
}

function modulesInApiDts(): string[] {
  const dts = readFileSync(join(CONVEX_DIR, "_generated", "api.d.ts"), "utf8");
  return [...dts.matchAll(/^import type \* as \w+ from "\.\.\/(.+)\.js";$/gm)].map((m) => m[1]).sort();
}

describe("convex/_generated is up to date", () => {
  test("api.d.ts lists every Convex module, and only those", () => {
    const onDisk = convexModules();
    const generated = modulesInApiDts();
    const missing = onDisk.filter((m) => !generated.includes(m));
    const stale = generated.filter((m) => !onDisk.includes(m));
    // Fix: run `npx convex dev` (or `npx convex codegen`) and commit convex/_generated.
    expect({ missing, stale }).toEqual({ missing: [], stale: [] });
  });

  test("the module rules match Convex's: tests, schema and auth.config are not modules", () => {
    const modules = convexModules();
    expect(modules).toContain("auctions");
    expect(modules).not.toContain("schema");
    expect(modules).not.toContain("auth.config");
    expect(modules.some((m) => m.endsWith(".test"))).toBe(false);
  });
});
