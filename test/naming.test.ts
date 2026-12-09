import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// The package must not carry the names of the project it started from, except in the attribution files.
const ROOT = join(import.meta.dirname, "..");
const FORBIDDEN = /\bjev\b|jev-|typesafe|danger-zone/i;
const ATTRIBUTION = new Set(["LICENSE", "NOTICE", "README.md", "docs/changelog.md"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "coverage"]);
const SKIP_FILES = new Set(["package-lock.json", "docs/package-lock.json", "test/naming.test.ts"]);

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return SKIP_DIRS.has(name) ? [] : files(path);
    return [path];
  });

describe("naming", () => {
  it("has no foreign names outside the attribution files", () => {
    const offenders = files(ROOT)
      .map((path) => relative(ROOT, path))
      .filter((rel) => !ATTRIBUTION.has(rel) && !SKIP_FILES.has(rel))
      .filter((rel) => !/\.(png|jpg|jpeg|gif|webp)$/i.test(rel))
      .filter((rel) => FORBIDDEN.test(readFileSync(join(ROOT, rel), "utf8")));
    expect(offenders).toEqual([]);
  });
});
