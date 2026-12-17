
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
const outreachStatus = document.getElementById("outreachStatus");

let results = [];
let selected = new Set();
let scanning = false;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function setStatus(message) {
  analysisStatus.textContent = message;
}

function updateStats(data = results) {
  scannedCount.textContent = String(data.length);
  matchedCount.textContent = String(data.filter(x => x.matched).length);
  selectedCount.textContent = `${selected.size} selected`;

  selectAllBtn.disabled = !data.some(x => x.matched);
  clearSelectionBtn.disabled = selected.size === 0;
  prepareBtn.disabled = selected.size === 0;
}

function normalize(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function getTimeLimit() {
  const value = document.getElementById("timeRange").value;
  return value === "all" ? Infinity : Number(value);
}

function getOfferLimit() {
  return Number(document.getElementById("offerLimit").value) || 30;
}

async function getActiveB2PTab() {
  const tabs = await chrome.tabs.query({
    active: true,
    currentWindow: true
  });

  const tab = tabs[0];

  if (!tab?.id || !tab.url?.startsWith("https://app.b2pweb.com/")) {
    throw new Error("Открой B2P и страницу результатов поиска.");
  }

  return tab;
}

async function getLocalData() {
  const data = await chrome.storage.local.get([
    "history",
    "blockedEmails",
    "lingoSpamExBlacklist",
    "lingoSpamExSeen"
  ]);

  const history = data.history || {};
  const blocked = new Set();

  const addEmails = value => {
    if (Array.isArray(value)) {
      value.forEach(x => blocked.add(String(x).trim().toLowerCase()));
    } else if (value && typeof value === "object") {
      Object.keys(value).forEach(x => blocked.add(x.trim().toLowerCase()));
    }
  };

  addEmails(data.blockedEmails);
  addEmails(data.lingoSpamExBlacklist);
  addEmails(history.blocked);
  addEmails(history.blockedEmails);

  return {
    blocked,
    offers: history.offers || {},
    seen: new Set(data.lingoSpamExSeen || [])
  };
}

/*
 * This function runs inside the B2P tab.
 * All helpers are intentionally self-contained because
 * Chrome serializes this function before executing it.
 */
async function scanB2PPage(config) {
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

  const clean = value => String(value || "")
    .replace(/\s+/g, " ")
    .trim();

  const normalize = value => clean(value)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

  const getRows = () => {
    const selectors = [
      ".virtual-items .b2p-table-lin-sep",
      "div.ba-search-offerList-showDetail"
    ];

    const found = new Set();

    for (const selector of selectors) {
      document.querySelectorAll(selector).forEach(row => {
        if (visible(row)) found.add(row);
      });
    }

    return [...found];
  };

  const getOfferId = () => {
    return location.pathname.match(/\/offer\/([^/]+)/)?.[1] || "";
  };

  const getScroller = () => {
    const list = document.querySelector(".virtual-items");
    if (!list) return document.scrollingElement;

    let node = list.parentElement;

    while (node && node !== document.body) {
      const style = getComputedStyle(node);
      const scrollable = /(auto|scroll)/.test(
        style.overflowY + style.overflow
      );

      if (scrollable && node.scrollHeight > node.clientHeight + 20) {
        return node;
      }

      node = node.parentElement;
    }

    return document.scrollingElement;
  };

  const getRowData = row => {
    const text = clean(row.innerText);
    const cells = [...row.children].map(x => clean(x.innerText));

    const links = [...row.querySelectorAll("a[href]")];
    let id = "";

    for (const link of links) {
      const match = link.href.match(/\/offer\/([^/?#]+)/);
      if (match) {
        id = match[1];
        break;
      }
    }

    if (!id) {
      for (const attr of ["data-id", "data-offer-id", "id"]) {
        const value = row.getAttribute(attr);
        if (value && /\d/.test(value)) {
          id = value;
          break;
        }
      }
    }

    const ageText = cells[cells.length - 1] || text.slice(-60);

    let ageMinutes = null;
    const age = ageText.toLowerCase();

    if (/\b(just now|now|maintenant|à l'instant|teraz|przed chwilą)\b/.test(age)) {
      ageMinutes = 0;
    } else {
      const match = age.match(
        /(\d+)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)\b/i
      );

      if (match) {
        const amount = Number(match[1]);
        const unit = match[2].toLowerCase();

        if (/^(s|sec|second)/.test(unit)) ageMinutes = amount / 60;
        else if (/^(m|min|minute)/.test(unit)) ageMinutes = amount;
        else if (/^(h|hr|hour)/.test(unit)) ageMinutes = amount * 60;
        else ageMinutes = amount * 1440;
      }
    }

    const withoutAge = normalize(text.replace(ageText, ""));
    const fingerprint = withoutAge.slice(0, 500);

    const emails = [
      ...new Set(
        [...row.querySelectorAll('a[href^="mailto:"]')]
          .map(a => a.getAttribute("href").slice(7).split("?")[0].toLowerCase())
      )
    ];

    return {
      id,
      text,
      cells,
      ageText,
      ageMinutes,
      fingerprint,
      key: id ? `id:${id}` : `row:${fingerprint}`,
      emails
    };
  };

  const getVisibleEmail = () => {
    const links = [...document.querySelectorAll('a[href^="mailto:"]')]
      .filter(visible);

    const candidates = links.map(link => {
      const email = link.getAttribute("href")
        .slice(7)
        .split("?")[0]
        .trim()
        .toLowerCase();

      let node = link;
      let panelText = "";

      for (let i = 0; i < 10 && node; i++) {
        const text = clean(node.innerText);

        if (
          text.includes(email) &&
          text.length >= 30 &&
          text.length <= 10000
        ) {
          panelText = text;
        }

        const className = String(node.className || "");

        if (
          text.includes(email) &&
          (
            className.includes("bg-theme-component-background") ||
            className.includes("b2p-padding")
          )
        ) {
          panelText = text;
          break;
        }

        node = node.parentElement;
      }

      return { email, panelText };
    });

    return candidates.find(x => x.panelText) || candidates[0] || null;
  };

  const getPhone = text => {
    const matches = text.match(
      /(?:\+\d{1,3}[\s().-]*)?(?:\d[\s().-]*){7,15}/g
    ) || [];

    return matches
      .map(x => clean(x))
      .find(x => x.replace(/\D/g, "").length >= 8) || "";
  };

  const getCargo = text => {
    const weight = text.match(/\b\d+(?:[.,]\d+)?\s*t(?:onnes?)?\b/i)?.[0] || "";
    const length = text.match(/\b\d+(?:[.,]\d+)?\s*m\b/i)?.[0] || "";

    const vehicle = text.match(
      /\b(tautliner|taut|curtain(?:sider)?|mega|van|frigo|reefer|refrigerated|flatbed|flat|tanker|container|tipper)\b/i
    )?.[0] || "";

    return { weight, length, vehicle };
  };

  const findRow = async (key, scroller) => {
    const maxSteps = 80;

    for (let step = 0; step < maxSteps; step++) {
      const row = getRows()
        .find(item => getRowData(item).key === key);

      if (row) return row;

      const before = scroller.scrollTop;
      const amount = Math.max(250, scroller.clientHeight * 0.75);

      scroller.scrollTop = Math.min(
        scroller.scrollHeight,
        before + amount
      );

      await sleep(180);

      if (scroller.scrollTop === before) break;
    }

    return null;
  };

  const getPanelSignature = () => {
    const item = getVisibleEmail();
    return item
      ? `${item.email}|${item.panelText.slice(0, 500)}`
      : "";
  };

  const readDetails = async (candidate, previousId, previousSignature) => {
    const started = Date.now();

    while (Date.now() - started < 7000) {
      await sleep(150);

      const currentId = getOfferId();
      const emailInfo = getVisibleEmail();
      const signature = getPanelSignature();

      const idChanged = currentId && currentId !== previousId;
      const panelChanged = signature && signature !== previousSignature;

      if ((idChanged || panelChanged) && emailInfo?.email) {
        const text = emailInfo.panelText || "";
        const cargo = getCargo(text);

        return {
          success: true,
          id: currentId || candidate.id,
          email: emailInfo.email,
          phone: getPhone(text),
          details: text,
          cargo,
          signature
        };
      }
    }

    return {
      success: false,
      id: getOfferId() || candidate.id,
      message: "Правая панель не подтвердила новую оферту или контакт не найден."
    };
  };

  const scroller = getScroller();
  const originalScroll = scroller.scrollTop;

  scroller.scrollTop = 0;
  await sleep(250);

  const candidates = [];
  const fingerprints = new Set();
  const duplicates = [];
  const tooOld = [];
  const unknownAge = [];

  const maxSteps = 80;
  const maxCandidates = config.limit;
  const timeLimit = config.timeLimit;

  for (let step = 0; step < maxSteps; step++) {
    const rows = getRows();

    for (const row of rows) {
      const item = getRowData(row);

      if (!item.text || !item.fingerprint) continue;

      if (fingerprints.has(item.fingerprint)) {
        duplicates.push(item);
        continue;
      }

      fingerprints.add(item.fingerprint);

      if (item.ageMinutes !== null && item.ageMinutes > timeLimit) {
        tooOld.push(item);
        continue;
      }

      if (item.ageMinutes === null) {
        unknownAge.push(item);
      }

      candidates.push(item);

      if (candidates.length >= maxCandidates) break;
    }

    if (candidates.length >= maxCandidates) break;

    const before = scroller.scrollTop;
    const amount = Math.max(250, scroller.clientHeight * 0.75);

    scroller.scrollTop = Math.min(
      scroller.scrollHeight,
      before + amount
    );

    await sleep(180);

    if (scroller.scrollTop === before) break;
  }

  scroller.scrollTop = 0;
  await sleep(200);

  const inspected = [];

  for (let index = 0; index < candidates.length; index++) {
    const candidate = candidates[index];

    const row = await findRow(candidate.key, scroller);

    if (!row) {
      inspected.push({
        ...candidate,
        success: false,
        message: "Строка больше не найдена в текущем списке."
      });
      continue;
    }

    const previousId = getOfferId();
    const previousSignature = getPanelSignature();

    row.scrollIntoView({
      block: "center",
      behavior: "instant"
    });

    await sleep(100);

    const clickTarget = row.children[1] || row;
    clickTarget.click();

    const details = await readDetails(
      candidate,
      previousId,
      previousSignature
    );

    inspected.push({
      ...candidate,
      ...details
    });

    if (config.progress) {
      config.progress(index + 1, candidates.length);
    }
  }

  scroller.scrollTop = originalScroll;

  return {
    success: true,
    inspected,
    duplicates: duplicates.length,
    tooOld: tooOld.length,
    unknownAge: unknownAge.length,
    visibleRows: getRows().length,
    totalCandidates: candidates.length
  };
}

function createCard(item, index) {
  const card = document.createElement("div");
  card.className = "offer-item";

  const heading = document.createElement("div");
  heading.className = "offer-route";
  heading.textContent = item.email
    ? item.email
    : "Контакт не найден";

  const meta = document.createElement("div");
  meta.className = "offer-meta";
  meta.style.whiteSpace = "pre-wrap";

  const lines = [
    `Оферта: ${item.id || "ID не определён"}`,
    `Возраст: ${item.ageText || "не распознан"}`,
    `Маршрут / строка: ${item.text}`,
    item.phone ? `Телефон: ${item.phone}` : "",
    item.cargo?.vehicle ? `Тип машины: ${item.cargo.vehicle}` : "",
    item.cargo?.weight ? `Вес: ${item.cargo.weight}` : "",
    item.cargo?.length ? `Длина: ${item.cargo.length}` : "",
    item.message || "",
    item.details ? `\nДЕТАЛИ ПАНЕЛИ:\n${item.details.slice(0, 1200)}` : ""
  ].filter(Boolean);

  meta.textContent = lines.join("\n");

  const controls = document.createElement("div");
  controls.className = "selection-actions";

  const label = document.createElement("label");
  label.style.display = "flex";
  label.style.alignItems = "center";
  label.style.gap = "8px";

  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = selected.has(index);
  checkbox.disabled = !item.matched;

  checkbox.addEventListener("change", () => {
    if (checkbox.checked) selected.add(index);
    else selected.delete(index);

    updateStats();
  });

  const labelText = document.createElement("span");
  labelText.textContent = item.matched
    ? "Включить в выбранные"
    : "Не прошла проверку";

  label.append(checkbox, labelText);
  controls.appendChild(label);

  card.append(heading, meta, controls);

  return card;
}

function displayResults() {
  offersList.replaceChildren();

  if (!results.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "Подходящие оферты не найдены.";
    offersList.appendChild(empty);
    updateStats();
    return;
  }

  results.forEach((item, index) => {
    offersList.appendChild(createCard(item, index));
  });

  updateStats();
}

async function analyze() {
  if (scanning) return;

  scanning = true;
  analyzeBtn.disabled = true;
  analyzeBtn.textContent = "Analyzing...";

  results = [];
  selected.clear();
  offersList.replaceChildren();

  scannedCount.textContent = "0";
  duplicateCount.textContent = "0";
  blacklistCount.textContent = "0";
  matchedCount.textContent = "0";
  selectedCount.textContent = "0 selected";

  selectAllBtn.disabled = true;
  clearSelectionBtn.disabled = true;
  prepareBtn.disabled = true;

  try {
    setStatus("Подключаемся к B2P...");

    const tab = await getActiveB2PTab();
    const local = await getLocalData();

    const config = {
      limit: getOfferLimit(),
      timeLimit: getTimeLimit()
    };

    setStatus("Быстро сканируем список и отбираем кандидатов...");

    const execution = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: scanB2PPage,
      args: [config]
    });

    const pageResult = execution?.[0]?.result;

    if (!pageResult?.success) {
      throw new Error("Не удалось получить результаты сканирования B2P.");
    }

    duplicateCount.textContent = String(pageResult.duplicates);

    const inspected = pageResult.inspected || [];
    const output = [];
    let blockedCount = 0;

    for (const item of inspected) {
      const email = String(item.email || "").trim().toLowerCase();

      const isBlocked = email && local.blocked.has(email);

      const alreadySeen =
        (item.id && local.seen.has(`id:${item.id}`)) ||
        (item.fingerprint && local.seen.has(`row:${item.fingerprint}`));

      const historyMatch = item.id && local.offers[item.id];

      const matched = Boolean(
        item.success &&
        email &&
        !isBlocked &&
        !alreadySeen &&
        !historyMatch
      );

      if (isBlocked) blockedCount++;

      output.push({
        ...item,
        email,
        matched,
        reason: !item.success
          ? item.message
          : isBlocked
            ? "Контакт находится в чёрном списке."
            : alreadySeen
              ? "Эта оферта уже анализировалась."
              : historyMatch
                ? "Оферта уже присутствует в истории."
                : !email
                  ? "Не удалось определить email."
                  : "Подходит для ручной проверки."
      });
    }

    results = output;

    blacklistCount.textContent = String(blockedCount);

    scannedCount.textContent = String(
      inspected.filter(x => x.success).length
    );

    matchedCount.textContent = String(
      results.filter(x => x.matched).length
    );

    const seen = new Set(local.seen);

    for (const item of inspected) {
      if (item.id) seen.add(`id:${item.id}`);
      if (item.fingerprint) seen.add(`row:${item.fingerprint}`);
    }

    await chrome.storage.local.set({
      lingoSpamExSeen: [...seen].slice(-1000)
    });

    displayResults();

    const unknownMessage = pageResult.unknownAge
      ? ` Не распознано время у ${pageResult.unknownAge} строк.`
      : "";

    setStatus(
      `Проверено: ${inspected.length}. ` +
      `Дубли: ${pageResult.duplicates}. ` +
      `Слишком старые: ${pageResult.tooOld}. ` +
      `Подходящие: ${results.filter(x => x.matched).length}.` +
      unknownMessage
    );

    outreachStatus.textContent =
      "Выбери подходящие оферты для следующего этапа проверки.";
  } catch (error) {
    console.error("LINGO SpamEX:", error);
    setStatus(error.message || "Ошибка анализа.");
  } finally {
    scanning = false;
    analyzeBtn.disabled = false;
    analyzeBtn.textContent = "Start analysis";
    updateStats();
  }
}

analyzeBtn.addEventListener("click", analyze);

selectAllBtn.addEventListener("click", () => {
  results.forEach((item, index) => {
    if (item.matched) selected.add(index);
  });

  displayResults();
});

clearSelectionBtn.addEventListener("click", () => {
  selected.clear();
  displayResults();
});

prepareBtn.addEventListener("click", () => {
  const chosen = [...selected]
    .map(index => results[index])
    .filter(item => item?.matched);

  if (!chosen.length) {
    outreachStatus.textContent = "Нет выбранных подходящих оферт.";
    return;
  }

  outreachStatus.textContent =
    `Выбрано ${chosen.length} оферт. ` +
    "Проверка результатов завершена. Подготовка индивидуальных сообщений будет подключена следующим этапом.";
});

updateStats();
