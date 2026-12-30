/* Automatic postcode-to-postcode road estimates. Only complete postal codes, country, and equipment profile leave the form. */
const LENGTH={AT:4,BE:4,BG:4,CH:4,CZ:5,DE:5,DK:4,EE:5,ES:5,FI:5,FR:5,GR:5,HR:5,HU:4,IT:5,LT:5,LU:4,LV:4,NO:4,PL:5,PT:7,RO:6,SE:5,SI:4,SK:5,UA:5};
const KEYS=['origin_country','origin_postcode','destination_country','destination_postcode','vehicle_type'];
const normalize=v=>String(v||'').trim().toUpperCase();
function compact(s){return normalize(s).replace(/[ -]/g,'');}
export function completePostcode(postcode,country){const c=compact(postcode);if(LENGTH[country])return /^\d+$/.test(c)&&c.length===LENGTH[country];if(country==='GB')return /^(?:[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}|GIR0AA)$/.test(c);if(country==='NL')return /^\d{4}[A-Z]{2}$/.test(c);if(country==='IE')return /^[A-Z]\d[A-Z\d][A-Z\d]{4}$/.test(c);return /^[A-Z0-9]{4,8}$/.test(c);}
export function safeRoute(getRoute){const input=getRoute()||{};const data=Object.fromEntries(KEYS.map(k=>[k,normalize(input[k])]));data.vehicle_type=String(input.vehicle_type||'');if(!data.vehicle_type||!['origin','destination'].every(side=>/^[A-Z]{2}$/.test(data[side+'_country'])&&completePostcode(data[side+'_postcode'],data[side+'_country'])))return null;return data;}
const signature=route=>route?JSON.stringify(route):'';
function textNode(tag,text,cls){const node=document.createElement(tag);node.textContent=text;if(cls)node.className=cls;return node;}
export function attachRateLocations({getRoute,routeFields=[],distanceInput,token,isCurrent=()=>true,onDistance=()=>{},statusHost}){
  if(!distanceInput||!statusHost||typeof getRoute!=='function')return {destroy(){},refresh(){},getSource(){return null;}};
  const box=textNode('div','','rate-location-status'),status=textNode('p','Enter full postcodes at both ends; distance will be suggested automatically.','rate-note');status.setAttribute('role','status');
  const credit=textNode('p','','rate-note');credit.hidden=true;const reset=textNode('button','Use automatic estimate','secondary-action');reset.type='button';reset.hidden=true;box.append(status,credit,reset);statusHost.append(box);
  let version=0,timer=null,controller=null,dead=false,previous='',source=null,manual=distanceInput.value!=='';let activeValue=null;const initialStamp=signature(safeRoute(getRoute));let preserved=manual;
  const alive=()=>!dead&&isCurrent()&&box.isConnected;
  function update(value,kind){distanceInput.value=value;source=kind;activeValue=kind?String(value):null;onDistance(value,kind);}
  async function lookup(route,stamp,ticket){if(!alive()||ticket!==version||manual)return;const here=new AbortController();controller=here;const timeout=setTimeout(()=>here.abort(),30000);try{
    status.textContent='Calculating road distance…';const bearer=typeof token==='function'?await token():token;if(!alive()||ticket!==version||manual)return;
    if(!bearer){status.textContent='Sign in to calculate a route or enter kilometres manually.';return;}
    const response=await fetch('/api/rate-route',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+bearer},body:JSON.stringify(route),signal:here.signal});const data=await response.json().catch(()=>({}));
    if(!alive()||ticket!==version||manual||signature(safeRoute(getRoute))!==stamp)return;
    const first=data.routes?.find(r=>Number.isFinite(r?.km)&&r.km>0);
    if(!response.ok||!first){status.textContent=typeof data.error==='string'?data.error:'No road route found. Enter kilometres manually.';return;}
    const mode=data.mode==='heavy_truck'?'truck estimate':data.mode==='light_truck'?'light truck estimate':'car-route estimate';const provider=data.provider==='openrouteservice'?'openrouteservice':'Geoapify';
    const kind=`${provider} · ${mode}`;update(String(first.km),kind);status.textContent=`${first.km.toLocaleString()} km · ${mode}. Adjust manually for the actual route.`;credit.replaceChildren();const a=document.createElement('a');a.textContent=provider;a.href=provider==='openrouteservice'?'https://openrouteservice.org/':'https://www.geoapify.com/';a.rel='noopener noreferrer';a.target='_blank';const osm=document.createElement('a');osm.textContent='OpenStreetMap contributors';osm.href='https://www.openstreetmap.org/copyright';osm.rel='noopener noreferrer';osm.target='_blank';credit.append('© ',a,provider==='openrouteservice'?' by HeiGIT · Data from ':' · © ',osm);credit.hidden=false;
  }catch(e){if(alive()&&ticket===version&&!manual)status.textContent=e.name==='AbortError'?'Route lookup timed out; enter kilometres manually.':'Route lookup unavailable; enter kilometres manually.';}finally{clearTimeout(timeout);}}
  function refresh(force=false){const route=safeRoute(getRoute),stamp=signature(route);if(!force&&stamp===previous)return;previous=stamp;clearTimeout(timer);controller?.abort();const ticket=++version;credit.hidden=true;if(preserved&&route&&stamp!==initialStamp){preserved=false;manual=false;update('',null);}reset.hidden=!manual||!route;
    if(manual){status.textContent='Manual distance kept. Change it yourself or choose the automatic estimate.';return;}
    if(source&&activeValue===String(distanceInput.value))update('',null);
    if(!route){status.textContent='Enter full postcodes at both ends; distance will be suggested automatically.';return;}
    status.textContent='Waiting for the completed route…';timer=setTimeout(()=>lookup(route,stamp,ticket),900);
  }
  function lockManual(){preserved=false;manual=true;source=null;activeValue=null;version++;clearTimeout(timer);controller?.abort();credit.hidden=true;reset.hidden=!safeRoute(getRoute);status.textContent='Manual distance kept. Adjust it if needed.';onDistance(distanceInput.value,null);}
  function onRoute(e){if(!e.isComposing)refresh();}for(const field of routeFields){field?.addEventListener('input',onRoute);field?.addEventListener('change',onRoute);field?.addEventListener('compositionend',onRoute);}distanceInput.addEventListener('input',lockManual);reset.addEventListener('click',()=>{preserved=false;manual=false;update('',null);refresh(true);});refresh(true);
  return {destroy(){dead=true;version++;clearTimeout(timer);controller?.abort();for(const field of routeFields){field?.removeEventListener('input',onRoute);field?.removeEventListener('change',onRoute);field?.removeEventListener('compositionend',onRoute);}distanceInput.removeEventListener('input',lockManual);box.remove();},refresh(){refresh(true);},getSource(){return source;}};
}
