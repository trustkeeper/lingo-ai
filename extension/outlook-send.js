(() => {
  if (window.__LINGO_OUTLOOK_SEND_LOADED__) return;
  window.__LINGO_OUTLOOK_SEND_LOADED__ = true;

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
  let batchRunning = false;

  const clean = value => String(value || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  const normalizeEmail = value => String(value || "").trim().toLowerCase().replace(/^mailto:/, "");
  const visible = element => !!element && element.isConnected && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
  const labelOf = element => clean([
    element?.getAttribute?.("aria-label"),
    element?.getAttribute?.("title"),
    element?.getAttribute?.("data-automationid"),
    element?.innerText,
    element?.textContent
  ].filter(Boolean).join(" ")).toLowerCase();

  function findActionButton(patterns, root = document) {
    const candidates = [...root.querySelectorAll('button,[role="button"]')].filter(visible);
    return candidates.find(element => {
      const label = labelOf(element);
      if (patterns === SEND_PATTERNS && /send later|schedule send|отправить позже|envoyer plus tard/i.test(label)) return false;
      return patterns.some(pattern => pattern.test(label));
    }) || null;
  }

  const NEW_MAIL_PATTERNS = [
    /^new mail$/, /^new message$/, /^compose$/, /^new$/, /new mail/, /new message/,
    /nowa wiadomość/, /nowa wiadomosc/, /nouveau message/, /nouveau courrier/,
    /neue nachricht/, /neue e-mail/, /nieuw bericht/, /nuovo messaggio/,
    /новое сообщение/, /создать сообщение/
  ];
  const SEND_PATTERNS = [
    /\bsend\b/, /\bwyślij\b/, /\bwyslij\b/, /\benvoyer\b/, /\bsenden\b/,
    /\bverzenden\b/, /\bversturen\b/, /\binvia\b/, /отправить/
  ];
  const SUBJECT_RE = /subject|add a subject|temat|objet|betreff|onderwerp|oggetto|asunto|тема/;
  const TO_RE = /(^|\b)to($|\b)|recipient|add a recipient|email address|e-mail address|people|do kogo|adresat|destinataire|(^|\b)an($|\b)|(^|\b)aan($|\b)|(^|\b)para($|\b)|кому|получатель/;
  const BODY_RE = /message body|body of the message|treść wiadomości|corps du message|nachrichtentext|текст сообщения/;
  const SUCCESS_RE = /message sent|message has been sent|your message (?:was )?sent|mail sent|sent successfully|wiadomość została wysłana|wiadomosc zostala wyslana|wysłano|wyslano|votre message a été envoyé|message envoyé|nachricht wurde gesendet|nachricht gesendet|сообщение отправлено|письмо отправлено/i;

  function findNewMailButton() {
    return findActionButton(NEW_MAIL_PATTERNS);
  }

  function findSubjectInput(root = document) {
    const candidates = [...root.querySelectorAll('input:not([type="hidden"]),textarea')].filter(visible);
    return candidates.find(element => SUBJECT_RE.test([
      element.getAttribute("aria-label"),
      element.getAttribute("placeholder"),
      element.getAttribute("name"),
      element.getAttribute("data-testid")
    ].filter(Boolean).join(" ").toLowerCase())) || null;
  }

  function findBodyEditor(root = document) {
    const candidates = [...root.querySelectorAll('[contenteditable="true"],[role="textbox"]')].filter(visible);
    const messageEditor = candidates.filter(element => {
      const label = [element.getAttribute("aria-label"), element.getAttribute("data-testid"), element.getAttribute("role")].filter(Boolean).join(" ").toLowerCase();
      return BODY_RE.test(label) || element.getAttribute("contenteditable") === "true";
    });
    return messageEditor.at(-1) || null;
  }

  function commonAncestor(first, second) {
    const ancestors = new Set();
    for (let node = first; node; node = node.parentElement) ancestors.add(node);
    for (let node = second; node; node = node.parentElement) {
      if (ancestors.has(node)) return node;
    }
    return document.body;
  }

  function findComposerParts() {
    const subject = findSubjectInput();
    const body = findBodyEditor();
    if (!subject || !body) return null;
    const root = subject.closest('[role="dialog"]') ||
      body.closest('[role="dialog"]') ||
      subject.closest('[data-automationid*="compose" i]') ||
      commonAncestor(subject, body);
    return { root, subject, body };
  }

  function findRecipientInput(root) {
    const candidates = [...root.querySelectorAll('input:not([type="hidden"]),[role="combobox"], [contenteditable="true"]')].filter(visible);
    return candidates.find(element => {
      const label = [element.getAttribute("aria-label"), element.getAttribute("placeholder"), element.getAttribute("name"), element.getAttribute("data-testid")].filter(Boolean).join(" ").toLowerCase();
      return TO_RE.test(label) && !SUBJECT_RE.test(label);
    }) || candidates.find(element => {
      const label = [element.getAttribute("aria-label"), element.getAttribute("placeholder")].filter(Boolean).join(" ").toLowerCase();
      return element.getAttribute("role") === "combobox" && !SUBJECT_RE.test(label);
    }) || null;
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
    const hasSignature = (!!currentText && !/^(?:start typing|type your message|click here to start)/i.test(currentText)) || !!editor.querySelector("img");
    const templateHtml = String(value).split("\n").map(line => line ? `<div>${escapeHtml(line)}</div>` : "<div><br></div>").join("");
    // Keep an Outlook signature that was inserted into the fresh compose window.
    const signatureHtml = hasSignature ? `<div><br></div><div><br></div>${currentHtml}` : "";
    editor.focus();
    editor.innerHTML = templateHtml + signatureHtml;
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    editor.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function recipientWasAdded(root, input, email) {
    const expected = normalizeEmail(email);
    const text = (root.innerText || root.textContent || "").toLowerCase();
    const attributes = [...root.querySelectorAll("[title],[aria-label],[data-email],[data-address]")]
      .map(element => [element.getAttribute("title"), element.getAttribute("aria-label"), element.getAttribute("data-email"), element.getAttribute("data-address")].filter(Boolean).join(" ").toLowerCase());
    const found = text.includes(expected) || attributes.some(value => value.includes(expected));
    const remaining = normalizeEmail(input?.value || input?.textContent || "");
    return found && remaining !== expected;
  }

  function visibleSuccessToast() {
    const selectors = '[role="alert"],[role="status"],[aria-live],[data-automationid*="toast" i],[data-testid*="toast" i],[class*="toast" i],[class*="MessageBar"]';
    const alerts = [...document.querySelectorAll(selectors)].filter(visible);
    const matches = alerts.map(element => clean(element.innerText || element.textContent))
      .filter(text => text.length > 0 && text.length <= 180 && SUCCESS_RE.test(text));
    return matches.sort((a, b) => a.length - b.length)[0] || "";
  }

  async function waitFor(getValue, timeoutMs, intervalMs = 200) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const value = getValue();
      if (value) return value;
      await sleep(intervalMs);
    }
    return null;
  }

  async function reportProgress(payload) {
    try {
      const response = await chrome.runtime.sendMessage({ type: "LINGO_OUTLOOK_PROGRESS", ...payload });
      return response?.ok === true;
    } catch (error) {
      return false;
    }
  }

  async function openNewComposer() {
    const existing = findComposerParts();
    if (existing) throw new Error("An Outlook compose window is already open. Review or close it before starting the batch.");
    const newMail = findNewMailButton();
    if (!newMail) throw new Error("Outlook Web is open, but the New mail control was not found. No email was sent.");
    newMail.click();
    const parts = await waitFor(findComposerParts, 15000);
    if (!parts) throw new Error("Outlook did not open a compose window. No email was sent.");
    return parts;
  }

  async function sendOne(batchId, offer, index, total) {
    if (!EMAIL_RE.test(normalizeEmail(offer.email))) {
      return { status: "failed_before_send", reason: "Invalid email address." };
    }
    if (!offer.subject || !offer.body || !offer.loading || !offer.unloading) {
      return { status: "failed_before_send", reason: "The email is missing a subject, message, or verified route." };
    }

    let parts;
    try {
      parts = await openNewComposer();
      const recipient = findRecipientInput(parts.root);
      if (!recipient) throw new Error("Outlook's recipient field was not identified. No email was sent.");

      recipient.focus();
      setInputValue(recipient, normalizeEmail(offer.email));
      await sleep(350);
      pressEnter(recipient);
      await sleep(500);
      if (!recipientWasAdded(parts.root, recipient, offer.email)) {
        throw new Error("Outlook did not confirm the exact recipient. The draft was left unsent.");
      }

      setInputValue(parts.subject, offer.subject);
      setBodyText(parts.body, offer.body);
      await sleep(250);

      if (clean(parts.subject.value) !== clean(offer.subject) || !clean(parts.body.innerText || parts.body.textContent).includes(clean(offer.body).split("\n")[0])) {
        throw new Error("The subject or message body could not be verified. The draft was left unsent.");
      }

      const sendButton = findActionButton(SEND_PATTERNS, parts.root);
      if (!sendButton || sendButton.getAttribute("aria-disabled") === "true" || sendButton.disabled) {
        throw new Error("Outlook's Send button is unavailable. The draft was left unsent.");
      }

      // Do not mistake the previous email's toast for confirmation of this one.
      const cleared = await waitFor(() => visibleSuccessToast() ? null : true, 10000, 250);
      if (!cleared) throw new Error("The previous Outlook confirmation is still visible. The next email was not sent.");

      const safetyLockSaved = await reportProgress({ batchId, index, total, offerId: offer.id, email: offer.email, fingerprint: offer.fingerprint, status: "sending" });
      if (!safetyLockSaved) throw new Error("LINGO could not save the 60-minute duplicate-protection lock. No email was sent.");
      sendButton.click();

      const sent = await waitFor(() => visibleSuccessToast(), 20000, 250);

      if (!sent) {
        return {
          status: "uncertain",
          reason: "Send was clicked, but Outlook did not show a new sent confirmation within 20 seconds. Automatic retry is blocked. Check Sent Items."
        };
      }

      // Some Outlook layouts keep the sent compose pane open. Close it only
      // after the sent toast has confirmed delivery, so the next offer starts cleanly.
      const remainingComposer = findComposerParts();
      if (remainingComposer) {
        const closeButton = findActionButton([/^close$/, /close message/, /fermer/], remainingComposer.root);
        if (closeButton) {
          closeButton.click();
          await sleep(400);
        }
      }
      return { status: "sent", confirmation: sent };
    } catch (error) {
      return { status: "failed_before_send", reason: error?.message || "Outlook compose failed." };
    }
  }

  async function runBatch(batchId, offers) {
    if (batchRunning) return { ok: false, error: "An Outlook batch is already running in this tab." };
    batchRunning = true;
    const results = [];
    try {
      for (let index = 0; index < offers.length; index++) {
        const offer = offers[index];
        const result = await sendOne(batchId, offer, index + 1, offers.length);
        const record = {
          batchId,
          index: index + 1,
          total: offers.length,
          offerId: offer.id,
          email: offer.email,
          fingerprint: offer.fingerprint,
          status: result.status,
          reason: result.reason || "",
          confirmation: result.confirmation || ""
        };
        const historySaved = await reportProgress(record);
        if (!historySaved) {
          record.status = result.status === "sent" || result.status === "uncertain" ? "uncertain" : result.status;
          record.reason = "The outcome could not be safely recorded in LINGO history. Stop and check Outlook Sent Items before retrying.";
          results.push(record);
          return {
            ok: false,
            stopped: true,
            results,
            sent: results.filter(item => item.status === "sent").length,
            uncertain: 1,
            error: record.reason
          };
        }
        results.push(record);

        if (result.status !== "sent") {
          return {
            ok: false,
            stopped: true,
            results,
            sent: results.filter(item => item.status === "sent").length,
            uncertain: results.filter(item => item.status === "uncertain").length,
            error: result.reason || "Batch stopped."
          };
        }
        await sleep(1100);
      }
      return { ok: true, stopped: false, results, sent: results.length, uncertain: 0 };
    } finally {
      batchRunning = false;
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "LINGO_OUTLOOK_PING") {
      const loginForm = [...document.querySelectorAll('input[name="loginfmt"],input[type="password"],form[action*="login"]')].some(visible);
      const appReady = !loginForm && !!(findNewMailButton() || findComposerParts() || document.querySelector('[data-app-section="Mail"],[aria-label*="Folders"],[aria-label*="Папки"]'));
      sendResponse({ ok: true, appReady, loginRequired: loginForm, url: location.href });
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
