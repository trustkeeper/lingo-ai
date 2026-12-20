// LINGO AI — Outlook Web sender (v1.3.2)
// The batch is started only by the explicit SEND SELECTED action in the side panel.

const OUTLOOK_BASE = "https://outlook.office.com/";
const OUTLOOK_HOSTS = new Set(["outlook.office.com", "outlook.office365.com"]);
const MAX_OUTREACH_BATCH = 50;
const COOLDOWN_MS = 60 * 60 * 1000;
const STALE_BATCH_MS = 4 * 60 * 1000;
const CANCEL_ACK_MS = 3500;
const CONTENT_READY_TIMEOUT_MS = 35000;
const SINGLE_SEND_TIMEOUT_MS = 60000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function withTimeout(promise, timeoutMs, timeoutValue) {
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve(timeoutValue), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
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

function makeComposeUrl(offer) {
  // Outlook Web treats '+' as a literal plus in some compose deep-link flows.
  // Use encodeURIComponent so spaces are encoded as %20 and real line breaks as %0D%0A.
  const email = normalizeEmail(offer.email);
  const subject = String(offer.subject || "").trim();
  const body = String(offer.body || "").replace(/\r?\n/g, "\r\n").trim();
  const query = [
    `to=${encodeURIComponent(email)}`,
    `subject=${encodeURIComponent(subject)}`,
    `body=${encodeURIComponent(body)}`
  ].join("&");
  return `${OUTLOOK_BASE}mail/deeplink/compose?${query}`;
}


// Performs a real browser-level mouse click on the verified Outlook Send button.
// This is intentionally limited to the active outreach tab and one click per message.
async function clickOutlookSendWithDebugger(tabId, x, y) {
  if (!Number.isInteger(tabId) || !Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error("Invalid Outlook Send button coordinates.");
  }
  const target = { tabId };
  let attached = false;
  try {
    await chrome.debugger.attach(target, "1.3");
    attached = true;
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
      type: "mouseMoved", x, y, button: "none", pointerType: "mouse"
    });
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
      type: "mousePressed", x, y, button: "left", clickCount: 1, pointerType: "mouse"
    });
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
      type: "mouseReleased", x, y, button: "left", clickCount: 1, pointerType: "mouse"
    });
    return { ok: true };
  } catch (error) {
    throw new Error(`Chrome could not perform the real Send-button click: ${error?.message || String(error)}`);
  } finally {
    if (attached) await chrome.debugger.detach(target).catch(() => {});
  }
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
    detail: String(message.detail || "").slice(0, 280),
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

async function pingOutlookTab(tabId) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type: "LINGO_OUTLOOK_PING" });
  } catch (error) {
    return null;
  }
}

