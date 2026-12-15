// Runs inside a Wikipedia tab: fetch season pages, build the episode index,
// evaluate against the existing progress-agnostic classifier (model.js).
async function runExperiment(fetchHtml, fetchModel) {
  const P = globalThis.ProgressLM;
  const episodes = [];
  for (let season = 1; season <= 5; season++) {
    const doc = new DOMParser().parseFromString(await fetchHtml(season), "text/html");
    let n = 0;
    for (const row of doc.querySelectorAll("table.wikiepisodetable tr.vevent")) {
      const text = row.nextElementSibling?.querySelector("td.description")?.textContent.trim() || "";
      if (!text) continue;
      n++;
      episodes.push({ id: `S${season}E${n}`, text: text.replace(/\[\d+\]/g, "") });
    }
  }
  const index = P.buildIndex(episodes);

  // Baseline: the repo's TF-IDF + logistic regression, identical scoring to content.js.
  const model = await fetchModel();
  const lookup = new Map(model.vocabulary.map((t, i) => [t, i]));
  const baseline = (text) => {
    const words = text.toLocaleLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) || [];
    const counts = new Map();
    for (const w of words) counts.set(w, (counts.get(w) || 0) + 1);
    for (let i = 0; i + 1 < words.length; i++) { const t = words[i] + " " + words[i + 1]; counts.set(t, (counts.get(t) || 0) + 1); }
    let norm = 0; const vec = [];
    for (const [t, c] of counts) { const i = lookup.get(t); if (i === undefined) continue; const v = c * model.idf[i]; vec.push([i, v]); norm += v * v; }
    if (!vec.length) return 0;
    norm = Math.sqrt(norm);
    let s = model.bias; for (const [i, v] of vec) s += model.weights[i] * v / norm;
    return 1 / (1 + Math.exp(-s));
  };

  const at = (id) => episodes.findIndex((e) => e.id === id);
  const lastOf = (season) => episodes.map((e) => e.id).filter((id) => id.startsWith(`S${season}E`)).map(at).pop();
  const taus = [lastOf(1), at("S2E7"), lastOf(2), lastOf(3), lastOf(4), at("S5E8")];
  const result = P.evaluate(episodes, index, taus, 2000, baseline);

  const examples = [
    "Walt is diagnosed with terminal lung cancer.",
    "Jane chokes on her vomit while Walt watches and does nothing.",
    "Hector's bell sets off a bomb that kills Gus.",
    "Hank realises that Walt is Heisenberg.",
    "Walt shoots Mike by the river.",
  ];
  const points = [-1, lastOf(1), lastOf(3), lastOf(4), episodes.length - 1];
  const table = examples.map((s) => ({
    sentence: s,
    baseline: +baseline(s).toFixed(2),
    byProgress: Object.fromEntries(points.map((t) => [index.ids[t] || "nothing", +P.spoil(s, index, P.splitModels(index, t), 2000).score.toFixed(3)])),
  }));
  return { episodes: episodes.length, words: index.total, eval: result, examples: table };
}

// Paste progress_lm.js and then this file into the DevTools console of any en.wikipedia.org page.
globalThis.__sgResult = await runExperiment(
  (s) => fetch(`/wiki/Breaking_Bad_season_${s}`).then((r) => r.text()),
  async () => {
    const raw = await fetch("https://raw.githubusercontent.com/Jsct2/SG/main/model.js").then((r) => r.text());
    return JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
  }
);
console.table(globalThis.__sgResult.eval.rows);
console.table(globalThis.__sgResult.examples.map((e) => ({ sentence: e.sentence, baseline: e.baseline, ...e.byProgress })));
