// ProgressCore: which episode the scan protects from. Shared by the extension (progress_guard.js, popup.js)
// and the offline checks (tests/, research/).
//
// The scan masks plot after tau, the viewer's last watched episode. Overestimating tau shows spoilers;
// underestimating it only masks more. So the scan never assumes more progress than the viewer has told it:
//
//   protectionEpisode(show, state) =
//     state.confirmed                                    the episode set in the popup or the alert ("我看過第 X 集")
//     min(estimateProgress(...).safe, highest browsed)   no confirmed episode: cautious estimate, never above the
//                                                        highest episode page the viewer stayed on
//     0                                                  no evidence: protect the whole show
//
// Version 0.4.0 scanned with estimateProgress(...).safe alone. That estimate read a confirmed episode c as
// "watched at least c" and its prior puts most weight on the last episodes (it treats every show as airing now),
// so after confirming episode 7 of Breaking Bad the scan protected only episodes after 37.
//
// Works as a browser global (globalThis.ProgressCore) and as a CommonJS module in Node.
(function (root) {
  // Posterior over the last watched episode from a prior and the viewer's events; returns its median, its
  // 20th percentile ("safe") and a confidence in [0, 1]. Unchanged from 0.4.0: used for the popup's estimate
  // and, capped as above, when nothing is confirmed.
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
    const confirmed = Number(state?.confirmed) || 0;
    let total = 0;
    const events = (state?.events || []).slice(-40);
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
    let cumulative = 0, median = confirmed, safe = confirmed, medianSet = false, safeSet = false;
    for (let i = 0; i < possibilities.length; i++) {
      probabilities[i] /= total;
      cumulative += probabilities[i];
      if (!medianSet && cumulative >= 0.5) { median = possibilities[i]; medianSet = true; }
      if (!safeSet && cumulative >= 0.2) { safe = possibilities[i]; safeSet = true; }
    }
    const entropy = -probabilities.reduce((sum, p) => sum + (p ? p * Math.log(p) : 0), 0);
    const confidence = Math.max(0, Math.min(1, 1 - entropy / Math.log(probabilities.length)));
    return { median, safe, confidence };
  }

  const highestBrowsed = (state) => Math.max(0, ...(state?.events || []).filter((e) => e.kind === "browse").map((e) => Number(e.episode) || 0));

  // The episode the scan uses as tau, and why: "confirmed", "browsing" or "none".
  function protection(show, state) {
    const confirmed = Number(state?.confirmed) || 0;
    if (confirmed > 0) return { episode: confirmed, basis: "confirmed" };
    const browsed = highestBrowsed(state);
    if (!browsed || !show?.episodes?.length) return { episode: 0, basis: "none" };
    return { episode: Math.min(estimateProgress(show, state).safe, browsed), basis: "browsing" };
  }

  const protectionEpisode = (show, state) => protection(show, state).episode;

  // What the popup and the alert show as "估計看到第 X 集": the confirmed episode, or the posterior median
  // capped at the highest browsed episode.
  function displayEstimate(show, state) {
    const confirmed = Number(state?.confirmed) || 0;
    if (confirmed > 0) return confirmed;
    const browsed = highestBrowsed(state);
    return browsed && show?.episodes?.length ? Math.min(estimateProgress(show, state).median, browsed) : 0;
  }

  const api = { estimateProgress, protection, protectionEpisode, displayEstimate };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ProgressCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