async function waitForOutlookContent(tabId, batchId, timeoutMs = CONTENT_READY_TIMEOUT_MS, index = 0, total = 0, email = "") {
  const started = Date.now();
  let injectionAttemptedForUrl = "";
  let injectionError = "";
  let lastPing = null;
  let lastReportedAt = 0;

  while (Date.now() - started < timeoutMs) {
    if (await isCancelled(batchId)) throw new Error("Batch cancelled before the current email was sent. No new email was sent.");

    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch (error) {
      throw new Error("The separate Outlook tab was closed before sending started. No email was sent.");
    }

    let currentUrl;
    try { currentUrl = new URL(tab.url || OUTLOOK_BASE); }
    catch (error) { await sleep(350); continue; }

    if (!OUTLOOK_HOSTS.has(currentUrl.hostname)) {
      if (/login\.microsoftonline\.com|login\.live\.com/i.test(currentUrl.hostname)) {
        await chrome.tabs.update(tabId, { active: true }).catch(() => {});
        throw new Error("Outlook redirected to Microsoft sign-in in the sender tab. Sign in there, then start the batch again. No email was sent.");
      }
      await sleep(350);
      continue;
    }

    // Declarative content_scripts injection is primary. This is a fallback for a tab
    // that completed navigation before Chrome attached the content script.
    if (tab.status === "complete" && injectionAttemptedForUrl !== tab.url) {
      injectionAttemptedForUrl = tab.url;
      try {
        await chrome.scripting.executeScript({ target: { tabId }, files: ["outlook-send.js"] });
      } catch (error) {
        injectionError = error?.message || String(error);
      }
    }

    lastPing = await pingOutlookTab(tabId);
    if (lastPing?.loginRequired) {
      await chrome.tabs.update(tabId, { active: true }).catch(() => {});
      throw new Error("Outlook asks for sign-in in the separate sender tab. Complete sign-in there, then restart. No email was sent.");
    }
    if (lastPing?.scriptLoaded && lastPing?.pageReady) return lastPing;

    if (Date.now() - lastReportedAt >= 2200) {
      const detail = lastPing?.diagnostic ||
        (injectionError ? `Waiting for the Outlook sender script. Injection note: ${injectionError}` : "Waiting for the Outlook page and sender script to connect…");
      await updateActiveBatch(batchId, {
        stage: lastPing?.scriptLoaded ? "loading_compose_page" : "connecting_outlook_sender",
        detail, currentIndex: index, currentEmail: email, total
      });
      await notifySidePanel({
        type: "LINGO_OUTREACH_STAGE_UPDATE", batchId,
        stage: lastPing?.scriptLoaded ? "loading_compose_page" : "connecting_outlook_sender",
        detail, index, total, email
      });
      lastReportedAt = Date.now();
    }
    await sleep(450);
  }

  const diagnostic = lastPing?.diagnostic ? ` Outlook reports: ${lastPing.diagnostic}` : "";
  const injection = injectionError ? ` Script injection note: ${injectionError}` : "";
  throw new Error("The Outlook tab opened, but LINGO's sender script did not become ready. No email was sent." + diagnostic + injection);
}

