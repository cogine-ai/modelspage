import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { build } from "../src/build.ts";
import { atomicWrite } from "../src/integrity.ts";
import { validateWebRankingDataset } from "./schema.ts";
import { readPublicBytes } from "../src/request.ts";
import { publicationPlan } from "../scripts/production.ts";
import { openRankingInput } from "../src/ranking-input.ts";
import type { RankSourceSnapshot } from "../src/adapters/rank-sources.ts";
import { rankingDates } from "../src/rankings.ts";
import { prepareWebUpstream } from "./upstream-history.ts";

const root = resolve(import.meta.dir, "../..");
const { values } = parseArgs({ args: Bun.argv.slice(2), strict: true, options: { "published-at": { type: "string" } } });
const origin = process.env.MODELSPAGE_WEB_ORIGIN;
if (!origin || new URL(origin).protocol !== "https:") throw new Error("Set MODELSPAGE_WEB_ORIGIN to the actual public HTTPS site origin");
const pin = (await Bun.file(resolve(root, "cogine/upstream.lock.json")).json()).commit;
if (typeof pin !== "string" || !/^[a-f0-9]{40}$/.test(pin)) throw new Error("Invalid fixed upstream commit");
const rankingFile = Bun.file(resolve(root, "cogine/data/rankings.json"));
const input = await rankingFile.exists() ? openRankingInput(await rankingFile.json()) : undefined;
const dates = input ? rankingDates(input.evaluation_date + "T00:00:00Z", input.policy.window_days) : [];
const openCode = input && Object.hasOwn(input.policy.weights, "opencode-go-free")
  ? input.snapshots.find(snapshot => snapshot.source_id === "opencode-go-free" && snapshot.status === "success" && snapshot.complete_response) as RankSourceSnapshot | undefined
  : undefined;
const needsHistory = openCode?.entries.some(entry =>
  entry.date && dates.includes(entry.date) && !entry.is_aggregate && ["tokens", "total_tokens"].includes(entry.metric),
);
prepareWebUpstream(root, pin, needsHistory ? dates[0] : undefined);
const commit = Bun.spawn(["git", "show", "-s", "--format=%cI", "HEAD"], { cwd: root, stdout: "pipe", stderr: "pipe" });
const commitTime = (await new Response(commit.stdout).text()).trim();
if (await commit.exited) throw new Error("Unable to resolve the reviewed commit build clock");
const clock = publicationPlan(null, values["published-at"] ?? commitTime).published_at;
const outDir = resolve(root, "dist/web-production-data");
let previousPath: string | undefined;
const { response: current, bytes } = await readPublicBytes(new URL("/rankings.json", origin), { allowNotFound: true, onEvent: public_read => console.error(JSON.stringify({ public_read })) });
if (current.status !== 404) {
  const text = new TextDecoder().decode(bytes);
  const previous = validateWebRankingDataset(JSON.parse(text));
  if (previous.audience !== "public") throw new Error("The current website is not a public data release");
  previousPath = resolve(outDir, "previous-rankings.json");
  await atomicWrite(previousPath, text);
}
const { bundle } = await build({ root, publishedAt: clock, sequence: 1, outDir });
const catalog = resolve(outDir, `v1/revisions/${bundle.revision}/catalog.json`);
const child = Bun.spawn([process.execPath, resolve(root, "cogine/web/build.ts")], {
  cwd: resolve(root, "packages/web"),
  env: { ...process.env, MODELSPAGE_WEB_MODE: "public", MODELSPAGE_WEB_CATALOG: catalog, MODELSPAGE_WEB_PREVIOUS_RANKINGS: previousPath },
  stdout: "inherit", stderr: "inherit",
});
if (await child.exited) throw new Error("Public website build failed; deployment was not attempted");
const published = await Bun.file(resolve(root, "packages/web/dist/rankings.json")).json();
console.log(JSON.stringify({ public_origin: origin, ranking_revision: published.revision, input_revision: bundle.revision, output: "packages/web/dist", publication: "web-assets; versioned R2 publication is separate" }));
