(() => {
  if (window.__spoilerGuardProgressReady) return;
  window.__spoilerGuardProgressReady = true;

  const MARK = "data-spoilerguard";
  const Core = globalThis.SpoilerCore;   // extension/spoiler_core.js, loaded before this script
  let catalog = null;
  const indexCache = new Map();
  let lastResults = [];
  const revealed = new WeakMap();
  let manualContext;
  let timer;

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "SG_GET_CONTEXT") {
      getContext().then(sendResponse).catch(() => sendResponse({}));
      return true;
    }
    if (message?.type === "SG_SET_PROGRESS") {
      chrome.runtime.sendMessage({ ...message, type: "SG_SAVE_PROGRESS" }).then(sendResponse).catch(() => sendResponse({ ok: false }));
      return true;
    }
    if (message?.type === "SG_SCAN") {
      if (message.showId) manualContext = { showId: message.showId, url: location.href };
      scanNow().then(sendResponse).catch(() => sendResponse({ count: 0, error: "scan-failed" }));
      return true;
    }
  });

  function tokenize(text) {
    return String(text || "").toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [];
  }

  function normalize(text) {
    return String(text || "").normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }

  async function getCatalog() {
    if (catalog) return catalog;
    catalog = await chrome.runtime.sendMessage({ type: "SG_GET_CATALOG" });
    return catalog || { shows: {} };
  }

  async function getContext() {
    const data = await getCatalog();
    const { progressByShow } = await chrome.storage.local.get({ progressByShow: {} });
    const pageText = normalize([location.href, document.title, document.querySelector("h1")?.innerText || ""].join(" "));
    const detected = findShow(pageText, data.shows);
    const manual = manualContext?.url === location.href ? manualContext.showId : "";
    const showId = detected || (Object.hasOwn(data.shows, manual) ? manual : "");
    const show = data.shows[showId];
    const state = progressByShow[showId] || {};
    const confirmed = Number(state.confirmed) || 0;
    return {
      showId,
      showTitle: show?.title || "",
      episode: detected ? findEpisode(show) : 0,
      safeProgress: confirmed,
      mode: state.mode || (confirmed > 0 ? "protect" : ""),
    };
  }

  function findShow(pageText, shows) {
    let best = "";
    let bestLength = 0;
    for (const [id, show] of Object.entries(shows)) {
      for (const alias of [id.replaceAll("_", " "), show.title, ...(show.aliases || [])]) {
        const term = normalize(alias);
        // "friends" in ordinary prose is common. Require a show title, episode,
        // dedicated community or an unambiguous alias before activating protection.
        if (id === "friends" && term === "friends" &&
            !/^friends(?:$|\s*[(|:\-–—]|\s+(?:s\d|season|episode|tv series))/i.test(document.title.trim()) &&
            normalize(document.querySelector("h1")?.innerText) !== "friends" &&
            !/^\/r\/friends\//i.test(location.pathname)) continue;
        if (term && (" " + pageText + " ").includes(" " + term + " ") && term.length > bestLength) {
          best = id;
          bestLength = term.length;
        }
      }
    }
    return best;
  }

  function findEpisode(show) {
    const raw = [location.pathname, document.title, document.querySelector("h1")?.innerText || ""].join(" ");
    let match = raw.match(/\bs(?:eason)?\s*(\d{1,2})\s*[-:]?\s*e(?:pisode)?\s*(\d{1,2})\b/i);
    if (match) {
      const season = Number(match[1]);
      const within = Number(match[2]);
      const lengths = show.seasons;   // episodes per season, from the catalog
      if (lengths?.length) {
        if (!lengths[season - 1] || within < 1 || within > lengths[season - 1]) return 0;
        return lengths.slice(0, season - 1).reduce((a, b) => a + b, 0) + within;
      }
      return within;
    }
    match = raw.match(/\b(?:episode|ep\.?)\s*#?\s*(\d{1,3})\b/i);
    if (!match) match = raw.match(/\/episode[-_/](\d{1,3})(?:\/|$)/i);
    if (!match) return 0;
    const episode = Number(match[1]);
    return episode <= SGProgressControls.episodeLimit(show) ? episode : 0;
  }

  // Language-model index for one show, built once per page from the episode summaries.
  function showIndex(showId, show) {
    if (!indexCache.has(showId)) {
      const episodes = show.episodes.map((e) => ({ number: e.number, text: Core.episodeText(e) }));
      indexCache.set(showId, Core.buildIndex(episodes, { aliases: show.nicknames || {} }));
    }
    return indexCache.get(showId);
  }

  function judge(d, showId, show, tau) {
    const model = (show && globalThis.SG_TRANSFER_MODEL) || globalThis.SG_SPOILER_MODEL;
    const index = show ? showIndex(showId, show) : null;
    if (model) {
      const score = Core.scorePassage(d, index, tau, model);
      const threshold = index ? model.threshold : model.textOnlyThreshold;
      if (score > threshold) return { episode: index ? Core.likelyEpisode(d, index, tau) : 0, score };
      return null;
    }
    // Without the trained model, use the unigram threshold or the IMDb classifier.
    if (index) {
      if (!(index.numbers.at(-1) > tau)) return null;
      const verdict = Core.assess(d, index, tau);
      return verdict?.spoiler ? { episode: verdict.episode, score: verdict.score } : null;
    }
    if (globalThis.SG_MODEL) {
      const probability = predict(d, globalThis.SG_MODEL);
      return probability >= globalThis.SG_MODEL.threshold ? { episode: 0, score: probability } : null;
    }
    return null;
  }

  // Keep a caption and its media under the same click-to-reveal mask. Avoid
  // promoting a comment to a whole discussion or hiding a long article.
  function mediaBlock(element) {
    const block = element.closest('[slot="comment"], shreddit-post, article, [role="article"], figure');
    if (!block || block.querySelector("shreddit-comment, article, [role='article']")) return null;
    if (block.querySelectorAll("p").length > 1 && !block.matches('shreddit-post, [slot="comment"]')) return null;
    return block.querySelector("img, picture, video") ? block : null;
  }

  function collectCandidates(root, candidates) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent || ["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "BUTTON"].includes(parent.tagName)) return NodeFilter.FILTER_REJECT;
        if (parent.closest("[data-spoilerguard], [data-sg-ui], script, style, noscript, textarea, input, button, [contenteditable='true']")) return NodeFilter.FILTER_REJECT;
        return node.nodeValue?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });
    while (walker.nextNode()) {
      const element = walker.currentNode.parentElement;
      const comment = element.closest("shreddit-comment");
      if (comment) {
        // Reddit places usernames and action controls alongside the comment's text slot.
        const body = element.closest('[slot="comment"]');
        if (body && comment.contains(body)) candidates.add(body);
        continue;
      }
      const block = element.closest("article, li, blockquote, [role='article'], [role='listitem'], [data-testid*='comment'], [data-testid*='review'], [class*='comment'], [class*='review'], p, .message") || element;
      if (block !== root && block !== document.body) candidates.add(mediaBlock(element) || block);
    }
    // Text walking alone never visits a post consisting only of an image.
    for (const image of root.querySelectorAll("img[alt]")) {
      if (image.closest("[data-sg-ui], button, [contenteditable='true']")) continue;
      const block = mediaBlock(image);
      if (block) candidates.add(block);
    }
    for (const element of root.querySelectorAll("*")) if (element.shadowRoot) collectCandidates(element.shadowRoot, candidates);
  }

  function passages(node) {
    const text = String(node.innerText || node.textContent || "").trim();
    const descriptions = Array.from(node.querySelectorAll("img[alt]"), (img) => img.alt.trim());
    return [text, ...new Set(descriptions.filter(Boolean))];
  }

  async function scanNow() {
    const data = await getCatalog();
    const context = await getContext();
    const show = data.shows[context.showId];
    for (const node of lastResults) {
      node.classList.remove("sg-spoiler", "sg-revealed");
      node.removeAttribute(MARK);
      node.removeAttribute("data-sg-reason");
      node.removeAttribute("data-sg-episode");
      delete node.dataset.sgShow;
    }
    lastResults = [];
    updateProgressPrompt(context, show);
    if (context.mode === "ignore") return { count: 0, ...context };
    const candidates = new Set();
    if (document.body) collectCandidates(document.body, candidates);
    const hits = [];
    const tau = context.safeProgress;
    for (const node of candidates) {
      if (node.closest("header, nav, footer, aside")) continue;
      const parts = passages(node);
      let result = null;
      for (const text of parts) {
        if (!text || text.length > 5000) continue;
        if (text.length < 45 && !(show && globalThis.SG_TRANSFER_MODEL &&
            node.matches('article, [role="article"], figure, shreddit-post, [slot="comment"], p') &&
            Core.styleTokens(text).length >= 5)) continue;
        result = judge(text, context.showId, show, tau);
        if (result) break;
      }
      if (!result) continue;
      node.setAttribute(MARK, "true");
      node.dataset.sgShow = context.showId;
      node.setAttribute("data-sg-episode", String(result.episode));
      node.setAttribute("data-sg-reason", show
        ? "可能涉及 " + context.showTitle + " 第 " + result.episode + " 集以後的劇情"
        : "模型判定可能含劇透");
      addStyles(node.getRootNode());
      node.classList.add("sg-spoiler");
      const previous = revealed.get(node);
      if (previous?.showId === context.showId && previous.text === JSON.stringify(parts)) node.classList.add("sg-revealed");
      else revealed.delete(node);
      hits.push(node);
    }
    lastResults = hits;
    return { count: hits.length, ...context };
  }

  function predict(text, model) {
    if (!model.lookup) model.lookup = new Map(model.vocabulary.map((term, index) => [term, index]));
    const words = tokenize(text);
    const counts = new Map();
    for (const word of words) counts.set(word, (counts.get(word) || 0) + 1);
    for (let i = 0; i + 1 < words.length; i++) {
      const term = words[i] + " " + words[i + 1];
      counts.set(term, (counts.get(term) || 0) + 1);
    }
    let norm = 0;
    const vector = [];
    for (const [term, count] of counts) {
      const index = model.lookup.get(term);
      if (index === undefined) continue;
      const value = count * model.idf[index];
      vector.push([index, value]);
      norm += value * value;
    }
    if (!vector.length) return 0;
    norm = Math.sqrt(norm);
    let score = model.bias;
    for (const [index, value] of vector) score += model.weights[index] * value / norm;
    return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, score))));
  }

  function updateProgressPrompt(context, show) {
    const existing = document.querySelector("#sg-progress-prompt");
    if (show && !context.mode && existing?.dataset.showId === context.showId) return;
    existing?.remove();
    if (!show || context.mode) return;

    const host = document.createElement("div");
    host.id = "sg-progress-prompt";
    host.dataset.sgUi = "true";
    host.dataset.showId = context.showId;
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        :host { all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; }
        form { box-sizing: border-box; width: min(330px, calc(100vw - 32px)); padding: 16px; border: 1px solid #d7ded8;
          border-radius: 12px; background: #fff; color: #202722; box-shadow: 0 6px 24px #0002; font: 14px/1.45 system-ui, sans-serif; }
        h2 { margin: 0; font-size: 16px; }
        p { margin: 5px 0 12px; color: #526058; }
        .fields, .actions { display: flex; gap: 8px; }
        label { flex: 1; min-width: 0; }
        select { display: block; width: 100%; margin-top: 3px; padding: 7px; font: inherit; }
        .actions { flex-wrap: wrap; margin-top: 12px; }
        button { border: 0; border-radius: 7px; padding: 8px 10px; background: #28634c; color: #fff; font: inherit; cursor: pointer; }
        button.secondary { background: #e9f0eb; color: #214b38; }
        p:empty { display: none; }
      </style>
      <form aria-labelledby="title">
        <h2 id="title">設定觀看進度</h2>
        <p id="show-title"></p>
        <div class="fields">
          <label>季<select id="season"></select></label>
          <label>集<select id="episode"></select></label>
        </div>
        <div class="actions">
          <button type="submit">儲存進度</button>
          <button type="button" class="secondary">我不介意劇透</button>
        </div>
        <p role="status"></p>
      </form>`;
    shadow.querySelector("#show-title").textContent = show.title + " · 選擇你最後看完的一集";
    const episode = shadow.querySelector("#episode");
    SGProgressControls.fill(shadow.querySelector("#season"), episode, show);
    const form = shadow.querySelector("form");
    const buttons = shadow.querySelectorAll("button");

    async function save(ignore) {
      buttons.forEach((button) => { button.disabled = true; });
      try {
        const result = await chrome.runtime.sendMessage({
          type: "SG_SAVE_PROGRESS", showId: context.showId, episode: Number(episode.value), replace: true, ignore,
        });
        if (result?.ok) {
          host.remove();
          scheduleScan();
          return;
        }
      } catch {}
      shadow.querySelector('[role="status"]').textContent = "儲存失敗，請再試一次。";
      buttons.forEach((button) => { button.disabled = false; });
    }

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      save(false);
    });
    buttons[1].addEventListener("click", () => save(true));
    document.documentElement.append(host);
  }

  function addStyles(root = document) {
    if (root.querySelector("#sg-progress-style")) return;
    const style = document.createElement("style");
    style.id = "sg-progress-style";
    const mask = `[${MARK}].sg-spoiler:not(.sg-revealed)`;
    style.textContent = `
      ${mask} {
        position: relative !important;
        isolation: isolate !important;
        overflow: clip !important;
        color: transparent !important;
        background: #29342e !important;
        border-radius: 5px !important;
        cursor: pointer !important;
        user-select: none !important;
      }
      ${mask} :is(img, picture, video, canvas, iframe) {
        opacity: 0 !important;
      }
      ${mask}::after {
        content: "可能的劇透 · 點擊顯示";
        position: absolute !important;
        inset: 0 !important;
        z-index: 2147483647 !important;
        display: grid;
        place-items: center;
        background: #29342e !important;
        color: white !important;
        font: 12px/1.2 sans-serif;
        border-radius: inherit;
      }
      [${MARK}].sg-revealed { outline: 2px solid #739b82 !important; }
      [${MARK}].sg-revealed::before {
        content: "SpoilerGuard · " attr(data-sg-reason);
        display: block;
        color: #315c43;
        font: 11px/1.4 sans-serif;
      }
    `;
    (root === document ? document.documentElement : root).append(style);
  }

  document.addEventListener("click", (event) => {
    const target = event.composedPath().find((node) => node instanceof Element && node.hasAttribute(MARK));
    if (!target) return;
    if (!target.classList.contains("sg-revealed")) {
      event.preventDefault();
      event.stopPropagation();
    }
    if (target.classList.toggle("sg-revealed")) {
      revealed.set(target, { showId: target.dataset.sgShow, text: JSON.stringify(passages(target)) });
    } else {
      revealed.delete(target);
    }
  }, true);

  function scheduleScan(delay = 0) {
    clearTimeout(timer);
    timer = setTimeout(() => scanNow().catch(() => {}), delay);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.progressByShow) scheduleScan();
  });

  function start() {
    addStyles();
    const observer = new MutationObserver((records) => {
      const changed = records.some((record) => record.type === "attributes" || record.type === "characterData" || [...record.addedNodes].some((node) =>
        node.nodeType === Node.TEXT_NODE || (node.nodeType === Node.ELEMENT_NODE && !node.closest("[data-sg-ui]") && node.tagName !== "STYLE")
      ));
      if (changed) scheduleScan(800);
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributeFilter: ["alt"] });
    scheduleScan();
  }

  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();
