/* Interactive road-route editor; Leaflet 1.9.4 (BSD-2-Clause), loaded only when opened. */
import {attachPostalSuggestions, POSTAL_COUNTRIES} from './postal-lookup.js?rev=2';
import {safeRoute, completePostcode} from './rate-location.js';
const TILE_URL='https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const MAX_WAYPOINTS=5;
const VENDOR='/vendor/leaflet/';
let leafletPromise=null, idCounter=0;
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
const btn=(text,cls='secondary-action')=>{const n=el('button',cls,text);n.type='button';return n;};
const clone=value=>JSON.parse(JSON.stringify(value));
function stylesheet(href,id){
  let link=document.getElementById(id);
  if(link)return link;
  link=document.createElement('link');link.id=id;link.rel='stylesheet';link.href=href;document.head.append(link);return link;
}
function leaflet(){
  stylesheet(VENDOR+'leaflet.css','lingo-leaflet-css');
  if(window.L?.version==='1.9.4')return Promise.resolve(window.L);
  if(!leafletPromise){
    leafletPromise=new Promise((resolve,reject)=>{
      const script=document.createElement('script');script.src=VENDOR+'leaflet.js';
      script.async=true;
      script.onload=()=>window.L?.version==='1.9.4'?resolve(window.L):reject(new Error('Map library unavailable.'));
      script.onerror=()=>{script.remove();reject(new Error('Map library unavailable.'));};
      document.head.append(script);
    }).catch(err=>{leafletPromise=null;throw err;});
  }
  return leafletPromise;
}
const isPoint=p=>Array.isArray(p)&&p.length>=2&&Number.isFinite(p[0])&&Number.isFinite(p[1])&&Math.abs(p[0])<=180&&Math.abs(p[1])<=85.05;
const latlng=p=>[p[1],p[0]];
const routePath=data=>{const r=data?.routes?.[0]??data;return Number.isFinite(r?.km)&&r.km>0&&Array.isArray(r.path)&&r.path.length>=2&&r.path.every(isPoint)?r.path:null;};
export function parseRouteWaypoint(value){
  const words=String(value??'').trim().split(/\s+/),country=String(words.shift()||'').toUpperCase();
  if(!POSTAL_COUNTRIES.includes(country))return null;
  // Some postal codes (GB, IE, NL) contain spaces; use the longest complete prefix.
  for(let n=Math.min(2,words.length);n>=1;n--){
    const postcode=words.slice(0,n).join(' ').toUpperCase();
    if(completePostcode(postcode,country)){
      const city=words.slice(n).join(' ').trim();
      return {country,postcode,city:city.slice(0,160)};
    }
  }
  return null;
}
function cleanPoint(w){
  if(!w||typeof w!=='object')return null;
  const country=String(w.country||'').toUpperCase(),postcode=String(w.postcode||'').trim().toUpperCase(),city=String(w.city||'').trim().slice(0,160);
  if(POSTAL_COUNTRIES.includes(country)&&completePostcode(postcode,country))return {country,postcode,city};
  const p=w.coordinates||[w.lon,w.lat];
  return isPoint(p)?{lon:+p[0].toFixed(6),lat:+p[1].toFixed(6)}:null;
}
const routeKey=route=>route?JSON.stringify([route.origin_country,route.origin_postcode,route.origin_city||'',route.destination_country,route.destination_postcode,route.destination_city||'',route.vehicle_type]):'';
const stopName=w=>w?.postcode?[w.country,w.postcode,w.city].filter(Boolean).join(' '):typeof w?.lon==='number'&&typeof w?.lat==='number'?w.lat.toFixed(5)+', '+w.lon.toFixed(5):'Map point';
function toSnapshot(data,route,waypoints){
  const path=routePath(data);if(!path)return null;
  const first=data?.routes?.[0]??data;
  const saved={...clone(data),...route,routes:[{...clone(first),path:path.map(p=>[p[0],p[1]])}],waypoints:clone(waypoints),resolvedWaypoints:Array.isArray(data?.resolvedWaypoints)?clone(data.resolvedWaypoints):Array.isArray(data?.waypoints)?clone(data.waypoints):[],routeKey:routeKey(route),geometry:true};
  return saved;
}
function matchingSaved(data,route){
  if(!routePath(data))return false;
  const savedKey=routeKey(safeRoute(()=>data))||data.routeKey;
  return savedKey===routeKey(route);
}
function reduceMotion(){return typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches;}
function link(text,href){const a=el('a',null,text);a.href=href;a.target='_blank';a.rel='noopener noreferrer';return a;}
/**
 * requestRoute(payload, {signal}) -> {routes:[{km,path,minutes}], provider, mode, points, waypoints}
 * onApply(snapshot) -> void | Promise<void>. No write is triggered by editing or cancelling.
 */
