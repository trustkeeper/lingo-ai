/*
 * Optional, session-only Google Maps reference data. Caller must authenticate
 * before invoking. Do not write returned Google Maps data into freight history.
 * https://developers.google.com/maps/documentation/geocoding/guides-v3/requests-geocoding
 * https://developers.google.com/maps/documentation/routes/compute_route_directions
 * https://developers.google.com/maps/documentation/routes/policies
 * https://developers.google.com/maps/documentation/geocoding/policies
 */
const mode = 'drive';
const source = 'Google Maps';
let running = 0;
const sessions = new Map();
const postLen = {AT:4,BE:4,BG:4,CH:4,CZ:5,DE:5,DK:4,EE:5,ES:5,FI:5,FR:5,GR:5,HR:5,HU:4,IT:5,LT:5,LU:4,LV:4,NO:4,PL:5,PT:7,RO:6,SE:5,SI:4,SK:5,UA:5};
const localityTypes = ['locality','postal_town','administrative_area_level_3','administrative_area_level_4'];
const preciseAddress = /(?:@|\b(?:street|strasse|straße|ulitsa|avenue|ulica|street|boulevard|road|gasse)\b|\b(?:rue|ul\.?|al\.?)\s+)/iu;

function response(status, data) {
  return new Response(JSON.stringify(data), {status, headers: {'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store'}});
}
function error(status,code,message) { return response(status,{code,error:message}); }
function shortCode(value) {
  return typeof value==='string' && /^[a-z]{2}$/i.test(value.trim()) ? value.trim().toUpperCase() : '';
}
function compact(value) { return String(value || '').normalize('NFC').replace(/[ -]/g,'').toUpperCase(); }
function postfix(postcode,country) {
  const clean=compact(postcode);
  return country==='LV' || country==='LT' ? clean.replace(new RegExp('^'+country+'(?=\\d)'),'') : clean;
}
function isPostcode(text,country) {
  const clean=postfix(text,country);
  if (/^\d{3,8}$/.test(clean)) return !postLen[country] || clean.length===postLen[country];
  if (!country || country==='GB') {
    if (/^(?:[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}|GIR0AA)$/.test(clean)) return true;
  }
  if (!country || country==='NL') {
    if (/^\d{4}[A-Z]{2}$/.test(clean)) return true;
  }
  return (!country || country==='IE') && /^[A-Z]\d[A-Z\d][A-Z\d]{4}$/.test(clean);
}
function cleanedPlace(payload) {
  if (!payload || typeof payload.query!=='string') return null;
  let query = payload.query.normalize('NFC').trim().replace(/\s+/gu,' ');
  if (!query || query.length>64 || preciseAddress.test(query) || /[\p{Cc}\p{Cf}]/u.test(query)) return null;
  let country=shortCode(payload.country);
  if (payload.country && !country) return null;
  const prefix=query.match(/^([A-Z]{2})[ -]+(?=\d)/);
  const suffix=query.match(/,\s*([A-Z]{2})$/);
  const tagged=prefix?.[1] || suffix?.[1] || '';
  if (tagged) {
    if (country && country!==tagged) return null;
    country=tagged;
    query=prefix?query.slice(prefix[0].length):query.slice(0,-suffix[0].length);
  }
  if (isPostcode(query,country)) return {query,country,postcode:true};
  if (!/^[\p{L}][\p{L}\p{M} .,'’ʼ-]{0,62}[\p{L}\p{M}.]$/u.test(query) || query.split(',').length>2) return null;
  return {query,country,postcode:false};
}
async function read(request) {
  if (Number(request.headers.get('Content-Length'))>2048) return null;
  let length=0,body='';
  const reader=request.body?.getReader();
  if (!reader) return null;
  const decoder=new TextDecoder();
  while (true) {
    const {value,done}=await reader.read();
    if (done) break;
    length+=value.byteLength;
    if (length>2048) { await reader.cancel(); return null; }
    body+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(body+decoder.decode());
}
function component(row,type) {
  return row.address_components?.find(part=>Array.isArray(part?.types)&&part.types.includes(type));
}
function label(value) {
  return typeof value==='string' ? value.replace(/[\p{Cc}\p{Cf}]/gu,'').trim().slice(0,100) : '';
}
function locationRow(row,place) {
  if (!row || row.partial_match || !Array.isArray(row.types) || !Array.isArray(row.address_components)) return null;
  const country=shortCode(component(row,'country')?.short_name);
  if (!country || (place.country && place.country!==country)) return null;
  const placeId=typeof row.place_id==='string' && /^[A-Za-z0-9_-]{4,320}$/.test(row.place_id) ? row.place_id : '';
  if (!placeId) return null;
  const locality=localityTypes.map(type=>component(row,type)).find(Boolean);
  if (place.postcode) {
    if (!row.types.includes('postal_code')) return null;
    const returnedCode=component(row,'postal_code')?.long_name;
    if (!returnedCode || postfix(returnedCode,country)!==postfix(place.query,country)) return null;
  } else if (!row.types.some(type=>localityTypes.includes(type) || type==='administrative_area_level_2') || !locality) {
    return null;
  }
  const city=label(locality?.long_name) || label(component(row,'administrative_area_level_2')?.long_name);
  const postcode=place.postcode ? label(component(row,'postal_code')?.long_name) : '';
  if (!city && !postcode) return null;
  const region=label(component(row,'administrative_area_level_1')?.long_name);
  return {city,postcode,country,region,placeId};
}
function publicPlace(row) {
  return {city:row.city,country:row.country,...(row.postcode && {postcode:row.postcode}),...(row.region && {region:row.region})};
}
async function geocode(place,key) {
  const api=new URL('https://maps.googleapis.com/maps/api/geocode/json');
  api.searchParams.set('language','en');
  api.searchParams.set('key',key);
  const filters=[];
  if (place.country) filters.push('country:'+place.country);
  if (place.postcode) filters.push('postal_code:'+place.query);
  else api.searchParams.set('address',place.query);
  if (filters.length) api.searchParams.set('components',filters.join('|'));
  const res=await fetch(api.toString(), {headers:{Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(6000)});
  if (!res.ok) throw new Error(res.status===429?'rate_limit':'provider_error');
  const data=await res.json();
  if (data.status==='OVER_QUERY_LIMIT' || data.status==='OVER_DAILY_LIMIT') throw new Error('rate_limit');
  if (data.status==='REQUEST_DENIED') throw new Error('provider_denied');
  if (data.status!=='OK' && data.status!=='ZERO_RESULTS') throw new Error('provider_error');
  const places=[];
  for (const raw of (Array.isArray(data.results)?data.results:[]).slice(0,20)) {
    const item=locationRow(raw,place);
    if (item && !places.some(candidate=>candidate.placeId===item.placeId)) places.push(item);
  }
  if (!places.length) return {state:'not_found'};
  if (places.length>1) return {state:'ambiguous',candidates:places.slice(0,5).map(publicPlace)};
  return {state:'resolved', place:places[0]};
}
async function routeDistance(start,end,key) {
  if (start.placeId===end.placeId) return null;
  const res=await fetch('https://routes.googleapis.com/directions/v2:computeRoutes',{
    method:'POST',
    headers:{Accept:'application/json','Content-Type':'application/json','X-Goog-Api-Key':key,'X-Goog-FieldMask':'routes.distanceMeters'},
    redirect:'error',signal:AbortSignal.timeout(10000),
    body:JSON.stringify({origin:{placeId:start.placeId},destination:{placeId:end.placeId},travelMode:'DRIVE',routingPreference:'TRAFFIC_UNAWARE'})
  });
  if (!res.ok) {
    if (res.status===404) return null;
    throw new Error(res.status===429?'rate_limit':res.status===403?'provider_denied':'provider_error');
  }
  const data=await res.json();
  const meters=data?.routes?.[0]?.distanceMeters;
  return Number.isInteger(meters) && meters>0 && meters<=50000000 ? Math.max(0.1,Math.round(meters/100)/10) : null;
}
function publishLocation(value) {
  return value.state==='resolved' ? {state:'resolved',...publicPlace(value.place)} : value;
}
function allowLookup(request) {
  const id=request.headers.get('CF-Connecting-IP') || 'local';
  const now=Date.now();
  const budget=sessions.get(id);
  if (running>=2 || (budget && (now-budget.last<1800 || (now-budget.start<600000 && budget.count>=12)))) return false;
  if (sessions.size>=250 && !sessions.has(id)) sessions.delete(sessions.keys().next().value);
  if (budget && now-budget.start<600000) { budget.last=now; budget.count++; }
  else sessions.set(id,{start:now,last:now,count:1});
  return true;
}

export async function handleRateGoogle(request,env) {
  if (request.method!=='POST') return error(405,'bad_method','Use POST for a route lookup.');
  let input;
  try { input=await read(request); } catch {}
  const start=cleanedPlace(input?.origin);
  const end=cleanedPlace(input?.destination);
  if (!start || !end) return error(400,'bad_input','Enter a city or full postcode at both ends; don’t enter street addresses.');
  const key=env?.RATE_GOOGLE_MAPS_API_KEY;
  if (typeof key!=='string' || !key.trim()) return error(503,'google_not_configured','Google Maps lookup is not configured. Enter countries and kilometres manually.');
  if (!allowLookup(request)) return error(429,'rate_limit','Google Maps lookup limit reached. Try later or enter the distance manually.');
  running++;
  try {
    const [a,b]=await Promise.all([geocode(start,key),geocode(end,key)]);
    const origin=publishLocation(a),destination=publishLocation(b);
    let status='ok',distanceKm=null;
    if ([a,b].some(r=>r.state==='ambiguous')) status='needs_country';
    else if ([a,b].some(r=>r.state==='not_found')) status='not_found';
    else if (!(distanceKm=await routeDistance(a.place,b.place,key))) status='no_route';
    return response(200,{status,origin,destination,distanceKm,source,mode});
  } catch (failure) {
    if (failure?.message==='rate_limit') return error(429,'rate_limit','Google Maps usage limit reached. Try later or enter the distance manually.');
    if (failure?.message==='provider_denied') return error(503,'google_not_configured','Google Maps lookup is unavailable. Enter countries and kilometres manually.');
    return error(502,'google_unavailable','Google Maps couldn’t return a route. Enter the distance manually.');
  } finally { running--; }
}
