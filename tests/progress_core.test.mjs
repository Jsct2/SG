// node --test tests/
// The episode the scan protects from must never be above what the viewer has told us.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const Progress = createRequire(import.meta.url)(path.join(repo, "extension/progress_core.js"));
const catalog = JSON.parse(fs.readFileSync(path.join(repo, "extension/episode_catalog.json"), "utf8"));
const shows = Object.entries(catalog.shows);
const at = (show, q) => show.episodes[Math.floor(q * (show.episodes.length - 1))].number;
const confirmedState = (c) => ({ confirmed: c, events: [{ episode: c, kind: "confirmed", at: 0 }] });

test("no evidence: protect the whole show", () => {
  for (const [, show] of shows) {
    assert.deepEqual(Progress.protection(show, { confirmed: 0, events: [] }), { episode: 0, basis: "none" });
    assert.equal(Progress.protectionEpisode(show, undefined), 0);
  }
});

test("a confirmed episode is used as tau, for every show and progress point", () => {
  for (const [id, show] of shows) {
    for (const q of [0, 0.1, 0.25, 0.5, 0.75, 1]) {
      const c = at(show, q);
      assert.deepEqual(Progress.protection(show, confirmedState(c)), { episode: c, basis: "confirmed" }, `${id} confirmed ${c}`);
    }
  }
});

test("later browsing does not move tau past the confirmed episode", () => {
  const show = catalog.shows.breaking_bad;
  const state = { confirmed: 7, events: [{ episode: 7, kind: "confirmed" }, { episode: 20, kind: "browse" }, { episode: 30, kind: "browse" }] };
  assert.equal(Progress.protectionEpisode(show, state), 7);
});

test("browsing only: never above the highest episode page visited", () => {
  for (const [id, show] of shows) {
    for (const q of [0.1, 0.25, 0.5, 0.75]) {
      const e = at(show, q);
      const p = Progress.protection(show, { confirmed: 0, events: [{ episode: e, kind: "browse" }] });
      assert.equal(p.basis, "browsing");
      assert.ok(p.episode <= e, `${id}: browsed ${e}, protected from ${p.episode}`);
    }
  }
});

test("the popup's estimate is the confirmed episode when there is one", () => {
  const show = catalog.shows.my_hero_academia;
  assert.equal(Progress.displayEstimate(show, confirmedState(16)), 16);
  assert.equal(Progress.displayEstimate(show, { confirmed: 0, events: [] }), 0);
  assert.ok(Progress.displayEstimate(show, { confirmed: 0, events: [{ episode: 3, kind: "browse" }] }) <= 3);
});
