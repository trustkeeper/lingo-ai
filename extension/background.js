
chrome.runtime.onInstalled.addListener(() => {
  console.log("LINGO AI Extension installed");
});

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;

  try {
    await chrome.sidePanel.open({
      tabId: tab.id
    });
  } catch (error) {
    console.error("LINGO side panel error:", error);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "LINGO_OPEN_OUTLOOK") {
    chrome.tabs.create({
      url: "https://outlook.office.com/mail/"
    }).then(() => {
      sendResponse({ success: true });
    }).catch((error) => {
      sendResponse({
        success: false,
        error: error.message
      });
    });

    return true;
  }
});
