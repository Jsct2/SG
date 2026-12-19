// Shared season/episode controls for the page prompt and the toolbar popup.
(() => {
  function episodeLimit(show) {
    const seasonTotal = (show.seasons || []).reduce((sum, length) => sum + length, 0);
    return Math.max(seasonTotal, ...show.episodes.map(({ number }) => number), 0);
  }

  function fill(season, episode, show, confirmed = 0) {
    const limit = episodeLimit(show);
    const lengths = show.seasons?.length ? [...show.seasons] : [limit];
    const remaining = limit - lengths.reduce((sum, length) => sum + length, 0);
    if (remaining) lengths.push(remaining);
    const offsets = [0];
    for (const length of lengths) offsets.push(offsets.at(-1) + length);

    season.replaceChildren(new Option("尚未開始", "0"));
    for (const [index, length] of lengths.entries()) {
      if (length) season.add(new Option("第 " + (index + 1) + " 季", String(index + 1)));
    }

    function update(selected = 1) {
      const index = Number(season.value) - 1;
      episode.replaceChildren();
      episode.disabled = index < 0;
      if (index < 0) {
        episode.add(new Option("尚未開始", "0"));
        return;
      }
      for (let n = 1; n <= lengths[index]; n++) {
        episode.add(new Option("第 " + n + " 集", String(offsets[index] + n)));
      }
      episode.value = String(offsets[index] + selected);
    }

    const current = Math.min(confirmed, limit);
    const index = current ? offsets.findIndex((end) => end >= current) : 0;
    season.value = String(index);
    update(index ? current - offsets[index - 1] : 0);
    season.onchange = () => update();
  }

  globalThis.SGProgressControls = { fill, episodeLimit };
})();
