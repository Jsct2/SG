(() => {
  if (window.__spoilerGuardReady) return;
  window.__spoilerGuardReady = true;

  const MARK = "data-spoilerguard";
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "BUTTON", "SVG", "PATH"]);
  let autoObserver = null;

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "SG_SCAN") return;
    const count = scan(message.config);
    if (count) showAlert(count);
    sendResponse({ count });
  });

  function scan(config) {
    const resumeObserver = Boolean(autoObserver);
    autoObserver?.disconnect();
    clearMarks();
    const aliases = (config.aliases || []).map(makeTerm).filter(Boolean);
    const signals = (config.signals || []).map(makeTerm).filter(Boolean);
    const model = globalThis.SG_MODEL;
    const selector = "article, li, blockquote, [role='article'], [role='listitem'], p, .comment, .comment-body, .message, .review";
    const candidates = new Set();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(textNode) {
        const parent = textNode.parentElement;
        const text = textNode.nodeValue || "";
        if (!parent || SKIP.has(parent.tagName) || parent.closest(`[${MARK}], script, style, noscript, textarea, input, button, [contenteditable="true"], [data-sg-ui]`)) return NodeFilter.FILTER_REJECT;
        if (!normalize(text) || text.length > 5000) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    while (walker.nextNode()) {
      const element = walker.currentNode.parentElement;
      const block = element.closest(selector) || element;
      if (block !== document.body) candidates.add(block);
    }

    let count = 0;
    const roots = [...candidates].filter((node) =>
      ![...candidates].some((other) => other !== node && node.contains(other))
    );
    for (const node of roots) {
      if (node.closest("header, nav, footer, aside")) continue;
      const textWalker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, {
        acceptNode(textNode) {
          const parent = textNode.parentElement;
          return parent && !SKIP.has(parent.tagName) && !parent.closest(`[${MARK}], [contenteditable="true"]`)
            ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
        }
      });
      const textNodes = [];
      while (textWalker.nextNode()) textNodes.push(textWalker.currentNode);

      const pieces = [];
      let fullText = "";
      for (const textNode of textNodes) {
        const value = textNode.nodeValue || "";
        pieces.push({ node: textNode, start: fullText.length, end: fullText.length + value.length });
        fullText += value;
      }
      const sentences = splitSentences(fullText);
      for (let index = sentences.length - 1; index >= 0; index--) {
        const sentence = sentences[index];
        const content = sentence.text.trim();
        if (!content) continue;
        const foundAliases = aliases.filter((term) => matchesTerm(content, term));
        const foundSignals = signals.filter((term) => matchesTerm(content, term));
        const hasSpoilerEmoji = /[💀☠️⚰️🪦🔪]/u.test(content);
        const ruleMatch = foundAliases.length > 0 && (foundSignals.length > 0 || hasSpoilerEmoji);
        const confidence = model && content.length >= 25 ? predict(content, model) : 0;
        if (!ruleMatch && confidence < (model?.threshold ?? 1)) continue;

        const sentenceId = String(count + 1);
        const reason = ruleMatch
          ? "角色線索：「" + foundAliases.slice(0, 3).map((term) => term.raw).join("、") + "」；劇情線索：「" + (foundSignals.slice(0, 3).map((term) => term.raw).join("、") || "emoji") + "」"
          : "留言模型判定可能劇透 (" + Math.round(confidence * 100) + "%)";
        const firstPieceIndex = pieces.findIndex((piece) => piece.start < sentence.end && piece.end > sentence.start);
        for (let pieceIndex = pieces.length - 1; pieceIndex >= 0; pieceIndex--) {
          const piece = pieces[pieceIndex];
          const start = Math.max(sentence.start, piece.start) - piece.start;
          const end = Math.min(sentence.end, piece.end) - piece.start;
          if (start >= end) continue;
          const selected = piece.node.splitText(end);
          const markedText = piece.node.splitText(start);
          const span = document.createElement("span");
          span.setAttribute(MARK, "true");
          span.setAttribute("data-sg-work", config.work || "目前頁面");
          span.setAttribute("data-sg-sentence", sentenceId);
          if (pieceIndex === firstPieceIndex) span.setAttribute("data-sg-first", "true");
          span.setAttribute("data-sg-reason", reason);
          span.className = "sg-spoiler";
          span.title = "SpoilerGuard：點擊以顯示這句可能的劇透";
          span.textContent = markedText.nodeValue;
          selected.parentNode.replaceChild(span, markedText);
        }
        count++;
      }
    }
    if (resumeObserver) autoObserver.observe(document.body, { childList: true, subtree: true });
    return count;
  }

  function clearMarks() {
    document.querySelectorAll(`[${MARK}]`).forEach((node) => {
      if (node.tagName === "SPAN" && node.parentNode) {
        node.replaceWith(...node.childNodes);
        return;
      }
      node.classList.remove("sg-spoiler", "sg-revealed");
      node.removeAttribute(MARK);
      node.removeAttribute("data-sg-work");
      node.removeAttribute("data-sg-reason");
      node.removeAttribute("title");
    });
  }

  function splitSentences(text) {
    if (typeof Intl.Segmenter === "function") {
      const segmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });
      return [...segmenter.segment(text)].map(({ segment, index }) => ({ text: segment, start: index, end: index + segment.length }));
    }
    const parts = [];
    const pattern = /[^.!?。！？\n]+(?:[.!?。！？]+|\n+|$)/gu;
    for (const match of text.matchAll(pattern)) parts.push({ text: match[0], start: match.index, end: match.index + match[0].length });
    return parts;
  }

  function makeTerm(value) {
    const raw = String(value).trim();
    return raw ? { raw, normalized: normalize(raw) } : null;
  }

  function matchesTerm(text, term) {
    if (term.normalized && containsTerm(normalize(text), term.normalized)) return true;
    if (!/\p{Extended_Pictographic}/u.test(term.raw)) return false;
    const emojiKey = (value) => value.replace(/[\uFE0E\uFE0F]/g, "");
    return emojiKey(text).includes(emojiKey(term.raw));
  }

  function normalize(value) {
    return String(value).normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }

  function containsTerm(haystack, needle) {
    return (` ${haystack} `).includes(` ${needle} `);
  }

  function predict(text, model) {
    const words = text.toLocaleLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) || [];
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

  if (globalThis.SG_MODEL && !globalThis.SG_MODEL.lookup) {
    globalThis.SG_MODEL.lookup = new Map(globalThis.SG_MODEL.vocabulary.map((term, index) => [term, index]));
  }

  document.addEventListener("click", (event) => {
    const target = event.target.closest(`[${MARK}]`);
    if (target) {
      const sentenceId = target.getAttribute("data-sg-sentence");
      document.querySelectorAll(`[${MARK}][data-sg-sentence="${sentenceId}"]`).forEach((piece) => {
        piece.classList.toggle("sg-revealed", !target.classList.contains("sg-revealed"));
      });
    }
  });

  const style = document.createElement("style");
  style.textContent = `
    [${MARK}].sg-spoiler:not(.sg-revealed) { color: transparent !important; text-shadow: 0 0 9px rgba(20, 27, 23, .9) !important; background: #29342e !important; border-radius: 5px !important; cursor: pointer !important; user-select: none !important; -webkit-box-decoration-break: clone !important; box-decoration-break: clone !important; }
    [${MARK}].sg-revealed { outline: 2px solid #739b82 !important; }
    [${MARK}][data-sg-first="true"].sg-revealed::before { content: "SpoilerGuard · " attr(data-sg-reason) " — "; color: #315c43; font: 11px/1.4 sans-serif; }
  `;
  document.documentElement.append(style);

  function showAlert(count) {
    let host = document.querySelector("#sg-spoiler-alert");
    if (host) {
      const label = host.shadowRoot.querySelector(".count");
      if (label) label.textContent = count + " 句可能含有劇透，已先遮住句子。";
      return;
    }
    host = document.createElement("div");
    host.id = "sg-spoiler-alert";
    host.dataset.sgUi = "true";
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = [
      "<style>:host{all:initial}.backdrop{position:fixed;inset:0;z-index:2147483647;display:grid;place-items:start center;padding:10vh 16px 16px;background:rgba(14,25,19,.42);font:14px/1.5 system-ui,sans-serif}.card{width:min(390px,calc(100vw - 32px));padding:22px;border-radius:16px;background:#fff;color:#202722;box-shadow:0 18px 60px rgba(0,0,0,.28)}h2{margin:0 0 8px;font-size:18px}p{margin:0 0 18px;color:#526058}button{border:0;border-radius:8px;padding:9px 14px;background:#28634c;color:white;font:inherit;font-weight:650;cursor:pointer}</style>",
      "<div class='backdrop' role='dialog' aria-modal='true'><section class='card'><h2>SpoilerGuard 發現疑似劇透</h2><p class='count'></p><button type='button'>查看已遮住的留言</button></section></div>"
    ].join("");
    shadow.querySelector(".count").textContent = count + " 句可能含有劇透，已先遮住句子。";
    shadow.querySelector("button").addEventListener("click", () => host.remove());
    document.documentElement.append(host);
  }

  function runAutoScan() {
    if (!/(^|\.)(imdb\.com|reddit\.com)$/i.test(location.hostname)) return;
    let previousCount = 0;
    const getConfig = () => new Promise((resolve) => chrome.storage.local.get(
      { work: "", aliases: "", signals: "" },
      (saved) => resolve({
        work: saved.work || "目前頁面",
        aliases: splitList(saved.aliases),
        signals: splitList(saved.signals)
      })
    ));
    const scanAndNotify = async () => {
      const count = scan(await getConfig());
      if (count > previousCount) showAlert(count);
      previousCount = count;
    };
    scanAndNotify();
    let timer;
    autoObserver = new MutationObserver((records) => {
      const pageChanged = records.some((record) =>
        [...record.addedNodes].some((node) =>
          node.nodeType === Node.TEXT_NODE ||
          (node.nodeType === Node.ELEMENT_NODE && !node.closest(`[data-sg-ui], [${MARK}]`) && node.tagName !== "STYLE")
        )
      );
      if (!pageChanged) return;
      clearTimeout(timer);
      timer = setTimeout(scanAndNotify, 900);
    });
    autoObserver.observe(document.body, { childList: true, subtree: true });
  }

  function splitList(value) {
    return String(value || "").split(/[,，\n]/).map((item) => item.trim()).filter(Boolean);
  }

  runAutoScan();
})();
