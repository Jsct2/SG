// Known-episode calibration uses only the four development shows.
const path=require('node:path'), dir=path.join(__dirname,'../../extension');
const C=require(path.join(__dirname,'implicit_core')), T=require(path.join(__dirname,'thread_core'));
const shows=require(path.join(dir,'episode_catalog.json')).shows;
require(path.join(__dirname,'../../data/implicit-lab/implicit_model'));
const model=global.SG_IMPLICIT_MODEL, idx={};
for(const row of require('../../data/implicit-lab/validation.json')) {
 const i=idx[row.show]??=C.build(shows[row.show],row.show,model);
 const r=C.score(row.text,i,row.tau,model,{debug:true});
 const x=r.r && r.r.known && T.features(r,row.tau+1);
 if(x) console.log(JSON.stringify({id:row.id,x,y:row.y}));
}
