// node --test
// SpoilerCore: the novelty features and the shared decision function.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const Core = createRequire(import.meta.url)(path.join(repo, "extension/spoiler_core.js"));
const src = fs.readFileSync(path.join(repo, "extension/spoiler_model.js"), "utf8");
const M = JSON.parse(src.slice(src.indexOf("{"), src.lastIndexOf("}") + 1));

// A five-episode toy show: "hank" and "heisenberg" appear early, but only episode 4 puts them in one sentence.
const episodes = [
  { number: 1, text: "Walt cooks with Jesse in the desert. Hank shows off a seized lab at the barbecue." },
  { number: 2, text: "Hank hunts a new cook called Heisenberg. Jesse sells the product downtown." },
  { number: 3, text: "Walt tells Skyler a cover story. Hank keeps looking for Heisenberg in the desert." },
  { number: 4, text: "Hank finds the book in the bathroom and realizes Heisenberg is Walt." },
  { number: 5, text: "Hank confronts Walt in the garage." },
];
const index = Core.buildIndex(episodes);

test("pair novelty: a pair the story joins after tau counts as new, even if both words are old", () => {
  const n = Core.novelty("So Hank realizes Heisenberg was in the bathroom all along", index, 3);
  assert.ok(n.PN > 0, JSON.stringify(n));
  assert.ok(n.newPairs.some(([a, b, first]) => first === 4 && [a, b].includes("bathroom")), JSON.stringify(n.newPairs));
  const seen = Core.novelty("So Hank realizes Heisenberg was in the bathroom all along", index, 4);
  assert.equal(seen.laterPairs, 0, "after watching episode 4 nothing in it is new");
  assert.ok(seen.PN < 0);
});

test("word novelty: positive for words first used after tau, negative for old words, 0 without evidence", () => {
  const garage = Core.novelty("Hank confronts Walt in the garage", index, 2);   // garage, confronts: first in episode 5
  assert.equal(garage.newWords, 2);
  assert.ok(Core.novelty("garage confronts", index, 2).U > 0);
  assert.ok(Core.novelty("Walt and Jesse in the desert", index, 2).U < 0);
  assert.equal(Core.novelty("completely unrelated vocabulary here", index, 2).U, 0);
});

test("novelty with an episode held out ignores that episode's text", () => {
  const k = index.numbers.indexOf(4);
  const n = Core.novelty("Hank finds the book in the bathroom", index, 3, { exclude: k });
  assert.equal(n.pairs, 0, "with episode 4 held out the pairs of that sentence are unknown");
});

test("spoilerScore reproduces the version-2 rule", () => {
  const v2 = { ...M, future: undefined, version: 2, c0: -0.049, c1: 2.824, a0: -0.863, a1: 4.738, threshold: 0.128 };
  for (const text of ["Hank finds the book in the bathroom and realizes Heisenberg is Walt", "the music in this episode was beautiful"]) {
    const r = Core.spoilerScore(text, index, 2, v2);
    const T = Core.languageScore(text, v2.weights), F = Core.spoil(text, index, 2).score;
    assert.ok(Math.abs(r.p - Core.spoilerProbability(T, F, v2)) < 1e-12);
  }
});

test("spoilerScore uses every feature named in model.future, and presets move the threshold", () => {
  const v3 = { ...M, future: { bias: -0.5, F: 2, U: 1, PN: 3 }, threshold: 0.2, presets: { strict: 0.1, balanced: 0.2, relaxed: 0.4 } };
  const text = "Hank finds the book in the bathroom and realizes Heisenberg is Walt";
  const r = Core.spoilerScore(text, index, 3, v3);
  const n = Core.novelty(text, index, 3);
  const z = -0.5 + 2 * r.F + 1 * n.U + 3 * n.PN;
  assert.ok(Math.abs(r.after - 1 / (1 + Math.exp(-z))) < 1e-12);
  assert.equal(Core.spoilerScore(text, index, 3, v3, { threshold: 0.99 }).flag, false);
  assert.equal(Core.spoilerScore(text, index, 3, v3, { threshold: 0 }).flag, true);
});

test("unknown show: only the story factor and the text-only threshold", () => {
  const r = Core.spoilerScore("he died in the next arc, the manga chapter reveals it", null, 0, M);
  assert.equal(r.p, r.story);
  assert.equal(r.flag, r.p > M.textOnlyThreshold);
});
