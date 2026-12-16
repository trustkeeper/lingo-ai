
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

function resetStats() {
  scannedCount.textContent = "0";
  duplicateCount.textContent = "0";
  blacklistCount.textContent = "0";
  matchedCount.textContent = "0";
  selectedCount.textContent = "0 selected";

  offersList.innerHTML = `
    <div class="empty-state">
      <div class="empty-icon">⌕</div>
      <strong>No offers analyzed yet</strong>
      <p>Start the scanner to inspect the current B2P page.</p>
    </div>
  `;

  selectAllBtn.disabled = true;
  clearSelectionBtn.disabled = true;
  prepareBtn.disabled = true;
}

function redactEmails(text) {
  return text.replace(
    /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
    "[email hidden]"
  );
}

async function inspectB2PPage() {
  const tabs = await chrome.tabs.query({
    active: true,
    currentWindow: true
  });

  const tab = tabs[0];

  if (!tab || !tab.id) {
    throw new Error("No active browser tab found.");
  }

  if (!tab.url || !tab.url.startsWith("https://app.b2pweb.com/")) {
    throw new Error("Open the B2P search results page first.");
  }

  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      const isVisible = (element) => {
        const rect = element.getBoundingClientRect();
        const style = window.getComputedStyle(element);

        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          Number(style.opacity) !== 0
        );
      };

      const elements = Array.from(
        document.querySelectorAll("article, li, tr, [role='row'], div")
      );

      const candidates = elements
        .filter((element) => {
          if (!isVisible(element)) return false;

          const text = (element.innerText || "").trim();

          return text.length >= 35 && text.length <= 1800;
        })
        .map((element) => {
          const className =
            typeof element.className === "string"
              ? element.className.trim().replace(/\s+/g, " ").slice(0, 120)
              : "";

          const text = (element.innerText || "")
            .trim()
            .replace(/\s+/g, " ");

          return {
            tag: element.tagName.toLowerCase(),
            className,
            text,
            length: text.length
          };
        });

      const groups = new Map();

      for (const item of candidates) {
        const key = `${item.tag}|${item.className}`;

        if (!groups.has(key)) {
          groups.set(key, []);
        }

        groups.get(key).push(item);
      }

      const repeatedGroups = Array.from(groups.entries())
        .filter(([, items]) => items.length >= 2)
        .sort((a, b) => b[1].length - a[1].length)
        .slice(0, 8);

      const samples = repeatedGroups
        .slice(0, 4)
        .flatMap(([key, items]) =>
          items.slice(0, 2).map((item) => ({
            group: key,
            tag: item.tag,
            className: item.className,
            text: item.text.slice(0, 350)
          }))
        )
        .slice(0, 8);

      return {
        url: location.href,
        title: document.title,
        pageTextLength: (document.body?.innerText || "").length,
        candidateCount: candidates.length,
        repeatedGroupCount: repeatedGroups.length,
        largestGroupSize: repeatedGroups[0]?.[1].length || 0,
        samples
      };
    }
  });

  if (!results || !results[0] || !results[0].result) {
    throw new Error("Could not inspect the B2P page.");
  }

  return results[0].result;
}

function showDiagnostic(result) {
  scannedCount.textContent = String(result.candidateCount);
  duplicateCount.textContent = "—";
  blacklistCount.textContent = "—";
  matchedCount.textContent = String(result.largestGroupSize);

  offersList.innerHTML = "";

  const heading = document.createElement("div");
  heading.className = "status-message";
  heading.textContent =
    `Page inspected. ${result.candidateCount} visible elements examined; ` +
    `${result.repeatedGroupCount} repeated element groups found.`;

  offersList.appendChild(heading);

  if (!result.samples.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";

    const title = document.createElement("strong");
    title.textContent = "No repeated offer elements detected";

    const description = document.createElement("p");
    description.textContent =
      "The B2P page structure needs a closer inspection.";

    empty.append(title, description);
    offersList.appendChild(empty);
  } else {
    for (const sample of result.samples) {
      const item = document.createElement("div");
      item.className = "offer-item";

      const route = document.createElement("div");
      route.className = "offer-route";
      route.textContent = `${sample.tag} · ${sample.className || "no class"}`;

      const details = document.createElement("div");
      details.className = "offer-meta";
      details.textContent = redactEmails(sample.text);

      item.append(route, details);
      offersList.appendChild(item);
    }
  }

  selectAllBtn.disabled = true;
  clearSelectionBtn.disabled = true;
  prepareBtn.disabled = true;

  setStatus(
    "Diagnostic complete. This is a page-structure check, not yet an offer scanner."
  );
}

analyzeBtn.addEventListener("click", async () => {
  analyzeBtn.disabled = true;
  analyzeBtn.textContent = "Inspecting B2P...";

  resetStats();
  setStatus("Connecting to the active B2P tab...");

  try {
    const result = await inspectB2PPage();
    showDiagnostic(result);
  } catch (error) {
    setStatus(error.message || "Inspection failed.");
  } finally {
    analyzeBtn.disabled = false;
    analyzeBtn.textContent = "Start analysis";
  }
});

selectAllBtn.addEventListener("click", () => {});
clearSelectionBtn.addEventListener("click", () => {});
prepareBtn.addEventListener("click", () => {});

resetStats();