function isRecentHistoryRecord(record, now = Date.now()) {
  if (!record || !Number.isFinite(Number(record.at))) return false;
  return now - Number(record.at) < COOLDOWN_MS &&
    ["sending", "sent", "uncertain"].includes(String(record.status || "").toLowerCase());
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
      routeFrom: clean(raw?.routeFrom), routeTo: clean(raw?.routeTo),
      subject: clean(raw?.subject), body: String(raw?.body || "").trim()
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
    if (isRecentHistoryRecord(history[fingerprint], now)) {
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

  await notifySidePanel({
    type: "LINGO_OUTREACH_STAGE_UPDATE", batchId, stage: "opening_outlook",
    detail: "Opening a pre-filled Outlook Web message…", index: 0, total: offers.length, email: offers[0].email
  });

  let tabId = null;
  const results = [];
  let sentCount = 0;
  let uncertainCount = 0;
  let errorText = "";
  let cancelled = false;

  try {
    const firstUrl = makeComposeUrl(offers[0]);
    const tab = await chrome.tabs.create({ url: firstUrl, active: false });
    tabId = tab.id;
    if (!tabId) throw new Error("Chrome did not create an Outlook sender tab.");
    await updateActiveBatch(batchId, { tabId, stage: "loading_compose_page", detail: "Opening Outlook's pre-filled message…" });

    for (let index = 0; index < offers.length; index++) {
      const offer = offers[index];
      if (await isCancelled(batchId)) {
        cancelled = true;
        errorText = "Batch stopped. No further emails were started.";
        break;
      }

      if (index > 0) {
        await updateActiveBatch(batchId, {
          stage: "opening_composer", currentIndex: index + 1, currentEmail: offer.email,
          detail: `Opening pre-filled Outlook message ${index + 1}/${offers.length}…`
        });
        await notifySidePanel({
          type: "LINGO_OUTREACH_STAGE_UPDATE", batchId, stage: "opening_composer",
          detail: `Opening pre-filled Outlook message ${index + 1}/${offers.length}…`,
          index: index + 1, total: offers.length, email: offer.email
        });
        await chrome.tabs.update(tabId, { url: makeComposeUrl(offer) });
      }

      try {
        await waitForOutlookContent(tabId, batchId, CONTENT_READY_TIMEOUT_MS, index + 1, offers.length, offer.email);
      } catch (error) {
        errorText = error?.message || "Outlook sender did not become ready.";
        break;
      }
      if (await isCancelled(batchId)) {
        cancelled = true;
        errorText = "Batch stopped before the next email was submitted. No email was sent for this offer.";
        break;
      }

      await updateActiveBatch(batchId, {
        stage: "checking_prefilled_message", currentIndex: index + 1,
        currentEmail: offer.email, detail: `Checking recipient and message ${index + 1}/${offers.length}…`
      });
      await notifySidePanel({
        type: "LINGO_OUTREACH_STAGE_UPDATE", batchId, stage: "checking_prefilled_message",
        detail: `Checking pre-filled message ${index + 1}/${offers.length}…`,
        index: index + 1, total: offers.length, email: offer.email
      });

      let response;
      try {
        response = await withTimeout(
          chrome.tabs.sendMessage(tabId, {
            type: "LINGO_OUTLOOK_SEND_ONE", batchId,
            index: index + 1, total: offers.length, offer
          }),
          SINGLE_SEND_TIMEOUT_MS,
          {
            status: "uncertain",
            reason: "Outlook did not return a result within 60 seconds. Check Sent Items before retrying."
          }
        );
      } catch (error) {
        const current = await getActiveBatch();
        const mayHaveClickedSend = current?.stage === "waiting_for_confirmation";
        response = mayHaveClickedSend
          ? { status: "uncertain", reason: "The Outlook connection was interrupted while waiting for send confirmation. Check Sent Items before retrying." }
          : { status: "failed_before_send", reason: `Could not communicate with the Outlook compose page: ${error?.message || "unknown error"}` };
      }

      const resultStatus = String(response?.status || "failed_before_send");
      const record = {
        batchId, index: index + 1, total: offers.length, offerId: offer.id,
        email: offer.email, fingerprint: offer.fingerprint,
        status: resultStatus, reason: String(response?.reason || ""),
        confirmation: String(response?.confirmation || "")
      };
      results.push(record);

      if (resultStatus === "sent") {
        sentCount++;
        await persistOutlookProgress({
          ...record, status: "sent", sent: sentCount
        });
        await updateActiveBatch(batchId, {
          stage: "email_confirmed", currentIndex: index + 1, sent: sentCount,
          detail: `Outlook confirmed ${index + 1}/${offers.length}: ${offer.email}`
        });
        await notifySidePanel({
          type: "LINGO_OUTREACH_STAGE_UPDATE", batchId, stage: "email_confirmed",
          detail: `Outlook confirmed ${index + 1}/${offers.length}.`,
          index: index + 1, total: offers.length, email: offer.email
        });
        if (await isCancelled(batchId)) {
          cancelled = true;
          errorText = "The current email was confirmed. Batch stopped before the next email.";
          break;
        }
        await sleep(900);
        continue;
      }

      if (resultStatus === "uncertain") {
        uncertainCount++;
        await persistOutlookProgress({ ...record, status: "uncertain", sent: sentCount });
        errorText = record.reason || "The send result is uncertain. Check Outlook Sent Items before retrying.";
      } else if (resultStatus === "cancelled_before_send") {
        await persistOutlookProgress({ ...record, status: "cancelled_before_send", sent: sentCount });
        cancelled = true;
        errorText = record.reason || "Batch stopped before this email was sent.";
      } else {
        errorText = record.reason || "Outlook could not prepare the message. No email was sent for this offer.";
        await notifySidePanel({
          type: "LINGO_OUTREACH_STAGE_UPDATE", batchId, stage: "send_error",
          detail: errorText, index: index + 1, total: offers.length, email: offer.email
        });
      }
      break;
    }

    const ok = sentCount === offers.length && !cancelled && uncertainCount === 0 && !errorText;
    await writeLastStatus(batchId, {
      startedAt: now, finishedAt: Date.now(), total: offers.length, sent: sentCount,
      status: ok ? "completed" : cancelled ? "cancelled" : uncertainCount ? "uncertain" : "stopped",
      error: errorText, tabId
    });
    sendResponse({
      ok, cancelled, stopped: !ok, results, sent: sentCount, uncertain: uncertainCount,
      error: errorText, skipped, tabId
    });
  } catch (error) {
    errorText = error?.message || "Outlook error";
    await writeLastStatus(batchId, {
      startedAt: now, finishedAt: Date.now(), total: offers.length, sent: sentCount,
      status: uncertainCount ? "uncertain" : "error", error: errorText, tabId
    });
    sendResponse({ ok: false, error: errorText, skipped, results, sent: sentCount, uncertain: uncertainCount, tabId });
  } finally {
    const current = await getActiveBatch().catch(() => null);
    if (current?.batchId === batchId) await chrome.storage.local.remove("lingoOutreachActiveBatch").catch(() => {});
    cancelRequests.delete(batchId);
  }
}

async function cancelOutlookBatch() {
  const active = await getActiveBatch();
  if (!active) return { ok: true, active: false, message: "No active Outlook batch." };

  cancelRequests.add(active.batchId);
  await updateActiveBatch(active.batchId, {
    cancelRequested: true, stage: "stopping",
    detail: "Stop requested. The current email will finish only if Send has already been clicked."
  });
  await notifySidePanel({
    type: "LINGO_OUTREACH_STAGE_UPDATE", batchId: active.batchId,
    stage: "stopping", detail: "Stop requested. No further email will start after the current one.",
    index: Number(active.currentIndex || 0), total: Number(active.total || 0), email: active.currentEmail || ""
  });

  if (!active.tabId) {
    await chrome.storage.local.remove("lingoOutreachActiveBatch");
    await writeLastStatus(active.batchId, {
      finishedAt: Date.now(), status: "interrupted", sent: Number(active.sent || 0),
      total: Number(active.total || 0),
      error: "The batch was stopped before the Outlook tab was created."
    });
    return { ok: true, active: false, message: "Batch stopped before opening Outlook." };
  }

  try {
    const response = await withTimeout(
      chrome.tabs.sendMessage(active.tabId, { type: "LINGO_OUTLOOK_CANCEL_BATCH", batchId: active.batchId }),
      CANCEL_ACK_MS,
      null
    );
    if (response?.ok) return { ok: true, active: true, message: "Stop request received. LINGO will not start the next email." };
  } catch (error) {
    // The compose tab may be navigating between messages.
  }

  try { await chrome.tabs.remove(active.tabId); } catch (error) { /* Tab may already be closed. */ }
  await chrome.storage.local.remove("lingoOutreachActiveBatch");
  await writeLastStatus(active.batchId, {
    finishedAt: Date.now(), status: "interrupted", sent: Number(active.sent || 0),
    total: Number(active.total || 0),
    error: "The separate Outlook sender tab was stopped. Check Sent Items before retrying the current offer."
  });
  return { ok: true, active: false, message: "Sender tab stopped. Check Sent Items before retrying the current offer." };
}

chrome.runtime.onInstalled.addListener(() => {
  console.log("LINGO AI Extension installed — Outlook Web sender v1.3.2");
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
    error: "The Outlook sender tab was closed. Check Sent Items before retrying the current email."
  }).catch(() => {});
  await notifySidePanel({
    type: "LINGO_OUTREACH_STAGE_UPDATE", batchId: active.batchId, stage: "interrupted",
    detail: "Outlook sender tab closed. Check Sent Items before retrying.",
    index: Number(active.currentIndex || 0), total: Number(active.total || 0), email: active.currentEmail || ""
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "LINGO_OPEN_OUTLOOK") {
    chrome.tabs.create({ url: OUTLOOK_BASE + "mail/", active: true })
      .then(() => sendResponse({ success: true }))
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }


  if (message?.type === "LINGO_OUTLOOK_CDP_CLICK_SEND") {
    const tabId = sender?.tab?.id;
    clickOutlookSendWithDebugger(tabId, Number(message.x), Number(message.y))
      .then(sendResponse)
      .catch(error => sendResponse({ ok: false, error: error?.message || "Chrome debugger click failed." }));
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
