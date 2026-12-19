const { test, expect, chromium } = require("playwright/test");
const { cp, mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { showId, reveal, finale, episodes } = require("./fixtures/captain-mira.cjs");

const url = "https://www.reddit.com/r/spoilerguard_demo/comments/demo/captain_mira";

test("SpoilerGuard masks a future episode and shows it after confirmation", async ({}, testInfo) => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), "spoilerguard-demo-"));
  let context;
  try {
    const extension = path.join(scratch, "extension");
    await cp(path.join(__dirname, "..", "extension"), extension, { recursive: true });
    const catalog = {
      version: 1,
      shows: {
        [showId]: {
          title: "Captain Mira",
          seasons: [2, 2],
          episodes: episodes.map(({ number, text }) => ({ number, texts: { wikipedia: text } })),
        },
      },
    };
    await writeFile(path.join(extension, "episode_catalog.json"), JSON.stringify(catalog));

    context = await chromium.launchPersistentContext(path.join(scratch, "profile"), {
      channel: "chromium",
      viewport: { width: 860, height: 760 },
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
    const fixture = await readFile(path.join(__dirname, "fixtures", "discussion.html"), "utf8");
    const discussion = fixture.replace('<p id="reveal"></p>', `<p id="reveal">${reveal}</p>`);
    // Match the real extension manifest while serving the discussion locally.
    await context.route(/^https?:\/\//, async (route) => {
      if (route.request().url() === url) await route.fulfill({ contentType: "text/html; charset=utf-8", body: discussion });
      else await route.abort();
    });
    const page = context.pages()[0];
    await page.goto(url);
    const plot = page.locator("#reveal");
    const prompt = page.locator("#sg-progress-prompt");
    const controls = page.locator("#recap, #reaction, #unknown");

    await test.step("Ask for progress on the first visit and save the season and episode", async () => {
      await expect(prompt).toBeVisible();
      await prompt.locator("#season").selectOption("2");
      await expect(prompt.locator("#episode")).toHaveValue("3");
      await prompt.locator("#season").selectOption("1");
      await prompt.locator("#episode").selectOption("2");
      await expect(prompt.locator("#episode")).toHaveValue("2");
      await prompt.getByRole("button", { name: "儲存進度" }).click();
      await expect(prompt).toHaveCount(0);
    });

    await test.step("τ = 2 · redact the future reveal and show the three controls", async () => {
      await expect(plot).toHaveClass("sg-spoiler");
      await expect(plot).toHaveAttribute("data-sg-episode", "3");
      await expect(plot).toHaveCSS("color", "rgba(0, 0, 0, 0)");
      await expect(page.locator("main [data-spoilerguard]")).toHaveCount(1);
      await expect(controls.and(page.locator("[data-spoilerguard]"))).toHaveCount(0);
      await expect(prompt).toHaveCount(0);
      await capture("01-before-episode-3", page, testInfo);
    });

    await test.step("Click the mask to reveal the passage", async () => {
      await plot.click();
      await expect(plot).toHaveClass("sg-spoiler sg-revealed");
      await expect(plot).toHaveText(reveal);
      await expect(plot).toHaveCSS("color", "rgb(23, 44, 42)");
      await page.locator("main").evaluate((main) => main.append(document.createElement("div")));
      await expect.poll(async () => {
        return worker.evaluate(async () => {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          return (await chrome.tabs.sendMessage(tab.id, { type: "SG_SCAN" })).safeProgress;
        });
      }).toBe(2);
      await expect(plot).toHaveClass("sg-spoiler sg-revealed");
      await expect(prompt).toHaveCount(0);
    });

    await test.step("τ = e(d) = 3 · show the same passage after saving progress", async () => {
      const scan = await worker.evaluate(async (showId) => {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        await chrome.tabs.sendMessage(tab.id, { type: "SG_SET_PROGRESS", showId, episode: 3, replace: true });
        return chrome.tabs.sendMessage(tab.id, { type: "SG_SCAN" });
      }, showId);
      expect(scan).toMatchObject({ safeProgress: 3, count: 0 });
      await expect(page.locator("main [data-spoilerguard]")).toHaveCount(0);
      await expect(prompt).toHaveCount(0);
      await page.locator(".cutoff").evaluate((element) => { element.dataset.cutoff = "3"; });
      await capture("02-after-episode-3", page, testInfo);
    });

    await test.step("Scan a new post and stop future masking after the finale", async () => {
      await page.locator("main").evaluate((container, text) => {
        const post = document.createElement("p");
        post.id = "finale";
        post.textContent = text;
        container.append(post);
      }, finale);
      const post = page.locator("#finale");
      await expect(post).toHaveAttribute("data-sg-episode", "4");
      await expect(prompt).toHaveCount(0);
      const saved = await worker.evaluate(async (showId) => {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        return chrome.tabs.sendMessage(tab.id, { type: "SG_SET_PROGRESS", showId, episode: 4 });
      }, showId);
      expect(saved).toMatchObject({ episode: 4 });
      await expect(page.locator("main [data-spoilerguard]")).toHaveCount(0);
      await expect(prompt).toHaveCount(0);
    });

    await test.step("Remember an opt-out on reload and let the popup turn protection back on", async () => {
      await worker.evaluate(() => chrome.storage.local.remove("progressByShow"));
      await expect(prompt).toBeVisible();
      await prompt.getByRole("button", { name: "我不介意劇透" }).click();
      await expect(prompt).toHaveCount(0);
      await expect(plot).not.toHaveAttribute("data-spoilerguard");
      await page.reload();
      await expect(plot).not.toHaveAttribute("data-spoilerguard");
      await expect(prompt).toHaveCount(0);

      const popup = await context.newPage();
      const extensionId = new URL(worker.url()).hostname;
      await popup.goto("chrome-extension://" + extensionId + "/popup.html");
      await expect(popup.getByRole("status")).toContainText("目前不遮蔽劇透");
      await popup.getByLabel("最後看完的季").selectOption("0");
      await popup.getByRole("button", { name: "儲存進度" }).click();
      await expect(plot).toHaveAttribute("data-spoilerguard", "true");
      await expect(prompt).toHaveCount(0);
      const stored = await worker.evaluate(() => chrome.storage.local.get("progressByShow"));
      expect(stored.progressByShow[showId]).toMatchObject({ confirmed: 0, mode: "protect" });
      await popup.close();
    });

    await test.step("Keep a late-loading Reddit post image behind an opaque mask", async () => {
      await page.locator("main").evaluate((main, text) => {
        const post = document.createElement("article");
        post.id = "image-post";
        const title = document.createElement("h2");
        title.textContent = text;
        const media = document.createElement("a");
        media.href = "#open-image";
        media.style.cssText = "display:block; position:relative; z-index:9999";
        post.append(title, media);
        main.append(post);
      }, reveal);
      const post = page.locator("#image-post");
      await expect(post).toHaveClass("sg-spoiler");
      await post.locator("a").evaluate((media) => {
        const image = document.createElement("img");
        image.alt = "Example spoiler image";
        image.width = 220;
        image.height = 100;
        image.src = "data:image/svg+xml," + encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" width="220" height="100"><rect width="220" height="100" fill="red"/></svg>',
        );
        media.append(image);
      });
      const image = post.getByRole("img", { name: "Example spoiler image" });
      await expect(image).toHaveCSS("opacity", "0");
      await expect(post).toHaveCSS("isolation", "isolate");
      await expect.poll(() => post.evaluate((node) =>
        getComputedStyle(node, "::after").backgroundColor,
      )).toBe("rgb(41, 52, 46)");

      await post.click();
      await expect(post).toHaveClass("sg-spoiler sg-revealed");
      await expect(image).toHaveCSS("opacity", "1");
      expect(new URL(page.url()).hash).toBe("");

      await post.locator("h2").click();
      await expect(image).toHaveCSS("opacity", "0");
    });
  } finally {
    await context?.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

async function capture(name, page, testInfo) {
  const screenshot = testInfo.outputPath(name + ".png");
  await page.screenshot({ path: screenshot, animations: "disabled" });
  await testInfo.attach(name, { path: screenshot, contentType: "image/png" });
}
