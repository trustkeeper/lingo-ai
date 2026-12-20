// LINGO AI — Outlook Web compose/send content script (v1.3.2)
// The background opens Outlook's supported compose deeplink with To/Subject/Body prefilled.
// This script verifies the exact draft before clicking Send. It never sends on page load.

(() => {
  if (window.__LINGO_OUTLOOK_SEND_LOADED__) return;
  window.__LINGO_OUTLOOK_SEND_LOADED__ = true;

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
  let activeBatchId = "";
  let cancelRequested = false;
  let singleSendRunning = false;

  const clean = value => String(value || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  const normalizeEmail = value => String(value || "").trim().toLowerCase().replace(/^mailto:/, "");
  const normalizeText = value => clean(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const visible = element => !!element && element.isConnected && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";

  const SUBJECT_RE = /subject|add a subject|temat|dodaj temat|objet|betreff|onderwerp|oggetto|asunto|тема/;
  const BODY_RE = /message body|body of the message|treść wiadomości|tresc wiadomosci|wiadomość|wiadomosc|corps du message|nachrichtentext|текст сообщения|тело сообщения|текст повідомлення|тіло повідомлення/;
  const SUCCESS_RE = /message sent|message has been sent|your message (?:was )?sent|mail sent|sent successfully|wiadomosc zostala wyslana|wiadomosc wyslana|wyslano|wyslano wiadomosc|votre message a ete envoye|message envoye|nachricht wurde gesendet|nachricht gesendet|сообщение отправлено|письмо отправлено|повідомлення надіслано|повідомлення відправлено|лист надіслано|лист відправлено|надіслано/i;

  function labelOf(element) {
    return clean([
      element?.getAttribute?.("aria-label"), element?.getAttribute?.("title"),
      element?.getAttribute?.("data-automationid"), element?.getAttribute?.("data-testid"),
      element?.innerText, element?.textContent
    ].filter(Boolean).join(" ")).toLowerCase();
  }

  function findSubjectInput(root = document) {
    const candidates = [...root.querySelectorAll('input:not([type="hidden"]),textarea,[role="textbox"]')].filter(visible);
    return candidates.find(element => SUBJECT_RE.test([
      element.getAttribute("aria-label"), element.getAttribute("placeholder"),
      element.getAttribute("name"), element.getAttribute("data-testid"),
      element.getAttribute("data-automationid")
    ].filter(Boolean).join(" ").toLowerCase())) || null;
  }

  function findBodyEditor(root = document) {
    const candidates = [...root.querySelectorAll('[contenteditable="true"],[role="textbox"],textarea')].filter(visible);
    const explicit = candidates.filter(element => {
      const label = [element.getAttribute("aria-label"), element.getAttribute("data-testid"),
        element.getAttribute("data-automationid"), element.getAttribute("placeholder")].filter(Boolean).join(" ").toLowerCase();
      return BODY_RE.test(label);
    });
    if (explicit.length) return explicit.at(-1);
    return candidates.filter(element => {
      const label = labelOf(element);
      return (element.getAttribute("contenteditable") === "true" || element.getAttribute("role") === "textbox") &&
        !/search|recipient|subject|\bto\b|кому/i.test(label);
    }).at(-1) || null;
  }

  function commonAncestor(first, second) {
    const ancestors = new Set();
    for (let node = first; node; node = node.parentElement) ancestors.add(node);
    for (let node = second; node; node = node.parentElement) if (ancestors.has(node)) return node;
    return document.body;
  }

  function findComposerParts() {
    const subject = findSubjectInput();
    if (!subject) return null;
    const preferredRoot = subject.closest('[role="dialog"]') ||
      subject.closest('[data-automationid*="compose" i]') ||
      subject.closest('[data-testid*="compose" i]') ||
      subject.closest('[class*="compose" i]');
    const body = findBodyEditor(preferredRoot || document) || (preferredRoot ? findBodyEditor(document) : null);
    if (!body) return null;
    const root = preferredRoot || commonAncestor(subject, body);
    return { root, subject, body };
  }

  function findSendButton(root) {
    if (!root || !root.querySelectorAll) return null;
    const candidates = [...root.querySelectorAll('button,[role="button"],[data-automationid],[data-testid]')].filter(visible);
    // Outlook's Polish UI labels the primary action "Wyślij". Match the exact
    // primary action, not the adjacent dropdown or a toolbar elsewhere on the page.
    const exact = candidates.find(element => {
      const automation = normalizeText(`${element.getAttribute("data-automationid") || ""} ${element.getAttribute("data-testid") || ""}`);
      const label = normalizeText(labelOf(element));
      return /sendbutton|sendmail|send-message/.test(automation) ||
        /^(wyslij|send|envoyer|senden|verzenden|invia|enviar)$/.test(label);
    });
    if (exact) return exact;
    return candidates.find(element => {
      const label = normalizeText(labelOf(element));
      return /(^|\s)(wyslij|send|envoyer|senden|verzenden|invia|enviar)(\s|$)/.test(label) &&
        !/later|schedule|zaplanuj|pozniej/.test(label);
    }) || null;
  }

  function buttonCenter(element) {
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  }

  function recipientText(root) {
    const chunks = [root.innerText || root.textContent || ""];
    for (const element of root.querySelectorAll("[title],[aria-label],[data-email],[data-address],[email],input")) {
      chunks.push([
        element.getAttribute("title"), element.getAttribute("aria-label"),
        element.getAttribute("data-email"), element.getAttribute("data-address"),
        element.getAttribute("email"), element.value
      ].filter(Boolean).join(" "));
    }
    return chunks.join(" ").toLowerCase();
  }

  function recipientIsVerified(root, email) {
    const expected = normalizeEmail(email);
    const text = `${recipientText(root)} ${recipientText(document)}`;
    return text.includes(expected);
  }

  function fieldText(element) {
    return clean(element?.innerText || element?.textContent || element?.value || "");
  }

  function visibleSuccessToast() {
    const selectors = '[role="alert"],[role="status"],[aria-live],[data-automationid*="toast" i],[data-testid*="toast" i],[class*="toast" i],[class*="MessageBar"]';
    const alerts = [...document.querySelectorAll(selectors)].filter(visible);
    return alerts.map(element => clean(element.innerText || element.textContent))
      .filter(text => text.length > 0 && text.length <= 260 && SUCCESS_RE.test(normalizeText(text)))
      .sort((a, b) => a.length - b.length)[0] || "";
  }

  async function reportStage(stage, detail, index = 0, total = 0, email = "") {
    try {
      await chrome.runtime.sendMessage({ type: "LINGO_OUTLOOK_STAGE", batchId: activeBatchId, stage, detail, index, total, email });
    } catch (error) { /* Status reporting must not stop a message already submitted. */ }
  }

  async function reportProgress(payload) {
    try {
      const response = await chrome.runtime.sendMessage({ type: "LINGO_OUTLOOK_PROGRESS", ...payload });
      return response?.ok === true;
    } catch (error) { return false; }
  }

  function cancellationError() {
    const error = new Error("Batch stopped by user before this message was sent.");
    error.name = "LINGOCancelledError";
    return error;
  }

  function throwIfCancelled() {
    if (cancelRequested) throw cancellationError();
  }

  async function waitFor(getValue, timeoutMs, intervalMs = 250, checkCancel = true) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (checkCancel) throwIfCancelled();
      const value = getValue();
      if (value) return value;
      await sleep(intervalMs);
    }
    return null;
  }

  function pageDiagnostic() {
    return clean(document.body?.innerText).slice(0, 220) || document.title || location.href;
  }

  async function sendOne(message) {
    const { batchId, index, total, offer } = message;
    const email = normalizeEmail(offer?.email);
    const fingerprint = String(offer?.fingerprint || "");
    const offerId = String(offer?.id || "");
    let safetyLockSaved = false;
    let sendClicked = false;

    if (!EMAIL_RE.test(email)) { singleSendRunning = false; return { status: "failed_before_send", reason: "The recipient email address is invalid." }; }
    if (!offerId || !fingerprint || !offer?.subject || !offer?.body || !offer?.loading || !offer?.unloading) {
      singleSendRunning = false;
      return { status: "failed_before_send", reason: "The selected offer is missing verified recipient, route, subject, or message data." };
    }

    activeBatchId = String(batchId || "");
    cancelRequested = false;

    try {
      throwIfCancelled();
      await reportStage("checking_prefilled_message", `Waiting for Outlook to load the message for ${email}…`, index, total, email);
      const parts = await waitFor(findComposerParts, 35000, 300);
      if (!parts) {
        return {
          status: "failed_before_send",
          reason: `Outlook opened, but its compose fields were not detected. Nothing was sent. Page: ${pageDiagnostic()}`
        };
      }

      throwIfCancelled();
      await reportStage("verifying_recipient", `Verifying recipient ${email}…`, index, total, email);
      const recipientReady = await waitFor(() => recipientIsVerified(parts.root, email), 10000, 250);
      if (!recipientReady) {
        return { status: "failed_before_send", reason: `Outlook did not confirm the exact recipient ${email}. Nothing was sent.` };
      }

      const expectedSubject = clean(offer.subject);
      const actualSubject = clean(parts.subject.value || parts.subject.innerText || parts.subject.textContent);
      if (actualSubject !== expectedSubject) {
        return {
          status: "failed_before_send",
          reason: `Outlook subject did not match the prepared subject. Expected: ${expectedSubject}. Found: ${actualSubject || "(empty)"}. Nothing was sent.`
        };
      }

      const expectedBody = normalizeText(offer.body);
      const actualBody = normalizeText(fieldText(parts.body));
      if (!actualBody || !actualBody.includes(expectedBody)) {
        return {
          status: "failed_before_send",
          reason: "Outlook did not retain the complete prepared message body. Nothing was sent."
        };
      }

      throwIfCancelled();
      await reportStage("finding_send_button", `Checking the Send button for ${email}…`, index, total, email);
      const sendButton = await waitFor(() => findSendButton(parts.root), 12000, 250);
      if (!sendButton || sendButton.getAttribute("aria-disabled") === "true" || sendButton.disabled) {
        return { status: "failed_before_send", reason: "The primary Outlook Send button (Wyślij) was not found inside the current message or is disabled. Nothing was sent." };
      }
      const point = buttonCenter(sendButton);
      if (!point) return { status: "failed_before_send", reason: "The Outlook Send button has no visible click area. Nothing was sent." };

      throwIfCancelled();
      safetyLockSaved = await reportProgress({
        batchId, index, total, offerId, email, fingerprint, status: "sending"
      });
      if (!safetyLockSaved) {
        return { status: "failed_before_send", reason: "LINGO could not save the duplicate-protection lock. The email was not sent." };
      }

      throwIfCancelled();
      await reportStage("ready_to_send", `Recipient and message verified. Performing a browser-level click on Wyślij for ${email}…`, index, total, email);
      const clickResult = await chrome.runtime.sendMessage({
        type: "LINGO_OUTLOOK_CDP_CLICK_SEND", x: point.x, y: point.y
      });
      if (!clickResult?.ok) {
        await reportProgress({ batchId, index, total, offerId, email, fingerprint, status: "cancelled_before_send" });
        safetyLockSaved = false;
        return { status: "failed_before_send", reason: clickResult?.error || "Chrome could not perform the real click. The message remains unsent." };
      }
      sendClicked = true;
      await reportStage("waiting_for_confirmation", `Real Send-button click performed. Waiting for Outlook to finish sending to ${email}…`, index, total, email);

      const confirmation = await waitFor(() => {
        const toast = visibleSuccessToast();
        if (toast) return toast;
        if (!parts.subject.isConnected || !parts.body.isConnected) return "Outlook closed the compose form after sending";
        return "";
      }, 30000, 300, false);
      if (!confirmation) {
        const reason = "The browser-level Send click was performed, but Outlook did not confirm the send or close the compose form within 30 seconds. Automatic retry is blocked. Check Sent Items.";
        await reportProgress({ batchId, index, total, offerId, email, fingerprint, status: "uncertain", reason });
        return { status: "uncertain", reason };
      }

      return { status: "sent", confirmation };
    } catch (error) {
      if (sendClicked) {
        const reason = `Send was clicked, but the result could not be verified: ${error?.message || "unknown error"}. Check Sent Items before retrying.`;
        await reportProgress({ batchId, index, total, offerId, email, fingerprint, status: "uncertain", reason });
        return { status: "uncertain", reason };
      }
      if (safetyLockSaved) {
        await reportProgress({ batchId, index, total, offerId, email, fingerprint, status: "cancelled_before_send" });
      }
      if (error?.name === "LINGOCancelledError") {
        return { status: "cancelled_before_send", reason: error.message };
      }
      return { status: "failed_before_send", reason: error?.message || "Outlook compose failed before sending." };
    } finally {
      activeBatchId = "";
      singleSendRunning = false;
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "LINGO_OUTLOOK_PING") {
      const loginForm = [...document.querySelectorAll('input[name="loginfmt"],input[type="password"],form[action*="login"]')].some(visible) ||
        /login\.microsoftonline\.com|login\.live\.com/i.test(location.hostname);
      const bodyText = clean(document.body?.innerText);
      const pageReady = document.readyState === "complete" && !!document.body && bodyText.length > 10;
      const composeReady = !!findComposerParts();
      sendResponse({
        ok: true,
        scriptLoaded: true,
        pageReady,
        composeReady,
        loginRequired: loginForm,
        title: document.title,
        url: location.href,
        diagnostic: bodyText.slice(0, 180) || document.title || "Outlook is loading"
      });
      return false;
    }

    if (message?.type === "LINGO_OUTLOOK_CANCEL_BATCH") {
      if (message.batchId && activeBatchId && message.batchId !== activeBatchId) {
        sendResponse({ ok: false, error: "The requested batch is not active in this Outlook tab." });
        return false;
      }
      cancelRequested = true;
      sendResponse({ ok: true, message: "Stop request received." });
      return false;
    }

    if (message?.type === "LINGO_OUTLOOK_SEND_ONE") {
      if (singleSendRunning) {
        sendResponse({ status: "failed_before_send", reason: "An Outlook message is already being processed in this tab." });
        return false;
      }
      singleSendRunning = true;
      sendOne(message).then(sendResponse).catch(error => {
        sendResponse({ status: "failed_before_send", reason: error?.message || "Unexpected Outlook compose error." });
      });
      return true;
    }
    return false;
  });
})();
