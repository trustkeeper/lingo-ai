const OUTLOOK_URL = "https://outlook.office.com/mail/";
const OUTLOOK_HOSTS = new Set(["outlook.office.com", "outlook.office365.com"]);
const MAX_OUTREACH_BATCH = 30;
const COOLDOWN_MS = 60 * 60 * 1000;
const ACTIVE_BATCH_STALE_MS = 30 * 60 * 1000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function clean(value) {
  return String(value || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function norm(value) {
  return clean(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[.,;:()[\]{}]/g, " ").replace(/\s+/g, " ").trim();
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase().replace(/^mailto:/, "");
}

function validEmail(value) {
  return /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(normalizeEmail(value));
}

function outreachFingerprint(offer) {
  const email = normalizeEmail(offer.email);
  const loading = norm(offer.loading);
  const unloading = norm(offer.unloading);
  const goods = norm(offer.goods);
  const fallback = `offer:${norm(offer.id)}`;
  return JSON.stringify([email, loading, unloading, goods || fallback]);
}

function isBlacklisted(email, entries) {
  const normalized = normalizeEmail(email);
  if (!normalized) return false;
  const at = normalized.lastIndexOf("@");
  const domainEntry = at >= 0 ? "@" + normalized.slice(at + 1) : "";
  const set = new Set((entries || []).map(value => String(value || "").trim().toLowerCase()));
  return set.has(normalized) || set.has(norm(normalized)) ||
    (domainEntry && (set.has(domainEntry) || set.has(norm(domainEntry))));
}

function isOnCooldown(record, now = Date.now()) {
  if (!record || !Number.isFinite(Number(record.at))) return false;
  const status = String(record.status || "").toLowerCase();
  return now - Number(record.at) < COOLDOWN_MS && ["sending", "sent", "uncertain"].includes(status);
}

async function waitForOutlookContent(tabId, timeoutMs = 60000) {
  const started = Date.now();
  let loginWasSeen = false;
  while (Date.now() - started < timeoutMs) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (!tab || !OUTLOOK_HOSTS.has(new URL(tab.url || OUTLOOK_URL).hostname)) {
        await sleep(500);
        continue;
      }
      const response = await chrome.tabs.sendMessage(tabId, { type: "LINGO_OUTLOOK_PING" });
      if (response?.loginRequired) loginWasSeen = true;
      if (response?.appReady) return response;
    } catch (error) {
      // The Outlook page may still be loading or redirecting between hosts.
    }
    await sleep(750);
  }
  if (loginWasSeen) {
    throw new Error("Outlook Web is asking for sign-in in the new background tab. Sign in there once, then start the batch again. No message was sent.");
  }
  throw new Error("Outlook Web did not finish loading its mail interface within 60 seconds. No message was sent.");
}

async function persistOutlookProgress(message) {
  const data = await chrome.storage.local.get(["lingoOutreachHistory", "lingoSpamExBlacklist"]);
  const history = data.lingoOutreachHistory && typeof data.lingoOutreachHistory === "object"
    ? data.lingoOutreachHistory : {};
  const blacklist = data.lingoSpamExBlacklist || [];
  const email = normalizeEmail(message.email);
  const fingerprint = typeof message.fingerprint === "string" && message.fingerprint
    ? message.fingerprint : "";
  const status = String(message.status || "");

  if (email && fingerprint && ["sending", "sent", "uncertain"].includes(status)) {
    history[fingerprint] = {
      email,
      offerId: String(message.offerId || ""),
      batchId: String(message.batchId || ""),
      at: Date.now(),
      status
    };
    const entries = Object.entries(history).sort((a, b) => Number(b[1]?.at || 0) - Number(a[1]?.at || 0));
    for (const [key] of entries.slice(500)) delete history[key];
    await chrome.storage.local.set({ lingoOutreachHistory: history });
  }

  const forwarded = {
    type: "LINGO_OUTREACH_PROGRESS_UPDATE",
    batchId: String(message.batchId || ""),
    index: Number(message.index || 0),
    total: Number(message.total || 0),
    email,
    status,
    reason: String(message.reason || "")
  };
  try { await chrome.runtime.sendMessage(forwarded); } catch (error) { /* Side panel may be closed. */ }
  return { ok: true, blocked: isBlacklisted(email, blacklist) };
}

