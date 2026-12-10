const fields = {
  work: document.querySelector("#work"),
  aliases: document.querySelector("#aliases"),
  signals: document.querySelector("#signals")
};
const status = document.querySelector("#status");

chrome.storage.local.get({ work: "", aliases: "", signals: "" }, (saved) => {
  for (const [key, field] of Object.entries(fields)) field.value = saved[key];
});

for (const [key, field] of Object.entries(fields)) {
  field.addEventListener("input", () => chrome.storage.local.set({ [key]: field.value }));
}

document.querySelector("#scan").addEventListener("click", async () => {
  const work = fields.work.value.trim();
  const aliases = splitList(fields.aliases.value);
  const signals = splitList(fields.signals.value);
  status.textContent = "正在掃描目前頁面…";
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !/^https?:/.test(tab.url || "")) throw new Error("請在一般網站分頁使用此功能。");
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["model.js", "content.js"] });
    const result = await chrome.tabs.sendMessage(tab.id, { type: "SG_SCAN", config: { work: work || "目前頁面", aliases, signals } });
    status.textContent = result.count
      ? `完成：找到 ${result.count} 則可能的劇透，已先遮住內容。`
      : "完成：沒有找到符合目前規則的留言。";
  } catch (error) {
    status.textContent = error.message || "無法掃描此頁面，請重新載入後再試。";
  }
});

function splitList(value) {
  return value.split(/[,，\n]/).map((item) => item.trim()).filter(Boolean);
}
