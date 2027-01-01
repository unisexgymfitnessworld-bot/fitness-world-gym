import { expect, test } from "@playwright/test";

test("installed app keeps cached assets offline and never returns HTML for missing JavaScript", async ({ page, context }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await page.evaluate(async () => {
    const cache = await caches.open("fitness-world-gymos-v4");
    await cache.put("/assets/offline-test.js", new Response("window.offlineTest = true;", { headers: { "Content-Type": "application/javascript" } }));
    const other = await caches.open("another-application-cache");
    await other.put("/unrelated-data", new Response("preserve"));
  });
  await context.setOffline(true);
  const result = await page.evaluate(async () => {
    const cached = await fetch("/assets/offline-test.js");
    let missingAssetFailed = false;
    try { await fetch("/assets/missing-test-chunk.js"); } catch { missingAssetFailed = true; }
    const navigation = await fetch("/", { mode: "same-origin" });
    return { text: await cached.text(), type: cached.headers.get("content-type"), missingAssetFailed, shell: await navigation.text() };
  });
  expect(result.text).toBe("window.offlineTest = true;");
  expect(result.type).toContain("javascript");
  expect(result.missingAssetFailed).toBe(true);
  expect(result.shell).toContain('<div id="root">');
  await context.setOffline(false);
  await expect.poll(() => page.evaluate(async () => (await caches.keys()).includes("another-application-cache"))).toBe(true);
});
