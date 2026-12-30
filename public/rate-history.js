import {attachPostalSuggestions} from './postal-lookup.js?rev=2';
import {attachRateMap} from './rate-map.js?rev=2';
const VEHICLES = Object.freeze({
  '3.5t': 'Van 3.5t', '6m': 'Solo · 6 m', '7m': 'Solo · 7 m', '8m': 'Solo · 8 m', '9m': 'Solo · 9 m',
  '13.6m': '13.6 LDM', other: 'Other (legacy)'
});
const VEHICLE_CHOICES=[["3.5t","Van 3.5t"],["solo","Solo"],["13.6m","13.6 LDM"],["other","Other (legacy)"]];

const soloType=v=>/^[6-9]m$/.test(v||"");
// Keep the original database vehicle enum; exact length lives in the existing JSON details.
export function validSoloLength(value){const n=Number(String(value??'').replace(',','.'));return Number.isFinite(n)&&n>=6&&n<=9?n:null;}
export function soloVehicleType(value){const n=validSoloLength(value);return n===null?'':Math.round(n)+'m';}
export function soloLengthOf(row){return soloType(row?.vehicle_type)?validSoloLength(row?.load_details?.solo_length_m)??Number(row.vehicle_type.slice(0,-1)):null;}
function vehicleLabel(row){const length=soloLengthOf(row);return length!==null?'Solo · '+length+' m':detailsOf(row).vehicle_other||VEHICLES[row.vehicle_type]||row.vehicle_type;}
const BODIES = Object.freeze({ curtain: 'Curtain', reefer: 'Frigo', box: 'Box', other: 'Other' });
const SELECT_FIELDS = 'id,user_id,sale_date,created_at,origin_country,origin_postcode,destination_country,destination_postcode,distance_km,carrier_price,customer_price,vehicle_type,body_type,load_details,client_name,notes';
const PAGE_SIZE = 100;
const ROW_CAP = 5000;
const VIEW_PAGE_SIZE = 100;
const STATUS_MISSING = 'Shipment storage is not available on this workspace yet. Ask the workspace owner to set up the private shipments table.';
const STATUS_SESSION = 'You no longer have access to shipment history. Sign in again.';
const EURO = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR', maximumFractionDigits: 2 });
const QUANTITY = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const DAY = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });

