import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openCodeDailyIdentities } from "../src/adapters/opencode-identity-history.js";
import { buildMetricIdentityRegistry, createSourceIdentityResolver } from "../src/metric-identity.js";

test("daily OpenCode attribution keeps pre-window history and rejects changes and mixed routes within a bucket", async () => {
  const root = await mkdtemp(join(tmpdir(), "modelspage-opencode-history-"));
  try {
    function git(args: string[], date?: string) {
      const result = Bun.spawnSync(["git", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
        cwd: root, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout.toString().trim();
    }
    git(["init", "-q"]);
    git(["config", "user.name", "Test"]);
    git(["config", "user.email", "test@example.invalid"]);

    async function update(date: string, go: string, free: string, stablePrice = 1) {
      for (const [provider, canonical] of [["opencode-go", go], ["opencode", free]]) {
        const models = join(root, "providers", provider!, "models");
        await mkdir(models, { recursive: true });
        await writeFile(join(models, "rolling.toml"), `base_model = "lab/${canonical}"\n`);
        await writeFile(join(models, "stable.toml"), `base_model = "lab/stable"\nprice = ${stablePrice}\n`);
      }
      git(["add", "."]);
      git(["commit", "-qm", "catalog observation"], date);
      return git(["rev-parse", "HEAD"]);
    }
    await update("2026-12-09T16:00:00Z", "1017", "1017");
    await update("2026-12-12T11:00:00Z", "1214", "1017");
    await update("2026-12-13T12:00:00Z", "1214", "1214");
    await update("2026-12-15T11:00:00Z", "next", "next");
    await update("2026-12-15T12:00:00Z", "1214", "1214");
    const pin = await update("2026-12-16T12:00:00Z", "next", "next", 2);
    const rows = ["opencode-go", "opencode"].flatMap(provider_id => [
      { provider_id, id: "rolling", canonical_id: "lab/next" },
      { provider_id, id: "stable", canonical_id: "lab/stable" },
    ]);
    const dates = ["2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"];
    const openCodeDaily = openCodeDailyIdentities(root, pin, dates, ["rolling", "stable"], rows);
    const resolve = createSourceIdentityResolver(buildMetricIdentityRegistry(rows), { openCodeDaily });
    const link = (date: string, source_model_id = "rolling") => resolve("opencode-go-free", { source_model_id, date });
    expect(dates.map(date => link(date).canonical_id)).toEqual(["lab/1017", null, null, "lab/1214", null, null, "lab/next"]);
    expect(dates.map(date => link(date, "stable").canonical_id)).toEqual(dates.map(() => "lab/stable"));
    expect(link("2026-12-12").candidates).toEqual(["lab/1017", "lab/1214"]);
    expect(link("2026-12-10").canonical_id).toBeNull();
    const missingHistory = openCodeDailyIdentities(root, pin, ["2026-12-09"], ["rolling"], rows);
    expect(missingHistory).toEqual({});
    expect(createSourceIdentityResolver(buildMetricIdentityRegistry(rows), { openCodeDaily: missingHistory })(
      "opencode-go-free", { source_model_id: "rolling", date: "2026-12-09" },
    ).canonical_id).toBeNull();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
