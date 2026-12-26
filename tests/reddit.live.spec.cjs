const { test, expect, chromium } = require("playwright/test");
const { mkdtemp, rm } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const url = "https://www.reddit.com/r/breakingbad/comments/1su6xzo/absolutely_blown_away_by_face_off/";
const threadId = "1su6xzo";
const passage = /lily of the valley reveal/i;
const extension = path.join(__dirname, "..", "extension");

test("The same public Reddit comment is masked before Face Off and shown after it", async ({ headless }, testInfo) => {
  test.setTimeout(150_000);
  const profile = await mkdtemp(path.join(os.tmpdir(), "spoilerguard-reddit-"));
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      headless,
      viewport: { width: 1280, height: 900 },
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
    await worker.evaluate(() => chrome.storage.local.set({
      progressByShow: { breaking_bad: { confirmed: 45, events: [] } },
    }));
    const page = context.pages()[0];
    await page.goto(url, { waitUntil: "domcontentloaded" });
    const commentText = page.getByText(passage).first();
    const challenge = page.getByRole("heading", { name: /prove your humanity|blocked by network security/i }).first();
    await expect(commentText.or(challenge).first()).toBeAttached({ timeout: 20_000 });
    if (await challenge.isVisible()) {
      if (headless) throw new Error("Reddit requires a human verification step. Run the headed Reddit demo.");
      console.log("Complete Reddit’s verification in the test browser. The demo will continue when the thread opens.");
    }
    await expect(commentText).toBeVisible({ timeout: 90_000 });
    expect(new URL(page.url()).pathname).toContain(`/comments/${threadId}/`);

    const mask = page.locator("[data-spoilerguard].sg-spoiler").filter({ hasText: passage });
    const prompt = page.locator("#sg-progress-prompt");

    await test.step("Before Face Off (τ = 45), SpoilerGuard masks the Reddit comment", async () => {
      await expect(mask).toBeVisible();
      await expect(mask).toHaveAttribute("slot", "comment");
      await expect(mask).toHaveAttribute("data-sg-episode", "46");
      await expect(mask).toHaveCSS("color", "rgba(0, 0, 0, 0)");
      await expect(prompt).toHaveCount(0);
      await mask.scrollIntoViewIfNeeded();
      await capture("reddit-before-face-off", page, testInfo);
    });

    await test.step("After Face Off (τ = 46), the comment is visible", async () => {
      const result = await worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        await chrome.tabs.sendMessage(tab.id, { type: "SG_SET_PROGRESS", showId: "breaking_bad", episode: 46, replace: true });
        return chrome.tabs.sendMessage(tab.id, { type: "SG_SCAN" });
      });
      expect(result).toMatchObject({ showId: "breaking_bad", safeProgress: 46 });
      await expect(mask).toHaveCount(0);
      await expect(commentText).toBeVisible();
      await expect(commentText).not.toHaveCSS("color", "rgba(0, 0, 0, 0)");
      await expect(prompt).toHaveCount(0);
      await commentText.scrollIntoViewIfNeeded();
      await capture("reddit-after-face-off", page, testInfo);
    });
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
});

async function capture(name, page, testInfo) {
  const screenshot = testInfo.outputPath(name + ".png");
  await page.screenshot({ path: screenshot, animations: "disabled" });
  await testInfo.attach(name, { path: screenshot, contentType: "image/png" });
}
