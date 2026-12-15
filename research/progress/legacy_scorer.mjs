// The episode scorer shipped in SpoilerGuard 0.2.0 (progress_guard.js, commit 38fae9c), kept as a baseline.
// Logic is unchanged except that one episode can be held out, for leave-one-episode-out evaluation.
// A held-out episode's word counts are removed but the past/future totals stay at full size, so the
// totals do not reveal which side the held-out episode was on.
//   score    = weighted mean log( P(w | future) / P(w | past) ), add-0.5 smoothing, no length correction
//   decision = score >= 0.12 and TF-IDF cosine to the closest future summary >= 0.055, text >= 6 content words
const STOP = new Set("the a an and or but if then than with from into onto about over under of to in on by for as is are was were be been being it this that these those i you we they he she them his her their our your my me do does did have has had not no so very just can could would should will may might must".split(" "));

const tokenize = (text) => String(text || "").toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [];

export function buildLegacy(episodes) {
  const docs = episodes.map((e) => {
    const tokens = tokenize(e.text).filter((w) => !STOP.has(w));
    const counts = new Map();
    for (const t of tokens) counts.set(t, (counts.get(t) || 0) + 1);
    return { episode: e.number, counts, total: tokens.length };
  });
  return { docs, cache: new Map() };
}

function partition(model, progress, exclude) {
  const key = progress + ":" + exclude;
  if (model.cache.has(key)) return model.cache.get(key);
  const docs = model.docs.filter((d) => d.episode !== exclude);
  const df = new Map();
  for (const d of docs) for (const t of d.counts.keys()) df.set(t, (df.get(t) || 0) + 1);
  const sum = (list) => {
    const m = new Map(); let total = 0;
    for (const d of list) { total += d.total; for (const [t, c] of d.counts) m.set(t, (m.get(t) || 0) + c); }
    return { m, total };
  };
  const futureDocs = docs.filter((d) => d.episode > progress);
  const past = sum(docs.filter((d) => d.episode <= progress)), future = sum(futureDocs);
  past.total = sum(model.docs.filter((d) => d.episode <= progress)).total;
  future.total = sum(model.docs.filter((d) => d.episode > progress)).total;
  const result = { docs, df, vocabularySize: Math.max(1, df.size), past, future, futureDocs };
  model.cache.set(key, result);
  return result;
}

// Returns { score, spoiler } or null when the shipped code would skip the text.
export function legacyScore(text, model, progress, exclude = -1) {
  const tokens = tokenize(text).filter((w) => !STOP.has(w));
  const p = partition(model, progress, exclude);
  if (!p.futureDocs.length || !tokens.length) return { score: 0, spoiler: false, short: tokens.length < 6 };
  const query = new Map();
  for (const t of tokens) query.set(t, (query.get(t) || 0) + 1);
  let logSum = 0, logWeight = 0;
  for (const [term, count] of query) {
    if (!p.df.has(term)) continue;
    const pastP = ((p.past.m.get(term) || 0) + 0.5) / (p.past.total + 0.5 * p.vocabularySize);
    const futureP = ((p.future.m.get(term) || 0) + 0.5) / (p.future.total + 0.5 * p.vocabularySize);
    const weight = Math.min(count, 3) * Math.log(1 + p.df.get(term));
    logSum += weight * Math.log(futureP / pastP);
    logWeight += weight;
  }
  const score = logWeight ? logSum / logWeight : 0;
  const n = p.docs.length;
  const idf = (t) => Math.log((1 + n) / (1 + (p.df.get(t) || 0))) + 1;
  const qNorm = Math.sqrt([...query].reduce((s, [t, c]) => s + (c * idf(t)) ** 2, 0));
  let best = 0;
  for (const d of p.futureDocs) {
    let dot = 0, dNorm = 0;
    for (const [t, c] of d.counts) { const v = c * idf(t); dNorm += v * v; if (query.has(t)) dot += query.get(t) * idf(t) * v; }
    const sim = qNorm && dNorm ? dot / (qNorm * Math.sqrt(dNorm)) : 0;
    if (sim > best) best = sim;
  }
  const short = tokens.length < 6;
  return { score, spoiler: !short && best >= 0.055 && score >= 0.12, short };
}
