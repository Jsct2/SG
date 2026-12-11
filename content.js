(() => {
  if (window.__spoilerGuardReady) return;
  window.__spoilerGuardReady = true;

  const MARK = "data-spoilerguard";
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "BUTTON", "SVG", "PATH"]);

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "SG_SCAN") return;
    const count = scan(message.config);
    if (count) showAlert(count);
    sendResponse({ count });
  });

  function scan(config) {
    document.querySelectorAll(`[${MARK}]`).forEach((node) => {
      node.classList.remove("sg-spoiler");
      node.removeAttribute(MARK);
      node.removeAttribute("data-sg-work");
      node.removeAttribute("data-sg-reason");
      node.removeAttribute("title");
    });

    const aliases = config.aliases.map(normalize).filter(Boolean);
    const signals = config.signals.map(normalize).filter(Boolean);
    const model = globalThis.SG_MODEL;

    const candidates = new Set();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent || SKIP.has(parent.tagName) || parent.closest(`[${MARK}], script, style, noscript, textarea, input, button, [contenteditable="true"]`)) return NodeFilter.FILTER_REJECT;
        const text = normalize(node.nodeValue || "");
        if (!text || text.length > 5000) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    while (walker.nextNode()) {
      const element = walker.currentNode.parentElement;
      const block = element.closest("article, li, blockquote, [role='article'], [role='listitem'], p, .comment, .comment-body, .message, .review") || element;
      if (block !== document.body) candidates.add(block);
    }

    let count = 0;
    for (const node of candidates) {
      if (node.closest("header, nav, footer, aside")) continue;
      const text = normalize(node.innerText || node.textContent || "");
      if (text.length < 45 || text.length > 5000) continue;
      const foundAliases = aliases.filter((term) => containsTerm(text, term));
      const foundSignals = signals.filter((term) => containsTerm(text, term));
      const emojiHint = /[⚰️💀☠️😭🪦🔪]/u.test(node.innerText || "");
      const confidence = model ? predict(text, model) : 0;
      const ruleMatch = foundAliases.length > 0 && (foundSignals.length > 0 || emojiHint);
      if (ruleMatch || confidence >= (model?.threshold ?? 1)) {
        node.setAttribute(MARK, "true");
        node.setAttribute("data-sg-work", config.work);
        node.setAttribute("data-sg-reason", `角色線索：${foundAliases.slice(0, 3).join("、")}；劇情線索：${foundSignals.slice(0, 3).join("、") || "emoji"}`);
        node.setAttribute("data-sg-reason", ruleMatch
          ? "角色線索：" + foundAliases.slice(0, 3).join("、") + "；劇情線索：" + (foundSignals.slice(0, 3).join("、") || "emoji")
          : "留言模型判定可能劇透 (" + Math.round(confidence * 100) + "%)");
        node.classList.add("sg-spoiler");
        node.title = "SpoilerGuard：點擊以顯示可能的劇透";
        count++;
      }
    }
    return count;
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
    if (target) target.classList.toggle("sg-revealed");
  });

  const style = document.createElement("style");
  style.textContent = `
    [${MARK}].sg-spoiler:not(.sg-revealed) { position: relative !important; color: transparent !important; text-shadow: 0 0 9px rgba(20, 27, 23, .9) !important; background: #29342e !important; border-radius: 5px !important; cursor: pointer !important; user-select: none !important; }
    [${MARK}].sg-spoiler:not(.sg-revealed)::after { content: "可能的劇透 · 點擊顯示"; position: absolute; inset: 0; display: grid; place-items: center; color: white; text-shadow: none; font: 12px/1.2 sans-serif; white-space: nowrap; overflow: hidden; border-radius: inherit; }
    [${MARK}].sg-revealed { outline: 2px solid #739b82 !important; }
    [${MARK}].sg-revealed::before { content: "SpoilerGuard · " attr(data-sg-reason); display: block; color: #315c43; font: 11px/1.4 sans-serif; }
  `;
  document.documentElement.append(style);

  function showAlert(count) {
    let host = document.querySelector("#sg-spoiler-alert");
    if (host) {
      const label = host.shadowRoot.querySelector(".count");
      if (label) label.textContent = count + " 則留言可能含有劇透，已先遮住內容。";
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
    shadow.querySelector(".count").textContent = count + " 則留言可能含有劇透，已先遮住內容。";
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
    const observer = new MutationObserver((records) => {
      const pageChanged = records.some((record) =>
        [...record.addedNodes].some((node) =>
          node.nodeType === Node.TEXT_NODE ||
          (node.nodeType === Node.ELEMENT_NODE && !node.closest("[data-sg-ui]") && node.tagName !== "STYLE")
        )
      );
      if (!pageChanged) return;
      clearTimeout(timer);
      timer = setTimeout(scanAndNotify, 900);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  function splitList(value) {
    return String(value || "").split(/[,，\n]/).map((item) => item.trim()).filter(Boolean);
  }

  runAutoScan();
})();
