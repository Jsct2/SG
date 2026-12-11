(() => {
  if (window.__spoilerGuardProgressReady) return;
  window.__spoilerGuardProgressReady = true;

  const MARK = "data-spoilerguard";
  const STOP = new Set("the a an and or but if then than with from into onto about over under of to in on by for as is are was were be been being it this that these those i you we they he she them his her their our your my me do does did have has had not no so very just can could would should will may might must".split(" "));
  let catalog = null;
  let modelCache = new Map();
  let lastResults = [];
  let activeContext = null;

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "SG_GET_CONTEXT") {
      getContext().then(sendResponse).catch(() => sendResponse({}));
      return true;
    }
    if (message?.type === "SG_SET_PROGRESS") {
      setProgress(message.showId, Number(message.episode) || 0, Boolean(message.replace)).then(sendResponse);
      return true;
    }
    if (message?.type === "SG_SCAN") {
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
    const saved = await chrome.storage.local.get({ activeShow: "", progressByShow: {} });
    const pageText = normalize([location.href, document.title, document.querySelector("h1")?.innerText || ""].join(" "));
    const showId = findShow(pageText, data.shows) || ((saved.activeShow && data.shows[saved.activeShow]) ? saved.activeShow : "");
    if (!showId) return { showId: "", showTitle: "", episode: 0, estimate: 0, safeProgress: 0, confidence: 0, known: false };

    const show = data.shows[showId];
    const episode = findEpisode(showId, pageText, show);
    const state = (saved.progressByShow || {})[showId] || { confirmed: 0, events: [] };
    const estimate = estimateProgress(show, state);
    const context = {
      showId,
      showTitle: show.title,
      episode,
      url: location.href,
      estimate: estimate.median,
      safeProgress: estimate.safe,
      confidence: estimate.confidence,
      known: Boolean(state.confirmed || (state.events || []).length)
    };
    activeContext = context;
    if (showId !== saved.activeShow) chrome.storage.local.set({ activeShow: showId });
    return context;
  }

  function findShow(pageText, shows) {
    let best = "";
    let bestLength = 0;
    for (const [id, show] of Object.entries(shows)) {
      for (const alias of [id.replaceAll("_", " "), show.title, ...(show.aliases || [])]) {
        const term = normalize(alias);
        if (term && pageText.includes(term) && term.length > bestLength) {
          best = id;
          bestLength = term.length;
        }
      }
    }
    return best;
  }

  function findEpisode(showId, pageText, show) {
    const raw = [location.pathname, document.title, document.querySelector("h1")?.innerText || ""].join(" ");
    let match = raw.match(/\bs(?:eason)?\s*(\d{1,2})\s*[-:]?\s*e(?:pisode)?\s*(\d{1,2})\b/i);
    if (match) {
      const season = Number(match[1]);
      const within = Number(match[2]);
      const lengths = {
        better_call_saul: [10, 10, 10, 10, 10, 13],
        breaking_bad: [7, 13, 13, 13, 16],
        game_of_thrones: [10, 10, 10, 10, 10, 10, 7, 6],
        stranger_things: [8, 9, 8, 9],
        attack_on_titan: [25, 12, 22, 28],
        arcane: [9, 9],
        demon_slayer_kimetsu_no_yaiba: [26, 18, 11, 8],
        dr_stone: [24, 11, 22],
        kaguya_sama_love_is_war: [12, 12, 13],
        legend_of_korra: [12, 14, 13, 13],
        mob_psycho_100: [12, 13, 12],
        my_hero_academia: [13, 25, 25, 25, 25, 25, 21],
        spy_x_family: [12, 13]
      }[showId];
      if (lengths) return Math.min(show.episodes.at(-1)?.number || 0, lengths.slice(0, season - 1).reduce((a, b) => a + b, 0) + within);
      return within;
    }
    match = raw.match(/\b(?:episode|ep\.?)\s*#?\s*(\d{1,3})\b/i);
    if (!match) match = raw.match(/\/episode[-_/](\d{1,3})(?:\/|$)/i);
    if (!match) return 0;
    return Number(match[1]);
  }

  function estimateProgress(show, state) {
    const ids = show.episodes.map((item) => item.number);
    if (!ids.length) return { median: 0, safe: 0, confidence: 0 };
    const max = ids.at(-1);
    const possibilities = [0, ...ids];
    const survival = (episode) => {
      if (episode <= 0) return 1;
      const ageDays = Math.max(0, max - episode) * 7;
      return 0.7 * (1 - Math.exp(-ageDays / 120));
    };
    const probabilities = possibilities.map((episode, i) => {
      if (i === 0) return Math.max(0.01, 1 - survival(ids[0]));
      const next = ids[i] ?? max + 1;
      return Math.max(0.001, survival(episode) - (i < ids.length ? survival(next) : 0));
    });
    const confirmed = Number(state.confirmed) || 0;
    let total = 0;
    const events = (state.events || []).slice(-40);
    for (let i = 0; i < possibilities.length; i++) {
      const episode = possibilities[i];
      let weight = episode < confirmed ? 0 : probabilities[i];
      for (const event of events) {
        const seen = episode >= event.episode;
        const p = event.kind === "confirmed" ? 0.995 : 0.68;
        weight *= seen ? p : 1 - p;
      }
      probabilities[i] = weight;
      total += weight;
    }
    if (!total) return { median: confirmed, safe: confirmed, confidence: 1 };
    let cumulative = 0;
    let median = confirmed;
    let safe = confirmed;
    let medianSet = false;
    let safeSet = false;
    for (let i = 0; i < possibilities.length; i++) {
      probabilities[i] /= total;
      cumulative += probabilities[i];
      if (!medianSet && cumulative >= 0.5) {
        median = possibilities[i];
        medianSet = true;
      }
      if (!safeSet && cumulative >= 0.2) {
        safe = possibilities[i];
        safeSet = true;
      }
    }
    const entropy = -probabilities.reduce((sum, p) => sum + (p ? p * Math.log(p) : 0), 0);
    const confidence = Math.max(0, Math.min(1, 1 - entropy / Math.log(probabilities.length)));
    return { median, safe, confidence };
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

  function makeShowModel(show) {
    if (modelCache.has(show)) return modelCache.get(show);
    const docs = show.episodes.map((episode) => {
      const tokens = tokenize(episode.summary).filter((word) => !STOP.has(word));
      const counts = new Map();
      for (const token of tokens) counts.set(token, (counts.get(token) || 0) + 1);
      return { episode: episode.number, counts, total: tokens.length };
    });
    const df = new Map();
    for (const doc of docs) for (const term of doc.counts.keys()) df.set(term, (df.get(term) || 0) + 1);
    const model = { docs, df, vocabularySize: Math.max(1, df.size), partitions: new Map() };
    modelCache.set(show, model);
    return model;
  }

  function scoreCandidate(text, show, progress) {
    const tokens = tokenize(text).filter((word) => !STOP.has(word));
    if (tokens.length < 6) return null;
    const query = new Map();
    for (const token of tokens) query.set(token, (query.get(token) || 0) + 1);
    const model = makeShowModel(show);
    let bestEpisode = 0;
    let bestSimilarity = 0;
    let bestFutureLogRatio = 0;
    let partition = model.partitions.get(progress);
    if (!partition) {
      const pastDocs = model.docs.filter((doc) => doc.episode <= progress);
      const futureDocs = model.docs.filter((doc) => doc.episode > progress);
      const pastCounts = new Map();
      const futureCounts = new Map();
      let pastTotal = 0;
      let futureTotal = 0;
      for (const doc of pastDocs) {
        pastTotal += doc.total;
        for (const [term, count] of doc.counts) pastCounts.set(term, (pastCounts.get(term) || 0) + count);
      }
      for (const doc of futureDocs) {
        futureTotal += doc.total;
        for (const [term, count] of doc.counts) futureCounts.set(term, (futureCounts.get(term) || 0) + count);
      }
      partition = { pastDocs, futureDocs, pastCounts, futureCounts, pastTotal, futureTotal };
      model.partitions.set(progress, partition);
    }
    const { pastDocs, futureDocs, pastCounts, futureCounts, pastTotal, futureTotal } = partition;
    if (!futureDocs.length) return null;
    let logSum = 0;
    let logWeight = 0;
    for (const [term, count] of query) {
      if (!model.df.has(term)) continue;
      const pastP = ((pastCounts.get(term) || 0) + 0.5) / (pastTotal + 0.5 * model.vocabularySize);
      const futureP = ((futureCounts.get(term) || 0) + 0.5) / (futureTotal + 0.5 * model.vocabularySize);
      const weight = Math.min(count, 3) * Math.log(1 + model.df.get(term));
      logSum += weight * Math.log(futureP / pastP);
      logWeight += weight;
    }
    const futureLogRatio = logWeight ? logSum / logWeight : 0;
    const qNorm = Math.sqrt([...query].reduce((sum, [term, count]) => {
      const idf = Math.log((1 + model.docs.length) / (1 + (model.df.get(term) || 0))) + 1;
      return sum + (count * idf) ** 2;
    }, 0));
    for (const doc of futureDocs) {
      let dot = 0;
      let dNorm = 0;
      for (const [term, count] of doc.counts) {
        const idf = Math.log((1 + model.docs.length) / (1 + (model.df.get(term) || 0))) + 1;
        const value = count * idf;
        dNorm += value * value;
        if (query.has(term)) dot += query.get(term) * idf * value;
      }
      const similarity = qNorm && dNorm ? dot / (qNorm * Math.sqrt(dNorm)) : 0;
      if (similarity > bestSimilarity) {
        bestSimilarity = similarity;
        bestEpisode = doc.episode;
        bestFutureLogRatio = futureLogRatio;
      }
    }
    if (bestSimilarity < 0.055 || bestFutureLogRatio < 0.12) return null;
    return { episode: bestEpisode, similarity: bestSimilarity, novelty: bestFutureLogRatio };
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
      const block = element.closest("article, li, blockquote, [role='article'], [role='listitem'], [data-testid*='comment'], [data-testid*='review'], [class*='comment'], [class*='review'], shreddit-comment, p, .message") || element;
      if (block !== root && block !== document.body) candidates.add(block);
    }
    for (const element of root.querySelectorAll("*")) if (element.shadowRoot) collectCandidates(element.shadowRoot, candidates);
  }

  async function scanNow() {
    const data = await getCatalog();
    const context = await getContext();
    const show = data.shows[context.showId];
    document.querySelectorAll("[" + MARK + "]").forEach((node) => {
      node.classList.remove("sg-spoiler", "sg-revealed");
      node.removeAttribute(MARK);
      node.removeAttribute("data-sg-reason");
      node.removeAttribute("data-sg-episode");
    });
    const candidates = new Set();
    if (document.body) collectCandidates(document.body, candidates);
    const hits = [];
    const savedProgress = await chrome.storage.local.get({ progressByShow: {} });
    const state = savedProgress.progressByShow?.[context.showId] || { confirmed: 0, events: [] };
    for (const node of candidates) {
      if (node.closest("header, nav, footer, aside")) continue;
      const text = String(node.innerText || node.textContent || "").trim();
      if (text.length < 45 || text.length > 5000) continue;
      let result = null;
      if (show) {
        result = scoreCandidate(text, show, context.safeProgress || state.confirmed || 0);
      } else if (globalThis.SG_MODEL) {
        const probability = predict(text, globalThis.SG_MODEL);
        if (probability >= globalThis.SG_MODEL.threshold) result = { episode: 0, similarity: probability, novelty: probability };
      }
      if (!result) continue;
      node.setAttribute(MARK, "true");
      node.setAttribute("data-sg-episode", String(result.episode));
      node.setAttribute("data-sg-reason", show
        ? "可能涉及 " + context.showTitle + " 第 " + result.episode + " 集以後的劇情"
        : "模型判定可能含劇透");
      node.classList.add("sg-spoiler");
      hits.push({ node, episode: result.episode, score: result.novelty });
    }
    lastResults = hits;
    if (hits.length) showAlert(hits, context);
    return { count: hits.length, showId: context.showId, estimate: context.estimate, safeProgress: context.safeProgress };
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

  function showAlert(hits, context) {
    let host = document.querySelector("#sg-progress-alert");
    if (host) host.remove();
    host = document.createElement("div");
    host.id = "sg-progress-alert";
    host.dataset.sgUi = "true";
    const shadow = host.attachShadow({ mode: "open" });
    const episode = Math.max(0, ...hits.map((hit) => hit.episode));
    shadow.innerHTML = [
      "<style>:host{all:initial}.backdrop{position:fixed;inset:0;z-index:2147483647;display:grid;place-items:start center;padding:9vh 16px 16px;background:rgba(14,25,19,.42);font:14px/1.5 system-ui,sans-serif}.card{width:min(430px,calc(100vw - 32px));padding:22px;border-radius:16px;background:#fff;color:#202722;box-shadow:0 18px 60px rgba(0,0,0,.28)}h2{margin:0 0 8px;font-size:18px}p{margin:0 0 14px;color:#526058}.actions{display:flex;gap:8px;flex-wrap:wrap}button{border:0;border-radius:8px;padding:9px 14px;background:#28634c;color:white;font:inherit;font-weight:650;cursor:pointer}.secondary{background:#e9eee9;color:#26392e}</style>",
      "<div class='backdrop' role='dialog' aria-modal='true'><section class='card'><h2>SpoilerGuard 遮住了可能的後續劇情</h2><p class='summary'></p><div class='actions'><button class='seen' type='button'>我看過這集</button><button class='close secondary' type='button'>繼續閱讀</button></div></section></div>"
    ].join("");
    const summary = context.showTitle
      ? "估計進度約第 " + context.estimate + " 集；先用較保守的第 " + context.safeProgress + " 集做保護。遮住 " + hits.length + " 則內容。"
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
    shadow.querySelector(".close").addEventListener("click", () => host.remove());
    document.documentElement.append(host);
  }

  function addStyles() {
    if (document.querySelector("#sg-progress-style")) return;
    const style = document.createElement("style");
    style.id = "sg-progress-style";
    style.textContent = "[" + MARK + "].sg-spoiler:not(.sg-revealed){position:relative!important;color:transparent!important;text-shadow:0 0 9px rgba(20,27,23,.9)!important;background:#29342e!important;border-radius:5px!important;cursor:pointer!important;user-select:none!important}[" + MARK + "].sg-spoiler:not(.sg-revealed)::after{content:'可能的劇透 · 點擊顯示';position:absolute;inset:0;display:grid;place-items:center;color:white;text-shadow:none;font:12px/1.2 sans-serif;white-space:nowrap;overflow:hidden;border-radius:inherit}[" + MARK + "].sg-revealed{outline:2px solid #739b82!important}[" + MARK + "].sg-revealed::before{content:'SpoilerGuard · ' attr(data-sg-reason);display:block;color:#315c43;font:11px/1.4 sans-serif}";
    document.documentElement.append(style);
  }

  document.addEventListener("click", (event) => {
    const target = event.target?.closest?.("[" + MARK + "]");
    if (target) target.classList.toggle("sg-revealed");
  });

  async function start() {
    addStyles();
    const context = await getContext().catch(() => null);
    if (!context) return;
    if (context.showId && context.episode) {
      setTimeout(async () => {
        const stillOnPage = location.href === context.url;
        if (!stillOnPage) return;
        await recordBrowsing(context);
        scanNow();
      }, 20000);
    }
    await scanNow();
    let timer;
    const observer = new MutationObserver((records) => {
      const changed = records.some((record) => record.type === "characterData" || [...record.addedNodes].some((node) =>
        node.nodeType === Node.TEXT_NODE || (node.nodeType === Node.ELEMENT_NODE && !node.closest("[data-sg-ui]") && node.tagName !== "STYLE")
      ));
      if (!changed) return;
      clearTimeout(timer);
      timer = setTimeout(scanNow, 800);
    });
    if (document.body) observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  chrome.storage.local.get({ activeShow: "", progressByShow: {} }, () => start());
})();
