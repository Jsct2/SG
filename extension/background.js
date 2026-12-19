importScripts("progress-controls.js");

let catalogPromise;
let progressWrite = Promise.resolve();

function getCatalog() {
  if (!catalogPromise) {
    catalogPromise = fetch(chrome.runtime.getURL("episode_catalog.json"))
      .then((response) => {
        if (!response.ok) throw new Error("Cannot read episode catalog");
        return response.json();
      })
      .catch((error) => {
        catalogPromise = null;
        throw error;
      });
  }
  return catalogPromise;
}

async function saveProgress({ showId, episode, replace, ignore }) {
  const { shows } = await getCatalog();
  if (!Object.hasOwn(shows, showId)) return { ok: false };
  if (!ignore && (!Number.isInteger(episode) || episode < 0 || episode > SGProgressControls.episodeLimit(shows[showId]))) {
    return { ok: false };
  }
  const { progressByShow } = await chrome.storage.local.get({ progressByShow: {} });
  const previous = progressByShow[showId] || {};
  const confirmed = ignore ? Number(previous.confirmed) || 0
    : replace ? episode : Math.max(Number(previous.confirmed) || 0, episode);
  progressByShow[showId] = { ...previous, confirmed, mode: ignore ? "ignore" : "protect" };
  await chrome.storage.local.set({ progressByShow, activeShow: showId });
  return { ok: true, episode: confirmed };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "SG_GET_CATALOG") {
    getCatalog().then(sendResponse).catch(() => sendResponse({ version: 1, shows: {} }));
    return true;
  }
  if (message?.type === "SG_SAVE_PROGRESS") {
    // A single writer keeps updates from different tabs from overwriting one another.
    progressWrite = progressWrite.then(() => saveProgress(message));
    progressWrite = progressWrite.catch(() => ({ ok: false }));
    progressWrite.then(sendResponse);
    return true;
  }
});
