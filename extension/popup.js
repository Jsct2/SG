const showSelect = document.querySelector("#show");
const progressRange = document.querySelector("#progress");
const progressValue = document.querySelector("#progress-value");
const estimateText = document.querySelector("#estimate");
const saveButton = document.querySelector("#save-progress");
const currentButton = document.querySelector("#mark-current");
const scanButton = document.querySelector("#scan");
const status = document.querySelector("#status");
const sensitivitySelect = document.querySelector("#sensitivity");
const sensitivityNote = document.querySelector("#sensitivity-note");
let catalog = { shows: {} };
let currentTab = null;
let pageContext = {};

async function sendRuntime(message) {
  return chrome.runtime.sendMessage(message);
}

async function initialize() {
  try {
    catalog = await sendRuntime({ type: "SG_GET_CATALOG" });
    const shows = Object.entries(catalog.shows || {}).sort((a, b) => a[1].title.localeCompare(b[1].title));
    showSelect.replaceChildren(new Option("選擇作品…", ""));
    for (const [id, show] of shows) showSelect.add(new Option(show.title, id));
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    currentTab = tab || null;
    if (currentTab?.id && /^https?:/.test(currentTab.url || "")) {
      try {
        await chrome.scripting.executeScript({ target: { tabId: currentTab.id }, files: ["model.js", "spoiler_core.js", "progress_core.js", "spoiler_model.js", "progress_guard.js"] });
        pageContext = await chrome.tabs.sendMessage(currentTab.id, { type: "SG_GET_CONTEXT" });
      } catch {
        pageContext = {};
      }
    }
    const saved = await chrome.storage.local.get({ activeShow: "" });
    const initial = pageContext.showId || saved.activeShow || "";
    if (initial && catalog.shows[initial]) showSelect.value = initial;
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
  const show = catalog.shows?.[id];
  if (!show) {
    progressRange.disabled = true;
    saveButton.disabled = true;
    progressRange.max = "0";
    progressRange.value = "0";
    progressValue.textContent = "尚未設定";
    return;
  }
  const maxEpisode = Math.max(...show.episodes.map((episode) => episode.number));
  const saved = await chrome.storage.local.get({ progressByShow: {} });
  const state = saved.progressByShow?.[id] || { confirmed: 0 };
  progressRange.max = String(maxEpisode);
  progressRange.value = String(Math.min(maxEpisode, Number(state.confirmed) || 0));
  progressRange.disabled = false;
  saveButton.disabled = false;
  updateProgressLabel();
  await chrome.storage.local.set({ activeShow: id });
  updateCurrentButton();
}

function updateProgressLabel() {
  const value = Number(progressRange.value) || 0;
  progressValue.textContent = value ? "第 " + value + " 集" : "尚未確認";
}

function updateCurrentButton() {
  const sameShow = pageContext.showId && pageContext.showId === showSelect.value;
  currentButton.hidden = !(sameShow && pageContext.episode);
  if (!currentButton.hidden) currentButton.textContent = "我看過目前這集（第 " + pageContext.episode + " 集）";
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
progressRange.addEventListener("input", updateProgressLabel);

saveButton.addEventListener("click", async () => {
  const id = showSelect.value;
  const episode = Number(progressRange.value) || 0;
  if (!id) return;
  try {
    await chrome.tabs.sendMessage(currentTab.id, { type: "SG_SET_PROGRESS", showId: id, episode, replace: true });
  } catch {
    const saved = await chrome.storage.local.get({ progressByShow: {} });
    const progressByShow = saved.progressByShow || {};
    const state = progressByShow[id] || { events: [] };
    state.confirmed = episode;
    state.events = (state.events || []).filter((event) => event.kind !== "confirmed");
    if (episode) state.events.push({ episode, kind: "confirmed", at: Date.now() });
    progressByShow[id] = state;
    await chrome.storage.local.set({ progressByShow, activeShow: id });
  }
  status.textContent = episode ? "已更新至第 " + episode + " 集，正在重新掃描。" : "已清除觀看進度。";
  try {
    await chrome.tabs.sendMessage(currentTab.id, { type: "SG_SCAN" });
  } catch {}
});

currentButton.addEventListener("click", async () => {
  const id = pageContext.showId;
  const episode = Number(pageContext.episode) || 0;
  if (!id || !episode) return;
  await chrome.tabs.sendMessage(currentTab.id, { type: "SG_SET_PROGRESS", showId: id, episode });
  showSelect.value = id;
  await loadShow();
  progressRange.value = String(episode);
  updateProgressLabel();
  status.textContent = "已記錄你看過第 " + episode + " 集。";
  await chrome.tabs.sendMessage(currentTab.id, { type: "SG_SCAN" }).catch(() => {});
});

scanButton.addEventListener("click", async () => {
  if (!currentTab?.id || !/^https?:/.test(currentTab.url || "")) {
    status.textContent = "請先開啟一般網頁。";
    return;
  }
  try {
    const result = await chrome.tabs.sendMessage(currentTab.id, { type: "SG_SCAN" });
    status.textContent = result.count
      ? "已遮住 " + result.count + " 則可能涉及後續集數的內容。"
      : "掃描完成，沒有找到高於保護門檻的劇情線索。";
  } catch {
    status.textContent = "此頁尚未啟動掃描器，請重新整理頁面後再試。";
  }
});

initialize();
