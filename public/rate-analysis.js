import { estimateRate } from './rate-engine.js?rev=1';
import { createRateHistory, parseShipmentLocation, soloVehicleType } from './rate-history.js?rev=10';
import { attachPostalSuggestions } from './postal-lookup.js?rev=2';
import { attachRateLocations, safeRoute, routeFailureMessage } from './rate-location.js?rev=9';

const eur = new Intl.NumberFormat('en-IE',{style:'currency',currency:'EUR',maximumFractionDigits:0});
const num = new Intl.NumberFormat('en-IE',{maximumFractionDigits:2});
const node = (name, value, cls) => {
  const el=document.createElement(name); if(value!==undefined) el.textContent=value; if(cls)el.className=cls; return el;
};
const showSigned = n => !Number.isFinite(n) ? '—' : (n>0?'+':'')+eur.format(n);
const localDate=()=>{
  const d=new Date(); return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
};

const workbook = `
  <div class="rate-tabbar" role="group" aria-label="Rate Analysis sections">
    <button type="button" class="note-tab active" data-rate-view="history" aria-pressed="true">Transport History</button>
    <button type="button" class="note-tab" data-rate-view="calculator" aria-pressed="false">Rate Calculator</button>
  </div>
  <div id="rateHistoryPanel"></div>
  <div id="rateCalculatorPanel" hidden>
    <div class="rate-calc-grid">
      <form class="rate-panel" id="rateEstimateForm">
        <h2>New rate estimate</h2>
        <p class="rate-note">Use comparable completed trips to estimate what a carrier may charge. Your price to the customer is your decision.</p>
        <div class="rate-fields">
          <label>Loading<input name="origin" placeholder="FR 75001 or Paris" maxlength="120" required autocomplete="off"></label>
          <label>Delivery<input name="destination" placeholder="PL 00-001 or Warsaw" maxlength="120" required autocomplete="off"></label>
          <label>Distance (km)<input name="distance" type="number" step="0.1" min="1" max="20000" required inputmode="decimal"></label>
          <label>Quote date<input name="date" type="date" required></label>
          <label>Vehicle<select name="vehicle" required><option value="13.6m">13.6 LDM</option><option value="3.5t">Van 3.5t</option><option value="solo">Solo</option><option value="other">Other (legacy)</option></select></label>
          <label id="calcSoloLength" hidden>Solo length<input name="soloLength" type="number" step="0.01" min="6" max="9" inputmode="decimal" disabled></label>
          <label>Body type<select name="body" required><option value="curtain">Curtain / Tautliner</option><option value="reefer">Reefer</option><option value="box">Box</option><option value="other">Other</option></select></label>
          <label>Weight (t)<input name="weight" type="number" step="0.01" min="0.01" max="80" inputmode="decimal"></label>
          <label>Load length (m)<input name="metres" type="number" step="0.1" min="0.1" max="25" inputmode="decimal"></label>
          <label>Temperature (°C)<input name="temperature" type="number" step="0.1" min="-100" max="80" inputmode="decimal"></label>
          <label>Return-load outlook<select name="returnLoad"><option value="">Unknown</option><option value="easy">Easy to find</option><option value="normal">Normal</option><option value="hard">Hard to find</option></select></label>
          <label>Customer price (€), optional<input name="sell" type="number" step="0.01" min="1" max="100000" inputmode="decimal"></label>
          <div class="rate-flags"><label><input name="adr" type="checkbox"> ADR</label><label><input name="tail_lift" type="checkbox"> Tail lift</label></div>
        </div>
        <div id="rateCalculatorRoutes"></div>
        <details class="rate-market">
          <summary>Market observations (optional)</summary>
          <p class="rate-note">Upload up to 3 JPG, PNG or WebP screenshots (4 MB each). Images go to Gemini only when you click Read screenshots. Remove contact details or confidential information first. Listings alone are not proof that trucks are scarce.</p>
          <input type="file" id="rateMarketImages" accept="image/png,image/jpeg,image/webp" multiple aria-label="Freight-board screenshots">
          <button type="button" class="secondary-action" id="rateMarketRead">Read screenshots</button>
          <p class="rate-note" id="rateMarketStatus" role="status"></p>
          <div id="rateMarketOutput" class="rate-market-results"></div>
          <label for="rateActualQuotes">Confirmed current carrier quotes for this same lane and equipment (EUR, one per line)</label>
          <textarea id="rateActualQuotes" rows="3" maxlength="180" inputmode="decimal"></textarea>
          <label class="rate-tick"><input type="checkbox" id="rateMarketConfirm"> I verified these are comparable carrier quotes, not load listing prices.</label>
        </details>
        <div class="rate-actions"><button type="submit" class="primary-action">Estimate carrier rate</button></div>
      </form>
      <section class="rate-panel rate-result" id="rateEstimateResult" aria-label="Rate estimate" aria-live="polite">
        <h2>Rate estimate</h2><p class="rate-note">Enter a lane and equipment to get an estimate from comparable trips.</p>
      </section>
    </div>
  </div>`;

