// GeoNames postal code data (CC BY 4.0), see /postal/README.md.
export const POSTAL_COUNTRIES='AT BE BG CH CZ DE DK EE ES FI FR GB HR HU IE IT LT LU LV NL NO PL PT RO SE SI SK'.split(' ');
const cache=new Map();
const normalize=v=>String(v||'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/ł/g,'l').replace(/ø/g,'o').replace(/đ|ð/g,'d').replace(/ß/g,'ss').trim().replace(/\s+/g,' ');
const compact=v=>normalize(v).replace(/[^a-z0-9]/g,'');
const aliases={'париж':'Paris','paryz':'Paris','парис':'Paris','варшава':'Warszawa','warsaw':'Warszawa','берлин':'Berlin','берлін':'Berlin','милан':'Milano','milan':'Milano','мілан':'Milano','прага':'Praha','prague':'Praha','венa':'Wien','вена':'Wien','будапешт':'Budapest','vienna':'Wien','мюнхен':'München','munich':'München','rome':'Roma','рим':'Roma','лиф':'Lyon','лион':'Lyon','lyon':'Lyon','брюссель':'Bruxelles','brussels':'Bruxelles','брюссель':'Bruxelles','мадрид':'Madrid','барселона':'Barcelona','лондон':'London'};
async function rows(cc){if(!cache.has(cc))cache.set(cc,(async()=>{const r=await fetch('/postal/'+cc+'.bin');if(!r.ok||!r.body)throw Error('Postal data not available');return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).json();})().catch(err=>{cache.delete(cc);throw err;}));return cache.get(cc);}

