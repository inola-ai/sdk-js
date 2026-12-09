import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../.github/scripts/release_notes.py", import.meta.url));
const REPO_CHANGELOG = new URL("../docs/changelog.md", import.meta.url);

const dirs: string[] = [];

/** Run release_notes.py against `changelog` in a scratch directory; returns stdout and the notes file. */
const run = (changelog: string, args: string[]): { stdout: string; notes: string | null } => {
  const dir = mkdtempSync(join(tmpdir(), "release-notes-"));
  dirs.push(dir);
  mkdirSync(join(dir, "docs"));
  writeFileSync(join(dir, "docs", "changelog.md"), changelog);
  const env = { ...process.env, GITHUB_OUTPUT: join(dir, "github-output") };
  const stdout = execFileSync("python3", [SCRIPT, ...args], {
    cwd: dir,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  let notes: string | null = null;
  try {
    notes = readFileSync(join(dir, "release-notes.md"), "utf8");
  } catch {
    notes = null;
  }
  return { stdout, notes };
};

const UNRELEASED = "# Changelog\n\n## Unreleased\n\n- a change\n";
const RELEASED = "# Changelog\n\n## v0.1.0 (2026-12-01)\n\n- a change\n";

describe("release_notes.py", () => {
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("lets a dry run pass while the changelog is headed Unreleased, writing no notes", () => {
    const { stdout, notes } = run(UNRELEASED, ["v0.1.0", "0.1.0", "--dry-run"]);
    expect(stdout).toContain("not checked in a dry run");
    expect(notes).toBeNull();
  });

  it("accepts the repository's own changelog in a dry run", () => {
    const changelog = readFileSync(REPO_CHANGELOG, "utf8");
    const pkg: unknown = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    );
    const version = (pkg as { version: string }).version; // package.json always carries a version string
    expect(() => run(changelog, [`v${version}`, version, "--dry-run"])).not.toThrow();
  });

  it("refuses a real release while the changelog is headed Unreleased", () => {
    expect(() => run(UNRELEASED, ["v0.1.0", "0.1.0"])).toThrow(/found 0/);
  });

  it("still checks the tag against the version in a dry run", () => {
    expect(() => run(UNRELEASED, ["v0.2.0", "0.1.0", "--dry-run"])).toThrow(/does not match/);
  });

  it("extracts the notes of a dated release, dry run or not", () => {
    for (const args of [
      ["v0.1.0", "0.1.0"],
      ["v0.1.0", "0.1.0", "--dry-run"],
    ]) {
      const { stdout, notes } = run(RELEASED, args);
      expect(stdout.trim()).toBe("v0.1.0 (2026-12-01)");
      expect(notes).toBe("- a change\n");
    }
  });
});
