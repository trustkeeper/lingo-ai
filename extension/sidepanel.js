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
  waitingAtEnd: false,
  timeBoundaryReached: false,
  filterTopSignature: "",
  retryCounts: new Map(),
  unknownAgeSkipped: 0,
  runId: 0,
  outreachSending: false
};

// A dedicated stop control is created here so the existing HTML does not need to change.
const stopOutreachBtn = document.createElement("button");
stopOutreachBtn.id = "stopOutreachBtn";
stopOutreachBtn.className = "secondary";
stopOutreachBtn.type = "button";
stopOutreachBtn.textContent = "STOP BATCH";
stopOutreachBtn.hidden = true;
stopOutreachBtn.style.width = "100%";
stopOutreachBtn.style.marginTop = "8px";
stopOutreachBtn.style.background = "#63383d";
stopOutreachBtn.style.color = "#ffe1e1";
$("prepareBtn").insertAdjacentElement("afterend", stopOutreachBtn);

function norm(value) {
  return String(value || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[.,;:()[\]{}]/g, " ")
    .replace(/\s+/g, " ").trim();
}

function clean(value) {
  return String(value || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

// Keep email punctuation intact. The general norm() helper intentionally
// removes punctuation for fuzzy text comparison and must never be used for emails.
function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase().replace(/^mailto:/, "");
}

function normalizeBlacklistEntry(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (!raw) return "";
  if (raw.startsWith("@")) {
    const domain = raw.slice(1).replace(/^\.+|\.+$/g, "");
    return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(domain)
      ? "@" + domain : "";
  }
  return /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(raw) ? raw : "";
}

function isBlacklisted(value) {
  const email = normalizeEmail(value);
  if (!email) return false;
  if (state.blacklist.has(email) || state.blacklist.has(norm(email))) return true;
  const at = email.lastIndexOf("@");
  if (at < 0) return false;
  const domain = email.slice(at + 1);
  return state.blacklist.has("@" + domain);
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
  $("selectAllBtn").disabled = state.offers.size === 0 || state.outreachSending;
  $("clearSelectionBtn").disabled = state.selected.size === 0 || state.outreachSending;
  $("prepareBtn").disabled = state.selected.size === 0 || state.outreachSending;
  $("prepareBtn").textContent = state.outreachSending ? "SENDING..." : "SEND SELECTED";
  stopOutreachBtn.hidden = !state.outreachSending;
  stopOutreachBtn.disabled = stopOutreachBtn.dataset.requested === "true";
  if ($("addBlacklistBtn")) $("addBlacklistBtn").disabled = state.outreachSending;
  if ($("blacklistInput")) $("blacklistInput").disabled = state.outreachSending;
  if ($("clearSearchBtn")) $("clearSearchBtn").disabled = state.outreachSending;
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
  [...state.blacklist].sort().forEach(entry => {
    const row = makeElement("div", "blacklist-row");
    row.appendChild(makeElement("span", "blacklist-email", entry));
    const remove = makeElement("button", "remove-block", "Remove");
    remove.type = "button";
    remove.addEventListener("click", async () => {
      state.blacklist.delete(entry);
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
    include.disabled = state.outreachSending;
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
    block.disabled = state.outreachSending;
    block.checked = isBlacklisted(offer.email);
    block.addEventListener("change", async () => {
      const email = normalizeEmail(offer.email);
      if (!email) return;
      if (block.checked) {
        state.blacklist.add(email);
        state.selected.delete(offer.id);
      } else {
        state.blacklist.delete(email);
        state.blacklist.delete(norm(email));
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
  state.blacklist = new Set((stored.lingoSpamExBlacklist || []).map(value => {
    const raw = String(value || "").trim().toLowerCase();
    if (raw.startsWith("@")) return normalizeBlacklistEntry(raw);
    return normalizeBlacklistEntry(raw) || norm(raw); // retain older saved entries for backward compatibility
  }).filter(Boolean));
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

        const codes = "FR BE NL DE ES IT PT PL LU AT CH CZ SK HU RO BG HR SI DK SE NO FI EE LV LT GB UK IE GR EL TR".split(" ");
        const names = {
          france:"FR", belgium:"BE", belgique:"BE", germany:"DE", allemagne:"DE",
          netherlands:"NL", "pays-bas":"NL", spain:"ES", espagne:"ES",
          italy:"IT", italie:"IT", poland:"PL", pologne:"PL", portugal:"PT",
          luxembourg:"LU", switzerland:"CH", suisse:"CH", austria:"AT", autriche:"AT"
        };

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
              if (type && /^(?:taut(?:liner)?|van|fourgon(?:nette)?|flat(?:bed)?|froz(?:en)?|refrigerated|other|all|box|curtain(?:sider)?|mega|frigo|tanker|container|tipper|reefer|semi-remorque)(?:\s*[,/]\s*(?:taut(?:liner)?|van|fourgon(?:nette)?|flat(?:bed)?|froz(?:en)?|refrigerated|other|all|box|curtain(?:sider)?|mega|frigo|tanker|container|tipper|reefer|semi-remorque))*$/i.test(type)) {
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

          // A changed offer ID is sufficient to distinguish two offers even
          // when they share the same contact, route, or cargo details.
          // If B2P does not expose an ID in the URL, require a changed panel.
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
  if (!value) return null;

  if (/\b(just now|a few seconds ago|now|maintenant|a l instant|a l’instant|aujourd hui|aujourd'hui|teraz|przed chwila)\b/.test(value)) return 0;
  if (/\b(yesterday|hier|wczoraj)\b/.test(value)) return 1440;

  // French: "il y a 10 minutes", "10 min", "2 heures", "1 jour".
  let m = value.match(/(?:il y a\s*)?(\d+)\s*(minutes?|mins?|mn|heures?|hrs?|h|jours?|days?)\b/);
  if (m) {
    const n = Number(m[1]);
    const unit = m[2];
    if (/^(?:m|min|mins|mn|minute|minutes)$/.test(unit)) return n;
    if (/^(?:h|hr|hrs|heure|heures)$/.test(unit)) return n * 60;
    return n * 1440;
  }

  // Compact forms used by result lists: 10m, 2h, 1d.
  m = value.match(/\b(\d+)\s*(m|h|d)\b/);
  if (m) return Number(m[1]) * (m[2] === "m" ? 1 : m[2] === "h" ? 60 : 1440);

  // English and Polish relative labels.
  m = value.match(/\b(\d+)\s*(?:minutes?|mins?)\s*(?:ago|temu)?\b/);
  if (m) return Number(m[1]);
  m = value.match(/\b(\d+)\s*(?:hours?|hrs?|godzin(?:a|y|ę)?)\s*(?:ago|temu)?\b/);
  if (m) return Number(m[1]) * 60;
  m = value.match(/\b(\d+)\s*(?:days?|dni|dzien|dnia)\s*(?:ago|temu)?\b/);
  if (m) return Number(m[1]) * 1440;
  if (/\b(an hour ago|one hour ago|godzine temu)\b/.test(value)) return 60;
  return null;
}

function ageDecision(row) {
  if (state.timeRange === "all") return "within";
  const age = parseAge(`${row.age || ""} ${row.text || ""}`);
  if (age === null) return "unknown";
  return age > Number(state.timeRange) ? "old" : "within";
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
  // Use only an explicit cargo-like phrase; do not invent a goods value.
  const candidates = lines.filter(line =>
    line.length >= 3 && line.length <= 70 &&
    !EMAIL_RE.test(line) &&
    !/\b\d+(?:[.,]\d+)?\s*(?:t|kg|m|km)\b/i.test(line) &&
    !/\b(?:FR|DE|PL|BE|NL|ES|IT)\s*[- ]?\d{2,5}\b/i.test(line) &&
    !/^(?:contact|email|telephone|phone|company|societe|société|distance|poids|longueur|vehicle|vehicule)\b/i.test(line)
  );
  // If the detail panel does not expose a clear goods field, leave it empty:
  // incomplete records are not deduplicated on a guessed cargo description.
  return candidates.find(line => /(?:palette|palettes|carton|cartons|aliment|food|bois|metal|métal|acier|papier|lait|milk|produit|marchandise|machines?|textile|meuble|meubles|vrac|bulk|refriger|frigo)/i.test(line)) || "";
}

function extractSpec(text, regex) {
  return clean(text.match(regex)?.[0] || "");
}

function parseOffer(row, detail) {
  const routeA = detail.routes?.[0];
  const routeB = detail.routes?.[1];
  const cargo = detail.cargo || null;
  const params = row.params || "";

  const weight = cargo?.weight || params.match(/\b\d+(?:[.,]\d+)?\s*t\b/i)?.[0] || "";
  const length = cargo?.length || params.match(/\b\d+(?:[.,]\d+)?\s*m\b/i)?.[0] || "";
  const vehicle = cargo?.type || "";
  // The B2P row's fourth column contains the cargo/parameters text.
  // Strip measurable specs and vehicle labels; retain the remaining goods text.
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
    email: normalizeEmail(detail.email),
    company: row.company || "Company not identified",
    loading: routeA?.address || row.route?.[0] || "",
    unloading: routeB?.address || row.route?.[1] || "",
    routeFrom: routeA?.code || "",
    routeTo: routeB?.code || "",
    french: !!detail.french,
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
  const email = normalizeEmail(offer.email);
  if (!email) {
    state.unsuitable++;
    return "unsuitable";
  }
  if (isBlacklisted(email)) {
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

async function processRow(row, runId) {
  const identity = row.identity || row.key;
  if (state.seen.has(identity) || runId !== state.runId) return "already_seen";

  state.detectedKeys.add(identity);
  state.detected = state.detectedKeys.size;

  const age = ageDecision(row);
  if (age === "old") {
    state.seen.add(identity);
    state.timeBoundaryReached = true;
    updateStats();
    return "time_boundary";
  }
  if (age === "unknown") {
    state.seen.add(identity);
    state.unknownAgeSkipped++;
    state.unsuitable++;
    updateStats();
    return "unknown_age";
  }

  const detail = await pageAction("open", {
    key: row.key,
    identity,
    occurrence: row.occurrence || 0
  });

  // A Clear/New Search click invalidates any in-flight offer operation.
  if (runId !== state.runId || !state.running) return "cancelled";

  if (!detail?.success || detail.identity !== identity) {
    const attempts = (state.retryCounts.get(identity) || 0) + 1;
    state.retryCounts.set(identity, attempts);
    state.openFailed++;
    updateStats();

    if (attempts < 3) {
      setStatus(`Could not open this offer (attempt ${attempts}/3). Retrying the same offer before moving on…`);
      await sleep(350);
      return "retry";
    }

    state.seen.add(identity);
    state.unsuitable++;
    setStatus(
      `Offer not verified after 3 attempts: ${detail?.reason || "unknown reason"}. ` +
      `Opened & checked: ${state.scanned} · open failures: ${state.openFailed}.`
    );
    return "open_failed";
  }

  state.seen.add(identity);
  state.retryCounts.delete(identity);
  state.scanned++;
  const offer = parseOffer(row, detail);
  const outcome = addOffer(offer);
  if (outcome === "matched") renderOffers();
  else updateStats();

  if (outcome === "duplicate") {
    setStatus(`Duplicate confirmed after opening: ${offer.email} · ${offer.loading} → ${offer.unloading}`);
  }
  return outcome;
}

async function scanLoop(runId) {
  while (state.running && runId === state.runId) {
    if (state.offers.size >= state.target) {
      state.running = false;
      setStatus(`Target reached: ${state.offers.size} unique matching offers. Opened & checked: ${state.scanned}.`);
      break;
    }

    try {
      const snapshot = await pageAction("snapshot");
      if (runId !== state.runId || !state.running) break;
      if (!snapshot) {
        await sleep(800);
        continue;
      }
      if (!snapshot.rowCount) {
        setStatus("Waiting for B2P results. Keep the saved-search results list open.");
        await sleep(400);
        continue;
      }

      const topSignature = `${snapshot.firstId}|${snapshot.lastId}`;
      const atTop = snapshot.scrollTop < 80;

      // A new saved search normally resets B2P's virtual list to the top.
      // Keep results across filters, but reopen the time-window scan for the new list.
      if (atTop) {
        if (!state.filterTopSignature) {
          state.filterTopSignature = topSignature;
        } else if (topSignature !== state.filterTopSignature) {
          state.filterTopSignature = topSignature;
          state.timeBoundaryReached = false;
          state.waitingAtEnd = false;
          setStatus(`New B2P filter detected. Continuing the same ${state.timeRange === "all" ? "unlimited" : state.timeRange + " minute"} time window; keeping previous unique offers.`);
        }
      }

      for (const item of snapshot.offers) {
        if (item.identity) state.detectedKeys.add(item.identity);
      }
      state.detected = state.detectedKeys.size;

      // Once the first older-than-window row is reached, do not scroll into
      // older results. Wait for the user to switch the B2P saved search.
      if (state.timeBoundaryReached || state.waitingAtEnd) {
        setStatus(
          `${state.offers.size}/${state.target} unique offers · Opened & checked: ${state.scanned} · ` +
          `Duplicates: ${state.duplicates} · Blacklist: ${state.blacklisted} · ` +
          `Detected: ${state.detected}. Time window exhausted; switch B2P filter to continue.`
        );
        await sleep(350);
        continue;
      }

      const candidate = snapshot.offers.find(item => item.identity && !state.seen.has(item.identity));
      if (candidate) {
        const result = await processRow(candidate, runId);
        if (runId !== state.runId || !state.running) break;

        if (result === "time_boundary") {
          setStatus(
            `Time window reached. ${state.offers.size}/${state.target} unique offers found · ` +
            `Opened & checked: ${state.scanned} · Duplicates: ${state.duplicates} · ` +
            `Blacklist: ${state.blacklisted}. Switch B2P filter to continue; older offers will not be opened.`
          );
        } else {
          setStatus(
            `Searching: ${state.offers.size}/${state.target} unique offers · ` +
            `Opened & checked: ${state.scanned} · detected: ${state.detected} · ` +
            `duplicates: ${state.duplicates} · blacklist: ${state.blacklisted} · ` +
            `unknown publication time: ${state.unknownAgeSkipped}`
          );
        }
        // One offer at a time. Take a fresh B2P DOM snapshot before the next.
        continue;
      }

      const scrolled = await pageAction("scroll");
      if (runId !== state.runId || !state.running) break;
      if (scrolled?.reason === "offer_scroller_not_found") {
        setStatus("Could not locate B2P's virtual offer-list scroller. No page-level scrolling will be used.");
        await sleep(1000);
        continue;
      }

      if (scrolled && scrolled.atBottom && scrolled.after === scrolled.before) {
        state.waitingAtEnd = true;
        setStatus(
          `Current B2P filter exhausted: ${state.offers.size}/${state.target} unique offers · ` +
          `Opened & checked: ${state.scanned} · Duplicates: ${state.duplicates} · ` +
          `Blacklist: ${state.blacklisted}. Switch saved search to continue within the same time window.`
        );
      } else {
        await sleep(250);
      }
    } catch (error) {
      if (runId !== state.runId) break;
      setStatus(`Scanner paused: ${error.message}`);
      await sleep(1200);
    }
  }

  if (runId === state.runId) {
    $("analyzeBtn").disabled = false;
    $("analyzeBtn").textContent = "Start analysis";
    updateStats();
  }
}

async function startStop() {
  if (state.running) {
    state.running = false;
    state.runId++;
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
      setStatus(`Target already reached: ${state.offers.size} unique offers. Use Clear / New Search to start over.`);
      return;
    }

    state.running = true;
    state.runId++;
    const runId = state.runId;
    $("analyzeBtn").textContent = "Stop analysis";
    setStatus(`Searching for ${state.target} unique offers published within ${state.timeRange === "all" ? "any time" : "the last " + state.timeRange + " minutes"}.`);
    scanLoop(runId);
  } catch (error) {
    setStatus(error.message);
  }
}

function resetSearchState() {
  if (state.outreachSending) {
    $("outreachStatus").textContent = "Outlook is sending the approved batch. Search results cannot be cleared until the batch finishes.";
    return;
  }
  state.running = false;
  state.runId++;
  state.detected = 0;
  state.detectedKeys.clear();
  state.scanned = 0;
  state.openFailed = 0;
  state.ageSkipped = 0;
  state.unknownAgeSkipped = 0;
  state.duplicates = 0;
  state.blacklisted = 0;
  state.unsuitable = 0;
  state.offers.clear();
  state.seen.clear();
  state.selected.clear();
  state.duplicateKeys.clear();
  state.retryCounts.clear();
  state.lastFilterMarker = "";
  state.filterTopSignature = "";
  state.waitingAtEnd = false;
  state.timeBoundaryReached = false;
  $("analyzeBtn").disabled = false;
  $("analyzeBtn").textContent = "Start analysis";
  $("outreachStatus").textContent = "";
  renderOffers();
  updateStats();
  setStatus("Previous search cleared. Choose the time window and target, then start a new search.");
}

const clearSearchBtn = document.createElement("button");
clearSearchBtn.id = "clearSearchBtn";
clearSearchBtn.type = "button";
clearSearchBtn.className = $("analyzeBtn").className;
clearSearchBtn.textContent = "Clear Results";
clearSearchBtn.style.marginLeft = "8px";
$("analyzeBtn").insertAdjacentElement("afterend", clearSearchBtn);
clearSearchBtn.style.width = "100%";
clearSearchBtn.style.margin = "8px 0 0";
clearSearchBtn.style.background = "#343d4c";
clearSearchBtn.style.color = "#e7edf5";
const blacklistInput = $("blacklistInput");
blacklistInput.type = "text";
blacklistInput.placeholder = "Email or @company.com";
clearSearchBtn.addEventListener("click", resetSearchState);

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
  const entry = normalizeBlacklistEntry($("blacklistInput").value);
  if (!entry) {
    $("blacklistInput").focus();
    setStatus("Enter a valid email address or a domain in the form @company.com.");
    return;
  }
  state.blacklist.add(entry);
  $("blacklistInput").value = "";
  await saveBlacklist();
  renderBlacklist();
  for (const [id, offer] of state.offers) {
    if (isBlacklisted(offer.email)) state.selected.delete(id);
  }
  renderOffers();
  setStatus(entry.startsWith("@") ? `Domain blocked: ${entry}` : `Contact blocked: ${entry}`);
});
$("blacklistInput").addEventListener("keydown", event => {
  if (event.key === "Enter") $("addBlacklistBtn").click();
});
function outreachFingerprint(offer) {
  const email = normalizeEmail(offer.email);
  const goods = norm(offer.goods);
  const fallback = `offer:${norm(offer.id)}`;
  return JSON.stringify([email, norm(offer.loading), norm(offer.unloading), goods || fallback]);
}

function isRecentOutreachRecord(record, now = Date.now()) {
  if (!record || !Number.isFinite(Number(record.at))) return false;
  return now - Number(record.at) < 60 * 60 * 1000 &&
    ["sending", "sent", "uncertain"].includes(String(record.status || "").toLowerCase());
}

function routeLabel(code, address) {
  const raw = clean(code);
  const match = raw.match(/^([A-Z]{2})\s*[- ]?\s*(.+)$/i);
  if (match) {
    const postcode = clean(match[2]).replace(/\s+/g, "");
    return `${match[1].toUpperCase()} ${postcode}`;
  }
  const addressText = clean(address);
  const withCountry = addressText.match(/\b([A-Z]{2})\s*[- ]?\s*(\d{3,6}(?:\s?[A-Z]{0,2})?)\b/i);
  if (withCountry) return `${withCountry[1].toUpperCase()} ${withCountry[2].replace(/\s+/g, "")}`;
  const postcode = addressText.match(/^\s*(\d{3,6}(?:[- ]\d{2,4})?)\s*[, ]/);
  return postcode ? postcode[1].replace(/\s+/g, "") : addressText;
}

function formatMetric(value, unit) {
  const text = clean(value);
  const match = text.match(/(\d+(?:[.,]\d+)?)/);
  if (!match) return "";
  const number = Number(match[1].replace(",", "."));
  if (!Number.isFinite(number)) return "";
  const formatted = Number.isInteger(number) ? String(number) : String(number).replace(/0+$/, "").replace(/\.$/, "");
  return `${formatted} ${unit}`;
}

function createOutreachMessage(offer) {
  const from = routeLabel(offer.routeFrom, offer.loading);
  const to = routeLabel(offer.routeTo, offer.unloading);
  const route = from && to ? `${from} → ${to}` : `${clean(offer.loading)} → ${clean(offer.unloading)}`;
  const specs = [formatMetric(offer.weight, "t"), formatMetric(offer.length, "m")].filter(Boolean);
  const specSentence = specs.length
    ? `The load is approximately ${specs.join(" and ")}.`
    : "";

  const lines = [
    "Hello,",
    "",
    "I have a truck available near your loading area.",
    specSentence,
    "",
    "Please let me know if the load is still available and share your target rate.",
    "",
    "Kind regards,"
  ].filter((line, index, all) => line !== "" || (index > 0 && all[index - 1] !== ""));

  return {
    subject: `Transport offer | ${route}`,
    body: lines.join("\r\n").replace(/\r?\n+$/g, "")
  };
}

async function sendSelectedOffers() {
  if (state.outreachSending) return;
  const selectedOffers = [...state.selected]
    .map(id => state.offers.get(id))
    .filter(Boolean);

  if (!selectedOffers.length) {
    $("outreachStatus").textContent = "Select at least one offer before sending.";
    return;
  }
  if (selectedOffers.length > 50) {
    $("outreachStatus").textContent = "One batch can contain up to 50 emails. Reduce the selection and try again.";
    return;
  }

  const stored = await chrome.storage.local.get("lingoOutreachHistory");
  const history = stored.lingoOutreachHistory && typeof stored.lingoOutreachHistory === "object"
    ? stored.lingoOutreachHistory : {};
  const now = Date.now();
  const batchFingerprints = new Set();
  const exactDuplicates = new Set();
  const batch = [];
  const skipped = { invalid: 0, blacklisted: 0, recent: 0, duplicate: 0, incomplete: 0 };

  for (const offer of selectedOffers) {
    const email = normalizeEmail(offer.email);
    if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)) {
      skipped.invalid++;
      continue;
    }
    if (isBlacklisted(email)) {
      skipped.blacklisted++;
      continue;
    }
    if (!offer.loading || !offer.unloading) {
      skipped.incomplete++;
      continue;
    }

    const exactKey = duplicateKey(offer);
    if (exactKey && exactDuplicates.has(exactKey)) {
      skipped.duplicate++;
      continue;
    }
    if (exactKey) exactDuplicates.add(exactKey);

    const fingerprint = outreachFingerprint(offer);
    if (batchFingerprints.has(fingerprint)) {
      skipped.duplicate++;
      continue;
    }
    batchFingerprints.add(fingerprint);

    if (isRecentOutreachRecord(history[fingerprint], now)) {
      skipped.recent++;
      continue;
    }

    const message = createOutreachMessage(offer);
    batch.push({
      id: String(offer.id),
      email,
      company: offer.company,
      loading: offer.loading,
      unloading: offer.unloading,
      goods: offer.goods,
      weight: offer.weight,
      length: offer.length,
      vehicle: offer.vehicle,
      routeFrom: offer.routeFrom || "",
      routeTo: offer.routeTo || "",
      fingerprint,
      subject: message.subject,
      body: message.body
    });
  }

  const skippedCount = Object.values(skipped).reduce((sum, value) => sum + value, 0);
  const skippedText = skippedCount
    ? ` Excluded before sending: ${skippedCount} (invalid ${skipped.invalid}, blacklisted ${skipped.blacklisted}, recent ${skipped.recent}, duplicates ${skipped.duplicate}, incomplete ${skipped.incomplete}).`
    : "";

  if (!batch.length) {
    $("outreachStatus").textContent = `No eligible offers to send.${skippedText}`;
    return;
  }

  state.outreachSending = true;
  stopOutreachBtn.dataset.requested = "false";
  renderOffers();
  updateStats();
  $("outreachStatus").textContent = `Starting ${batch.length} individual email${batch.length === 1 ? "" : "s"}. Opening Outlook Web in a separate tab…${skippedText}`;

  try {
    const response = await chrome.runtime.sendMessage({ type: "LINGO_OUTLOOK_SEND_BATCH", offers: batch });
    const results = Array.isArray(response?.results) ? response.results : [];
    for (const result of results) {
      if (result.status === "sent" || result.status === "uncertain") {
        state.selected.delete(String(result.offerId));
      }
    }

    const sent = Number(response?.sent || results.filter(item => item.status === "sent").length);
    const uncertain = Number(response?.uncertain || results.filter(item => item.status === "uncertain").length);
    if (response?.ok) {
      $("outreachStatus").textContent = `Completed. Outlook confirmed ${sent} of ${batch.length} emails.${skippedText}`;
    } else if (response?.cancelled) {
      $("outreachStatus").textContent = `Batch stopped. ${sent} email(s) were confirmed. Check Sent Items for any email that was in progress when you stopped.${skippedText}`;
    } else if (uncertain) {
      $("outreachStatus").textContent = `STOPPED: ${sent} emails confirmed; one result is uncertain. Do not retry that offer until you check Outlook Sent Items. ${response?.error || ""}${skippedText}`;
    } else if (response?.error) {
      $("outreachStatus").textContent = `${response.error}${skippedText}`;
    } else {
      $("outreachStatus").textContent = `Outlook stopped the batch after ${sent} confirmed email(s). Check the separate Outlook tab before retrying.${skippedText}`;
    }
  } catch (error) {
    $("outreachStatus").textContent = `Connection to the Outlook sender was interrupted. Check Outlook Sent Items before retrying. ${error?.message || ""}`;
  } finally {
    const activeBatch = await chrome.storage.local.get("lingoOutreachActiveBatch");
    state.outreachSending = !!activeBatch.lingoOutreachActiveBatch;
    stopOutreachBtn.dataset.requested = "false";
    renderOffers();
    updateStats();
  }
}
$("prepareBtn").addEventListener("click", sendSelectedOffers);

stopOutreachBtn.addEventListener("click", async () => {
  if (!state.outreachSending || stopOutreachBtn.disabled) return;
  stopOutreachBtn.dataset.requested = "true";
  stopOutreachBtn.textContent = "STOP REQUESTED…";
  stopOutreachBtn.disabled = true;
  $("outreachStatus").textContent = "Stop requested. LINGO will finish only an email that has already been submitted to Outlook, then stop the rest of the batch.";
  try {
    const response = await chrome.runtime.sendMessage({ type: "LINGO_OUTLOOK_CANCEL_BATCH" });
    if (response?.message) $("outreachStatus").textContent = response.message;
    if (!response?.ok) {
      stopOutreachBtn.dataset.requested = "false";
      stopOutreachBtn.disabled = false;
      stopOutreachBtn.textContent = "STOP BATCH";
    }
  } catch (error) {
    stopOutreachBtn.dataset.requested = "false";
    stopOutreachBtn.disabled = false;
    stopOutreachBtn.textContent = "STOP BATCH";
    updateStats();
    $("outreachStatus").textContent = `Could not contact the sender. Refresh the extension panel and check Outlook Sent Items. ${error?.message || ""}`;
  }
});

chrome.runtime.onMessage.addListener(message => {
  if (message?.type === "LINGO_OUTREACH_STAGE_UPDATE") {
    const index = Number(message.index || 0);
    const total = Number(message.total || 0);
    const progress = index && total ? ` (${index}/${total})` : "";
    const email = message.email ? ` — ${message.email}` : "";
    const detail = message.detail || message.stage || "Outlook is working…";
    $("outreachStatus").textContent = `${detail}${progress}${email}`;
    if (message.stage === "stopping") {
      state.outreachSending = true;
      stopOutreachBtn.dataset.requested = "true";
      stopOutreachBtn.textContent = "STOP REQUESTED…";
      updateStats();
    }
    if (message.stage === "interrupted") {
      state.outreachSending = false;
      stopOutreachBtn.dataset.requested = "false";
      updateStats();
    }
    return;
  }

  if (message?.type !== "LINGO_OUTREACH_PROGRESS_UPDATE") return;
  if (message.status === "sending") {
    $("outreachStatus").textContent = `Sending ${message.index}/${message.total}: ${message.email}.`;
  } else if (message.status === "sent") {
    $("outreachStatus").textContent = `Outlook confirmed ${message.index}/${message.total}: ${message.email}.`;
  } else if (message.status === "uncertain") {
    $("outreachStatus").textContent = `Uncertain result for ${message.email}. Sending has stopped. Check Sent Items; do not retry yet.`;
  } else if (message.status === "failed_before_send") {
    $("outreachStatus").textContent = `Stopped before sending to ${message.email}: ${message.reason || "Outlook could not prepare the message."}`;
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes.lingoOutreachActiveBatch) return;
  state.outreachSending = !!changes.lingoOutreachActiveBatch.newValue;
  if (!state.outreachSending) {
    stopOutreachBtn.dataset.requested = "false";
    stopOutreachBtn.textContent = "STOP BATCH";
    chrome.storage.local.get("lingoOutreachLastStatus").then(data => {
      const last = data.lingoOutreachLastStatus;
      if (["interrupted", "error", "stopped", "uncertain", "cancelled"].includes(last?.status)) {
        $("outreachStatus").textContent = `${last.error || "The previous Outlook batch stopped."} Check Sent Items before retrying.`;
      }
    }).catch(() => {});
  }
  updateStats();
});

(async () => {
  await loadBlacklist();
  let outreachState = await chrome.storage.local.get(["lingoOutreachActiveBatch", "lingoOutreachLastStatus"]);
  if (outreachState.lingoOutreachActiveBatch) {
    const active = outreachState.lingoOutreachActiveBatch;
    const lastActivity = Number(active.lastActivityAt || active.startedAt || 0);
    const stale = Date.now() - lastActivity > 4 * 60 * 1000;
    if (stale) {
      $("outreachStatus").textContent = "Recovering a non-responsive previous batch. Check Sent Items before retrying its current offer.";
      try { await chrome.runtime.sendMessage({ type: "LINGO_OUTLOOK_CANCEL_BATCH" }); } catch (error) { /* The background worker may already have stopped. */ }
      outreachState = await chrome.storage.local.get(["lingoOutreachActiveBatch", "lingoOutreachLastStatus"]);
    }
  }

  if (outreachState.lingoOutreachActiveBatch) {
    state.outreachSending = true;
    const active = outreachState.lingoOutreachActiveBatch;
    $("outreachStatus").textContent = `Outlook batch running: ${active.total} email(s). Current stage: ${active.stage || "starting"}. Use STOP BATCH if it does not progress.`;
  } else if (outreachState.lingoOutreachLastStatus?.status === "completed") {
    $("outreachStatus").textContent = `Last batch completed: ${outreachState.lingoOutreachLastStatus.sent} email(s) confirmed by Outlook. Select new offers to start another batch.`;
  } else if (["interrupted", "error", "stopped", "uncertain", "cancelled"].includes(outreachState.lingoOutreachLastStatus?.status)) {
    $("outreachStatus").textContent = `${outreachState.lingoOutreachLastStatus.error || "The previous Outlook batch stopped."} Check Sent Items before retrying.`;
  }

  const outreachCard = $("prepareBtn").closest(".card");
  const outreachDescription = outreachCard?.querySelector(".description");
  const outreachTag = outreachCard?.querySelector(".tag");
  if (outreachDescription) outreachDescription.textContent = "Each selected, eligible offer gets one separate business email. Review recipients, then click SEND SELECTED once. Sending runs in a separate Outlook Web tab; use STOP BATCH to stop the queue.";
  if (outreachTag) outreachTag.textContent = "OUTLOOK WEB";
  renderOffers();
  updateStats();
})();
