(async () => {
"use strict";
if (window.WordBot?.destroy) window.WordBot.destroy();

const VERSION="8.8 beta · diamond research lab v1";
const CFG={opening:"salet",adaptiveStrategyEnabled:true,adaptiveOpeningEnabled:true,strategyMemoryEnabled:true,historicalPriorEnabled:false,rankingMode:"adaptive",candidateOnlyAt:0,lateCandidateOnlyAt:0,lateGameFromRow:4,entropyWeight:100,expectedWeight:0.45,worstWeight:0.25,candidateBonus:0.15,searchDepth:Infinity,searchTimeMs:5000,searchRootTopK:18,exactCandidateLimit:8,beamLookaheadEnabled:true,beamCandidateLimit:40,beamRootTopK:16,beamEntropyRoots:13,beamCoverageRoots:3,beamSearchTimeMs:850,beamBudgetByCandidates:true,beamDeepCandidateLimit:12,beamDeepRootTopK:12,feedbackCacheRows:384,workerCount:2,strategy:"balanced",averageWeight:0.7,worstWeighting:0.3,openingBookEnabled:true,typingMode:"verified-raf",framesPerKey:2,waitMs:20000,keyTimeoutMs:1200,keyRetries:3};
const URLS={
 guesses:"https://gist.githubusercontent.com/dracos/dd0668f281e685bad51479e5acaadb93/raw/valid-wordle-words.txt",
 book:"https://raw.githubusercontent.com/oddossososo/wordle-bot/main/wordle-answer-book.json",
 current:"https://raw.githubusercontent.com/eithan/wordlelist/main/current.txt",
 prior:"https://raw.githubusercontent.com/eithan/wordlelist/main/prior.txt",
 meta:"https://raw.githubusercontent.com/eithan/wordlelist/main/meta.json",
 dated:"https://raw.githubusercontent.com/SaltSaladd/WordleArchive/master/wordle_words.json",
 history:"https://raw.githubusercontent.com/oddossososo/wordle-bot/main/wordle-historical-answers.json"
};
const SITE=(()=>{const host=location.hostname.toLowerCase(),m=location.pathname.match(/\/(\d{4})\/(\d{2})\/(\d{2})(?:\/|$)/);return host==="www.nytimes.com"||host.endsWith(".nytimes.com")?{id:"nyt",label:"NYT Wordle",mode:"nyt"}:host==="wordle.linkaiwu.com"?{id:"linkaiwu-archive",label:"Linkaiwu Wordle Archive",mode:"adaptive",date:m?m.slice(1).join("-"):null}:host==="mywordle.strivemath.com"?{id:"strivemath",label:"StriveMath MyWordle",mode:"adaptive",date:null}:{id:"generic",label:"Generic Wordle",mode:"adaptive",date:null};})();
const P=[1,3,9,27,81],sleep=ms=>new Promise(r=>setTimeout(r,ms)),raf=()=>new Promise(r=>requestAnimationFrame(r));
const MEMORY_KEY="wordbot-diamond-experimental-memory-v1";
let strategyMemory=(()=>{try{const x=JSON.parse(localStorage.getItem(MEMORY_KEY)||"{}");return x&&typeof x==="object"?x:{ };}catch{return {};}})();
function saveStrategyMemory(){try{localStorage.setItem(MEMORY_KEY,JSON.stringify(strategyMemory));return true;}catch{return false;}}
function strategyProfile(candidateCount,turnsLeft){
 if(candidateCount<=5||turnsLeft<=2)return {phase:"endgame",entropyWeight:42,expectedWeight:1.15,worstWeight:0.8,averageWeight:0.55,worstWeighting:0.45};
 if(candidateCount<=40)return {phase:"midgame",entropyWeight:70,expectedWeight:0.75,worstWeight:0.45,averageWeight:0.7,worstWeighting:0.3};
 return {phase:"opening",entropyWeight:CFG.entropyWeight,expectedWeight:CFG.expectedWeight,worstWeight:CFG.worstWeight,averageWeight:CFG.averageWeight,worstWeighting:CFG.worstWeighting};
}
let destroyed=false,busy=false,hardMode=false,history=[],candidates=[],eliminatedMask=0;
let observer=null,scanTimer=0,workers=[],workerURL=null,jobId=0,lastSignature="",rankings=[],nextGuess=null,nextForSignature="",decisionLog=[];
const pending=new Map();

async function loadList(url){
 const r=await fetch(url,{cache:"no-cache"});
 if(!r.ok)throw Error("Dictionary HTTP "+r.status);
 return [...new Set((await r.text()).toLowerCase().match(/\b[a-z]{5}\b/g)||[])];
}
async function loadAnswerBook(){
 const fetchText=async url=>{const r=await fetch(url,{cache:"no-cache"});if(!r.ok)throw Error("Answer-book HTTP "+r.status+" at "+url);return r.text();};
 const [bookText,currentText,priorText,metaText,datedText,historicalText]=await Promise.all([URLS.book,URLS.current,URLS.prior,URLS.meta,URLS.dated,URLS.history].map(fetchText));
 const book=JSON.parse(bookText),meta=JSON.parse(metaText),dated=JSON.parse(datedText),historical=JSON.parse(historicalText),scheduled=[];
 const words=new Set((book.past||[]).filter(w=>/^[A-Z]{5}$/i.test(w)).map(w=>w.toLowerCase()));
 for(const text of [currentText,priorText])for(const w of text.toLowerCase().match(/\b[a-z]{5}\b/g)||[])words.add(w);
 for(const [date,word] of Object.entries(dated)){if(date>=meta.wordle_date&&/^[A-Z]{5}$/i.test(word)){words.add(word.toLowerCase());scheduled.push({date,word:word.toLowerCase()});}}
 const historicalWords=[...new Set((historical.words||[]).filter(w=>/^[a-z]{5}$/i.test(w)).map(w=>w.toLowerCase()))];
 // Historical solutions are valid future answers now that NYT recycles old words.
 // Merge them into the active answer pool; keep the historical set for provenance/metrics.
 for(const word of historicalWords)words.add(word);
 const originalWords=[...new Set((book.past||[]).filter(w=>/^[a-z]{5}$/i.test(w)).map(w=>w.toLowerCase()))];
 const originalSet=new Set(originalWords);
 const historyRecords=Object.entries(dated).filter(([date,word])=>date<meta.wordle_date&&/^[a-z]{5}$/i.test(word)).sort((a,b)=>a[0].localeCompare(b[0])).map(([date,word])=>({date,word:word.toLowerCase()}));
 const seen=new Set(),recentGroups={original:0,reused:0,outside:0},recent=historyRecords.slice(-180);
 for(const item of historyRecords){const group=!originalSet.has(item.word)?"outside":seen.has(item.word)?"reused":"original";item.group=group;seen.add(item.word);}
 for(const item of recent)recentGroups[item.group]++;
 const alpha=0.5,total=recent.length+3*alpha;
 const groupShares={original:(recentGroups.original+alpha)/total,reused:(recentGroups.reused+alpha)/total,outside:(recentGroups.outside+alpha)/total};
 const usedHistoryWords=[...seen,...historicalWords];
 return {words:[...words],date:meta.wordle_date,scheduled,historicalWords,historicalCount:historicalWords.length,originalWords,historyRecords,groupShares,recentGroups,historyWindow:recent.length,usedHistoryWords};
}
const [guessWords,answerBook]=await Promise.all([loadList(URLS.guesses),loadAnswerBook()]);
const answerWords=answerBook.words;
const answerSet=new Set(answerWords);
const historicalSet=new Set(answerBook.historicalWords||[]);
const originalSet=new Set(answerBook.originalWords||[]);
const usedHistorySet=new Set(answerBook.usedHistoryWords||[]);
const priorGroupCounts={original:0,reused:0,outside:0};
for(const word of answerWords){const group=!originalSet.has(word)?"outside":usedHistorySet.has(word)?"reused":"original";priorGroupCounts[group]++;}
// Keep group counts restricted to the active answer pool; guess-only words are not answer priors.
function groupForWord(word){return !originalSet.has(word)?"outside":usedHistorySet.has(word)?"reused":"original";}
function record(word){
 const chars=new Uint8Array(5);let mask=0;
 for(let i=0;i<5;i++){chars[i]=word.charCodeAt(i)-97;mask|=1<<chars[i];}
 const positions=new Uint8Array(26);for(let i=0;i<5;i++)positions[chars[i]]|=1<<i;
 const priorGroup=groupForWord(word),share=answerBook.groupShares[priorGroup]||0,count=priorGroupCounts[priorGroup]||1;
 return {word,chars,mask,positions,answer:answerSet.has(word),historical:historicalSet.has(word),priorGroup,prior:share/count};
}
const dictionary=guessWords.map(record),answers=answerWords.map(record);
// Every known answer must also be available as a legal guess, even if an older
// accepted-guess dictionary omitted it. Keep the original dictionary for reference.
const guessDictionary=[...new Map(dictionary.concat(answers).map(x=>[x.word,x])).values()];
const byWord=new Map(guessDictionary.map(x=>[x.word,x]));
if(CFG.adaptiveOpeningEnabled&&typeof strategyMemory.bestOpening==="string"&&byWord.has(strategyMemory.bestOpening))CFG.opening=strategyMemory.bestOpening;
if(!Array.isArray(strategyMemory.openingResults))strategyMemory.openingResults=[];
if(!Array.isArray(strategyMemory.decisions))strategyMemory.decisions=[];
if(!byWord.has(CFG.opening))throw Error("SALET is missing from the valid guess list.");

function rawScoreCode(g,a){
 // Three 27-bit lanes hold all 26 letter counts without allocations or JS shift overflow.
 let c0=0,c1=0,c2=0,code=0;
 for(let i=0;i<5;i++){const x=g.chars[i],y=a.chars[i];if(x===y)code+=2*P[i];else if(y<9)c0+=1<<(y*3);else if(y<18)c1+=1<<((y-9)*3);else c2+=1<<((y-18)*3);}
 for(let i=0;i<5;i++){if(g.chars[i]===a.chars[i])continue;const x=g.chars[i],lane=x<9?0:x<18?1:2,shift=(x-(lane===0?0:lane===1?9:18))*3,v=lane===0?c0:lane===1?c1:c2;if(((v>>>shift)&7)!==0){code+=P[i];if(lane===0)c0-=1<<shift;else if(lane===1)c1-=1<<shift;else c2-=1<<shift;}}
 return code;
}
const answerIndexByWord=new Map(answerWords.map((word,i)=>[word,i]));
const feedbackCache=new Map();
function scoreCode(g,a){
 const ai=answerIndexByWord.get(a.word);
 if(ai===undefined)return rawScoreCode(g,a);
 let row=feedbackCache.get(g.word);
 if(!row){
  row=new Uint8Array(answers.length);
  for(let i=0;i<answers.length;i++)row[i]=rawScoreCode(g,answers[i]);
  feedbackCache.set(g.word,row);
  if(feedbackCache.size>CFG.feedbackCacheRows)feedbackCache.delete(feedbackCache.keys().next().value);
 }
 return row[ai];
}
function decode(code){let s="";for(let i=0;i<5;i++){const d=code%3;code=Math.floor(code/3);s+=d===2?"G":d===1?"Y":"B";}return s;}
function encode(s){let n=0;for(let i=0;i<5;i++)n+=(s[i]==="G"?2:s[i]==="Y"?1:0)*P[i];return n;}
function rebuildMask(rows){
 let absent=0,positive=0;
 for(const r of rows)for(let i=0;i<5;i++){const bit=1<<(r.word.charCodeAt(i)-97);if(r.pattern[i]==="B")absent|=bit;else positive|=bit;}
 return absent&~positive;
}
function matches(candidate,rows,absentMask=rebuildMask(rows)){
 if(candidate.mask&absentMask)return false;
 // Position masks reject impossible green/yellow placements before exact duplicate-aware scoring.
 for(const r of rows){
  const g=byWord.get(r.word);if(!g)return false;
  for(let i=0;i<5;i++){
   const letter=g.chars[i],bit=1<<i,positions=candidate.positions[letter],mark=r.pattern[i];
   if(mark==="G"&&!(positions&bit))return false;
   if(mark==="Y"&&(!(positions)|| (positions&bit)))return false;
  }
  if(scoreCode(g,candidate)!==r.code)return false;
 }
 return true;
}
function filterCandidates(rows){
 eliminatedMask=rebuildMask(rows);
 let found=answers.filter(a=>matches(a,rows,eliminatedMask));
 // Widen against the complete accepted-guess lexicon if the curated answer archive
 // leaves 0–1 possibilities. This catches valid answers missing from old archives.
 if(found.length<=1){
  const known=new Set(found.map(x=>x.word));
  for(const word of dictionary)if(!known.has(word.word)&&matches(word,rows,eliminatedMask)){found.push(word);known.add(word.word);}
 }
 return found;
}

function hardConstraints(rows){
 const green=Array(5).fill(null),forbid=Array.from({length:5},()=>new Set());
 const min=new Uint8Array(26),max=new Uint8Array(26).fill(5);
 for(const r of rows){
  const seen=new Uint8Array(26),gray=new Uint8Array(26);
  for(let i=0;i<5;i++){
   const c=r.word.charCodeAt(i)-97;
   if(r.pattern[i]==="G"){green[i]=c;min[c]++;seen[c]++;}
   else if(r.pattern[i]==="Y"){forbid[i].add(c);min[c]++;seen[c]++;}
   else gray[c]++;
  }
  for(let c=0;c<26;c++)if(gray[c])max[c]=Math.min(max[c],seen[c]);
 }
 return {green,forbid,min,max};
}
function matchesHardMode(item,rows){
 if(!rows.length)return true;
 const c=hardConstraints(rows),counts=new Uint8Array(26);
 for(let i=0;i<5;i++){
  const x=item.chars[i];counts[x]++;
  if(c.green[i]!==null&&c.green[i]!==x)return false;
  if(c.forbid[i].has(x))return false;
 }
 for(let x=0;x<26;x++)if(counts[x]<c.min[x]||counts[x]>c.max[x])return false;
 return true;
}

// Worker performs the exhaustive scoring; RAF is reserved for UI/input scheduling.
function workerMain(){
 const P=[1,3,9,27,81];
 function score(g,a){let c0=0,c1=0,c2=0,code=0;for(let i=0;i<5;i++){if(g[i]===a[i])code+=2*P[i];else if(a[i]<9)c0+=1<<(a[i]*3);else if(a[i]<18)c1+=1<<((a[i]-9)*3);else c2+=1<<((a[i]-18)*3);}for(let i=0;i<5;i++){if(g[i]===a[i])continue;const x=g[i],lane=x<9?0:x<18?1:2,shift=(x-(lane===0?0:lane===1?9:18))*3,v=lane===0?c0:lane===1?c1:c2;if(((v>>>shift)&7)!==0){code+=P[i];if(lane===0)c0-=1<<shift;else if(lane===1)c1-=1<<shift;else c2-=1<<shift;}}return code;}
 function rankCompare(a,b,turnsLeft){if(a.searchMetric!=null&&b.searchMetric!=null)return a.searchMetric-b.searchMetric||b.entropy-a.entropy||a.expectedRemaining-b.expectedRemaining||((b.priorProbability||0)-(a.priorProbability||0))||((b.priorProbability||0)-(a.priorProbability||0))||((b.frequency||0)-(a.frequency||0))||((b.diversity||0)-(a.diversity||0));if(turnsLeft>=4)return b.entropy-a.entropy||a.expectedRemaining-b.expectedRemaining||a.worst-b.worst||((b.frequency||0)-(a.frequency||0))||b.efficiency-a.efficiency||b.points-a.points;if(turnsLeft===3)return a.expectedRemaining-b.expectedRemaining||a.worst-b.worst||b.entropy-a.entropy||((b.frequency||0)-(a.frequency||0))||b.efficiency-a.efficiency||b.points-a.points;return a.worst-b.worst||a.expectedRemaining-b.expectedRemaining||Number(b.candidate)-Number(a.candidate)||b.entropy-a.entropy||((b.frequency||0)-(a.frequency||0))||b.efficiency-a.efficiency||b.points-a.points;}
 function advancedStats(g,pool,matrix,offset,usedMask){
  const n=pool.length,buckets=new Uint32Array(243),letters=[...new Set(g)],suffixTotals=[new Map(),new Map(),new Map()],suffixSame=[new Map(),new Map(),new Map()];let worst=0,gray=0,abs=0,isolated=0,groups=0,collisions=0,entropy=0,suffixTotal=0,suffixCollisions=0;
  for(let i=0;i<n;i++){const code=matrix[offset+i],size=++buckets[code];if(size>worst)worst=size;for(let p=0;p<5;p++)if(Math.floor(code/P[p])%3===0)gray++;for(const letter of letters){let positive=false;for(let p=0;p<5;p++)if(g[p]===letter&&Math.floor(code/P[p])%3!==0){positive=true;break;}if(!positive)abs++;}for(let k=2;k<=4;k++){const suffix=pool[i].slice(5-k).join(""),idx=k-2,key=suffix+"|"+code;const t=suffixTotals[idx],q=suffixSame[idx];t.set(suffix,(t.get(suffix)||0)+1);q.set(key,(q.get(key)||0)+1);}}
  for(const size of buckets)if(size){groups++;if(size===1)isolated++;collisions+=size*(size-1)/2;const p=size/n;entropy-=p*Math.log2(p);}
  for(let idx=0;idx<3;idx++){const weight=idx===0?1:idx===1?2:4;for(const count of suffixTotals[idx].values())suffixTotal+=weight*count*(count-1)/2;for(const count of suffixSame[idx].values())suffixCollisions+=weight*count*(count-1)/2;}
  const totalPairs=n*(n-1)/2,uniqueLetters=letters.length;return {pair:totalPairs?100*(1-collisions/totalPairs):100,snd:suffixTotal?100*(1-suffixCollisions/suffixTotal):0,iso:isolated,bal:n>1&&groups>1?100*entropy/Math.log2(Math.min(n,243)):0,coll:collisions,cov:uniqueLetters,rep:5-uniqueLetters,uniq:groups,split:n?100*(1-worst/n):0,cert:n?100*isolated/n:0,gry:n?gray/n:0,abs:n?abs/n:0,newLetters:letters.filter(c=>!(usedMask&(1<<c))).length};
 }
 function buildFrequencyStats(pool){const overall=new Uint16Array(26),positions=Array.from({length:5},()=>new Uint16Array(26));for(const a of pool){const seen=new Set();for(let i=0;i<5;i++){const c=a[i];positions[i][c]++;if(!seen.has(c)){overall[c]++;seen.add(c);}}}return {overall,positions,count:pool.length};}
 function frequencyScore(g,stats){const {overall,positions,count}=stats;let score=0,used=new Set();for(let i=0;i<5;i++){const c=g[i];if(!used.has(c)){score+=overall[c]/count;used.add(c);}score+=positions[i][c]/count;}return count?score/10:0;}
 function partitions(pool,guess){const map=new Map();for(const a of pool){const code=score(guess,a);let group=map.get(code);if(!group)map.set(code,group=[]);group.push(a);}return map;}
 function partitionsFromMatrix(pool,matrix,offset){const map=new Map();for(let i=0;i<pool.length;i++){const code=matrix[offset+i];let group=map.get(code);if(!group)map.set(code,group=[]);group.push(pool[i]);}return map;}
 function solve(pool,depth,deadline,memo,mode,avgWeight,worstWeighting,legalGuesses,priorByWord){
  if(pool.length<=1)return {avg:0,worst:0,choice:pool[0]||null};
  if(depth<=0)return {avg:1,worst:1,choice:null};
  if(performance.now()>deadline)throw Error("budget");
  const key=depth+":"+pool.map(w=>w.join("")).sort().join("");
  const weightOf=w=>priorByWord?.[w.join("")]||1,totalWeight=pool.reduce((sum,w)=>sum+weightOf(w),0);
  if(memo.has(key))return memo.get(key);
  let best=null,bestMetric=Infinity;
  for(const guess of legalGuesses){
   if(performance.now()>deadline)throw Error("budget");
   const parts=partitions(pool,guess);let avg=1,worst=1;
   for(const group of parts.values()){if(group.length<=1)continue;const child=solve(group,depth-1,deadline,memo,mode,avgWeight,worstWeighting,legalGuesses,priorByWord);const groupWeight=group.reduce((sum,w)=>sum+weightOf(w),0);avg+=(groupWeight/totalWeight)*child.avg;worst=Math.max(worst,1+child.worst);}
   const metric=mode==="average"?avg:mode==="worst"?worst:(avgWeight*avg+worstWeighting*worst);
   if(metric<bestMetric){bestMetric=metric;best={avg,worst,choice:guess};}
   if(bestMetric===1)break;
  }
  if(!best)best={avg:pool.length?2:0,worst:pool.length?2:0,choice:pool[0]||null};
  memo.set(key,best);return best;
 }
 self.onmessage=({data:d})=>{
  if(d.type!=="rank")return;
  const out=[],total=d.pool.length,deadline=performance.now()+d.timeBudgetMs,usedMask=d.usedLettersMask||0,frequencyStats=buildFrequencyStats(d.pool);
  const matrix=new Uint8Array(d.guesses.length*total),buckets=new Uint32Array(243);
  for(let gi=0;gi<d.guesses.length;gi++){
   const g=d.guesses[gi],offset=gi*total;buckets.fill(0);let worst=0;
   for(let ai=0;ai<total;ai++){const code=score(g,d.pool[ai]);matrix[offset+ai]=code;const n=++buckets[code];if(n>worst)worst=n;}
   const priorTotal=(d.priorWeights||[]).reduce((sum,x)=>sum+x,0)||total,priorBuckets=new Float64Array(243);for(let ai=0;ai<total;ai++)priorBuckets[matrix[offset+ai]]+=(d.priorWeights?.[ai]||1)/priorTotal;
   let entropy=0,expected=0,priorWorst=0;for(const p of priorBuckets)if(p){entropy-=p*Math.log2(p);expected+=p*p*total;if(p>priorWorst)priorWorst=p;}
   const candidate=d.candidateKeys.has(g.join("")),frequency=frequencyScore(g,frequencyStats),priorProbability=d.priorByWord?.[g.join("")]||0;
   const adaptive=total<=10?{entropyWeight:42,expectedWeight:1.15,worstWeight:0.8}:total<=40?{entropyWeight:70,expectedWeight:0.75,worstWeight:0.45}:d.weights;
   const points=entropy*adaptive.entropyWeight-expected*adaptive.expectedWeight-worst*adaptive.worstWeight+(candidate?d.weights.candidateBonus:0);
   const diversity=Array.from(new Set(g)).filter(c=>!(usedMask&(1<<c))).length;out.push({chars:Array.from(g),entropy,worst:priorWorst*total,expectedRemaining:expected,priorProbability,frequency,diversity,candidate,efficiency:d.answerKeys.has(g.join(""))?1:0,points,duplicateLetters:new Set(g).size<5,searchDepth:1,expectedTurns:null,worstTurns:null,searchComplete:false,matrixIndex:gi});
   if(gi%100===0)self.postMessage({type:"progress",id:d.id,part:d.part,done:gi,total:d.guesses.length});
  }
  out.sort((a,b)=>rankCompare(a,b,d.turnsLeft));
  const exactSearch=total<=d.exactCandidateLimit&&d.searchDepth>=2&&!d.hardMode;
  const beamSearch=!!d.beamLookaheadEnabled&&total>d.exactCandidateLimit&&total<=d.beamCandidateLimit&&d.searchDepth>=2;
  const canSearch=exactSearch||beamSearch;
  const legalGuesses=d.legalGuesses;
  if(canSearch){
   const memo=new Map();let root;
   if(beamSearch){
    const rootLimit=total<=d.beamDeepCandidateLimit?d.beamDeepRootTopK:d.beamEntropyRoots;
    const selected=out.slice(0,Math.min(rootLimit,out.length)),selectedKeys=new Set(selected.map(x=>x.chars.join("")));
    let variableMask=0;
    for(let pos=0;pos<5;pos++){const first=d.pool[0][pos];let varies=false;for(let ai=1;ai<total;ai++)if(d.pool[ai][pos]!==first){varies=true;break;}if(varies)for(let ai=0;ai<total;ai++)variableMask|=1<<d.pool[ai][pos];}
    const coverage=out.filter(x=>!selectedKeys.has(x.chars.join(""))).map(x=>{let mask=0,count=0;for(const c of x.chars){const bit=1<<c;if((variableMask&bit)&&!(mask&bit)){mask|=bit;count++;}}return {item:x,count};}).sort((a,b)=>b.count-a.count||rankCompare(a.item,b.item,d.turnsLeft));
    for(const entry of coverage){if(selected.length>=Math.min(d.beamRootTopK,rootLimit+d.beamCoverageRoots))break;const key=entry.item.chars.join("");if(!selectedKeys.has(key)){selected.push(entry.item);selectedKeys.add(key);}}
    root=selected;
   }else root=out.slice(0,Math.min(d.searchRootTopK,out.length));
   const fixedPositions=(()=>{let n=0;for(let pos=0;pos<5;pos++){const x=d.pool[0][pos];if(d.pool.every(a=>a[pos]===x))n++;}return n;})();
   const trapCluster=!!(d.hardMode&&fixedPositions>=3&&total>d.turnsLeft);
   const searchAverageWeight=trapCluster?0.55:d.averageWeight,searchWorstWeighting=trapCluster?0.45:d.worstWeighting;
   const childSearchGuesses=beamSearch?[...new Map(out.slice(0,64).concat(root).map(x=>[x.chars.join(""),x.chars])).values()]:legalGuesses;
   for(const item of root){
    if(performance.now()>deadline)break;
    let bestMetrics=null,bestDepth=1;
    for(let depth=2;depth<=(beamSearch?(total<=d.beamDeepCandidateLimit?3:2):Math.min(Number.isFinite(d.searchDepth)?d.searchDepth:total+1,total+1,64));depth++){
     try{
      const parts=partitionsFromMatrix(d.pool,matrix,item.matrixIndex*total);let avg=1,worst=1;const rootWeight=d.priorWeights?.reduce((sum,x)=>sum+x,0)||total;
      for(const group of parts.values()){
       if(group.length<=1)continue;
       const child=solve(group,depth-1,deadline,memo,d.strategy,searchAverageWeight,searchWorstWeighting,childSearchGuesses,d.priorByWord);
       const groupWeight=group.reduce((sum,w)=>sum+(d.priorByWord?.[w.join("")]||1),0);avg+=(groupWeight/rootWeight)*child.avg;worst=Math.max(worst,1+child.worst);
      }
      bestMetrics={avg,worst};bestDepth=depth;
     }catch(e){if(e.message==="budget")break;throw e;}
    }
    if(bestMetrics){
     item.expectedTurns=bestMetrics.avg;item.worstTurns=bestMetrics.worst;item.searchDepth=bestDepth;item.searchComplete=bestDepth>=Math.min(Number.isFinite(d.searchDepth)?d.searchDepth:total+1,total+1,64);item.exactEndgame=item.searchComplete;
     item.searchMetric=d.strategy==="average"?bestMetrics.avg:d.strategy==="worst"?bestMetrics.worst:(searchAverageWeight*bestMetrics.avg+searchWorstWeighting*bestMetrics.worst);item.lookaheadTier=beamSearch?"beam-2":"exact";item.trapCluster=trapCluster;
    }
   }
   // Only compare lookahead metrics when every beam root completed; otherwise retain the one-ply ordering.
   if(beamSearch&&!root.every(x=>x.searchMetric!=null)){for(const item of root)delete item.searchMetric;}
   // Keep heuristic Points unchanged; lookahead has its own searchMetric and turn fields.
   out.sort((a,b)=>rankCompare(a,b,d.turnsLeft));
  }
  for(const item of out.slice(0,10))Object.assign(item,advancedStats(item.chars,d.pool,matrix,item.matrixIndex*total,usedMask));
  self.postMessage({type:"ranked",id:d.id,part:d.part,results:out.slice(0,10).map(({matrixIndex,...item})=>item),searched:canSearch});
 };
}function onWorkerMessage({data:m}){
 const j=pending.get(m.id);if(!j)return;
 if(m.type==="progress"){setStatus("Search worker "+(m.part+1)+"/"+j.parts+" · "+m.done+"/"+m.total);return;}
 if(m.type==="ranked"){
  j.results.push(...m.results.map(x=>({...x,word:x.chars.map(c=>String.fromCharCode(97+c)).join("")})));
  j.remaining--;
  if(j.remaining===0){pending.delete(m.id);clearTimeout(j.timeout);j.results.sort((a,b)=>rankCompare(a,b,j.turnsLeft));j.resolve(j.results.slice(0,10));}
 }
}
function createWorker(){
 try{workerURL=URL.createObjectURL(new Blob(["("+workerMain.toString()+")()"],{type:"text/javascript"}));const count=Math.max(1,Math.min(4,CFG.workerCount|0));for(let i=0;i<count;i++){const w=new Worker(workerURL);w.onmessage=onWorkerMessage;w.onerror=()=>setStatus("A search worker failed; retry the search.");workers.push(w);}}
 catch(e){workers.forEach(w=>w.terminate());workers=[];console.warn("Workers unavailable",e);}
}
function rankCompare(a,b,turnsLeft){if(a.searchMetric!=null&&b.searchMetric!=null)return a.searchMetric-b.searchMetric||b.entropy-a.entropy||a.expectedRemaining-b.expectedRemaining||((b.frequency||0)-(a.frequency||0));if(turnsLeft>=4)return b.entropy-a.entropy||a.expectedRemaining-b.expectedRemaining||a.worst-b.worst||((b.frequency||0)-(a.frequency||0))||b.efficiency-a.efficiency||b.points-a.points;if(turnsLeft===3)return a.expectedRemaining-b.expectedRemaining||a.worst-b.worst||b.entropy-a.entropy||((b.frequency||0)-(a.frequency||0))||b.efficiency-a.efficiency||b.points-a.points;return a.worst-b.worst||a.expectedRemaining-b.expectedRemaining||Number(b.candidate)-Number(a.candidate)||b.entropy-a.entropy||((b.frequency||0)-(a.frequency||0))||b.efficiency-a.efficiency||b.points-a.points;}
function advancedMetrics(guess,pool,rows=[]){
 const n=pool.length,buckets=new Uint32Array(243),codes=new Uint8Array(n);let worst=0,entropy=0,grayTiles=0,absentLetters=0;
 const letters=[...new Set(guess.word)],usedMask=rows.reduce((mask,r)=>{for(const c of r.word)mask|=1<<(c.charCodeAt(0)-97);return mask;},0);
 for(let i=0;i<n;i++){const code=scoreCode(guess,pool[i]);codes[i]=code;const size=++buckets[code];if(size>worst)worst=size;for(let p=0;p<5;p++)if(Math.floor(code/P[p])%3===0)grayTiles++;for(const letter of letters){let positive=false;for(let p=0;p<5;p++)if(guess.word[p]===letter&&Math.floor(code/P[p])%3!==0){positive=true;break;}if(!positive)absentLetters++;}}
 let groups=0,isolated=0,collisions=0;for(const size of buckets)if(size){groups++;if(size===1)isolated++;collisions+=size*(size-1)/2;const p=size/n;entropy-=p*Math.log2(p);}
 const pairTotal=n*(n-1)/2,pair=pairTotal?100*(1-collisions/pairTotal):100;
 let suffixTotal=0,suffixCollisions=0;
 for(const k of [2,3,4]){const weight=k===2?1:k===3?2:4,totals=new Map(),same=new Map();for(let i=0;i<n;i++){const suffix=pool[i].word.slice(-k),code=codes[i],key=suffix+"|"+code;totals.set(suffix,(totals.get(suffix)||0)+1);same.set(key,(same.get(key)||0)+1);}for(const count of totals.values())suffixTotal+=weight*count*(count-1)/2;for(const count of same.values())suffixCollisions+=weight*count*(count-1)/2;}
 const uniqueLetters=letters.length,bal=n>1&&groups>1?100*entropy/Math.log2(Math.min(n,243)):0;
 return {pair,snd:suffixTotal?100*(1-suffixCollisions/suffixTotal):0,iso:isolated,bal,coll:collisions,cov:uniqueLetters,rep:5-uniqueLetters,uniq:groups,split:n?100*(1-worst/n):0,cert:n?100*isolated/n:0,gry:n?grayTiles/n:0,abs:n?absentLetters/n:0,newLetters:letters.filter(c=>!(usedMask&(1<<(c.charCodeAt(0)-97)))).length};
}
function buildFrequencyStats(pool){
  const overall=new Uint16Array(26),positions=Array.from({length:5},()=>new Uint16Array(26));
  for(const a of pool){const seen=new Set();for(let i=0;i<5;i++){const c=a.chars[i];positions[i][c]++;if(!seen.has(c)){overall[c]++;seen.add(c);}}}
  return {overall,positions,count:pool.length};
 }
 function evalOne(guess,pool,frequencyStats=null){
 const stats=frequencyStats||buildFrequencyStats(pool),{overall,positions,count}=stats;let frequency=0;const usedLetters=new Set();for(let i=0;i<5;i++){const c=guess.chars[i];if(!usedLetters.has(c)){frequency+=overall[c]/count;usedLetters.add(c);}frequency+=positions[i][c]/count;}frequency=count?frequency/10:0;
 const buckets=new Float64Array(243);let worst=0,priorTotal=pool.reduce((sum,a)=>sum+(CFG.historicalPriorEnabled?(a.prior||1):1),0)||pool.length;
 for(const answer of pool){const p=(CFG.historicalPriorEnabled?(answer.prior||1):1)/priorTotal,code=scoreCode(guess,answer);buckets[code]+=p;if(buckets[code]>worst)worst=buckets[code];}
 let entropy=0,expected=0;for(const p of buckets)if(p){entropy-=p*Math.log2(p);expected+=p*p*pool.length;}
 const candidateRecord=pool.find(a=>a.word===guess.word),candidate=!!candidateRecord,priorProbability=candidateRecord?(CFG.historicalPriorEnabled?(candidateRecord.prior||0):1)/priorTotal:0;
 const adaptive=CFG.adaptiveStrategyEnabled?strategyProfile(pool.length,6-history.length):CFG;
 return {word:guess.word,entropy,worst:worst*pool.length,expectedRemaining:expected,priorProbability,frequency,candidate,efficiency:guess.answer?1:0,duplicateLetters:new Set(guess.word).size<5,points:entropy*adaptive.entropyWeight-expected*adaptive.expectedWeight-worst*pool.length*adaptive.worstWeight+(candidate?CFG.candidateBonus:0)};
}
async function evalSliced(guesses,pool,rows=[]){
 const out=[],frequencyStats=buildFrequencyStats(pool);let i=0;
 while(i<guesses.length){
  if(destroyed)throw Error("Search stopped.");
  const start=performance.now();
  while(i<guesses.length&&performance.now()-start<6)out.push(evalOne(guesses[i++],pool,frequencyStats));
  setStatus("RAF fallback search "+i+"/"+guesses.length);
  await raf();
 }
 out.sort((a,b)=>rankCompare(a,b,6-rows.length));const top=out.slice(0,12);for(const item of top)Object.assign(item,advancedMetrics(byWord.get(item.word),pool,rows));return top;
}
function candidateThreshold(rows){return rows.length>=CFG.lateGameFromRow?CFG.lateCandidateOnlyAt:CFG.candidateOnlyAt;}
function rankGuesses(pool,rows){
 if(!pool.length)return Promise.resolve([]);
 if(pool.length===1)return Promise.resolve([{word:pool[0].word,entropy:0,worst:1,expectedRemaining:1,candidate:true,points:Infinity}]);
 let options=hardMode?guessDictionary.filter(w=>matchesHardMode(w,rows)):guessDictionary;
 const used=new Set(rows.map(r=>r.word));options=options.filter(w=>!used.has(w.word));
 // If the remaining answer count fits in the remaining turns, candidate-only
 // guesses guarantee a win: test one remaining answer per turn.
 const turnsLeft=6-rows.length;
 if(pool.length<=turnsLeft||pool.length<=candidateThreshold(rows))options=options.filter(w=>pool.some(a=>a.word===w.word));
 if(!options.length)return Promise.resolve([]);
 if(!workers.length)return evalSliced(options,pool,rows);
 const beamTier=CFG.beamLookaheadEnabled&&pool.length>CFG.exactCandidateLimit&&pool.length<=CFG.beamCandidateLimit;
 const beamBudget=beamTier&&CFG.beamBudgetByCandidates?(pool.length<=16?500:pool.length<=28?700:1000):CFG.beamSearchTimeMs;
  const id=++jobId,parts=beamTier?1:Math.min(workers.length,options.length),shards=Array.from({length:parts},()=>[]);
 if(beamTier)shards[0]=options.map(w=>Array.from(w.chars));else options.forEach((w,i)=>shards[i%parts].push(Array.from(w.chars)));
 return new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>{pending.delete(id);reject(Error("Search exceeded its time limit; no guess was submitted."));},Math.max(CFG.searchTimeMs,beamBudget)+5000);
  pending.set(id,{resolve,reject,timeout,parts,remaining:parts,results:[],turnsLeft:6-rows.length});
  for(let i=0;i<parts;i++)workers[i].postMessage({type:"rank",id,part:i,guesses:shards[i],pool:pool.map(w=>Array.from(w.chars)),candidateKeys:new Set(pool.map(w=>w.word)),weights:{entropyWeight:CFG.entropyWeight,expectedWeight:CFG.expectedWeight,worstWeight:CFG.worstWeight,candidateBonus:CFG.candidateBonus},usedLettersMask:rows.reduce((mask,r)=>{for(const c of r.word)mask|=1<<(c.charCodeAt(0)-97);return mask;},0),turnsLeft:6-rows.length,answerKeys:answerSet,legalGuesses:options.map(w=>Array.from(w.chars)),hardMode,priorWeights:pool.map(w=>CFG.historicalPriorEnabled?(w.prior||1)/(pool.reduce((sum,a)=>sum+(a.prior||1),0)||pool.length):1/pool.length),priorByWord:Object.fromEntries(pool.map(w=>[w.word,CFG.historicalPriorEnabled?(w.prior||1)/(pool.reduce((sum,a)=>sum+(a.prior||1),0)||pool.length):1/pool.length])),searchDepth:CFG.searchDepth,timeBudgetMs:beamTier?beamBudget:CFG.searchTimeMs,searchRootTopK:CFG.searchRootTopK,exactCandidateLimit:CFG.exactCandidateLimit,beamLookaheadEnabled:CFG.beamLookaheadEnabled,beamCandidateLimit:CFG.beamCandidateLimit,beamRootTopK:CFG.beamRootTopK,beamEntropyRoots:CFG.beamEntropyRoots,beamMaxDepth:pool.length<=CFG.beamDeepCandidateLimit?3:2,beamDeepCandidateLimit:CFG.beamDeepCandidateLimit,beamDeepRootTopK:CFG.beamDeepRootTopK,strategy:CFG.strategy,averageWeight:CFG.averageWeight,worstWeighting:CFG.worstWeighting});
 });
}
function strategyCoach(){
 if(!history.length)return {available:false,message:"Play SALET first; Strategy Coach activates after feedback."};
 const n=candidates.length,turnsLeft=6-history.length;
 if(!n)return {available:false,message:"No candidates remain; check the tile feedback."};
 if(n>80)return {available:false,message:"Strategy Coach activates with 3–80 remaining candidates. Current: "+n+"."};
 const used=new Set(history.map(r=>r.word));
 let legal=(hardMode?guessDictionary.filter(w=>matchesHardMode(w,history)):guessDictionary).filter(w=>!used.has(w.word));
 if(turnsLeft<=1)legal=legal.filter(w=>candidates.some(a=>a.word===w.word));
 if(!legal.length)return {available:false,message:"No legal unused guesses are available."};
 const scored=legal.map(g=>{
  const buckets=new Uint16Array(243);
  for(const a of candidates)buckets[scoreCode(g,a)]++;
  let worst=0,entropy=0,expected=0,coverage=0,groups=0;
  for(const size of buckets)if(size){
   groups++;if(size>worst)worst=size;
   const p=size/n;entropy-=p*Math.log2(p);expected+=size*size/n;
   if(size===1)coverage+=size;
  }
  const candidate=candidates.some(a=>a.word===g.word);
  return {word:g.word,candidate,worst,entropy,expectedRemaining:expected,coverage,groups};
 });
 const candidateRows=scored.filter(x=>x.candidate);
 const bestCandidate=candidateRows.slice().sort((a,b)=>a.worst-b.worst||b.entropy-a.entropy||a.expectedRemaining-b.expectedRemaining)[0]||null;
 let chosen;
 if(turnsLeft<=1)chosen=candidateRows[0]||null;
 else if(turnsLeft===2)chosen=scored.slice().sort((a,b)=>b.coverage-a.coverage||a.worst-b.worst||b.entropy-a.entropy)[0];
 else chosen=scored.slice().sort((a,b)=>a.worst-b.worst||b.entropy-a.entropy||a.expectedRemaining-b.expectedRemaining)[0];
 if(!chosen)return {available:false,message:"No valid Strategy Coach recommendation."};
 const trap=!!(turnsLeft>=2&&bestCandidate&&chosen.word!==bestCandidate.word&&(bestCandidate.worst>=Math.ceil(n/2))&&(turnsLeft===2?chosen.coverage>bestCandidate.coverage:chosen.worst<bestCandidate.worst));
 const result={available:true,word:chosen.word,candidate:chosen.candidate,candidates:n,turnsLeft,objective:turnsLeft<=1?"win with the final guess":turnsLeft===2?"maximise answers solvable within two turns":"minimise the largest possible remaining group",worst:chosen.worst,entropy:Number(chosen.entropy.toFixed(3)),expectedRemaining:Number(chosen.expectedRemaining.toFixed(3)),coverage:chosen.coverage,groups:chosen.groups,trap,bestCandidate:bestCandidate?{word:bestCandidate.word,worst:bestCandidate.worst,coverage:bestCandidate.coverage}:null,top:scored.slice().sort((a,b)=>a.worst-b.worst||b.entropy-a.entropy).slice(0,5).map(x=>({word:x.word,candidate:x.candidate,worst:x.worst,entropy:Number(x.entropy.toFixed(3)),expectedRemaining:Number(x.expectedRemaining.toFixed(2)),coverage:x.coverage}))};
 const panel=hud.querySelector("#wb-coach-result");
 if(panel)panel.textContent=(trap?"TRAP DETECTED · ":"Strategy Coach · ")+chosen.word.toUpperCase()+" · worst case "+chosen.worst+"/"+n+" · "+result.objective+(chosen.candidate?" · possible answer":" · elimination guess")+".";
 return result;
}
async function calculateSuggestion(){
 if(!history.length)return CFG.opening;
 if(!candidates.length)throw Error("CONTRADICTION: zero answer candidates. Verify tile colours/list; no guess will be made.");
 if(candidates.length===1)return candidates[0].word;
 rankings=await rankGuesses(candidates,history);
 if(!rankings.length)throw Error("No legal unused guess remains.");
 const decision={turn:history.length+1,candidates:candidates.length,legalGuessesEvaluated:hardMode?dictionary.filter(w=>matchesHardMode(w,history)&&!history.some(r=>r.word===w.word)).length:dictionary.length-history.length,selected:rankings[0].word,rankings:rankings.map(x=>({...x})),strategy:CFG.strategy,profile:strategyProfile(candidates.length,6-history.length),depth:CFG.searchDepth,time:new Date().toISOString()};
 decisionLog.push(decision);if(decisionLog.length>30)decisionLog.shift();
 if(CFG.strategyMemoryEnabled){strategyMemory.decisions.push({turn:decision.turn,candidates:decision.candidates,selected:decision.selected,phase:decision.profile.phase,time:decision.time});strategyMemory.decisions=strategyMemory.decisions.slice(-100);saveStrategyMemory();}
 // Always use the exact first-ranked entry so the big suggestion,
 // top ranking row, Step and Auto-Solve all use the same word.
 return rankings[0].word;
}
async function suggest(){
 const sig=JSON.stringify(history);
 if(nextGuess&&nextForSignature===sig)return nextGuess;
 nextGuess=await calculateSuggestion();
 nextForSignature=sig;
 setNext(nextGuess);
 return nextGuess;
}

