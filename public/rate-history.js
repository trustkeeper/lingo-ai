const VEHICLES = Object.freeze({
  '3.5t': '3.5 t van', '6m': '6 m', '7m': '7 m', '8m': '8 m', '9m': '9 m',
  '13.6m': '13.6 m', other: 'Other'
});
const BODIES = Object.freeze({ curtain: 'Curtain', reefer: 'Reefer', box: 'Box', other: 'Other' });
const SELECT_FIELDS = 'id,user_id,sale_date,origin_country,origin_postcode,destination_country,destination_postcode,distance_km,carrier_price,customer_price,vehicle_type,body_type,load_details,client_name,notes';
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

export function filterShipmentRows(rows, filters = {}) {
  const oc = normalizeCode(filters.originCountry);
  const dc = normalizeCode(filters.destinationCountry);
  const op = normalizeCode(filters.originPostcode);
  const dp = normalizeCode(filters.destinationPostcode);
  const client = text(filters.client).normalize('NFKC').toLocaleLowerCase();
  return rows.filter(row => (
    (!oc || canonicalCountry(row.origin_country).startsWith(canonicalCountry(oc))) &&
    (!dc || canonicalCountry(row.destination_country).startsWith(canonicalCountry(dc))) &&
    (!op || normalizeCode(row.origin_postcode).startsWith(op)) &&
    (!dp || normalizeCode(row.destination_postcode).startsWith(dp)) &&
    (!client || text(row.client_name).normalize('NFKC').toLocaleLowerCase().includes(client)) &&
    (!filters.month || String(row.sale_date || '').startsWith(filters.month + '-')) &&
    (!filters.vehicle || row.vehicle_type === filters.vehicle)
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
    'Sale date', 'Origin country', 'Origin postcode', 'Destination country', 'Destination postcode',
    'Distance (km)', 'Distance source', 'Carrier (EUR)', 'Customer (EUR)', 'Margin (EUR)',
    'Carrier EUR/km', 'Customer EUR/km', 'Carrier vs EUR 1/km (EUR)', 'Client', 'Vehicle', 'Body',
    'Cargo (t)', 'Loading metres', 'ADR', 'Tail lift', 'Temperature (C)', 'Return-load outlook', 'Notes'
  ]];
  for (const row of rows) {
    const m = shipmentMetrics(row);
    const d = detailsOf(row);
    matrix.push([
      row.sale_date, row.origin_country, row.origin_postcode, row.destination_country, row.destination_postcode,
      finiteNumber(row.distance_km), d.distance_source, finiteNumber(row.carrier_price), finiteNumber(row.customer_price), m.margin,
      m.carrierPerKm === null ? null : Math.round(m.carrierPerKm * 10000) / 10000,
      m.customerPerKm === null ? null : Math.round(m.customerPerKm * 10000) / 10000,
      m.vsEuroPerKm, row.client_name, row.vehicle_type, row.body_type,
      finiteNumber(d.weight_t), finiteNumber(d.loading_m),
      typeof d.adr === 'boolean' ? (d.adr ? 'Yes' : 'No') : '',
      typeof d.tail_lift === 'boolean' ? (d.tail_lift ? 'Yes' : 'No') : '', finiteNumber(d.temperature), d.return_load, row.notes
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
      .eq('user_id', userId).order('sale_date', { ascending: false }).order('id', { ascending: false }).range(offset, end);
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
function check(name, label, value = false) {
  const field = el('input', { name, 'aria-label':label, type: 'checkbox' });
  field.checked = value;
  return { field, wrap: el('label', { class: 'rate-checkbox' }, field, label) };
}
function displayAmountKms(row) {
  return row.distance_km == null ? '—' : `${number(row.distance_km)} km`;
}
function laneText(row) {
  return `${row.origin_country || ''} ${row.origin_postcode || ''} → ${row.destination_country || ''} ${row.destination_postcode || ''}`.trim();
}
function loadLabel(row) {
  const d = detailsOf(row);
  return [VEHICLES[row.vehicle_type] || row.vehicle_type, BODIES[row.body_type] || row.body_type,
    finiteNumber(d.weight_t) !== null ? `${number(d.weight_t)} t` : '',
    finiteNumber(d.loading_m) !== null ? `${number(d.loading_m)} m` : '',
    d.adr ? 'ADR' : '', d.tail_lift ? 'Tail lift' : '', finiteNumber(d.temperature) !== null ? `${d.temperature} °C` : ''
  ].filter(Boolean).join(' · ');
}

export function createRateHistory({root, supabase, userId, routePicker, onRows, isCurrent = () => true}) {
  if (!root || !userId || !supabase?.from) throw new TypeError('Shipment history requires a private workspace and user ID.');
  let disposed = false, rows = [], matches = [], visibleLimit = VIEW_PAGE_SIZE, loading = false;
  let controller, editClosing, editorState, writing = false, loadNumber = 0, capped = false, historyError = '';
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
    originCountry: input('originCountry', 'Origin country', { maxlength:'2', placeholder:'FR', autocomplete:'off' }),
    originPostcode: input('originPostcode', 'Origin postcode starts with', { maxlength:'12', placeholder:'75', autocomplete:'off' }),
    destinationCountry: input('destinationCountry', 'Destination country', { maxlength:'2', placeholder:'PL', autocomplete:'off' }),
    destinationPostcode: input('destinationPostcode', 'Destination postcode starts with', { maxlength:'12', placeholder:'00', autocomplete:'off' }),
    client: input('client', 'Client name contains', { maxlength:'160', autocomplete:'off' }),
    month: input('month', 'Sale month', { type:'month' }),
    vehicle: select('vehicle', 'Vehicle filter', [['', 'All vehicles'], ...Object.entries(VEHICLES)])
  };
  filters.append(...Object.values(filterFields).map(f => f.wrap));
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
  function tableFor(items) {
    const labels = ['Route / client', 'Vehicle / cargo', 'Distance', 'Carrier', 'Customer', 'Margin', 'Carrier €/km', 'Over €1/km', 'Actions'];
    const table = el('table', { class: 'rate-table' }, el('thead',{}, el('tr', {},
      ...labels.map(label => el('th', { scope:'col' }, label)))));
    const body = el('tbody');
    for (const row of items) {
      const m = shipmentMetrics(row);
      const edit = button('Edit');
      const remove = button('Delete');
      edit.setAttribute('aria-label', 'Edit shipment ' + laneText(row));
      remove.setAttribute('aria-label', 'Delete shipment ' + laneText(row));
      edit.disabled = remove.disabled = writing;
      edit.addEventListener('click', () => openEditor(row));
      remove.addEventListener('click', () => deleteShipment(row));
      const route = [el('strong',{},laneText(row))];
      if (row.client_name) route.push(el('small',{class:'rate-note'},row.client_name));
      if (row.notes) route.push(el('details',{},el('summary',{},'Notes'),el('p',{},row.notes)));
      const d = detailsOf(row);
      body.append(el('tr',{},
        el('td',{},...route),
        el('td',{},loadLabel(row) || '—'),
        el('td',{title:d.distance_source || undefined},displayAmountKms(row)),
        el('td',{},euro(row.carrier_price)),
        el('td',{},euro(row.customer_price)),
        el('td',{},euro(m.margin)),
        el('td',{},m.carrierPerKm == null ? '—' : euro(m.carrierPerKm)),
        el('td',{},m.vsEuroPerKm != null && m.vsEuroPerKm > 0 ? '+' + euro(m.vsEuroPerKm) : euro(m.vsEuroPerKm)),
        el('td',{},el('div',{class:'rate-actions'},edit,remove))));
    }
    table.append(body);
    return el('div',{class:'rate-table-wrap',tabindex:'0','aria-label':'Shipment table, scroll for more columns'},table);
  }
  function paint() {
    if (!alive()) return;
    matches = filterShipmentRows(rows, filtersNow());
    download.disabled = loading || !matches.length || !!historyError;
    add.disabled = loading || !!historyError || writing;
    reload.disabled = loading || writing;
    filters.querySelectorAll('input, select, button').forEach(node => { node.disabled = !rows.length || !!historyError; });
    if (historyError) status.textContent = historyError;
    else if (loading) status.textContent = 'Loading shipment history…';
    else if (!rows.length) status.textContent = 'No completed shipments recorded. Use “Add shipment” to start.';
    else if (!matches.length) status.textContent = 'No shipments match the current filters.';
    else status.textContent = `Showing ${Math.min(matches.length,visibleLimit)} of ${matches.length} matching · ${rows.length} loaded`;
    if (capped && !historyError) status.textContent += ` · Latest ${ROW_CAP.toLocaleString('en-GB')} shipments only.`;
    results.replaceChildren();
    const counts = new Map(), groups = new Map();
    for (const row of matches) counts.set(row.sale_date, (counts.get(row.sale_date) ?? 0) + 1);
    for (const row of matches.slice(0,visibleLimit)) {
      if (!groups.has(row.sale_date)) groups.set(row.sale_date, []);
      groups.get(row.sale_date).push(row);
    }
    let first = true;
    for (const [date, group] of groups) {
      const total = counts.get(date);
      const details = el('details', { class:'rate-date-group' }, el('summary',{},
        `${printableDate(date)} · ${total} ${total === 1 ? 'shipment' : 'shipments'}${group.length < total ? ` (${group.length} shown)` : ''}`));
      details.open = expandedGroups.get(date) ?? first;
      details.addEventListener('toggle', () => { if (details.isConnected) expandedGroups.set(date, details.open); });
      details.append(tableFor(group));
      results.append(details);
      first = false;
    }
    if (matches.length > visibleLimit) {
      const more = button('Show more shipments');
      more.addEventListener('click', () => { visibleLimit += VIEW_PAGE_SIZE; paint(); });
      results.append(more);
    }
    if (rows.length) results.append(el('p',{class:'rate-note'},'Over €1/km = carrier price minus distance × €1/km. Margin = customer price minus carrier price.'));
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

  function closeEditor() {
    editClosing?.();
    editClosing = undefined;
    editorState = null;
    editHost.replaceChildren();
  }
  function openEditor(row = null) {
    if (!alive() || loading || writing) return;
    if (editorState) { editHost.querySelector('input')?.focus(); return; }
    const d = detailsOf(row || {});
    const form = el('form', { class: 'rate-panel rate-shipment-edit', 'aria-label': row ? 'Edit shipment' : 'Add shipment' });
    const formStatus = el('p', { role:'status', class:'rate-note' });
    const f = {
      sale_date: input('sale_date','Sale date', {type:'date', required:'', max:localDay(), value:row?.sale_date || localDay()}),
      origin_country: input('origin_country','Origin country', {required:'', maxlength:'2', pattern:'[A-Za-z]{2}', placeholder:'FR', value:row?.origin_country || '' }),
      origin_postcode: input('origin_postcode','Origin postcode', {required:'', maxlength:'12', placeholder:'75001', value:row?.origin_postcode || '' }),
      destination_country: input('destination_country','Destination country', {required:'', maxlength:'2', pattern:'[A-Za-z]{2}', placeholder:'PL', value:row?.destination_country || '' }),
      destination_postcode: input('destination_postcode','Destination postcode', {required:'', maxlength:'12', placeholder:'00-001', value:row?.destination_postcode || '' }),
      distance_km: input('distance_km','Distance (km)', {type:'number', step:'0.1', min:'0.1', max:'100000', required:'', value:row?.distance_km ?? ''}),
      carrier_price: input('carrier_price','Carrier price (EUR)', {type:'number', step:'0.01', min:'0.01', max:'10000000', required:'', value:row?.carrier_price ?? ''}),
      customer_price: input('customer_price','Customer price (EUR)', {type:'number', step:'0.01', min:'0.01', max:'10000000', value:row?.customer_price ?? ''}),
      vehicle_type: select('vehicle_type','Vehicle', [['','Choose a vehicle'], ...Object.entries(VEHICLES)], row?.vehicle_type || '', true),
      body_type: select('body_type','Body', [['','Choose a body'], ...Object.entries(BODIES)], row?.body_type || '', true),
      client_name: input('client_name','Client (optional)', {maxlength:'160', value:row?.client_name || ''}),
      weight_t: input('weight_t','Cargo weight (t)', {type:'number', step:'0.001', min:'0', max:'200', value:d.weight_t ?? ''}),
      loading_m: input('loading_m','Loading metres', {type:'number', step:'0.01', min:'0', max:'25', value:d.loading_m ?? ''}),
      temperature: input('temperature','Temperature (°C)', {type:'number', step:'0.1', min:'-100', max:'100', value:d.temperature ?? ''}),
      return_load: select('return_load','Return-load outlook (optional)', [['','Unknown'],['easy','Easy'],['normal','Normal'],['hard','Hard']], d.return_load || ''),
      adr: check('adr','ADR',d.adr === true),
      tail_lift: check('tail_lift','Tail lift',d.tail_lift === true)
    };
    const remarks = el('textarea',{name:'notes', rows:'2', maxlength:'3000'});
    remarks.value = row?.notes || '';
    const routeHost = el('div',{class:'rate-history-route'});
    const routeSource = el('small',{class:'rate-note'});
    const metrics = el('p',{class:'rate-note rate-history-metrics','aria-live':'polite'});
    const save = button(row ? 'Save shipment' : 'Add completed shipment','submit','primary-action');
    const cancel = button('Cancel');
    const formState = {};
    let distanceSource = row?.distance_km != null ? text(d.distance_source) || 'manual' : null;
    let knownRoute, routeLookup, distanceRevision = 0;
    const liveForm = () => alive() && editorState === formState;
    const getValue = k => f[k].field.value.trim();
    const laneFields = ['origin_country','origin_postcode','destination_country','destination_postcode'];
    const route = () => ({ ...Object.fromEntries(laneFields
      .map(k => [k, k.endsWith('country') ? canonicalCountry(getValue(k)) : getValue(k).toUpperCase()])), vehicle_type:getValue('vehicle_type') });
    function setRouteSource() {
      routeSource.textContent = distanceSource === 'manual' ? 'Distance: manually entered.'
        : distanceSource ? `Distance source: ${distanceSource}. You can override it.` : 'Enter actual distance, or choose an approximate route.';
    }
    function preview() {
      const m = shipmentMetrics({distance_km:getValue('distance_km'), carrier_price:getValue('carrier_price'), customer_price:getValue('customer_price')});
      metrics.textContent = `Margin: ${euro(m.margin)} · Carrier €/km: ${euro(m.carrierPerKm)} · Over €1/km: ${euro(m.vsEuroPerKm)}`;
      setRouteSource();
    }
    let routeClean;
    knownRoute = JSON.stringify(route());
    editorState = formState;
    form.append(el('h3',{},row ? 'Edit shipment' : 'New completed shipment'),
      el('div',{class:'rate-fields'},...Object.values(f).map(field=>field.wrap)),
      routeHost,routeSource,el('label',{},'Notes (optional)',remarks),metrics,formStatus,
      el('div',{class:'rate-actions'},save,cancel));
    editHost.replaceChildren(form);
    if (typeof routePicker === 'function') {
      try {
        routeClean = routePicker({
          host:routeHost,
          getRoute: () => { const data = route(); routeLookup = {key:JSON.stringify(data),distanceRevision}; return data; },
          onDistance: (km, source) => {
            if (!liveForm() || writing || !routeLookup || routeLookup.key !== JSON.stringify(route()) || routeLookup.distanceRevision !== distanceRevision) return;
            const distance = finiteNumber(km);
            if (distance === null || distance < .1 || distance > 100000) return;
            f.distance_km.field.value = String(Math.round(distance*10)/10);
            distanceSource = text(source).slice(0,100) || 'route estimate';
            preview();
          },
          isCurrent: liveForm
        });
      } catch {
        routeHost.textContent = 'Route lookup is unavailable. Enter the distance manually.';
      }
    }
    editClosing = () => {
      if (typeof routeClean === 'function') routeClean();
      else if (typeof routeClean?.dispose === 'function') routeClean.dispose();
    };
    form.addEventListener('input', event => {
      if (event.target.name === 'distance_km') {
        distanceRevision++;
        distanceSource = getValue('distance_km') ? 'manual' : null;
      } else if (Object.hasOwn(route(),event.target.name)) {
        const key = JSON.stringify(route());
        if (key !== knownRoute && distanceSource && distanceSource !== 'manual') {
          f.distance_km.field.value = '';
          distanceSource = null;
          distanceRevision++;
        }
        knownRoute = key;
      }
      preview();
    });
    cancel.addEventListener('click', () => { if (!writing) closeEditor(); });
    form.addEventListener('submit',async event => {
      event.preventDefault();
      if (!liveForm() || writing || !form.reportValidity()) return;
      const sale_date = getValue('sale_date');
      const {vehicle_type, ...lane} = route();
      if (!validDate(sale_date) || sale_date > localDay()) { formStatus.textContent = 'Enter a valid sale date no later than today.'; return; }
      if (!/^[A-Z]{2}$/.test(lane.origin_country) || !/^[A-Z]{2}$/.test(lane.destination_country) ||
        !/^[A-Z0-9][A-Z0-9 -]{0,11}$/.test(lane.origin_postcode) || !/^[A-Z0-9][A-Z0-9 -]{0,11}$/.test(lane.destination_postcode)) {
        formStatus.textContent = 'Use two-letter country codes and enter both full postcodes.';
        return;
      }
      const payload = {
        sale_date,...lane,distance_km:finiteNumber(getValue('distance_km')),
        carrier_price:finiteNumber(getValue('carrier_price')),customer_price:finiteNumber(getValue('customer_price')),
        vehicle_type,body_type:getValue('body_type'),
        client_name:getValue('client_name')||null,notes:remarks.value.trim()||null,
        load_details:{...d,weight_t:finiteNumber(getValue('weight_t')),loading_m:finiteNumber(getValue('loading_m')),
          temperature:finiteNumber(getValue('temperature')),adr:f.adr.field.checked,tail_lift:f.tail_lift.field.checked,
          distance_source:distanceSource||'manual',return_load:getValue('return_load')||null}
      };
      if (payload.distance_km <= 0 || payload.carrier_price <= 0 || !Object.hasOwn(VEHICLES,payload.vehicle_type) || !Object.hasOwn(BODIES,payload.body_type)) {
        formStatus.textContent = 'Check distance, carrier price, vehicle and body.';
        return;
      }
      const editing = row !== null;
      const controls = [...form.querySelectorAll('input, textarea, select, button')].map(node => [node,node.disabled]);
      writing = true;
      for (const [node] of controls) node.disabled = true;
      formStatus.textContent = 'Saving…';
      paint();
      try {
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
    form.scrollIntoView({block:'nearest'});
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
  filters.addEventListener('input',()=>{visibleLimit=VIEW_PAGE_SIZE;paint();});
  filters.addEventListener('submit',event=>event.preventDefault());
  clearFilters.addEventListener('click',()=>{filters.reset();visibleLimit=VIEW_PAGE_SIZE;paint();});
  const ready = refresh();
  return {
    ready,refresh,
    dispose: () => { disposed=true;controller?.abort();closeEditor();if (panel.parentNode===root) panel.remove(); }
  };
}
