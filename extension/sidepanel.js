
const $ = id => document.getElementById(id);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;

const state = {
  running: false,
  tabId: null,
  scanned: 0,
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
      const tidy = value => String(value || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
      const visible = el => {
        if (!el || !el.isConnected) return false;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.display !== "none" && s.visibility !== "hidden" && Number(s.opacity) !== 0;
      };
      // Prefer the real B2P offer row observed in the live DOM.
      // The colleague's generic virtual-list selector remains as a fallback.
      const selectors = [
        "div.ba-search-offerList-showDetail",
        ".virtual-items .b2p-table-lin-sep.grow\\.flex.overflow-hidden",
        ".virtual-items .b2p-table-lin-sep"
      ];
      const rows = () => {
        for (const selector of selectors) {
          const found = [...document.querySelectorAll(selector)].filter(visible);
          if (found.length) return found;
        }
        return [];
      };
      const rowId = row => {
        const href = row.querySelector('a[href*="/offer/"]')?.getAttribute("href") || "";
        const fromHref = href.match(/\/offer\/([^/?#]+)/)?.[1];
        if (fromHref) return fromHref;
        return tidy(row.innerText).match(/\b20\d{12,14}\b/)?.[0] || "";
      };
      const getPanel = () => {
        const exact = document.querySelector(".b2p-padding.h-full.shrink-0.pt-2.md\\:pt-5.w-80");
        if (visible(exact)) return exact;
        const candidates = [...document.querySelectorAll("aside, [role='complementary'], div")]
          .filter(visible)
          .filter(el => el.querySelector("a[href*='mailto:']") || /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(el.innerText || ""));
        return candidates.sort((a, b) => a.innerText.length - b.innerText.length)[0] || null;
      };
      const scrollContainer = row => {
        let node = row;
        while (node && node !== document.body) {
          const style = getComputedStyle(node);
          if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 20) return node;
          node = node.parentElement;
        }
        return document.scrollingElement || document.documentElement;
      };
      if (action === "snapshot") {
        const currentRows = rows();
        const offers = currentRows.map(row => ({ id: rowId(row), text: tidy(row.innerText).slice(0, 2200) })).filter(x => x.id);
        const scroller = currentRows.length ? scrollContainer(currentRows[0]) : document.scrollingElement;
        return {
          offers,
          scrollTop: scroller?.scrollTop || 0,
          scrollHeight: scroller?.scrollHeight || 0,
          clientHeight: scroller?.clientHeight || 0,
          page: location.href,
          firstId: offers[0]?.id || "",
          lastId: offers[offers.length - 1]?.id || ""
        };
      }
      if (action === "open") {
        // Re-find the row by its stable offer ID after scrolling. B2P virtualizes
        // its list and may replace the original DOM node during scrollIntoView.
        let row = rows().find(item => rowId(item) === data.id);
        if (!row) return { success: false, reason: "row_not_visible", id: data.id };

        const scroller = scrollContainer(row);
        row.scrollIntoView({ block: "center", behavior: "instant" });
        await wait(180);

        row = rows().find(item => rowId(item) === data.id);
        if (!row) return { success: false, reason: "row_lost_after_scroll", id: data.id };

        const beforePath = location.pathname;
        const beforeId = beforePath.match(/\/offer\/([^/]+)/)?.[1] || "";
        const beforePanel = tidy(getPanel()?.innerText || "");

        // Same proven click target used by the colleague's sequential scanner.
        const clickTarget = row.children?.[1] || row;
        if (!clickTarget || !visible(clickTarget)) {
          return { success: false, reason: "click_target_missing", id: data.id };
        }
        clickTarget.click();

        // Colleague's tick() polls 56 times at 125 ms. Keep that timing and
        // verify the URL offer ID plus fresh detail-panel contact data.
        for (let attempt = 0; attempt < 56; attempt++) {
          await wait(125);
          const currentId = location.pathname.match(/\/offer\/([^/]+)/)?.[1] || "";
          const panel = getPanel();
          const panelText = tidy(panel?.innerText || "");
          const emailAnchor = panel?.querySelector('a[href^="mailto:"]');
          const anchorEmail = tidy((emailAnchor?.getAttribute("href") || "").replace(/^mailto:/i, "").split(/[?;]/)[0]);
          const emails = [...new Set([
            ...(anchorEmail ? [anchorEmail] : []),
            ...(panelText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [])
          ])];
          const panelChanged = !!panelText && panelText !== beforePanel;

          if (currentId && currentId !== data.id && currentId !== beforeId) {
            return { success: false, reason: "opened_wrong_offer", id: data.id, actualId: currentId };
          }

          if (currentId === data.id && panelText && emails.length) {
            return {
              success: true,
              id: currentId,
              panelText,
              panelLines: (panel?.innerText || "").split(/\r?\n/).map(tidy).filter(Boolean),
              email: emails[0],
              clickMethod: "row.children[1]",
              attempts: attempt + 1
            };
          }

          // Some B2P states update the detail panel before the SPA URL settles.
          // Accept that only when the panel actually changed and contains email.
          if (!currentId && panelChanged && emails.length) {
            return {
              success: true,
              id: data.id,
              panelText,
              panelLines: (panel?.innerText || "").split(/\r?\n/).map(tidy).filter(Boolean),
              email: emails[0],
              clickMethod: "row.children[1]-panel",
              attempts: attempt + 1
            };
          }
        }

        const finalId = location.pathname.match(/\/offer\/([^/]+)/)?.[1] || "";
        const finalPanel = getPanel();
        const finalText = tidy(finalPanel?.innerText || "");
        const finalEmail = finalPanel?.querySelector('a[href^="mailto:"]')?.getAttribute("href") || "";
        return {
          success: false,
          reason: "detail_not_verified_after_56_polls",
          id: data.id,
          actualId: finalId,
          panelChanged: finalText !== beforePanel,
          hasEmail: !!finalEmail,
          scrollTop: scroller?.scrollTop || 0
        };
      }
      if (action === "scroll") {
        const currentRows = rows();
        const scroller = currentRows.length ? scrollContainer(currentRows[0]) : document.scrollingElement;
        if (!scroller) return null;
        const before = scroller.scrollTop;
        const step = Math.max(300, Math.floor(scroller.clientHeight * 0.78));
        scroller.scrollTop = Math.min(before + step, scroller.scrollHeight);
        await wait(650);
        return {
          before,
          after: scroller.scrollTop,
          atBottom: scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8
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
  const lines = detail.panelLines || [];
  const panel = detail.panelText || "";
  const email = norm(detail.email);
  const locations = extractLocations(lines, row.text);
  const loading = locations[0] || "";
  const unloading = locations[1] || "";
  const goods = extractGoods(lines, row.text);

  const companyLine = lines.find(line =>
    /^[A-Z0-9À-Ü&.' -]{3,45}$/.test(line) &&
    !EMAIL_RE.test(line) &&
    !/\b(FR|DE|PL|BE|NL|ES|IT)\s*[- ]?\d{2,5}\b/.test(line)
  );
  const company = companyLine || "Company not identified";
  const combined = `${row.text} ${panel}`;
  const weight = extractSpec(combined, /\b\d+(?:[.,]\d+)?\s*(?:t|tonnes?|kg)\b/i);
  const length = extractSpec(combined, /\b\d+(?:[.,]\d+)?\s*m(?:ètres?)?\b/i);
  const distance = extractSpec(row.text, /\b\d{1,4}\s*km\b/i);
  const vehicleMatch = combined.match(/\b(tautliner|taut|fourgon|fourgonnette|frigo|reefer|flatbed|mega|benne|tanker|container|van|standard trailer|semi-remorque)\b/i);
  const age = parseAge(row.text);

  return {
    id: row.id,
    email,
    company,
    loading,
    unloading,
    goods,
    weight,
    length,
    distance,
    vehicle: vehicleMatch?.[0] || "",
    age
  };
}

function duplicateKey(offer) {
  // All four fields are mandatory. Missing data must never create a false duplicate.
  if (!offer.email || !offer.loading || !offer.unloading || !offer.goods) return "";
  return [offer.email, offer.loading, offer.unloading, offer.goods].map(norm).join("|");
}

function isTooOld(row) {
  if (state.timeRange === "all") return false;
  const age = parseAge(row.text);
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
  state.selected.add(offer.id); // Every new unique match is selected automatically.
  return "matched";
}

async function processRow(row) {
  if (state.seen.has(row.id)) return;
  state.seen.add(row.id);
  state.scanned++;

  if (isTooOld(row)) {
    state.unsuitable++;
    updateStats();
    return;
  }

  const detail = await pageAction("open", { id: row.id });
  if (!detail?.success || detail.id !== row.id) {
    state.unsuitable++;
    updateStats();
    setStatus(`Could not open offer ${row.id}: ${detail?.reason || "unknown reason"}${detail?.actualId ? ` (actual ID: ${detail.actualId})` : ""}.`);
    return;
  }

  const offer = parseOffer(row, detail);
  const outcome = addOffer(offer);
  if (outcome === "matched") renderOffers();
  else updateStats();

  if (outcome === "duplicate") {
    setStatus(`Duplicate skipped: ${offer.email} · ${offer.loading} → ${offer.unloading}`);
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
        await sleep(1200);
        continue;
      }

      // B2P may keep the same SPA URL when the user changes saved searches.
      // Newly visible IDs are added to the same scan session; seen IDs stay excluded.
      const marker = `${snapshot.firstId}|${snapshot.lastId}`;
      if (state.lastFilterMarker && marker !== state.lastFilterMarker && snapshot.scrollTop < 80) {
        state.waitingAtEnd = false;
      }
      state.lastFilterMarker = marker;

      const candidates = snapshot.offers.filter(item => item.id && !state.seen.has(item.id));
      if (candidates.length) {
        for (const row of candidates) {
          if (!state.running || state.offers.size >= state.target) break;
          await processRow(row);
          setStatus(`Searching: ${state.offers.size}/${state.target} unique offers · Reviewed: ${state.scanned}`);
        }
        continue;
      }

      const scrolled = await pageAction("scroll");
      if (scrolled && scrolled.atBottom && scrolled.after === scrolled.before) {
        state.waitingAtEnd = true;
        setStatus(`Current results exhausted: ${state.offers.size}/${state.target} found. Switch your B2P search filter to continue; results will accumulate.`);
        await sleep(1800);
      } else {
        await sleep(450);
      }
    } catch (error) {
      setStatus(`Scanner paused: ${error.message}`);
      await sleep(1800);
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
