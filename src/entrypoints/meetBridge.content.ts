import { defineContentScript } from "wxt/sandbox";

const SOURCE = "tubesize-meet-usage";

export default defineContentScript({
  matches: ["https://meet.google.com/*"],
  runAt: "document_start",
  allFrames: true,
  main() {
    window.addEventListener("message", (event) => {
      if (event.source !== window || event.data?.source !== SOURCE) return;
      chrome.runtime.sendMessage({
        type: "MEET_CALL_USAGE_DELTA",
        payload: event.data,
      }).catch(() => {});
    });
  },
});