export function attachRateMap({host,getRoute,getSavedRoute=()=>null,requestRoute,onApply,isCurrent=()=>true,history=false}={}){
  if(!host||typeof getRoute!=='function'||typeof requestRoute!=='function'||typeof onApply!=='function')return {open(){},close(){},refresh(){},destroy(){}};
  stylesheet('/rate-map.css?v=1','lingo-rate-map-css');
  const wrap=el('div','rate-map-shell'),toggle=btn(history?'View route map':'Route map','secondary-action rate-map-toggle');
  const panel=el('section','rate-map-panel');panel.id='rate-map-panel-'+(++idCounter);panel.hidden=true;panel.setAttribute('aria-label','Road route map');
  toggle.setAttribute('aria-expanded','false');toggle.setAttribute('aria-controls',panel.id);
  const title=el('div','rate-map-heading'),label=el('strong',null,history?'Transport route':'Route planner'),badge=el('span','rate-map-badge','');
  title.append(label,badge);
  const status=el('p','rate-map-status','');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const mapNode=el('div','rate-map-canvas');mapNode.setAttribute('aria-label','Interactive map of calculated road route');
  const toolrow=el('div','rate-map-toolbar'),viaInput=el('input','rate-map-input');viaInput.type='text';viaInput.placeholder='e.g. AT 6020 Innsbruck';viaInput.maxLength=180;viaInput.autocomplete='off';viaInput.setAttribute('aria-label','Intermediate city or postcode');
  const field=el('div','rate-map-waypoint-field');field.append(viaInput);
  const add=btn('Add stop'),clickAdd=btn('Add on map');clickAdd.setAttribute('aria-pressed','false');
  const recalc=btn('Recalculate');
  toolrow.append(field,add,clickAdd,recalc);
  const help=el('p','rate-map-help','Add up to five intermediate stops, or click Add on map and choose a point. Drag markers or change their order to try another route.');
  const stops=el('ol','rate-map-stops');stops.setAttribute('aria-label','Intermediate stops');
  const summary=el('div','rate-map-summary'),distance=el('strong','rate-map-distance',''),meta=el('span','rate-map-meta','');summary.append(distance,meta);
  const actions=el('div','rate-map-actions'),apply=btn(history?'Save route':'Use route','primary-action rate-map-apply'),cancel=btn('Dismiss');
  apply.disabled=true;actions.append(apply,cancel);
  const credit=el('p','rate-map-credit');credit.append('Road estimates: ',link('openrouteservice (HeiGIT)','https://openrouteservice.org/'),' · Map data: ',link('OpenStreetMap contributors','https://www.openstreetmap.org/copyright'),' · Postal reference: ',link('GeoNames','https://www.geonames.org/'),' · ',link('Report map issue','https://www.openstreetmap.org/fixthemap'));
  panel.append(title,status,mapNode,toolrow,help,stops,summary,actions,credit);wrap.append(toggle,panel);host.append(wrap);
  const stopPostal=attachPostalSuggestions(viaInput);
  let dead=false,opened=false,applying=false,version=0,controller=null,timer=null,closingTimer=null,observer=null,map=null,L=null,group=null,armed=false,draft=null,waypoints=[],resolved=[],activeRoute=null,hadSaved=false;
  const alive=()=>!dead&&isCurrent()&&wrap.isConnected;
  const current=()=>alive()&&opened;
  function msg(value){status.textContent=value||'';status.hidden=!value;}
  function mark(value){badge.textContent=value||'';badge.hidden=!value;}
  function arm(next){armed=Boolean(next&&opened&&waypoints.length<MAX_WAYPOINTS&&!applying);clickAdd.setAttribute('aria-pressed',String(armed));clickAdd.textContent=armed?'Click map…':'Add on map';mapNode.classList.toggle('is-adding',armed);}
  function controls(){
    const valid=!!safeRoute(getRoute),canAdd=opened&&valid&&waypoints.length<MAX_WAYPOINTS&&!applying;
    add.disabled=!canAdd;viaInput.disabled=!canAdd;clickAdd.disabled=!canAdd;recalc.disabled=!opened||!valid||applying;
    cancel.disabled=applying;toggle.disabled=applying;
    apply.disabled=applying||!current()||!draft||!routePath(draft)||routeKey(safeRoute(getRoute))!==routeKey(activeRoute);
  }
  function stopRequests(){version++;clearTimeout(timer);controller?.abort();controller=null;}
  function nearestIndex(path,p){
    let best=0,dist=Infinity;
    for(let i=0;i<path.length;i++){
      const q=path[i],d=(q[0]-p[0])**2*Math.cos(p[1]*Math.PI/180)**2+(q[1]-p[1])**2;
      if(d<dist){best=i;dist=d;}
    }
    return best;
  }
  function appendWaypoint(w,insertAt=waypoints.length){
    if(!current()||applying||waypoints.length>=MAX_WAYPOINTS)return;
    const point=cleanPoint(w);if(!point){msg('Select a complete postal code or a point on the map.');return;}
    waypoints.splice(insertAt,0,point);resolved.splice(insertAt,0,null);arm(false);queue();
  }
  function removeWaypoint(i){if(applying)return;waypoints.splice(i,1);resolved.splice(i,1);queue();}
  function reorder(i,j){if(applying||j<0||j>=waypoints.length)return;[waypoints[i],waypoints[j]]=[waypoints[j],waypoints[i]];[resolved[i],resolved[j]]=[resolved[j],resolved[i]];queue();}
  function renderStops(){
    stops.replaceChildren();
    waypoints.forEach((w,i)=>{
      const item=el('li','rate-map-stop'),name=el('span','rate-map-stop-name',(i+1)+'. '+stopName(w)),up=btn('↑','secondary-action'),down=btn('↓','secondary-action'),remove=btn('×','secondary-action');
      up.setAttribute('aria-label','Move stop '+(i+1)+' earlier');down.setAttribute('aria-label','Move stop '+(i+1)+' later');remove.setAttribute('aria-label','Remove stop '+(i+1));up.disabled=applying||i===0;down.disabled=applying||i===waypoints.length-1;remove.disabled=applying;
      up.onclick=()=>reorder(i,i-1);down.onclick=()=>reorder(i,i+1);remove.onclick=()=>removeWaypoint(i);
      item.append(name,up,down,remove);stops.append(item);
    });
    stops.hidden=waypoints.length===0;controls();
  }
  function addMarker(p,txt,color,draggable=false,index=null){
    if(!isPoint(p)||!L||!group)return;
    const icon=L.divIcon({className:'rate-map-pin '+color,html:'<span>'+txt+'</span>',iconSize:[25,25],iconAnchor:[12,12]});
    const marker=L.marker(latlng(p),{icon,title:color==='map-via'?'Intermediate stop '+(index+1):color==='map-start'?'Loading':'Delivery',keyboard:true,draggable:draggable&&!applying,autoPan:true}).addTo(group);
    if(draggable)marker.on('dragend',()=>{
      if(applying||!current()||index>=waypoints.length)return;
      const p=marker.getLatLng();waypoints[index]={lat:+p.lat.toFixed(6),lon:+p.lng.toFixed(6)};resolved[index]=null;queue();
    });
  }
  function renderMap(fit=false){
    renderStops();
    const path=routePath(draft);
    if(path){const r=draft.routes[0],mode=draft.mode==='heavy_truck'?'Truck estimate':draft.mode==='light_truck'?'Light-truck estimate':'Car-route estimate';distance.textContent=r.km.toLocaleString(undefined,{maximumFractionDigits:1})+' km';meta.textContent=mode+(draft.postalCentroids?' · postal centroids':'')+(Number.isFinite(r.minutes)?' · '+Math.floor(r.minutes/60)+'h '+Math.round(r.minutes%60)+'m':'');}
    else{distance.textContent='';meta.textContent='';}
    if(!L||!map||!group)return;
    group.clearLayers();
    if(path){
      // Provider-supplied road shape only. Never connect points with straight lines.
      const line=L.polyline(path.map(latlng),{color:'#236da8',weight:5,opacity:.91,interactive:false,lineJoin:'round'}).addTo(group);
      const points=Array.isArray(draft.points)?draft.points:[];
      addMarker(isPoint(points[0])?points[0]:path[0],'A','map-start');
      addMarker(isPoint(points.at(-1))?points.at(-1):path.at(-1),'B','map-end');
      if(fit)map.fitBounds(line.getBounds(),{padding:[35,35],maxZoom:12,animate:!reduceMotion()});
    }
    waypoints.forEach((w,i)=>{
      const q=w.postcode?resolved[i]?.coordinates||[resolved[i]?.lon,resolved[i]?.lat]:[w.lon,w.lat];
      addMarker(q,String(i+1),'map-via',true,i);
    });

  }
  async function initMap(){
    if(map||!current())return;
    L=await leaflet();if(!current()||map)return;
    map=L.map(mapNode,{scrollWheelZoom:false,zoomControl:true,keyboard:true,zoomAnimation:!reduceMotion(),fadeAnimation:!reduceMotion(),markerZoomAnimation:!reduceMotion()}).setView([50,10],4);
    // Standard OSM interactive tiles; no downloads/prefetch or custom cache headers.
    L.tileLayer(TILE_URL,{maxZoom:19,attribution:'© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>',keepBuffer:1,updateWhenIdle:true,updateWhenZooming:false}).addTo(map);
    group=L.layerGroup().addTo(map);
    map.on('click',event=>{
      if(!armed||!current()||applying)return;
      const q=[event.latlng.lng,event.latlng.lat],path=routePath(draft);let at=waypoints.length;
      // Insert in route order when there are resolved stops; list buttons also allow reordering.
      if(path&&isPoint(q)){const idx=nearestIndex(path,q);for(let i=0;i<resolved.length;i++){const p=resolved[i]?.coordinates||[resolved[i]?.lon,resolved[i]?.lat];if(isPoint(p)&&nearestIndex(path,p)>idx){at=i;break;}}}
      appendWaypoint({lon:q[0],lat:q[1]},at);
    });
    if(typeof ResizeObserver==='function'){observer=new ResizeObserver(()=>{if(map&&current())map.invalidateSize({pan:false});});observer.observe(mapNode);}
    requestAnimationFrame(()=>{if(map&&current()){map.invalidateSize({pan:false});renderMap(true);}});
  }
  async function lookup(ticket,route,rawStops){
    if(!current()||ticket!==version)return;
    const c=new AbortController();controller=c;
    try{
      const data=await requestRoute({...route,geometry:true,waypoints:clone(rawStops)},{signal:c.signal});
      if(!current()||ticket!==version||c.signal.aborted||routeKey(safeRoute(getRoute))!==routeKey(route))return;
      const snap=toSnapshot(data,route,rawStops);
      if(!snap)throw Error('Detailed road geometry is unavailable. Saved distance has not changed.');
      draft=snap;resolved=snap.resolvedWaypoints;mark(history&&!hadSaved?'Preview · not previously saved':'Route preview');
      msg('Road route ready. '+(history?'Save route to replace the saved route and distance.':'Use route to apply this distance and route.'));
      renderMap(true);controls();
    }catch(error){if(!current()||ticket!==version||c.signal.aborted)return;draft=null;msg(String(error?.message||'Road route unavailable. Saved distance has not changed.').slice(0,240));renderMap();controls();}
    finally{if(controller===c)controller=null;}
  }
  function queue(immediate=false){
    if(!current())return;
    stopRequests();const ticket=version,route=safeRoute(getRoute);activeRoute=route;draft=null;mark(history&&!hadSaved?'Not previously saved':'Route preview');
    msg(route?'Calculating actual road route…':'Enter valid loading and delivery postcodes first.');
    renderMap();controls();
    if(route){const rawStops=clone(waypoints);timer=setTimeout(()=>lookup(ticket,route,rawStops),immediate?100:650);}
  }
  function reset(){
    const route=safeRoute(getRoute),saved=getSavedRoute?.();activeRoute=route;hadSaved=Boolean(route&&matchingSaved(saved,route));
    waypoints=hadSaved&&Array.isArray(saved.waypoints)?saved.waypoints.slice(0,MAX_WAYPOINTS).map(cleanPoint).filter(Boolean):[];
    resolved=hadSaved?(saved.resolvedWaypoints||saved.waypoints||[]):[];
    draft=hadSaved?toSnapshot(saved,route,waypoints):null;
    mark(hadSaved?'Saved route':history?'Not previously saved':'Route preview');
    if(hadSaved){msg('Saved road route. Explore alternative routes without changing history until you save.');renderMap(true);}
    else queue(true);
    controls();
  }
  function open(){
    if(dead||opened||!alive())return;
    clearTimeout(closingTimer);panel.classList.remove('is-closing');panel.hidden=false;opened=true;toggle.setAttribute('aria-expanded','true');toggle.textContent=history?'Hide route map':'Hide map';panel.classList.add('is-opening');setTimeout(()=>panel.classList.remove('is-opening'),220);
    reset();initMap().catch(error=>{if(current())msg(error?.message||'Unable to display map.');});
  }
  function close(force=false){
    if(!opened||applying&&!force)return;
    opened=false;stopRequests();arm(false);toggle.setAttribute('aria-expanded','false');toggle.textContent=history?'View route map':'Route map';
    observer?.disconnect();observer=null;map?.remove();map=null;group=null;draft=null;
    clearTimeout(closingTimer);panel.classList.remove('is-opening');panel.classList.add('is-closing');
    const finish=()=>{panel.classList.remove('is-closing');panel.hidden=true;};if(reduceMotion()||force)finish();else closingTimer=setTimeout(finish,160);
    controls();
  }
  function refresh(){
    if(dead)return;controls();
    if(!opened)return;
    if(routeKey(safeRoute(getRoute))!==routeKey(activeRoute)){hadSaved=false;waypoints=[];resolved=[];arm(false);reset();}
  }
  toggle.onclick=()=>opened?close():open();cancel.onclick=()=>close();clickAdd.onclick=()=>arm(!armed);recalc.onclick=()=>queue(true);
  add.onclick=()=>{const p=parseRouteWaypoint(viaInput.value);if(!p){msg('Choose a suggestion or enter country and complete postal code, e.g. AT 6020 Innsbruck.');return;}appendWaypoint(p);viaInput.value='';viaInput.dispatchEvent(new Event('input',{bubbles:true}));};
  viaInput.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();if(!add.disabled)add.click();}});
  apply.onclick=async()=>{
    if(!current()||applying||apply.disabled||!draft)return;
    const snap=clone(draft);applying=true;arm(false);controls();renderMap();msg(history?'Saving route…':'Applying route…');
    try{await onApply(snap);if(!current())return;hadSaved=true;mark(history?'Saved route':'Route applied');msg(history?'Route and distance saved.':'Route and distance applied.');}
    catch(error){if(current())msg(String(error?.message||'Could not save route. No changes were applied.').slice(0,240));}
    finally{applying=false;if(current()){renderMap();controls();}}
  };
  controls();
  return {open,close,refresh,destroy(){if(dead)return;dead=true;applying=false;close(true);stopRequests();clearTimeout(closingTimer);stopPostal?.();observer?.disconnect();map?.remove();wrap.remove();}};
}
