/**
 * Optional rate-planning distance provider. Never called without the surrounding
 * Worker's authorization guard. Uses only public postcode identifiers, never
 * customer names, freight details or exact addresses.
 * https://apidocs.geoapify.com/docs/geocoding/
 * https://apidocs.geoapify.com/docs/routing/
 * https://www.geoapify.com/pricing/
 */
const origin = 'https://api.geoapify.com';
const postalTtl = 24 * 60 * 60 * 1000;
const routeTtl = 30 * 60 * 1000;
const placeCache = new Map();
const routeCache = new Map();
let busy = false;
let lastRequest = 0;
let day = '';
let callsToday = 0;
const allowedModes = {
  '3.5t': 'light_truck',
  '13.6m': 'heavy_truck', '6m':'heavy_truck', '7m':'heavy_truck', '8m':'heavy_truck', '9m':'heavy_truck'
};
const knownLengths = {
  AT:4, BE:4, BG:4, CH:4, CZ:5, DE:5, DK:4, EE:5, ES:5, FI:5, FR:5,
  GR:5, HR:5, HU:4, IT:5, LT:5, LU:4, LV:4, NO:4, PL:5, PT:7, RO:6, SE:5,
  SI:4, SK:5, TR:5, UA:5
};
const safePost = value => String(value ?? '').trim().toUpperCase().replace(/[ -]/g, '');
const normalizeCity=value=>String(value??'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim().replace(/\s+/g,' ');

function inputPlace(country, postcode, city='') {
  const code = typeof country === 'string' ? country.trim().toUpperCase() : '';
  const text = typeof postcode === 'string' ? postcode.trim().toUpperCase() : '';
  if (!/^[A-Z]{2}$/.test(code) || !/^[A-Z0-9][A-Z0-9 -]{1,10}$/.test(text)) return null;
  let compact = safePost(text);
  // Common country-prefix spelling in freight references.
  if ((code === 'LT' || code === 'LV') && compact.startsWith(code) && /^\d+$/.test(compact.slice(2))) compact = compact.slice(2);
  if (knownLengths[code] && !new RegExp('^\\d{' + knownLengths[code] + '}$').test(compact)) return null;
  if (code === 'GB' && !/^[A-Z]{1,2}\d[A-Z0-9]?\d[A-Z]{2}$/.test(compact) && compact !== 'GIR0AA') return null;
  if (code === 'NL' && !/^\d{4}[A-Z]{2}$/.test(compact)) return null;
  if (code === 'IE' && !/^[A-Z0-9]{7}$/.test(compact)) return null;
  const normalized = code === 'PL' ? compact.slice(0, 2) + '-' + compact.slice(2)
    : code === 'PT' ? compact.slice(0, 4) + '-' + compact.slice(4)
    : code === 'GB' ? compact.slice(0, -3) + ' ' + compact.slice(-3)
    : code === 'NL' || code === 'SE' || code === 'SK' || code === 'CZ' || code === 'GR'
      ? compact.slice(0, code === 'NL' ? 4 : 3) + ' ' + compact.slice(code === 'NL' ? 4 : 3)
      : compact;
  const cityKey=typeof city==='string'&&city.length<=160?normalizeCity(city):'';
  return { code, compact, normalized, cityKey };
}

function getCached(cache, key) {
  const value = cache.get(key);
  if (!value) return null;
  if (value.expiry <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return value.data;
}
function saveCached(cache, key, data, expiry, limit) {
  if (cache.size >= limit) cache.delete(cache.keys().next().value);
  cache.set(key, {data, expiry:Date.now() + expiry});
}

function result(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store'}
  });
}
function fail(status, code, error) { return result(status, {code, error}); }
function providerFailure() { return fail(502,'route_unavailable','The route provider could not complete this request. Enter the distance manually.'); }
function limited() { return fail(429,'route_limit','Route lookup is busy or has reached its limit. Try later or enter the distance manually.'); }