function tileElements(){
 // StriveMath MyWordle: 30 div tiles use border-solid/border-2/flex/justify-center.
 if(SITE.id==="strivemath"){
  const cells=[...document.querySelectorAll("div.border-solid.border-2.flex.items-center.justify-center")].filter(el=>el.children.length===0);
  if(cells.length>=30)return cells.slice(0,30);
 }
 // Linkaiwu archive adapter: its board is a 5-column grid with 30 direct tile children.
 if(location.hostname==="wordle.linkaiwu.com"){
  const board=document.querySelector("main .grid.grid-cols-5.gap-2");
  if(board){
   const cells=[...board.children];
   if(cells.length===30)return cells;
  }
 }
 const exact=[...document.querySelectorAll('[data-testid="tile"]')];
 if(exact.length>=30)return exact.slice(0,30);
 const selectors=["[role=gridcell]",".game-tile",".tile",".letter-tile",".cell"],choices=[];
 for(const selector of selectors){
  const els=[...document.querySelectorAll(selector)].filter(el=>el.children.length===0&&/^[a-z]$/i.test(el.textContent.trim()));
  if(els.length>=30)choices.push(els.slice(0,30));
 }
 return choices.sort((a,b)=>b.filter(el=>tilePattern(el)!=="?").length-a.filter(el=>tilePattern(el)!=="?").length)[0]||null;
}
function tilePattern(el){
 const parts=[];
 for(let n=el,depth=0;n&&depth<3;n=n.parentElement,depth++)parts.push(n.getAttribute?.("data-state"),n.getAttribute?.("data-status"),n.getAttribute?.("aria-label"),n.getAttribute?.("title"),n.className);
 const raw=parts.filter(x=>typeof x==="string").join(" ").toLowerCase();
 if(/correct|green|match|bg-(?:emerald|green)-(?:[4-9]00|\[#[0-9a-f]+\])/.test(raw))return "G";
 if(/present|yellow|misplaced|bg-(?:yellow|amber)-(?:[4-9]00|\[#[0-9a-f]+\])/.test(raw))return "Y";
 if(/absent|gray|grey|not.in.word|bg-(?:gray|grey|slate|zinc)-(?:[4-9]00|\[#[0-9a-f]+\])/.test(raw))return "B";
 try{
  const s=getComputedStyle(el),p=el.parentElement?getComputedStyle(el.parentElement):null;
  const colors=[s.backgroundColor,s.color,s.borderColor,p?.backgroundColor].filter(Boolean).join(" ").replace(/\s+/g,"");
  if(/rgb\(83,141,78\)|rgb\(106,170,100\)|#538d4e|#6aaa64/i.test(colors))return "G";
  if(/rgb\(181,159,59\)|rgb\(201,180,88\)|#b59f3b|#c9b458/i.test(colors))return "Y";
  if(/rgb\(58,58,60\)|rgb\(120,124,126\)|#3a3a3c|#787c7e/i.test(colors))return "B";
 }catch{}
 return "?";
}
function diagnose(){
 const selectors=["[data-testid=tile]","[role=gridcell]",".game-tile",".tile",".letter-tile",".cell","div.border-solid.border-2.flex.items-center.justify-center"];
 const counts=Object.fromEntries(selectors.map(s=>[s,document.querySelectorAll(s).length]));
 const groups=selectors.map(selector=>({selector,count:document.querySelectorAll(selector).length,sample:[...document.querySelectorAll(selector)].slice(0,8).map(el=>({tag:el.tagName,text:(el.textContent||"").trim().slice(0,8),state:el.getAttribute("data-state"),status:el.getAttribute("data-status"),aria:el.getAttribute("aria-label"),class:String(el.className||"").slice(0,100),pattern:tilePattern(el)}))}));
 const rows=readBoard();const result={version:VERSION,site:{...SITE},url:location.href,counts,bodyText:(document.body.innerText||"").slice(0,500),groups,boardDetected:!!rows,rows:rows?.length??null};
 console.group("WordBot 8.7 beta diagnostics");console.log(result);console.groupEnd();return result;
}
function readBoard(){
 const tiles=tileElements();if(!tiles||tiles.length!==30)return null;
 const rows=[];
 for(let r=0;r<6;r++){
  const group=tiles.slice(r*5,r*5+5),word=group.map(t=>t.textContent.trim().toLowerCase()).join("");
  const pattern=group.map(tilePattern).join("");
  if(!/^[a-z]{5}$/.test(word)||pattern.includes("?"))break;
  rows.push({word,pattern,code:encode(pattern)});
 }
 return rows;
}
function setStatus(s){const n=hud?.querySelector("#wb-status");if(n)n.textContent=s;}
function renderBenchmark(result){
 const n=hud?.querySelector("#wb-accuracy");if(!n)return;
 if(!result){n.innerHTML='<span class="muted">No full accuracy test yet. Run the test to check every downloaded answer.</span>';return;}
 const dist=result.upgraded?.distribution||result.distribution||[];
 const total=result.upgraded?.answerCount||result.games||result.answerCount||0;
 const wins=result.upgraded?.solved??result.wins??0;
 const rate=result.upgraded?.winRate??result.winRate??0;
 const avg=result.upgraded?.average??result.averageGuessesPerGame;
 const rows=dist.map((count,i)=>i===0?'<div class="accuracy-row"><span>Not solved</span><b>'+count+' ('+(total?count/total*100:0).toFixed(1)+'%)</b></div>':count?'<div class="accuracy-row"><span>'+i+' guesses</span><b>'+count+' ('+(total?count/total*100:0).toFixed(1)+'%)</b></div>':'').join('');
 n.innerHTML='<div class="accuracy-head"><b>'+rate.toFixed(2)+'% solved</b><span>'+wins+'/'+total+' wins</span></div><div class="accuracy-bar"><i style="width:'+Math.max(0,Math.min(100,rate))+'%"></i></div><div class="accuracy-row"><span>Average guesses (wins only)</span><b>'+(Number.isFinite(avg)?avg.toFixed(3):'—')+'</b></div>'+(result.upgraded?.averageWithLossPenalty!=null?'<div class="accuracy-row"><span>Average incl. losses (7 guesses each)</span><b>'+result.upgraded.averageWithLossPenalty.toFixed(3)+'</b></div>':'')+rows+'<div class="muted" style="margin-top:5px">Dataset: '+(result.datasetCount||total)+' downloaded answers · '+(result.elapsedMs/1000).toFixed(1)+'s · '+(result.saved?'saved locally':'not saved')+'</div>';
}
function setNext(s){const n=hud?.querySelector("#wb-next");if(n)n.textContent=(s||"—").toUpperCase();}
function renderRankings(rows){
 const n=hud?.querySelector("#wb-rankings");if(!n)return;
 n.innerHTML=rows.map((r,i)=>'<div class="rank"><b>'+(i+1)+". "+r.word.toUpperCase()+(r.candidate?" ✓":"")+'</b><span>'+(r.searchMetric!=null?"LOOKAHEAD "+r.expectedTurns.toFixed(2)+" avg / "+r.worstTurns+" worst · ":"")+r.points.toFixed(2)+" pts · H "+r.entropy.toFixed(2)+" · E "+r.expectedRemaining.toFixed(2)+" · W "+r.worst+" · PAIR "+(r.pair??0).toFixed(1)+" · SND "+(r.snd??0).toFixed(1)+" · BAL "+(r.bal??0).toFixed(1)+" · ISO "+(r.iso??0)+" · COLL "+(r.coll??0)+" · UNIQ "+(r.uniq??0)+" · SPLIT "+(r.split??0).toFixed(1)+" · COV "+(r.cov??0)+" · REP "+(r.rep??0)+" · GRY "+(r.gry??0).toFixed(2)+" · ABS "+(r.abs??0).toFixed(2)+" · NEW "+(r.newLetters??0)+" · CERT "+(r.cert??0).toFixed(1)+"% · EFF "+(r.efficiency??0)+(r.duplicateLetters?" · DUP":"")+'</span></div>').join("")||'<span class="muted">No rankings</span>';
}
function render(){
 const count=hud?.querySelector("#wb-count"),list=hud?.querySelector("#wb-candidates");
 if(count)count.textContent=String(candidates.length)+(candidates.length?"":" · CONTRADICTION");
 if(list)list.textContent=candidates.map(x=>x.word).join(", ");
 renderRankings(rankings);
}
async function syncBoard(){
 const rows=readBoard();if(!rows)return false;
 const sig=JSON.stringify(rows);if(sig===lastSignature)return true;
 history=rows;lastSignature=sig;candidates=filterCandidates(rows);rankings=[];nextGuess=null;nextForSignature="";render();
 if(rows.some(r=>r.pattern==="GGGGG")){setStatus("Solved! 🎉");return true;}
 if(!candidates.length){setStatus("CONTRADICTION: zero valid answers. Stopped safely.");return false;}
 if(rows.length>=6){setStatus("No guesses remaining.");return true;}
 setStatus("Board read "+rows.length+"/6 · "+candidates.length+" answers");
 const next=await suggest();setNext(next);renderRankings(rankings);setStatus("Ready · "+candidates.length+" answer candidates");
 return true;
}
function pressKey(key){
 const upper=String(key).toUpperCase(),aliases={ENTER:"↵",BACKSPACE:"←"},target=aliases[upper]||String(key).toLowerCase();
 if(SITE.id==="strivemath"){
  const match=upper==="ENTER"?/^(enter|submit|↵|⏎)$/i:upper==="BACKSPACE"?/^(backspace|delete|del|←|⌫|⌧)$/i:/^[A-Z]$/.test(upper)?new RegExp("^"+upper+"$","i"):null;
  if(match){const keyEl=[...document.querySelectorAll("div.cursor-pointer,[role=button],button")].find(el=>match.test((el.textContent||"").trim())||match.test((el.getAttribute("aria-label")||"").trim()));if(keyEl){keyEl.click();return true;}}
 }
 // Linkaiwu uses ordinary text buttons (e.g. <button>G</button>), not data-key buttons.
 if(SITE.id==="linkaiwu-archive"){
  const label=upper==="ENTER"?/^(enter|↵|⏎)$/i:upper==="BACKSPACE"?/^(backspace|delete|del|←|⌫|⌧)$/i:/^[A-Z]$/.test(upper)?new RegExp("^"+upper+"$","i"):null;
  if(label){
   const keyButton=[...document.querySelectorAll("button")].find(x=>{
    const text=(x.textContent||"").trim();
    const aria=(x.getAttribute("aria-label")||"").trim();
    return label.test(text)||label.test(aria);
   });
   if(keyButton){keyButton.click();return true;}
  }
 }
 const b=[...document.querySelectorAll("button[data-key]")].find(x=>x.getAttribute("data-key")===target);
 if(b){b.click();return true;}
 const value=upper==="ENTER"?"Enter":upper==="BACKSPACE"?"Backspace":String(key).toLowerCase();
 const eventTarget=document.activeElement||document.body||document;
 for(const target of new Set([eventTarget,document,window])){try{target.dispatchEvent(new KeyboardEvent("keydown",{key:value,code:value.length===1?"Key"+value.toUpperCase():value,bubbles:true,cancelable:true,composed:true}));}catch{}}
 for(const target of new Set([eventTarget,document,window])){try{target.dispatchEvent(new KeyboardEvent("keyup",{key:value,code:value.length===1?"Key"+value.toUpperCase():value,bubbles:true,cancelable:true,composed:true}));}catch{}}
 return true;
}
function activeRowLetters(){
 const tiles=tileElements();
 if(!tiles||tiles.length!==30)return null;
 const rows=readBoard();
 const rowIndex=Math.min(rows?.length||0,5);
 return tiles.slice(rowIndex*5,rowIndex*5+5).map(t=>t.textContent.trim().toLowerCase()).join("");
}
async function waitFrames(n=CFG.framesPerKey){
 for(let i=0;i<n;i++)await raf();
}
async function waitForPrefix(prefix){
 const start=performance.now();
 while(performance.now()-start<CFG.keyTimeoutMs){
  const value=activeRowLetters();
  if(value!==null&&value.replace(/[^a-z]/g,"")===prefix)return true;
  await sleep(35);
 }
 return false;
}
async function verifiedKey(key,expectedPrefix){
 let lastError;
 for(let attempt=0;attempt<CFG.keyRetries;attempt++){
  await waitFrames();
  try{pressKey(key);}catch(e){lastError=e;}
  if(await waitForPrefix(expectedPrefix))return;
 }
 throw Error("Keyboard did not accept "+String(key).toUpperCase()+" after "+CFG.keyRetries+" attempts. Current row: "+(activeRowLetters()||"unavailable")+". No Enter was sent.");
}
async function typeWord(word,mode=CFG.typingMode){
 if(!/^[a-z]{5}$/.test(word))throw Error("Invalid five-letter guess.");
 let current=(activeRowLetters()||"").replace(/[^a-z]/g,"");
 if(current.length>5)throw Error("Could not read the active Wordle row.");
 // Clear any partial/stale input before typing the displayed suggestion.
 while(current.length){
  await waitFrames();pressKey("BACKSPACE");current=(activeRowLetters()||"").replace(/[^a-z]/g,"");
  if(current.length===5)throw Error("Could not clear the active row.");
 }
 // Click each on-screen key separately and wait for React to render it.
 // This prevents NYT from batching all five letter updates into one frame.
 for(let i=0;i<word.length;i++){
  const ch=word[i];
  let button=null;
  if(SITE.id==="linkaiwu-archive"){
   button=[...document.querySelectorAll("button")].find(x=>
    (x.textContent||"").trim().toUpperCase()===ch.toUpperCase()||
    (x.getAttribute("aria-label")||"").trim().toUpperCase()===ch.toUpperCase()
   );
  }else if(SITE.id==="nyt"){
   button=[...document.querySelectorAll("button[data-key]")].find(x=>
    (x.getAttribute("data-key")||"").toLowerCase()===ch
   );
  }else if(SITE.id==="strivemath"){
   button=[...document.querySelectorAll("div.cursor-pointer,[role=button],button")].find(x=>(x.textContent||"").trim().toUpperCase()===ch.toUpperCase());
  }
  if(!button)throw Error("Could not find on-screen key "+ch.toUpperCase()+" for "+SITE.label+".");
  button.click();
  const expected=word.slice(0,i+1);
  if(!await waitForPrefix(expected)){
   // NYT can ignore a synthetic on-screen click; retry as a keyboard event.
   if(SITE.id==="nyt"){
    const target=document.activeElement||document.body||document;
    for(const type of ["keydown","keyup"]){
     try{target.dispatchEvent(new KeyboardEvent(type,{key:ch,code:"Key"+ch.toUpperCase(),bubbles:true,cancelable:true,composed:true}));}catch{}
    }
   }
   if(!await waitForPrefix(expected)){
    throw Error("Keyboard did not accept "+ch.toUpperCase()+" at position "+(i+1)+". Enter was not sent.");
   }
  }
 }
 if((activeRowLetters()||"").replace(/[^a-z]/g,"")!==word)throw Error("Typed row verification failed; Enter was not sent.");
 await waitFrames();pressKey("ENTER");
 await waitFrames();
}
async function waitForBoardChange(before){
 const start=performance.now();
 while(performance.now()-start<CFG.waitMs){await sleep(100);const rows=readBoard();if(rows&&JSON.stringify(rows)!==before)return true;}
 return false;
}
async function submitGuess(word){
 const before=JSON.stringify(readBoard()||[]);
 if(candidates.length<=candidateThreshold(history)&&!candidates.some(x=>x.word===word))throw Error("SAFETY BLOCK: "+word.toUpperCase()+" is not a surviving answer.");
 if(history.some(r=>r.word===word))throw Error("SAFETY BLOCK: refusing repeated guess "+word.toUpperCase()+".");
 nextGuess=word;setNext(word);setStatus("Typing "+word.toUpperCase()+" · verifying every key");
 await typeWord(word);
 if(!await waitForBoardChange(before))throw Error("No board update detected on "+SITE.label+"; enter the displayed guess manually.");
 lastSignature="";await syncBoard();
}
async function step(){
 if(busy||destroyed)return;busy=true;
 try{await syncBoard();if(history.length>=6||history.some(r=>r.pattern==="GGGGG"))return;if(!candidates.length)throw Error("Contradiction; refusing to guess.");await submitGuess(await suggest());}
 catch(e){setStatus("Stopped: "+e.message);console.error(e);}finally{busy=false;}
}
async function autoSolve(){
 if(busy||destroyed)return;busy=true;
 try{
  await syncBoard();
  while(!destroyed&&history.length<6&&!history.some(r=>r.pattern==="GGGGG")){
   if(!candidates.length)throw Error("Contradiction; auto-solve halted.");
   await submitGuess(await suggest());
  }
 }catch(e){setStatus("Auto-solve stopped: "+e.message);console.error(e);}finally{busy=false;}
}

// Every simulated game owns its own rows and candidate pool; live state is untouched.
async function benchmark(options={}){
 if(busy)throw Error("Wait for current action to finish.");busy=true;
 const limit=Math.max(1,Math.min(answers.length,1000,Number(options.limit)||Math.min(answers.length,100)));
 const originalDepth=CFG.searchDepth,originalBeam=CFG.beamLookaheadEnabled,originalPrior=CFG.historicalPriorEnabled,started=performance.now();
 async function runPass(label,beamEnabled,priorEnabled){
  CFG.searchDepth=originalDepth;CFG.beamLookaheadEnabled=beamEnabled;CFG.historicalPriorEnabled=priorEnabled;
  const distribution=Array(7).fill(0),failures=[];let total=0,solved=0,rankCount=0,searchMs=0;
  for(let i=0;i<limit;i++){
   const target=answers[Math.floor(i*answers.length/limit)];let rows=[],pool=answers.slice(),solvedAt=0;
   for(let turn=1;turn<=6;turn++){
    let guess;
    if(turn===1)guess=byWord.get(CFG.opening);
    else{const t=performance.now(),ranked=await rankGuesses(pool,rows);searchMs+=performance.now()-t;rankCount++;guess=byWord.get(ranked[0]?.word);}
    if(!guess)break;
    const code=scoreCode(guess,target);
    if(code===242){solvedAt=turn;break;}
    rows=rows.concat([{word:guess.word,code,pattern:decode(code)}]);
    {const mask=rebuildMask(rows);pool=pool.filter(x=>matches(x,rows,mask));}
    if(!pool.length)break;
   }
   if(solvedAt){distribution[solvedAt]++;total+=solvedAt;solved++;}
   else{distribution[0]++;failures.push(target.word);}
   if(i%10===0){setStatus(label+" benchmark "+(i+1)+"/"+limit+" · "+(solved/Math.max(1,i+1)*100).toFixed(1)+"% solved so far");await sleep(0);}
  }
  return {label,beamEnabled,answerCount:limit,distribution,average:solved?total/solved:0,totalGuessesSolved:total,averageWithLossPenalty:(total+failures.length*7)/limit,lossPenalty:7,winRate:solved/limit*100,solved,sixPlusLosses:distribution[0],rankCount,searchMsPerTurn:rankCount?searchMs/rankCount:0,searchMs,failures};
 }
 try{
  const baseline=await runPass("No prior · beam OFF",false,false);
  const upgraded=await runPass("No prior · beam ON",true,false);
  const priorBaseline=await runPass("Historical prior · beam OFF",false,true);
  const priorBeam=await runPass("Historical prior · beam ON",true,true);
  const variants=[baseline,upgraded,priorBaseline,priorBeam].sort((a,b)=>(b.winRate-a.winRate)||(a.averageWithLossPenalty-b.averageWithLossPenalty)||(a.searchMsPerTurn-b.searchMsPerTurn));
  const result={version:VERSION,mode:"four-way paired strategy comparison",datasetCount:answers.length,sampleCount:limit,elapsedMs:Math.round(performance.now()-started),baseline,upgraded,priorBaseline,priorBeam,variants:variants.map(x=>({label:x.label,average:x.average,winRate:x.winRate,distribution:x.distribution,searchMsPerTurn:x.searchMsPerTurn})),deltaAverage:upgraded.average-baseline.average,deltaSixPlusLosses:upgraded.sixPlusLosses-baseline.sixPlusLosses,deltaSearchMsPerTurn:upgraded.searchMsPerTurn-baseline.searchMsPerTurn,completedAt:new Date().toISOString()};
  try{localStorage.setItem("wordbot-diamond-full-accuracy-v1",JSON.stringify(result));result.saved=true;}catch(e){result.saved=false;result.storageError=e.message;}
  renderBenchmark(result);
  console.table(variants.map(x=>({strategy:x.label,average:x.average,losses:x.sixPlusLosses,msPerTurn:x.searchMsPerTurn,winRate:x.winRate})));
   console.log("WordBot four-way strategy benchmark",result);
   setStatus("Beam comparison complete · "+upgraded.winRate.toFixed(2)+"% solved · "+upgraded.average.toFixed(3)+" guesses average");
  return result;
 }finally{CFG.searchDepth=originalDepth;CFG.beamLookaheadEnabled=originalBeam;CFG.historicalPriorEnabled=originalPrior;busy=false;}
}

async function benchmarkSpeed(options={}){
 if(busy)throw Error("Wait for current action to finish.");
 busy=true;
 const durationMs=Math.max(1000,Math.min(60000,Number(options.durationMs)||49000));
 const started=performance.now(),deadline=started+durationMs;
 let games=0,totalGuesses=0,wins=0,answerIndex=0;
 const distribution=Array(7).fill(0);
 const poolScratch=[];
 try{
  // Benchmark the fast, one-ply scoring pipeline used by WordBot.
  // Recursive lookahead is deliberately disabled so this measures raw
  // complete-game throughput, not the separate 5-second search budget.
  while(performance.now()<deadline){
   const target=answers[answerIndex++%answers.length];
   let rows=[],pool=answers.slice(),solvedAt=0;
   for(let turn=1;turn<=6;turn++){
    let guess;
    if(turn===1)guess=byWord.get(CFG.opening);
    else{
     const ranked=[];
     const used=new Set(rows.map(r=>r.word));
     let options=guessDictionary.filter(w=>!used.has(w.word));
     // Evaluate all legal guesses, including information-only words, on every move.
     for(const g of options)ranked.push(evalOne(g,pool));
     ranked.sort((a,b)=>rankCompare(a,b,6-rows.length));
     guess=byWord.get(ranked[0]?.word);
    }
    if(!guess)break;
    totalGuesses++;
    const code=scoreCode(guess,target);
    if(code===242){solvedAt=turn;break;}
    rows.push({word:guess.word,code,pattern:decode(code)});
    {const mask=rebuildMask(rows);pool=pool.filter(a=>matches(a,rows,mask));}
    if(!pool.length)break;
   }
   games++;
   if(solvedAt){wins++;distribution[solvedAt]++;}
   else distribution[0]++;
   if((games&3)===0){
    setStatus("49-second speed test · "+games+" games · "+((performance.now()-started)/1000).toFixed(1)+"s");
    await new Promise(resolve=>setTimeout(resolve,0));
   }
  }
  const elapsedMs=performance.now()-started;
  const result={mode:"one-ply full-game simulation",durationMs:Math.round(elapsedMs),games,totalGuesses,gamesPerSecond:games/(elapsedMs/1000),averageGuessesPerGame:wins?totalGuesses/games:0,winRate:wins/games*100,distribution,answerDataset:answers.length};
  result.completedAt=new Date().toISOString();
  try{
   const key="wordbot-diamond-benchmark-history-v1";
   const previous=JSON.parse(localStorage.getItem(key)||"[]");
   const history=Array.isArray(previous)?previous:[];
   history.push(result);
   localStorage.setItem(key,JSON.stringify(history.slice(-20)));
   localStorage.setItem("wordbot-diamond-last-benchmark-v1",JSON.stringify(result));
   result.saved=true;
  }catch(storageError){result.saved=false;result.storageError=storageError.message;}
  console.log("WordBot 49-second speed benchmark (saved locally when storage is available)",result);
  setStatus("49s test complete · "+result.gamesPerSecond.toFixed(1)+" games/sec · "+(result.saved?"saved":"not saved"));
  return result;
 }finally{busy=false;}
}

async function benchmarkOpenings(options={}){
 if(busy)throw Error("Wait for current action to finish.");busy=true;
 const sample=Math.max(10,Math.min(answers.length,Number(options.limit)||150));
 const openings=(options.openings||["salet","crane","trace","slate","raise","arise","stare","soare","roate","tares","rates","tears","later","irate"]).map(x=>String(x).toLowerCase()).filter((x,i,a)=>byWord.has(x)&&a.indexOf(x)===i);
 const results=[];
 try{for(const opening of openings){let total=0,wins=0,dist=Array(7).fill(0),failures=[];for(let i=0;i<sample;i++){const target=answers[Math.floor(i*answers.length/sample)];let pool=answers.slice(),rows=[],solvedAt=0;for(let turn=1;turn<=6;turn++){let guess;if(turn===1)guess=byWord.get(opening);else{const ranked=await rankGuesses(pool,rows);guess=byWord.get(ranked[0]?.word);}if(!guess)break;const code=scoreCode(guess,target);if(code===242){solvedAt=turn;break;}rows.push({word:guess.word,code,pattern:decode(code)});{const mask=rebuildMask(rows);pool=pool.filter(a=>matches(a,rows,mask));}if(!pool.length)break;}if(solvedAt){wins++;total+=solvedAt;dist[solvedAt]++;}else{dist[0]++;failures.push(target.word);}}results.push({opening,sample,wins,losses:sample-wins,winRate:wins/sample*100,average:wins?total/wins:null,averageWithLossPenalty:(total+failures.length*7)/sample,lossPenalty:7,distribution:dist,failures});setStatus("Opening benchmark · "+opening+" complete");await sleep(0);}}finally{busy=false;}
 results.sort((a,b)=>(b.winRate-a.winRate)||((a.average??99)-(b.average??99)));
 if(results.length&&CFG.adaptiveOpeningEnabled&&options.applyBest!==false){const best=results[0];CFG.opening=best.opening;strategyMemory.bestOpening=best.opening;strategyMemory.openingResults.push({opening:best.opening,sample:best.sample,average:best.average,winRate:best.winRate,completedAt:new Date().toISOString()});strategyMemory.openingResults=strategyMemory.openingResults.slice(-30);saveStrategyMemory();setStatus("Adaptive opener selected · "+best.opening.toUpperCase()+" · "+(best.average??0).toFixed(3)+" average");}
 console.table(results);return results;
}

async function calibrate(options={}){
 if(busy)throw Error("Wait for current action to finish.");busy=true;
 const samples=Math.max(10,Math.min(500,Number(options.samples)||40)),observations=[],probes=["salet","crane","trace","slate"];
 try{
  for(let i=0;i<samples;i++){
   const target=answers[(i*97)%answers.length];let pool=answers.slice();
   for(const probe of probes){
    if(pool.length<=1)break;
    const guesses=pool.map(g=>evalOne(g,pool)).sort((a,b)=>b.points-a.points).slice(0,12);
    for(const guess of guesses){
     const g=byWord.get(guess.word),targetCode=scoreCode(g,target);
     let realized=0;for(const answer of pool)if(scoreCode(g,answer)===targetCode)realized++;
     observations.push({predicted:guess.expectedRemaining,realized,absoluteError:Math.abs(guess.expectedRemaining-realized),candidates:pool.length});
    }
    const p=byWord.get(probe);if(!p)continue;const code=scoreCode(p,target);if(code===242)break;
    pool=pool.filter(a=>scoreCode(p,a)===code);
   }
   if(i%5===0){setStatus("Scoring calibration "+(i+1)+"/"+samples);await sleep(0);}
  }
 }finally{busy=false;}
 const mae=observations.length?observations.reduce((s,x)=>s+x.absoluteError,0)/observations.length:0;
 const buckets=[{label:"1–5 candidates",min:1,max:5},{label:"6–20 candidates",min:6,max:20},{label:"21–100 candidates",min:21,max:100},{label:"101+ candidates",min:101,max:Infinity}].map(b=>{const rows=observations.filter(x=>x.candidates>=b.min&&x.candidates<=b.max);return {range:b.label,count:rows.length,meanPredicted:rows.length?rows.reduce((v,x)=>v+x.predicted,0)/rows.length:0,meanRealized:rows.length?rows.reduce((v,x)=>v+x.realized,0)/rows.length:0,mae:rows.length?rows.reduce((v,x)=>v+x.absoluteError,0)/rows.length:0};});
 const result={samples,observations:observations.length,meanAbsoluteError:mae,calibrationBuckets:buckets,interpretation:"Mean absolute error between predicted and realized feedback-bucket sizes. Lower is better; this is diagnostic, not a guarantee of game accuracy.",completedAt:new Date().toISOString()};
 console.log("WordBot scoring calibration",result);return result;
}

async function strategyEvolution(options={}){
 if(busy)throw Error("Wait for current action to finish.");
 const sample=Math.max(10,Math.min(answers.length,500,Number(options.limit)||150));
 const openings=options.openings||["salet","crane","trace","slate","raise","arise","stare","soare","roate","tares","rates","tears","later","irate"];
 const tested=await benchmarkOpenings({limit:sample,openings,applyBest:false});
 const ranked=tested.slice().sort((a,b)=>b.winRate-a.winRate||a.averageWithLossPenalty-b.averageWithLossPenalty);
 const result={mode:"paired opening-strategy evolution",sample,strategiesTested:ranked.length,best:ranked[0]||null,runnerUp:ranked[1]||null,margin:ranked.length>1?ranked[1].averageWithLossPenalty-ranked[0].averageWithLossPenalty:null,applied:false,completedAt:new Date().toISOString()};
 strategyMemory.latestEvolution={sample,best:result.best?.opening||null,average:result.best?.average??null,winRate:result.best?.winRate??null,completedAt:result.completedAt};saveStrategyMemory();
 console.log("WordBot strategy evolution (candidate only; not auto-applied)",result);return result;
}
async function researchLab(options={}){
 const tests=selfTest(),failures=tests.filter(x=>!x.pass);
 const calibration=await calibrate({samples:options.calibrationSamples||40});
 const result={version:VERSION,regression:{passed:tests.length-failures.length,total:tests.length,failures},calibration,openingEvolutionAvailable:true,deepEndgame:{exactCandidateLimit:CFG.exactCandidateLimit,beamCandidateLimit:CFG.beamCandidateLimit,beamDeepCandidateLimit:CFG.beamDeepCandidateLimit,searchTimeMs:CFG.searchTimeMs,description:"Exact search for small candidate sets plus bounded beam lookahead for larger endgames."},benchmark:{maxSample:Math.min(1000,answers.length),datasetSize:answers.length},recommendation:failures.length?"Fix regression failures before accuracy testing.":"Run paired 100/500/1000-answer accuracy tests; keep the best strategy only after repeatable results.",completedAt:new Date().toISOString()};
 strategyMemory.lastResearchLab={passed:result.regression.passed,total:result.regression.total,completedAt:result.completedAt};saveStrategyMemory();
 console.log("DIAMOND RESEARCH LAB",result);setStatus("Research Lab complete · "+result.regression.passed+"/"+result.regression.total+" tests passed");return result;
}

function selfTest(){
 const assert=(condition,message)=>{if(!condition)throw Error(message);};
 const tests=[],check=(name,fn)=>{try{fn();tests.push({test:name,pass:true});}catch(e){tests.push({test:name,pass:false,error:e.message});}};
 check("duplicate-letter feedback",()=>{const g=record("allee"),a=record("apple");assert(decode(scoreCode(g,a))==="GYBBG","Expected GYBBG for ALLEE vs APPLE.");});
 check("feedback encode/decode",()=>{for(const p of ["GGGGG","BBBBB","GYBYG","YYBBB"])assert(decode(encode(p))===p,"Round-trip failed: "+p);});
 check("packed scorer matches duplicate-letter reference",()=>{const reference=(g,a)=>{const counts=new Uint8Array(26);let code=0;for(let i=0;i<5;i++){if(g[i]===a[i])code+=2*P[i];else counts[a[i]]++;}for(let i=0;i<5;i++){if(g[i]===a[i])continue;if(counts[g[i]]){code+=P[i];counts[g[i]]--;}}return code;};for(const g of ["allee","eerie","sassy","salet","array"])for(const a of ["apple","eagle","assay","rarer","allee"])assert(rawScoreCode(record(g),record(a))===reference(g.split("").map(x=>x.charCodeAt(0)-97),a.split("").map(x=>x.charCodeAt(0)-97)),"Packed scoring mismatch: "+g+" / "+a);});
 check("position masks preserve letter positions",()=>{const w=record("salet");assert(w.positions[18]===1&&w.positions[0]===2&&w.positions[11]===4,"Position mask incorrect.");});
 check("candidate exhaustion stays empty",()=>{const impossible=[{word:"zzzzz",pattern:"GGGGG",code:242}];assert(filterCandidates(impossible).length===0,"Impossible row did not exhaust answers.");});
 check("PUFFY duplicate-letter scoring",()=>{const g=record("puffy"),a=record("puffy");assert(decode(rawScoreCode(g,a))==="GGGGG","PUFFY exact match failed.");const g2=record("puffy"),a2=record("puppy");assert(decode(rawScoreCode(g2,a2))==="GGBBG","PUFFY/PUPPY duplicate handling failed.");});
 check("adaptive ranking prefers entropy early",()=>{const a={entropy:2,expectedRemaining:3,worst:3,efficiency:0,points:1,candidate:false},b={entropy:1,expectedRemaining:1,worst:1,efficiency:1,points:99,candidate:true};assert(rankCompare(a,b,6)<0,"Early-game ranking did not prioritise entropy over EFF.");});
 check("adaptive ranking prioritises worst late",()=>{const a={entropy:1,expectedRemaining:2,worst:1,efficiency:0,points:0,candidate:false},b={entropy:3,expectedRemaining:2,worst:2,efficiency:1,points:99,candidate:true};assert(rankCompare(a,b,2)<0,"Late-game ranking did not prioritise worst case over EFF.");});
 check("EFF breaks only strategic ties",()=>{const a={entropy:2,expectedRemaining:2,worst:2,efficiency:1,points:0,candidate:false},b={entropy:2,expectedRemaining:2,worst:2,efficiency:0,points:999,candidate:false};assert(rankCompare(a,b,6)<0,"EFF did not beat points when W/H/E were tied.");});
 check("lookahead ranking is separate from heuristic Points",()=>{const a={searchMetric:1,expectedTurns:1,worstTurns:1,entropy:2,expectedRemaining:1,worst:1,efficiency:0,points:12,candidate:false},b={searchMetric:2,expectedTurns:2,worstTurns:2,entropy:2,expectedRemaining:1,worst:1,efficiency:0,points:9999,candidate:false};assert(rankCompare(a,b,6)<0,"Lookahead metric did not outrank inflated heuristic Points.");assert(a.points===12&&b.points===9999,"Lookahead ranking mutated heuristic Points.");});
 check("historical answers are included in active pool",()=>{assert(historicalSet.has("sappy"),"SAPPY missing from historical archive.");assert(answerSet.has("sappy"),"Historical SAPPY missing from active answer pool.");});
 check("every possible answer is available as a guess",()=>{for(const answer of answers)assert(guessDictionary.some(g=>g.word===answer.word),"Answer missing from legal guess pool: "+answer.word);});
 check("answer efficiency recognises all possible answers",()=>{const g=byWord.get(answerWords[0]);assert(g.answer&&evalOne(g,[g]).efficiency===1,"Possible answer was not given answer efficiency.");});
 check("current answer stays in active pool",()=>{assert(answerWords.length>0,"Active answer pool is empty.");assert(answers.every(a=>answerSet.has(a.word)),"An active answer is missing from the answer set.");});
  check("8.7 advanced metrics are bounded",()=>{const pool=["catch","hatch","match","watch"].map(record),guess=record("watch"),m=advancedMetrics(guess,pool,[]);for(const k of ["pair","snd","bal","cert"])assert(Number.isFinite(m[k])&&m[k]>=0&&m[k]<=100,"Invalid "+k+" metric.");assert(m.snd>0,"Same-ending distinction did not detect a separated pair.");assert(m.cov===5&&m.rep===0,"Letter coverage/repetition incorrect.");});
 check("adaptive strategy profiles cover all game phases",()=>{assert(strategyProfile(120,6).phase==="opening","Opening profile missing.");assert(strategyProfile(20,4).phase==="midgame","Midgame profile missing.");assert(strategyProfile(4,2).phase==="endgame","Endgame profile missing.");});
 check("historical prior groups cover the active answer pool",()=>{assert(Object.values(answerBook.groupShares).every(x=>Number.isFinite(x)&&x>0),"Historical group shares are invalid.");assert(Object.values(priorGroupCounts).reduce((a,b)=>a+b,0)===answers.length,"Prior group counts do not cover the answer pool.");assert(answers.every(a=>Number.isFinite(a.prior)&&a.prior>0),"An answer has no prior.");});
 check("opening word exists",()=>assert(byWord.has(CFG.opening),"SALET unavailable."));
 console.table(tests);return tests;
}

const style=document.createElement("style");style.id="wordbot-v6-style";
style.textContent=[
"#wordbot-v6{position:fixed;top:80px;right:18px;width:490px;max-width:calc(100vw - 24px);z-index:999999;background:#10141f;color:#eaf2ff;border:1px solid #34445f;border-radius:14px;box-shadow:0 12px 45px #0009;font:13px system-ui;overflow:hidden}",
"#wordbot-v6 *{box-sizing:border-box}#wordbot-v6 header{padding:12px;background:#18243a;cursor:move;font-weight:850;color:#64caff;display:flex;justify-content:space-between}",
"#wordbot-v6 main{padding:12px}#wordbot-v6 button{background:#243752;color:white;border:1px solid #405a7d;border-radius:7px;padding:7px 9px;cursor:pointer;font-weight:650;margin:3px 2px}",
"#wordbot-v6 button:hover{background:#34577e}#wordbot-v6 .primary{background:#087db4}#wordbot-v6 .muted{color:#9fb1cc}",
"#wordbot-v6 .next{font-size:26px;color:#5bd1ff;font-weight:900;padding:8px 0;letter-spacing:3px}",
"#wordbot-v6 .list{max-height:115px;overflow:auto;display:none;background:#0b101a;padding:7px;border-radius:7px;word-break:break-word}",
"#wordbot-v6 .rank{display:flex;justify-content:space-between;gap:8px;border-bottom:1px solid #29374b;padding:5px 0;font-size:10px;flex-wrap:wrap}#wordbot-v6 .rank span{flex:1;min-width:230px;line-height:1.55}",
"#wordbot-v6 label{display:flex;gap:7px;align-items:center}#wordbot-v6 #wb-status{overflow-wrap:anywhere}",
"#wordbot-v6 .accuracy{margin-top:10px;padding:9px;background:#0b101a;border:1px solid #29374b;border-radius:8px}",
"#wordbot-v6 .accuracy-head,.accuracy-row{display:flex;justify-content:space-between;gap:8px;padding:3px 0;font-size:11px}",
"#wordbot-v6 .accuracy-head b{font-size:16px;color:#65e6a2}#wordbot-v6 .accuracy-bar{height:7px;background:#29374b;border-radius:9px;overflow:hidden;margin:5px 0}#wordbot-v6 .accuracy-bar i{display:block;height:100%;background:#35c98b}"
].join("");document.head.appendChild(style);
const hud=document.createElement("section");hud.id="wordbot-v6";
hud.innerHTML=[
'<header id="wb-drag"><span>💎 WORDBOT DIAMOND v8.7 BETA</span><span id="wb-close" style="cursor:pointer">×</span></header>',
'<main><div class="muted">Surviving answer candidates</div><div id="wb-count" style="font-size:22px;font-weight:850">—</div>',
'<button id="wb-expand">Show candidates</button><div class="list" id="wb-candidates"></div>',
'<div class="muted" style="margin-top:10px">NEXT GUESS</div><div class="next" id="wb-next">SALET</div>',
'<div class="muted" id="wb-status">Loading dictionaries…</div>',
'<div style="margin-top:8px"><button class="primary" id="wb-step">Step</button><button id="wb-auto">Auto-Solve</button></div>',
'<div class="accuracy"><b>FULL ANSWER-SET ACCURACY</b><div id="wb-accuracy" style="margin-top:6px"></div><button class="primary" id="wb-bench">Compare 100 answers</button></div>',
'<label style="margin-top:8px"><input type="checkbox" id="wb-hard"> Hard Mode</label>',
'<label style="margin-top:6px"><input type="checkbox" id="wb-beam" checked> 9–40 beam lookahead</label>',
'<label style="margin-top:6px"><input type="checkbox" id="wb-paced"> Verify every key (2-frame pacing)</label>',
'<div style="font-weight:800;margin-top:12px">Top guesses</div><div id="wb-rankings"></div><button id="wb-opener">Benchmark & select opener</button><button id="wb-evolve">Strategy Evolution</button><button id="wb-lab">Research Lab</button><button id="wb-500">Benchmark 500</button><button id="wb-1000">Benchmark 1000</button><button id="wb-coach">Strategy Coach</button><div class="muted" id="wb-coach-result"></div><button id="wb-tests">Run regression tests</button></main>'
].join("");document.body.appendChild(hud);
hud.querySelector("#wb-expand").onclick=()=>{const x=hud.querySelector("#wb-candidates");x.style.display=x.style.display==="block"?"none":"block";};
hud.querySelector("#wb-step").onclick=step;hud.querySelector("#wb-auto").onclick=autoSolve;
hud.querySelector("#wb-bench").onclick=()=>benchmark({limit:100}).catch(e=>setStatus(e.message));
hud.querySelector("#wb-tests").onclick=selfTest;
hud.querySelector("#wb-opener").onclick=()=>benchmarkOpenings({limit:150,applyBest:true}).catch(e=>setStatus("Opening benchmark: "+e.message));
hud.querySelector("#wb-evolve").onclick=()=>strategyEvolution({limit:150}).catch(e=>setStatus("Strategy evolution: "+e.message));
hud.querySelector("#wb-lab").onclick=()=>researchLab({calibrationSamples:40}).catch(e=>setStatus("Research Lab: "+e.message));
hud.querySelector("#wb-500").onclick=()=>benchmark({limit:500}).catch(e=>setStatus("500-answer benchmark: "+e.message));
hud.querySelector("#wb-1000").onclick=()=>benchmark({limit:1000}).catch(e=>setStatus("1000-answer benchmark: "+e.message));
hud.querySelector("#wb-coach").onclick=()=>{try{const r=strategyCoach();if(!r.available)setStatus(r.message);else{setStatus((r.trap?"Trap detected · ":"Coach recommends ")+r.word.toUpperCase());console.table(r.top);}}catch(e){setStatus("Strategy Coach: "+e.message);}};
hud.querySelector("#wb-hard").onchange=e=>{hardMode=e.target.checked;suggest().then(setNext).catch(x=>setStatus(x.message));};
hud.querySelector("#wb-beam").onchange=e=>{CFG.beamLookaheadEnabled=e.target.checked;nextGuess=null;nextForSignature="";suggest().then(setNext).catch(x=>setStatus(x.message));setStatus("9–40 beam lookahead "+(CFG.beamLookaheadEnabled?"enabled":"disabled"));};
hud.querySelector("#wb-paced").checked=true;hud.querySelector("#wb-paced").onchange=e=>{e.target.checked=true;setStatus("Every key is verified before the next is sent");};
hud.querySelector("#wb-close").onclick=()=>window.WordBot?.destroy();
let drag=null;const header=hud.querySelector("#wb-drag");
header.addEventListener("pointerdown",e=>{if(e.target.id==="wb-close")return;const r=hud.getBoundingClientRect();drag={x:e.clientX-r.left,y:e.clientY-r.top};header.setPointerCapture(e.pointerId);});
header.addEventListener("pointermove",e=>{if(!drag)return;hud.style.left=(e.clientX-drag.x)+"px";hud.style.top=(e.clientY-drag.y)+"px";hud.style.right="auto";});
header.addEventListener("pointerup",()=>drag=null);header.addEventListener("pointercancel",()=>drag=null);

createWorker();
observer=new MutationObserver(()=>{clearTimeout(scanTimer);scanTimer=setTimeout(()=>{if(!busy&&!destroyed)syncBoard().catch(e=>setStatus(e.message));},350);});
observer.observe(document.body,{subtree:true,childList:true,attributes:true,characterData:true});
window.WordBot={
 version:VERSION,site:{...SITE},config:CFG,strategyMemory,saveStrategyMemory,strategyProfile,stats:{FREQ:"small frequency tie-break from remaining-answer letter and position frequencies",PAIR:"distinguished answer-pair percentage",SND:"weighted same-ending pair distinction",ISO:"singleton feedback groups",BAL:"normalised feedback entropy",COLL:"colliding answer-pair count",UNIQ:"unique feedback patterns",SPLIT:"largest-group reduction",COV:"distinct letters tested",REP:"repeated letter count",GRY:"average grey tiles",ABS:"average confirmed absent letters",NEW:"previously untested letters",CERT:"percentage of answers isolated by feedback",DEPTH:"lookahead expected/worst turns"},decisionLog,diagnose,benchmarkOpenings,calibrate,strategyEvolution,researchLab,
 get lastBenchmark(){try{return JSON.parse(localStorage.getItem("wordbot-diamond-last-benchmark-v1")||"null");}catch(e){return null;}},
 get benchmarkHistory(){try{return JSON.parse(localStorage.getItem("wordbot-diamond-benchmark-history-v1")||"[]");}catch(e){return []; }},get fullAccuracy(){try{return JSON.parse(localStorage.getItem("wordbot-diamond-full-accuracy-v1")||"null");}catch(e){return null;}},get searchWorkers(){return workers.length;},answerBook:{date:answerBook.date,count:answerWords.length,historicalCount:historicalSet.size,historicalCoverage:{from:"2021-06-19",through:"2026-12-11"},scheduled:answerBook.scheduled},historicalPrior:{window:answerBook.historyWindow,groupShares:answerBook.groupShares,recentCounts:answerBook.recentGroups,candidateGroupCounts:priorGroupCounts,method:"180-answer rolling three-group empirical prior with additive smoothing"},suggest,step,autoSolve,syncBoard,benchmark,benchmarkSpeed,selfTest,strategyCoach,pressKey,typeWord,
 score:(g,a)=>decode(scoreCode(byWord.get(g),byWord.get(a))),
 get candidates(){return candidates.map(x=>x.word);},get history(){return history.map(x=>({...x}));},
 get rankings(){return rankings.map(x=>({...x}));},get decisionHistory(){return decisionLog.map(x=>({...x}));},get hardMode(){return hardMode;},
 set hardMode(v){hardMode=!!v;hud.querySelector("#wb-hard").checked=hardMode;},
 get typingMode(){return "verified-raf";},
 set typingMode(v){if(v!=="verified-raf")throw Error("v6.5 uses verified typing.");CFG.typingMode=v;},
 destroy(){
  destroyed=true;observer?.disconnect();clearTimeout(scanTimer);
  for(const j of pending.values()){clearTimeout(j.timeout);j.reject(Error("WordBot destroyed."));}pending.clear();
  workers.forEach(w=>w.terminate());workers=[];if(workerURL)URL.revokeObjectURL(workerURL);hud.remove();style.remove();delete window.WordBot;
  console.log("WordBot Diamond v8.7 beta stopped.");
 }
};
render();
try{renderBenchmark(JSON.parse(localStorage.getItem("wordbot-diamond-full-accuracy-v1")||"null"));}catch(e){renderBenchmark(null);}
syncBoard().then(()=>{setStatus("v8.7 beta ready · "+SITE.label+(SITE.date?" · "+SITE.date:"")+" · "+candidates.length+" answers · "+(workers.length?workers.length+" search workers":"Worker fallback"));console.log("%c💎 WORDBOT DIAMOND v8.7 BETA READY","font-size:22px;color:#00caff;font-weight:bold");console.log("WordBot.suggest(), .step(), .autoSolve(), .benchmark(), .benchmarkOpenings({limit:150}), .strategyEvolution({limit:150}), .researchLab(), .calibrate({samples:40}), .benchmarkSpeed({durationMs:49000}), .diagnose(), .lastBenchmark, .benchmarkHistory, .selfTest(), .decisionHistory, .destroy()");
})
.catch(e=>setStatus("Startup: "+e.message));
})().catch(e=>console.error("WordBot Diamond v6.5 failed:",e));