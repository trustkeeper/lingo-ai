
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

function setStatus(message) {
  analysisStatus.textContent = message;
}

async function inspectFirstOfferDetails() {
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
    func: async () => {
      const selector = "div.ba-search-offerList-showDetail";
      const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

      const visible = (element) => {
        if (!element || !element.isConnected) return false;

        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);

        return rect.width > 0 &&
          rect.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          Number(style.opacity) !== 0;
      };

      const getClassName = (element) => {
        if (typeof element.className === "string") {
          return element.className.slice(0, 250);
        }

        return element.getAttribute("class") || "";
      };

      const getText = (element, maxLength = 3500) => {
        return (element?.innerText || "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, maxLength);
      };

      const rows = Array.from(
        document.querySelectorAll(selector)
      ).filter(visible);

      if (!rows.length) {
        return {
          success: false,
          message: "No visible offer rows found."
        };
      }

      const firstOfferText = getText(rows[0], 1500);

      rows[0].scrollIntoView({
        block: "center",
        behavior: "instant"
      });

      rows[0].click();

      await new Promise(resolve => setTimeout(resolve, 900));

      // Find visible page elements containing an email address.
      const emailElements = [];

      for (const element of document.querySelectorAll("body *")) {
        if (!visible(element)) continue;

        const text = getText(element, 5000);
        if (!text || !emailRegex.test(text)) {
          emailRegex.lastIndex = 0;
          continue;
        }

        emailRegex.lastIndex = 0;

        const emails = [...new Set(text.match(emailRegex) || [])];

        emailElements.push({
          element,
          text,
          emails
        });
      }

      // Prefer the smallest elements containing an email.
      emailElements.sort((a, b) => a.text.length - b.text.length);

      const emailMatches = emailElements
        .slice(0, 8)
        .map(item => {
          const ancestors = [];
          let current = item.element;

          for (let level = 0; level < 8 && current; level++) {
            ancestors.push({
              level,
              tag: current.tagName?.toLowerCase() || "",
              id: current.id || "",
              className: getClassName(current),
              textLength: getText(current, 10000).length,
              text: getText(current, 3500)
            });

            current = current.parentElement;
          }

          return {
            emails: item.emails,
            elementText: item.text.slice(0, 1500),
            ancestors
          };
        });

      // Also capture the surrounding text from the visible page.
      const bodyText = getText(document.body, 100000);
      const allEmails = [...new Set(bodyText.match(emailRegex) || [])];

      const emailContexts = allEmails.map(email => {
        const index = bodyText.indexOf(email);

        return {
          email,
          context: bodyText.slice(
            Math.max(0, index - 500),
            Math.min(bodyText.length, index + email.length + 1200)
          )
        };
      });

      return {
        success: true,
        firstOfferText,
        emailMatches,
        emailContexts,
        totalVisibleRows: rows.length,
        pageTitle: document.title
      };
    }
  });

  return results?.[0]?.result;
}

function displayResults(result) {
  offersList.replaceChildren();

  const addBlock = (headingText, bodyText) => {
    const card = document.createElement("div");
    card.className = "offer-item";

    const heading = document.createElement("div");
    heading.className = "offer-route";
    heading.textContent = headingText;

    const body = document.createElement("div");
    body.className = "offer-meta";
    body.style.whiteSpace = "pre-wrap";
    body.textContent = bodyText || "No text found.";

    card.append(heading, body);
    offersList.appendChild(card);
  };

  if (!result?.success) {
    addBlock("Offer not found", result?.message || "Unknown error.");
    return;
  }

  addBlock("Clicked offer", result.firstOfferText);

  addBlock(
    "Visible offers on page",
    String(result.totalVisibleRows)
  );

  if (!result.emailContexts?.length) {
    addBlock(
      "No email detected",
      "The page does not currently expose a visible email address after opening the offer."
    );
  } else {
    result.emailContexts.forEach((item, index) => {
      addBlock(
        `Email context ${index + 1}`,
        `${item.email}\n\n${item.context}`
      );
    });
  }

  if (!result.emailMatches?.length) {
    addBlock(
      "Email element not identified",
      "An email may be present in page text, but its exact DOM element was not identified."
    );
  } else {
    result.emailMatches.forEach((item, index) => {
      addBlock(
        `Email element ${index + 1}`,
        `Email: ${item.emails.join(", ")}\n\n` +
        item.ancestors.map(parent =>
          `LEVEL ${parent.level}\n` +
          `Tag: ${parent.tag}\n` +
          `ID: ${parent.id || "none"}\n` +
          `Class: ${parent.className || "none"}\n` +
          `Text length: ${parent.textLength}\n` +
          `Text: ${parent.text}\n`
        ).join("\n--------------------\n")
      );
    });
  }
}

analyzeBtn.addEventListener("click", async () => {
  analyzeBtn.disabled = true;
  analyzeBtn.textContent = "Inspecting...";
  setStatus("Opening one offer and locating its email element...");

  try {
    const result = await inspectFirstOfferDetails();

    if (!result?.success) {
      throw new Error(result?.message || "Could not inspect offer.");
    }

    displayResults(result);

    scannedCount.textContent = "1";
    duplicateCount.textContent = "—";
    blacklistCount.textContent = "—";
    matchedCount.textContent = "—";
    selectedCount.textContent = "Diagnostic";

    selectAllBtn.disabled = true;
    clearSelectionBtn.disabled = true;
    prepareBtn.disabled = true;

    setStatus(
      "Diagnostic complete. One offer inspected. " +
      "Check the email element and its parent containers below."
    );
  } catch (error) {
    setStatus(error.message || "Offer inspection failed.");
  } finally {
    analyzeBtn.disabled = false;
    analyzeBtn.textContent = "Start analysis";
  }
});

selectAllBtn.disabled = true;
clearSelectionBtn.disabled = true;
prepareBtn.disabled = true;
