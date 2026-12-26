(() => {
  if (window.__spoilerGuardProgressReady) return;
  window.__spoilerGuardProgressReady = true;

  const MARK = "data-spoilerguard";
  const Core = globalThis.SpoilerCore;       // extension/spoiler_core.js, loaded before this script
  const Progress = globalThis.ProgressCore;  // extension/progress_core.js, loaded before this script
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
    const showId = findShow(pageText, data.shows) || ((saved.activeShow && data.shows[saved.activeShow]) ? saved.activeShow : "");
    if (!showId) return { showId: "", showTitle: "", episode: 0, estimate: 0, safeProgress: 0, basis: "none", confidence: 0, known: false };

    const show = data.shows[showId];
    const episode = findEpisode(showId, pageText, show);
    const state = (saved.progressByShow || {})[showId] || { confirmed: 0, events: [] };
    // safeProgress = the tau the scan uses (extension/progress_core.js): the confirmed episode when there is one.
    const guard = Progress.protection(show, state);
    const context = {
      showId,
      showTitle: show.title,
      episode,
      url: location.href,
      estimate: Progress.displayEstimate(show, state),
      safeProgress: guard.episode,
      basis: guard.basis,
      confidence: guard.basis === "confirmed" ? 1 : Progress.estimateProgress(show, state).confidence,
      known: Boolean(state.confirmed || (state.events || []).length)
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
    return Number(match[1]);
  }

  async function recordBrowsing(context) {
    if (!context.showId || !context.episode) return;
    const key = "browse:" + context.showId + ":" + location.pathname;
    const saved = await chrome.storage.local.get({ progressByShow: {}, evidenceKeys: [] });
    if (saved.evidenceKeys.includes(key)) return;
    const progressByShow = saved.progressByShow || {};
    const state = progressByShow[context.showId] || { confirmed: 0, events: [] };
    state.events = [...(state.events || []), { episode: context.episode, kind: "browse", at: Date.now() }].slice(-40);
    progressByShow[context.showId] = state;
    const evidenceKeys = [...saved.evidenceKeys, key].slice(-250);
    await chrome.storage.local.set({ progressByShow, evidenceKeys });
  }

  async function setProgress(showId, episode, replace = false) {
    const saved = await chrome.storage.local.get({ progressByShow: {} });
    const progressByShow = saved.progressByShow || {};
    const state = progressByShow[showId] || { confirmed: 0, events: [] };
    state.confirmed = replace ? episode : Math.max(Number(state.confirmed) || 0, episode);
    const history = replace ? (state.events || []).filter((event) => event.kind !== "confirmed") : (state.events || []);
    state.events = episode ? [...history, { episode, kind: "confirmed", at: Date.now() }].slice(-40) : history;
    progressByShow[showId] = state;
    await chrome.storage.local.set({ progressByShow, activeShow: showId });
    return { ok: true, episode };
  }

  // Language-model index for one show, built once per page from the episode summaries.
  function showIndex(showId, show) {
    if (!indexCache.has(showId)) {
      const episodes = show.episodes.map((e) => ({ number: e.number, text: Core.episodeText(e) }));
      indexCache.set(showId, Core.buildIndex(episodes, { aliases: show.nicknames || {} }));
    }
    return indexCache.get(showId);
  }

  // Decision rule (research/REPORT.md, research/real/results.md), SpoilerCore.spoilerScore:
  //   known show   : P = sigma(a0 + a1*T(s)) * sigma(bias + w_F*F + w_U*U + w_PN*PN)   "is it about the story?" x "is that story after tau?"
  //   unknown show : P = sigma(a0 + a1*T(s))                                            only the first question can be asked
  // T = spoiler-language score (Naive Bayes, learned from Reddit spoiler tags), F = future-vs-past score from the summaries,
  // U / PN = log-odds of new vs. already-used words / word pairs (new = first used in the summaries after tau).
  // The threshold follows the sensitivity setting.
  // Without spoiler_model.js it falls back to the calibrated-threshold rule and the IMDb classifier.
  function judge(text, showId, show, progress, sensitivity) {
    const M = globalThis.SG_SPOILER_MODEL;
    if (show) {
      const index = showIndex(showId, show);
      if (M) {
        const r = Core.spoilerScore(text, index, progress, M, { threshold: M.presets?.[sensitivity] ?? M.threshold });
        return r.flag ? { episode: Core.likelyEpisode(text, index, progress), score: r.p, newPairs: r.newPairs || [] } : null;
      }
      const verdict = Core.assess(text, index, progress);
      return verdict?.spoiler ? { episode: verdict.episode, score: verdict.score } : null;
    }
    if (M) {
      const r = Core.spoilerScore(text, null, 0, M);
      return r.flag ? { episode: 0, score: r.p } : null;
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
    const progress = context.safeProgress;   // never above the viewer's confirmed episode (progress_core.js)
    const { sensitivity } = await chrome.storage.local.get({ sensitivity: "balanced" });
    for (const node of candidates) {
      if (node.closest("header, nav, footer, aside")) continue;
      const text = String(node.innerText || node.textContent || "").trim();
      if (text.length < 45 || text.length > 5000) continue;
      const result = judge(text, context.showId, show, progress, sensitivity);
      if (!result) continue;
      node.setAttribute(MARK, "true");
      node.dataset.sgShow = context.showId;
      node.setAttribute("data-sg-episode", String(result.episode));
      // Explain with the word pair the story only joins later, when there is one ("heisenberg + bathroom 第 54 集").
      const pair = result.newPairs?.[0];
      node.setAttribute("data-sg-reason", show
        ? "可能涉及 " + context.showTitle + " 第 " + result.episode + " 集以後的劇情" + (pair ? "（「" + pair[0] + " + " + pair[1] + "」第 " + pair[2] + " 集才一起出現）" : "")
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
    const episode = Math.max(0, ...hits.map((hit) => hit.episode));
    shadow.innerHTML = [
      "<style>:host{all:initial}.backdrop{position:fixed;inset:0;z-index:2147483647;display:grid;place-items:start center;padding:9vh 16px 16px;background:rgba(14,25,19,.42);font:14px/1.5 system-ui,sans-serif}.card{width:min(430px,calc(100vw - 32px));padding:22px;border-radius:16px;background:#fff;color:#202722;box-shadow:0 18px 60px rgba(0,0,0,.28)}h2{margin:0 0 8px;font-size:18px}p{margin:0 0 14px;color:#526058}.actions{display:flex;gap:8px;flex-wrap:wrap}button{border:0;border-radius:8px;padding:9px 14px;background:#28634c;color:white;font:inherit;font-weight:650;cursor:pointer}.secondary{background:#e9eee9;color:#26392e}</style>",
      "<div class='backdrop' role='dialog' aria-modal='true'><section class='card'><h2>SpoilerGuard 遮住了可能的後續劇情</h2><p class='summary'></p><div class='actions'><button class='seen' type='button'>我看過這集</button><button class='close secondary' type='button'>繼續閱讀</button></div></section></div>"
    ].join("");
    const basis = {
      confirmed: "依你設定的進度，遮住第 " + context.safeProgress + " 集以後的劇情",
      browsing: "尚未設定進度；依瀏覽紀錄保守地遮住第 " + context.safeProgress + " 集以後的劇情",
      none: "尚未設定進度，先遮住整部作品的劇情；在工具列設定看到第幾集，就只會遮後續集數"
    }[context.basis] || "";
    const summary = context.showTitle
      ? basis + "。遮住 " + hits.length + " 則內容。"
      : "遮住 " + hits.length + " 則可能含劇透的內容。";
    shadow.querySelector(".summary").textContent = summary;
    const seenButton = shadow.querySelector(".seen");
    if (!context.showId || !episode) seenButton.hidden = true;
    else seenButton.textContent = "我看過第 " + episode + " 集";
    seenButton.addEventListener("click", async () => {
      await setProgress(context.showId, episode);
      host.remove();
      scanNow();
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
