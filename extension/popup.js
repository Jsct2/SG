const showSelect = document.querySelector("#show");
const season = document.querySelector("#season");
const episode = document.querySelector("#episode");
const saveButton = document.querySelector("#save-progress");
const ignoreButton = document.querySelector("#ignore-spoilers");
const currentButton = document.querySelector("#mark-current");
const scanButton = document.querySelector("#scan");
const status = document.querySelector("#status");
const sensitivitySelect = document.querySelector("#sensitivity");
const sensitivityNote = document.querySelector("#sensitivity-note");
let catalog = { shows: {} };
let currentTab;
let pageContext = {};

async function initialize() {
  try {
    catalog = await chrome.runtime.sendMessage({ type: "SG_GET_CATALOG" });
    const shows = Object.entries(catalog.shows).sort((a, b) => a[1].title.localeCompare(b[1].title));
    showSelect.replaceChildren(new Option("選擇作品…", ""));
    for (const [id, show] of shows) showSelect.add(new Option(show.title, id));
    [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (currentTab?.id && /^https?:/.test(currentTab.url || "")) {
      try {
        await chrome.scripting.executeScript({ target: { tabId: currentTab.id }, files: ["model.js", "spoiler_core.js", "progress_core.js", "spoiler_model.js", "progress_guard.js"] });
        pageContext = await chrome.tabs.sendMessage(currentTab.id, { type: "SG_GET_CONTEXT" });
      } catch {
        pageContext = {};
      }
    }
    const { activeShow } = await chrome.storage.local.get({ activeShow: "" });
    const initial = pageContext.showId || activeShow;
    if (catalog.shows[initial]) showSelect.value = initial;
    await loadShow();
    if (pageContext.showTitle) {
      // pageContext.safeProgress is the episode the scan protects from (extension/progress_core.js).
      const basis = {
        confirmed: "依你設定的第 " + pageContext.safeProgress + " 集，遮住之後的劇情。",
        browsing: "尚未設定進度，依瀏覽紀錄保守地遮住第 " + pageContext.safeProgress + " 集以後的劇情。告訴我看到第幾集，可以遮得更準。",
        none: "尚未設定進度，會遮住整部作品的劇情。告訴我看到第幾集，就只遮後續集數。"
      }[pageContext.basis] || "";
      estimateText.textContent = "目前頁面辨識為 " + pageContext.showTitle + "；" + basis;
    }
    updateCurrentButton();
    const { sensitivity } = await chrome.storage.local.get({ sensitivity: "balanced" });
    sensitivitySelect.value = sensitivity;
    describeSensitivity();
  } catch {
    status.textContent = "作品資料載入失敗，請重新載入擴充功能。";
  }
}

async function loadShow() {
  const id = showSelect.value;
  const show = catalog.shows[id];
  saveButton.disabled = !show;
  ignoreButton.disabled = !show;
  season.disabled = !show;
  currentButton.hidden = !(show && pageContext.showId === id && pageContext.episode);
  if (!currentButton.hidden) currentButton.textContent = "我已看完目前這集";
  if (!show) {
    season.replaceChildren();
    episode.replaceChildren();
    episode.disabled = true;
    status.textContent = "請選擇作品。";
    return;
  }
  const { progressByShow } = await chrome.storage.local.get({ progressByShow: {} });
  if (showSelect.value !== id) return;
  const state = progressByShow[id] || {};
  SGProgressControls.fill(season, episode, show, Number(state.confirmed) || 0);
  const ignores = state.mode === "ignore";
  ignoreButton.setAttribute("aria-pressed", String(ignores));
  status.textContent = ignores ? "這部作品目前不遮蔽劇透。儲存進度即可重新開啟保護。" : "儲存進度後會在背景遮蔽劇透。";
}

async function saveProgress(progress, ignore = false, replace = true) {
  const showId = showSelect.value;
  if (!showId) return;
  saveButton.disabled = true;
  ignoreButton.disabled = true;
  currentButton.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({
      type: "SG_SAVE_PROGRESS", showId, episode: progress, replace, ignore,
    });
    if (!result?.ok) throw new Error("Progress save failed");
    await loadShow();
    if (!ignore) status.textContent = "進度已儲存。";
    if (currentTab?.id) {
      await chrome.tabs.sendMessage(currentTab.id, { type: "SG_SCAN", showId }).catch(() => {});
    }
  } catch {
    status.textContent = "儲存失敗，請再試一次。";
  } finally {
    saveButton.disabled = !showSelect.value;
    ignoreButton.disabled = !showSelect.value;
    currentButton.disabled = false;
  }
}

// Measured on held-out shows (research/real/results.md): share of spoiler-tagged comments masked and of
// already-watched plot sentences masked at each preset's threshold.
function describeSensitivity() {
  const rates = globalThis.SG_SPOILER_MODEL?.presetRates?.[sensitivitySelect.value];
  sensitivityNote.textContent = rates
    ? "測試資料上：遮住 " + Math.round(rates.spoilers * 100) + "% 的劇透留言、" + Math.round(rates.pastPlot * 100) + "% 已看過的劇情。"
    : "";
}

sensitivitySelect.addEventListener("change", async () => {
  await chrome.storage.local.set({ sensitivity: sensitivitySelect.value });
  describeSensitivity();
  if (currentTab?.id) await chrome.tabs.sendMessage(currentTab.id, { type: "SG_SCAN" }).catch(() => {});
});

showSelect.addEventListener("change", loadShow);
saveButton.addEventListener("click", () => saveProgress(Number(episode.value)));
ignoreButton.addEventListener("click", () => saveProgress(0, true));
currentButton.addEventListener("click", () => saveProgress(pageContext.episode, false, false));

scanButton.addEventListener("click", async () => {
  if (!currentTab?.id || !/^https?:/.test(currentTab.url || "")) {
    status.textContent = "請先開啟一般網頁。";
    return;
  }
  try {
    const result = await chrome.tabs.sendMessage(currentTab.id, { type: "SG_SCAN", showId: showSelect.value });
    if (result.mode === "ignore") status.textContent = "這部作品目前不遮蔽劇透。";
    else if (result.count) status.textContent = "已遮蔽 " + result.count + " 段可能的劇透。";
    else status.textContent = "掃描完成，沒有找到可能的劇透。";
  } catch {
    status.textContent = "此頁尚未啟動掃描器，請重新整理頁面後再試。";
  }
});

initialize();
