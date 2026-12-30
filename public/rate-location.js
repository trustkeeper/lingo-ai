/* Automatic postcode-to-postcode road estimates. Only complete postal codes, country, and equipment profile leave the form. */
const LENGTH={AT:4,BE:4,BG:4,CH:4,CZ:5,DE:5,DK:4,EE:5,ES:5,FI:5,FR:5,GR:5,HR:5,HU:4,IT:5,LT:5,LU:4,LV:4,NO:4,PL:5,PT:7,RO:6,SE:5,SI:4,SK:5,UA:5};
const KEYS=['origin_country','origin_postcode','destination_country','destination_postcode','vehicle_type'];
const normalize=v=>String(v||'').trim().toUpperCase();
function compact(s){return normalize(s).replace(/[ -]/g,'');}
export function completePostcode(postcode,country){const c=compact(postcode);if(LENGTH[country])return /^\d+$/.test(c)&&c.length===LENGTH[country];if(country==='GB')return /^(?:[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}|GIR0AA)$/.test(c);if(country==='NL')return /^\d{4}[A-Z]{2}$/.test(c);if(country==='IE')return /^[A-Z]\d[A-Z\d][A-Z\d]{4}$/.test(c);return /^[A-Z0-9]{4,8}$/.test(c);}
export function safeRoute(getRoute){const input=getRoute()||{};const data=Object.fromEntries(KEYS.map(k=>[k,normalize(input[k])]));data.vehicle_type=String(input.vehicle_type||'');for(const side of ['origin','destination'])data[side+'_city']=String(input[side+'_city']||'').trim().slice(0,160);if(!data.vehicle_type||!['origin','destination'].every(side=>/^[A-Z]{2}$/.test(data[side+'_country'])&&completePostcode(data[side+'_postcode'],data[side+'_country'])))return null;return data;}
const signature=route=>route?JSON.stringify(route):'';
export function routeFailureMessage(status,data={}){
  const stage=({loading:'Loading lookup',delivery:'Delivery lookup',directions:'Road directions',matrix:'Road matrix',waypoint:'Waypoint lookup',routing:'Routing'})[data.stage]||'Routing';
  const upstream=Number.isInteger(data.upstreamStatus)&&data.upstreamStatus>=200&&data.upstreamStatus<=599?' ('+data.upstreamStatus+(Number.isInteger(data.upstreamCode)?'/'+data.upstreamCode:'')+')':'';
  if(data.code==='provider_auth')return 'Routing API key rejected'+upstream+'. Check Cloudflare secret.';
  if(status===401||status===403)return 'Sign in again to calculate km.';
  if(data.code==='loading_postcode')return 'Loading postcode not found. Enter km manually.';
  if(data.code==='delivery_postcode')return 'Delivery postcode not found. Enter km manually.';
  if(data.code==='postcode')return 'Same postcode. Enter local km manually.';
  if(data.code==='route_limit'||status===429)return 'Route limit or busy. Try again shortly.';
  if(data.code==='provider_timeout')return stage+' timed out. Enter km manually.';
  if(data.code==='provider_http')return stage+' failed'+upstream+'. Enter km manually.';
  if(data.code==='provider_redirect')return stage+' redirected'+upstream+'. Request stopped.';
  if(data.code==='provider_network')return stage+' network error ('+(data.transport||'no HTTP response')+'). Enter km manually.';
  if(data.code==='provider_response')return stage+' unreadable response'+upstream+'. Enter km manually.';
  if(data.code==='route_no_road')return 'No road route found. Enter km manually.';
  if(data.code==='waypoint'||data.code==='waypoints'||data.code==='waypoint_postcode')return 'Check the intermediate waypoint.';
  if(status===503)return 'Automatic km not configured. Enter km manually.';
  return 'Road route unavailable. Enter km manually.';
}
function textNode(tag,text,cls){const node=document.createElement(tag);node.textContent=text;if(cls)node.className=cls;return node;}
export function attachRateLocations({getRoute,routeFields=[],distanceInput,token,isCurrent=()=>true,onDistance=()=>{},statusHost}){
  if(!distanceInput||!statusHost||typeof getRoute!=='function')return {destroy(){},refresh(){},getSource(){return null;}};
  const box=textNode('div','','rate-location-status'),status=textNode('p','','rate-note');status.setAttribute('role','status');status.hidden=true;
  const credit=textNode('p','','rate-note');credit.hidden=true;box.append(status,credit);statusHost.append(box);
  let version=0,timer=null,controller=null,dead=false,previous='',source=null,manual=distanceInput.value!=='';let activeValue=null;let initialStamp=signature(safeRoute(getRoute));let preserved=manual;
  const alive=()=>!dead&&isCurrent()&&box.isConnected;
  function message(value){status.textContent=value;status.hidden=!value;box.hidden=!value&&credit.hidden;}
  function update(value,kind,routeData=null){distanceInput.value=value;source=kind;activeValue=kind?String(value):null;onDistance(value,kind,routeData);}
  async function lookup(route,stamp,ticket){if(!alive()||ticket!==version||manual)return;const here=new AbortController();controller=here;const timeout=setTimeout(()=>here.abort(),40000);try{
    message('Calculating road distance…');const bearer=typeof token==='function'?await token():token;if(!alive()||ticket!==version||manual)return;
    if(!bearer){message('Sign in to calculate km.');return;}
    const response=await fetch('/api/rate-route',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+bearer},body:JSON.stringify(route),signal:here.signal});const data=await response.json().catch(()=>({}));
    if(!alive()||ticket!==version||manual||signature(safeRoute(getRoute))!==stamp)return;
    const first=data.routes?.find(r=>Number.isFinite(r?.km)&&r.km>0);
    if(!response.ok||!first){message(routeFailureMessage(response.status,data));return;}
    const mode=data.mode==='heavy_truck'?'truck estimate':data.mode==='light_truck'?'light truck estimate':'car-route estimate';const provider=data.provider==='openrouteservice'?'openrouteservice':'Geoapify';
    const kind=`${provider} · ${mode}`;update(String(first.km),kind,{...data,...route});message(`${mode} · ${data.postalCentroids?'postal centroid · ':''}editable`);credit.replaceChildren();const a=document.createElement('a');a.textContent=provider;a.href=provider==='openrouteservice'?'https://openrouteservice.org/':'https://www.geoapify.com/';a.rel='noopener noreferrer';a.target='_blank';const osm=document.createElement('a');osm.textContent='OpenStreetMap contributors';osm.href='https://www.openstreetmap.org/copyright';osm.rel='noopener noreferrer';osm.target='_blank';credit.append('© ',a,provider==='openrouteservice'?' by HeiGIT · Data from ':' · © ',osm);if(data.postalCentroids){const geo=document.createElement('a');geo.textContent='GeoNames';geo.href='https://www.geonames.org/';geo.rel='noopener noreferrer';geo.target='_blank';credit.append(' · Postal coordinates © ',geo);}credit.hidden=false;
  }catch(e){if(alive()&&ticket===version&&!manual)message(e.name==='AbortError'?'Route timed out. Enter km manually.':'Route unavailable. Enter km manually.');}finally{clearTimeout(timeout);}}
  function refresh(force=false){const route=safeRoute(getRoute),stamp=signature(route);if(!force&&stamp===previous)return;previous=stamp;clearTimeout(timer);controller?.abort();const ticket=++version;credit.hidden=true;if(preserved&&route&&stamp!==initialStamp){preserved=false;manual=false;update('',null);}
    if(manual){message('');return;}
    if(source&&activeValue===String(distanceInput.value))update('',null);
    if(!route){message('');return;}
    message('Calculating road distance…');timer=setTimeout(()=>lookup(route,stamp,ticket),150);
  }
  function lockManual(){preserved=false;manual=true;source=null;activeValue=null;version++;clearTimeout(timer);controller?.abort();credit.hidden=true;message('');onDistance(distanceInput.value,null);}
  function applyRoute(km,kind,data){
    if(!alive()||!Number.isFinite(Number(km))||Number(km)<=0)return false;
    version++;clearTimeout(timer);controller?.abort();
    manual=true;preserved=true;initialStamp=signature(safeRoute(getRoute));previous=initialStamp;
    credit.hidden=true;update(String(km),kind,data);message('Selected road route · editable');return true;
  }
  function onRoute(e){if(!e.isComposing)refresh();}for(const field of routeFields){field?.addEventListener('input',onRoute);field?.addEventListener('change',onRoute);field?.addEventListener('compositionend',onRoute);}distanceInput.addEventListener('input',lockManual);refresh(true);
  return {applyRoute,destroy(){dead=true;version++;clearTimeout(timer);controller?.abort();for(const field of routeFields){field?.removeEventListener('input',onRoute);field?.removeEventListener('change',onRoute);field?.removeEventListener('compositionend',onRoute);}distanceInput.removeEventListener('input',lockManual);box.remove();},refresh(){refresh(true);},getSource(){return source;}};
}
