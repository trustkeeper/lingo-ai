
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

      const visible = (element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);

        return rect.width > 0 &&
          rect.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          Number(style.opacity) !== 0;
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

      const firstOfferText = (rows[0].innerText || "")
        .replace(/\s+/g, " ")
        .trim();

      rows[0].scrollIntoView({
        block: "center",
        behavior: "instant"
      });

      rows[0].click();

      await new Promise(resolve => setTimeout(resolve, 1000));

      const detailSelectors = [
        '[role="dialog"]',
        'aside',
        '[class*="detail"]',
        '[class*="Detail"]',
        '[class*="drawer"]',
        '[class*="Drawer"]',
        '[class*="panel"]',
        '[class*="Panel"]'
      ];

      const found = new Set();

      for (const selector of detailSelectors) {
        document.querySelectorAll(selector).forEach(element => {
          if (visible(element)) found.add(element);
        });
      }

      const details = Array.from(found)
        .map(element => {
          const text = (element.innerText || "")
            .replace(/\s+/g, " ")
            .trim();

          return {
            tag: element.tagName.toLowerCase(),
            className: typeof element.className === "string"
              ? element.className.slice(0, 180)
              : "",
            length: text.length,
            text: text.slice(0, 2500)
          };
        })
        .filter(item => item.length > 20)
        .sort((a, b) => b.length - a.length)
        .slice(0, 8);

      return {
        success: true,
        firstOfferText,
        detailCandidates: details,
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
    body.textContent = bodyText || "No text found.";

    card.append(heading, body);
    offersList.appendChild(card);
  };

  if (!result?.success) {
    addBlock("Offer not found", result?.message || "Unknown error.");
    return;
  }

  addBlock("Clicked offer", result.firstOfferText);

  if (!result.detailCandidates.length) {
    addBlock(
      "Details panel not detected",
      "The offer was clicked, but no visible detail container was identified."
    );
  } else {
    result.detailCandidates.forEach((item, index) => {
      addBlock(
        `Details candidate ${index + 1} · ${item.tag}`,
        `Class: ${item.className || "none"}\n\n${item.text}`
      );
    });
  }
}

analyzeBtn.addEventListener("click", async () => {
  analyzeBtn.disabled = true;
  analyzeBtn.textContent = "Opening offer...";
  setStatus("Opening the first visible B2P offer...");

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
      "One offer opened. Details panel inspected. " +
      "This is a diagnostic test, not bulk scanning."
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
