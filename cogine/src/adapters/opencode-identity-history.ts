import { metricIdentityLink, metricPairKey, OPEN_CODE_RANKING_PROVIDERS, type MetricIdentityLink, type MetricIdentityRow } from "../metric-identity.js";

type RouteFile = { mode: string; oid: string };
type DailyIdentities = Record<string, Record<string, MetricIdentityLink>>;
const directories = OPEN_CODE_RANKING_PROVIDERS.map(provider => `providers/${provider}/models`);

function git(root: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`Cannot read pinned OpenCode route history (git ${args[0]})`);
  return result.stdout.toString();
}

function routeFiles(root: string, pin: string): Map<string, RouteFile> {
  const files = new Map<string, RouteFile>();
  for (const item of git(root, "ls-tree", "-rz", pin, "--", ...directories).split("\0")) {
    const match = /^(\d+) blob ([a-f0-9]{40})\tproviders\/([^/]+)\/models\/(.+)\.toml$/s.exec(item);
    if (match) files.set(metricPairKey(match[3]!, match[4]!), { mode: match[1]!, oid: match[2]! });
  }
  return files;
}

export function openCodeHistoryAnchor(root: string, pin: string, firstDay: string): string {
  const midnight = Date.parse(firstDay + "T00:00:00Z") / 1000;
  return git(root, "rev-list", "--first-parent", "-1", `--before=${midnight - 1}`, pin).trim();
}

/** Resolve UTC buckets against the catalog states covering each day, including all
 * changes between its endpoints. Catalog observation time is not traffic-cutover
 * time, so a bucket seeing a change cannot establish an exact model version. */
export function openCodeDailyIdentities(
  root: string, pin: string, dates: readonly string[], ids: readonly string[], rows: readonly MetricIdentityRow[],
): DailyIdentities {
  if (!dates.length || !ids.length) return {};
  const firstDay = dates[0]!;
  const midnight = Date.parse(firstDay + "T00:00:00Z") / 1000;
  const anchor = openCodeHistoryAnchor(root, pin, firstDay);
  if (!anchor) return {};
  const tipFiles = routeFiles(root, pin);
  const current = new Map(rows.map(row => [metricPairKey(row.provider_id, row.id), row.canonical_id]));
  const release = new Map(rows.flatMap(row => row.canonical_id && row.canonical_release_date ? [[row.canonical_id, row.canonical_release_date] as const] : []));
  const authored = new Map<string, string | null>();
  function snapshot(commit: string): Map<string, (string | null)[]> {
    const files = commit === pin ? tipFiles : routeFiles(root, commit);
    return new Map(ids.map(id => [id, OPEN_CODE_RANKING_PROVIDERS.flatMap(provider => {
      const key = metricPairKey(provider, id), file = files.get(key);
      if (!file) return [];
      if (tipFiles.get(key)?.oid === file.oid && tipFiles.get(key)?.mode === file.mode) return [current.get(key) ?? null];
      // For a changed historic file only a regular TOML file's explicit base_model
      // is evidence. Do not reinterpret an old symlink using the current catalog.
      if (!authored.has(file.oid) && file.mode === "100644") {
        try {
          const doc = Bun.TOML.parse(git(root, "cat-file", "blob", file.oid)) as { base_model?: unknown };
          authored.set(file.oid, typeof doc.base_model === "string" && doc.base_model ? doc.base_model : null);
        } catch { authored.set(file.oid, null); }
      }
      return [file.mode === "100644" ? authored.get(file.oid) ?? null : null];
    })]));
  }
  const events = git(root, "log", "--first-parent", "--reverse", "--format=%H %ct", `${anchor}..${pin}`, "--", ...directories)
    .trim().split("\n").filter(Boolean).map(line => {
      const [commit, seconds] = line.split(" ");
      return { commit: commit!, time: Number(seconds) };
    });
  // A timestamp reversal does not give an ordered timeline for daily buckets.
  if (events.some(({ time }, i) => !Number.isSafeInteger(time) || time < (events[i - 1]?.time ?? midnight))) return {};
  let state = snapshot(anchor), observedAt = anchor, next = 0;
  const daily: DailyIdentities = {};
  for (const date of dates) {
    const end = Date.parse(date + "T00:00:00Z") / 1000 + 86_400;
    const states = [state];
    const evidenceStart = observedAt;
    while (events[next] && events[next]!.time < end) {
      observedAt = events[next++]!.commit;
      state = snapshot(observedAt);
      states.push(state);
    }
    daily[date] = Object.fromEntries(ids.map(id => {
      const observed = states.map(version => version.get(id)!);
      const candidates = [...new Set(observed.flat().filter((value): value is string => value !== null))];
      const link = metricIdentityLink(candidates, "opencode_pinned_daily_route");
      const evidence = `models.dev catalog observations: ${evidenceStart}..${observedAt}; pinned ${pin}`;
      const canonical = link.canonical_id, released = canonical ? release.get(canonical) : undefined;
      const stable = canonical && observed.every(values => values.length && values.every(value => value === canonical));
      if (stable && (!released || date >= released)) return [id, { ...link, evidence }];
      if (candidates.length) return [id, { ...link, status: "ambiguous", canonical_id: null, method: "opencode_daily_route_uncertain", evidence }];
      return [id, metricIdentityLink([], "opencode_daily_route_unmatched")];
    }));
  }
  return daily;
}