function fileData(file) {
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=()=>reject(new Error('Could not read the file.'));
    reader.readAsDataURL(file);
  });
}
function showMarketReading(host, value) {
  host.replaceChildren();
  host.append(node('p', `Visible loads: ${value.loads ?? 'not verified'} · Visible vehicles: ${value.vehicles ?? 'not verified'}. These are only the screenshots, not the whole market.`));
  if(!value.prices?.length) {host.append(node('p','No explicit readable prices and currencies.'));return;}
  const list=node('ul');
  for(const entry of value.prices){
    const from=[entry.origin_country,entry.origin_postcode].filter(Boolean).join(' ');
    const to=[entry.destination_country,entry.destination_postcode].filter(Boolean).join(' ');
    const kind=({carrier_quote:'carrier quote — verify',load_listing:'listing price',unknown:'price type unclear'})[entry.type] || 'price type unclear';
    list.append(node('li',`${num.format(entry.price)} ${entry.currency} · ${from || '?'} → ${to || '?'} · ${kind}`));
  }
  host.append(list,node('p','Only independently verified carrier quotes entered below can affect your estimate.'));
}
function paintEstimate(host, estimate, quote, customerPrice) {
  host.replaceChildren(node('h2','Rate estimate'));
  if(estimate.status!=='ok') {
    host.append(node('p',estimate.status==='invalid'?'Check the route, equipment and distance.':'Not enough comparable completed trips for a price range.','rate-result-state'));
    if(estimate.count) host.append(node('p',`${estimate.count} comparable trip${estimate.count===1?'':'s'} found.`));
  } else {
    host.append(node('p','Estimated carrier rate','rate-note'),node('p',`${eur.format(estimate.range.low)} – ${eur.format(estimate.range.high)}`,'rate-price'),
      node('p',`Central estimate ${eur.format(estimate.central)} · ${estimate.count} comparable trips · ${estimate.confidence} confidence`,'rate-note'));
    const km=Number(quote.distance_km);
    host.append(node('p',`${num.format(estimate.central/km)} €/km · €1/km baseline ${showSigned(estimate.central-km)}`));
    if(customerPrice) host.append(node('p',`At your customer price ${eur.format(customerPrice)}, estimated margin is ${showSigned(customerPrice-estimate.range.high)} to ${showSigned(customerPrice-estimate.range.low)}.`));
  }
  if(estimate.reasons?.length) {
    const list=node('ul',undefined,'rate-reasons');
    for(const text of estimate.reasons) list.append(node('li',text)); host.append(list);
  }
  if(estimate.examples?.length) {
    const more=node('details'), list=node('ul',undefined,'rate-reasons');
    more.append(node('summary','Comparable trips'));
    for(const row of estimate.examples.slice(0,12)) {
      list.append(node('li',`${row.sale_date} · ${row.origin_country} ${row.origin_postcode} → ${row.destination_country} ${row.destination_postcode} · ${num.format(row.distance_km)} km · ${eur.format(row.carrier_price)}`));
    }
    more.append(list); host.append(more);
  }
  host.append(node('p','A planning range, not a live quote or a guaranteed price.','rate-note'));
}

