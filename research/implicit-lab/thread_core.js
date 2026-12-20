// Optional context for a page dedicated to ONE explicit episode. Infer relevance from
// the words, their retrieval support in this episode, and English discourse cues.
// A thread at episode E can also contain spoilers for E+1; never blanket-unmask the page.
((root)=>{
  const C=typeof module!=='undefined' && module.exports?require('./implicit_core'):root.ImplicitCore;
  function features(r,episode) {
    const match=r.r.ranked.find(x=>x.ep===episode);
    if(!match) return null;
    const {first,known,gap,namesHit}=r.r;
    const d=r.d;
    return [
      Math.max(-4,Math.min(4,r.lang.logit)),Math.log1p(known),Math.min(3,namesHit),
      Math.log1p(match.hits), Math.log1p(match.s),match.s/(1+first.s),
      match.s>0 && first.ep===episode ? gap : 0,
      match.hits/(known+1),+(d.outcome||d.icon),+d.review,+d.guess,+d.hindsight,+d.consequence,
    ];
  }
  function score(text,idx,tau,model,options={}) {
    const {pageEpisode:e,weights}=options;
    if(!idx || !e || !weights) return C.score(text,idx,tau,model,options);
    const r=C.score(text,idx,tau,model,{...options,debug:true});
    if(!r.r || !r.r.known) return r;
    const x=features(r,e);
    if(!x) return r;
    const prob=1/(1+Math.exp(-x.reduce((s,v,i)=>s+v*weights.beta[i],weights.bias)));
    const threshold=C.BASE[options.sensitivity]??C.BASE.balanced;
    const explicit=r.d.icon||r.d.outcome||r.d.hindsight;
    const contextual=Math.max(.78*prob+.22*r.p,(explicit ? .96:.78)*r.p);
    let p=contextual;
    if(e<=tau) {
      // Capping by the same monotone function prevents crossing the thread boundary
      // from raising the score. Only discount if there is no stronger future match.
      p=Math.min(contextual,r.episode ? r.p : r.p*(1-.74*prob));
    }
    const byPage=e>tau && !r.episode && prob>.68 && x[3]>0;
    return {p,flag:p>threshold,episode:byPage?e:r.episode,reason:byPage?'thread':r.reason};
  }
  const api={score,features};
  if(typeof module!=='undefined' && module.exports) module.exports=api;
  else root.ThreadCore=api;
})(globalThis);
