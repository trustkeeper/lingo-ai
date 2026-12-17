
const $ = id => document.getElementById(id);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;

const state = {
  running: false,
  tabId: null,
  detected: 0,
  detectedKeys: new Set(),
  scanned: 0,
  openFailed: 0,
  ageSkipped: 0,
  duplicates: 0,
  blacklisted: 0,
  unsuitable: 0,
  offers: new Map(),
  seen: new Set(),
  selected: new Set(),
  blacklist: new Set(),
  duplicateKeys: new Set(),
  target: 30,
  timeRange: "30",
  lastFilterMarker: "",
  waitingAtEnd: false
};

function norm(value) {
  return String(value || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[.,;:()[\]{}]/g, " ")
    .replace(/\s+/g, " ").trim();
}

function clean(value) {
  return String(value || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function setStatus(message) {
  $("analysisStatus").textContent = message;
}

function updateStats() {
  $("scannedCount").textContent = state.scanned;
  $("duplicateCount").textContent = state.duplicates;
  $("blacklistCount").textContent = state.blacklisted;
  $("matchedCount").textContent = state.offers.size;
  $("selectedCount").textContent = `${state.selected.size} selected`;
  $("selectAllBtn").disabled = state.offers.size === 0;
  $("clearSelectionBtn").disabled = state.selected.size === 0;
  $("prepareBtn").disabled = state.selected.size === 0;
}

function makeElement(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function renderBlacklist() {
  const list = $("blacklistList");
  list.replaceChildren();
  if (!state.blacklist.size) {
    list.appendChild(makeElement("div", "blacklist-empty", "No blocked contacts."));
    return;
  }
  [...state.blacklist].sort().forEach(email => {
    const row = makeElement("div", "blacklist-row");
    row.appendChild(makeElement("span", "blacklist-email", email));
    const remove = makeElement("button", "remove-block", "Remove");
    remove.type = "button";
    remove.addEventListener("click", async () => {
      state.blacklist.delete(email);
      await saveBlacklist();
      renderBlacklist();
      renderOffers();
    });
    row.appendChild(remove);
    list.appendChild(row);
  });
}

function renderOffers() {
  const list = $("offersList");
  list.replaceChildren();

  if (!state.offers.size) {
    const empty = makeElement("div", "empty-state");
    empty.appendChild(makeElement("div", "empty-icon", "⌕"));
    empty.appendChild(makeElement("strong", "", "No matching offers yet"));
    empty.appendChild(makeElement("p", "", "LINGO is looking for unique freight orders."));
    list.appendChild(empty);
    updateStats();
    return;
  }

  for (const offer of state.offers.values()) {
    const card = makeElement("article", "offer-card");
    const top = makeElement("div", "offer-card-top");
    const route = makeElement("div", "route-title",
      `${offer.loading || "Loading location unavailable"}  →  ${offer.unloading || "Unloading location unavailable"}`);
    const company = makeElement("div", "company-name", offer.company || "Company not identified");
    top.append(route, company);
    card.appendChild(top);

    const goods = makeElement("div", "goods-line", offer.goods || "Goods not identified");
    card.appendChild(goods);

    const specs = makeElement("div", "offer-specs");
    [
      ["Weight", offer.weight || "—"],
      ["Length", offer.length || "—"],
      ["Vehicle", offer.vehicle || "—"],
      ["Distance", offer.distance || "—"]
    ].forEach(([label, value]) => {
      const item = makeElement("div", "spec-item");
      item.appendChild(makeElement("span", "spec-label", label));
      item.appendChild(makeElement("strong", "spec-value", value));
      specs.appendChild(item);
    });
    card.appendChild(specs);
    card.appendChild(makeElement("div", "offer-email", offer.email));

    const actions = makeElement("div", "offer-actions");
    const includeLabel = makeElement("label", "check-label");
    const include = document.createElement("input");
    include.type = "checkbox";
    include.checked = state.selected.has(offer.id);
    include.addEventListener("change", () => {
      if (include.checked) state.selected.add(offer.id);
      else state.selected.delete(offer.id);
      updateStats();
    });
    includeLabel.append(include, document.createTextNode(" Include in outreach"));

    const blockLabel = makeElement("label", "check-label");
    const block = document.createElement("input");
    block.type = "checkbox";
    block.checked = state.blacklist.has(norm(offer.email));
    block.addEventListener("change", async () => {
      const email = norm(offer.email);
      if (!email) return;
      if (block.checked) {
        state.blacklist.add(email);
        state.selected.delete(offer.id);
      } else {
        state.blacklist.delete(email);
      }
      await saveBlacklist();
      renderBlacklist();
      renderOffers();
    });
    blockLabel.append(block, document.createTextNode(" Add to blacklist"));
    actions.append(includeLabel, blockLabel);
    card.appendChild(actions);
    list.appendChild(card);
  }
  updateStats();
}

async function saveBlacklist() {
  await chrome.storage.local.set({ lingoSpamExBlacklist: [...state.blacklist] });
}

async function loadBlacklist() {
  const stored = await chrome.storage.local.get("lingoSpamExBlacklist");
  state.blacklist = new Set((stored.lingoSpamExBlacklist || []).map(norm).filter(Boolean));
  renderBlacklist();
}

async function getActiveB2PTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (!tab?.id || !tab.url?.startsWith("https://app.b2pweb.com/")) {
    throw new Error("Open your B2P search results page first.");
  }
  return tab;
}

/*
 * This function runs inside the user's already-open B2P tab.
 * It reads only visible result rows and the visible offer detail panel.
 */
async function pageAction(action, data = {}) {
  const injected = await chrome.scripting.executeScript({
    target: { tabId: state.tabId },
    args: [action, data],
    func: async (action, data) => {
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const clean = s => (s || "").replace(/\s+/g, " ").trim();
      const visible = el => !!el && el.isConnected && el.getClientRects().length > 0;
      const selector = ".virtual-items .b2p-table-lin-sep.grow.flex.overflow-hidden";

      function rows() {
        const occurrences = new Map();
        return [...document.querySelectorAll(selector)].flatMap(el => {
          const cols = [...el.children];
          if (cols.length < 5 || !visible(el)) return [];

          const route = cols.slice(1, 3).map(c => {
            const flag = c.querySelector('img[src*="/assets/flags/"]');
            const code = flag?.getAttribute("src")?.match(/\/flags\/([a-z]{2})\.svg/i)?.[1];
            return code ? code.toUpperCase() + " " + clean(c.innerText) : "";
          });

          const company = clean(cols[4].firstElementChild?.innerText);
          const age = clean(cols[4].lastElementChild?.innerText);
          if (!route.every(Boolean) || !company) return [];

          const params = clean(cols[3].innerText);
          const key = JSON.stringify([company, ...route, params]);
          const occurrence = occurrences.get(key) || 0;
          occurrences.set(key, occurrence + 1);
          const distance = params.match(/\b\d+(?:[.,]\d+)?\s*km\b/i)?.[0] || "";
          const rowText = clean(el.innerText).slice(0, 2200);
          const linkId = el.querySelector('a[href*="/offer/"]')?.getAttribute("href")?.match(/\/offer\/([^/?#]+)/)?.[1] || "";
          const dataId = el.getAttribute("data-offer-id") || el.getAttribute("data-id") || el.dataset?.offerId || el.dataset?.id || "";
          const identity = linkId || dataId || JSON.stringify([key, age, rowText, occurrence]);

          return [{
            el,
            key,
            identity,
            occurrence,
            company,
            route,
            params,
            distance,
            age,
            text: rowText
          }];
        });
      }

      function offerScroller() {
        const root = document.querySelector(".virtual-items");
        if (!root) return null;
        for (let el = root; el && el !== document.body; el = el.parentElement) {
          const style = getComputedStyle(el);
          if (/^(auto|scroll|overlay)$/.test(style.overflowY) &&
              el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 8) return el;
        }
        return null;
      }

      function extractDetails() {
        const links = [...document.querySelectorAll('a[href^="mailto:"]')].filter(visible);
        const emails = [...new Set(links.map(a =>
          clean(a.getAttribute("href").slice(7).split("?")[0]).toLowerCase()
        ))];

        const candidates = [];
        for (const img of document.querySelectorAll('img[src*="/assets/flags/"]')) {
          if (!visible(img)) continue;
          const country = img.getAttribute("src")
            .match(/\/flags\/([a-z]{2})\.svg(?:[?#].*)?$/i)?.[1]?.toUpperCase();
          if (!country) continue;

          let node = img.parentElement;
          for (let depth = 0; node && depth < 5; depth++, node = node.parentElement) {
            if (node.querySelectorAll('img[src*="/assets/flags/"]').length !== 1) break;
            const text = (node.innerText || "").trim();
            const match = text.match(/^\s*((?:[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}|\d{2}-\d{3}|\d{4}-\d{3}|\d{3,6}(?:[ -]?[A-Z]{2})?))\s*,\s*([^\n]+)/i);
            if (!match) continue;

            let row = node, position = false;
            for (let k = 0; row && k < 4; k++, row = row.parentElement) {
              if (row.querySelectorAll('img[src*="/assets/flags/"]').length !== 1) break;
              if (row.querySelector('[data-icon="ico-position"]')) {
                position = true;
                break;
              }
            }
            if (position || (!text.includes("\n") && /\(\d{2,3}\)\s*$/.test(text))) {
              candidates.push({
                address: clean(text),
                code: country + match[1].replace(/\s+/g, "").toUpperCase(),
                position
              });
            }
            break;
          }
        }

        const marked = candidates.filter(x => x.position);
        const routes = marked.length === 2 ? marked : candidates.length === 2 ? candidates : [];

        let cargo = null;
        if (links.length === 1) {
          let scope = links[0];
          for (let depth = 0; scope && depth < 12; depth++, scope = scope.parentElement) {
            if (scope.querySelector(".virtual-items")) break;
            const lines = (scope.innerText || "").split(/\n+/).map(s => s.trim()).filter(Boolean);
            if (lines.length > 100) break;

            const weights = lines.filter(s => /^\d+(?:[.,]\d+)?\s*t(?:onnes?)?$/i.test(s));
            const lengths = lines.filter(s => /^\d+(?:[.,]\d+)?\s*m$/i.test(s));
            if (weights.length === 1 && lengths.length === 1) {
              const idx = lines.indexOf(weights[0]);
              const type = lines[idx - 1] || "";
              if (type && /^(?:taut(?:liner)?|van|flat(?:bed)?|froz(?:en)?|refrigerated|other|all|box|curtain(?:sider)?|mega|frigo|tanker|container|tipper|reefer)(?:\s*[,/]\s*(?:taut(?:liner)?|van|flat(?:bed)?|froz(?:en)?|refrigerated|other|all|box|curtain(?:sider)?|mega|frigo|tanker|container|tipper|reefer))*$/i.test(type)) {
                cargo = { type, weight: weights[0], length: lengths[0] };
              }
              break;
            }
          }
        }

        const panel = links.length === 1 ? (() => {
          let area = links[0];
          for (let i = 0; i < 5 && area; i++) {
            if (area.innerText?.includes("@") && /\+33\s?\d/.test(area.innerText)) break;
            area = area.parentElement;
          }
          return area;
        })() : null;

        return {
          emails,
          routes,
          candidates: candidates.map(x => x.code),
          cargo,
          french: !!panel && /\+33\s?\d/.test(panel.innerText || "") && (panel.innerText || "").length < 1500,
          url: location.href,
          panelText: clean(document.querySelector(".b2p-padding.h-full.shrink-0.pt-2.md\\:pt-5.w-80")?.innerText ||
            links[0]?.closest(".b2p-padding")?.innerText || "")
        };
      }

      if (action === "snapshot") {
        const list = rows();
        const scroller = offerScroller();
        return {
          offers: list.map(({el, ...row}) => row),
          scrollTop: scroller?.scrollTop || 0,
          scrollHeight: scroller?.scrollHeight || 0,
          clientHeight: scroller?.clientHeight || 0,
          page: location.href,
          firstId: list[0]?.identity || list[0]?.key || "",
          lastId: list[list.length - 1]?.identity || list[list.length - 1]?.key || "",
          rowCount: list.length
        };
      }

      if (action === "open") {
        const matches = rows().filter(row => row.key === data.key);
        const rowData = matches[data.occurrence || 0];
        if (!rowData || rowData.identity !== data.identity) {
          return {
            success: false,
            reason: "row_identity_not_found",
            matches: matches.length,
            requestedOccurrence: data.occurrence || 0
          };
        }

        const row = rowData.el;
        const clickTarget = row.children?.[1];
        if (!clickTarget || !visible(clickTarget)) {
          return { success: false, reason: "loading_column_missing" };
        }

        const beforeUrlId = location.pathname.match(/\/offer\/([^/]+)/)?.[1] || "";
        const panelSelector = ".b2p-padding.h-full.shrink-0.pt-2.md\\:pt-5.w-80";
        const beforePanel = clean(document.querySelector(panelSelector)?.innerText || "");
        const routePart = value => clean(value).replace(/^[A-Z]{2}\s*/, "").toLowerCase();
        const routeFits = (rowValue, detailValue) => {
          const a = routePart(rowValue);
          const b = clean(detailValue).toLowerCase();
          if (!a || !b) return false;
          const tokens = a.split(/\s+/).filter(token => token.length >= 3);
          return b.includes(a) || a.includes(b) || tokens.some(token => b.includes(token));
        };

        // Proven B2P interaction: click the loading column, never the whole row.
        clickTarget.click();

        for (let attempt = 0; attempt < 56; attempt++) {
          await wait(125);
          const latest = extractDetails();
          const currentUrlId = location.pathname.match(/\/offer\/([^/]+)/)?.[1] || "";
          const panelChanged = !!latest.panelText && latest.panelText !== beforePanel;
          const urlChanged = !!currentUrlId && currentUrlId !== beforeUrlId;
          const routeVerified = latest.routes.length === 2 &&
            routeFits(rowData.route[0], latest.routes[0].address) &&
            routeFits(rowData.route[1], latest.routes[1].address);

          if ((urlChanged || panelChanged) && routeVerified && latest.emails.length === 1) {
            return {
              success: true,
              key: data.key,
              identity: data.identity,
              offerId: currentUrlId,
              email: latest.emails[0],
              routes: latest.routes,
              cargo: latest.cargo,
              french: latest.french,
              panelText: latest.panelText,
              panelLines: (latest.panelText || "").split(/\r?\n/).map(clean).filter(Boolean),
              url: latest.url,
              urlChanged,
              panelChanged,
              attempts: attempt + 1,
              clickMethod: "row.children[1].click()"
            };
          }
        }

        const final = extractDetails();
        return {
          success: false,
          reason: "offer_not_fully_verified_after_56_polls",
          key: data.key,
          identity: data.identity,
          offerId: location.pathname.match(/\/offer\/([^/]+)/)?.[1] || "",
          emailCount: final.emails.length,
          routeCount: final.routes.length,
          routeCandidates: final.candidates,
          panelChanged: final.panelText !== beforePanel
        };
      }

      if (action === "scroll") {
        const scroller = offerScroller();
        if (!scroller) {
          return {
            before: 0,
            after: 0,
            atBottom: true,
            reason: "offer_scroller_not_found"
          };
        }
        const before = scroller.scrollTop;
        const step = Math.max(300, Math.floor(scroller.clientHeight * 0.78));
        scroller.scrollTop = Math.min(before + step, scroller.scrollHeight);
        await wait(650);
        return {
          before,
          after: scroller.scrollTop,
          atBottom: scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8,
          reason: "virtual_items_scroller"
        };
      }
      return null;
    }
  });
  return injected?.[0]?.result || null;
}

function parseAge(text) {
  const value = norm(text);
  let m = value.match(/il y a\s*(\d+)\s*(min|minute|minutes|h|heure|heures|jour|jours)/);
  if (m) {
    const n = Number(m[1]);
    if (/min|minute/.test(m[2])) return n;
    if (/h|heure/.test(m[2])) return n * 60;
    return n * 1440;
  }
  m = value.match(/(\d+)\s*(min|minutes|h|heures)\s*ago/);
  if (m) return /min/.test(m[2]) ? Number(m[1]) : Number(m[1]) * 60;
  return null;
}

function extractLocations(lines, rowText) {
  const source = [...lines, rowText];
  const found = [];
  const postalPatterns = [
    /\b(FR)\s*[- ]?(\d{2,3})\b(?:[ ,/-]+([A-ZÀ-Ü][A-ZÀ-Ü' -]{2,}))?/i,
    /\b([A-Z]{2})\s*[- ]?(\d{4,5})\b(?:[ ,/-]+([A-ZÀ-Ü][A-ZÀ-Ü' -]{2,}))?/i
  ];
  for (const line of source) {
    for (const re of postalPatterns) {
      const m = clean(line).match(re);
      if (m) {
        const country = m[1].toUpperCase();
        const code = m[2];
        const city = clean(m[3] || "").replace(/\s+/g, " ");
        const label = `${country} ${code}${city ? " " + city : ""}`.trim();
        if (!found.some(x => norm(x) === norm(label))) found.push(label);
      }
    }
  }
  return found.slice(0, 2);
}

function extractGoods(lines, rowText) {
  const labels = /^(goods?|cargo|marchandise|marchandises|produit|produits|commodity|type de marchandise|nature de marchandise)\s*[:\-]\s*(.+)$/i;
  for (const line of lines) {
    const m = clean(line).match(labels);
    if (m && m[2].length > 1) return clean(m[2]);
  }
  const combined = `${lines.join(" ")} ${rowText}`;
  const labeled = combined.match(/(?:goods?|cargo|marchandise|marchandises|produit|produits|commodity)\s*[:\-]\s*([^|;]{2,90})/i);
  if (labeled) return clean(labeled[1]);
  const candidates = lines.filter(line =>
    line.length >= 3 && line.length <= 70 &&
    !EMAIL_RE.test(line) &&
    !/\b\d+(?:[.,]\d+)?\s*(?:t|kg|m|km)\b/i.test(line) &&
    !/\b(?:FR|DE|PL|BE|NL|ES|IT)\s*[- ]?\d{2,5}\b/i.test(line) &&
    !/^(?:contact|email|telephone|phone|company|societe|société|distance|poids|longueur|vehicle|vehicule)\b/i.test(line)
  );
  return candidates.find(line => /(?:palette|palettes|carton|cartons|aliment|food|bois|metal|métal|acier|papier|lait|milk|produit|marchandise|machines?|textile|meuble|meubles|vrac|bulk|refriger|frigo)/i.test(line)) || "";
}

function parseOffer(row, detail) {
  const routeA = detail.routes?.[0];
  const routeB = detail.routes?.[1];
  const cargo = detail.cargo || null;
  const params = row.params || "";

  const weight = cargo?.weight || params.match(/\b\d+(?:[.,]\d+)?\s*t\b/i)?.[0] || "";
  const length = cargo?.length || params.match(/\b\d+(?:[.,]\d+)?\s*m\b/i)?.[0] || "";
  const vehicle = cargo?.type || "";
  const goods = extractGoods(detail.panelLines || [], row.text || params) || params
    .replace(/\b\d+(?:[.,]\d+)?\s*km\b/gi, " ")
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:t|tonnes?|kg)\b/gi, " ")
    .replace(/\b\d+(?:[.,]\d+)?\s*m\b/gi, " ")
    .replace(/\b(tautliner|taut|fourgon|fourgonnette|frigo|reefer|flatbed|mega|benne|tanker|container|van|standard trailer|semi-remorque)\b/gi, " ")
    .replace(/[|,;·•]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return {
    id: detail.offerId || row.identity || row.key,
    key: row.key,
    email: norm(detail.email),
    company: row.company || "Company not identified",
    loading: routeA?.address || row.route?.[0] || "",
    unloading: routeB?.address || row.route?.[1] || "",
    goods,
    weight,
    length,
    distance: row.distance || "",
    vehicle,
    age: parseAge(row.age || "")
  };
}

function duplicateKey(offer) {
  if (!offer.email || !offer.loading || !offer.unloading || !offer.goods) return "";
  return [offer.email, offer.loading, offer.unloading, offer.goods].map(norm).join("|");
}

function isTooOld(row) {
  if (state.timeRange === "all") return false;
  const age = parseAge(row.age || row.text || "");
  return age !== null && age > Number(state.timeRange);
}

function addOffer(offer) {
  const email = norm(offer.email);
  if (!email) {
    state.unsuitable++;
    return "unsuitable";
  }
  if (state.blacklist.has(email)) {
    state.blacklisted++;
    return "blacklisted";
  }
  const key = duplicateKey(offer);
  if (key && state.duplicateKeys.has(key)) {
    state.duplicates++;
    return "duplicate";
  }
  if (key) state.duplicateKeys.add(key);
  state.offers.set(offer.id, offer);
  state.selected.add(offer.id);
  return "matched";
}

async function processRow(row) {
  const identity = row.identity || row.key;
  if (state.seen.has(identity)) return;

  state.detectedKeys.add(identity);
  state.detected = state.detectedKeys.size;

  if (isTooOld(row)) {
    state.seen.add(identity);
    state.ageSkipped++;
    state.unsuitable++;
    updateStats();
    return;
  }

  const detail = await pageAction("open", {
    key: row.key,
    identity,
    occurrence: row.occurrence || 0
  });

  if (!detail?.success || detail.identity !== identity) {
    state.seen.add(identity);
    state.openFailed++;
    state.unsuitable++;
    updateStats();
    setStatus(
      `Offer detected but NOT verified: ${detail?.reason || "unknown reason"}` +
      `${detail?.matches !== undefined ? ` · matching rows ${detail.matches}` : ""}` +
      `${detail?.emailCount !== undefined ? ` · emails ${detail.emailCount}, routes ${detail.routeCount}` : ""}. ` +
      `Opened and checked: ${state.scanned} · failed opens: ${state.openFailed}.`
    );
    return;
  }

  state.seen.add(identity);
  state.scanned++;
  const offer = parseOffer(row, detail);
  const outcome = addOffer(offer);
  if (outcome === "matched") renderOffers();
  else updateStats();

  if (outcome === "duplicate") {
    setStatus(`Duplicate confirmed after opening: ${offer.email} · ${offer.loading} → ${offer.unloading}`);
  }
}

async function scanLoop() {
  while (state.running) {
    if (state.offers.size >= state.target) {
      state.running = false;
      setStatus(`Target reached: ${state.offers.size} unique matching offers.`);
      break;
    }

    try {
      const snapshot = await pageAction("snapshot");
      if (!snapshot) {
        await sleep(1000);
        continue;
      }

      if (!snapshot.rowCount) {
        setStatus("B2P virtual list found, but no matching offer rows. Check that the results list is open.");
        await sleep(1000);
        continue;
      }

      const marker = `${snapshot.firstId}|${snapshot.lastId}`;
      if (state.lastFilterMarker && marker !== state.lastFilterMarker && snapshot.scrollTop < 80) {
        state.waitingAtEnd = false;
      }
      state.lastFilterMarker = marker;

      for (const item of snapshot.offers) {
        if (item.identity) state.detectedKeys.add(item.identity);
      }
      state.detected = state.detectedKeys.size;

      const candidate = snapshot.offers.find(item => item.identity && !state.seen.has(item.identity));
      if (candidate) {
        await processRow(candidate);
        setStatus(
          `Searching: ${state.offers.size}/${state.target} unique offers · ` +
          `Opened & checked: ${state.scanned} · detected: ${state.detected} · ` +
          `open failures: ${state.openFailed} · outside time window: ${state.ageSkipped}`
        );
        continue;
      }

      const scrolled = await pageAction("scroll");
      if (scrolled?.reason === "offer_scroller_not_found") {
        setStatus("Could not locate B2P's virtual offer-list scroller. No page-level scrolling will be used.");
        await sleep(1200);
        continue;
      }

      if (scrolled && scrolled.atBottom && scrolled.after === scrolled.before) {
        state.waitingAtEnd = true;
        setStatus(
          `Current results exhausted: ${state.offers.size}/${state.target} found. ` +
          `Opened & checked: ${state.scanned} · detected: ${state.detected} · ` +
          `open failures: ${state.openFailed} · outside time window: ${state.ageSkipped}. ` +
          `Switch your B2P saved search; results will accumulate.`
        );
        await sleep(1400);
      } else {
        await sleep(300);
      }
    } catch (error) {
      setStatus(`Scanner paused: ${error.message}`);
      await sleep(1500);
    }
  }

  $("analyzeBtn").disabled = false;
  $("analyzeBtn").textContent = "Start analysis";
  updateStats();
}

async function startStop() {
  if (state.running) {
    state.running = false;
    $("analyzeBtn").disabled = true;
    $("analyzeBtn").textContent = "Stopping…";
    setStatus("Stopping scanner…");
    return;
  }

  try {
    const tab = await getActiveB2PTab();
    state.tabId = tab.id;
    state.target = Number($("offerLimit").value);
    state.timeRange = $("timeRange").value;
    await loadBlacklist();

    if (state.offers.size >= state.target) {
      setStatus(`Target already reached: ${state.offers.size} unique offers.`);
      return;
    }

    state.running = true;
    $("analyzeBtn").textContent = "Stop analysis";
    setStatus(`Searching for ${state.target} unique matching offers…`);
    scanLoop();
  } catch (error) {
    setStatus(error.message);
  }
}

$("analyzeBtn").addEventListener("click", startStop);
$("selectAllBtn").addEventListener("click", () => {
  for (const id of state.offers.keys()) state.selected.add(id);
  renderOffers();
});
$("clearSelectionBtn").addEventListener("click", () => {
  state.selected.clear();
  renderOffers();
});
$("addBlacklistBtn").addEventListener("click", async () => {
  const email = norm($("blacklistInput").value);
  if (!email || !EMAIL_RE.test(email)) {
    $("blacklistInput").focus();
    return;
  }
  state.blacklist.add(email);
  $("blacklistInput").value = "";
  await saveBlacklist();
  renderBlacklist();
  for (const [id, offer] of state.offers) {
    if (norm(offer.email) === email) state.selected.delete(id);
  }
  renderOffers();
});
$("blacklistInput").addEventListener("keydown", event => {
  if (event.key === "Enter") $("addBlacklistBtn").click();
});
$("prepareBtn").addEventListener("click", () => {
  $("outreachStatus").textContent =
    `${state.selected.size} unique offers selected. Message preparation and manual review are the next workflow stage.`;
});

(async () => {
  await loadBlacklist();
  renderOffers();
  updateStats();
})();