async function fetchGeo(path, params, env) {
  const now = new Date();
  const today = now.toISOString().slice(0,10);
  if (day !== today) { day = today; callsToday = 0; }
  // An extra per-isolate courtesy cap. Provider Free plan quota is the final bound.
  if (++callsToday > 180) throw {routeCode:'route_limit'};
  const url = new URL(path, origin);
  for (const [k,v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set('apiKey', env.RATE_GEOAPIFY_API_KEY);
  const response = await fetch(url.toString(), {headers:{Accept:'application/json'}, redirect:'manual', signal:AbortSignal.timeout(6000)});
  if (response.status >=300 && response.status<400) throw {routeCode:'provider_redirect',stage:'routing',status:response.status};
  if (response.status === 429 || response.status === 402) throw {routeCode:'route_limit'};
  if (!response.ok) throw {routeCode:'route_unavailable'};
  return response.json();
}

function validCoordinates(point) {
  return Array.isArray(point) && point.length >= 2 && point.slice(0,2).every(Number.isFinite) &&
    Math.abs(point[0]) <= 180 && Math.abs(point[1]) <= 90;
}

async function postcodePoint(place, env) {
  const cacheKey = place.code + ':' + place.compact;
  const cached = getCached(placeCache, cacheKey);
  if (cached) return cached;
  const data = await fetchGeo('/v1/geocode/search', {
    postcode:place.normalized, type:'postcode', limit:'6', format:'json',
    filter:'countrycode:' + place.code.toLowerCase()
  }, env);
  const exact = (Array.isArray(data?.results) ? data.results : []).filter(entry =>
    entry && String(entry.country_code || '').toUpperCase() === place.code &&
    safePost(entry.postcode).replace(/^(LT|LV)(?=\d)/, '') === place.compact &&
    (entry.result_type === 'postcode' || entry.rank?.match_type === 'full_match') &&
    validCoordinates([entry.lon,entry.lat]));
  if (!exact.length) return null;
  // Do not infer a pickup point when an unusual postcode matches distant clusters.
  const first = exact[0];
  const distanceFromFirst = item => {
    const dLat = (item.lat - first.lat) * Math.PI / 180;
    const dLon = (item.lon - first.lon) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(item.lat * Math.PI / 180) *
      Math.cos(first.lat * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(Math.min(1, a)));
  };
  if (exact.some(item => distanceFromFirst(item) > 25)) return null;
  const point = [first.lon,first.lat];
  saveCached(placeCache, cacheKey, point, postalTtl, 200);
  return point;
}

function routePoint(raw) {
  return raw.slice(0,2).map(p=>Math.round(p * 100000)/100000);
}

function sampleGeometry(raw, limit=120, required=[]) {
  const coordinates = raw?.type === 'MultiLineString' && Array.isArray(raw.coordinates)
    ? raw.coordinates.flat() : raw?.type === 'LineString' ? raw.coordinates : [];
  if (!Array.isArray(coordinates)) return [];
  if (coordinates.length < 2) return [];
  // Uniformly keep real provider vertices, including endpoint and via indices.
  // Never synthesize coordinates, and cap the response to a bounded route size.
  const indexes=new Set([0,coordinates.length-1]);
  for(const n of (Array.isArray(required)?required:[]))if(Number.isInteger(n)&&n>=0&&n<coordinates.length&&indexes.size<limit)indexes.add(n);
  const slots=Math.max(1,limit-indexes.size);
  const stride=Math.max(1,Math.ceil((coordinates.length-2)/slots));
  for(let i=1;i<coordinates.length-1&&indexes.size<limit;i+=stride)indexes.add(i);
  return [...indexes].sort((a,b)=>a-b).map(i=>coordinates[i]).filter(validCoordinates).map(routePoint);
}

function parseRoute(feature, kind, pathLimit=120) {
  const properties = feature?.properties;
  if (!properties || !Number.isFinite(properties.distance) || properties.distance <= 0 ||
      !/^met(?:er|re)s?$/i.test(properties.distance_units || '')) return null;
  const km = Math.max(0.1,Math.round(properties.distance/100)/10);
  const minutes = Number.isFinite(properties.time) && properties.time > 0 ? Math.max(1, Math.round(properties.time/60)) : null;
  return {
    kind, km, minutes,
    toll:properties.toll === true, ferry:properties.ferry === true,
    path:sampleGeometry(feature.geometry,pathLimit)
  };
}

async function getRoutes(from, to, mode, kind, env, via=[], detailed=false) {
  const data = await fetchGeo('/v1/routing', {
    mode, type:kind, units:'metric', format:'geojson',
    waypoints:[from,...via,to].map(([lon,lat]) => lat + ',' + lon).join('|')
  }, env);
  return (Array.isArray(data?.features) ? data.features : []).slice(0,3)
    .map(feature => parseRoute(feature, kind,detailed?1500:120)).filter(route=>route&&(!detailed||route.path.length>=2));
}
// Openrouteservice Standard supports commercial use; results are CC BY-SA 4.0.
// Endpoint migration: https://ask.openrouteservice.org/t/deprecating-api-openrouteservice-org-in-favour-of-api-heigit-org/7912
// https://giscience.github.io/openrouteservice/api-reference/endpoints/directions/requests-and-return-types
// https://giscience.github.io/openrouteservice/api-reference/endpoints/geocoder/
const ORS_COUNTRY3={AT:'AUT',BE:'BEL',BG:'BGR',CH:'CHE',CZ:'CZE',DE:'DEU',DK:'DNK',EE:'EST',ES:'ESP',FI:'FIN',FR:'FRA',GB:'GBR',GR:'GRC',HR:'HRV',HU:'HUN',IE:'IRL',IT:'ITA',LT:'LTU',LU:'LUX',LV:'LVA',NL:'NLD',NO:'NOR',PL:'POL',PT:'PRT',RO:'ROU',SE:'SWE',SI:'SVN',SK:'SVK',TR:'TUR',UA:'UKR'};
// Photon replaced Pelias in December 2026: https://ask.openrouteservice.org/t/deprecating-geocoding-service-pelias-in-favour-of-photon/8276
// Cloudflare Workers required the redirect:error compatibility behavior only from
// 2026-12-22. Use manual redirects and reject any 3xx ourselves, never forward keys.
// https://developers.cloudflare.com/workers/runtime-apis/fetch/
function transportCategory(error){
  const msg=String(error?.message||'').toLowerCase();
  if(/dns|resolve|enotfound/.test(msg))return 'dns';
  if(/tls|ssl|certificate/.test(msg))return 'tls';
  if(/timeout|timed out/.test(msg))return 'timeout';
  if(/redirect/.test(msg))return 'redirect';
  if(/connection|network|fetch failed|socket/.test(msg))return 'connection';
  return 'request';
}
async function orsJson(path,params,env,body,stage,timeoutMs=10000){
  const url=new URL(path,'https://api.heigit.org');for(const [k,v] of Object.entries(params||{}))url.searchParams.set(k,v);
  const apiKey=String(env.ORS_API_KEY||'').trim();
  if(!apiKey||/^\*+$/.test(apiKey))throw {routeCode:'provider_auth',stage,status:403};
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
    let response;
    try{response=await fetch(url.toString(),{method:body?'POST':'GET',headers:{Authorization:apiKey,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'manual',signal:controller.signal});}
    catch(error){const kind=transportCategory(error);throw {routeCode:controller.signal.aborted||['AbortError','TimeoutError'].includes(error?.name)||kind==='timeout'?'provider_timeout':'provider_network',stage,transport:kind};}
    if(response.status>=300&&response.status<400)throw {routeCode:'provider_redirect',stage,status:response.status};
    if(response.status===429||response.status===402)throw {routeCode:'route_limit',stage};
    if(response.status===401||response.status===403)throw {routeCode:'provider_auth',stage,status:response.status};
    if(!response.ok){
      let upstreamCode=null;
      try{const json=await response.json();const code=json?.error?.code;if(Number.isInteger(code)&&code>=1000&&code<=9999)upstreamCode=code;}catch{}
      throw {routeCode:'provider_http',stage,status:response.status,upstreamCode};
    }
    try{return await response.json();}catch(error){throw {routeCode:controller.signal.aborted?'provider_timeout':'provider_response',stage,status:response.status};}
  }finally{clearTimeout(timer);}
}
function chosenPostalPoint(matches){
  if(!matches.length)return null;
  const p=matches[0];
  if(matches.some(q=>Math.hypot((q[0]-p[0])*Math.cos(p[1]*Math.PI/180),q[1]-p[1])*111>25))return null;
  return p;
}
function exactPostal(value,place){return safePost(value).replace(/^(LT|LV)(?=\d)/,'')===place.compact;}
async function orsPoint(place,env,stage){
  const key='ors-photon:'+place.code+':'+place.compact,cached=getCached(placeCache,key);if(cached)return cached;
  let photonError,point=null;
  try {
    const data=await orsJson('/photon/v1/structured',{postcode:place.normalized,countrycode:place.code,limit:'7'},env,null,stage);
    const matches=(Array.isArray(data?.features)?data.features:[]).filter(f=>{
      const p=f?.properties;return p&&String(p.countrycode||'').toUpperCase()===place.code&&exactPostal(p.postcode,place)&&validCoordinates(f.geometry?.coordinates);
    }).map(f=>f.geometry.coordinates.slice(0,2));
    point=chosenPostalPoint(matches);
  } catch(error){if(['provider_auth','route_limit'].includes(error?.routeCode))throw error;photonError=error;}
  // Exact postcode fallback during the provider's announced Pelias transition.
  if(!point){
    try{
      const data=await orsJson('/pelias/v1/search',{text:place.normalized,'boundary.country':ORS_COUNTRY3[place.code]||place.code,layers:'postalcode',size:'5'},env,null,stage);
      const matches=(Array.isArray(data?.features)?data.features:[]).filter(f=>{
        const p=f?.properties;return p&&p.layer==='postalcode'&&[place.code,ORS_COUNTRY3[place.code]].filter(Boolean).includes(String(p.country_a||'').toUpperCase())&&exactPostal(p.postalcode||p.name,place)&&validCoordinates(f.geometry?.coordinates);
      }).map(f=>f.geometry.coordinates.slice(0,2));point=chosenPostalPoint(matches);
    }catch(error){if(['provider_auth','route_limit'].includes(error?.routeCode))throw error;if(photonError)throw photonError;}
  }
  if(point)saveCached(placeCache,key,point,postalTtl,200);
  return point;
}
// Offline GeoNames postal centroid index (CC BY 4.0, /postal/README.md).
// Each asset contains exact postcode/city/coordinates from the public 2026-12-30 export.
// Only the two resulting coordinates, not city names or other shipment details, go to directions.
const LOCAL_COUNTRIES=new Set('AT BE BG CH CZ DE DK EE ES FI FR GB HR HU IE IT LT LU LV NL NO PL PT RO SE SI SK'.split(' '));
const centroidCache=new Map();
async function localIndex(place,env){
  if(!LOCAL_COUNTRIES.has(place.code)||!env.ASSETS?.fetch)return null;
  if(centroidCache.has(place.code))return centroidCache.get(place.code);
  const promise=(async()=>{
    const r=await env.ASSETS.fetch(new Request('https://assets.local/postal/coords-'+place.code+'.bin'));
    if(!r.ok||!r.body)return null;
    const records=await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).json();
    if(!Array.isArray(records))return null;
    const byCode=new Map();
    for(const entry of records){
      if(!Array.isArray(entry)||entry.length!==4)continue;
      const [code,city,lon,lat]=entry;
      if(typeof code!=='string'||typeof city!=='string'||!validCoordinates([lon,lat]))continue;
      const compact=safePost(code).replace(/^(LT|LV)(?=\d)/,'');
      if(!byCode.has(compact))byCode.set(compact,[]);
      byCode.get(compact).push({city:normalizeCity(city),point:[lon,lat]});
    }
    return byCode;
  })().catch(()=>null);
  if(centroidCache.size>=3)centroidCache.delete(centroidCache.keys().next().value);
  centroidCache.set(place.code,promise);return promise;
}
function approximateKm(a,b){return Math.hypot((a[0]-b[0])*Math.cos((a[1]+b[1])*Math.PI/360),a[1]-b[1])*111;}
function representativePoint(points){
  if(!points.length)return null;
  const mean=[points.reduce((s,p)=>s+p[0],0)/points.length,points.reduce((s,p)=>s+p[1],0)/points.length];
  if(points.some(p=>approximateKm(mean,p)>25))return null;
  return points.reduce((best,p)=>approximateKm(mean,p)<approximateKm(mean,best)?p:best,points[0]);
}
export async function localPostalPoint(place,env){
  const index=await localIndex(place,env);if(!index)return null;
  const records=index.get(place.compact)||[];
  // A selected city must correspond to the exact known postcode+city record.
  // Never silently route to another city after a failed city match.
  const selected=place.cityKey?records.filter(r=>r.city===place.cityKey):records;
  const point=representativePoint(selected.map(r=>r.point));
  return point?{point,source:'GeoNames postal centroid'}:null;
}
async function resolvePoint(place,env,stage,useOrs){
  const local=await localPostalPoint(place,env);if(local)return local;
  const point=useOrs?await orsPoint(place,env,stage):await postcodePoint(place,env);
  return point?{point,source:useOrs?'HeiGIT postal geocoder':'Geoapify postal geocoder'}:null;
}
function routeSummary(summary,kind){
  if(!Number.isFinite(summary?.distance)||summary.distance<=0)return null;
  return {kind,km:Math.max(.1,Math.round(summary.distance/100)/10),minutes:Number.isFinite(summary.duration)?Math.round(summary.duration/60):null,toll:false,ferry:false,path:[]};
}
function fatalProviderError(error){return ['provider_auth','route_limit','provider_redirect'].includes(error?.routeCode);}
async function orsRouteForProfile(start,end,profile,env){
  let directionsError;
  try{
    const data=await orsJson('/openrouteservice/v2/directions/'+profile+'/json',{},env,{coordinates:[start,end],instructions:false,geometry:false,units:'m'},'directions',11000);
    const routes=(Array.isArray(data?.routes)?data.routes:[]).map(r=>routeSummary(r?.summary,'balanced')).filter(Boolean).slice(0,3);
    if(routes.length)return routes;
    directionsError={routeCode:'route_no_road',stage:'directions'};
  }catch(error){if(fatalProviderError(error))throw error;directionsError=error;}
  // Smaller road distance matrix is a documented alternate endpoint; no geometry needed.
  try{
    const data=await orsJson('/openrouteservice/v2/matrix/'+profile,{},env,{locations:[start,end],sources:['0'],destinations:['1'],metrics:['distance','duration'],units:'m'},'matrix',9000);
    const route=routeSummary({distance:data?.distances?.[0]?.[0],duration:data?.durations?.[0]?.[0]},'balanced');
    if(route)return [route];
    throw {routeCode:'route_no_road',stage:'matrix'};
  }catch(error){
    if(fatalProviderError(error))throw error;
    if(error?.routeCode==='route_no_road'&&directionsError?.routeCode!=='route_no_road')throw directionsError;
    throw error;
  }
}
async function orsRoutes(start,end,mode,env){
  const profile=mode==='heavy_truck'?'driving-hgv':'driving-car';
  return {routes:await orsRouteForProfile(start,end,profile,env),mode};
}
// Map geometry is requested only when useful. Never replace a routed path by a
// straight-line estimate, and never use a matrix for an explicitly chosen via route.
function decodeOrsPolyline(encoded, required=[]){
  if(typeof encoded!=='string'||!encoded||encoded.length>2000000)return [];
  let i=0,lat=0,lon=0;const points=[];
  function read(){
    let shift=0,result=0,byte;
    do{
      if(i>=encoded.length||shift>30)throw new Error('Invalid encoded route');
      byte=encoded.charCodeAt(i++)-63;if(byte<0||byte>63)throw new Error('Invalid encoded route');
      result|=(byte&31)<<shift;shift+=5;
    }while(byte>=32);
    return result&1?~(result>>>1):result>>>1;
  }
  try{
    while(i<encoded.length){lat+=read();lon+=read();const point=[lon/1e5,lat/1e5];if(!validCoordinates(point))return [];points.push(point);}
  }catch{return [];}
  return sampleGeometry({type:'LineString',coordinates:points},1500,required);
}
async function orsMapRoutes(points,mode,env){
  const profile=mode==='heavy_truck'?'driving-hgv':'driving-car';
  const base='/openrouteservice/v2/directions/'+profile;
  const body={coordinates:points,instructions:false,geometry:true,units:'m'};
  const data=await orsJson(base+'/json',{},env,body,'directions',15000);
  const routes=(Array.isArray(data?.routes)?data.routes:[]).slice(0,3).map(raw=>{
    const route=routeSummary(raw?.summary,'balanced');
    if(!route)return null;
    const path=typeof raw?.geometry==='string'?decodeOrsPolyline(raw.geometry,raw?.way_points||[]):sampleGeometry(raw?.geometry,1500,raw?.way_points||[]);
    return path.length>=2&&approximateKm(path[0],points[0])<=10&&approximateKm(path.at(-1),points.at(-1))<=10?{...route,path}:null;
  }).filter(Boolean);
  if(!routes.length)throw {routeCode:'route_geometry',stage:'directions'};
  return {routes,mode};
}
function inputWaypoint(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
  if(Object.hasOwn(raw,'lat')||Object.hasOwn(raw,'lon')){
    if(typeof raw.lat!=='number'||typeof raw.lon!=='number'||!validCoordinates([raw.lon,raw.lat]))return null;
    const point=routePoint([raw.lon,raw.lat]);return {kind:'map',point};
  }
  if(raw.city!=null&&(typeof raw.city!=='string'||raw.city.length>160))return null;
  const place=inputPlace(raw.country,raw.postcode,raw.city);
  return place?{kind:'postal',place,city:typeof raw.city==='string'?raw.city.trim():''}:null;
}
function distinctRoutes(routes) {
  return routes.filter((route, i) => !routes.slice(0,i).some(other =>
    Math.abs(route.km-other.km) < 1 &&
    (route.minutes === null || other.minutes === null || Math.abs(route.minutes-other.minutes) < 3) &&
    route.toll === other.toll && route.ferry === other.ferry)).slice(0,3);
}

export async function handleRateRoute(request, env) {
  if (request.method !== 'POST') return fail(405,'method','Use POST for a route lookup.');
  const declaredBytes = Number(request.headers.get('Content-Length'));
  if (declaredBytes > 8192) return fail(413,'bad_input','Route request is too large.');
  let payload;
  try {
    let length=0, body='';
    const reader = request.body?.getReader();
    const decoder = new TextDecoder();
    if (!reader) return fail(400,'bad_input','Enter country and postcode for both endpoints.');
    while (true) {
      const {value,done} = await reader.read();
      if (done) break;
      length+=value.byteLength;
      if (length>8192) { await reader.cancel(); return fail(413,'bad_input','Route request is too large.'); }
      body+=decoder.decode(value,{stream:true});
    }
    payload = JSON.parse(body+decoder.decode());
  } catch { return fail(400,'bad_input','Enter country and postcode for both endpoints.'); }
  const from = inputPlace(payload?.origin_country,payload?.origin_postcode,payload?.origin_city);
  const to = inputPlace(payload?.destination_country,payload?.destination_postcode,payload?.destination_city);
  if (!from || !to) return fail(400,'bad_input','Enter full postcodes and two-letter country codes for both endpoints.');
  if(payload?.geometry!==undefined&&typeof payload.geometry!=='boolean')return fail(400,'bad_input','Invalid route geometry option.');
  if(payload?.waypoints!==undefined&&(!Array.isArray(payload.waypoints)||payload.waypoints.length>5))return fail(400,'bad_input','Enter up to five intermediate waypoints.');
  const via=(payload?.waypoints||[]).map(inputWaypoint);
  if(via.some(point=>!point))return fail(400,'bad_input','Enter a valid intermediate postcode, or select a point on the map.');
  const detailed=payload?.geometry===true||via.length>0;
  if (!via.length && from.code===to.code && from.compact===to.compact) return fail(422,'postcode','Both points have the same postcode. Enter the actual local distance manually.');
  const useOrs=Boolean(env?.ORS_API_KEY);
  if (!useOrs && !env?.RATE_GEOAPIFY_API_KEY) return fail(503,'route_not_configured','Automatic routes need the free openrouteservice API key (ORS_API_KEY). Enter kilometres manually until configured.');
  const equipmentMode=Object.hasOwn(allowedModes,payload?.vehicle_type)?allowedModes[payload.vehicle_type]:'drive';
  const mode=useOrs&&equipmentMode==='light_truck'?'drive':equipmentMode;
  const key = JSON.stringify([useOrs?'ors':'geo',from.code,from.compact,from.cityKey,to.code,to.compact,to.cityKey,mode,detailed,via.map(v=>v.kind==='map'?v.point:[v.place.code,v.place.compact,v.place.cityKey])]);
  const cached = getCached(routeCache, key);
  if (cached) return result(200,cached);
  if (busy || Date.now()-lastRequest < 1800) return limited();
  busy = true;
  lastRequest = Date.now();
  try {
    const [start,end]=await Promise.all([resolvePoint(from,env,'loading',useOrs),resolvePoint(to,env,'delivery',useOrs)]);
    if (!start) return fail(422,'loading_postcode','Loading postcode not found. Check the code or enter km manually.');
    if (!end) return fail(422,'delivery_postcode','Delivery postcode not found. Check the code or enter km manually.');
    const stops=[];
    for(let i=0;i<via.length;i++){
      const v=via[i];
      if(v.kind==='map'){
        stops.push({lat:v.point[1],lon:v.point[0],coordinates:v.point,source:'selected map point'});
      }else{
        const resolved=await resolvePoint(v.place,env,'waypoint',useOrs);
        if(!resolved)return result(422,{code:'waypoint_postcode',error:'Intermediate postcode not found.',waypointIndex:i});
        stops.push({country:v.place.code,postcode:v.place.normalized,city:v.city,lon:routePoint(resolved.point)[0],lat:routePoint(resolved.point)[1],coordinates:routePoint(resolved.point),source:resolved.source});
      }
    }
    const points=[routePoint(start.point),...stops.map(v=>v.coordinates),routePoint(end.point)];
    const routed=useOrs
      ?detailed?await orsMapRoutes(points,mode,env):await orsRoutes(start.point,end.point,mode,env)
      :{routes:await getRoutes(start.point,end.point,mode,'balanced',env,points.slice(1,-1),detailed),mode};
    const balanced=routed.routes;
    if (!balanced.length) return providerFailure();
    let short = [];
    // A provider rejecting the additional route must not hide a valid first result.
    if(!useOrs&&!detailed)try { short = await getRoutes(start.point,end.point,mode,'short',env); } catch {}
    const data = {provider:useOrs?'openrouteservice':'Geoapify',mode:routed.mode,postalCentroids:start.source==='GeoNames postal centroid'||end.source==='GeoNames postal centroid'||stops.some(v=>v.source==='GeoNames postal centroid'),points,waypoints:stops,geometry:detailed,routes:distinctRoutes([...balanced,...short])};
    saveCached(routeCache,key,data,routeTtl,64);
    return result(200,data);
  } catch (error) {
    const stage=['loading','delivery','waypoint','directions','matrix','routing'].includes(error?.stage)?error.stage:'routing';
    const upstreamStatus=Number.isInteger(error?.status)&&error.status>=200&&error.status<=599?error.status:null;
    const transport=['dns','tls','timeout','redirect','connection','request'].includes(error?.transport)?error.transport:null;
    const upstreamCode=Number.isInteger(error?.upstreamCode)&&error.upstreamCode>=1000&&error.upstreamCode<=9999?error.upstreamCode:null;
    const diagnostic={stage,...(upstreamStatus?{upstreamStatus}:{}),...(transport?{transport}:{}),...(upstreamCode?{upstreamCode}:{})};
    // Only fixed stage/category/status; never log addresses, credentials or provider body.
    if(error?.routeCode==='route_limit')return limited();
    if(error?.routeCode==='provider_auth')return result(502,{code:'provider_auth',error:'Routing API rejected its key.',...diagnostic});
    if(error?.routeCode==='provider_timeout')return result(502,{code:'provider_timeout',error:'Routing provider timed out.',...diagnostic});
    if(error?.routeCode==='provider_http')return result(502,{code:'provider_http',error:'Routing provider returned an error.',...diagnostic});
    if(error?.routeCode==='provider_redirect')return result(502,{code:'provider_redirect',error:'Routing provider redirected; request safely stopped.',...diagnostic});
    if(error?.routeCode==='route_geometry')return result(422,{code:'route_geometry',error:'The provider did not return usable road geometry. Existing distance was not changed.',...diagnostic});
    if(error?.routeCode==='route_no_road')return result(422,{code:'route_no_road',error:'No road route returned.',...diagnostic});
    if(['provider_network','provider_response'].includes(error?.routeCode))return result(502,{code:error.routeCode,error:'Routing provider unavailable.',...diagnostic});
    return providerFailure();
  } finally { busy = false; }
}
