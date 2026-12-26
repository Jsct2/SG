const assert = require("node:assert/strict");
const test = require("node:test");
const Core = require("../extension/spoiler_core.js");
const { reveal: d, episodes } = require("./fixtures/captain-mira.cjs");
require("../extension/spoiler_model.js");

const model = globalThis.SG_SPOILER_MODEL;
require("../extension/transfer_model.js");
const transfer = globalThis.SG_TRANSFER_MODEL;

test("v4 normalizes TF-IDF and multiplies the odds by q raised to g", () => {
  const index = Core.buildIndex(episodes);
  // Two known features: 'mechanic' twice and the adjacent pair once.
  const example = {
    version: 4, terms: { mechanic: [2, 0.4], "mechanic stole": [3, -0.1] },
    bias: 0.2, timeline: {}, timingBias: Math.log(1 / 3), timing: {},
    gateBias: 0, gate: [0, 0, 0],
  };
  const a = 2 * (1 + Math.log(2)), b = 3;
  const margin = 0.2 + (0.4 * a - 0.1 * b) / Math.hypot(a, b);
  const odds = Math.exp(margin) * Math.pow(0.25, 0.5);
  const actual = Core.scorePassage("mechanic mechanic stole", index, 2, example);
  assert.ok(Math.abs(actual - odds / (1 + odds)) < 1e-12);
});

test("the gated scorer has no verdict without show evidence or after the finale", () => {
  const index = Core.buildIndex(episodes);
  assert.equal(Core.scorePassage(d, null, 2, transfer), 0);
  assert.equal(Core.scorePassage(d, index, 4, transfer), 0);
  assert.equal(Core.scorePassage("chapter", index, 1, transfer), 0);
  assert.equal(Core.scorePassage("constructor", index, 1, transfer), 0);
});

test("Friends has every episode and the scorer switches at S4E12", () => {
  const show = require("../extension/episode_catalog.json").shows.friends;
  assert.deepEqual(show.seasons, [24, 24, 25, 24, 24, 25, 24, 24, 24, 18]);
  assert.ok(show.aliases.includes("howyoudoin"));
  assert.equal(show.episodes.length, 236);
  assert.ok(show.episodes.every((e, i) => e.number === i + 1 && e.title && e.texts.wikipedia));
  const index = Core.buildIndex(show.episodes.map(e => ({ number: e.number, text: Core.episodeText(e) })),
    { aliases: show.nicknames });
  const text = Core.splitSentences(index.texts[84])[0];
  assert.ok(Core.scorePassage(text, index, 84, transfer) > transfer.threshold);
  assert.ok(Core.scorePassage(text, index, 85, transfer) < transfer.threshold);
});

test("both masking rules abstain on text outside their vocabularies", () => {
  const index = Core.buildIndex(episodes);
  const unknown = "Qzxwq yzqyx gjxqx bqzqx wqkzx xqvzy zqxgq";
  assert.equal(Core.scorePassage(unknown, index, 2, model), 0);
  assert.equal(Core.scorePassage(unknown, null, 0, model), 0);
  assert.equal(Core.scorePassage("chapter", index, 2, model), 0);
});

test("an inherited property does not count as a known term", () => {
  assert.deepEqual(Core.languageEvidence("constructor", { reveals: 1.5 }), { score: 0, known: 0 });
});

test("the v3 fallback masks the reveal before e(d) and shows it at e(d)", () => {
  const index = Core.buildIndex(episodes);
  assert.ok(Core.scorePassage(d, index, 2, model) > model.threshold);
  assert.ok(Core.scorePassage(d, index, 3, model) <= model.threshold);
  assert.ok(Core.scorePassage(d, null, 0, model) > model.textOnlyThreshold);
});

test("the progress rule abstains once no cataloged future episode remains", () => {
  const index = Core.buildIndex(episodes);
  assert.equal(Core.scorePassage(d, index, 4, model), 0);
  assert.equal(Core.scorePassage(d, index, 5, model), 0);
  assert.equal(Core.scorePassage(d, Core.buildIndex([]), 0, model), 0);
});

test("nearby terms favor the episode that puts them together", () => {
  const index = Core.buildIndex([
    { number: 1, text: "Mercury watches pilots repair damaged engines near Sentinel." },
    { number: 2, text: "Sentinel travels with Mercury to port." },
  ]);
  const passage = "Mercury and Sentinel.";
  assert.ok(Core.plotMatch(passage, index, 1) > 0);
  assert.equal(Core.plotMatch("Mercury", index, 1), 0);
});

test("a held-out episode contributes neither matching terms nor document frequency", () => {
  const index = Core.buildIndex(episodes);
  const trimmed = Core.buildIndex(episodes.filter((e) => e.number !== 3));
  assert.equal(Core.plotMatch(d, index, 2, { exclude: 2 }), Core.plotMatch(d, trimmed, 2));
});

test("a likelihood ratio from few known terms has less influence", () => {
  assert.equal(Core.weightedFutureScore({ score: 2, known: 1 }), 0.4);
  assert.equal(Core.weightedFutureScore({ score: -2, known: 4 }), -1);
});
