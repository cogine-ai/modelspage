import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openCodeHistoryAnchor } from "../src/adapters/opencode-identity-history.js";
import { prepareWebUpstream } from "../web/upstream-history.js";

test("Pages can recover the fixed upstream history with or without the pin in a shallow checkout", async () => {
  const temp = await mkdtemp(join(tmpdir(), "modelspage-pages-history-"));
  try {
    const git = (root: string, args: string[], clock?: string) => {
      const result = Bun.spawnSync(["git", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
        cwd: root, env: { ...process.env, GIT_AUTHOR_DATE: clock, GIT_COMMITTER_DATE: clock },
      });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout.toString().trim();
    };
    const origin = join(temp, "origin");
    git(temp, ["init", "-q", origin]);
    git(origin, ["config", "user.name", "Test"]);
    git(origin, ["config", "user.email", "test@example.invalid"]);
    const commit = (day: string) => {
      git(origin, ["commit", "--allow-empty", "-qm", day], day + "T12:00:00Z");
      return git(origin, ["rev-parse", "HEAD"]);
    };
    const anchor = commit("2026-12-09");
    const pin = commit("2026-12-14");
    const tip = commit("2026-12-17");
    for (const name of ["pin-absent", "pin-shallow"]) {
      const checkout = join(temp, name);
      git(temp, ["clone", "-q", "--depth=1", pathToFileURL(origin).href, checkout]);
      if (name === "pin-shallow") {
        git(checkout, ["fetch", "--depth=1", "origin", pin]);
        expect(openCodeHistoryAnchor(checkout, pin, "2026-12-10")).toBe("");
      }
      prepareWebUpstream(checkout, pin, "2026-12-10");
      expect(openCodeHistoryAnchor(checkout, pin, "2026-12-10")).toBe(anchor);
      expect(git(checkout, ["rev-parse", "HEAD"])).toBe(tip);
      expect(() => prepareWebUpstream(checkout, pin, "2026-12-08")).toThrow("does not cover the OpenCode ranking window");
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