async function runOutlookBatch(rawOffers, sendResponse) {
  const now = Date.now();
  const stored = await chrome.storage.local.get([
    "lingoOutreachActiveBatch",
    "lingoOutreachHistory",
    "lingoSpamExBlacklist"
  ]);
  const active = stored.lingoOutreachActiveBatch;
  if (active && now - Number(active.startedAt || 0) < ACTIVE_BATCH_STALE_MS) {
    sendResponse({ ok: false, error: "An outreach batch is already running. Wait until it finishes before starting another." });
    return;
  }

  const history = stored.lingoOutreachHistory && typeof stored.lingoOutreachHistory === "object"
    ? stored.lingoOutreachHistory : {};
  const blacklist = stored.lingoSpamExBlacklist || [];
  const seen = new Set();
  const offers = [];
  const skipped = [];

  for (const raw of rawOffers) {
    const offer = {
      id: String(raw?.id || ""),
      email: normalizeEmail(raw?.email),
      company: clean(raw?.company),
      loading: clean(raw?.loading),
      unloading: clean(raw?.unloading),
      goods: clean(raw?.goods),
      weight: clean(raw?.weight),
      length: clean(raw?.length),
      vehicle: clean(raw?.vehicle),
      french: !!raw?.french,
      subject: clean(raw?.subject),
      body: String(raw?.body || "").trim()
    };
    const fingerprint = outreachFingerprint(offer);

    if (!offer.id || !validEmail(offer.email) || !offer.loading || !offer.unloading || !offer.subject || !offer.body) {
      skipped.push({ email: offer.email, reason: "Incomplete offer data" });
      continue;
    }
    if (isBlacklisted(offer.email, blacklist)) {
      skipped.push({ email: offer.email, reason: "Blacklisted contact" });
      continue;
    }
    if (isOnCooldown(history[fingerprint], now)) {
      skipped.push({ email: offer.email, reason: "Same contact/order was contacted within the last 60 minutes" });
      continue;
    }
    if (seen.has(fingerprint)) {
      skipped.push({ email: offer.email, reason: "Duplicate offer in this batch" });
      continue;
    }
    seen.add(fingerprint);
    offer.fingerprint = fingerprint;
    offers.push(offer);
  }

  if (!offers.length) {
    sendResponse({
      ok: false,
      error: "There are no eligible offers to send. Check the blacklist, offer details, and 60-minute duplicate protection.",
      skipped
    });
    return;
  }
  if (offers.length > MAX_OUTREACH_BATCH) {
    sendResponse({ ok: false, error: `A single batch is limited to ${MAX_OUTREACH_BATCH} emails. Select no more than ${MAX_OUTREACH_BATCH} offers.`, skipped });
    return;
  }

  const batchId = crypto.randomUUID();
  await chrome.storage.local.set({
    lingoOutreachActiveBatch: { batchId, startedAt: now, total: offers.length },
    lingoOutreachLastStatus: { batchId, startedAt: now, total: offers.length, sent: 0, status: "starting" }
  });

  let tabId = null;
  try {
    const tab = await chrome.tabs.create({ url: OUTLOOK_URL, active: false });
    tabId = tab.id;
    if (!tabId) throw new Error("Chrome did not create an Outlook tab.");

    await waitForOutlookContent(tabId);
    const response = await chrome.tabs.sendMessage(tabId, {
      type: "LINGO_OUTLOOK_RUN_BATCH",
      batchId,
      offers
    });

    const result = response && typeof response === "object"
      ? response
      : { ok: false, error: "Outlook did not return a batch result." };
    const sent = Number(result.sent || 0);
    await chrome.storage.local.set({
      lingoOutreachLastStatus: {
        batchId,
        startedAt: now,
        finishedAt: Date.now(),
        total: offers.length,
        sent,
        status: result.ok ? "completed" : "stopped",
        error: String(result.error || "")
      }
    });
    sendResponse({ ...result, skipped, tabId });
  } catch (error) {
    await chrome.storage.local.set({
      lingoOutreachLastStatus: {
        batchId,
        startedAt: now,
        finishedAt: Date.now(),
        total: offers.length,
        sent: 0,
        status: "error",
        error: error?.message || "Outlook error"
      }
    });
    sendResponse({ ok: false, error: error?.message || "Outlook error", skipped, tabId });
  } finally {
    await chrome.storage.local.remove("lingoOutreachActiveBatch");
  }
}

chrome.runtime.onInstalled.addListener(() => {
  console.log("LINGO AI Extension installed");
});

chrome.action.onClicked.addListener(async tab => {
  if (!tab.id) return;
  try {
    await chrome.sidePanel.open({ tabId: tab.id });
  } catch (error) {
    console.error("LINGO side panel error:", error);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "LINGO_OPEN_OUTLOOK") {
    chrome.tabs.create({ url: OUTLOOK_URL, active: true })
      .then(() => sendResponse({ success: true }))
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "LINGO_OUTLOOK_PROGRESS") {
    persistOutlookProgress(message)
      .then(sendResponse)
      .catch(error => sendResponse({ ok: false, error: error?.message || "Could not save outreach progress." }));
    return true;
  }

  if (message?.type === "LINGO_OUTLOOK_SEND_BATCH") {
    if (!Array.isArray(message.offers) || message.offers.length < 1 || message.offers.length > MAX_OUTREACH_BATCH) {
      sendResponse({ ok: false, error: `Select between 1 and ${MAX_OUTREACH_BATCH} offers for one batch.` });
      return false;
    }
    runOutlookBatch(message.offers, sendResponse).catch(error => {
      sendResponse({ ok: false, error: error?.message || "Could not start Outlook batch." });
    });
    return true;
  }

  return false;
});
