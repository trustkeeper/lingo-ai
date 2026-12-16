
const analyzeBtn = document.getElementById("analyzeBtn");
const openOutlookBtn = document.getElementById("openOutlookBtn");

const analysisResult = document.getElementById("analysisResult");
const emailTo = document.getElementById("emailTo");
const emailSubject = document.getElementById("emailSubject");
const emailBody = document.getElementById("emailBody");

analyzeBtn.addEventListener("click", async () => {
  analysisResult.textContent = "Reading selected text...";

  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      lastFocusedWindow: true
    });

    if (!tab?.id || !tab.url?.startsWith("https://app.b2pweb.com/")) {
      throw new Error("Open B2P and select an offer first.");
    }

    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => window.getSelection()?.toString().trim() || ""
    });

    const selectedText = results?.[0]?.result || "";

    if (!selectedText) {
      throw new Error(
        "Select the text of one B2P offer, then try again."
      );
    }

    await chrome.storage.local.set({
      lingoSelectedOffer: selectedText
    });

    analysisResult.textContent =
      "Offer text captured successfully:\n\n" + selectedText;

  } catch (error) {
    analysisResult.textContent = error.message;
  }
});

openOutlookBtn.addEventListener("click", async () => {
  const recipient = emailTo.value.trim();
  const subject = emailSubject.value.trim();
  const body = emailBody.value.trim();

  if (!recipient) {
    analysisResult.textContent = "Enter the recipient email first.";
    emailTo.focus();
    return;
  }

  const params = new URLSearchParams({
    to: recipient,
    subject,
    body
  });

  const outlookUrl =
    "https://outlook.office.com/mail/deeplink/compose?" +
    params.toString();

  try {
    await chrome.tabs.create({
      url: outlookUrl
    });
  } catch (error) {
    analysisResult.textContent =
      "Could not open Outlook: " + error.message;
  }
});
