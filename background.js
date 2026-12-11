let catalogPromise;

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "SG_GET_CATALOG") return;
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
  catalogPromise.then(sendResponse).catch(() => sendResponse({ version: 1, shows: {} }));
  return true;
});
