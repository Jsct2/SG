// Read-only command-line comparison. The extension never imports this module.
const C = require('./implicit_core');
const T = require('./thread_core');
const P = require('../../extension/spoiler_core');
const {shows} = require('../../extension/episode_catalog.json');
require('./implicit_model');
require('./thread_model');
require('../../extension/spoiler_model');

function compare(showId, watched, text, pageEpisode = 0) {
  if (!Object.hasOwn(shows, showId)) throw Error('Unknown show ID. Try: ' + Object.keys(shows).join(', '));
  const show = shows[showId];
  if (!Number.isInteger(watched) || watched < 0 || watched > C.lastEpisode(show)) {
    throw Error('Watched must be a whole number between 0 and ' + C.lastEpisode(show));
  }
  if (!Number.isInteger(pageEpisode) || pageEpisode < 0 ||
      (pageEpisode && !show.episodes.some(e=>e.number === pageEpisode))) {
    throw Error('No summary for that episode. Omit the discussion episode for a text-only comparison.');
  }
  if (typeof text !== 'string' || !text.trim()) throw Error('Provide one English comment.');
  const clean = text.trim();
  const idx = C.build(show, showId, global.SG_IMPLICIT_MODEL);
  const old = P.buildIndex(show.episodes.map(e=>({number:e.number, text:P.episodeText(e)})),
                           {aliases:show.nicknames});
  const score = (episode, sensitivity) => T.score(clean,idx,watched,global.SG_IMPLICIT_MODEL,{
    weights:global.SG_THREAD_MODEL, pageEpisode:episode, sensitivity
  });
  const skipped = clean.length < 45 || clean.length > 5000;
  const baseline = skipped ? {flag:false,reason:'length-filter'} :
    P.spoilerScore(clean, old, watched, global.SG_SPOILER_MODEL);
  const row = r=>({decision:r.flag?'mask':'show', reason:r.reason || '0.5 score', score:r.p?.toFixed(3) || '-'});
  const results = {main_balanced:row(baseline), lab_balanced:row(score(0,'balanced'))};
  if (pageEpisode) {
    results.lab_episode_balanced = row(score(pageEpisode,'balanced'));
    results.lab_episode_strict = row(score(pageEpisode,'strict'));
  }
  return results;
}
if(require.main === module) {
  const [showId='attack_on_titan',watched='65',text='🥔💀',episode='0'] = process.argv.slice(2);
  console.log({showId,watched:Number(watched),text,episode:Number(episode)});
  console.table(compare(showId,Number(watched),text,Number(episode)));
}
module.exports={compare};
