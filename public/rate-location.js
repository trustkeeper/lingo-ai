/*
 * Ephemeral Google Maps reference data for the current form.
 * Results are shown near the fields but are never written to ordinary form
 * values, localStorage, or a shipment record.
 */
function node(tag,text,className) {
  const item=document.createElement(tag);
  if (text) item.textContent=text;
  if (className) item.className=className;
  return item;
}
const pluck=field=>typeof field?.value==='string' ? field.value.trim() : '';
function readSide(queryField,countryField) {
  return {query:pluck(queryField),country:pluck(countryField).toUpperCase()};
}
function plausible(side) {
  return side.query.length>=2 && side.query.length<=64 &&
    (!side.country || /^[A-Z]{2}$/.test(side.country)) &&
    /^[\p{L}\p{M}\d .,'’ʼ-]+$/u.test(side.query);
}
const countryName= (()=>{try { return new Intl.DisplayNames(['en'],{type:'region'}); } catch {return null;}})();
function placeDescription(place) {
  const iso=place?.country || '';
  let country=iso;
  try { country=countryName?.of(iso)||iso; } catch {}
  return [place?.city || place?.postcode,place?.region===place?.city?'':place?.region,country].filter(Boolean).join(', ') + (iso ? ' ('+iso+')' : '');
}
function endpointDescription(title,place) {
  if (place?.state==='resolved') return title+': '+placeDescription(place);
  if (place?.state==='ambiguous') return title+': more than one place. Add its country/region: '+(place.candidates||[]).slice(0,5).map(placeDescription).join(' · ');
  return title+': not found. Enter the full postcode or add the country.';
}
function kmLabel(km) { return new Intl.NumberFormat(undefined,{maximumFractionDigits:1}).format(km)+' km'; }

export function attachRateLocations({
  originInput,destinationInput,originCountry,destinationCountry,distanceInput,
  token,isCurrent=()=>true,onResolved=()=>{},statusHost
}) {
  const fields=[originInput,destinationInput,originCountry,destinationCountry].filter(Boolean);
  if (!originInput || !destinationInput) return {destroy(){},refresh(){},getResolved(){return null;},getTransientDistance(){return null;},isProviderDistance(){return false;}};
  const owned=node('div',null,'rate-location-status');
  const live=node('p','Enter a city or full postcode at both ends.','rate-note');
  live.setAttribute('role','status');
  const detail=node('p',null,'rate-note');
  const attribution=node('p',null,'rate-note');
  attribution.hidden=true;
  const brand=node('span','Google Maps');
  brand.setAttribute('translate','no');
  brand.setAttribute('aria-label','Google Maps');
  attribution.append(brand,' · Approximate car route, not a truck route.');
  owned.append(live,detail,attribution);
  if (statusHost) statusHost.append(owned);
  else if (distanceInput?.parentElement) distanceInput.parentElement.after(owned);
  else destinationInput.after(owned);
  let generation=0,timer=null,controller=null,resolved=null,disabled=false,dead=false;
  let previousSig='', completedSig='';
  const liveOn=()=>!dead && isCurrent() && owned.isConnected;
  const originalPlaceholder=distanceInput?.getAttribute('placeholder');
  const restorePlaceholder=()=>{
    if (!distanceInput) return;
    if (originalPlaceholder===null || originalPlaceholder===undefined) distanceInput.removeAttribute('placeholder');
    else distanceInput.setAttribute('placeholder',originalPlaceholder);
  };
  const measure=()=>({origin:readSide(originInput,originCountry),destination:readSide(destinationInput,destinationCountry)});
  const clearReference=()=>{
    if (resolved) { resolved=null; onResolved(null); }
    detail.textContent='';
    attribution.hidden=true;
    restorePlaceholder();
  };
  async function lookup(payload,sig,ticket) {
    if (!liveOn() || ticket!==generation) return;
    const here=new AbortController();
    controller=here;
    const timeout=setTimeout(()=>here.abort(),18000);
    try {
      live.textContent='Checking locations and road distance…';
      const bearer=typeof token==='function' ? await token() : token;
      if (!liveOn() || ticket!==generation) return;
      if (!bearer) {
        live.textContent='Sign in to look up locations. You can enter kilometres manually.';
        return;
      }
      const result=await fetch('/api/rate-google',{method:'POST',
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+bearer},
        body:JSON.stringify(payload),signal:here.signal});
      const data=await result.json().catch(()=>({}));
      if (!liveOn() || ticket!==generation || JSON.stringify(measure())!==sig) return;
      if (!result.ok) {
        if (result.status===503 && data.code==='google_not_configured') disabled=true;
        live.textContent=typeof data.error==='string' ? data.error : 'Lookup unavailable. Enter kilometres manually.';
        return;
      }
      if (!['ok','needs_country','not_found','no_route'].includes(data.status)) throw new Error('Bad response');
      attribution.hidden=false;
      resolved=data;
      completedSig=sig;
      detail.textContent=[endpointDescription('Loading',data.origin),endpointDescription('Delivery',data.destination)].join(' · ');
      if (Number.isFinite(data.distanceKm) && data.distanceKm>0) {
        const km=kmLabel(data.distanceKm);
        live.textContent='Google Maps reference: '+km+'. Enter the actual distance to save it.';
        if (distanceInput && !pluck(distanceInput)) distanceInput.setAttribute('placeholder',km+' reference only');
      } else {
        live.textContent=data.status==='needs_country' ? 'Choose the right country or specify the region.'
          : data.status==='no_route' ? 'No car route was returned. Enter the distance manually.'
          : 'Check both places or enter the distance manually.';
      }
      onResolved(data);
    } catch (failure) {
      if (!liveOn() || ticket!==generation) return;
      live.textContent=failure?.name==='AbortError'?'Lookup timed out. Enter the distance manually.':'Lookup unavailable. Enter the distance manually.';
    } finally { clearTimeout(timeout); }
  }
  function refresh(force=false) {
    const payload=measure(),sig=JSON.stringify(payload);
    if (!force && sig===previousSig && (timer!==null || controller || sig===completedSig)) return;
    previousSig=sig;
    clearTimeout(timer);
    timer=null;
    controller?.abort();
    controller=null;
    const ticket=++generation;
    clearReference();
    if (disabled) { live.textContent='Google Maps lookup is not configured. Enter countries and kilometres manually.'; return; }
    if (!plausible(payload.origin)||!plausible(payload.destination)) {
      live.textContent='Enter a city or full postcode at both ends.';
      return;
    }
    live.textContent='Checking locations when you finish typing…';
    timer=setTimeout(()=>{timer=null;void lookup(payload,sig,ticket);},1000);
  }
  const listen=event=>{if (!event.isComposing) refresh();};
  for (const field of fields) {
    field.addEventListener('input',listen);
    field.addEventListener('change',listen);
    field.addEventListener('compositionend',listen);
  }
  refresh();
  return {
    destroy() {
      dead=true;
      generation++;
      clearTimeout(timer);
      controller?.abort();
      for (const field of fields) {
        field.removeEventListener('input',listen);
        field.removeEventListener('change',listen);
        field.removeEventListener('compositionend',listen);
      }
      restorePlaceholder();
      owned.remove();
    },
    refresh() { refresh(true); },
    getResolved() { return liveOn() ? resolved : null; },
    getTransientDistance() {
      return liveOn() && Number.isFinite(resolved?.distanceKm) ? resolved.distanceKm : null;
    },
    // Provider data never becomes the user's saved distance value.
    isProviderDistance() { return false; }
  };
}
