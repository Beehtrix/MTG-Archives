import { openScanTools } from "./scan-tools";
import { test, expect, type Page, type Locator } from "@playwright/test";
type Fixture = {
  user: string;
  tokenBatch: string;
  artBatch: string;
  repairBatch: string;
  goblin: string;
  treasure: string;
  art: string;
  singleTokenBatch?: string;
  singleReverseBatch?: string;
};
const fixture: Fixture = JSON.parse(
  process.env.MTG_PAIRED_REVIEW_FIXTURE ?? "null",
);
test.beforeEach(async ({ page }) => {
  test.skip(
    !fixture,
    "Requires the dedicated paired-browser synthetic actor; no scanner/hardware is used",
  );
  await login(page, fixture.user);
});

test("paired toolbar guides a personal batch on desktop and phone", async ({ page }) => {
  await page.goto(`/imports/scan?batch=${fixture.artBatch}`);
  const bar = page.getByRole("region", { name: "Scanning controls", exact: true });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(bar.locator(".scan-tool-groups button")).toHaveText(["Capture", "Review", "Send to bulk", "Pairing", "Inventory", "Batch"]);
    const steps = bar.getByRole("region", { name: "Batch progress" });
    await expect(steps).toHaveAttribute("data-stage", "review");
    await steps.getByRole("button", { name: "1 to review" }).click();
    const review = await openScanTools(page, "Review");
    await expect(review.getByLabel("Show cards")).toHaveValue("pending");
    await steps.getByRole("link", { name: "Review next card" }).click();
    const inventory = await openScanTools(page, "Inventory");
    await expect(inventory.getByRole("button", { name: "Add 0 confirmed to Inventory" })).toBeDisabled();
    await inventory.getByRole("button", { name: "Open review" }).click();
    await expect(review).toBeVisible();
    await steps.getByRole("button", { name: "1 to review" }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test("single-sided detection, side-specific boundary repairs and normal review controls survive reload and lost acknowledgements", async ({
  page,
}) => {
  test.skip(
    !fixture?.singleTokenBatch,
    "Requires the token-control fixture extension",
  );
  test.setTimeout(120000);
  await page.goto(`/imports/scan?batch=${fixture.singleTokenBatch}`);
  const item = page.getByRole("region", {
    name: "Review both sides",
    exact: true,
  });
  await expect(
    item.getByRole("combobox", { name: "Token sides", exact: true }),
  ).toHaveValue("SINGLE_FRONT");
  await expect(
    item
      .getByRole("group", { name: "Token face 1", exact: true })
      .getByRole("combobox"),
  ).toHaveValue(fixture.goblin + ":0");
  await expect(
    item.getByText(/Automatically detected marketing material/),
  ).toBeVisible();
  await openScanTools(page, "Batch");
  await expect(
    page.getByRole("region", { name: "Batch review defaults", exact: true }),
  ).toBeVisible();
  await item
    .getByRole("combobox", { name: "Condition", exact: true })
    .selectOption("LP");
  await (await openScanTools(page, "Review")).getByRole("button", { name: "Advanced", exact: true }).click();
  await page.getByRole("button", { name: "Review", exact: true }).click();
  let lost = false;
  await page.route(
    `**/api/acquisition/${fixture.singleTokenBatch}/paired`,
    async (route) => {
      const body =
        route.request().method() === "POST"
          ? route.request().postDataJSON()
          : null;
      if (body?.action === "region" && !lost) {
        lost = true;
        await route.fetch();
        await route.abort("failed");
      } else await route.continue();
    },
  );
  await item
    .getByText("Scan 1 · Recognition and image inspection", { exact: true })
    .click();
  await item
    .getByRole("button", { name: "Edit card boundary", exact: true })
    .first()
    .click();
  const editor = page.getByRole("region", {
    name: "Card boundary editor",
    exact: true,
  });
  await editor
    .getByRole("button", { name: "Card corner 1", exact: true })
    .press("ArrowRight");
  await editor
    .getByRole("button", { name: "Apply boundary and recheck", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Retry saved request", exact: true }),
  ).toBeVisible();
  await page.reload();
  await page
    .getByRole("button", { name: "Retry saved request", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Retry saved request", exact: true }),
  ).toHaveCount(0);
  await expect(
    item.getByRole("combobox", { name: "Condition", exact: true }),
  ).toHaveValue("LP");
  const firstState = await (
    await page.request.get(
      `/api/acquisition/${fixture.singleTokenBatch}/paired`,
    )
  ).json();
  const firstRegion = firstState.evidence.find(
    (e: { side: string }) => e.side === "FRONT",
  ).record.manualRegion;
  expect(firstRegion).toBeTruthy();
  await item
    .getByText("Scan 2 · Recognition and image inspection", { exact: true })
    .click();
  await item
    .getByRole("button", { name: "Edit card boundary", exact: true })
    .last()
    .click();
  await editor
    .getByRole("button", { name: "Card corner 2", exact: true })
    .press("ArrowLeft");
  await editor
    .getByRole("button", { name: "Apply boundary and recheck", exact: true })
    .click();
  await expect(editor).toHaveCount(0);
  const both = await (
    await page.request.get(
      `/api/acquisition/${fixture.singleTokenBatch}/paired`,
    )
  ).json();
  expect(
    both.evidence.find((e: { side: string }) => e.side === "FRONT").record
      .manualRegion,
  ).toEqual(firstRegion);
  expect(
    both.evidence.find((e: { side: string }) => e.side === "BACK").record
      .manualRegion,
  ).toBeTruthy();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 950 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `test-results/token-controls-${width}.png`,
      fullPage: true,
    });
  }
  await item
    .getByRole("button", { name: "Recheck both sides", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (
          await (
            await page.request.get(
              `/api/acquisition/${fixture.singleTokenBatch}/paired`,
            )
          ).json()
        ).item.revision,
    )
    .toBe(both.item.revision + 1);
  await expect(
    item
      .getByRole("group", { name: "Token face 1", exact: true })
      .getByRole("combobox"),
  ).toHaveValue(fixture.goblin + ":0");
  await expect(
    item.getByRole("combobox", { name: "Condition", exact: true }),
  ).toHaveValue("LP");
  await item.getByRole("checkbox", { name: /I checked both images/ }).check();
  await item
    .getByRole("button", { name: "Confirm physical item", exact: true })
    .click();
  await (await openScanTools(page, "Inventory"))
    .getByRole("button", { name: "Add 1 confirmed to Inventory", exact: true })
    .click();
  await (await openScanTools(page, "Inventory"))
    .getByRole("button", { name: "Add 1 copy to Inventory", exact: true })
    .click();
  await expect(
    page.getByText("Added 1 copy to Inventory.", { exact: false }),
  ).toBeVisible();
});

test("reverse-first singles and the two-column list retain the same printing controls", async ({
  page,
}) => {
  test.skip(
    !fixture?.singleReverseBatch,
    "Requires the token-control fixture extension",
  );
  await page.goto(`/imports/scan?batch=${fixture.singleReverseBatch}`);
  await expect(
    page.getByRole("combobox", { name: "Token sides", exact: true }),
  ).toHaveValue("SINGLE_BACK");
  await (await openScanTools(page, "Review")).getByRole("button", {name: "2 columns", exact: true })
    .click();
  const list = page.getByRole("region", { name: "Saved cards", exact: true });
  await list.scrollIntoViewIfNeeded();
  await expect(
    list.getByRole("group", { name: "Token face 2", exact: true }),
  ).toBeVisible();
  await list.getByText("Printing filters", { exact: true }).click();
  await list
    .getByRole("textbox", { name: "Set code", exact: true })
    .fill("tst");
  await list
    .getByRole("textbox", { name: "Collector number", exact: true })
    .fill("1");
  await list
    .getByRole("button", { name: "Find printing", exact: true })
    .click();
  await expect(
    list
      .getByRole("group", { name: "Token face 2", exact: true })
      .getByRole("combobox"),
  ).toHaveValue(fixture.goblin + ":0");
  await page.setViewportSize({ width: 390, height: 950 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
async function login(page: Page, user: string) {
  await page.goto("/login");
  await page.getByLabel(/username or email/i).fill(user);
  await page.getByLabel(/^password$/i).fill("admin123");
  await page.getByRole("button", { name: /^log in$/i }).click();
  await page.waitForURL(/dashboard/);
}
async function search(
  page: Page | Locator,
  label: string,
  query: string,
  identity: string,
) {
  const field = page.getByRole("group", { name: label, exact: true });
  await field.getByRole("textbox").fill(query);
  await field.getByRole("button", { name: "Find printing" }).click();
  await expect(
    field.getByRole("combobox").locator(`option[value="${identity}"]`),
  ).toHaveCount(1);
  await field.getByRole("combobox").selectOption(identity);
}
test("token review preserves drafts and retries the same lost-ACK confirmation before adding one physical copy", async ({
  page,
}) => {
  test.setTimeout(90000);
  await page.goto(`/imports/scan?batch=${fixture.tokenBatch}`);
  const card = page.locator("#paired-card-0");
  await search(card, "Token face 1", "Goblin", fixture.goblin + ":0");
  await search(card, "Token face 2", "Treasure", fixture.treasure + ":0");
  await card
    .getByRole("combobox", { name: "Condition", exact: true })
    .selectOption("LP");
  await page.reload();
  await expect(
    card.getByRole("combobox", { name: "Condition", exact: true }),
  ).toHaveValue("LP");
  const sizes = await card
    .getByRole("region", { name: "Review both sides", exact: true })
    .locator("img")
    .evaluateAll((images) =>
      images.map((i) => i.parentElement!.getBoundingClientRect().height),
    );
  expect(sizes).toHaveLength(4);
  expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThan(2);
  await (await openScanTools(page, "Review")).getByRole("slider", { name: "Paired image size" }).fill("340");
  await page.reload();
  await expect(
    (await openScanTools(page, "Review")).getByRole("slider", { name: "Paired image size" }),
  ).toHaveValue("340");
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await card.getByRole("checkbox", { name: /I checked both images/ }).check();
  let lost = false;
  await page.route(
    `**/api/acquisition/${fixture.tokenBatch}/paired`,
    async (route) => {
      const body = route.request().postDataJSON();
      if (
        route.request().method() === "POST" &&
        body.action === "confirm" &&
        !lost
      ) {
        lost = true;
        await route.fetch();
        await route.abort("failed");
      } else await route.continue();
    },
  );
  await card
    .getByRole("button", { name: "Confirm and next", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Retry saved request", exact: true }),
  ).toBeVisible();
  await expect(
    (await openScanTools(page, "Review")).getByRole("spinbutton", { name: "Item number", exact: true }),
  ).toHaveValue("1");
  await page.reload();
  await page
    .getByRole("button", { name: "Retry saved request", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Retry saved request", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.locator("#paired-card-1"),
  ).toBeFocused();
  await expect(
    (await openScanTools(page, "Review")).getByRole("spinbutton", { name: "Item number", exact: true }),
  ).toHaveValue("2");
  await (await openScanTools(page, "Inventory"))
    .getByRole("button", { name: "Add 1 confirmed to Inventory", exact: true })
    .click();
  await expect(
    page.getByRole("region", {
      name: "Confirm Inventory addition",
      exact: true,
    }),
  ).toContainText("1 copy");
  await (await openScanTools(page, "Inventory"))
    .getByRole("button", { name: "Add 1 copy to Inventory", exact: true })
    .click();
  await expect(
    page.getByText("Added 1 copy to Inventory.", { exact: false }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "1 added", exact: true }).click();
  await expect(
    card.getByRole("heading", { name: "Saved to Inventory", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: "test-results/paired-token-desktop.png",
    fullPage: true,
  });
});
test("art review keeps stamp choices separate and remains usable on desktop and phone", async ({
  page,
}) => {
  await page.goto(`/imports/scan?batch=${fixture.artBatch}`);
  await search(page, "Art-series printing", "Island", fixture.art + ":0");
  await page
    .getByRole("combobox", { name: "Stamp", exact: true })
    .selectOption("GOLD_PLANESWALKER");
  await page
    .getByRole("combobox", { name: "Artwork is on", exact: true })
    .selectOption("BACK");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 950 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await expect(
      page.getByRole("button", { name: "Confirm physical item", exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: `test-results/paired-art-${width}.png`,
      fullPage: true,
    });
  }
  await page.reload();
  await expect(
    page.getByRole("combobox", { name: "Stamp", exact: true }),
  ).toHaveValue("GOLD_PLANESWALKER");
  await expect(
    page.getByRole("button", { name: "Confirm physical item", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("combobox", { name: "Condition", exact: true })
    .selectOption("NM");
  await page.getByRole("checkbox", { name: /I checked both images/ }).check();
  await page
    .getByRole("button", { name: "Confirm physical item", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Confirmed physical item", exact: true }),
  ).toBeVisible();
  const state = await (
    await page.request.get(`/api/acquisition/${fixture.artBatch}/paired`)
  ).json();
  expect(state.item.saved.stamp).toBe("GOLD_PLANESWALKER");
  expect(state.item.review.finish).toBe("NONFOIL");
  await expect(
    page.getByRole("combobox", { name: "Stamp", exact: true }),
  ).toHaveValue("GOLD_PLANESWALKER");
  await expect(
    page.getByRole("combobox", { name: "Stamp", exact: true }),
  ).toBeEnabled();
});
test("pair repair is explicit and never consumes a third image", async ({
  page,
}) => {
  test.setTimeout(60000);
  await page.goto(`/imports/scan?batch=${fixture.repairBatch}`);
  const endpoint = `/api/acquisition/${fixture.repairBatch}/paired`;
  const original = (
    await (await page.request.get(endpoint)).json()
  ).item.photos.map((p: { id: string }) => p.id);
  await page.locator("#paired-card-0")
    .getByRole("button", { name: "Unpair these images", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(endpoint)).json()).repairSources.length,
    )
    .toBe(3);
  const state = await (await page.request.get(endpoint)).json();
  await openScanTools(page, "Pairing");
  const sources = original.map((id: string) =>
    state.repairSources.find((p: { photoId: string }) => p.photoId === id),
  );
  await page
    .getByRole("combobox", { name: "First source", exact: true })
    .selectOption(sources[0].photoId);
  await page
    .getByRole("combobox", { name: "Second source", exact: true })
    .selectOption(sources[1].photoId);
  await page
    .getByLabel("Reason for repair", { exact: true })
    .fill("Checked the two sides of the same physical token");
  await expect(
    page.getByRole("button", { name: "Pair these two images", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("checkbox", {
      name: "These two images are opposite sides of the same physical item.",
      exact: true,
    })
    .check();
  await page
    .getByRole("button", { name: "Pair these two images", exact: true })
    .click();
  await expect
    .poll(async () => (await (await page.request.get(endpoint)).json()).total)
    .toBe(2);
  const after = await (await page.request.get(endpoint)).json();
  expect(after.unresolvedImages).toBe(1);
});
test("profiles are visible at setup and private paired sources reject foreign users and missing origins", async ({
  page,
  browser,
  baseURL,
}) => {
  await page.goto("/imports/scan?input=scanner");
  await openScanTools(page, "Scan settings", "Scan setup");
  await page.getByRole("checkbox", { name: "Scan from a connected scanner" }).check();
  await page
    .getByRole("combobox", { name: "Scan profile", exact: true })
    .selectOption("ART");
  await expect(page.getByText(/Automatic duplex: both sides/)).toBeVisible();
  await page
    .getByRole("combobox", { name: "Scan profile", exact: true })
    .selectOption("TOKEN");
  const source = await (
    await page.request.get(`/api/acquisition/${fixture.artBatch}/paired`)
  ).json();
  const rejected = await page.request.post(
    `/api/acquisition/${fixture.artBatch}/paired`,
    { data: { action: "settle" } },
  );
  expect(rejected.ok()).toBe(false);
  expect(await rejected.text()).toContain("Request origin");
  const context = await browser.newContext({ baseURL });
  try {
    const foreign = await context.newPage();
    await login(foreign, fixture.user + "-other");
    const denied = await foreign.request.get(
      `/api/acquisition/${fixture.artBatch}/paired`,
    );
    expect(denied.status()).toBe(403);
    const photo = await foreign.request.get(
      `/api/acquisition/${fixture.artBatch}/photos/${source.item.photos[0].id}`,
    );
    expect(photo.status()).toBe(403);
  } finally {
    await context.close();
  }
});

test("pair-aware bulk confirmation retries a lost reply and commits two physical copies once", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90000);
  await page.goto(`/imports/scan?batch=${fixture.tokenBatch}`);
  await openScanTools(page, "Batch");
  const defaults = page.getByRole("region", {
    name: "Batch review defaults",
    exact: true,
  });
  await defaults
    .getByRole("combobox", { name: "Batch condition", exact: true })
    .selectOption("NM");
  await defaults
    .getByRole("button", { name: "Save batch defaults", exact: true })
    .click();
  await expect(
    defaults.getByText("Batch defaults saved.", { exact: true }),
  ).toBeVisible();
  await (await openScanTools(page, "Review")).getByRole("button", {name: "2 columns", exact: true })
    .click();
  const list = page.getByRole("region", { name: "Saved cards", exact: true });
  await list
    .getByRole("heading", { name: "Card 3", exact: true })
    .scrollIntoViewIfNeeded();
  const rows = list.getByRole("region", {
    name: "Review both sides",
    exact: true,
  });
  await expect(rows).toHaveCount(2);
  for (let i = 0; i < 2; i++) {
    const row = rows.nth(i);
    await search(row, "Token face 1", "Goblin", fixture.goblin + ":0");
    await search(row, "Token face 2", "Treasure", fixture.treasure + ":0");
    await expect(
      row.getByRole("combobox", { name: "Condition", exact: true }),
    ).toHaveValue("NM");
    await row.getByRole("checkbox", { name: /I checked both images/ }).check();
  }
  let lost = false;
  let frozen: { reviews: { slotId: string; revision: number }[] } | undefined;
  let partialStatus: number | undefined;
  await page.route(
    `**/api/acquisition/${fixture.tokenBatch}/paired`,
    async (route) => {
      const body =
        route.request().method() === "POST"
          ? route.request().postDataJSON()
          : null;
      if (body?.action === "confirm-many" && !lost) {
        lost = true;
        frozen = body;
        // Reject the second source binding after the first review commits, then
        // lose that response. Retry must resume the original approved array.
        const partial = {
          ...body,
          reviews: body.reviews.map((review: object, index: number) =>
            index === 1
              ? { ...review, sourceFingerprint: "0".repeat(64) }
              : review,
          ),
        };
        partialStatus = (
          await route.fetch({ postData: JSON.stringify(partial) })
        ).status();
        await route.abort("failed");
      } else await route.continue();
    },
  );
  await (await openScanTools(page, "Review"))
    .getByRole("button", { name: "Confirm 2 checked items", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Retry saved request", exact: true }),
  ).toBeVisible();
  await expect.poll(() => partialStatus).toBe(409);
  const partial = await (
    await page.request.get(`/api/acquisition/${fixture.tokenBatch}/paired`)
  ).json();
  expect(partial.confirmed).toBe(1);
  const firstPage = partial.entries.find(
    (entry: { slotId: string }) => entry.slotId === frozen!.reviews[0].slotId,
  ).page;
  const firstAfterPrefix = await (
    await page.request.get(
      `/api/acquisition/${fixture.tokenBatch}/paired?page=${firstPage}`,
    )
  ).json();
  expect(firstAfterPrefix.item.revision).toBe(frozen!.reviews[0].revision + 1);
  await page.reload();
  await page
    .getByRole("button", { name: "Retry saved request", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Retry saved request", exact: true }),
  ).toHaveCount(0);
  const firstAfterRetry = await (
    await page.request.get(
      `/api/acquisition/${fixture.tokenBatch}/paired?page=${firstPage}`,
    )
  ).json();
  expect(firstAfterRetry.item.revision).toBe(firstAfterPrefix.item.revision);
  const duplicate = await page.request.post(
    `/api/acquisition/${fixture.tokenBatch}/paired`,
    {
      headers: { Origin: new URL(baseURL!).origin },
      data: {
        action: "confirm-many",
        reviews: [frozen!.reviews[0], frozen!.reviews[0]],
      },
    },
  );
  expect(duplicate.status()).toBe(409);
  expect(await duplicate.text()).toContain("once");
  await (await openScanTools(page, "Inventory"))
    .getByRole("button", { name: "Add 2 confirmed to Inventory", exact: true })
    .click();
  await (await openScanTools(page, "Inventory"))
    .getByRole("button", { name: "Add 2 copies to Inventory", exact: true })
    .click();
  await expect(
    page.getByText("Added 2 copies to Inventory.", { exact: false }),
  ).toBeVisible();
});
