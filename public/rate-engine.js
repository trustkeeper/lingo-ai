// Route-specific planning aid: actual booked carrier prices, never generated market prices.
const DAY = 864e5;
const MAX_AGE = 540;
const MARKET_AGE = 21;
const MAX_SAMPLES = 30;
const num = (x) => typeof x === 'number' ? (Number.isFinite(x) ? x : NaN)
  : typeof x === 'string' && /^-?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(x.trim()) ? Number(x.replace(',', '.')) : NaN;
const norm = (x) => String(x ?? '').normalize('NFKD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();
const postcode = (x) => norm(x).replace(/[^a-z0-9]/g, '');
const country = (x) => {
  const name = norm(x).toUpperCase();
  return name === 'UK' ? 'GB' : name;
};
function category(x, group) {
  const label = norm(x).replace(/[\s_-]+/g, ' ');
  if (group === 'body') {
    if (/^(tent|tarp|tautliner|taut|curtain|curtainside|curtain side|plandeka)$/.test(label)) return 'curtainside';
    if (/^(reefer|refrigerated|frigo|fridge|chiller|cold|chlodnia)$/.test(label)) return 'reefer';
    if (/^(rigid box|box|box truck|dry van|koffer|furgon)$/.test(label)) return 'box';
  } else {
    if (/^(13[.,]6\s*m|artic|articulated|semi|semi trailer|standard semi|24\s*t)$/.test(label)) return 'semi';
    if (/^3[.,]5\s*t$/.test(label)) return '3.5t';
    if (/^[6-9](?:\s*m)?$/.test(label)) return label[0] + 'm';
  }
  return label;
}
function dateValue(value) {
  const iso = String(value ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return NaN;
  const time = Date.parse(iso + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === iso ? time : NaN;
}
const isTrue = (v) => v === true || norm(v) === 'true' || norm(v) === 'yes' || v === 1;
function temperature(v) {
  const s = norm(v).replace(/\s*(?:°\s*)?c\s*$/i, '').trim();
  if (!s || /^(no|none|ambient|n\/a|false)$/.test(s)) return '';
  const n = num(s.replace(/^\+/, ''));
  return Number.isFinite(n) ? n : s;
}
function compatible(candidate, query) {
  const d = candidate.load_details ?? {};
  const q = query.load_details ?? {};
  if (isTrue(d.adr) !== isTrue(q.adr) || isTrue(d.tail_lift) !== isTrue(q.tail_lift)) return false;
  const aTemp = temperature(d.temperature), bTemp = temperature(q.temperature);
  if (aTemp !== bTemp && !(typeof aTemp === 'number' && typeof bTemp === 'number' && Math.abs(aTemp - bTemp) <= 4)) return false;
  for (const [key, tolerance, minimum] of [['weight_t', 0.55, 1.1], ['loading_m', 0.38, 0.8]]) {
    const reqValue = num(q[key]), sampleValue = num(d[key]);
    if (Number.isFinite(reqValue) && reqValue > 0) {
      // Weight and loading metres materially affect partial loads; reject missing data for those requests.
      if (!(sampleValue > 0) || Math.abs(sampleValue - reqValue) > Math.max(minimum, reqValue * tolerance)) return false;
    }
  }
  return true;
}
function regionScore(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 2;
  if (a.length >= 2 && b.length >= 2 && a.slice(0, 2) === b.slice(0, 2)) return 1;
  return 0;
}
function weightedQuantile(rows, p) {
  const sorted = rows.slice().sort((a, b) => a.value - b.value);
  const total = sorted.reduce((sum, row) => sum + row.weight, 0);
  let cumulative = 0;
  for (const row of sorted) {
    cumulative += row.weight;
    if (cumulative >= p * total) return row.value;
  }
  return sorted.at(-1)?.value;
}
const rounded = (x, step = 5) => Math.round(x / step) * step;
function empty(status, reasons, count = 0, returnLoad = 'unknown') {
  return { status, range:null, central:null, count, confidence:'none', examples:[], reasons, market:{count:0,adjustment:0}, return_load:returnLoad };
}

export function estimateRate(rows, request, market = []) {
  const q = request ?? {};
  const km = num(q.distance_km), at = dateValue(q.sale_date);
  const origin = country(q.origin_country), dest = country(q.destination_country);
  const o = postcode(q.origin_postcode), d = postcode(q.destination_postcode);
  const vehicle = category(q.vehicle_type, 'vehicle'), body = category(q.body_type, 'body');
  const returnLoad = ['easy','normal','hard'].includes(q.return_load) ? q.return_load : 'unknown';
  if (!(km > 0 && km <= 20000) || !Number.isFinite(at) || !/^[A-Z]{2}$/.test(origin) || !/^[A-Z]{2}$/.test(dest) || !vehicle || !body) {
    return empty('invalid', ['Enter two country codes, a vehicle and body type, a quote date and a valid road distance.'], 0, returnLoad);
  }
  function candidates(data, marketSample) {
    const seen = new Set();
    return (Array.isArray(data) ? data : []).flatMap(row => {
      if (!row || country(row.origin_country) !== origin || country(row.destination_country) !== dest) return [];
      if (category(row.vehicle_type, 'vehicle') !== vehicle || category(row.body_type,'body') !== body || !compatible(row, q)) return [];
      if (row.currency && norm(row.currency) !== 'eur') return [];
      if (marketSample && row.price_kind && norm(row.price_kind) !== 'carrier') return [];
      if (row.status && /^(unsold|pending|lost|cancelled|canceled|quoted|draft|not sold|not_sold)$/.test(norm(row.status))) return [];
      const date = dateValue(row.sale_date), age = (at - date) / DAY, distance = num(row.distance_km), price = num(row.carrier_price);
      if (!(age >= 0 && age <= (marketSample ? MARKET_AGE : MAX_AGE)) || !(distance > 0) || !(price > 0 && price <= 100000)) return [];
      const ratio = km / distance;
      if (ratio < (marketSample ? 0.8 : 0.65) || ratio > (marketSample ? 1.25 : 1.55)) return [];
      const from = postcode(row.origin_postcode), to = postcode(row.destination_postcode);
      const originRegion = regionScore(o,from), destinationRegion = regionScore(d,to);
      const geo = originRegion + destinationRegion;
      if (marketSample && (o || d) && geo < 1) return [];
      // A repeated history ID or repeated listing from overlapping screenshots is not a new independent observation.
      const id = marketSample ? JSON.stringify([from,to,distance,price,date,vehicle,body])
        : (row.id ? 'id:' + row.id : JSON.stringify([from,to,distance,price,date,vehicle,body]));
      if (seen.has(id)) return [];
      seen.add(id);
      const weight = (1 + geo * 0.65) * Math.exp(-age / (marketSample ? 18 : 190)) * Math.exp(-Math.abs(Math.log(ratio)) * 3);
      // Preserve most of the actual rate: changing distance is not a linear repricing of the entire trip.
      const value = price * (1 + 0.65 * (ratio - 1));
      const month = new Date(date).getUTCMonth();
      return weight > 0 && value > 0 ? [{row, age, distance, price, geo, weight, value, month, bothRegions:Boolean(originRegion && destinationRegion)}] : [];
    }).sort((a,b) => b.weight - a.weight || a.age - b.age || a.price - b.price ||
      String(a.row.id ?? '').localeCompare(String(b.row.id ?? ''))).slice(0, MAX_SAMPLES);
  }
  const comparable = candidates(rows, false);
  if (comparable.length < 2) {
    const result = empty('insufficient', ['At least two comparable booked shipments are needed. Reverse directions, incompatible equipment and unpriced listings do not count.'], comparable.length, returnLoad);
    return result;
  }
  const month = new Date(at).getUTCMonth();
  const season = row => Math.min(Math.abs(month - row.month), 12 - Math.abs(month - row.month)) <= 1;
  const seasonUsed = comparable.length >= 7 && comparable.filter(season).length >= 3;
  const rowReturnLoad = ({row}) => norm(row.return_load ?? row.load_details?.return_load);
  const knownReturnLoad = row => ['easy','normal','hard'].includes(rowReturnLoad(row));
  const sameReturnLoad = row => rowReturnLoad(row) === returnLoad;
  const returnUsed = returnLoad !== 'unknown' &&
    comparable.filter(sameReturnLoad).length >= 3 &&
    comparable.filter(row => knownReturnLoad(row) && !sameReturnLoad(row)).length >= 3;
  const weighted = comparable.map(row => ({
    ...row, weight: row.weight * (seasonUsed && season(row) ? 1.22 : 1) * (returnUsed && sameReturnLoad(row) ? 1.25 : 1)
  }));
  const baseline = weightedQuantile(weighted, 0.5);
  const lower = weightedQuantile(weighted, 0.2), upper = weightedQuantile(weighted, 0.8);
  const recent = comparable.filter(row => row.age <= 120).length;
  const regional = comparable.filter(row => row.bothRegions).length;
  const spread = (upper - lower) / baseline;
  const confidence = comparable.length >= 8 && recent >= 5 && regional >= 4 && spread < 0.28 ? 'high'
    : comparable.length >= 4 && recent >= 2 && spread < 0.55 ? 'medium' : 'low';
  const quoteMarket = candidates(market, true);
  const adjustment = quoteMarket.length >= 3
    ? Math.max(-0.08, Math.min(0.08, 0.2 * (weightedQuantile(quoteMarket, 0.5) / baseline - 1))) : 0;
  const offset = baseline * adjustment;
  const buffer = confidence === 'high' ? 0.06 : confidence === 'medium' ? 0.09 : 0.14;
  const central = Math.max(1, rounded(baseline + offset));
  const low = Math.max(1, Math.min(central, Math.floor((Math.min(lower, baseline * (1 - buffer)) + offset) / 5) * 5));
  const high = Math.max(central, Math.ceil((Math.max(upper, baseline * (1 + buffer)) + offset) / 5) * 5);
  const reasons = [
    `Based on ${comparable.length} booked shipments in the same direction with compatible vehicle, body and cargo requirements. ${recent} are from the last 120 days.`,
    'Closer postcode regions and distances and more recent bookings count more. Distance adjusts part of the price instead of scaling the whole trip.',
    ...(seasonUsed ? ['Nearby calendar months were given slightly more weight because enough comparable trips were available.'] : []),
    returnLoad === 'unknown' ? 'Return-load conditions are unknown and did not change the estimate.'
      : returnUsed
        ? `Return-load availability marked “${returnLoad}” by you. Booked trips tagged with the same conditions received slightly more weight; no fixed premium was applied.`
        : `Return-load availability marked “${returnLoad}” by you. It did not change the price automatically because your history does not establish a premium for it.`,
    quoteMarket.length >= 3 ? `Market cross-check: ${quoteMarket.length} distinct, dated comparable carrier quotes. Applied ${(adjustment * 100).toFixed(1)}% (capped at ±8%).`
      : 'Market evidence did not change the price: at least three fresh comparable carrier rates are needed. Unpriced offers do not establish truck shortages.'
  ];
  return {
    status:'ok', range:{low,high}, central, count:comparable.length, confidence, reasons,
    market:{count:quoteMarket.length, adjustment}, return_load:returnLoad,
    examples:weighted.sort((a,b) => b.weight - a.weight || a.age - b.age).slice(0,8).map(({row,distance,price,value}) => ({
      id:row.id ?? null, sale_date:row.sale_date, origin_country:country(row.origin_country), origin_postcode:String(row.origin_postcode ?? ''),
      destination_country:country(row.destination_country), destination_postcode:String(row.destination_postcode ?? ''),
      distance_km:distance, carrier_price:price, adjusted_price:rounded(value),
      eur_per_km: Math.round(price / distance * 100) / 100,
      above_one_eur_per_km: Math.round((price - distance) * 100) / 100
    }))
  };
}
