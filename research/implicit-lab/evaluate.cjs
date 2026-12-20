// Real page decision comparison for one paragraph per comment, known show, manual progress.
// No Spider/Reddit API. Run prepare.py --download --data-only first to include external tests.
const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const repo=path.resolve(__dirname,'../..'), dir=path.join(repo,'extension'), data=path.join(repo,'data/implicit-lab');
const C=require(path.join(__dirname,'implicit_core')), P=require(path.join(dir,'spoiler_core'));
require(path.join(__dirname,'implicit_model'));require(path.join(dir,'spoiler_model'));
const T=require(path.join(__dirname,'thread_core'));
require(path.join(__dirname,'thread_model'));
const M=global.SG_IMPLICIT_MODEL, V=global.SG_SPOILER_MODEL, shows=require(path.join(dir,'episode_catalog.json')).shows;
const read=name=>JSON.parse(fs.readFileSync(path.join(data,name+'.json'),'utf8'));
for (const [file,sha] of Object.entries(require('./inputs.json'))) {
 const bytes=fs.readFileSync(path.join(repo,file),'utf8').replaceAll('\r\n','\n');
 if(crypto.createHash('sha256').update(bytes).digest('hex')!==sha)console.warn('Different from the a827a1c benchmark:',file);
}
const full=process.argv.includes('--full'), ablate=process.argv.includes('--ablate');
const sets=['synthetic','rq160','review','review2','review3'];
if(full)sets.push('validation','held');
if(!fs.existsSync(path.join(data,'review3.json')))throw Error('First run python research/implicit-lab/prepare.py --download --data-only');
const outputs={},details={},pooled=[],afterPool=[];
const fixed=v=>Number.isFinite(v)?+v.toFixed(4):null;
function metrics(rows,k) {
 const pos=[],neg=[];let tp=0,fp=0;
 for (const r of rows) {
   const {p,flag}=r[k];
   if(r.y) {pos.push(p); tp+=+flag;} else {neg.push(p); fp+=+flag;}
 }
 return {tp,fp,fn:pos.length-tp,tn:neg.length-fp,precision:fixed(tp/(tp+fp)),recall:fixed(tp/pos.length),
  fpr:fixed(fp/neg.length),f1:fixed(2*tp/(tp+fp+pos.length)),auc:fixed(P.auc(pos,neg))};
}
// Paired bootstrap with the episode thread as cluster, conditional on the sampled shows.
function interval(rows) {
 const groups=new Map();
 for(const r of rows) {
   const key=r.show+'-'+r.tau;
   if(!groups.has(key))groups.set(key,[]);
   groups.get(key).push(r);
 }
 const blocks=[...groups.values()]; let seed=12020;
 const rand=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/2**32);
 const vals=[];
 for(let i=0;i<2000;i++){
   let tp=0,fp=0,old=0,op=0,n=0;
   for(let j=0;j<blocks.length;j++) for(const r of blocks[Math.floor(rand()*blocks.length)]) {
     if(r.y) {n++;tp+=+r.new.flag;old+=+r.pr.flag;}
     else {fp+=+r.new.flag;op+=+r.pr.flag;}
   }
   if(n) vals.push(2*tp/(tp+fp+n)-2*old/(old+op+n));
 }
 vals.sort((a,b)=>a-b);
 return {clusters:blocks.length,deltaF1_95:[.025,.975].map(q=>fixed(vals[Math.floor(q*vals.length)]))};
}
function log(name,rows) {
 const m=Object.fromEntries(Object.keys(rows[0]).filter(k=>typeof rows[0][k]==='object').map(k=>[k,metrics(rows,k)]));
 outputs[name]={n:rows.length,...m,...interval(rows)};
 if(m.thread) outputs[name].thread_deltaF1_95=interval(rows.map(r=>({...r,new:r.thread}))).deltaF1_95;
 console.log(name,rows.length,'main F1',m.pr.f1,'lab F1',m.new.f1,'with episode',m.thread?.f1 ?? '-');
}
const prior={},cache={};
function index(id,mode) {
 return cache[id+':'+mode]??=C.build(shows[id],id,M,{[mode]:true});
}
function one(row,mode='default'){
 const {show:id,tau,text,y,kind}=row, show=shows[id];
 const old=prior[id]??=P.buildIndex(show.episodes.map(e=>({number:e.number,text:P.episodeText(e)})),{aliases:show.nicknames});
 const prev=P.spoilerScore(text,old,tau,V);
 const B=index(id,'base');
 const score=C.score(text,B,tau,M);
 const filtered=text.trim().length<45 || text.trim().length>5000;
 const r={id:row.id,show:id,tau,y,kind,short:text.trim().length<45,pr:filtered?{p:0,flag:false}:prev,prCore:prev,new:score};
 if(mode!=='synthetic') {
   r.thread=T.score(text,B,tau,M,{pageEpisode:row.pageEpisode??row.tau+1,weights:global.SG_THREAD_MODEL});
 }
 for(const preset of ['strict','relaxed']) {
    r['pr_'+preset]={p:r.pr.p,flag:!filtered && prev.p>V.presets[preset]};
    r[preset]={p:score.p,flag:score.p>C.BASE[preset]};
    if(r.thread)r['thread_'+preset]={p:r.thread.p,flag:r.thread.p>C.BASE[preset]};
 }
 if(ablate && mode!=='held'){
    for(const k of ['noIntent','noTime','noDiscourse','noFan','noEvents','noSemantic','noAlias','noRank']){
      const i=['noFan','noEvents','noSemantic','noAlias','noRank'].includes(k)?index(id,k):B;
      r[k]=C.score(text,i,tau,M,{[k]:true});
    }
 }
 return r;
}
function recordPairs(name,before,after) {
   const paired={};
   for(const mode of ['pr','prCore','new','thread']){
     const seen=after.filter(x=>x[mode].flag).length;
     paired[mode]={n:before.length,maskedAfter:seen,clearedCorrectly:before.filter((b,i)=>b[mode].flag&&!after[i][mode].flag).length,
      increased:before.filter((b,i)=>b[mode].p+1e-9<after[i][mode].p).length};
   }
   outputs[name].paired=paired;
}
for(const name of sets) {
 const rows=read(name).filter(x=>x.kind!=='uncertain'), start=performance.now();
 const results=rows.map(r=>one(r,name));
 log(name,results);
 if(['review','review2','review3','rq160'].includes(name))log(name+'-implicit',results.filter(x=>!x.y||x.kind.startsWith('implicit')));
 if(['review','review2','review3','rq160','held','validation'].includes(name)){
   const before=results.filter(r=>r.y),after=rows.filter(r=>r.y).map(r=>one({...r,tau:r.tau+1,pageEpisode:r.tau+1,y:0},'held'));
   recordPairs(name,before,after);
   if(name.startsWith('review')){
     pooled.push(...results.filter(r=>!r.y || r.kind==='implicit'));
     afterPool.push(...after.filter(r=>r.kind==='implicit'));
   }
 }
 if(name==='review2')log('first-two-implicit',pooled);
 if(name==='validation')log('calibration-holdout',results.filter(r=>r.id.startsWith('test-')));
 if(name==='held')for(const id of new Set(rows.map(r=>r.show)))log('held-'+id,results.filter(x=>x.show===id));
 if(name==='synthetic'||name.startsWith('review')||name==='rq160')details[name]=results.map(r=>({id:r.id,show:r.show,tau:r.tau,label:r.y,kind:r.kind,pr:r.pr.flag,masked:r.new.flag,thread:r.thread?.flag,score:fixed(r.new.p),reason:r.new.reason,estimate:r.new.episode}));
 console.log('elapsed ms',Math.round(performance.now()-start));
}
{
 log('pooled-implicit',pooled);
 log('short-implicit',pooled.filter(r=>r.short));
 log('long-implicit',pooled.filter(r=>!r.short));
 recordPairs('pooled-implicit',pooled.filter(r=>r.y),afterPool);
 for(const id of new Set(pooled.map(r=>r.show))) log('pooled-'+id,pooled.filter(r=>r.show===id));
}
const combined=outputs['pooled-implicit'];
console.log('Implicit spoilers vs safe comments, all three batches');
console.table(Object.fromEntries(['pr','pr_strict','prCore','new','thread','thread_strict'].map(k=>[k,combined[k]])));
if(process.argv.includes('--save')){
 fs.writeFileSync(path.join(data,'metrics.json'),JSON.stringify(outputs,null,2)+'\n');
 fs.writeFileSync(path.join(data,'predictions.json'),JSON.stringify(details,null,2)+'\n');
}
if(process.argv.includes('--verify')){
 const expected=require('./results.json');
 for(const [name,group] of Object.entries(expected)){
    for(const [key,stats] of Object.entries(group)){
      require('node:assert/strict').deepEqual(outputs[name][key],stats,name+' / '+key);
    }
 }
 console.log('Verified all metrics in results.json');
}