const cityIndices=new WeakMap();
function cityIndex(records){
  if(cityIndices.has(records))return cityIndices.get(records);
  const groups=new Map();
  for(const [postcode,city,region] of records){
    const norm=normalize(city);if(!norm)continue;
    const key=norm;
    if(!groups.has(key))groups.set(key,{norm,city,entries:[]});
    groups.get(key).entries.push({postcode,city,region});
  }
  const index=[...groups.values()];cityIndices.set(records,index);return index;
}
const cityLetters=v=>normalize(v).replace(/[^\p{L}\p{N}]/gu,'');
/* Optimal string alignment distance: one misplaced, missing, surplus or swapped letter. */
function editDistance(a,b,limit){
  if(Math.abs(a.length-b.length)>limit)return limit+1;
  let previous=Array.from({length:b.length+1},(_,i)=>i),before=null;
  for(let i=1;i<=a.length;i++){
    const current=[i];let min=i;
    for(let j=1;j<=b.length;j++){
      const cost=a[i-1]===b[j-1]?0:1;
      let d=Math.min(previous[j]+1,current[j-1]+1,previous[j-1]+cost);
      if(before&&j>1&&a[i-1]===b[j-2]&&a[i-2]===b[j-1])d=Math.min(d,before[j-2]+1);
      current[j]=d;min=Math.min(min,d);
    }
    if(min>limit)return limit+1;
    before=previous;previous=current;
  }
  return previous[b.length];
}
export const POSTAL_RESULT_LIMIT=180;
export function queryPostalRows(dataset, query, country='', limit=POSTAL_RESULT_LIMIT){
  let raw=String(query||'').trim();
  const pref=raw.match(/^([A-Z]{2})\s+(?=\S)/i);
  if(pref&&POSTAL_COUNTRIES.includes(pref[1].toUpperCase())){country=pref[1].toUpperCase();raw=raw.slice(pref[0].length);}
  country=String(country||'').toUpperCase();
  const term=normalize(aliases[normalize(raw)]||raw);if(term.length<2)return [];
  const codeTerm=compact(term),isCode=/\d/.test(term)&&!/[а-яіїє]/iu.test(term);
  const max=Math.min(300,Math.max(1,Number(limit)||POSTAL_RESULT_LIMIT));
  const sources=Object.entries(dataset).filter(([cc,records])=>(!country||cc===country)&&Array.isArray(records));
  const result=[],seen=new Set();
  function add(cc,entry,score,suggested=false){
    const {postcode,city,region}=entry,key=cc+'|'+postcode+'|'+city;
    if(seen.has(key)||result.length>=max)return;
    seen.add(key);result.push({country:cc,postcode,city,region,score,suggested});
  }
  if(isCode){
    const exact=[],prefix=[];
    for(const [cc,records] of sources)for(const [postcode,city,region] of records){
      const code=compact(postcode);if(code===codeTerm)exact.push([cc,{postcode,city,region}]);else if(code.startsWith(codeTerm))prefix.push([cc,{postcode,city,region}]);
    }
    const compare=(a,b)=>a[0].localeCompare(b[0])||a[1].postcode.localeCompare(b[1].postcode,undefined,{numeric:true})||a[1].city.localeCompare(b[1].city);
    for(const [cc,entry] of exact.sort(compare))add(cc,entry,0);
    for(const [cc,entry] of prefix.sort(compare))add(cc,entry,3);
    return result;
  }
  let exact=[],prefix=[],partial=[],fuzzy=[];
  const termLetters=cityLetters(term);
  for(const [cc,records] of sources)for(const group of cityIndex(records)){
    const c=group.norm,item={cc,group,score:0};
    if(c===term)exact.push(item);
    else if(c.startsWith(term))prefix.push({...item,score:10+Math.min(20,c.length-term.length)});
    else if(c.split(/[\s\-/,]+/).some(word=>word.startsWith(term)))partial.push({...item,score:35});
  }
  // Typo suggestions only after real matches are evaluated. Compare unique city
  // names, not tens of duplicate postal codes. Never silently replace the input.
  if(termLetters.length>=4&&exact.length===0&&prefix.length+partial.length<10){
    const threshold=termLetters.length>=10?3:termLetters.length>=7?2:1;
    for(const [cc,records] of sources)for(const group of cityIndex(records)){
      const c=group.norm;if(c===term||c.startsWith(term)||c.split(/[\s\-/,]+/).some(word=>word.startsWith(term)))continue;
      const letters=cityLetters(c);
      if(Math.abs(letters.length-termLetters.length)>threshold)continue;
      const d=editDistance(termLetters,letters,threshold);
      if(d<=threshold)fuzzy.push({cc,group,score:60+d*10+Math.abs(letters.length-termLetters.length),suggested:true});
    }
  }
  const compareGroup=(a,b)=>a.score-b.score||a.cc.localeCompare(b.cc)||a.group.norm.localeCompare(b.group.norm);
  exact.sort(compareGroup);prefix.sort(compareGroup);partial.sort(compareGroup);fuzzy.sort(compareGroup);
  // Exact city first, then diversify prefix matches rather than filling the
  // entire result with one town's postcodes. Round-robin all remaining codes.
  const sortedEntries=group=>group.entries.slice().sort((a,b)=>a.postcode.localeCompare(b.postcode,undefined,{numeric:true})||a.city.localeCompare(b.city));
  const emit=(groups,roundRobin)=>{
    const entries=groups.map(g=>({...g,entries:sortedEntries(g.group)}));
    if(!roundRobin){for(const g of entries)for(const entry of g.entries)add(g.cc,entry,g.score,Boolean(g.suggested));return;}
    let more=true;
    for(let i=0;more&&result.length<max;i++){
      more=false;
      for(const g of entries){if(g.entries[i]){more=true;add(g.cc,g.entries[i],g.score,Boolean(g.suggested));}}
    }
  };
  emit(exact,false);
  // Show the best city from each group immediately, then cycle across remaining postal codes.
  const secondary=[...prefix,...partial,...fuzzy];
  emit(secondary,true);
  return result;
}
let listId=0;
export function attachPostalSuggestions(field,countryField){
  const list=document.createElement('select');list.className='postal-options';list.size=8;list.id='postal-suggestions-'+(++listId);
  list.setAttribute('aria-label','Postal code suggestions');list.hidden=true;field.after(list);
  const status=document.createElement('small');status.className='rate-note postal-status';status.textContent='Verified postcode suggestions · GeoNames';field.after(status);
  let timer,seq=0,dead=false,selecting=false;
  const hide=()=>{list.hidden=true;};
  const choose=()=>{if(!list.value)return;selecting=true;field.value=list.value;hide();status.textContent='Selected verified postal code · GeoNames';field.dispatchEvent(new Event('input',{bubbles:true}));selecting=false;};
  list.addEventListener('change',choose);
  const keydown=e=>{if(e.key==='Escape'){hide();if(e.target===list)field.focus();}else if(e.key==='ArrowDown'&&e.target===field&&!list.hidden){e.preventDefault();list.focus();}};
  const outside=e=>{if(e.target!==field&&e.target!==list&&!list.contains(e.target))hide();};
  function schedule(){
    if(selecting)return;clearTimeout(timer);
    const query=field.value.trim(),country=countryField?.value.toUpperCase().trim()||'',ticket=++seq;
    list.replaceChildren();hide();
    // A fully written code plus city is already ready to validate/route.
    if(query.length<2||/^([A-Z]{2})\s+\d[\d -]+\s+\p{L}/u.test(query))return;
    timer=setTimeout(async()=>{
      try{
        status.textContent='Looking up postal codes…';
        let tags=country?[country]:POSTAL_COUNTRIES;
        const match=query.match(/^([A-Z]{2})\s+/i);
        if(match&&POSTAL_COUNTRIES.includes(match[1].toUpperCase()))tags=[match[1].toUpperCase()];
        tags=tags.filter(c=>POSTAL_COUNTRIES.includes(c));
        const datasets={};await Promise.allSettled(tags.map(async c=>datasets[c]=await rows(c)));
        if(dead||ticket!==seq)return;
        const found=queryPostalRows(datasets,query,country);
        if(found.length){
          const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='Select postal code…';placeholder.disabled=true;list.append(placeholder);list.hidden=false;
        }
        for(const place of found){
          const option=document.createElement('option');option.value=[place.country,place.postcode,place.city].join(' ');
          option.textContent=(place.suggested?'Possible match · ':'')+option.value+(place.region?' · '+place.region:'');
          list.append(option);
        }
        if(found.length)list.selectedIndex=0;
        status.textContent=found.length?(found.some(p=>p.suggested)?'Choose the correct place · typo suggestions included · GeoNames':'Scroll and select the actual postal code · GeoNames'):'No matching postal code. Enter country, full postal code and city manually.';
      }catch{if(!dead&&ticket===seq)status.textContent='Lookup unavailable. Enter the complete location manually.';}
    },250);
  }
  field.addEventListener('input',schedule);field.addEventListener('keydown',keydown);list.addEventListener('keydown',keydown);
  countryField?.addEventListener('input',schedule);document.addEventListener('pointerdown',outside);
  return ()=>{dead=true;clearTimeout(timer);field.removeEventListener('input',schedule);field.removeEventListener('keydown',keydown);list.removeEventListener('change',choose);list.removeEventListener('keydown',keydown);countryField?.removeEventListener('input',schedule);document.removeEventListener('pointerdown',outside);list.remove();status.remove();};
}
