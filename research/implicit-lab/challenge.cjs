// A counterfactual stress test. Each episode has three inferences and two matched controls.
// These authored items are diagnostic, not a random sample or a human-labeled benchmark.
const path=require('node:path'),fs=require('node:fs'),dir=path.join(__dirname,'../../extension');
const C=require(path.join(__dirname,'implicit_core')),P=require(path.join(dir,'spoiler_core')),T=require(path.join(__dirname,'thread_core'));
const {shows}=require(path.join(dir,'episode_catalog.json'));
require(path.join(__dirname,'implicit_model'));require(path.join(dir,'spoiler_model'));require(path.join(__dirname,'thread_model'));
const M=global.SG_IMPLICIT_MODEL;
const summaries={},items=[],indexes={},prior={};
for(const [show,e,...texts] of require('./challenge.json')){
 const s=shows[show],i=indexes[show]??=C.build(s,show,M);
 const old=prior[show]??=P.buildIndex(s.episodes.map(ep=>({number:ep.number,text:P.episodeText(ep)})),{aliases:s.nicknames});
 if(!s.episodes.find(ep=>ep.number===e)||texts.length!==5)throw Error('Bad group: '+show);
 texts.forEach((text,n)=>{
   const item={show,episode:e,type:['hint','symbols','allusion','opinion','speculation'][n],spoiler:n<3};
   for(const mode of ['pr','new','thread','strict','threadStrict']){
     const a=summaries[mode]??={tp:0,fp:0,fn:0,tn:0,maskedAfter:0,cleared:0,byType:{}};
     const pageEpisode=mode.startsWith('thread')?e:0;
     const sensitivity=mode.toLowerCase().includes('strict')?'strict':'balanced';
     const flags=[e-1,e].map(tau=>mode==='pr'?text.length>=45&&P.spoilerScore(text,old,tau,global.SG_SPOILER_MODEL).flag:
       T.score(text,i,tau,M,{sensitivity,pageEpisode,weights:global.SG_THREAD_MODEL}).flag);
     item[mode]=flags;
     const [before,after]=flags;
     a[item.spoiler?(before?'tp':'fn'):(before?'fp':'tn')]++;
     if(item.spoiler&&after)a.maskedAfter++;
     if(item.spoiler&&before&&!after)a.cleared++;
     a.byType[item.type]=(a.byType[item.type]||0)+Number(before);
   }
   items.push(item);
 });
}
for(const a of Object.values(summaries))a.f1=+(2*a.tp/(2*a.tp+a.fp+a.fn)).toFixed(4);
console.log(summaries);
const assert=require('node:assert/strict');
assert.equal(items.length,50);
assert.deepEqual(summaries,require('./challenge_expected.json'));
console.log('50 matched test cases passed. This checks regression totals, not perfect predictions.');
