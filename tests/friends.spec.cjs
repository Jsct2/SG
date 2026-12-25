// Offline replay. Insert the frozen sample only as plain text.
const { test, expect, chromium } = require("playwright/test");
const path = require("node:path");
const { existsSync } = require("node:fs");
const friendsRows = require("../research/transfer/friends.cjs");
const Core = require("../extension/spoiler_core.js");
const { shows } = require("../extension/episode_catalog.json");
require("../extension/transfer_model.js");

const model = globalThis.SG_TRANSFER_MODEL;
const extension = path.resolve(__dirname, "../extension");
const url = "https://www.reddit.com/r/howyoudoin/comments/fixture/";
const show = shows.friends;
const index = Core.buildIndex(show.episodes.map(e => ({ number: e.number, text: Core.episodeText(e) })),
  { aliases: show.nicknames });

test("Friends · real Reddit comments and a progress change at S4E12", async ({}, info) => {
  const rows = friendsRows();
  const predictions = path.resolve(__dirname, "../data/friends_predictions.json");
  const python = existsSync(predictions) ? new Map(require(predictions).map(r => [r.id, r.score])) : null;
  expect(rows.length).toBe(290);
  const expected = [];
  for (const row of rows) {
    const value = Core.scorePassage(row.text, index, 24, model);
    if (python) expect(value).toBeCloseTo(python.get(row.id), 6);
    if (value > model.threshold && (row.text.length >= 45 || Core.styleTokens(row.text).length >= 5)) expected.push(row.id);
  }
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium", headless: true, viewport: { width: 800, height: 500 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
    async function progress(confirmed) {
      await worker.evaluate(confirmed => chrome.storage.local.set({
        progressByShow: { friends: { confirmed, mode: "protect" } },
      }), confirmed);
    }
    async function scan() {
      return worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        return chrome.tabs.sendMessage(tab.id, { type: "SG_SCAN" });
      });
    }
    const page = context.pages()[0];
    await context.route(/^https?:/, route => route.fulfill({ contentType: "text/html; charset=utf-8", body:
      '<title>Discussion</title><style>body{font:18px/1.5 system-ui;margin:40px;color:#243e33}article{border:1px solid #aaa;padding:20px}img{display:block}</style><main></main>' }));
    await progress(24);
    await page.goto(url);
    await page.waitForSelector("#sg-progress-style", { state: "attached" });
    await page.locator("main").evaluate((main, rows) => {
      for (const { id, text } of rows) {
        const comment = document.createElement("shreddit-comment");
        const body = document.createElement("div");
        body.slot = "comment";
        body.id = id;
        body.textContent = text;
        comment.append(body);
        main.append(comment);
      }
    }, rows);
    expect(await scan()).toMatchObject({ showId: "friends", safeProgress: 24 });
    expect(await page.locator("[data-spoilerguard]").evaluateAll(nodes => nodes.map(n => n.id))).toEqual(expected);
    const counts = Object.fromEntries(["implicit", "explicit", "safe"].map(kind =>
      [kind, rows.filter(r => r.kind === kind && expected.includes(r.id)).length]));
    expect(counts).toEqual({ implicit: 18, explicit: 33, safe: 78 });

    // Reproduce the two worked examples in the Chinese model report.
    const reportExample = rows.find(r => r.id === "jp72pz9");
    expect(Core.scorePassage(reportExample.text, index, 84, model)).toBeCloseTo(0.3149, 4);
    expect(Core.scorePassage(reportExample.text, index, 85, model)).toBeCloseTo(0.1523, 4);
    // Class demo: a real explicit reference to Phoebe's pregnancy, shown with an image beside it.
    // It stays masked through S4E11 and unmasks at S4E12, when the embryos are implanted.
    const example = rows.find(r => r.id === "lewm0v3");
    expect(Core.scorePassage(example.text, index, 84, model)).toBeCloseTo(0.4078, 4);
    expect(Core.scorePassage(example.text, index, 85, model)).toBeCloseTo(0.1971, 4);
    await page.locator("main").evaluate((main, text) => {
      main.innerHTML = '<h1>Friends</h1><h2></h2><article><p></p><img width="160" height="64"></article>';
      main.querySelector("p").textContent = text;
      main.querySelector("img").src = "data:image/svg+xml," + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="64"><rect width="160" height="64" fill="#c9e4db"/><text x="24" y="38">Media preview</text></svg>');
    }, example.text);
    for (const episode of [84, 85]) {
      await progress(episode);
      await page.locator("h2").evaluate((h, ep) => { h.textContent = "Watched through S4E" + (ep - 73); }, episode);
      expect((await scan()).safeProgress).toBe(episode);
      await expect(page.locator("img")).toHaveCSS("opacity", episode === 84 ? "0" : "1");
      if (episode === 84) await expect(page.locator("article")).toHaveAttribute("data-sg-episode", "85");
      await info.attach("friends-" + episode, { body: await page.screenshot(), contentType: "image/png" });
    }
    await progress(84);
    await page.locator("p").evaluate(node => node.remove());
    await page.locator("img").evaluate((node, text) => { node.alt = text; }, example.text);
    await scan();
    await expect(page.locator("img")).toHaveCSS("opacity", "0");
    await page.locator("article").click();
    await expect(page.locator("img")).toHaveCSS("opacity", "1");
    await page.locator("img").evaluate(node => { node.alt = ""; });
    await scan();
    await expect(page.locator("article")).not.toHaveAttribute("data-spoilerguard");
    await page.goto("https://www.reddit.com/r/books/comments/fixture/my_friends/");
    await page.waitForSelector("#sg-progress-style", { state: "attached" });
    expect((await scan()).showId).toBe("");
  } finally {
    await context.close();
  }
});
