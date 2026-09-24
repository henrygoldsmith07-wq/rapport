import { expect, test } from "@playwright/test";

test.describe("service-worker cache boundary", () => {
  test("does not serve arbitrary same-origin files from the offline shell cache", async ({ page }) => {
    await page.goto("/");

    const result = await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) throw new Error("Service workers are unavailable");
      const registration = await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise<void>((resolve) => {
          navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), { once: true });
        });
      }

      const scopePath = new URL(registration.scope).pathname;
      const cacheName = `rapport-shell-${encodeURIComponent(scopePath)}-v7`;
      const cache = await caches.open(cacheName);
      const probeUrl = new URL("/private-export.png", location.origin).toString();

      // Simulate sensitive/future user content accidentally sharing a file
      // extension that older workers considered a shell asset.
      await cache.put(
        probeUrl,
        new Response("must-not-be-served", {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
      );

      const response = await fetch(probeUrl);
      return { status: response.status, body: await response.text() };
    });

    expect(result.body).not.toBe("must-not-be-served");
    expect(result.status).toBe(404);
  });

  test("never replays a cached response for the exact API root", async ({ page, context }) => {
    await page.goto("/");

    await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) throw new Error("Service workers are unavailable");
      const registration = await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise<void>((resolve) => {
          navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), { once: true });
        });
      }

      const scopePath = new URL(registration.scope).pathname;
      const cacheName = `rapport-shell-${encodeURIComponent(scopePath)}-v7`;
      const cache = await caches.open(cacheName);
      await cache.put(
        new URL("/api", location.origin).toString(),
        new Response("must-not-replay-api", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      );
    });

    await context.setOffline(true);
    try {
      const response = await page.goto("/api", { waitUntil: "domcontentloaded" }).catch(() => null);
      const body = await page.locator("body").textContent().catch(() => "");
      expect(body).not.toContain("must-not-replay-api");
      expect(response?.status()).not.toBe(200);
    } finally {
      await context.setOffline(false);
    }
  });
});