function el(tag, attrs = {}, ...items) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (key === 'class') node.className = val;
    else if (val !== undefined && val !== null) node.setAttribute(key, String(val));
  }
  node.append(...items);
  return node;
}
function button(label, type = 'button', klass = 'secondary-action') {
  return el('button', { type, class: klass }, label);
}
function localDay() {
  const now = new Date();
  const part = n => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${part(now.getMonth() + 1)}-${part(now.getDate())}`;
}
function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const dt = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(+dt) && dt.toISOString().slice(0, 10) === value;
}
function finiteNumber(value) {
  return value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
}
function normalizeCode(value) {
  return String(value || '').normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '');
}
function canonicalCountry(value) {
  const country = String(value || '').trim().toUpperCase();
  return country === 'UK' ? 'GB' : country;
}
const ISO_COUNTRIES = new Set(('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW').split(' '));
const countryNames = new Map();
for (const language of ['en','pl','ru','de','fr','pt','sr']) {
  try {
    const display = new Intl.DisplayNames(language,{type:'region',fallback:'none'});
    for (const code of ISO_COUNTRIES) {
      const label = display.of(code);
      if (label) countryNames.set(label.toLowerCase(),code);
    }
  } catch {}
}
for (const [label,code] of [['uk','GB'],['great britain','GB'],['england','GB'],['usa','US'],['czech republic','CZ']]) countryNames.set(label,code);

export function parseShipmentLocation(value,countryOverride='') {
  const raw = text(value).normalize('NFKC').replace(/\s+/g,' ');
  let city = raw, country = canonicalCountry(countryOverride);
  if (!ISO_COUNTRIES.has(country)) country='';
  const parts = raw.split(/[,;]+/).map(x=>x.trim()).filter(Boolean);
  if (parts.length > 1) {
    for (const edge of [parts.length-1,0]) {
      const part = parts[edge];
      const key = canonicalCountry(part);
      const code = ISO_COUNTRIES.has(key) ? key : countryNames.get(part.toLowerCase());
      if (code) {country ||= code; parts.splice(edge,1); city=parts.join(', ');break;}
    }
  }
  const short = city.match(/^([A-Za-z]{2})(?=[ 0-9-]|$)[ -]*/);
  if (short && (short[1]===short[1].toUpperCase() || /^[0-9]/.test(city.slice(short[0].length))) && ISO_COUNTRIES.has(canonicalCountry(short[1]))) {
    country ||= canonicalCountry(short[1]); city=city.slice(short[0].length);
  } else {
    const tokens = city.split(/\s+/);
    for(let i=Math.min(4,tokens.length-1);i>0;i--) {
      const label=tokens.slice(0,i).join(' ').toLowerCase(), code=countryNames.get(label);
      if (code) {country ||= code;city=tokens.slice(i).join(' ');break;}
    }
  }
  let postcode='';
  // Prefer distinctly formatted codes. An unqualified numeric token must be
  // at least four digits, so city districts are not guessed to be postcodes.
  const formats=country==='IE'?/^[A-Za-z][0-9A-Za-z]{2}\s?[0-9A-Za-z]{4}(?=$|[,\s])/:country==='GB'?/^[A-Z]{1,2}\d[A-Z0-9]?\s*\d[A-Z]{2}(?=$|[,\s])/i:
    country==='NL'?/^\d{4}(?: ?[A-Za-z]{2})?(?=$|[,\s])/:country==='PL'?/^\d{2}[- ]?\d{3}(?=$|[,\s])/:country==='PT'?/^\d{4}(?:[- ]\d{3})?(?=$|[,\s])/:
    country ? /^\d{4,8}(?:-\d{3,4})?(?=$|[,\s])/ : /^\d{4,8}(?:-\d{3,4})?(?=$|[,\s])/;
  const partial=country==='IE'?city.match(/^[A-Z][0-9A-Z]{2}(?=$|[,\s])/i):country?city.match(/^\d{1,3}(?=$|[,\s])/):null;
  const postal=city.match(formats)||partial;
  if (postal) {postcode=postal[0].toUpperCase();city=city.slice(postal[0].length).replace(/^[,\s]+/,'');}
  return {country,postcode,city,raw};
}
const POST_LEN={AT:4,BE:4,BG:4,CH:4,CZ:5,DE:5,DK:4,EE:5,ES:5,FI:5,FR:5,GR:5,HR:5,HU:4,IT:5,LT:5,LU:4,LV:4,NO:4,PL:5,PT:7,RO:6,SE:5,SI:4,SK:5,UA:5};
function fullPostcode(code,country){const c=normalizeCode(code);if(POST_LEN[country])return /^\d+$/.test(c)&&c.length===POST_LEN[country];if(country==='GB')return /^(?:[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}|GIR0AA)$/.test(c);if(country==='NL')return /^\d{4}[A-Z]{2}$/.test(c);if(country==='IE')return /^[A-Z]\d[A-Z\d][A-Z\d]{4}$/.test(c);return c.length>=4;}
function countryFlag(country){return el('span',{class:'country-flag','data-country':canonicalCountry(country),'aria-hidden':'true'});}
function locationCell(country,postcode,city){return el('td',{},el('span',{class:'rate-location-cell'},countryFlag(country),el('span',{},locationText(country,postcode,city))));}
function locationText(country, postcode, city) {
  return [country,postcode,city].filter(Boolean).join(' ');
}
function text(value) { return String(value ?? '').trim(); }
function printableDate(value) {
  return validDate(value) ? DAY.format(new Date(`${value}T00:00:00Z`)) : 'Date unknown';
}
function euro(value) { return finiteNumber(value) == null ? '—' : EURO.format(value); }
function number(value) { return finiteNumber(value) == null ? '—' : QUANTITY.format(value); }
function detailsOf(row) {
  return row.load_details && typeof row.load_details === 'object' && !Array.isArray(row.load_details) ? row.load_details : {};
}

export function shipmentMetrics(row) {
  const km = finiteNumber(row.distance_km);
  const carrier = finiteNumber(row.carrier_price);
  const customer = finiteNumber(row.customer_price);
  const canDivide = km !== null && km > 0;
  return {
    margin: carrier !== null && customer !== null ? Math.round((customer - carrier) * 100) / 100 : null,
    carrierPerKm: canDivide && carrier !== null ? carrier / km : null,
    customerPerKm: canDivide && customer !== null ? customer / km : null,
    vsEuroPerKm: canDivide && carrier !== null ? Math.round((carrier - km) * 100) / 100 : null
  };
}

export function matchesLocationPrefix(country, postcode, query) {
  const wanted = normalizeCode(query).replace(/^UK(?=\d|$)/,'GB');
  return !wanted || (canonicalCountry(country)+normalizeCode(postcode)).startsWith(wanted);
}
export function sortShipmentRows(rows, field='sale_date', direction='desc') {
  const values = {loading:r=>canonicalCountry(r.origin_country)+normalizeCode(r.origin_postcode), delivery:r=>canonicalCountry(r.destination_country)+normalizeCode(r.destination_postcode), client:r=>r.client_name||'', carrier:r=>detailsOf(r).carrier_name||'', vehicle:r=>vehicleLabel(r), carrierPerKm:r=>shipmentMetrics(r).carrierPerKm, vsEuroPerKm:r=>shipmentMetrics(r).vsEuroPerKm};
  const get=values[field] || (r=>r[field]);
  const sign=direction==='asc'?1:-1;
  const stamp=r=>{const value=Date.parse(r.created_at||detailsOf(r).recorded_at||'');return Number.isFinite(value)?value:null;};
  return rows.map((row,index)=>({row,index})).sort((a,b)=>{
    const x=get(a.row),y=get(b.row);
    if(x==null&&y!=null)return 1;if(y==null&&x!=null)return -1;
    const c=x==null?0:typeof x==='number'&&typeof y==='number'?x-y:String(x).localeCompare(String(y),undefined,{numeric:true,sensitivity:'base'});
    if(c)return sign*c;
    if(field==='sale_date'){
      const at=stamp(a.row),bt=stamp(b.row);
      if(at!=null&&bt!=null&&at!==bt)return sign*(at-bt);
      if(at==null&&bt!=null)return 1;if(bt==null&&at!=null)return -1;
    }
    return a.index-b.index;
  }).map(item=>item.row);
}
export function filterShipmentRows(rows, filters = {}) {
  const oc = normalizeCode(filters.originCountry);
  const dc = normalizeCode(filters.destinationCountry);
  const op = normalizeCode(filters.originPostcode);
  const dp = normalizeCode(filters.destinationPostcode);
  const client = text(filters.client).normalize('NFKC').toLocaleLowerCase();
  const carrier = text(filters.carrier).normalize('NFKC').toLocaleLowerCase();
  return rows.filter(row => (
    matchesLocationPrefix(row.origin_country,row.origin_postcode,filters.loading) &&
    matchesLocationPrefix(row.destination_country,row.destination_postcode,filters.delivery) &&
    (!oc || canonicalCountry(row.origin_country).startsWith(canonicalCountry(oc))) &&
    (!dc || canonicalCountry(row.destination_country).startsWith(canonicalCountry(dc))) &&
    (!op || normalizeCode(row.origin_postcode).startsWith(op)) &&
    (!dp || normalizeCode(row.destination_postcode).startsWith(dp)) &&
    (!client || text(row.client_name).normalize('NFKC').toLocaleLowerCase().includes(client)) &&
    (!carrier || text(detailsOf(row).carrier_name).normalize('NFKC').toLocaleLowerCase().includes(carrier)) &&
    (!filters.month || String(row.sale_date || '').startsWith(filters.month + '-')) &&
    (!filters.vehicle || (filters.vehicle==='solo' ? soloType(row.vehicle_type) && (!filters.soloMetres||soloLengthOf(row)===validSoloLength(String(filters.soloMetres).replace(/m$/,''))) : row.vehicle_type === filters.vehicle))
  ));
}

function csvCell(value) {
  let str = value == null ? '' : String(value);
  // CSV quote escaping does not neutralize spreadsheet formulas. Guard user text
  // whose first visible character could start a formula or a text-cell escape.
  if (typeof value !== 'number' && /^[\s\u0000-\u0020\uFEFF]*(?:[=+\-@＝＋－＠]|')|^[\t\r\n]/u.test(str.normalize('NFKC'))) str = "'" + str;
  return '"' + str.replace(/"/g, '""') + '"';
}

export function shipmentsCsv(rows) {
  const matrix = [[
    'Sale date', 'Loading country', 'Loading postcode', 'Loading city', 'Delivery country', 'Delivery postcode', 'Delivery city',
    'Distance (km)', 'Distance source', 'Carrier price (EUR)',
    'Carrier EUR/km', 'Carrier vs EUR 1/km (EUR)', 'Client', 'Carrier name', 'Vehicle', 'Body',
    'Cargo (t)', 'Loading metres', 'ADR', 'Tail lift', 'Notes'
  ]];
  for (const row of rows) {
    const m = shipmentMetrics(row);
    const d = detailsOf(row);
    matrix.push([
      row.sale_date, row.origin_country, row.origin_postcode, d.origin_city, row.destination_country, row.destination_postcode, d.destination_city,
      finiteNumber(row.distance_km), d.distance_source, finiteNumber(row.carrier_price),
      m.carrierPerKm === null ? null : Math.round(m.carrierPerKm * 10000) / 10000,
      m.vsEuroPerKm, row.client_name, d.carrier_name, vehicleLabel(row), d.body_other||row.body_type,
      finiteNumber(d.weight_t), finiteNumber(d.loading_m),
      typeof d.adr === 'boolean' ? (d.adr ? 'Yes' : 'No') : '',
      typeof d.tail_lift === 'boolean' ? (d.tail_lift ? 'Yes' : 'No') : '', row.notes
    ]);
  }
  return '\uFEFF' + matrix.map(row => row.map(csvCell).join(';')).join('\r\n') + '\r\n';
}

function storageError(error) {
  const code = error?.code;
  if (code === '42P01' || code === 'PGRST205' || code === 'PGRST204' || code === '42703') return STATUS_MISSING;
  if (code === '42501' || code === 'PGRST301' || code === 'PGRST303' || error?.status === 401) return STATUS_SESSION;
  return 'Could not load shipment history. Try Refresh.';
}
function attachSignal(query, signal) {
  return signal && typeof query.abortSignal === 'function' ? query.abortSignal(signal) : query;
}

export async function readShipmentRows(supabase, userId, { signal, cap = ROW_CAP, pageSize = PAGE_SIZE } = {}) {
  if (!userId || !supabase?.from) throw new Error('Shipment history requires a signed-in user.');
  const result = [];
  const seen = new Set();
  let total = null, offset = 0, exhausted = false;
  while (offset <= cap) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const end = Math.min(cap, offset + pageSize - 1);
    const query = supabase.from('shipments').select(SELECT_FIELDS, offset === 0 ? { count: 'exact' } : undefined)
      .eq('user_id', userId).order('sale_date', { ascending: false }).order('created_at', { ascending: false, nullsFirst:false }).order('id', { ascending: false }).range(offset, end);
    const { data, error, count } = await attachSignal(query, signal);
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error('Unexpected shipment history response');
    if (Number.isInteger(count)) total = count;
    if (!data.length) { exhausted = true; break; }
    for (const row of data) {
      if (row?.user_id !== userId || !row.id) throw new Error('Invalid shipment owner');
      if (!seen.has(row.id)) { seen.add(row.id); result.push(row); }
    }
    offset += data.length;
    if (total != null && offset >= total) { exhausted = true; break; }
    // With no count, follow the server's actual page size, including a lower
    // configured PostgREST cap, until an empty response or the extra cap row.
  }
  return { rows: result.slice(0, cap), capped: total !== null ? total > cap || result.length > cap : !exhausted || result.length > cap };
}

function input(name, label, opts = {}) {
  const field = el('input', { name, 'aria-label':label, type: opts.type || 'text', ...opts });
  return { field, wrap: el('label', {}, label, field) };
}
function select(name, label, options, value = '', required = false) {
  const field = el('select', { name, 'aria-label':label, ...(required ? { required: '' } : {}) },
    ...options.map(([id, title]) => el('option', { value: id }, title)));
  field.value = value;
  return { field, wrap: el('label', {}, label, field) };
}
function soloLengthField(name,label,options={}){
  const item=input(name,label,{type:'number',step:'0.01',min:'6',max:'9',inputmode:'decimal',...options});
  const presets=select(name+'Preset','Choose '+label,[['','⌄'],['6','6 m'],['7.2','7.2 m'],['8','8 m'],['9','9 m']]);
  presets.field.className='solo-preset';
  presets.field.addEventListener('change',()=>{if(!presets.field.value)return;item.field.value=presets.field.value;presets.field.value='';item.field.dispatchEvent(new Event('input',{bubbles:true}));item.field.dispatchEvent(new Event('change',{bubbles:true}));});
  item.wrap=el('div',{class:'rate-solo-field'},el('span',{},label),el('div',{class:'solo-length-line'},item.field,presets.field));
  return item;
}
const ROUTE_KEYS=['origin_country','origin_postcode','origin_city','destination_country','destination_postcode','destination_city','vehicle_type'];
function routeKey(route){return JSON.stringify(ROUTE_KEYS.map(k=>String(route?.[k]||'').trim().normalize('NFC').toUpperCase()));}
function routeForRow(row){const d=detailsOf(row);return {origin_country:row.origin_country,origin_postcode:row.origin_postcode,origin_city:d.origin_city||'',destination_country:row.destination_country,destination_postcode:row.destination_postcode,destination_city:d.destination_city||'',vehicle_type:row.vehicle_type};}
function routePoint(raw){return Array.isArray(raw)&&raw.length===2&&Number.isFinite(raw[0])&&Number.isFinite(raw[1])&&Math.abs(raw[0])<=180&&Math.abs(raw[1])<=90?raw.map(v=>Math.round(v*1e5)/1e5):null;}
export function packRouteSnapshot(result,route){
  const first=result?.routes?.[0],km=Number(first?.km);
  if(!Number.isFinite(km)||km<=0||km>100000)return null;
  const path=(Array.isArray(first.path)?first.path.slice(0,2000):[]).map(routePoint).filter(Boolean);
  const pts=(Array.isArray(result.points)?result.points.slice(0,7):[]).map(routePoint).filter(Boolean);
  const normalizeWaypoints=entries=>(Array.isArray(entries)?entries.slice(0,5):[]).map(w=>{
    const point=routePoint(w?.coordinates)||routePoint([w?.lon,w?.lat]);
    if(w?.country&&w?.postcode)return {country:String(w.country).slice(0,2),postcode:String(w.postcode).slice(0,14),city:String(w.city||'').slice(0,160),...(point?{coordinates:point}:{})};
    return point?{lon:point[0],lat:point[1],coordinates:point}:null;
  }).filter(Boolean);
  const waypoints=normalizeWaypoints(result.waypoints),resolvedWaypoints=normalizeWaypoints(result.resolvedWaypoints||result.waypoints);
  const keys=Object.fromEntries(ROUTE_KEYS.map(k=>[k,String(route?.[k]||'').trim().slice(0,160)]));
  return {...keys,version:1,provider:result.provider==='openrouteservice'?'openrouteservice':'Geoapify',mode:['heavy_truck','light_truck','drive'].includes(result.mode)?result.mode:'drive',postalCentroids:result.postalCentroids===true,geometry:path.length>=2,points:pts,waypoints,resolvedWaypoints,routes:[{km,path,minutes:Number.isFinite(first.minutes)?first.minutes:null}]};
}
function validSavedRoute(value,route,requireGeometry=false){
  if(!value||routeKey(value)!==routeKey(route))return null;
  const normalized=packRouteSnapshot(value,route);
  if(!normalized||requireGeometry&&!normalized.geometry)return null;
  return normalized;
}
function routeSourceFor(plan){const mode=plan.mode==='heavy_truck'?'truck estimate':plan.mode==='light_truck'?'light truck estimate':'car-route estimate';return plan.provider+' · '+mode+(plan.geometry?' · selected route':'');}
function check(name, label, value = false) {
  const field = el('input', { name, 'aria-label':label, type: 'checkbox' });
  field.checked = value;
  return { field, wrap: el('label', { class: 'rate-checkbox' }, field, label) };
}
function displayAmountKms(row) {
  return row.distance_km == null ? '—' : `${number(row.distance_km)} km`;
}
function laneText(row) {
  const d=detailsOf(row);
  return [locationText(row.origin_country,row.origin_postcode,d.origin_city),locationText(row.destination_country,row.destination_postcode,d.destination_city)].join(' → ');
}
function loadLabel(row) {
  const d = detailsOf(row);
  return [vehicleLabel(row), d.body_other || BODIES[row.body_type] || row.body_type,
    finiteNumber(d.weight_t) !== null ? `${number(d.weight_t)} t` : '',
    finiteNumber(d.loading_m) !== null ? `${d.loading_m} m` : '',
    d.adr ? 'ADR' : '', d.tail_lift ? 'Tail lift' : '', finiteNumber(d.temperature) !== null ? `${d.temperature} °C` : ''
  ].filter(Boolean).join(' · ');
}

export function createRateHistory({root, supabase, userId, routePicker, locationPicker, requestRoute, onRows, isCurrent = () => true}) {
  if (!root || !userId || !supabase?.from) throw new TypeError('Shipment history requires a private workspace and user ID.');
  let disposed = false, rows = [], matches = [], visibleLimit = VIEW_PAGE_SIZE, loading = false;
  let controller, editClosing, editorState, historyMap, historyMapRow, writing = false, loadNumber = 0, capped = false, historyError = '';
  const expandedGroups = new Map();
  const alive = () => !disposed && isCurrent();
  const header = el('div', { class: 'rate-row rate-history-heading' });
  const add = button('＋ Add shipment', 'button', 'primary-action');
  const reload = button('Refresh');
  const download = button('Export CSV');
  const actionBar = el('div', { class: 'rate-actions' }, add, reload, download);
  header.append(el('div', {},el('h2', {}, 'Transport History'), el('p', { class: 'rate-note' },
    'Only record shipments that actually ran at the agreed price. All prices are EUR.')), actionBar);
  const editHost = el('div', { class: 'rate-history-editor' });
  const filters = el('form', { class: 'rate-fields rate-history-filters', 'aria-label': 'Filter transport history' });
  const filterFields = {
    loading: input('loading', 'Loading', {maxlength:'16',placeholder:'FR 75',autocomplete:'off'}),
    delivery: input('delivery', 'Delivery', {maxlength:'16',placeholder:'PL 00',autocomplete:'off'}),
    client: input('client', 'Client', { maxlength:'160', autocomplete:'off' }),
    carrier: input('carrier', 'Carrier', { maxlength:'160', autocomplete:'off' }),
    month: input('month', 'Month', { type:'month' }),
    vehicle: select('vehicle', 'Vehicle filter', [['', 'All vehicles'], ...VEHICLE_CHOICES]),
    soloMetres:soloLengthField('soloMetres','Solo length (m)', {placeholder:'All lengths'})
  };
  filters.append(...Object.values(filterFields).map(f => f.wrap));
  function showSoloFilter(){const yes=filterFields.vehicle.field.value==='solo';filterFields.soloMetres.wrap.hidden=!yes;if(!yes)filterFields.soloMetres.field.value='';}
  showSoloFilter();
  const clearFilters = button('Clear filters');
  filters.append(el('div', { class:'rate-actions' }, clearFilters));
  const status = el('p', { class: 'rate-note', role:'status', 'aria-live':'polite' });
  const results = el('div', { class: 'rate-history-results' });
  const panel = el('section', { class:'rate-panel rate-history', 'aria-label':'Transport History' },
    header, editHost, filters, status, results);
  root.replaceChildren(panel);

  function publish(value, state) {
    if (!alive()) return;
    if (typeof onRows === 'function') onRows([...value], state);
  }
  function filtersNow() {
    return Object.fromEntries(Object.entries(filterFields).map(([name, f]) => [name, f.field.value]));
  }
  let sortField="sale_date", sortDirection="desc";
  function tableFor(items) {
    const labels = [['Date','sale_date'],['Loading','loading'],['Delivery','delivery'],['Client','client'],['Carrier','carrier'],['Vehicle / cargo','vehicle'],['Distance','distance_km'],['Carrier price','carrier_price'],['Carrier €/km','carrierPerKm'],['Over €1/km','vsEuroPerKm'],['Actions','']];
    const table = el('table', { class: 'rate-table' }, el('thead',{}, el('tr', {}, ...labels.map(([label,field])=>{
      if(!field)return el('th',{scope:'col'},label);
      const active=field===sortField;
      const btn=button(label+(active?(sortDirection==='asc'?' ↑':' ↓'):' ↕'),'button','rate-sort');
      btn.addEventListener('click',()=>{sortDirection=active&&sortDirection==='asc'?'desc':'asc';sortField=field;visibleLimit=VIEW_PAGE_SIZE;paint();});
      return el('th',{scope:'col','aria-sort':active?(sortDirection==='asc'?'ascending':'descending'):'none'},btn);
    }))));
    const body = el('tbody');
    for (const row of items) {
      const m = shipmentMetrics(row);
      const edit = button('Edit');
      const map = button('Map');
      const remove = button('Delete');
      edit.setAttribute('aria-label', 'Edit shipment ' + laneText(row));
      remove.setAttribute('aria-label', 'Delete shipment ' + laneText(row));
      edit.disabled = remove.disabled = writing;map.disabled=writing||typeof requestRoute!=='function';
      map.setAttribute('aria-label','View route map '+laneText(row));
      edit.addEventListener('click', () => openEditor(row));
      remove.addEventListener('click', () => deleteShipment(row));
      const d = detailsOf(row);
      const tr=el('tr',{},
        el('td',{},printableDate(row.sale_date)),
        locationCell(row.origin_country,row.origin_postcode,d.origin_city),
        locationCell(row.destination_country,row.destination_postcode,d.destination_city),
        el('td',{},row.client_name||'—'),
        el('td',{},d.carrier_name||'—'),
        el('td',{class:'rate-cargo-cell'},row.notes
          ?el('details',{class:'rate-cargo-details'},el('summary',{},el('span',{},loadLabel(row)||'—'),el('span',{class:'rate-notes-toggle'},'Notes ▾')),el('p',{class:'rate-row-note'},row.notes))
          :loadLabel(row)||'—'),
        el('td',{title:d.distance_source || undefined},displayAmountKms(row)),
        el('td',{},euro(row.carrier_price)),
        el('td',{},m.carrierPerKm == null ? '—' : euro(m.carrierPerKm)),
        el('td',{},m.vsEuroPerKm != null && m.vsEuroPerKm > 0 ? '+' + euro(m.vsEuroPerKm) : euro(m.vsEuroPerKm)),
        el('td',{},el('div',{class:'rate-actions'},map,edit,remove)));
      body.append(tr);
      map.addEventListener('click',()=>openHistoryMap(row,tr));
    }
    table.append(body);
    return el('div',{class:'rate-table-wrap',tabindex:'0','aria-label':'Shipment table, scroll for more columns'},table);
  }
  function paint() {
    if (!alive()) return;
    closeHistoryMap();
    matches = sortShipmentRows(filterShipmentRows(rows, filtersNow()),sortField, sortDirection);
    download.disabled = loading || !matches.length || !!historyError;
    add.disabled = loading || !!historyError || writing;
    reload.disabled = loading || writing;
    filters.querySelectorAll('input, select, button').forEach(node => { node.disabled = writing || !rows.length || !!historyError; });
    if (historyError) status.textContent = historyError;
    else if (loading) status.textContent = 'Loading shipment history…';
    else if (!rows.length) status.textContent = 'No completed shipments recorded. Use “Add shipment” to start.';
    else if (!matches.length) status.textContent = 'No shipments match the current filters.';
    else status.textContent = matches.length>visibleLimit?`Showing ${visibleLimit} of ${matches.length} matching`:`${matches.length} shipment${matches.length===1?'':'s'}`;
    if (capped && !historyError) status.textContent += ` · Latest ${ROW_CAP.toLocaleString('en-GB')} shipments only.`;
    results.replaceChildren();
    if (matches.length) results.append(tableFor(matches.slice(0,visibleLimit)));
    if (matches.length > visibleLimit) {
      const more = button('Show more shipments');
      more.addEventListener('click', () => { visibleLimit += VIEW_PAGE_SIZE; paint(); });
      results.append(more);
    }
    if (rows.length) results.append(el('p',{class:'rate-note'},'Over €1/km = carrier price minus distance × €1/km.'));
  }

  async function refresh() {
    if (!alive()) return [];
    controller?.abort();
    const next = new AbortController();
    controller = next;
    const run = ++loadNumber;
    loading = true;
    historyError = '';
    paint();
    try {
      const loaded = await readShipmentRows(supabase,userId,{signal:next.signal});
      if (!alive() || run !== loadNumber) return [];
      rows = loaded.rows;
      capped = loaded.capped;
      publish(rows, {ok:true,count:rows.length,capped});
      return rows;
    } catch (error) {
      if (next.signal.aborted || !alive() || run !== loadNumber) return [];
      rows = [];
      capped = false;
      historyError = storageError(error);
      publish([], {ok:false,count:0,capped:false,error:historyError});
      return [];
    } finally {
      if (alive() && run === loadNumber) { loading = false; paint(); }
    }
  }

  function closeHistoryMap(){
    historyMap?.destroy?.();historyMap=null;historyMapRow?.remove();historyMapRow=null;
  }
  function openHistoryMap(row,tr){
    if(!alive()||loading||writing||typeof requestRoute!=='function')return;
    if(historyMapRow?.previousElementSibling===tr){closeHistoryMap();return;}
    closeHistoryMap();
    const d=detailsOf(row),route=routeForRow(row);
    const host=el('div',{class:'rate-saved-map-host'});
    const caption=el('div',{class:'rate-note'},'Recorded distance: '+displayAmountKms(row)+(validSavedRoute(d.route_plan,route,true)?' · Saved estimated route':' · Route not previously saved'));
    historyMapRow=el('tr',{class:'rate-map-history-row'},el('td',{colspan:'11'},caption,host));tr.after(historyMapRow);
    const thisRow=historyMapRow;
    historyMap=attachRateMap({host,getRoute:()=>route,getSavedRoute:()=>validSavedRoute(d.route_plan,route,true),requestRoute,
      history:true,isCurrent:()=>alive()&&historyMapRow===thisRow&&thisRow.isConnected,
      onApply:async snapshot=>{
        if(!alive()||writing||historyMapRow!==thisRow)throw new Error('Shipment is no longer available.');
        const plan=packRouteSnapshot(snapshot,route);if(!plan?.geometry)throw new Error('No road geometry to save.');
        writing=true;let saved=false;
        try{
          const payload={distance_km:plan.routes[0].km,load_details:{...d,route_plan:plan,distance_source:routeSourceFor(plan)},updated_at:new Date().toISOString()};
          const {data,error}=await supabase.from('shipments').update(payload).eq('id',row.id).eq('user_id',userId).select('id').maybeSingle();
          if(error||data?.id!==row.id)throw new Error('Could not confirm route save.');
          saved=true;if(alive())await refresh();
        }finally{writing=false;if(saved&&alive())paint();}
      }});
    historyMap.open();thisRow.scrollIntoView?.({block:'nearest',inline:'start'});
  }
  function closeEditor() {
    editClosing?.();
    editClosing = undefined;
    editorState = null;
    editHost.replaceChildren();
  }
  function openEditor(row = null) {
    if (!alive() || loading || writing) return;
    closeHistoryMap();
    if (editorState) {
      if (editorState.id === (row?.id ?? null)) { editHost.querySelector('input')?.focus(); return; }
      if (editorState.dirty && !confirm('Discard the changes in the open shipment editor?')) return;
      closeEditor();
    }
    const d = detailsOf(row || {});
    const form = el('form', { class:'rate-panel rate-shipment-edit', 'aria-label':row ? 'Edit shipment' : 'Add shipment' });
    const formStatus = el('p', { role:'status', class:'rate-note' });
    const f = {
      sale_date: input('sale_date','Sale date', {type:'date', required:'', max:localDay(), value:row?.sale_date || localDay()}),
      origin: input('origin','Loading', {required:'', maxlength:'120', placeholder:'e.g. FR 75001 or Paris', value:locationText(row?.origin_country,row?.origin_postcode,d.origin_city)}),
      destination: input('destination','Delivery', {required:'', maxlength:'120', placeholder:'e.g. PL 00-001 or Warsaw', value:locationText(row?.destination_country,row?.destination_postcode,d.destination_city)}),
      distance_km: input('distance_km','Distance (km)', {type:'number', step:'0.1', min:'0.1', max:'100000', value:row?.distance_km ?? '', placeholder:'Optional'}),
      carrier_price: input('carrier_price','Carrier price (EUR)', {type:'number', step:'0.01', min:'0.01', max:'10000000', required:'', value:row?.carrier_price ?? ''}),
      vehicle_type: select('vehicle_type','Vehicle', [['','Choose a vehicle'], ...VEHICLE_CHOICES], row ? (soloType(row.vehicle_type)?'solo':row.vehicle_type || '') : '13.6m', true),
      solo_length: soloLengthField('solo_length','Solo length (m)',{value:soloLengthOf(row)??''}),
      vehicle_other: input('vehicle_other','Other vehicle name', {maxlength:'80', value:d.vehicle_other || ''}),
      body_type: select('body_type','Type', [['','Choose a type'], ...Object.entries(BODIES)], row ? row.body_type || '' : 'curtain', true),
      body_other: input('body_other','Other type name', {maxlength:'80', value:d.body_other || ''}),
      loading_m: input('loading_m','LDM (m)', {type:'number', step:'0.01', min:'0', max:'25', value:row ? d.loading_m ?? '' : '13.6'}),
      weight_t: input('weight_t','Weight (t)', {type:'number', step:'0.001', min:'0', max:'200', value:row ? d.weight_t ?? '' : '24'}),
      client_name: input('client_name','Client (optional)', {maxlength:'160', value:row?.client_name || ''}),
      carrier_name: input('carrier_name','Carrier (optional)', {maxlength:'160', value:d.carrier_name || ''}),
      adr: check('adr','ADR',d.adr === true),
      tail_lift: check('tail_lift','Tail lift',d.tail_lift === true)
    };
    const remarks = el('textarea',{name:'notes', rows:'2', maxlength:'3000'});
    remarks.value = row?.notes || '';
    const routeHost = el('div',{class:'rate-history-route'});
    const mapHost=el('div',{class:'rate-form-map-host'});
    const metrics = el('p',{class:'rate-note rate-history-metrics','aria-live':'polite'});
    const save = button(row ? 'Save shipment' : 'Add completed shipment','submit','primary-action');
    const cancel = button('Cancel');
    const formState = {id:row?.id??null, dirty:false};
    let distanceSource = row?.distance_km != null ? text(d.distance_source) || 'manual' : null;
    const liveForm = () => alive() && editorState === formState;
    const getValue = k => f[k].field.value.trim();
    const vehicleValue=()=>getValue('vehicle_type')==='solo'?soloVehicleType(getValue('solo_length')):getValue('vehicle_type');
    const getPlace = side => {
      const current=getValue(side);
      if(row && current===locationText(row[side+'_country'],row[side+'_postcode'],d[side+'_city'])) {
        return {country:row[side+'_country']||'',postcode:row[side+'_postcode']||'',city:d[side+'_city']||''};
      }
      return parseShipmentLocation(current);
    };
    const route = () => {
      const o=getPlace('origin'),t=getPlace('destination');
      return {origin_country:o.country,origin_postcode:o.postcode,origin_city:o.city,destination_country:t.country,destination_city:t.city,
        destination_postcode:t.postcode,vehicle_type:vehicleValue()};
    };
    let routePlan=validSavedRoute(d.route_plan,route());
    const placeFlags={origin:countryFlag(''),destination:countryFlag('')};
    for(const side of ['origin','destination']){
      f[side].wrap.classList.add('rate-location-field');
      f[side].field.before(placeFlags[side]);
    }
    function updateFlags(){for(const side of ['origin','destination']){
      const code=canonicalCountry(getPlace(side).country);
      placeFlags[side].dataset.country=code;
      f[side].wrap.classList.toggle('has-country',Boolean(code));
    }}
    let lastVehicle=getValue('vehicle_type');
    function applyVehicleDefaults(){
      const type=getValue('vehicle_type');
      if(type!==lastVehicle){
        if(type==='solo')f.solo_length.field.value='6';
        const defaults=type==='solo'?['3.5','6']:type==='3.5t'?['1','4']:type==='13.6m'?['24','13.6']:['',''];
        [f.weight_t.field.value,f.loading_m.field.value]=defaults;
      }
      lastVehicle=type;
      enableCustomLabels();preview();
    }
    function enableCustomLabels() {
      const solo=getValue('vehicle_type')==='solo';f.solo_length.wrap.hidden=!solo;f.solo_length.field.disabled=!solo;f.solo_length.field.required=solo;
      for (const [type,name] of [['vehicle_type','vehicle_other'],['body_type','body_other']]) {
        const custom = getValue(type) === 'other';
        f[name].wrap.hidden = !custom;
        f[name].field.disabled = !custom;
        f[name].field.required = custom;
      }
    }
    function preview() {
      updateFlags();
      const m = shipmentMetrics({distance_km:getValue('distance_km'), carrier_price:getValue('carrier_price')});
      metrics.textContent = `Carrier €/km: ${euro(m.carrierPerKm)} · Over €1/km: ${euro(m.vsEuroPerKm)}`;
    }
    editorState = formState;
    form.append(el('h3',{},row ? 'Edit shipment' : 'New completed shipment'),
      el('div',{class:'rate-fields'},...Object.entries(f).filter(([k])=>!['adr','tail_lift'].includes(k)).map(([,field])=>field.wrap)),
      el('div',{class:'rate-compact-flags'},f.adr.wrap,f.tail_lift.wrap),
      routeHost,mapHost,el('label',{},'Notes (optional)',remarks),metrics,formStatus,
      el('div',{class:'rate-actions'},save,cancel));
    editHost.replaceChildren(form);
    const stopPostal=[attachPostalSuggestions(f.origin.field),attachPostalSuggestions(f.destination.field)];
    for(const field of [f.vehicle_type.field,f.solo_length.field]) {
      field.addEventListener('input',applyVehicleDefaults);
      field.addEventListener('change',applyVehicleDefaults);
    }
    let routeClean,saveGeometryAbort;
    try {
      if (typeof locationPicker === 'function') {
        routeClean = locationPicker({getRoute:route,routeFields:[f.origin.field,f.destination.field,f.vehicle_type.field,f.solo_length.field],
          distanceInput:f.distance_km.field,isCurrent:liveForm,statusHost:routeHost,onDistance:(km,source,snapshot)=>{distanceSource=source||(km?'manual':null);if(snapshot)routePlan=packRouteSnapshot(snapshot,route());preview();}});
      } else if (typeof routePicker === 'function') {
        routeClean = routePicker({host:routeHost,getRoute:route,isCurrent:liveForm,onDistance:(km)=>{
          if (!liveForm() || !Number.isFinite(Number(km)) || Number(km)<=0) return;
          f.distance_km.field.placeholder = `Approx. ${Math.round(Number(km))} km · enter actual km`;
        }});
      }
    } catch { routeHost.textContent = 'Route unavailable. Enter km manually.'; }
    const mapControl=typeof requestRoute==='function'?attachRateMap({host:mapHost,getRoute:route,getSavedRoute:()=>validSavedRoute(routePlan,route(),true),requestRoute,isCurrent:liveForm,
      onApply:snapshot=>{
        if(!liveForm()||writing)throw new Error('Shipment editor is closed.');
        const plan=packRouteSnapshot(snapshot,route());
        if(!plan?.geometry)throw new Error('No road geometry to apply.');
        if(routeKey(snapshot)!==routeKey(route()))throw new Error('Loading or delivery changed. Calculate the route again.');
        routePlan=plan;formState.dirty=true;
        const kind=routeSourceFor(plan);
        if(!routeClean?.applyRoute?.(plan.routes[0].km,kind,plan)){
          f.distance_km.field.value=String(plan.routes[0].km);distanceSource=kind;preview();
        }
      }}):null;
    let lastMapKey=routeKey(route());
    function updateMapRoute(){
      const key=routeKey(route());if(key===lastMapKey)return;lastMapKey=key;
      if(routePlan&&routeKey(routePlan)!==key)routePlan=null;
      mapControl?.refresh?.();
    }
    for(const field of [f.origin.field,f.destination.field,f.vehicle_type.field,f.solo_length.field]){
      field.addEventListener('input',updateMapRoute);field.addEventListener('change',updateMapRoute);
    }
    editClosing = () => {
      saveGeometryAbort?.abort();mapControl?.destroy?.();
      stopPostal.forEach(stop=>stop());
      if (typeof routeClean === 'function') routeClean();
      else if (typeof routeClean?.destroy === 'function') routeClean.destroy();
      else if (typeof routeClean?.dispose === 'function') routeClean.dispose();
    };
    form.addEventListener('input', event => {
      formState.dirty = true;
      if (event.target.name === 'distance_km') distanceSource = getValue('distance_km') ? 'manual' : null;
      enableCustomLabels();
      preview();
    });
    cancel.addEventListener('click', () => { if (!writing) closeEditor(); });
    enableCustomLabels();
    form.addEventListener('submit',async event => {
      event.preventDefault();
      if (!liveForm() || writing || !form.reportValidity()) return;
      const sale_date = getValue('sale_date');
      const o=getPlace('origin'),t=getPlace('destination'),vehicle_type=vehicleValue(),body_type=getValue('body_type');
      if (!validDate(sale_date) || sale_date > localDay()) { formStatus.textContent = 'Enter a valid sale date no later than today.'; return; }
      if ((!o.country || !o.city || !fullPostcode(o.postcode,o.country)) || (!t.country || !t.city || !fullPostcode(t.postcode,t.country))) {
        formStatus.textContent = 'Choose a country, full postal code and city for both Loading and Delivery.';return;
      }
      const confirmedDistance = finiteNumber(getValue('distance_km'));
      const payload = {
        sale_date,origin_country:o.country,origin_postcode:o.postcode,destination_country:t.country,destination_postcode:t.postcode,
        distance_km:confirmedDistance,carrier_price:finiteNumber(getValue('carrier_price')),
        vehicle_type,body_type,
        client_name:getValue('client_name')||null,notes:remarks.value.trim()||null,
        load_details:{...d,weight_t:finiteNumber(getValue('weight_t')),loading_m:finiteNumber(getValue('loading_m')),
          solo_length_m:getValue('vehicle_type')==='solo'?validSoloLength(getValue('solo_length')):null,
          route_plan:validSavedRoute(routePlan,route())||null,
          adr:f.adr.field.checked,tail_lift:f.tail_lift.field.checked,
          distance_source:confirmedDistance!==null ? distanceSource||'manual' : null,origin_city:o.city||null,destination_city:t.city||null,
          carrier_name:getValue('carrier_name')||null,vehicle_other:vehicle_type==='other'?getValue('vehicle_other'):null,
          body_other:body_type==='other'?getValue('body_other'):null}
      };
      if (payload.carrier_price <= 0 || !Object.hasOwn(VEHICLES,payload.vehicle_type) || !Object.hasOwn(BODIES,payload.body_type) ||
        (vehicle_type==='other'&&!payload.load_details.vehicle_other) || (body_type==='other'&&!payload.load_details.body_other)) {
        formStatus.textContent='Check carrier price, vehicle and type.';return;
      }
      const editing = row !== null;
      const controls = [...form.querySelectorAll('input, textarea, select, button')].map(node => [node,node.disabled]);
      writing = true;
      for (const [node] of controls) node.disabled = true;
      formStatus.textContent = 'Saving…';
      paint();
      try {
        // For a new shipment, preserve the provider's actual road geometry even
        // when the map was never opened. Never let geometry failure prevent saving.
        const initialPlan=validSavedRoute(routePlan,route());
        if(!editing&&initialPlan&&!initialPlan.geometry&&typeof requestRoute==='function'){
          const abort=new AbortController();saveGeometryAbort=abort;
          let timeout;
          try{
            formStatus.textContent='Saving road route…';
            const timeoutPromise=new Promise((_,reject)=>{timeout=setTimeout(()=>{abort.abort();reject(new DOMException('Aborted','AbortError'));},8000);});
            const data=await Promise.race([requestRoute({...route(),geometry:true,waypoints:[]},{signal:abort.signal}),timeoutPromise]);
            if(!liveForm())return;
            const plan=packRouteSnapshot(data,route());
            if(plan?.geometry){
              routePlan=plan;payload.load_details.route_plan=plan;
              if(distanceSource&&distanceSource!=='manual'){
                payload.distance_km=plan.routes[0].km;
                distanceSource=routeSourceFor(plan);payload.load_details.distance_source=distanceSource;
                f.distance_km.field.value=String(payload.distance_km);preview();
              }
            }
          }catch{}finally{clearTimeout(timeout);saveGeometryAbort=null;abort.abort();}
        }
        if(!liveForm())return;
        formStatus.textContent='Saving…';
        const q = editing
          ? supabase.from('shipments').update({...payload,updated_at:new Date().toISOString()}).eq('id',row.id).eq('user_id',userId)
          : supabase.from('shipments').insert({...payload,user_id:userId});
        const { data,error } = await q.select('id').maybeSingle();
        if (error) throw error;
        if (!data?.id || (editing && data.id!==row.id)) throw new Error('Shipment not updated');
        if (!liveForm()) return;
        expandedGroups.set(sale_date,true);
        closeEditor();
        await refresh();
      } catch (error) {
        if (liveForm()) formStatus.textContent = ['42501','PGRST301','PGRST303'].includes(error?.code) ? STATUS_SESSION :
          ['42P01','PGRST205','PGRST204'].includes(error?.code) ? STATUS_MISSING :
          'Could not confirm the save. Your input is still here. If you lost connection, refresh history before trying again.';
      } finally {
        writing = false;
        if (liveForm()) for (const [node,disabled] of controls) node.disabled = disabled;
        if (alive()) paint();
      }
    });
    preview();
    form.scrollIntoView({block:'start'});
    f.sale_date.field.focus({preventScroll:true});
  }
  async function deleteShipment(row) {
    if (!alive() || writing || loading) return;
    if (editorState) { editHost.querySelector('input')?.focus(); return; }
    if (!confirm(`Permanently delete the shipment on ${printableDate(row.sale_date)}: ${laneText(row)}?`)) return;
    writing = true;
    paint();
    try {
      const {data,error} = await supabase.from('shipments').delete().eq('id',row.id).eq('user_id',userId).select('id').maybeSingle();
      if (error) throw error;
      if (data?.id !== row.id) throw new Error('Shipment not deleted');
      if (!alive()) return;
      if (editorState) closeEditor();
      await refresh();
    } catch (error) {
      if (alive()) status.textContent = ['42501','PGRST301','PGRST303'].includes(error?.code) ? STATUS_SESSION :
        'Could not confirm deletion. Refresh to see the current history.';
      return;
    } finally {
      writing = false;
      if (alive()) {
        const message = status.textContent;
        const failed = message.startsWith('Could not confirm deletion') || message === STATUS_SESSION;
        paint();
        if (failed) status.textContent = message;
      }
    }
  }
  function exportRows() {
    if (!alive() || !matches.length || loading) return;
    const url = URL.createObjectURL(new Blob([shipmentsCsv(matches)], { type:'text/csv;charset=utf-8' }));
    const anchor = el('a',{href:url,download:`lingo-shipments-${localDay()}.csv`});
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url),30_000);
  }

  add.addEventListener('click',()=>openEditor());
  reload.addEventListener('click',()=>refresh());
  download.addEventListener('click',exportRows);
  const changedFilter=()=>{showSoloFilter();visibleLimit=VIEW_PAGE_SIZE;paint();};filters.addEventListener('input',changedFilter);filters.addEventListener('change',changedFilter);
  filters.addEventListener('submit',event=>event.preventDefault());
  clearFilters.addEventListener('click',()=>{filters.reset();showSoloFilter();visibleLimit=VIEW_PAGE_SIZE;paint();});
  const ready = refresh();
  return {
    ready,refresh,
    dispose: () => { disposed=true;controller?.abort();closeHistoryMap();closeEditor();if (panel.parentNode===root) panel.remove(); }
  };
}