export function mountRateAnalysis({root,supabase,userId,token,isCurrent}) {
  root.innerHTML=workbook;
  const alive=()=>isCurrent() && root.isConnected;
  let rows=[], historyStatus=null;
  const form=root.querySelector('#rateEstimateForm');
  form.elements.date.value=localDate();
  const result=root.querySelector('#rateEstimateResult');
  const getRoute=()=>Object.fromEntries(['origin','destination'].flatMap(side=>{const p=parseShipmentLocation(form.elements[side].value);return [[side+'_country',p.country],[side+'_postcode',p.postcode],[side+'_city',p.city]];}));
  const stopPostal=['origin','destination'].map(side=>attachPostalSuggestions(form.elements[side]));
  const selectedVehicle=()=>form.elements.vehicle.value==='solo'?soloVehicleType(form.elements.soloLength.value):form.elements.vehicle.value;
  const toggleSolo=()=>{const show=form.elements.vehicle.value==='solo';root.querySelector('#calcSoloLength').hidden=!show;form.elements.soloLength.disabled=!show;form.elements.soloLength.required=show;};
  form.elements.vehicle.addEventListener('change',()=>{if(form.elements.vehicle.value==='solo'&&!form.elements.soloLength.value)form.elements.soloLength.value='6';toggleSolo();});toggleSolo();
  const routeControl=attachRateLocations({statusHost:root.querySelector('#rateCalculatorRoutes'),getRoute:()=>({...getRoute(),vehicle_type:selectedVehicle()}),routeFields:['origin','destination','vehicle','soloLength'].map(k=>form.elements[k]),distanceInput:form.elements.distance,token,isCurrent:alive,onDistance:(km,source)=>{if(source)form.elements.distance.dataset.source=source;else delete form.elements.distance.dataset.source;}});
  async function requestMapRoute(payload,{signal}={}){
    const checked=safeRoute(()=>payload);
    if(!checked)throw new Error('Choose complete loading and delivery postcodes first.');
    const sessionToken=typeof token==='function'?await token():token;
    if(!sessionToken||!alive())throw new Error('Sign in to calculate a route.');
    const waypoints=Array.isArray(payload.waypoints)?payload.waypoints:[];
    if(waypoints.length>5)throw new Error('Maximum 5 intermediate waypoints.');
    const body=JSON.stringify({...checked,geometry:true,waypoints});
    const send=()=>fetch('/api/rate-route',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+sessionToken},body,signal});
    let response=await send();
    // Initial automatic km and opening a map may overlap. Retry once after busy window.
    if(response.status===429&&!signal?.aborted){
      await new Promise((resolve,reject)=>{let timer;const stop=()=>{clearTimeout(timer);reject(new DOMException('Aborted','AbortError'));};timer=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},2000);if(signal?.aborted)stop();else signal?.addEventListener('abort',stop,{once:true});});
      if(!alive())throw new Error('Route calculator closed.');
      response=await send();
    }
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(routeFailureMessage(response.status,data));
    if(!Array.isArray(data.routes?.[0]?.path)||data.routes[0].path.length<2)throw new Error('Road geometry was not returned.');
    return data;
  }
  const historyController=createRateHistory({
    root:root.querySelector('#rateHistoryPanel'),supabase,userId,isCurrent:alive,requestRoute:requestMapRoute,
    locationPicker: options=>attachRateLocations({...options,token,isCurrent:()=>alive()&&(options.isCurrent?.()??true)}),
    onRows:(loaded,status)=>{ if(alive()){rows=Array.isArray(loaded)?loaded:[];historyStatus=status??{ok:true};} }
  });
  const panels=[root.querySelector('#rateHistoryPanel'),root.querySelector('#rateCalculatorPanel')];
  const buttons=[...root.querySelectorAll('[data-rate-view]')];
  for(const button of buttons) button.addEventListener('click',()=>{
    const idx=button.dataset.rateView==='history'?0:1;
    panels.forEach((item,i)=>{item.hidden=i!==idx;});
    buttons.forEach((item,i)=>{item.classList.toggle('active',i===idx);item.setAttribute('aria-pressed',String(i===idx));});
  });

  const screenshots=root.querySelector('#rateMarketImages');
  const screenshotButton=root.querySelector('#rateMarketRead');
  const marketStatus=root.querySelector('#rateMarketStatus');
  const marketOutput=root.querySelector('#rateMarketOutput');
  screenshotButton.addEventListener('click', async()=>{
    const files=[...screenshots.files];
    if(!files.length || files.length>3 || files.some(file=>file.size>4*1024*1024||!['image/png','image/jpeg','image/webp'].includes(file.type))) {
      marketStatus.textContent='Choose 1–3 JPG, PNG or WebP screenshots, up to 4 MB each.'; return;
    }
    screenshotButton.disabled=screenshots.disabled=true;
    marketStatus.textContent='Reading screenshots…'; marketOutput.replaceChildren();
    try {
      const sessionToken=await token();
      if(!sessionToken||!alive()) return;
      const images=await Promise.all(files.map(fileData));
      if(!alive()) return;
      const reply=await fetch('/api/rate-market',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+sessionToken},body:JSON.stringify({images}),signal:AbortSignal.timeout(45000)});
      const value=await reply.json();
      if(!alive()) return;
      if(!reply.ok) throw new Error(value.error||'Screenshots unavailable.');
      showMarketReading(marketOutput,value);
      marketStatus.textContent='Review the detected values against the screenshots.';
      screenshots.value='';
    } catch(error) {
      if(alive()) marketStatus.textContent=error.message==='Failed to fetch'?'Screenshot service unavailable.':error.message || 'Screenshot reading failed.';
    } finally { if(alive()) screenshotButton.disabled=screenshots.disabled=false; }
  });
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(!alive())return;
    if(!historyStatus) {
      result.replaceChildren(node('h2','Rate estimate'),node('p','Loading shipment history. Try again in a moment.'));
      return;
    }
    if(!historyStatus.ok) {
      result.replaceChildren(node('h2','Rate estimate'),node('p','Shipment history could not be loaded. Open Transport History and retry first.'));
      return;
    }
    const value=name=>form.elements[name].value;
    const qty=name=>value(name)==='' ? null : Number(value(name));
    const quote={...getRoute(),sale_date:value('date'),distance_km:qty('distance'),vehicle_type:selectedVehicle(),body_type:value('body'),
      return_load:value('returnLoad'),load_details:{solo_length_m:value('vehicle')==='solo'?qty('soloLength'):null,weight_t:qty('weight'),loading_m:qty('metres'),adr:form.elements.adr.checked,tail_lift:form.elements.tail_lift.checked,temperature:qty('temperature')}};
    const verified=root.querySelector('#rateMarketConfirm').checked;
    const lines=root.querySelector('#rateActualQuotes').value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
    const parsed=lines.map(line=>/^\d{1,5}(?:[.,]\d{1,2})?$/.test(line) ? Number(line.replace(',','.')) : NaN);
    if(verified && parsed.some(price=>!Number.isFinite(price)||price<=0)) {
      result.replaceChildren(node('h2','Rate estimate'),node('p','Enter positive EUR amounts, one quote per line.')); return;
    }
    const market=verified?parsed.slice(0,10).map(price=>({...quote,sale_date:localDate(),carrier_price:price,source:'confirmed_carrier_quote',currency:'EUR'})):[];
    const estimate=estimateRate(rows,quote,market);
    paintEstimate(result,estimate,quote,qty('sell'));
    if(historyStatus.capped) result.append(node('p','Only the newest portion of your history was loaded.','rate-note'));
  });
  return {dispose:()=>{stopPostal.forEach(stop=>stop());routeControl?.destroy?.();historyController?.dispose?.();}};
}
