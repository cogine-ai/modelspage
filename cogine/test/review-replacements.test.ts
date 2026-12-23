import { expect, test } from "bun:test";
import { mergeCorrections, sparsePublicFacts } from "../src/build.js";
import { assertSafeReplacement, verifyRelease } from "../src/client.js";
import { applyCorrections } from "../src/corrections.js";
import { publishRelease, rollbackRelease } from "../src/publish.js";
import { correctionSchema, validateBundle } from "../src/schema.js";
import { MemoryStore } from "../src/store.js";
import { identityKey, PUBLIC_SCOPE, type Correction } from "../src/types.js";
import { bundle, capability, identity, model, popularity, release, seal, timestamp } from "./contract-fixture.js";

function corrected(sequence = 2, correctionSequence = 1, date = "2020-01-01") {
  const correction: Correction = { id: `reviewed-date-${correctionSequence}`, identity: identity(), field: "release", action: "replace", value: release(date), sequence: correctionSequence, reason: "Reviewed first release date", evidence: "Official announcement", reviewed_by: "maintainer", reviewed_at: timestamp };
  const input = bundle({ publication_sequence: sequence, corrections: [correction] });
  input.facts = applyCorrections(input.facts, input.corrections);
  return seal(input);
}
test("publisher rollback must preserve a reviewed replacement or explicitly supersede it", async () => {
  const store = new MemoryStore();
  const original = seal(); const fixed = corrected();
  await publishRelease(store, { ...original, catalogBody: original.catalog }, { allowFixture: true });
  await publishRelease(store, { ...fixed, catalogBody: fixed.catalog }, { allowFixture: true });
  await expect(publishRelease(store, rollbackRelease({ ...original, catalogBody: original.catalog }, 3, timestamp), { allowFixture: true })).rejects.toThrow("correction");
  const superseded = corrected(3, 2, "2019-01-01");
  expect((await publishRelease(store, { ...superseded, catalogBody: superseded.catalog }, { allowFixture: true })).status).toBe("published");
});
test("consumer refuses higher-sequence rollback or packaged data that loses a replacement", async () => {
  const fixed = corrected();
  const previous = await verifyRelease(fixed.manifest, async () => fixed.catalog);
  const original = seal(bundle({ publication_sequence: 3 }));
  const rolledBack = await verifyRelease(original.manifest, async () => original.catalog);
  expect(() => assertSafeReplacement(previous, rolledBack)).toThrow("correction");
  const superseded = corrected(3, 2, "2019-01-01");
  const next = await verifyRelease(superseded.manifest, async () => superseded.catalog);
  expect(() => assertSafeReplacement(previous, next)).not.toThrow();
});

test("reviewed withdrawals survive daily refresh, absence and reappearance without freezing other fields", async () => {
  // Exercise this audit batch in isolation. Future reviewed revisions may supersede it.
  const ledger = correctionSchema.array().parse(await Bun.file(new URL("../config/corrections.json", import.meta.url)).json());
  const batch = ledger.filter(record => record.id.startsWith("pr65-"));
  const dates = ["deepseek-v4.1-flash-1214-economy", "glm-5.4-economy"].map(id => identity(id, "hyper"));
  const variants = [
    ...["munito", "munito-eu"].flatMap(provider => ["chat-completions", "messages", "responses"].map(protocol =>
      identity("munito/deepseek-v4.1-flash-1017-abliterated", provider, { ...PUBLIC_SCOPE, protocol }))),
    ...["deepseek-v4.1-flash-1214-uncensored-tee", "gemma-4-31b-heretic-tee", "glm-5.3-flash-uncensored-tee", "qwen3.8-27b-uncensored-tee"]
      .map(id => identity(id, "saygm")),
  ];
  const neighbor = identity("glm-5.4-economy", "hyper", { ...PUBLIC_SCOPE, region: "eu" });
  let previous: Correction[] = [];
  for (const day of [1, 2, 3]) {
    const clock = `2027-01-0${day}T00:00:00Z`;
    const corrections = mergeCorrections(previous, day === 2 ? [] : batch);
    const incoming = (day === 2 ? [neighbor] : [...dates, ...variants, neighbor]).map(id =>
      model(id.request_model_id, { identity: id, release: release(dates.includes(id) ? "1970-01-01" : clock.slice(0, 10)),
        capability: capability(day), popularity: popularity(day) }));
    const facts = sparsePublicFacts(applyCorrections(incoming, corrections), [], corrections, clock);
    const current = validateBundle(bundle({ publication_sequence: day, published_at: clock, corrections, facts }));
    const byId = new Map(current.facts.map(record => [identityKey(record.identity), record]));
    for (const id of dates) {
      const fact = byId.get(identityKey(id))!;
      expect(fact.release.state).toBe("withdrawn");
      if (day !== 2) expect(fact.capability).toEqual(capability(day));
    }
    for (const id of variants) {
      const fact = byId.get(identityKey(id))!;
      expect([fact.capability.state, fact.popularity.state]).toEqual(["withdrawn", "withdrawn"]);
      if (day !== 2) expect(fact.release).toEqual(release(clock.slice(0, 10)));
    }
    expect(byId.get(identityKey(neighbor))).toEqual(incoming.at(-1)!);
    previous = current.corrections;
  }
});
