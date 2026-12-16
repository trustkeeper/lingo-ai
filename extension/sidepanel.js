
const analyzeBtn = document.getElementById("analyzeBtn");
const analysisStatus = document.getElementById("analysisStatus");
const scannedCount = document.getElementById("scannedCount");
const duplicateCount = document.getElementById("duplicateCount");
const blacklistCount = document.getElementById("blacklistCount");
const matchedCount = document.getElementById("matchedCount");
const offersList = document.getElementById("offersList");
const selectedCount = document.getElementById("selectedCount");
const selectAllBtn = document.getElementById("selectAllBtn");
const clearSelectionBtn = document.getElementById("clearSelectionBtn");
const prepareBtn = document.getElementById("prepareBtn");

let currentOffers = [];

function setStatus(message) {
  analysisStatus.textContent = message;
}

function updateSelection() {
  const selected = currentOffers.filter(offer => offer.selected).length;
  selectedCount.textContent = `${selected} selected`;
  prepareBtn.disabled = selected === 0;
  selectAllBtn.disabled = currentOffers.length === 0;
  clearSelectionBtn.disabled = selected === 0;
}

function parseAge(text) {
  const value = text.toLowerCase();

  let match = value.match(/il y a\s*(\d+)\s*min/);
  if (match) return Number(match[1]);

  match = value.match(/il y a\s*(\d+)\s*h/);
  if (match) return Number(match[1]) * 60;

  match = value.match(/il y a\s*(\d+)\s*jour/);
  if (match) return Number(match[1]) * 1440;

  if (value.includes("quelques secondes")) return 0;

  return null;
}

function normalize(text) {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function readB2PPage() {
  const tabs = await chrome.tabs.query({
    active: true,
    currentWindow: true
  });

  const tab = tabs[0];

  if (!tab?.id || !tab.url?.startsWith("https://app.b2pweb.com/")) {
    throw new Error("Open your B2P search results page first.");
  }

  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      const selector = "div.ba-search-offerList-showDetail";

      const rows = Array.from(document.querySelectorAll(selector));

      return {
        url: location.href,
        title: document.title,
        rows: rows.map((row, index) => ({
          index,
          text: (row.innerText || "").replace(/\s+/g, " ").trim(),
          className: typeof row.className === "string"
            ? row.className
            : ""
        })).filter(row => row.text.length > 10)
      };
    }
  });

  if (!results?.[0]?.result) {
    throw new Error("Could not read the B2P results.");
  }

  return results[0].result;
}

function renderOffers(offers) {
  offersList.replaceChildren();

  if (!offers.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";

    const title = document.createElement("strong");
    title.textContent = "No matching offers found";

    const description = document.createElement("p");
    description.textContent =
      "Try another publication period or check the active B2P filter.";

    empty.append(title, description);
    offersList.appendChild(empty);
    return;
  }

  offers.forEach((offer, index) => {
    const card = document.createElement("div");
    card.className = "offer-item";

    const top = document.createElement("div");
    top.className = "offer-top";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "offer-checkbox";
    checkbox.checked = offer.selected;

    checkbox.addEventListener("change", () => {
      offer.selected = checkbox.checked;
      updateSelection();
    });

    const info = document.createElement("div");
    info.className = "offer-info";

    const route = document.createElement("div");
    route.className = "offer-route";
    route.textContent = `B2P offer #${index + 1}`;

    const details = document.createElement("div");
    details.className = "offer-meta";
    details.textContent = offer.text;

    const age = document.createElement("div");
    age.className = "offer-email";
    age.textContent = offer.ageMinutes === null
      ? "Publication time not recognized"
      : `Published ${offer.ageMinutes} min ago`;

    info.append(route, details, age);
    top.append(checkbox, info);
    card.appendChild(top);

    offersList.appendChild(card);
  });
}

async function analyzeOffers() {
  const result = await readB2PPage();

  const timeRange = document.getElementById("timeRange").value;
  const limit = Number(document.getElementById("offerLimit").value);

  const seen = new Set();
  const unique = [];
  let duplicates = 0;

  for (const row of result.rows) {
    const key = normalize(row.text);

    if (seen.has(key)) {
      duplicates++;
      continue;
    }

    seen.add(key);

    const ageMinutes = parseAge(row.text);

    if (timeRange !== "all") {
      if (ageMinutes === null || ageMinutes > Number(timeRange)) {
        continue;
      }
    }

    unique.push({
      text: row.text,
      ageMinutes,
      selected: true
    });
  }

  const matched = unique.slice(0, limit);

  currentOffers = matched;

  scannedCount.textContent = String(result.rows.length);
  duplicateCount.textContent = String(duplicates);
  blacklistCount.textContent = "0";
  matchedCount.textContent = String(matched.length);

  renderOffers(matched);
  updateSelection();

  setStatus(
    `Read ${result.rows.length} loaded B2P rows. ` +
    `${duplicates} exact duplicates removed. ` +
    `${matched.length} offers match the selected period and limit.`
  );
}

analyzeBtn.addEventListener("click", async () => {
  analyzeBtn.disabled = true;
  analyzeBtn.textContent = "Reading offers...";
  setStatus("Reading loaded offers from B2P...");

  try {
    await analyzeOffers();
  } catch (error) {
    setStatus(error.message || "Offer reading failed.");
  } finally {
    analyzeBtn.disabled = false;
    analyzeBtn.textContent = "Start analysis";
  }
});

selectAllBtn.addEventListener("click", () => {
  currentOffers.forEach(offer => offer.selected = true);
  renderOffers(currentOffers);
  updateSelection();
});

clearSelectionBtn.addEventListener("click", () => {
  currentOffers.forEach(offer => offer.selected = false);
  renderOffers(currentOffers);
  updateSelection();
});

prepareBtn.addEventListener("click", () => {
  setStatus(
    "Offer selection is ready. Contact extraction and message preparation are not connected yet."
  );
});

function resetPanel() {
  currentOffers = [];
  scannedCount.textContent = "0";
  duplicateCount.textContent = "0";
  blacklistCount.textContent = "0";
  matchedCount.textContent = "0";
  selectedCount.textContent = "0 selected";
  selectAllBtn.disabled = true;
  clearSelectionBtn.disabled = true;
  prepareBtn.disabled = true;
  renderOffers([]);
}

resetPanel();
setStatus("Open a B2P results page and start analysis.");
