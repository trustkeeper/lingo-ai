const OUTLOOK_URL = "https://outlook.office.com/mail/";
const OUTLOOK_HOSTS = new Set(["outlook.office.com", "outlook.office365.com"]);
const MAX_OUTREACH_BATCH = 30;
const COOLDOWN_MS = 60 * 60 * 1000;
const STALE_BATCH_MS = 4 * 60 * 1000;
const CANCEL_ACK_MS = 3500;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const cancelRequests = new Set();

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
  return set.has(normalized) || (domainEntry && set.has(domainEntry));
}

function isOnCooldown(record, now = Date.now()) {
  if (!record || !Number.isFinite(Number(record.at))) return false;
  return now - Number(record.at) < COOLDOWN_MS &&
    ["sending", "sent", "uncertain"].includes(String(record.status || "").toLowerCase());
}

async function notifySidePanel(message) {
  try { await chrome.runtime.sendMessage(message); } catch (error) { /* Side panel may be closed. */ }
}

async function getActiveBatch() {
  const stored = await chrome.storage.local.get("lingoOutreachActiveBatch");
  return stored.lingoOutreachActiveBatch || null;
}

async function updateActiveBatch(batchId, patch) {
  const active = await getActiveBatch();
  if (!active || active.batchId !== batchId) return null;
  const updated = { ...active, ...patch, lastActivityAt: Date.now() };
  await chrome.storage.local.set({ lingoOutreachActiveBatch: updated });
  return updated;
}

async function writeLastStatus(batchId, data) {
  const stored = await chrome.storage.local.get("lingoOutreachLastStatus");
  const previous = stored.lingoOutreachLastStatus || {};
  if (previous.batchId && previous.batchId !== batchId && data.force !== true) return;
  const next = { ...previous, ...data, batchId, updatedAt: Date.now() };
  delete next.force;
  await chrome.storage.local.set({ lingoOutreachLastStatus: next });
}

async function persistOutlookProgress(message) {
  const data = await chrome.storage.local.get(["lingoOutreachHistory", "lingoSpamExBlacklist"]);
  const history = data.lingoOutreachHistory && typeof data.lingoOutreachHistory === "object"
    ? data.lingoOutreachHistory : {};
  const email = normalizeEmail(message.email);
  const fingerprint = typeof message.fingerprint === "string" && message.fingerprint ? message.fingerprint : "";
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
  } else if (email && fingerprint && status === "cancelled_before_send") {
    if (history[fingerprint]?.batchId === String(message.batchId || "") && history[fingerprint]?.status === "sending") {
      delete history[fingerprint];
      await chrome.storage.local.set({ lingoOutreachHistory: history });
    }
  }

  if (message.batchId) {
    const active = await getActiveBatch();
    const nextSent = Number.isFinite(Number(message.sent))
      ? Number(message.sent)
      : status === "sent" ? Number(active?.sent || 0) + 1 : Number(active?.sent || 0);
    await updateActiveBatch(String(message.batchId), {
      stage: status,
      currentIndex: Number(message.index || 0),
      currentEmail: email,
      sent: nextSent
    });
  }

  await notifySidePanel({
    type: "LINGO_OUTREACH_PROGRESS_UPDATE",
    batchId: String(message.batchId || ""),
    index: Number(message.index || 0),
    total: Number(message.total || 0),
    email,
    status,
    reason: String(message.reason || "")
  });
  return { ok: true, blocked: isBlacklisted(email, data.lingoSpamExBlacklist || []) };
}

async function recordOutlookStage(message) {
  const batchId = String(message.batchId || "");
  if (!batchId) return { ok: false };
  const active = await updateActiveBatch(batchId, {
    stage: String(message.stage || "working"),
    detail: String(message.detail || "").slice(0, 240),
    currentIndex: Number(message.index || 0),
    total: Number(message.total || 0),
    currentEmail: normalizeEmail(message.email)
  });
  if (!active) return { ok: false };
  await notifySidePanel({
    type: "LINGO_OUTREACH_STAGE_UPDATE",
    batchId,
    stage: active.stage,
    detail: active.detail || "",
    index: active.currentIndex || 0,
    total: active.total || 0,
    email: active.currentEmail || ""
  });
  return { ok: true };
}

