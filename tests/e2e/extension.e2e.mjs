// End-to-end check of the unpacked extension in a real Chromium (Playwright): set a progress, open a Reddit-style
// episode-discussion page, and see which comments get masked.
//
//   npm install --no-save playwright && npx playwright install chromium
//   node tests/e2e/extension.e2e.mjs                 # checks extension/ and exits 1 on a wrong mask
//   node tests/e2e/extension.e2e.mjs <dir> --report  # any extension folder (e.g. an older version), no checks
//
// Nothing is fetched from Reddit: every https://www.reddit.com/ request gets the page below. Branded Google Chrome
// 137+ ignores --load-extension, so use Playwright's Chromium or Chrome for Testing (SG_CHROME=/path/to/chrome).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { chromium } = createRequire(import.meta.url)("playwright");
const args = process.argv.slice(2);
const extension = path.resolve(args.find((a) => !a.startsWith("--")) || path.join(repo, "extension"));
const report = args.includes("--report");
const shots = args.find((a) => a.startsWith("--screenshots="))?.split("=")[1];

const PAGE_URL = "https://www.reddit.com/r/breakingbad/comments/sg0001/breaking_bad_s1e7_a_noroughstufftype_deal_discussion/";
// Comments on the thread of Breaking Bad episode 7. `after` = the episode whose plot the comment gives away.
const COMMENTS = [
  { id: "reaction", after: 0, text: "The cinematography in this episode was beautiful and the music choices were perfect, what a show." },
  { id: "past-ep7", after: 7, text: "Jesse living in the RV and putting his house on the market while Walt struggles to get enough pseudoephedrine was so sad." },
  { id: "past-ep7-tiara", after: 7, text: "Skyler returning the diamond tiara Marie gave her at the baby shower is how she finds out it was stolen." },
  { id: "future-ep19", after: 19, text: "Walt just stands there and watches Jane choke to death next to Jesse in Phoenix and he never says a word." },
  { id: "future-ep46", after: 46, text: "Gus walks out of Hector's room at the nursing home with half his face blown off after the bomb goes off." },
  { id: "future-ep54", after: 54, text: "Hank finally finds the Leaves of Grass book in the bathroom and realizes that Walt is Heisenberg." },
];
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Breaking Bad S1E7 "A No-Rough-Stuff-Type Deal" Discussion : r/breakingbad</title>
<style>body{font:15px/1.5 sans-serif;max-width:760px;margin:24px auto;color:#1a1a1b}.comment{border-left:3px solid #ddd;margin:14px 0;padding:6px 12px}.who{color:#7c7c7c;font-size:12px}</style></head>
<body><h1>Breaking Bad S1E7 "A No-Rough-Stuff-Type Deal" Discussion</h1>
${COMMENTS.map((c, i) => `<div class="comment"><div class="who">u/viewer${i + 1}</div><p data-id="${c.id}">${c.text}</p></div>`).join("\n")}
</body></html>`;

const state = (confirmed) => ({ confirmed, events: confirmed ? [{ episode: confirmed, kind: "confirmed", at: Date.now() }] : [] });
const CASES = [
  { name: "confirmed episode 7", progress: state(7), sensitivity: "balanced" },
  { name: "confirmed episode 7, relaxed", progress: state(7), sensitivity: "relaxed" },
  { name: "confirmed episode 7, strict", progress: state(7), sensitivity: "strict" },
  { name: "confirmed episode 50", progress: state(50), sensitivity: "balanced" },
  { name: "no progress set", progress: state(0), sensitivity: "balanced" },
];

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "sg-e2e-"));
const context = await chromium.launchPersistentContext(profile, {
  headless: true, executablePath: process.env.SG_CHROME || undefined, viewport: { width: 900, height: 900 },
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
});
await context.route("https://www.reddit.com/**", (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: PAGE }));
const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker", { timeout: 15000 });
const version = await worker.evaluate(() => chrome.runtime.getManifest().version);

async function visit(test) {
  await worker.evaluate(async ([progress, sensitivity]) => {
    await chrome.storage.local.clear();
    await chrome.storage.local.set({ progressByShow: { breaking_bad: progress }, activeShow: "breaking_bad", sensitivity });
  }, [test.progress, test.sensitivity]);
  const page = await context.newPage();
  await page.goto(PAGE_URL);
  // The scan runs at document_idle after the catalog arrives; wait until the masks stop changing.
  let last = "", stable = 0;
  for (let i = 0; i < 40 && stable < 4; i++) {
    await page.waitForTimeout(250);
    const now = await page.evaluate(() => [...document.querySelectorAll("[data-spoilerguard]")].length + "|" + !!document.querySelector("#sg-progress-alert"));
    stable = now === last && i > 6 ? stable + 1 : 0; last = now;
  }
  // A comment is hidden when its paragraph or any block around it is masked.
  const masked = await page.evaluate(() => [...document.querySelectorAll("p[data-id]")].filter((p) => p.closest("[data-spoilerguard]")).map((p) => p.dataset.id));
  const reasons = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll("p[data-id]")].filter((p) => p.closest("[data-spoilerguard]"))
    .map((p) => [p.dataset.id, p.closest("[data-spoilerguard]").getAttribute("data-sg-reason")])));
  const alert = await page.evaluate(() => document.querySelector("#sg-progress-alert")?.shadowRoot?.querySelector(".summary")?.textContent || "");
  if (shots) {
    fs.mkdirSync(shots, { recursive: true });
    await page.evaluate(() => document.querySelector("#sg-progress-alert")?.remove());
    await page.screenshot({ path: path.join(shots, `${version}-${test.name.replace(/[^a-z0-9]+/gi, "-")}.png`), fullPage: true });
  }
  await page.close();
  return { masked, alert, reasons };
}

let failures = 0;
console.log(`SpoilerGuard ${version} (${extension})`);
for (const test of CASES) {
  const { masked, alert, reasons } = await visit(test);
  const tau = test.progress.confirmed;
  const shouldMask = COMMENTS.filter((c) => c.after > tau).map((c) => c.id);
  const leaked = shouldMask.filter((id) => !masked.includes(id));
  const overMasked = masked.filter((id) => !shouldMask.includes(id));
  console.log(`\n${test.name} [${test.sensitivity}]: masked ${masked.length}/${COMMENTS.length}` + (alert ? `\n  alert: ${alert}` : ""));
  for (const c of COMMENTS) console.log(`  ${masked.includes(c.id) ? "MASKED " : "visible"}  ${c.id.padEnd(15)} ${c.after > tau ? "(future for this viewer)" : "(already watched / reaction)"}` +
    (reasons[c.id] ? `  — ${reasons[c.id]}` : ""));
  if (leaked.length) console.log(`  spoilers left visible: ${leaked.join(", ")}`);
  if (overMasked.length) console.log(`  watched content masked: ${overMasked.join(", ")}`);
  // Checks (not in --report mode): the balanced setting must hide every future-plot comment and show the reaction.
  if (!report && test.sensitivity === "balanced") {
    if (leaked.length) { failures++; console.log("  FAIL: future plot visible"); }
    if (masked.includes("reaction")) { failures++; console.log("  FAIL: reaction masked"); }
  }
}
// The popup: the sensitivity setting and the measured rates it shows (version 0.5.0 and later).
const extensionId = new URL(worker.url()).host;
const popup = await context.newPage();
await popup.setViewportSize({ width: 340, height: 640 });
await popup.goto(`chrome-extension://${extensionId}/popup.html`);
if (await popup.locator("#sensitivity").count()) {
  console.log("\npopup:");
  for (const preset of ["strict", "balanced", "relaxed"]) {
    await popup.selectOption("#sensitivity", preset);
    await popup.waitForTimeout(300);
    const stored = await worker.evaluate(() => chrome.storage.local.get({ sensitivity: "" }).then((x) => x.sensitivity));
    const note = await popup.locator("#sensitivity-note").innerText();
    console.log(`  ${preset.padEnd(9)} stored=${stored}  note: ${note}`);
    if (!report && (stored !== preset || !note)) { failures++; console.log("  FAIL: setting not stored or no measured rates shown"); }
  }
  if (shots) { await popup.selectOption("#sensitivity", "balanced"); await popup.screenshot({ path: path.join(shots, `${version}-popup.png`) }); }
}
await popup.close();
await context.close();
fs.rmSync(profile, { recursive: true, force: true });
if (!report) console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(report ? 0 : failures ? 1 : 0);
