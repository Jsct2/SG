// Emit one feature vector per candidate episode. No text is passed to the rank learner.
const path=require('node:path'), dir=path.join(__dirname,'../../extension');
const C=require(path.join(__dirname,'implicit_core.js')), shows=require(path.join(dir,'episode_catalog.json')).shows;
require(path.join(__dirname,'../../data/implicit-lab/implicit_model.js'));
const model=global.SG_IMPLICIT_MODEL;
const idx={};
for(const row of require('../../data/implicit-lab/train.json')){
  if (!row.y) continue;
  const i=idx[row.show]??=C.build(shows[row.show],row.show,model,{features:true,noRank:true});
  const result=C.retrieve(C.normalize(row.text),i);
  const match=result.ranked.find(h=>h.ep===row.tau+1);
  if(!match || !match.hits) continue;
  console.log(JSON.stringify([match.x,...result.ranked.filter(h=>h!==match).slice(0,10).map(h=>h.x)]));
}
