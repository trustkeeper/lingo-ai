
const $ = id => document.getElementById(id);

const analyzeBtn = $("analyzeBtn");
const analysisStatus = $("analysisStatus");
const scannedCount = $("scannedCount");
const duplicateCount = $("duplicateCount");
const blacklistCount = $("blacklistCount");
const matchedCount = $("matchedCount");
const offersList = $("offersList");
const selectedCount = $("selectedCount");
const selectAllBtn = $("selectAllBtn");
const clearSelectionBtn = $("clearSelectionBtn");
const prepareBtn = $("prepareBtn");

let running = false;
let busy = false;
let tabId = null;

const state = {
  scanned: 0,
  duplicates: 0,
  blacklisted: 0,
  contacted: 0,
  unsuitable: 0,
  offers: new Map(),
  seen: new Set(),
  blacklist: new Set(),
  selected: new Set(),
  fingerprint: new Set(),
  target: 30,
  timeRange: 30,
  filterSignature: "",
  lastActivity: Date.now()
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function status(text) {
  analysisStatus.textContent = text;
}

function normalize(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function updateCounters() {
  scannedCount.textContent = state.scanned;
  duplicateCount.textContent = state.duplicates;
  blacklistCount.textContent = state.blacklisted;
  matchedCount.textContent = state.offers.size;

  selectedCount.textContent = `${state.selected.size} selected`;

  selectAllBtn.disabled = state.offers.size === 0;
  clearSelectionBtn.disabled = state.selected.size === 0;
  prepareBtn.disabled = state.selected.size === 0;
}

function render() {
  offersList.replaceChildren();

  if (!state.offers.size) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.innerHTML = `
      <div class="empty-icon">⌕</div>
      <strong>No suitable offers found yet</strong>
      <p>LINGO is searching for unique freight opportunities.</p>
    `;
    offersList.appendChild(empty);
    updateCounters();
    return;
  }

  for (const offer of state.offers.values()) {
    const card = document.createElement("div");
    card.className = "offer-item";

    const heading = document.createElement("div");
    heading.className = "offer-route";
    heading.textContent = offer.email || "Email not found";

    const meta = document.createElement("div");
    meta.className = "offer-meta";

    const details = [
      offer.company,
      offer.distance,
      offer.weight,
      offer.length,
      offer.vehicle
    ].filter(Boolean);

    meta.textContent = details.join(" · ");

    const controls = document.createElement("div");
    controls.style.cssText =
      "display:flex;gap:14px;align-items:center;margin-top:12px;flex-wrap:wrap";

    const selectLabel = document.createElement("label");
    selectLabel.style.cssText =
      "display:flex;align-items:center;gap:6px;cursor:pointer";

    const select = document.createElement("input");
    select.type = "checkbox";
    select.checked = state.selected.has(offer.id);

    select.addEventListener("change", () => {
      if (select.checked) state.selected.add(offer.id);
      else state.selected.delete(offer.id);
      updateCounters();
    });

    selectLabel.append(select, document.createTextNode("Include"));

    const blockLabel = document.createElement("label");
    blockLabel.style.cssText =
      "display:flex;align-items:center;gap:6px;cursor:pointer";

    const block = document.createElement("input");
    block.type = "checkbox";
    block.checked = state.blacklist.has(normalize(offer.email));

    block.addEventListener("change", () => {
      const email = normalize(offer.email);
      if (!email) return;

      if (block.checked) {
        state.blacklist.add(email);
        state.selected.delete(offer.id);
        chrome.storage.local.set({
          lingoSpamExBlacklist: [...state.blacklist]
        });
      } else {
        state.blacklist.delete(email);
        chrome.storage.local.set({
          lingoSpamExBlacklist: [...state.blacklist]
        });
      }

      render();
    });

    blockLabel.append(block, document.createTextNode("Blacklist"));

    controls.append(selectLabel, blockLabel);
    card.append(heading, meta, controls);
    offersList.appendChild(card);
  }

  updateCounters();
}

async function getActiveB2PTab() {
  const tabs = await chrome.tabs.query({
    active: true,
    currentWindow: true
  });

  const tab = tabs[0];

  if (!tab?.id || !tab.url?.startsWith("https://app.b2pweb.com/")) {
    throw new Error("Open your B2P search results page first.");
  }

  return tab;
}

async function pageAction(action, data = {}) {
  const result = await chrome.scripting.executeScript({
    target: { tabId },
    args: [action, data],
    func: async (action, data) => {
      const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

      const visible = element => {
        if (!element || !element.isConnected) return false;
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return rect.width > 0 &&
          rect.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          Number(style.opacity) !== 0;
      };

      const clean = value =>
        String(value || "").replace(/\s+/g, " ").trim();

      const selectors = [
        ".virtual-items .b2p-table-lin-sep",
        ".ba-search-offerList-showDetail"
      ];

      const getRows = () => {
        for (const selector of selectors) {
          const rows = [...document.querySelectorAll(selector)].filter(visible);
          if (rows.length) return rows;
        }
        return [];
      };

      const getId = row => {
        const link = row.querySelector('a[href*="/offer/"]');
        const url = link?.getAttribute("href") || "";
        const match = url.match(/\/offer\/([^/?#]+)/);
        if (match) return match[1];

        const text = clean(row.innerText);
        const textMatch = text.match(/\b20\d{12,14}\b/);
        return textMatch?.[0] || "";
      };

      const findScrollContainer = element => {
        let node = element;
        while (node && node !== document.body) {
          const style = getComputedStyle(node);
          if (
            /(auto|scroll)/.test(style.overflowY) &&
            node.scrollHeight > node.clientHeight + 20
          ) return node;
          node = node.parentElement;
        }
        return document.scrollingElement || document.documentElement;
      };

      if (action === "snapshot") {
        const rows = getRows();
        const offers = rows.map(row => ({
          id: getId(row),
          text: clean(row.innerText).slice(0, 1800)
        })).filter(x => x.id);

        const container = rows.length
          ? findScrollContainer(rows[0])
          : document.scrollingElement;

        return {
          offers,
          total: rows.length,
          scrollTop: container?.scrollTop || 0,
          scrollHeight: container?.scrollHeight || 0,
          clientHeight: container?.clientHeight || 0,
          page: location.href,
          title: document.title
        };
      }

      if (action === "open") {
        const rows = getRows();
        const row = rows.find(item => getId(item) === data.id);

        if (!row) return { success: false, reason: "row_missing" };

        row.scrollIntoView({ block: "center", behavior: "instant" });

        const beforeUrl = location.pathname;
        row.click();

        const started = Date.now();

        while (Date.now() - started < 7500) {
          await sleep(180);

          const currentId =
            location.pathname.match(/\/offer\/([^/]+)/)?.[1] || "";

          const panel = document.querySelector(
            ".b2p-padding.h-full.shrink-0.pt-2.md\\:pt-5.w-80"
          );

          const panelText = clean(panel?.innerText);
          const emailMatches = panelText.match(
            /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g
          ) || [];

          if (
            panelText &&
            emailMatches.length &&
            (currentId === data.id || location.pathname !== beforeUrl)
          ) {
            return {
              success: true,
              id: currentId || data.id,
              panelText,
              email: [...new Set(emailMatches)][0],
              url: location.href
            };
          }
        }

        // Fallback: inspect the visible right-hand panel.
        const panel = document.querySelector(
          ".b2p-padding.h-full.shrink-0.pt-2.md\\:pt-5.w-80"
        );

        const panelText = clean(panel?.innerText);
        const email = panelText.match(
          /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/
        )?.[0] || "";

        return {
          success: !!email,
          id: location.pathname.match(/\/offer\/([^/]+)/)?.[1] || data.id,
          panelText,
          email,
          url: location.href
        };
      }

      if (action === "scroll") {
        const rows = getRows();
        const container = rows.length
          ? findScrollContainer(rows[0])
          : document.scrollingElement;

        const before = container.scrollTop;
        const step = Math.max(300, Math.floor(container.clientHeight * 0.8));

        container.scrollTop = Math.min(
          container.scrollTop + step,
          container.scrollHeight
        );

        await sleep(650);

        return {
          before,
          after: container.scrollTop,
          height: container.scrollHeight,
          client: container.clientHeight,
          atBottom:
            container.scrollTop + container.clientHeight >=
            container.scrollHeight - 8
        };
      }

      return null;
    }
  });

  return result?.[0]?.result;
}

function parseAge(text) {
  const value = normalize(text);

  let match = value.match(/il y a\s*(\d+)\s*(min|minute|minutes|h|heure|heures|jour|jours)/);

  if (match) {
    const n = Number(match[1]);
    if (/min|minute/.test(match[2])) return n;
    if (/h|heure/.test(match[2])) return n * 60;
    return n * 1440;
  }

  match = value.match(/(\d+)\s*(min|minutes|h|heures)\s*ago/);
  if (match) {
    const n = Number(match[1]);
    return /min/.test(match[2]) ? n : n * 60;
  }

  return null;
}

function parseOffer(row, detail) {
  const text = row.text || "";
  const panel = detail.panelText || "";
  const email = normalize(detail.email);

  const companyMatch = panel.match(
    /(?:^|\s)([A-Z][A-Z0-9 &.'-]{2,}(?:COMPIEGNE|ORLEANS|AMIENS|DAX|ALSACE|ESSONNE|VAL D'OISE|HERBERT|TOULOUSE|FRANCE)?)(?=\s+[A-Z][a-z])/ 
  );

  const company =
    companyMatch?.[1]?.trim() ||
    panel.split(/\s+/).slice(0, 4).join(" ");

  const distance = text.match(/\b\d{2,4}\s*km\b/i)?.[0] || "";
  const weight = text.match(/\b\d+(?:[.,]\d+)?\s*T\b/i)?.[0] || "";
  const length = text.match(/\b\d+(?:[.,]\d+)?\s*m\b/i)?.[0] || "";

  const vehicleMatch = text.match(
    /\b(Tautliner|Taut|Tous|Fourg|Fourgon|Frigo|Reefer|Flatbed|Mega|Benne|Tanker|Container|Van)\b/i
  );

  const routeParts = text.match(
    /\b\d{2,3},\s*[A-ZÀ-Ü][A-ZÀ-Ü -]{2,}/g
  ) || [];

  const destination = routeParts.length
    ? normalize(routeParts[routeParts.length - 1])
    : "";

  const age = parseAge(text);

  return {
    id: row.id,
    email,
    company: company || "Company not identified",
    distance,
    weight,
    length,
    vehicle: vehicleMatch?.[0] || "",
    destination,
    age,
    raw: text,
    panel
  };
}

function isTooOld(offer) {
  if (state.timeRange === "all") return false;
  if (offer.age === null) return false;
  return offer.age > Number(state.timeRange);
}

function duplicateKey(offer) {
  return [
    offer.email,
    offer.destination,
    offer.weight,
    offer.length,
    offer.vehicle
  ].map(normalize).join("|");
}

function isLikelySameOrder(offer) {
  const key = duplicateKey(offer);
  if (!offer.email || !offer.destination) return false;

  for (const existing of state.offers.values()) {
    if (
      existing.email === offer.email &&
      existing.destination === offer.destination &&
      existing.age !== null &&
      offer.age !== null &&
      Math.abs(existing.age - offer.age) <= 1
    ) {
      return true;
    }
  }

  return state.fingerprint.has(key);
}

async function loadBlacklist() {
  const stored = await chrome.storage.local.get("lingoSpamExBlacklist");
  state.blacklist = new Set(
    (stored.lingoSpamExBlacklist || []).map(normalize)
  );
}

function addOffer(offer) {
  if (!offer.email) {
    state.unsuitable++;
    return false;
  }

  if (state.blacklist.has(offer.email)) {
    state.blacklisted++;
    return false;
  }

  if (isLikelySameOrder(offer)) {
    state.duplicates++;
    return false;
  }

  const key = duplicateKey(offer);
  state.fingerprint.add(key);
  state.offers.set(offer.id, offer);

  // Automatically include all new matched offers.
  state.selected.add(offer.id);

  return true;
}

async function processRow(row) {
  if (state.seen.has(row.id)) return;

  state.seen.add(row.id);
  state.scanned++;

  if (isTooOld({ age: parseAge(row.text) })) {
    state.unsuitable++;
    updateCounters();
    return;
  }

  const result = await pageAction("open", { id: row.id });

  if (!result?.success || result.id !== row.id) {
    state.unsuitable++;
    updateCounters();
    return;
  }

  const offer = parseOffer(row, result);

  if (addOffer(offer)) {
    render();
  } else {
    updateCounters();
  }
}

async function scanLoop() {
  while (running) {
    if (state.offers.size >= state.target) {
      running = false;
      status(`Target reached: ${state.offers.size} suitable offers found.`);
      break;
    }

    try {
      const snapshot = await pageAction("snapshot");

      if (!snapshot) {
        await sleep(1500);
        continue;
      }

      const signature = snapshot.page;
      if (signature !== state.filterSignature) {
        state.filterSignature = signature;
      }

      const candidates = snapshot.offers.filter(
        offer => !state.seen.has(offer.id)
      );

      if (candidates.length) {
        for (const row of candidates) {
          if (!running || state.offers.size >= state.target) break;
          await processRow(row);
          status(
            `Searching: ${state.offers.size}/${state.target} suitable offers. ` +
            `Reviewed: ${state.scanned}.`
          );
        }
        state.lastActivity = Date.now();
        continue;
      }

      const scroll = await pageAction("scroll");

      if (
        scroll &&
        scroll.after === scroll.before &&
        scroll.atBottom
      ) {
        status(
          `Reached the end of current results. ` +
          `${state.offers.size}/${state.target} found. Waiting for new offers or a filter change.`
        );
        await sleep(2500);
      } else {
        await sleep(500);
      }
    } catch (error) {
      status(`Scanner paused: ${error.message}`);
      await sleep(2000);
    }
  }

  busy = false;
  analyzeBtn.disabled = false;
  analyzeBtn.textContent = "Start analysis";
  updateCounters();
}

async function start() {
  if (running) {
    running = false;
    status("Stopping scanner...");
    analyzeBtn.textContent = "Stopping...";
    analyzeBtn.disabled = true;
    return;
  }

  try {
    const tab = await getActiveB2PTab();
    tabId = tab.id;

    state.target = Number($("offerLimit").value);
    state.timeRange = $("timeRange").value;

    await loadBlacklist();

    running = true;
    busy = true;

    analyzeBtn.textContent = "Stop analysis";
    status(`Searching for ${state.target} suitable unique offers...`);

    scanLoop();
  } catch (error) {
    status(error.message);
  }
}

analyzeBtn.addEventListener("click", start);

selectAllBtn.addEventListener("click", () => {
  for (const id of state.offers.keys()) state.selected.add(id);
  render();
});

clearSelectionBtn.addEventListener("click", () => {
  state.selected.clear();
  render();
});

prepareBtn.addEventListener("click", () => {
  status(
    `${state.selected.size} offers selected. ` +
    `Individual review and message preparation will be the next stage.`
  );
});

(async () => {
  await loadBlacklist();
  updateCounters();
})();
