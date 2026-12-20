(() => {
  if (window.__LINGO_OUTLOOK_SEND_LOADED__) return;
  window.__LINGO_OUTLOOK_SEND_LOADED__ = true;

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
  let batchRunning = false;
  let activeBatchId = "";
  let cancelRequested = false;

  const clean = value => String(value || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  const normalizeEmail = value => String(value || "").trim().toLowerCase().replace(/^mailto:/, "");
  const visible = element => !!element && element.isConnected && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
  const labelOf = element => clean([
    element?.getAttribute?.("aria-label"), element?.getAttribute?.("title"),
    element?.getAttribute?.("data-automationid"), element?.getAttribute?.("data-testid"),
    element?.innerText, element?.textContent
  ].filter(Boolean).join(" ")).toLowerCase();

  const NEW_MAIL_PATTERNS = [
    /new mail/, /new message/, /compose/, /nowa wiadomość/, /nowa wiadomosc/,
    /utwórz wiadomość/, /utworz wiadomosc/, /nouveau message/, /nouveau courrier/,
    /nouvelle message/, /neue nachricht/, /neue e-mail/, /nieuw bericht/,
    /nuovo messaggio/, /nuevo mensaje/, /новое сообщение/, /создать сообщение/,
    /створити повідомлення/, /нове повідомлення/
  ];
  const SEND_PATTERNS = [
    /\bsend\b/, /\bwyślij\b/, /\bwyslij\b/, /\benvoyer\b/, /\bsenden\b/,
    /\bverzenden\b/, /\bversturen\b/, /\binvia\b/, /\benviar\b/, /отправить/
  ];
  const SUBJECT_RE = /subject|add a subject|temat|objet|betreff|onderwerp|oggetto|asunto|тема/;
  const TO_RE = /(^|\b)to($|\b)|recipient|add a recipient|email address|e-mail address|people|do kogo|adresat|destinataire|(^|\b)an($|\b)|(^|\b)aan($|\b)|(^|\b)para($|\b)|кому|получатель|адреса/;
  const BODY_RE = /message body|body of the message|treść wiadomości|tresc wiadomosci|corps du message|nachrichtentext|текст сообщения|тело сообщения/;
  const SUCCESS_RE = /message sent|message has been sent|your message (?:was )?sent|mail sent|sent successfully|wiadomość została wysłana|wiadomosc zostala wyslana|wysłano|wyslano|votre message a été envoyé|message envoyé|nachricht wurde gesendet|nachricht gesendet|сообщение отправлено|письмо отправлено|wiadomość wysłana/i;

  function findActionButton(patterns, root = document) {
    const candidates = [...root.querySelectorAll('button,[role="button"],a')].filter(visible);
    return candidates.find(element => {
      const label = labelOf(element);
      if (patterns === SEND_PATTERNS && /send later|schedule send|отправить позже|envoyer plus tard|zaplanuj wysyłanie/i.test(label)) return false;
      return patterns.some(pattern => pattern.test(label));
    }) || null;
  }

  function findNewMailButton() {
    const explicit = document.querySelectorAll(
      '[data-automationid*="newmail" i],[data-testid*="new-mail" i],[aria-label*="new mail" i],[title*="new mail" i]'
    );
    const preferred = [...explicit].find(visible);
    return preferred || findActionButton(NEW_MAIL_PATTERNS);
  }

  function findSubjectInput(root = document) {
    const candidates = [...root.querySelectorAll('input:not([type="hidden"]),textarea')].filter(visible);
    return candidates.find(element => SUBJECT_RE.test([
      element.getAttribute("aria-label"), element.getAttribute("placeholder"),
      element.getAttribute("name"), element.getAttribute("data-testid"),
      element.getAttribute("data-automationid")
    ].filter(Boolean).join(" ").toLowerCase())) || null;
  }

  function findBodyEditor(root = document) {
    const candidates = [...root.querySelectorAll('[contenteditable="true"],[role="textbox"]')].filter(visible);
    const explicit = candidates.filter(element => {
      const label = [element.getAttribute("aria-label"), element.getAttribute("data-testid"),
        element.getAttribute("data-automationid"), element.getAttribute("placeholder")].filter(Boolean).join(" ").toLowerCase();
      return BODY_RE.test(label);
    });
    if (explicit.length) return explicit.at(-1);
    return candidates.filter(element => {
      const label = labelOf(element);
      return element.getAttribute("contenteditable") === "true" && !/search|recipient|\bto\b|subject/i.test(label);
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
      subject.closest('[data-testid*="compose" i]');
    const body = findBodyEditor(preferredRoot || document) || (preferredRoot ? findBodyEditor(document) : null);
    if (!body) return null;
    const root = preferredRoot || commonAncestor(subject, body);
    return { root, subject, body };
  }

  function findRecipientInput(root) {
    const candidates = [...root.querySelectorAll('input:not([type="hidden"]),[role="combobox"],[contenteditable="true"]')].filter(visible);
    return candidates.find(element => {
      const label = [element.getAttribute("aria-label"), element.getAttribute("placeholder"),
        element.getAttribute("name"), element.getAttribute("data-testid"),
        element.getAttribute("data-automationid")].filter(Boolean).join(" ").toLowerCase();
      return TO_RE.test(label) && !SUBJECT_RE.test(label);
    }) || candidates.find(element => element.getAttribute("role") === "combobox" && !SUBJECT_RE.test(labelOf(element))) || null;
  }

  function setInputValue(element, value) {
    if (element.isContentEditable || element.getAttribute("contenteditable") === "true") {
      element.textContent = value;
    } else {
      const prototype = Object.getPrototypeOf(element);
      const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
      if (descriptor?.set) descriptor.set.call(element, value);
      else element.value = value;
    }
    element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function pressEnter(element) {
    const options = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
    element.dispatchEvent(new KeyboardEvent("keydown", options));
    element.dispatchEvent(new KeyboardEvent("keypress", options));
    element.dispatchEvent(new KeyboardEvent("keyup", options));
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);
  }

  function setBodyText(editor, value) {
    const currentHtml = editor.innerHTML;
    const currentText = clean(editor.innerText || editor.textContent);
    const hasSignature = (!!currentText && !/^(?:start typing|type your message|click here to start|начните вводить)/i.test(currentText)) || !!editor.querySelector("img");
    const templateHtml = String(value).split("\n").map(line => line ? `<div>${escapeHtml(line)}</div>` : "<div><br></div>").join("");
    const signatureHtml = hasSignature ? `<div><br></div><div><br></div>${currentHtml}` : "";
    editor.focus();
    editor.innerHTML = templateHtml + signatureHtml;
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    editor.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function recipientWasAdded(root, input, email) {
    const expected = normalizeEmail(email);
    const text = (root.innerText || root.textContent || "").toLowerCase();
    const attributes = [...root.querySelectorAll("[title],[aria-label],[data-email],[data-address],[email]")]
      .map(element => [element.getAttribute("title"), element.getAttribute("aria-label"),
        element.getAttribute("data-email"), element.getAttribute("data-address"),
        element.getAttribute("email")].filter(Boolean).join(" ").toLowerCase());
    const found = text.includes(expected) || attributes.some(value => value.includes(expected));
    const remaining = normalizeEmail(input?.value || input?.textContent || "");
    return found && remaining !== expected;
  }

  function visibleSuccessToast() {
    const selectors = '[role="alert"],[role="status"],[aria-live],[data-automationid*="toast" i],[data-testid*="toast" i],[class*="toast" i],[class*="MessageBar"]';
    const alerts = [...document.querySelectorAll(selectors)].filter(visible);
    return alerts.map(element => clean(element.innerText || element.textContent))
      .filter(text => text.length > 0 && text.length <= 220 && SUCCESS_RE.test(text))
      .sort((a, b) => a.length - b.length)[0] || "";
  }

  async function reportStage(stage, detail, index = 0, total = 0, email = "") {
    try {
      await chrome.runtime.sendMessage({ type: "LINGO_OUTLOOK_STAGE", batchId: activeBatchId, stage, detail, index, total, email });
    } catch (error) { /* Status reporting must not stop a message that is already being sent. */ }
  }

  async function reportProgress(payload) {
    try {
      const response = await chrome.runtime.sendMessage({ type: "LINGO_OUTLOOK_PROGRESS", ...payload });
      return response?.ok === true;
    } catch (error) { return false; }
  }

  function cancellationError() {
    const error = new Error("Batch stopped by user before the current email was sent.");
    error.name = "LINGOCancelledError";
    return error;
  }

  function throwIfCancelled() {
    if (cancelRequested) throw cancellationError();
  }

  async function waitFor(getValue, timeoutMs, intervalMs = 200, checkCancel = true) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (checkCancel) throwIfCancelled();
      const value = getValue();
      if (value) return value;
      await sleep(intervalMs);
    }
    return null;
  }

  async function openNewComposer(index, total, email) {
    throwIfCancelled();
    const existing = findComposerParts();
    if (existing) throw new Error("An Outlook compose window is already open. Review or close it before starting the batch.");
    const newMail = findNewMailButton();
    if (!newMail) {
      const sample = clean(document.body?.innerText).slice(0, 170);
      throw new Error(`Outlook mail loaded, but LINGO could not identify the New mail button. Page: ${sample || document.title || location.href}`);
    }
    await reportStage("opening_composer", "Opening a new message…", index, total, email);
    newMail.click();
    const parts = await waitFor(findComposerParts, 18000);
    if (!parts) throw new Error("Outlook did not expose a compose window with both Subject and Message body fields. No email was sent.");
    return parts;
  }

  async function closeUnsentComposer(root) {
    try {
      const closeButton = [...root.querySelectorAll('button,[role="button"]')].filter(visible)
        .find(element => /^(close|discard|close message|fermer|zamknij|закрыть)$/i.test(labelOf(element)));
      if (closeButton) closeButton.click();
    } catch (error) { /* An unsent draft may remain in Drafts; it is not sent. */ }
  }

  async function sendOne(offer, index, total) {
    const email = normalizeEmail(offer.email);
    if (!EMAIL_RE.test(email)) return { status: "failed_before_send", reason: "Invalid email address." };
    if (!offer.subject || !offer.body || !offer.loading || !offer.unloading) {
      return { status: "failed_before_send", reason: "The email is missing a subject, message, or verified route." };
    }

    let parts = null;
    let safetyLockSaved = false;
    let sendClicked = false;
    try {
      throwIfCancelled();
      await reportStage("preparing_email", `Preparing ${email}…`, index, total, email);
      parts = await openNewComposer(index, total, email);
      throwIfCancelled();

      const recipient = findRecipientInput(parts.root);
      if (!recipient) throw new Error("The compose window opened, but Outlook's recipient field was not identified. No email was sent.");
      await reportStage("adding_recipient", `Adding recipient ${email}…`, index, total, email);
      recipient.focus();
      setInputValue(recipient, email);
      await sleep(450);
      throwIfCancelled();
      pressEnter(recipient);
      await sleep(650);
      if (!recipientWasAdded(parts.root, recipient, email)) {
        throw new Error(`Outlook did not verify the exact recipient ${email}. The draft was left unsent.`);
      }

      throwIfCancelled();
      await reportStage("filling_message", `Filling subject and message for ${email}…`, index, total, email);
      setInputValue(parts.subject, offer.subject);
      setBodyText(parts.body, offer.body);
      await sleep(350);
      if (clean(parts.subject.value) !== clean(offer.subject) ||
          !clean(parts.body.innerText || parts.body.textContent).includes(clean(offer.body).split("\n")[0])) {
        throw new Error("Outlook did not retain the subject or message body correctly. The draft was left unsent.");
      }

      throwIfCancelled();
      const sendButton = findActionButton(SEND_PATTERNS, parts.root);
      if (!sendButton || sendButton.getAttribute("aria-disabled") === "true" || sendButton.disabled) {
        throw new Error("Outlook's Send button was not found or is disabled. The draft was left unsent.");
      }
      const noOldToast = await waitFor(() => !visibleSuccessToast(), 10000, 250);
      if (!noOldToast) throw new Error("A previous sent confirmation is still visible. The next email was not sent.");

      throwIfCancelled();
      await reportStage("ready_to_send", `Recipient and message verified. Sending to ${email}…`, index, total, email);
      safetyLockSaved = await reportProgress({
        batchId: activeBatchId, index, total, offerId: offer.id, email,
        fingerprint: offer.fingerprint, status: "sending"
      });
      if (!safetyLockSaved) throw new Error("LINGO could not save the 60-minute duplicate-protection lock. No email was sent.");

      if (cancelRequested) {
        await reportProgress({ batchId: activeBatchId, index, total, offerId: offer.id, email, fingerprint: offer.fingerprint, status: "cancelled_before_send" });
        safetyLockSaved = false;
        await closeUnsentComposer(parts.root);
        return { status: "cancelled", reason: "Stopped before clicking Send." };
      }

      sendClicked = true;
      await reportStage("waiting_for_confirmation", `Send clicked. Waiting for Outlook confirmation for ${email}…`, index, total, email);
      sendButton.click();
      const sent = await waitFor(() => visibleSuccessToast(), 25000, 250, false);
      if (!sent) {
        return {
          status: "uncertain",
          reason: "Send was clicked, but Outlook did not show a new sent confirmation within 25 seconds. Automatic retry is blocked. Check Sent Items."
        };
      }

      const remainingComposer = findComposerParts();
      if (remainingComposer) {
        const closeButton = [...remainingComposer.root.querySelectorAll('button,[role="button"]')].filter(visible)
          .find(element => /^(close|close message|fermer|zamknij|закрыть)$/i.test(labelOf(element)));
        if (closeButton) { closeButton.click(); await sleep(350); }
      }
      return { status: "sent", confirmation: sent };
    } catch (error) {
      if (error?.name === "LINGOCancelledError" && !sendClicked) {
        if (safetyLockSaved) {
          await reportProgress({ batchId: activeBatchId, index, total, offerId: offer.id, email, fingerprint: offer.fingerprint, status: "cancelled_before_send" });
        }
        if (parts?.root) await closeUnsentComposer(parts.root);
        return { status: "cancelled", reason: error.message };
      }
      if (sendClicked) {
        return { status: "uncertain", reason: `Send was clicked, but the result could not be verified: ${error?.message || "unknown error"}. Check Sent Items before retrying.` };
      }
      return { status: "failed_before_send", reason: error?.message || "Outlook compose failed." };
    }
  }

  async function runBatch(batchId, offers) {
    if (batchRunning) return { ok: false, error: "An Outlook batch is already running in this tab." };
    batchRunning = true;
    activeBatchId = String(batchId || "");
    cancelRequested = false;
    const results = [];
    await reportStage("sender_started", `Outlook sender connected. ${offers.length} email(s) queued.`, 0, offers.length, "");

    try {
      for (let index = 0; index < offers.length; index++) {
        if (cancelRequested) {
          return { ok: false, cancelled: true, stopped: true, results, sent: results.filter(item => item.status === "sent").length, uncertain: results.filter(item => item.status === "uncertain").length, error: "Batch stopped by user. No further emails will be started." };
        }
        const offer = offers[index];
        const result = await sendOne(offer, index + 1, offers.length);
        const record = {
          batchId, index: index + 1, total: offers.length, offerId: offer.id,
          email: offer.email, fingerprint: offer.fingerprint,
          status: result.status === "cancelled" ? "cancelled_before_send" : result.status,
          reason: result.reason || "", confirmation: result.confirmation || ""
        };

        if (record.status !== "cancelled_before_send") {
          const historySaved = await reportProgress(record);
          if (!historySaved) {
            record.status = result.status === "sent" || result.status === "uncertain" ? "uncertain" : result.status;
            record.reason = "The outcome could not be safely recorded in LINGO history. Stop and check Outlook Sent Items before retrying.";
            results.push(record);
            return { ok: false, stopped: true, results, sent: results.filter(item => item.status === "sent").length, uncertain: 1, error: record.reason };
          }
        }

        if (result.status === "cancelled") {
          return { ok: false, cancelled: true, stopped: true, results, sent: results.filter(item => item.status === "sent").length, uncertain: results.filter(item => item.status === "uncertain").length, error: result.reason || "Batch cancelled." };
        }

        results.push(record);
        if (result.status !== "sent") {
          return {
            ok: false, stopped: true, results,
            sent: results.filter(item => item.status === "sent").length,
            uncertain: results.filter(item => item.status === "uncertain").length,
            error: result.reason || "Batch stopped."
          };
        }

        await reportStage("email_confirmed", `Outlook confirmed ${index + 1}/${offers.length}: ${offer.email}.`, index + 1, offers.length, offer.email);
        if (cancelRequested) {
          return { ok: false, cancelled: true, stopped: true, results, sent: results.filter(item => item.status === "sent").length, uncertain: 0, error: "The current email was confirmed. Batch stopped before the next email." };
        }
        await sleep(900);
      }
      return { ok: true, stopped: false, results, sent: results.length, uncertain: 0 };
    } finally {
      batchRunning = false;
      activeBatchId = "";
      cancelRequested = false;
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "LINGO_OUTLOOK_PING") {
      const loginForm = [...document.querySelectorAll('input[name="loginfmt"],input[type="password"],form[action*="login"]')].some(visible);
      const bodyText = clean(document.body?.innerText);
      const newMailFound = !!findNewMailButton();
      const mailShellFound = !!document.querySelector('[data-app-section="Mail"],[role="main"],[role="navigation"],[aria-label*="folder" i],[aria-label*="папк" i]');
      const appReady = !loginForm && (newMailFound || (mailShellFound && bodyText.length > 80));
      sendResponse({
        ok: true, appReady, loginRequired: loginForm, newMailFound,
        title: document.title, url: location.href,
        diagnostic: bodyText.slice(0, 180) || document.title || "Outlook page is still loading"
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

    if (message?.type === "LINGO_OUTLOOK_RUN_BATCH") {
      if (!Array.isArray(message.offers) || !message.offers.length || message.offers.length > 30) {
        sendResponse({ ok: false, error: "Batch must contain between 1 and 30 offers." });
        return false;
      }
      runBatch(message.batchId, message.offers).then(sendResponse).catch(error => {
        sendResponse({ ok: false, error: error?.message || "Unexpected Outlook error." });
      });
      return true;
    }
    return false;
  });
})();
