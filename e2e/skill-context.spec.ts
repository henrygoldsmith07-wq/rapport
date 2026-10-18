import { expect, test } from "@playwright/test";

// ---------------------------------------------------------------------------
// Skill x Context, in a real browser.
//
// The unit tests pin the logic. This checks the thing logic tests cannot: that
// the card appears on the skill page, says the honest thing when there is no
// evidence, and shows the room-by-room reading once a prepared situation has
// been resolved. Seeded directly into IndexedDB so the flow does not depend on
// the prepare UI, which has its own coverage.
// ---------------------------------------------------------------------------

async function completeOnboarding(page: import("@playwright/test").Page): Promise<void> {
  await page.goto("/onboarding");
  await expect(page.getByRole("heading", { name: "Rapport" })).toBeVisible();
  for (let step = 0; step < 7; step += 1) {
    const next = page.getByRole("button", { name: /Next|Start training/ });
    const options = page.locator("button[aria-pressed]");
    if ((await options.count()) > 0) await options.first().click();
    await next.click();
  }
  await page.waitForURL("/");
}

/** Write a resolved upcoming situation straight into the app's database. */
async function seedSituation(
  page: import("@playwright/test").Page,
  situation: Record<string, unknown>,
): Promise<void> {
  await page.evaluate(async (payload) => {
    const open = indexedDB.open("rapport");
    const db: IDBDatabase = await new Promise((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("upcomingSituations", "readwrite");
      tx.objectStore("upcomingSituations").put(payload);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, situation);
}

test.describe("skill x context", () => {
  test("says plainly when a skill has not been tried outside the app", async ({ page }) => {
    await completeOnboarding(page);
    await page.goto("/skills/conf.groups");

    // With no evidence at all the card must not invent a reading, and must not
    // present the absence as a deficiency in ability.
    await expect(page.getByRole("heading", { name: "Where this works" })).toBeVisible();
    await expect(page.getByText(/Not tried outside Rapport yet/)).toBeVisible();
  });

  test("shows the room a resolved situation was recorded in", async ({ page }) => {
    await completeOnboarding(page);

    await seedSituation(page, {
      id: "sit-e2e-1",
      userId: "local",
      description: "a team meeting where I need to speak up",
      happensOn: "2026-03-02",
      context: "work",
      skillIds: ["conf.groups"],
      createdAt: "2026-03-01T09:00:00.000Z",
      resolvedAt: "2026-03-02T18:00:00.000Z",
      outcome: {
        usedTheSkills: "yes",
        difficulty: 2,
        notes: "",
        recordedAt: "2026-03-02T18:00:00.000Z",
      },
    });

    await page.goto("/skills/conf.groups");

    await expect(page.getByText("Work").first()).toBeVisible();
    // One landing is a first signal, never "holding" — the same bar the rest of
    // the product uses for that word.
    await expect(page.getByText(/one signal/i)).toBeVisible();
    await expect(page.getByText(/showed up in the one work situation/i)).toBeVisible();
  });

  test("does not credit a room from a report that the moment never came up", async ({ page }) => {
    await completeOnboarding(page);

    await seedSituation(page, {
      id: "sit-e2e-2",
      userId: "local",
      description: "a family conversation that may not happen",
      happensOn: "2026-03-04",
      context: "family",
      skillIds: ["conf.groups"],
      createdAt: "2026-03-03T09:00:00.000Z",
      resolvedAt: "2026-03-04T18:00:00.000Z",
      outcome: {
        usedTheSkills: "no",
        difficulty: 2,
        notes: "",
        recordedAt: "2026-03-04T18:00:00.000Z",
      },
    });

    await page.goto("/skills/conf.groups");

    // The room is shown as tested and not held — honest — never as a landing.
    await expect(page.getByText("Family").first()).toBeVisible();
    await expect(page.getByText(/one signal/i)).toHaveCount(0);
  });
});
