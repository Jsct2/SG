// Offline retrieval for indirect plot references. No phrase-to-label or sentence-to-episode table.
// The same implementation is used for evaluation and content scripts.
((root) => {
  const core = typeof module !== 'undefined' && module.exports ? require('../../extension/spoiler_core.js') : root.SpoilerCore;
  const own = (o,k) => Object.hasOwn(o,k) ? o[k] : undefined;
  const clamp = (v,lo,hi) => Math.max(lo, Math.min(hi,v));
  const sigmoid = x => 1 / (1 + Math.exp(-x));
  const extraStop = new Set(("still always never got get just didn don't would could should now anyone someone " +
    "much really think want even ever character episode watching watched movie series make makes made know knew " +
    "probably people kinda thing sure also can can't only that it's i'm he's she's that's they're i've next first " +
    "because going good great love like yes way look looks last time scene see seen thought every plot best one two " +
    "something nothing anything person part something ll re almost actually pretty need right better everything").split(' '));
  const BASE = Object.freeze({ strict:.32, balanced:.49, relaxed:.74 });
  const icons = new Map(Object.entries({
    '💀':'death','☠':'death','⚰':'death','🪦':'death','🩸':'blood','🔫':'shoot','🔪':'stab','⚔':'sword',
    '💣':'bomb','💥':'explosion','🔥':'fire','💍':'wedding','👑':'king','🐺':'wolf','🐲':'dragon',
    '🐉':'dragon','🦁':'lion','🐓':'chicken','🍗':'chicken','🥔':'potato','🚪':'door','📕':'book','📖':'book','📚':'book','🚽':'bathroom','⛓':'prison','💌':'letter','🧨':'bomb',
    '🛎':'bell','🔔':'bell','🧪':'poison','🧊':'ice','✉':'letter','🏹':'arrow','🐍':'snake'
  }));
  const irregular = {die:'death',killed:'kill',died:'death',dies:'death',dead:'death',dying:'death',shot:'shoot',
    found:'find',took:'take',gave:'give',taken:'take',brought:'bring',left:'leave',lost:'lose',came:'come',
    told:'tell',stole:'steal',stolen:'steal',hid:'hide',hidden:'hide',knew:'know',broke:'break',broken:'break',
    fell:'fall',fallen:'fall',chose:'choose',chosen:'choose',saw:'see',caught:'catch',went:'go',gone:'go'};
  function stem(w) {
    if (own(irregular,w)) w=irregular[w];
    if (w.length>4 && w.endsWith('ies')) return w.slice(0,-3)+'y';
    if (w.length>4 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) w=w.slice(0,-1);
    if (w.length>5 && /(?:ing|ed)$/.test(w)) w=w.replace(/(?:ing|ed)$/, '').replace(/([bdfgmnprt])\1$/,'$1');
    return w.length>4 ? w.replace(/e$/,'') : w;
  }
  function normalize(text) {
    const leet={'0':'o','1':'i','3':'e','4':'a','5':'s','7':'t'};
    return String(text || '').normalize('NFKC').toLowerCase().replace(/[\u200b-\u200f\ufeff]/g,'')
      .replace(/[’‘]/g,"'").replace(/\b(?=[a-z0-9]*[a-z])[a-z0-9]{3,}\b/g,w=>w.replace(/[013457]/g,d=>leet[d]))
      .replace(/\b(?:[a-z][.*_-]){2,}[a-z]\b/g,w=>w.replace(/[^a-z]/g,''));
  }
  function content(text) {
    return (text.match(/[a-z]+(?:'[a-z]+)?/g)||[]).map(t=>t.replace(/'s$/,''))
      .filter(w=>w.length>=2 && !core.STOP.has(w) && !extraStop.has(w));
  }
  function lastEpisode(show) {
    return Math.max(show.episodes.at(-1)?.number||0,(show.seasons||[]).reduce((a,b)=>a+b,0));
  }
  function build(show, id, model, options={}) {
    const aliases=core.aliasExpander(show.nicknames);
    const terms=new Map(), numbers=[], names=new Set(), symbolNames=new Map();
    let sentence=0;
    for(const [phrase,v] of Object.entries(show.nicknames||{})){
      for(const k of content(phrase)) if(!symbolNames.has(k) && phrase.split(' ').length<=3) symbolNames.set(k,v);
    }
    const fan = options.noFan ? {} : own(model.fans,id)||{};
    for (const v of Object.values(show.nicknames||{})) for(const w of content(v)) names.add(stem(w));
    const term=k=>{
      if (!terms.has(k)) terms.set(k,{post:[]});
      return terms.get(k);
    };
    const episodes=show.episodes;
    for(const ep of episodes) {
      const i=numbers.push(ep.number)-1, counts=new Map();
      const episodeTerm=k=>{
        if (!counts.has(k)) counts.set(k,{i,tf:0,fan:0,lines:[]});
        return counts.get(k);
      };
      // Use both sources, but do not expand an alias inside the source into a future identity.
      for(const line of core.splitSentences(core.episodeText(ep),6)) {
        const sid=sentence++;
        for(const w of new Set(content(normalize(line)).map(stem))) {
          const c=episodeTerm(w);
          c.tf++;
          if (c.lines.length<64) c.lines.push(sid);
        }
      }
      // Episode titles are often quoted verbatim. Ignore translation notes.
      for (const w of content(normalize((ep.title||'').split(/Transliteration|Original title/i)[0]))) {
        const c=episodeTerm(stem(w)); c.title=true;
      }
      for(const [w,s] of Object.entries(fan[ep.number]||{})){
        if(!content(w).length) continue;
        const c=episodeTerm(stem(w));
        c.fan=Math.max(c.fan,s);
      }
      for(const [k,c] of counts){
        term(k).post.push(c);
      }
    }
    for(const t of terms.values()) {
      t.idf=.48+Math.log((numbers.length+1)/(t.post.length+.65));
      for(const c of t.post) c.weight=(c.tf>0 ? .88+.4*c.tf/(c.tf+2) : 0)+1.42*c.fan+(c.title?1.55:0);
    }
    const coverage=Object.keys(fan).length/Math.max(episodes.length,1);
    return {id,terms,aliases,numbers,names,symbolNames,coverage,model,options,last:lastEpisode(show)};
  }

  // Rank all episodes ONCE, before considering progress. Moving an episode from future to past
  // cannot invent a better future match. Leave the episode number blank on weak evidence.
  function retrieve(text,index) {
    const {terms,numbers,symbolNames,aliases,names,options,model}=index;
    const features = numbers.map(()=>Array(11).fill(0)), peaks=new Float64Array(numbers.length);
    const hits=new Uint16Array(numbers.length), lineSum=new Map(), query=new Map();
    let namesHit=0, known=0;
    function add(w,weight) {
      const k=stem(w);
      if(terms.has(k)) query.set(k,Math.max(weight,query.get(k)||0));
    }
    const expanded = options.noAlias ? text : aliases(text);
    for (const w of content(expanded)) add(w,1);
    const symbols = [];
    if (!options.noAlias) for (const c of text) if(icons.has(c)) {
      const label=icons.get(c);
      symbols.push(label);
      for(const w of content(aliases(label)+' '+(symbolNames.get(label)||''))) add(w,.75);
    }
    const direct=new Set(query.keys());
    if (!options.noSemantic) for(const w of new Set(content(text))) {
      for (const u of own(model.neighbors,w)||[]) if(!extraStop.has(u)) add(u,.27);
    }
    for(const [k,weight] of query){
      const t=terms.get(k), v=t.idf*weight;
      if(direct.has(k)){
        known++;
        if (names.has(k)) namesHit++;
      }
      for(const p of t.post) {
        const a=features[p.i];
        a[0]+=v*(p.tf ? 1 : 0);
        a[1]+=v*Math.min(2,Math.log1p(p.tf));
        a[2]+=v*p.fan;
        a[3]+=weight*p.fan;
        a[4]+=p.title ? v : 0;
        a[5]=Math.max(a[5],weight*p.fan);
        a[6]+=p.tf && p.fan ? v*p.fan:0;
        a[7]+=v*(p.tf>0 && direct.has(k) ? 1:0);
        a[8]+=v*p.weight;
        if (direct.has(k)) hits[p.i]++;
        if (!options.noScene) for(const sid of p.lines) {
          const sum=(lineSum.get(sid)||0)+v;
          lineSum.set(sid,sum);
          peaks[p.i]=Math.max(peaks[p.i],sum);
        }
      }
    }
    const topic = new Set(), anchors=new Set();
    // Event-specific collocations resolve cases where a name occurs throughout the series.
    // Use aggregate co-mentions only with a distinct anchor, never a lone skull or reaction.
    if(!options.noEvents && !options.noFan && !options.features && model.events){
      const raw = new Set([...content(expanded),...symbols]);
      if(/\b(?:rest in peace|passed away|didn't make it|won't be back|no more|going to miss)\b/.test(text)) raw.add('death');
      for(const [k,words] of Object.entries(model.events.terms)) if(words.some(x=>raw.has(x))) topic.add(k);
      for(const w of raw) if(!Object.values(model.events.terms).some(ws=>ws.includes(w))) anchors.add(w);
      for(const label of symbols) for(const w of content(symbolNames.get(label)||'')) anchors.add(w);
    }
    const ranked=Array.from(numbers,(ep,i)=>{
      const a=features[i];
      a[9]=peaks[i];
      a[10]=hits[i];
      const w = options.noRank ? null : model.rank;
      // If fan data covers only part of a show, the learned ranker systematically
      // favors covered episodes. Back off to the scene and title score.
      const mix=w ? .8*clamp((index.coverage-.5)*2,0,1):0;
      const base=a[8]+1.45*a[9];
      const s=mix ? mix*a.reduce((total,v,j)=>total+v*w[j],0)+(1-mix)*base : base;
      let co=0;
      for(const k of topic){
        const words=model.events.spikes[index.id]?.[k]?.[ep];
        if(!words) continue;
        for(const w of anchors) co=Math.max(co,own(words,w)||0);
      }
      const boost = Math.max(0,co-.3) * (namesHit ? 10 : 3) / Math.max(1, known/5);
      return {ep,s:s+boost,hits:hits[i],co,...(options.features?{x:a}:{})};
    }).sort((a,b)=>b.s-a.s || a.ep-b.ep);
    const first=ranked[0]||{s:0,ep:0,hits:0};
    const gap=(first.s-(ranked[1]?.s||0))/(first.s+1.5);
    const mass=clamp((first.s-1.3)/6,0,1);
    return {ranked,first,gap,known,namesHit,mass,alias:expanded!==text,iconCount:new Set(symbols).size};
  }
  function discourse(t) {
    // Distinguish uncertainty about an event from a retrospective reaction or a euphemistic outcome.
    const guess=/\b(?:what if|hope|hopefully|maybe|what would|what about|may be|hasn't|yet|perhaps|possibly|might|could be|could it|probably|i wonder|wondering|theor(?:y|ies)|speculat\w*|rumou?rs?|prediction|predict|please no|no spoilers?|bet that|imagine if|scared that|i wish|will (?:he|she|they|we)|do you think|does anyone know|is it possible)\b/.test(t) || /^(?:is|are|will|would|does|do|could|can)\b[^.!]*\?/.test(t);
    const review=/\b(?:looks? (?:tasty|delicious)|looked (?:tasty|delicious)|acting|actor|actors|animation quality|design|funny|fan art|funniest|joke|memorable|sound effects?|lighting|costume|rewatch|voice act\w*|ost|soundtrack|music|cinematography|animation|art style|artwork|camera work|pacing|directing|casting|screen time|cosplay|outfit|merch|fanart|favo[u]?rite|underrated|overrated|subtitles?|streaming|netflix|wallpaper|opening song|character design|beautiful|hilarious|funniest|good looking|looks? (?:great|cool|amazing)|love (?:this|the) (?:show|series|season|character))\b/.test(t);
    const hindsight=/\b(?:should(?:n't)? have|supposed to|would have|could have|if (?:only|he had|she had)|deserved|going to miss|no more|in hindsight|looking back|never (?:again|got to|made it|came back|returned)|too late|finally|ended up|turns? out|turned out|in the end|the last (?:time|thing|word|one)|one last|for the last time|that was it|all along|still (?:crying|hurts|hurting)|broke (?:my heart|me)|devastated|goodbye|farewell|won't be (?:back|seeing)|rip|rest in peace|doomed|poor \w+|survived|didn't (?:make|survive|come|live)|gone for good|didn't age well|aged (?:like|poorly)|won't ever|famous last words)\b/.test(t);
    const outcome=/\b(?:die|dies|died|dying|death|dead|murder(?:ed|s)?|kills?|killed|killer|assassinat\w*|behead\w*|decapitat\w*|poison(?:ed|s)?|sacrific\w+|betray\w*|revenge|reveals?|revealed|confess\w*|turns? out|actually (?:is|was|the)|realiz\w*|finds? out|found out|escape[ds]?|arrested|execut\w*|explode[sd]?|explosion|stabbed|shot|bomb(?:ed)?|blew up|blown (?:up|off)|lost (?:his|her|their)|funeral|grave|buried|resurrect\w*|alive all along|real identity|comes? back|came back|wakes? up|heart stopped|passed away|no longer with us|bit the dust|kicked the bucket)\b/.test(t);
    const consequence=/\b(?:and then|until|after|before|because|instead|without|never|was|were|had|got|kept|lost|took|went|left|gave|came|saw|became|made|fell|[a-z]{3,}ed)\b/.test(t);
    const icon=/[💀☠⚰🪦🔪🔫🩸💣💥⚔]/u.test(t);
    const emotion=/[😢😭💔🥺😨😰😬🫡]/u.test(t);
    return {guess,review,hindsight,outcome,consequence,icon,emotion};
  }
  function intent(text,model) {
    const tokens=text.match(/[a-z]+/g)||[];
    let sum=0,known=0;
    for(const w of tokens) {
      const v=own(model.intent.weights,w);
      if(v!==undefined) { sum+=v; known++; }
    }
    return {logit:model.intent.bias+sum/Math.sqrt(Math.max(1,tokens.length)),known};
  }
  function score(input,index,tau,model,options={}) {
    const t=normalize(input), d=discourse(t);
    const threshold=own(BASE,options.sensitivity)??BASE.balanced;
    const skip=reason=>({p:0, flag:false, episode:0, reason});
    if (!t.trim()) return skip('empty');
    if(index && tau>=index.last) return skip('finished');
    const lang=intent(t,model);
    if(!index) {
      if(!lang.known || d.guess || !d.outcome || (t.match(/[a-z]+/g)||[]).length<2) return skip('unknown');
      const p=sigmoid(.65*lang.logit+.4-1.1*d.review);
      return {p,flag:p>threshold,episode:0,reason:'language'};
    }
    const r=retrieve(t,index);
    if(!r.known && !(d.outcome && lang.known)) return skip('no-evidence');
    const {first,mass,gap,ranked}=r;
    const future=ranked.find(h=>h.ep>tau), past=ranked.find(h=>h.ep<=tau);
    const diff=((future?.s||0)-(past?.s||0))/(first.s+1);
    const enough=r.known>=2 || r.namesHit>0 || r.alias;
    const grounded=first.hits>=2 || (first.hits && first.s>2);
    const symbols=r.iconCount>=2 && first.hits>=2 && (gap>.06 || r.namesHit>0);
    const retrospective=d.hindsight || d.emotion || d.icon || symbols;
    const evocative = r.namesHit>0 && (d.emotion || d.icon || d.hindsight);
    if ((!/[a-z]/.test(t) && r.known<2) || /^(?:rip|omg|lol|lmao|wtf|wow|yes|no)[!?. ]*$/.test(t)) return skip('no-anchor');
    const hint=options.noDiscourse?0:
        ((symbols && !d.icon ? 1.65 : 0)+(evocative ? .34 : 0)+1.08*d.hindsight+1.05*d.emotion+1.7*d.icon+1.27*d.outcome+.65*d.consequence)
        * (enough || d.outcome ? 1:.5) -2.0*d.guess-1.38*d.review;
    // Make a confident match to an already-viewed scene expensive. Do not let one
    // ambiguous person or prop automatically imply a future event.
    const seenStrength = Math.min(1, first.hits/4) * mass;
    const pastPenalty = (diff<0 ? 1:0)*seenStrength*(.18+Math.min(5.6,5.8*(-diff)+5.2*gap)+1.22*clamp((first.hits-4)/3,0,1)*Math.min(1, gap/.08));
    const when=options.noTime ? 0 : 1.35*Math.max(0,diff)*mass-pastPenalty;
    const plot=options.noIntent ? 0 : clamp(.67*lang.logit, symbols ? -.3 : -1.65,1.7);
    const descriptive = !d.outcome && !retrospective && !d.consequence;
    const incidental=(r.known<=1 && !retrospective && !d.outcome);
    const z=-1.47+plot+hint+when+.4*grounded+.32*mass+.14*Math.min(3,r.known)
      - (descriptive && !options.noDiscourse ? .52 : 0) - (incidental ? 1.6 : 0);
    // A short string of symbols is often repeated in the following episode recap.
    // Once its best supporting scene was seen, do not promote the recap as a new reveal.
    const p=sigmoid(z - (symbols && !options.noTime && first.ep<=tau ? 1.3 : 0));
    const episode=diff>0 && first.hits>=2 && gap>.11 && first.s>=7 ? first.ep:0;
    const reason=episode?'future':retrospective?'indirect':d.outcome?'outcome':'story';
    return {flag:p>threshold,p,episode,reason,...(options.debug?{d,r,plot,hint,when,lang}: {})};
  }
  const api={build,score,normalize,intent,discourse,retrieve,lastEpisode,BASE};
  if (typeof module !== 'undefined' && module.exports) module.exports=api;
  else root.ImplicitCore=api;
})(globalThis);
