
const $ = id => document.getElementById(id);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const EMAIL_RE = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

const state = {
  running: false,
  tabId: null,

  scanned: 0,
  duplicates: 0,
  blacklisted: 0,
  unsuitable: 0,
  recentlyProcessed: 0,

  emailsFound: 0,
  panelsFound: 0,
  routesFound: 0,
  goodsFound: 0,

  offers: new Map(),
  seen: new Set(),
  selected: new Set(),

  blacklist: new Set(),
  duplicateKeys: new Set(),
  history: [],

  target: 30,
  timeRange: "30",
  lastFilterMarker: "",
  waitingAtEnd: false
};

/* =====================================================
   NORMALIZATION
===================================================== */

function norm(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[.,;:()[\]{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Email must NEVER pass through norm().
function normalizeEmail(value) {
  return String(value || "")
    .trim()
    .toLowerCase();
}

function clean(value) {
  return String(value || "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function setStatus(message) {
  $("analysisStatus").textContent = message;
}

/* =====================================================
   STATISTICS
===================================================== */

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

function diagnosticStatus() {
  return [
    `Reviewed: ${state.scanned}`,
    `Email: ${state.emailsFound}`,
    `Panels: ${state.panelsFound}`,
    `Routes: ${state.routesFound}`,
    `Goods: ${state.goodsFound}`,
    `Unique: ${state.offers.size}`,
    `Duplicates: ${state.duplicates}`,
    `Blacklist: ${state.blacklisted}`,
    `Recent: ${state.recentlyProcessed}`,
    `Other: ${state.unsuitable}`
  ].join(" · ");
}

/* =====================================================
   UI HELPERS
===================================================== */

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
    list.appendChild(
      makeElement("div", "blacklist-empty", "No blocked contacts.")
    );
    return;
  }

  [...state.blacklist].sort().forEach(email => {
    const row = makeElement("div", "blacklist-row");

    row.appendChild(
      makeElement("span", "blacklist-email", email)
    );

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
    empty.appendChild(
      makeElement("strong", "", "No matching offers yet")
    );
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
      makeElement(
        "div",
        "goods-line",
        offer.goods || "Goods not identified"
      )
    );

    const specs = makeElement("div", "offer-specs");

    [
      ["Weight", offer.weight || "—"],
      ["Length", offer.length || "—"],
      ["Vehicle", offer.vehicle || "—"],
      ["Distance", offer.distance || "—"]
    ].forEach(([label, value]) => {
      const item = makeElement("div", "spec-item");

      item.appendChild(
        makeElement("span", "spec-label", label)
      );

      item.appendChild(
        makeElement("strong", "spec-value", value)
      );

      specs.appendChild(item);
    });

    card.appendChild(specs);

    card.appendChild(
      makeElement("div", "offer-email", offer.email)
    );

    const actions = makeElement("div", "offer-actions");

    // Selection checkbox.
    const includeLabel = makeElement("label", "check-label");
    const include = document.createElement("input");

    include.type = "checkbox";
    include.checked = state.selected.has(offer.id);

    include.addEventListener("change", () => {
      if (include.checked) {
        state.selected.add(offer.id);
      } else {
        state.selected.delete(offer.id);
      }

      updateStats();
    });

    includeLabel.append(
      include,
      document.createTextNode(" Include in outreach")
    );

    // Blacklist checkbox.
    const blockLabel = makeElement("label", "check-label");
    const block = document.createElement("input");

    block.type = "checkbox";
    block.checked = state.blacklist.has(
      normalizeEmail(offer.email)
    );

    block.addEventListener("change", async () => {
      const email = normalizeEmail(offer.email);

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

    blockLabel.append(
      block,
      document.createTextNode(" Add to blacklist")
    );

    actions.append(includeLabel, blockLabel);
    card.appendChild(actions);
    list.appendChild(card);
  }

  updateStats();
}

/* =====================================================
   STORAGE
===================================================== */

async function saveBlacklist() {
  await chrome.storage.local.set({
    lingoSpamExBlacklist: [...state.blacklist]
  });
}

async function loadBlacklist() {
  const stored = await chrome.storage.local.get(
    "lingoSpamExBlacklist"
  );

  state.blacklist = new Set(
    (stored.lingoSpamExBlacklist || [])
      .map(normalizeEmail)
      .filter(email => EMAIL_RE.test(email))
  );

  renderBlacklist();
}

async function loadHistory() {
  const stored = await chrome.storage.local.get(
    "lingoSpamExHistory"
  );

  state.history = Array.isArray(stored.lingoSpamExHistory)
    ? stored.lingoSpamExHistory
    : [];
}

async function saveHistory() {
  // Keep the most recent 500 records.
  state.history = state.history.slice(-500);

  await chrome.storage.local.set({
    lingoSpamExHistory: state.history
  });
}

/* =====================================================
   B2P TAB
===================================================== */

async function getActiveB2PTab() {
  const tabs = await chrome.tabs.query({
    active: true,
    currentWindow: true
  });

  const tab = tabs[0];

  if (
    !tab?.id ||
    !tab.url?.startsWith("https://app.b2pweb.com/")
  ) {
    throw new Error("Open your B2P search results page first.");
  }

  return tab;
}

/* =====================================================
   B2P PAGE ACTIONS

   IMPORTANT:
   The existing row-opening mechanism is preserved:
   - find row by ID
   - scroll row into view
   - click row.children[1]
   - wait for the detail panel
   - verify the opened offer ID

   Only the detail extraction has been improved.
===================================================== */

async function pageAction(action, data = {}) {
  const injected = await chrome.scripting.executeScript({
    target: { tabId: state.tabId },
    args: [action, data],

    func: async (action, data) => {
      const wait = ms =>
        new Promise(resolve => setTimeout(resolve, ms));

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

      const EMAIL_RE =
        /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;

      /* -----------------------------------------------
         RESULT ROWS
      ------------------------------------------------ */

      const selectors = [
        ".virtual-items .b2p-table-lin-sep.grow\\.flex.overflow-hidden",
        ".virtual-items .b2p-table-lin-sep",
        ".ba-search-offerList-showDetail"
      ];

      const rows = () => {
        for (const selector of selectors) {
          const found = [
            ...document.querySelectorAll(selector)
          ].filter(visible);

          if (found.length) return found;
        }

        return [];
      };

      const rowId = row => {
        const href =
          row.querySelector('a[href*="/offer/"]')
            ?.getAttribute("href") || "";

        const fromHref = href.match(
          /\/offer\/([^/?#]+)/
        )?.[1];

        if (fromHref) return fromHref;

        return tidy(row.innerText)
          .match(/\b20\d{12,14}\b/)?.[0] || "";
      };

      /* -----------------------------------------------
         DETAIL PANEL
      ------------------------------------------------ */

      const getPanel = () => {
        const exact = document.querySelector(
          ".b2p-padding.h-full.shrink-0.pt-2.md\\:pt-5.w-80"
        );

        if (visible(exact)) return exact;

        const alternatives = [
          ...document.querySelectorAll(
            "aside, [role='complementary']"
          )
        ].filter(visible);

        for (const el of alternatives) {
          if (
            el.querySelector(
              "a.ba-search-offerDetail-email[href^='mailto:']"
            ) ||
            el.querySelector("a[href^='mailto:']")
          ) {
            return el;
          }
        }

        return null;
      };

      /* -----------------------------------------------
         EMAIL — COLLEAGUE'S METHOD

         Read the actual mailto anchor.
         Do not extract email from arbitrary page text.
      ------------------------------------------------ */

      const extractEmail = panel => {
        if (!panel) return "";

        let anchor = panel.querySelector(
          "a.ba-search-offerDetail-email[href^='mailto:']"
        );

        if (!anchor) {
          anchor = panel.querySelector(
            "a[href^='mailto:']"
          );
        }

        if (!anchor || !visible(anchor)) return "";

        const href = anchor.getAttribute("href") || "";

        const fromHref = href
          .replace(/^mailto:/i, "")
          .split("?")[0]
          .trim();

        const fromText = tidy(anchor.textContent);

        const email = EMAIL_RE.test(fromHref)
          ? fromHref
          : (fromText.match(EMAIL_RE)?.[0] || "");

        return email.trim().toLowerCase();
      };

      /* -----------------------------------------------
         ROUTE — FLAGS + POSITION MARKERS

         This follows the colleague's B2P DOM method.
      ------------------------------------------------ */

      const extractRoutes = panel => {
        if (!panel) return [];

        const candidates = [];

        const flagImages = [
          ...panel.querySelectorAll(
            'img[src*="/assets/flags/"]'
          )
        ].filter(visible);

        for (const img of flagImages) {
          const country = img
            .getAttribute("src")
            ?.match(
              /\/flags\/([a-z]{2})\.svg(?:[?#].*)?$/i
            )?.[1]
            ?.toUpperCase();

          if (!country) continue;

          let node = img.parentElement;

          for (
            let depth = 0;
            node && depth < 5;
            depth++, node = node.parentElement
          ) {
            const flags = node.querySelectorAll(
              'img[src*="/assets/flags/"]'
            );

            if (flags.length !== 1) break;

            const text = (node.innerText || "").trim();

            const match = text.match(
              /^\s*((?:[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}|\d{2}-\d{3}|\d{4}-\d{3}|\d{3,6}(?:[ -]?[A-Z]{2})?))\s*,\s*([^\n]+)/i
            );

            if (!match) continue;

            let parent = node;
            let position = false;

            for (
              let step = 0;
              parent && step < 4;
              step++, parent = parent.parentElement
            ) {
              if (
                parent.querySelectorAll(
                  'img[src*="/assets/flags/"]'
                ).length !== 1
              ) {
                break;
              }

              if (
                parent.querySelector(
                  '[data-icon="ico-position"]'
                )
              ) {
                position = true;
                break;
              }
            }

            candidates.push({
              address: tidy(text),
              code:
                country +
                match[1].replace(/\s+/g, "").toUpperCase(),
              position
            });

            break;
          }
        }

        const marked = candidates.filter(
          item => item.position
        );

        if (marked.length === 2) return marked;

        if (candidates.length === 2) return candidates;

        return [];
      };

      /* -----------------------------------------------
         CARGO / VEHICLE / WEIGHT / LENGTH

         Walk upwards from the email anchor, as in the
         colleague's working script.
      ------------------------------------------------ */

      const extractCargo = (panel, emailAnchor) => {
        if (!panel || !emailAnchor) return null;

        let scope = emailAnchor;

        for (
          let depth = 0;
          scope && depth < 12;
          depth++, scope = scope.parentElement
        ) {
          if (scope.querySelector(".virtual-items")) {
            break;
          }

          const lines = (scope.innerText || "")
            .split(/\n+/)
            .map(tidy)
            .filter(Boolean);

          if (lines.length > 100) break;

          const weights = lines.filter(line =>
            /^\d+(?:[.,]\d+)?\s*t(?:onnes?)?$/i.test(line)
          );

          const lengths = lines.filter(line =>
            /^\d+(?:[.,]\d+)?\s*m$/i.test(line)
          );

          if (
            weights.length === 1 &&
            lengths.length === 1
          ) {
            const index = lines.indexOf(weights[0]);
            const type = lines[index - 1] || "";

            const validType =
              /^(?:taut(?:liner)?|van|flat(?:bed)?|froz(?:en)?|refrigerated|other|all|box|curtain(?:sider)?|mega|frigo|tanker|container|tipper|reefer)(?:\s*[,/]\s*(?:taut(?:liner)?|van|flat(?:bed)?|froz(?:en)?|refrigerated|other|all|box|curtain(?:sider)?|mega|frigo|tanker|container|tipper|reefer))*$/i;

            if (type && validType.test(type)) {
              return {
                type,
                weight: weights[0],
                length: lengths[0]
              };
            }

            return {
              type: "",
              weight: weights[0],
              length: lengths[0]
            };
          }
        }

        return null;
      };

      /* -----------------------------------------------
         GOODS — LABEL-BASED EXTRACTION
      ------------------------------------------------ */

      const extractGoods = panel => {
        if (!panel) return "";

        const cards = [
          ...panel.querySelectorAll(
            "div.bg-theme-component-background.rounded.p-4.relative"
          )
        ];

        const sources = cards.length
          ? cards
          : [panel];

        const labels = [
          "goods",
          "good",
          "cargo",
          "marchandise",
          "marchandises",
          "type de marchandise",
          "nature de marchandise",
          "produit",
          "produits",
          "commodity",
          "description"
        ].map(label =>
          label.normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .toLowerCase()
        );

        for (const source of sources) {
          const lines = (source.innerText || "")
            .split(/\n+/)
            .map(tidy)
            .filter(Boolean);

          for (let i = 0; i < lines.length; i++) {
            const line = lines[i];

            const normalized = line
              .normalize("NFD")
              .replace(/[\u0300-\u036f]/g, "")
              .toLowerCase()
              .trim();

            const colon = line.match(
              /^([^:]{2,45})\s*:\s*(.{2,100})$/
            );

            if (colon) {
              const label = colon[1]
                .normalize("NFD")
                .replace(/[\u0300-\u036f]/g, "")
                .toLowerCase()
                .trim();

              if (labels.includes(label)) {
                return tidy(colon[2]);
              }
            }

            if (labels.includes(normalized)) {
              const next = lines[i + 1] || "";

              if (
                next &&
                next.length <= 120 &&
                !EMAIL_RE.test(next)
              ) {
                return next;
              }
            }
          }
        }

        // Exact visible cargo descriptions, not guessed values.
        const allLines = sources.flatMap(source =>
          (source.innerText || "")
            .split(/\n+/)
            .map(tidy)
            .filter(Boolean)
        );

        const knownDescriptions = [
          /marchandises générales/i,
          /marchandises diverses/i,
          /general cargo/i,
          /food products/i,
          /produits alimentaires/i
        ];

        for (const line of allLines) {
          if (knownDescriptions.some(re => re.test(line))) {
            return line;
          }
        }

        return "";
      };

      /* -----------------------------------------------
         COMPANY
      ------------------------------------------------ */

      const extractCompany = (panel, emailAnchor) => {
        if (!panel) return "";

        const lines = (panel.innerText || "")
          .split(/\n+/)
          .map(tidy)
          .filter(Boolean);

        const emailIndex = emailAnchor
          ? lines.findIndex(line =>
              line.includes(emailAnchor.textContent.trim())
            )
          : -1;

        const beforeEmail = emailIndex > 0
          ? lines.slice(0, emailIndex)
          : lines;

        const ignored = /^(email|e-mail|contact|telephone|phone|mobile|fax|company|societe|société)$/i;

        return beforeEmail.find(line =>
          line.length >= 3 &&
          line.length <= 100 &&
          !EMAIL_RE.test(line) &&
          !ignored.test(line) &&
          !/^\+?\d[\d\s().-]{7,}$/.test(line)
        ) || "";
      };

      /* -----------------------------------------------
         SCROLL CONTAINER
      ------------------------------------------------ */

      const scrollContainer = row => {
        let node = row;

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

        return (
          document.scrollingElement ||
          document.documentElement
        );
      };

      /* -----------------------------------------------
         SNAPSHOT
      ------------------------------------------------ */

      if (action === "snapshot") {
        const currentRows = rows();

        const offers = currentRows
          .map(row => ({
            id: rowId(row),
            text: tidy(row.innerText).slice(0, 2200)
          }))
          .filter(item => item.id);

        const scroller = currentRows.length
          ? scrollContainer(currentRows[0])
          : document.scrollingElement;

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

      /* -----------------------------------------------
         OPEN OFFER

         The click mechanism is deliberately preserved.
      ------------------------------------------------ */

      if (action === "open") {
        const row = rows().find(
          item => rowId(item) === data.id
        );

        if (!row) {
          return {
            success: false,
            reason: "row_not_visible"
          };
        }

        row.scrollIntoView({
          block: "center",
          behavior: "instant"
        });

        const beforePath = location.pathname;
        const beforePanel = tidy(
          getPanel()?.innerText || ""
        );

        // Preserve the working colleague-style click target.
        const clickTarget = row.children?.[1] || row;
        clickTarget.click();

        const started = Date.now();

        while (Date.now() - started < 7500) {
          await wait(125);

          const currentId =
            location.pathname.match(
              /\/offer\/([^/]+)/
            )?.[1] || "";

          const panel = getPanel();
          const panelText = tidy(panel?.innerText || "");

          const emailAnchor = panel?.querySelector(
            "a.ba-search-offerDetail-email[href^='mailto:']"
          ) || panel?.querySelector(
            "a[href^='mailto:']"
          );

          const email = extractEmail(panel);

          // Never mix data from another offer.
          if (
            currentId === data.id &&
            panelText &&
            (email || panelText !== beforePanel)
          ) {
            const routes = extractRoutes(panel);
            const cargo = extractCargo(
              panel,
              emailAnchor
            );
            const goods = extractGoods(panel);
            const company = extractCompany(
              panel,
              emailAnchor
            );

            const combined = `${panelText}`;

            const distance =
              combined.match(/\b\d{1,4}\s*km\b/i)?.[0] || "";

            return {
              success: true,
              id: currentId,

              email,
              company,

              routes,
              cargo,
              goods,
              distance,

              panelFound: true,
              panelText,
              panelLines: (panel.innerText || "")
                .split(/\r?\n/)
                .map(tidy)
                .filter(Boolean),

              debug: {
                emailFound: Boolean(email),
                routeCount: routes.length,
                goodsFound: Boolean(goods),
                cargoFound: Boolean(cargo),
                emailAnchorFound: Boolean(emailAnchor)
              }
            };
          }

          // If the correct offer is open but its panel has
          // no email yet, keep waiting for the panel.
          if (
            currentId === data.id &&
            panelText &&
            panelText !== beforePanel
          ) {
            const routes = extractRoutes(panel);
            const cargo = extractCargo(
              panel,
              emailAnchor
            );

            return {
              success: true,
              id: currentId,

              email,
              company: extractCompany(
                panel,
                emailAnchor
              ),

              routes,
              cargo,
              goods: extractGoods(panel),
              distance:
                panelText.match(/\b\d{1,4}\s*km\b/i)?.[0] || "",

              panelFound: true,
              panelText,
              panelLines: (panel.innerText || "")
                .split(/\r?\n/)
                .map(tidy)
                .filter(Boolean),

              debug: {
                emailFound: Boolean(email),
                routeCount: routes.length,
                goodsFound: Boolean(extractGoods(panel)),
                cargoFound: Boolean(cargo),
                emailAnchorFound: Boolean(emailAnchor)
              }
            };
          }

          if (
            location.pathname !== beforePath &&
            currentId &&
            currentId !== data.id
          ) {
            return {
              success: false,
              reason: "opened_wrong_offer",
              actualId: currentId
            };
          }
        }

        return {
          success: false,
          reason: "offer_detail_not_verified"
        };
      }

      /* -----------------------------------------------
         SCROLL
      ------------------------------------------------ */

      if (action === "scroll") {
        const currentRows = rows();

        const scroller = currentRows.length
          ? scrollContainer(currentRows[0])
          : document.scrollingElement;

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

/* =====================================================
   AGE FILTER
===================================================== */

function parseAge(text) {
  const value = norm(text);

  let match = value.match(
    /il y a\s*(\d+)\s*(min|minute|minutes|h|heure|heures|jour|jours)/
  );

  if (match) {
    const amount = Number(match[1]);

    if (/min|minute/.test(match[2])) return amount;
    if (/h|heure/.test(match[2])) return amount * 60;

    return amount * 1440;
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

/* =====================================================
   OFFER PARSING
===================================================== */

function parseOffer(row, detail) {
  const email = normalizeEmail(detail.email);

  const routes = detail.routes || [];

  const loading = routes[0]?.address || "";
  const unloading = routes[1]?.address || "";

  const goods = clean(detail.goods || "");

  const cargo = detail.cargo || {};

  const combined = [
    row.text,
    detail.panelText
  ].join(" ");

  const weight =
    cargo.weight ||
    combined.match(
      /\b\d+(?:[.,]\d+)?\s*(?:t|tonnes?|kg)\b/i
    )?.[0] ||
    "";

  const length =
    cargo.length ||
    combined.match(
      /\b\d+(?:[.,]\d+)?\s*m(?:ètres?)?\b/i
    )?.[0] ||
    "";

  const distance =
    detail.distance ||
    row.text.match(/\b\d{1,4}\s*km\b/i)?.[0] ||
    "";

  const vehicle = cargo.type || "";

  return {
    id: row.id,

    email,
    company: clean(detail.company || ""),

    loading,
    unloading,
    goods,

    weight: clean(weight),
    length: clean(length),
    distance: clean(distance),
    vehicle: clean(vehicle),

    age: parseAge(row.text),

    diagnostics: {
      panelFound: Boolean(detail.panelFound),
      emailFound: Boolean(email),
      routeFound: Boolean(loading && unloading),
      goodsFound: Boolean(goods),
      cargoFound: Boolean(cargo.weight || cargo.length || cargo.type)
    }
  };
}

/* =====================================================
   DUPLICATE DETECTION

   Exact rule:
   email + loading + unloading + goods.

   Same email alone is NOT a duplicate.
===================================================== */

function duplicateKey(offer) {
  if (
    !offer.email ||
    !offer.loading ||
    !offer.unloading ||
    !offer.goods
  ) {
    return "";
  }

  return [
    normalizeEmail(offer.email),
    norm(offer.loading),
    norm(offer.unloading),
    norm(offer.goods)
  ].join("|");
}

/* =====================================================
   RECENTLY PROCESSED HISTORY

   Same contact + same order within 60 minutes:
   do not add again.

   Different genuine order from the same email:
   allowed.
===================================================== */

function wasRecentlyProcessed(key) {
  if (!key) return false;

  const cutoff = Date.now() - 60 * 60 * 1000;

  return state.history.some(item =>
    item.key === key &&
    Number(item.at) >= cutoff
  );
}

async function rememberProcessedOffer(offer, key) {
  if (!key) return;

  state.history.push({
    key,
    email: normalizeEmail(offer.email),
    loading: offer.loading,
    unloading: offer.unloading,
    goods: offer.goods,
    at: Date.now()
  });

  await saveHistory();
}

/* =====================================================
   FILTERING AND MATCHING
===================================================== */

function isTooOld(row) {
  if (state.timeRange === "all") return false;

  const age = parseAge(row.text);

  return (
    age !== null &&
    age > Number(state.timeRange)
  );
}

async function addOffer(offer) {
  const email = normalizeEmail(offer.email);

  if (!email || !EMAIL_RE.test(email)) {
    state.unsuitable++;
    return "no_email";
  }

  if (state.blacklist.has(email)) {
    state.blacklisted++;
    return "blacklisted";
  }

  const key = duplicateKey(offer);

  // Duplicate within this scan session.
  if (key && state.duplicateKeys.has(key)) {
    state.duplicates++;
    return "duplicate";
  }

  // Same order processed during the previous 60 minutes.
  if (key && wasRecentlyProcessed(key)) {
    state.recentlyProcessed++;
    return "recent";
  }

  if (key) {
    state.duplicateKeys.add(key);
  }

  state.offers.set(offer.id, offer);
  state.selected.add(offer.id);

  if (key) {
    await rememberProcessedOffer(offer, key);
  }

  return "matched";
}

/* =====================================================
   PROCESS ONE OFFER
===================================================== */

async function processRow(row) {
  if (state.seen.has(row.id)) return;

  state.seen.add(row.id);
  state.scanned++;

  if (isTooOld(row)) {
    state.unsuitable++;
    updateStats();
    return;
  }

  const detail = await pageAction(
    "open",
    { id: row.id }
  );

  if (
    !detail?.success ||
    detail.id !== row.id
  ) {
    state.unsuitable++;
    updateStats();

    setStatus(
      `Could not verify offer ${row.id}. ` +
      `Skipped to avoid mixing offer details.`
    );

    return;
  }

  state.panelsFound++;

  if (detail.email) {
    state.emailsFound++;
  }

  if (detail.routes?.length === 2) {
    state.routesFound++;
  }

  if (detail.goods) {
    state.goodsFound++;
  }

  const offer = parseOffer(row, detail);

  const outcome = await addOffer(offer);

  if (outcome === "matched") {
    renderOffers();

    setStatus(
      `Added: ${offer.company || offer.email} · ` +
      `${offer.loading || "?"} → ${offer.unloading || "?"}`
    );
  } else if (outcome === "duplicate") {
    updateStats();

    setStatus(
      `Duplicate skipped: ${offer.email} · ` +
      `${offer.loading} → ${offer.unloading}`
    );
  } else if (outcome === "recent") {
    updateStats();

    setStatus(
      `Already processed within 60 minutes: ${offer.email}`
    );
  } else if (outcome === "blacklisted") {
    updateStats();

    setStatus(
      `Blacklisted contact skipped: ${offer.email}`
    );
  } else {
    updateStats();

    setStatus(
      `Offer ${row.id}: no valid email found. ` +
      `Panel: ${detail.panelFound ? "yes" : "no"}.`
    );
  }

  setStatus(diagnosticStatus());
}

/* =====================================================
   MAIN SCAN LOOP

   Target = number of unique suitable offers.
   It is NOT the maximum number of offers inspected.
===================================================== */

async function scanLoop() {
  while (state.running) {
    if (state.offers.size >= state.target) {
      state.running = false;

      setStatus(
        `Target reached: ${state.offers.size} unique offers.`
      );

      break;
    }

    try {
      const snapshot = await pageAction("snapshot");

      if (!snapshot) {
        await sleep(1200);
        continue;
      }

      // B2P may keep the same SPA URL when the user
      // manually changes saved searches.
      const marker =
        `${snapshot.firstId}|${snapshot.lastId}`;

      if (
        state.lastFilterMarker &&
        marker !== state.lastFilterMarker &&
        snapshot.scrollTop < 80
      ) {
        state.waitingAtEnd = false;
      }

      state.lastFilterMarker = marker;

      const candidates = snapshot.offers.filter(
        item =>
          item.id &&
          !state.seen.has(item.id)
      );

      if (candidates.length) {
        for (const row of candidates) {
          if (
            !state.running ||
            state.offers.size >= state.target
          ) {
            break;
          }

          await processRow(row);
        }

        continue;
      }

      const scrolled = await pageAction("scroll");

      if (
        scrolled &&
        scrolled.atBottom &&
        scrolled.after === scrolled.before
      ) {
        state.waitingAtEnd = true;

        setStatus(
          `Current results exhausted: ` +
          `${state.offers.size}/${state.target} found. ` +
          `Switch your B2P search filter to continue.`
        );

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

  if (!state.running) {
    setStatus(
      `Scan stopped. ${diagnosticStatus()}`
    );
  }
}

/* =====================================================
   START / STOP
===================================================== */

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

    state.target = Number(
      $("offerLimit").value
    );

    state.timeRange = $("timeRange").value;

    await loadBlacklist();
    await loadHistory();

    if (state.offers.size >= state.target) {
      setStatus(
        `Target already reached: ${state.offers.size} unique offers.`
      );
      return;
    }

    state.running = true;

    $("analyzeBtn").textContent = "Stop analysis";

    setStatus(
      `Searching for ${state.target} unique matching offers…`
    );

    scanLoop();

  } catch (error) {
    setStatus(error.message);
  }
}

/* =====================================================
   UI EVENTS
===================================================== */

$("analyzeBtn").addEventListener(
  "click",
  startStop
);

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

$("addBlacklistBtn").addEventListener(
  "click",
  async () => {
    const email = normalizeEmail(
      $("blacklistInput").value
    );

    if (!EMAIL_RE.test(email)) {
      $("blacklistInput").focus();
      return;
    }

    state.blacklist.add(email);

    $("blacklistInput").value = "";

    await saveBlacklist();

    renderBlacklist();

    for (const [id, offer] of state.offers) {
      if (
        normalizeEmail(offer.email) === email
      ) {
        state.selected.delete(id);
      }
    }

    renderOffers();
  }
);

$("blacklistInput").addEventListener(
  "keydown",
  event => {
    if (event.key === "Enter") {
      $("addBlacklistBtn").click();
    }
  }
);

$("prepareBtn").addEventListener("click", () => {
  $("outreachStatus").textContent =
    `${state.selected.size} unique offers selected. ` +
    `Message preparation and manual review are the next workflow stage.`;
});

/* =====================================================
   INITIALIZATION
===================================================== */

(async () => {
  await loadBlacklist();
  await loadHistory();

  renderOffers();
  updateStats();
})();
