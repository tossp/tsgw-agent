import { startCatCapture } from "../release/smoke-cat.mjs";

// All application contexts, including popups and tabs, share the local collector.
export async function startE2eCatCapture(fixture) {
  const capture = await startCatCapture(fixture);
  return {
    env: capture.env,
    receipts: capture.receipts,
    async newContext(browser, options) {
      const context = await browser.newContext(options);
      await capture.routeBrowser(context);
      return context;
    },
    async close() {
      try {
        capture.assertClean();
      } finally {
        await capture.close();
      }
    },
  };
}
