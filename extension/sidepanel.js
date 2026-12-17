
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
  attempts: new Map(),
  target: 30,
  timeRange: "30",
  lastFilterMarker: ""
};

function norm(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[.,;:()[\]{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function clean(value) {
  return String(value || "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function setStatus(message) {
  const el = $("analysisStatus");
  if (el) el.textContent = message;
}

function updateStats() {
  if ($("scannedCount")) $("scannedCount").textContent = state.scanned;
  if ($("duplicateCount")) $("duplicateCount").textContent = state.duplicates;
  if ($("blacklistCount")) $("blacklistCount").textContent = state.blacklisted;
  if ($("matchedCount")) $("matchedCount").textContent = state.offers.size;
  if ($("selectedCount")) $("selectedCount").textContent = `${state.selected.size} selected`;
  if ($("selectAllBtn")) $("selectAllBtn").disabled = state.offers.size === 0;
  if ($("clearSelectionBtn")) $("clearSelectionBtn").disabled = state.selected.size === 0;
  if ($("prepareBtn")) $("prepareBtn").disabled = state.selected.size === 0;

  if ($("unsuitableCount")) {
    $("unsuitableCount").textContent = state.unsuitable;
  }
}

function makeElement(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function renderBlacklist() {
  const list = $("blacklistList");
  if (!list) return;

  list.replaceChildren();

  if (!state.blacklist.size) {
    list.appendChild(
      makeElement("div", "blacklist-empty", "No blocked contacts.")
    );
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
  if (!list) return;

  list.replaceChildren();

  if (!state.offers.size) {
    const empty = makeElement("div", "empty-state");
    empty.appendChild(makeElement("div", "empty-icon", "⌕"));
    empty.appendChild(makeElement("strong", "", "No matching offers yet"));
    empty.appendChild(
      makeElement("p", "", "LINGO is looking for unique freight orders.")
    );
    list.appendChild(empty);
    updateStats();
    return;
  }

  for (const offer of state.offers.values()) {
    const card = makeElement("article", "offer-card");

    const top = makeElement("div", "offer-card-top");
    const route = makeElement(
      "div",
      "route-title",
      `${offer.loading || "Loading unavailable"} → ${offer.unloading || "Unloading unavailable"}`
    );
    const company = makeElement(
      "div",
      "company-name",
      offer.company || "Company not identified"
    );

    top.append(route, company);
    card.appendChild(top);

    card.appendChild(
      makeElement("div", "goods-line", offer.goods || "Goods not identified")
    );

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

    includeLabel.append(
      include,
      document.createTextNode(" Include in outreach")
    );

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
  await chrome.storage.local.set({
    lingoSpamExBlacklist: [...state.blacklist]
  });
}

async function loadBlacklist() {
  const stored = await chrome.storage.local.get("lingoSpamExBlacklist");
  state.blacklist = new Set(
    (stored.lingoSpamExBlacklist || []).map(norm).filter(Boolean)
  );
  renderBlacklist();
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

/*
 * Runs inside the already-open B2P tab.
 * Each injected function is self-contained.
 */
async function pageAction(action, data = {}) {
  const injected = await chrome.scripting.executeScript({
    target: { tabId: state.tabId },
    args: [action, data],
    func: async (action, data) => {
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

      const tidy = value =>
        String(value || "")
          .replace(/\u00a0/g, " ")
          .replace(/\s+/g, " ")
          .trim();

      const visible = el => {
        if (!el || !el.isConnected) return false;

        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);

        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          Number(style.opacity) !== 0
        );
      };

      const selectors = [
        ".virtual-items .b2p-table-lin-sep.grow\\.flex.overflow-hidden",
        ".virtual-items .b2p-table-lin-sep",
        ".ba-search-offerList-showDetail"
      ];

      const rows = () => {
        for (const selector of selectors) {
          const found = [...document.querySelectorAll(selector)]
            .filter(visible);

          if (found.length) return found;
        }

        return [];
      };

      const rowId = row => {
        const href =
          row.querySelector('a[href*="/offer/"]')?.getAttribute("href") || "";

        const fromHref = href.match(/\/offer\/([^/?#]+)/)?.[1];
        if (fromHref) return fromHref;

        const attributes = [
          row.getAttribute("data-id"),
          row.getAttribute("data-offer-id"),
          row.getAttribute("data-key"),
          row.id
        ].filter(Boolean);

        for (const value of attributes) {
          const match = String(value).match(/\d{8,}/);
          if (match) return match[0];
        }

        return "";
      };

      const rowKey = row => {
        const id = rowId(row);
        if (id) return `id:${id}`;

        const text = tidy(row.innerText);
        return `row:${text.slice(0, 1000)}`;
      };

      const scrollContainer = row => {
        let node = row || document.querySelector(".virtual-items");

        while (node && node !== document.body) {
          const style = getComputedStyle(node);

          if (
            /(auto|scroll)/.test(style.overflowY) &&
            node.scrollHeight > node.clientHeight + 20
          ) {
            return node;
          }

          node = node.parentElement;
        }

        return document.scrollingElement || document.documentElement;
      };

      const getPanel = () => {
        const exact = document.querySelector(
          ".b2p-padding.h-full.shrink-0.pt-2.md\\:pt-5.w-80"
        );

        if (visible(exact)) return exact;

        const candidates = [
          ...document.querySelectorAll(
            "aside, [role='complementary'], div"
          )
        ]
          .filter(visible)
          .filter(el => {
            const text = el.innerText || "";
            return (
              el.querySelector("a[href^='mailto:']") ||
              /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(text)
            );
          })
          .filter(el => (el.innerText || "").length > 0);

        candidates.sort(
          (a, b) => (a.innerText || "").length - (b.innerText || "").length
        );

        return candidates[0] || null;
      };

      const panelData = panel => {
        const text = tidy(panel?.innerText || "");
        const mailto = [
          ...(panel?.querySelectorAll("a[href^='mailto:']") || [])
        ]
          .map(a => (a.getAttribute("href") || "").replace(/^mailto:/i, "").split("?")[0])
          .filter(Boolean);

        const matches = text.match(
          /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g
        ) || [];

        const emails = [...new Set([...mailto, ...matches])];

        return {
          text,
          emails,
          lines: (panel?.innerText || "")
            .split(/\r?\n/)
            .map(tidy)
            .filter(Boolean)
        };
      };

      if (action === "snapshot") {
        const currentRows = rows();

        const offers = currentRows.map(row => ({
          key: rowKey(row),
          id: rowId(row),
          text: tidy(row.innerText).slice(0, 2500)
        }));

        const scroller = scrollContainer(
          currentRows[0] || document.querySelector(".virtual-items")
        );

        return {
          offers,
          scrollTop: scroller?.scrollTop || 0,
          scrollHeight: scroller?.scrollHeight || 0,
          clientHeight: scroller?.clientHeight || 0,
          page: location.href,
          firstId: offers[0]?.key || "",
          lastId: offers[offers.length - 1]?.key || ""
        };
      }

      if (action === "open") {
        const findRow = () =>
          rows().find(row => rowKey(row) === data.key);

        let row = findRow();

        /*
         * The virtual list may recycle DOM rows.
         * Re-find the requested row instead of clicking a stale element.
         */
        if (!row) {
          const scroller = scrollContainer(
            document.querySelector(".virtual-items")
          );

          for (let i = 0; i < 80 && !row; i++) {
            const before = scroller?.scrollTop || 0;
            const step = Math.max(
              250,
              Math.floor((scroller?.clientHeight || 500) * 0.75)
            );

            if (scroller) {
              scroller.scrollTop = Math.min(
                before + step,
                scroller.scrollHeight
              );
            }

            await wait(250);
            row = findRow();

            if (
              scroller &&
              scroller.scrollTop === before &&
              scroller.scrollTop + scroller.clientHeight >=
                scroller.scrollHeight - 8
            ) {
              break;
            }
          }
        }

        if (!row) {
          return {
            success: false,
            reason: "row_not_found",
            key: data.key
          };
        }

        row.scrollIntoView({
          block: "center",
          behavior: "instant"
        });

        await wait(150);

        const beforePath = location.pathname;
        const beforeId =
          beforePath.match(/\/offer\/([^/]+)/)?.[1] || "";

        const beforePanel = panelData(getPanel());
        const beforeSignature = beforePanel.text.slice(0, 1200);

        /*
         * This is the actual offer-opening action.
         * Prefer the route cell used by the studied B2P workflow.
         */
        const clickTarget = row.children?.[1] || row;
        clickTarget.click();

        const started = Date.now();

        while (Date.now() - started < 7500) {
          await wait(150);

          const currentPath = location.pathname;
          const currentId =
            currentPath.match(/\/offer\/([^/]+)/)?.[1] || "";

          const panel = getPanel();
          const currentPanel = panelData(panel);
          const currentSignature = currentPanel.text.slice(0, 1200);

          const panelChanged =
            currentSignature.length > 0 &&
            currentSignature !== beforeSignature;

          const urlChanged = currentId && currentId !== beforeId;

          /*
           * If B2P exposes an offer ID in the URL, it must match.
           * Never attach a different offer's panel to this row.
           */
          if (
            data.id &&
            currentId &&
            currentId !== data.id
          ) {
            return {
              success: false,
              reason: "opened_wrong_offer",
              expectedId: data.id,
              actualId: currentId
            };
          }

          const idVerified =
            data.id
              ? currentId === data.id
              : panelChanged;

          const detailUpdated =
            panelChanged || urlChanged;

          if (
            idVerified &&
            detailUpdated &&
            currentPanel.text &&
            currentPanel.emails.length
          ) {
            return {
              success: true,
              id: currentId || data.id || "",
              key: data.key,
              panelText: currentPanel.text,
              panelLines: currentPanel.lines,
              email: currentPanel.emails[0],
              emails: currentPanel.emails
            };
          }

          /*
           * Some B2P layouts update the panel before changing the URL.
           * For rows without a stable ID, a changed panel plus email
           * is the verification signal.
           */
          if (
            !data.id &&
            panelChanged &&
            currentPanel.text &&
            currentPanel.emails.length
          ) {
            return {
              success: true,
              id: "",
              key: data.key,
              panelText: currentPanel.text,
              panelLines: currentPanel.lines,
              email: currentPanel.emails[0],
              emails: currentPanel.emails
            };
          }
        }

        return {
          success: false,
          reason: "detail_not_verified",
          key: data.key,
          beforePath,
          currentPath: location.pathname
        };
      }

      if (action === "scroll") {
        const currentRows = rows();

        const scroller = scrollContainer(
          currentRows[0] || document.querySelector(".virtual-items")
        );

        if (!scroller) return null;

        const before = scroller.scrollTop;
        const step = Math.max(
          300,
          Math.floor(scroller.clientHeight * 0.78)
        );

        scroller.scrollTop = Math.min(
          before + step,
          scroller.scrollHeight
        );

        await wait(650);

        return {
          before,
          after: scroller.scrollTop,
          atBottom:
            scroller.scrollTop + scroller.clientHeight >=
            scroller.scrollHeight - 8
        };
      }

      return null;
    }
  });

  return injected?.[0]?.result || null;
}

function parseAge(text) {
  const value = norm(text);

  let match = value.match(
    /il y a\s*(\d+)\s*(min|minute|minutes|h|heure|heures|jour|jours)/
  );

  if (match) {
    const n = Number(match[1]);
    if (/min|minute/.test(match[2])) return n;
    if (/h|heure/.test(match[2])) return n * 60;
    return n * 1440;
  }

  match = value.match(
    /(\d+)\s*(min|minutes|h|heures)\s*ago/
  );

  if (match) {
    return /min/.test(match[2])
      ? Number(match[1])
      : Number(match[1]) * 60;
  }

  return null;
}

function extractLocations(lines, rowText) {
  const source = [...lines, rowText];
  const found = [];

  const patterns = [
    /\b(FR)\s*[- ]?(\d{2,3})\b(?:[ ,/-]+([A-ZÀ-Ü][A-ZÀ-Ü' -]{2,}))?/gi,
    /\b([A-Z]{2})\s*[- ]?(\d{4,5})\b(?:[ ,/-]+([A-ZÀ-Ü][A-ZÀ-Ü' -]{2,}))?/gi
  ];

  for (const line of source) {
    for (const pattern of patterns) {
      const matches = [...clean(line).matchAll(pattern)];

      for (const match of matches) {
        const country = match[1].toUpperCase();
        const code = match[2];
        const city = clean(match[3] || "");
        const label = `${country} ${code}${city ? " " + city : ""}`;

        if (!found.some(value => norm(value) === norm(label))) {
          found.push(label);
        }
      }
    }
  }

  return found.slice(0, 2);
}

function extractGoods(lines, rowText) {
  const labels =
    /^(goods?|cargo|marchandise|marchandises|produit|produits|commodity|type de marchandise|nature de marchandise)\s*[:\-]\s*(.+)$/i;

  for (const line of lines) {
    const match = clean(line).match(labels);
    if (match && match[2].length > 1) {
      return clean(match[2]);
    }
  }

  const combined = `${lines.join(" ")} ${rowText}`;

  const labeled = combined.match(
    /(?:goods?|cargo|marchandise|marchandises|produit|produits|commodity)\s*[:\-]\s*([^|;]{2,90})/i
  );

  if (labeled) return clean(labeled[1]);

  const candidates = lines.filter(line =>
    line.length >= 3 &&
    line.length <= 70 &&
    !EMAIL_RE.test(line) &&
    !/\b\d+(?:[.,]\d+)?\s*(?:t|kg|m|km)\b/i.test(line) &&
    !/\b(?:FR|DE|PL|BE|NL|ES|IT)\s*[- ]?\d{2,5}\b/i.test(line) &&
    !/^(?:contact|email|telephone|phone|company|societe|société|distance|poids|longueur|vehicle|vehicule)\b/i.test(line)
  );

  return candidates.find(line =>
    /(?:palette|palettes|carton|cartons|aliment|food|bois|metal|métal|acier|papier|lait|milk|produit|marchandise|machines?|textile|meuble|meubles|vrac|bulk|refriger|frigo)/i.test(line)
  ) || "";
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
    !/\b(FR|DE|PL|BE|NL|ES|IT)\s*[- ]?\d{2,5}\b/i.test(line) &&
    !/^(CONTACT|EMAIL|PHONE|TELEPHONE|DETAILS|INFORMATION)$/i.test(line)
  );

  const company = companyLine || "Company not identified";
  const combined = `${row.text} ${panel}`;

  const weight = extractSpec(
    combined,
    /\b\d+(?:[.,]\d+)?\s*(?:t|tonnes?|kg)\b/i
  );

  const length = extractSpec(
    combined,
    /\b\d+(?:[.,]\d+)?\s*m(?:ètres?)?\b/i
  );

  const distance = extractSpec(
    row.text,
    /\b\d{1,4}\s*km\b/i
  );

  const vehicleMatch = combined.match(
    /\b(tautliner|taut|fourgon|fourgonnette|frigo|reefer|flatbed|mega|benne|tanker|container|van|standard trailer|semi-remorque)\b/i
  );

  return {
    id: row.key,
    email,
    company,
    loading,
    unloading,
    goods,
    weight,
    length,
    distance,
    vehicle: vehicleMatch?.[0] || "",
    age: parseAge(row.text)
  };
}

function duplicateKey(offer) {
  /*
   * All four fields are required.
   * Same email alone is NOT a duplicate.
   */
  if (
    !offer.email ||
    !offer.loading ||
    !offer.unloading ||
    !offer.goods
  ) {
    return "";
  }

  return [
    offer.email,
    offer.loading,
    offer.unloading,
    offer.goods
  ].map(norm).join("|");
}

function isTooOld(row) {
  if (state.timeRange === "all") return false;

  const age = parseAge(row.text);

  return age !== null && age > Number(state.timeRange);
}

function addOffer(offer) {
  const email = norm(offer.email);

  if (!email || !EMAIL_RE.test(email)) {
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
  if (!row.key || state.seen.has(row.key)) return;

  const attempt = (state.attempts.get(row.key) || 0) + 1;
  state.attempts.set(row.key, attempt);

  if (attempt === 1) {
    state.scanned++;
  }

  if (isTooOld(row)) {
    state.seen.add(row.key);
    state.unsuitable++;
    updateStats();
    return;
  }

  setStatus(
    `Opening offer ${state.scanned} · Attempt ${attempt}/3 · ${row.id || "Checking offer"}`
  );

  let detail = null;

  try {
    detail = await pageAction("open", {
      key: row.key,
      id: row.id
    });
  } catch (error) {
    console.error("LINGO offer opening error:", error);
  }

  if (!detail?.success || (row.id && detail.id !== row.id)) {
    if (attempt < 3) {
      setStatus(
        `Offer not verified. Retrying ${attempt}/3 · Reviewed: ${state.scanned}`
      );
      await sleep(500);
      updateStats();
      return;
    }

    state.seen.add(row.key);
    state.unsuitable++;
    updateStats();

    setStatus(
      `Could not verify offer after 3 attempts. Skipped safely · Reviewed: ${state.scanned}`
    );

    return;
  }

  const offer = parseOffer(row, detail);
  const outcome = addOffer(offer);

  state.seen.add(row.key);

  if (outcome === "matched") {
    renderOffers();
    setStatus(
      `MATCHED: ${offer.company} · ${state.offers.size}/${state.target} · Reviewed: ${state.scanned}`
    );
  } else {
    updateStats();

    if (outcome === "duplicate") {
      setStatus(
        `Duplicate skipped · ${offer.email} · ${offer.loading} → ${offer.unloading}`
      );
    } else if (outcome === "blacklisted") {
      setStatus(`Blacklisted contact skipped: ${offer.email}`);
    } else {
      setStatus(
        `Offer excluded: required contact data unavailable · Reviewed: ${state.scanned}`
      );
    }
  }
}

async function scanLoop() {
  while (state.running) {
    if (state.offers.size >= state.target) {
      state.running = false;
      setStatus(
        `Target reached: ${state.offers.size} unique matching offers · Reviewed: ${state.scanned}`
      );
      break;
    }

    try {
      const snapshot = await pageAction("snapshot");

      if (!snapshot) {
        await sleep(1000);
        continue;
      }

      const marker = `${snapshot.firstId}|${snapshot.lastId}`;

      if (
        state.lastFilterMarker &&
        marker !== state.lastFilterMarker &&
        snapshot.scrollTop < 80
      ) {
        setStatus("New B2P search results detected. Continuing scan…");
      }

      state.lastFilterMarker = marker;

      const candidates = snapshot.offers.filter(item =>
        item.key && !state.seen.has(item.key)
      );

      if (candidates.length) {
        for (const row of candidates) {
          if (!state.running || state.offers.size >= state.target) break;

          await processRow(row);

          if (!state.running) break;

          setStatus(
            `Searching: ${state.offers.size}/${state.target} matched · Reviewed: ${state.scanned}`
          );
        }

        continue;
      }

      const scrolled = await pageAction("scroll");

      if (
        scrolled &&
        scrolled.atBottom &&
        scrolled.after === scrolled.before
      ) {
        setStatus(
          `Current results exhausted · ${state.offers.size}/${state.target} matched · Reviewed: ${state.scanned}. Switch B2P filter to continue.`
        );

        await sleep(1500);
      } else {
        await sleep(350);
      }
    } catch (error) {
      console.error("LINGO scanner error:", error);
      setStatus(`Scanner paused: ${error.message}`);
      await sleep(1500);
    }
  }

  state.running = false;

  const button = $("analyzeBtn");
  if (button) {
    button.disabled = false;
    button.textContent = "Start analysis";
  }

  updateStats();
}

async function startStop() {
  if (state.running) {
    state.running = false;

    const button = $("analyzeBtn");
    if (button) {
      button.disabled = true;
      button.textContent = "Stopping…";
    }

    setStatus(
      `Stopping after current offer · ${state.offers.size} matched · ${state.scanned} reviewed. Results will be preserved.`
    );

    return;
  }

  try {
    const tab = await getActiveB2PTab();

    state.tabId = tab.id;
    state.target = Number($("offerLimit").value);
    state.timeRange = $("timeRange").value;

    await loadBlacklist();

    if (state.offers.size >= state.target) {
      setStatus(
        `Target already reached: ${state.offers.size} unique matching offers.`
      );
      return;
    }

    state.running = true;

    const button = $("analyzeBtn");
    if (button) button.textContent = "Stop analysis";

    setStatus(
      `Searching for ${state.target} unique matching offers. Reviewed: ${state.scanned}`
    );

    scanLoop();
  } catch (error) {
    setStatus(error.message);
  }
}

$("analyzeBtn").addEventListener("click", startStop);

$("selectAllBtn").addEventListener("click", () => {
  for (const id of state.offers.keys()) {
    state.selected.add(id);
  }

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
    if (norm(offer.email) === email) {
      state.selected.delete(id);
    }
  }

  renderOffers();
});

$("blacklistInput").addEventListener("keydown", event => {
  if (event.key === "Enter") {
    $("addBlacklistBtn").click();
  }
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