async function isCancelled(batchId) {
  if (cancelRequests.has(batchId)) return true;
  const active = await getActiveBatch();
  return !active || active.batchId !== batchId || active.cancelRequested === true;
}

async function waitForOutlookContent(tabId, batchId, timeoutMs = 45000) {
  const started = Date.now();
  let injectionAttemptedForUrl = "";
  let lastPing = null;

  while (Date.now() - started < timeoutMs) {
    if (await isCancelled(batchId)) throw new Error("Batch cancelled before Outlook became ready. No new email was sent.");

    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch (error) {
      throw new Error("The separate Outlook tab was closed before sending started. No email was sent.");
    }

    let currentUrl;
    try { currentUrl = new URL(tab.url || OUTLOOK_URL); } catch (error) { await sleep(500); continue; }

    if (!OUTLOOK_HOSTS.has(currentUrl.hostname)) {
      if (/login\.microsoftonline\.com|login\.live\.com/i.test(currentUrl.hostname)) {
        await chrome.tabs.update(tabId, { active: true }).catch(() => {});
        throw new Error("Outlook redirected to Microsoft sign-in in the new tab. Complete sign-in there, then start the batch again. No email was sent.");
      }
      await sleep(500);
      continue;
    }

    if (tab.status === "complete" && injectionAttemptedForUrl !== tab.url) {
      await chrome.scripting.executeScript({ target: { tabId }, files: ["outlook-send.js"] });
      injectionAttemptedForUrl = tab.url;
    }

    try {
      lastPing = await chrome.tabs.sendMessage(tabId, { type: "LINGO_OUTLOOK_PING" });
      if (lastPing?.loginRequired) {
        await chrome.tabs.update(tabId, { active: true }).catch(() => {});
        throw new Error("Outlook asks for sign-in in the new tab. Sign in there and restart the batch. No email was sent.");
      }
      if (lastPing?.appReady) return lastPing;
    } catch (error) {
      if (String(error?.message || "").includes("asks for sign-in")) throw error;
      // Content script may still be starting after Outlook's SPA navigation.
    }

    if (Date.now() - started > 3000 && (Date.now() - started) % 4000 < 800) {
      await updateActiveBatch(batchId, {
        stage: "loading_outlook",
        detail: lastPing?.diagnostic || "Waiting for Outlook Web to finish loading…"
      });
      await notifySidePanel({
        type: "LINGO_OUTREACH_STAGE_UPDATE", batchId,
        stage: "loading_outlook", detail: lastPing?.diagnostic || "Waiting for Outlook Web to finish loading…",
        index: 0, total: 0, email: ""
      });
    }
    await sleep(650);
  }

  const diagnostic = lastPing?.diagnostic ? ` Outlook page says: ${lastPing.diagnostic}` : "";
  throw new Error("Outlook Web loaded, but LINGO could not confirm that the mail interface is ready within 45 seconds. No email was sent." + diagnostic);
}

async function runOutlookBatch(rawOffers, sendResponse) {
  const now = Date.now();
  const stored = await chrome.storage.local.get([
    "lingoOutreachActiveBatch", "lingoOutreachHistory", "lingoSpamExBlacklist"
  ]);
  const existing = stored.lingoOutreachActiveBatch;
  if (existing) {
    const lastActivity = Number(existing.lastActivityAt || existing.startedAt || 0);
    if (now - lastActivity <= STALE_BATCH_MS) {
      sendResponse({ ok: false, error: `A batch is already active (${existing.stage || "starting"}). Use STOP BATCH before starting another one.` });
      return;
    }
    await chrome.storage.local.remove("lingoOutreachActiveBatch");
    await writeLastStatus(existing.batchId || "recovered", {
      status: "interrupted", finishedAt: now,
      error: "A previous batch stopped responding. Check Outlook Sent Items before retrying any offer.",
      sent: Number(existing.sent || 0), total: Number(existing.total || 0), force: true
    });
  }

  const history = stored.lingoOutreachHistory && typeof stored.lingoOutreachHistory === "object"
    ? stored.lingoOutreachHistory : {};
  const blacklist = stored.lingoSpamExBlacklist || [];
  const seen = new Set();
  const offers = [];
  const skipped = [];

  for (const raw of rawOffers) {
    const offer = {
      id: String(raw?.id || ""), email: normalizeEmail(raw?.email), company: clean(raw?.company),
      loading: clean(raw?.loading), unloading: clean(raw?.unloading), goods: clean(raw?.goods),
      weight: clean(raw?.weight), length: clean(raw?.length), vehicle: clean(raw?.vehicle),
      french: !!raw?.french, subject: clean(raw?.subject), body: String(raw?.body || "").trim()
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
      skipped.push({ email: offer.email, reason: "Same contact/order was contacted or started within the last 60 minutes" });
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
    sendResponse({ ok: false, error: "There are no eligible offers to send. Check the blacklist, offer details, and 60-minute duplicate protection.", skipped });
    return;
  }
  if (offers.length > MAX_OUTREACH_BATCH) {
    sendResponse({ ok: false, error: `A single batch is limited to ${MAX_OUTREACH_BATCH} emails. Select no more than ${MAX_OUTREACH_BATCH} offers.`, skipped });
    return;
  }

  const batchId = crypto.randomUUID();
  cancelRequests.delete(batchId);
  const active = {
    batchId, startedAt: now, lastActivityAt: now, total: offers.length, sent: 0,
    stage: "opening_outlook", currentIndex: 0, currentEmail: "", cancelRequested: false, tabId: null
  };
  await chrome.storage.local.set({
    lingoOutreachActiveBatch: active,
    lingoOutreachLastStatus: { batchId, startedAt: now, total: offers.length, sent: 0, status: "starting" }
  });
  await notifySidePanel({ type: "LINGO_OUTREACH_STAGE_UPDATE", batchId, stage: "opening_outlook", detail: "Opening a separate Outlook Web tab…", index: 0, total: offers.length, email: "" });

  let tabId = null;
  try {
    const tab = await chrome.tabs.create({ url: OUTLOOK_URL, active: false });
    tabId = tab.id;
    if (!tabId) throw new Error("Chrome did not create an Outlook tab.");
    await updateActiveBatch(batchId, { tabId, stage: "loading_outlook", detail: "Waiting for Outlook Web…" });

    const ping = await waitForOutlookContent(tabId, batchId);
    if (await isCancelled(batchId)) throw new Error("Batch cancelled before any email was sent.");
    await updateActiveBatch(batchId, { stage: "starting_sender", detail: "Outlook is ready. Starting the sender…" });
    await notifySidePanel({ type: "LINGO_OUTREACH_STAGE_UPDATE", batchId, stage: "starting_sender", detail: "Outlook is ready. Starting the sender…", index: 0, total: offers.length, email: "" });

    const response = await chrome.tabs.sendMessage(tabId, {
      type: "LINGO_OUTLOOK_RUN_BATCH", batchId, offers
    });
    const result = response && typeof response === "object"
      ? response : { ok: false, error: "Outlook did not return a batch result." };
    const sent = Number(result.sent || 0);
    const uncertain = Number(result.uncertain || 0);

    await writeLastStatus(batchId, {
      startedAt: now, finishedAt: Date.now(), total: offers.length, sent,
      status: result.ok ? "completed" : result.cancelled ? "cancelled" : uncertain ? "uncertain" : "stopped",
      error: String(result.error || ""), tabId
    });
    sendResponse({ ...result, skipped, tabId });
  } catch (error) {
    const current = await getActiveBatch();
    const sent = Number(current?.sent || 0);
    await writeLastStatus(batchId, {
      startedAt: now, finishedAt: Date.now(), total: offers.length, sent,
      status: "error", error: error?.message || "Outlook error", tabId
    });
    sendResponse({ ok: false, error: error?.message || "Outlook error", skipped, tabId, sent });
  } finally {
    const current = await getActiveBatch();
    if (current?.batchId === batchId) await chrome.storage.local.remove("lingoOutreachActiveBatch");
    cancelRequests.delete(batchId);
  }
}

async function cancelOutlookBatch() {
  const active = await getActiveBatch();
  if (!active) return { ok: true, active: false, message: "No active Outlook batch." };

  cancelRequests.add(active.batchId);
  await updateActiveBatch(active.batchId, { cancelRequested: true, stage: "stopping", detail: "Stop requested. The current email will be allowed to finish safely." });
  await notifySidePanel({
    type: "LINGO_OUTREACH_STAGE_UPDATE", batchId: active.batchId,
    stage: "stopping", detail: "Stop requested. The current email will be allowed to finish safely.",
    index: Number(active.currentIndex || 0), total: Number(active.total || 0), email: active.currentEmail || ""
  });

  if (!active.tabId) {
    // Legacy v1.1 batches did not store their Outlook tab ID. They cannot be
    // controlled safely after an extension reload, so clear the stale lock.
    await chrome.storage.local.remove("lingoOutreachActiveBatch");
    await writeLastStatus(active.batchId, {
      finishedAt: Date.now(), status: "interrupted", sent: Number(active.sent || 0),
      total: Number(active.total || 0),
      error: "A previous version left a stale sending flag. The old batch was cleared; check Sent Items before retrying."
    });
    return { ok: true, active: false, message: "Old stuck status cleared. Check Sent Items before retrying any offer." };
  }

  try {
    const response = await Promise.race([
      chrome.tabs.sendMessage(active.tabId, { type: "LINGO_OUTLOOK_CANCEL_BATCH", batchId: active.batchId }),
      sleep(CANCEL_ACK_MS).then(() => null)
    ]);
    if (response?.ok) return { ok: true, active: true, message: "Stop request received. LINGO will not start the next email." };
  } catch (error) {
    // The sender tab may have been closed already.
  }

  // If the content script does not acknowledge the stop, close only the separate
  // Outlook sender tab. A 'sending' history lock is kept to prevent blind retries.
  try { await chrome.tabs.remove(active.tabId); } catch (error) { /* Tab may already be closed. */ }
  await chrome.storage.local.remove("lingoOutreachActiveBatch");
  await writeLastStatus(active.batchId, {
    finishedAt: Date.now(), status: "interrupted", sent: Number(active.sent || 0),
    total: Number(active.total || 0),
    error: "Sender tab was stopped. Check Outlook Sent Items for the current email before retrying."
  });
  return { ok: true, active: false, message: "Sender stopped. Check Sent Items before retrying the current offer." };
}

chrome.runtime.onInstalled.addListener(() => {
  console.log("LINGO AI Extension installed");
});

chrome.action.onClicked.addListener(async tab => {
  if (!tab.id) return;
  try { await chrome.sidePanel.open({ tabId: tab.id }); }
  catch (error) { console.error("LINGO side panel error:", error); }
});

chrome.tabs.onRemoved.addListener(async tabId => {
  const active = await getActiveBatch().catch(() => null);
  if (!active || Number(active.tabId) !== Number(tabId)) return;
  cancelRequests.add(active.batchId);
  await chrome.storage.local.remove("lingoOutreachActiveBatch").catch(() => {});
  await writeLastStatus(active.batchId, {
    finishedAt: Date.now(), status: "interrupted", sent: Number(active.sent || 0),
    total: Number(active.total || 0),
    error: "The Outlook sender tab was closed. Check Sent Items before retrying the current offer."
  }).catch(() => {});
  await notifySidePanel({ type: "LINGO_OUTREACH_STAGE_UPDATE", batchId: active.batchId, stage: "interrupted", detail: "Outlook sender tab closed. Check Sent Items before retrying.", index: Number(active.currentIndex || 0), total: Number(active.total || 0), email: active.currentEmail || "" });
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

  if (message?.type === "LINGO_OUTLOOK_STAGE") {
    recordOutlookStage(message)
      .then(sendResponse)
      .catch(error => sendResponse({ ok: false, error: error?.message || "Could not record sender stage." }));
    return true;
  }

  if (message?.type === "LINGO_OUTLOOK_CANCEL_BATCH") {
    cancelOutlookBatch()
      .then(sendResponse)
      .catch(error => sendResponse({ ok: false, error: error?.message || "Could not stop the Outlook batch." }));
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
