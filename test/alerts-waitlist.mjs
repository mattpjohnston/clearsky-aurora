import assert from "node:assert/strict";
import test from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright";
import { createServer } from "vite";
import { isolatedStats } from "./cold.mjs";
import { report } from "./reports.mjs";

const port = Number(process.env.ALERTS_WAITLIST_PORT ?? 5188);
const origin = "http://localhost:" + port;
const viewports = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 390, height: 844 },
];

async function measureProminence(page) {
  return page.evaluate(async () => {
    await document.fonts.ready;
    const luminance = (cssColor) => {
      const match = cssColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
      if (!match) return 0;
      const alpha = match[4] == null ? 1 : Number(match[4]);
      const channels = [Number(match[1]), Number(match[2]), Number(match[3])].map((value) => {
        const s = (value * alpha) / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    };
    const describe = (node) => {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return {
        id: node.id || null,
        text: (node.innerText || node.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim(),
        hasPrimaryClass: node.classList.contains("primary"),
        bg: style.backgroundColor,
        bgLuminance: luminance(style.backgroundColor),
        textColor: style.color,
        textLuminance: luminance(style.color),
        borderColor: style.borderTopColor,
        borderLuminance: luminance(style.borderTopColor),
        fontWeight: Number(style.fontWeight),
        width: Number(rect.width.toFixed(2)),
        height: Number(rect.height.toFixed(2)),
      };
    };
    const visibleControls = [...document.querySelectorAll("button, a")]
      .filter((el) => {
        if (el.closest("dialog") || el.closest("details:not([open])")) return false;
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      })
      .map(describe);
    return {
      alerts: describe(document.getElementById("alerts")),
      locate: describe(document.getElementById("locate")),
      maxBgLuminance: Math.max(...visibleControls.map((c) => c.bgLuminance)),
      maxTextLuminance: Math.max(...visibleControls.map((c) => c.textLuminance)),
      maxWeight: Math.max(...visibleControls.map((c) => c.fontWeight)),
      brighterCount: visibleControls.filter(
        (c) => c.id !== "alerts" && c.textLuminance > describe(document.getElementById("alerts")).textLuminance,
      ).length,
    };
  });
}

await test("Alerts flow is a free coming-soon waitlist with no checkout and toned-down button", async (t) => {
  const server = await createServer({ server: { port, strictPort: true } });
  await server.listen();
  t.after(() => server.close());
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  t.after(() => browser.close());

  for (const viewport of viewports) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const requests = [];
    const errors = [];
    page.on("request", (req) => requests.push(req.url()));
    page.on("pageerror", (err) => errors.push(err.message));
    await page.route("**/api/grid", (route) => route.fulfill({ status: 503, body: "" }));
    await page.goto(origin);
    await page.locator("#markers button").first().waitFor();

    // Cold #air canvas stays painted alongside the Alerts change.
    const air = await isolatedStats(page, "air");
    assert.ok(
      air.opaque > 0 && air.fraction > 0.5 && air.distinct > 20,
      `${viewport.name} cold #air: ${JSON.stringify(air)}`,
    );

    // Alerts button must be >= 48px and must NOT be the brightest / most prominent control on the page.
    const prominence = await measureProminence(page);
    assert.equal(prominence.alerts.hasPrimaryClass, false, `${viewport.name}: #alerts must not carry .primary`);
    assert.ok(
      prominence.alerts.width >= 48 && prominence.alerts.height >= 48,
      `${viewport.name} #alerts size: ${JSON.stringify(prominence.alerts)}`,
    );
    assert.ok(
      prominence.locate.width >= 48 && prominence.locate.height >= 48,
      `${viewport.name} #locate size: ${JSON.stringify(prominence.locate)}`,
    );
    assert.ok(
      prominence.alerts.bgLuminance < 0.05,
      `${viewport.name}: #alerts background must stay dark, got ${prominence.alerts.bg} (${prominence.alerts.bgLuminance})`,
    );
    assert.ok(
      prominence.alerts.bgLuminance < prominence.locate.bgLuminance,
      `${viewport.name}: #alerts background must be dimmer than #locate (${JSON.stringify(prominence)})`,
    );
    assert.ok(
      prominence.alerts.textLuminance < prominence.locate.textLuminance,
      `${viewport.name}: #alerts text must be quieter than #locate (${JSON.stringify(prominence)})`,
    );
    assert.ok(
      prominence.alerts.borderLuminance < prominence.locate.borderLuminance,
      `${viewport.name}: #alerts border must be quieter than #locate (${JSON.stringify(prominence)})`,
    );
    assert.ok(
      prominence.alerts.fontWeight < prominence.locate.fontWeight,
      `${viewport.name}: #alerts font weight must be lighter than #locate (${JSON.stringify(prominence)})`,
    );
    assert.ok(
      prominence.alerts.bgLuminance < prominence.maxBgLuminance &&
        prominence.alerts.textLuminance < prominence.maxTextLuminance &&
        prominence.brighterCount > 0,
      `${viewport.name}: #alerts must not be the brightest or most prominent control (${JSON.stringify(prominence)})`,
    );

    // Opening Alerts shows the free coming-soon waitlist with no checkout or payment step.
    const alertsButton = page.getByRole("button", { name: "Alerts", exact: true });
    await alertsButton.focus();
    await alertsButton.click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    const dialogText = await dialog.innerText();
    assert.match(dialogText, /not live yet/i, `${viewport.name}: dialog must state alerts are not live`);
    assert.match(dialogText, /no charge/i, `${viewport.name}: dialog must state there is no charge`);
    assert.match(
      dialogText,
      /store your email only to notify you when clear-sky alerts launch/i,
      `${viewport.name}: dialog must state what the email is used for`,
    );
    assert.match(dialogText, /waitlist/i, `${viewport.name}: dialog must clearly identify the waitlist`);
    assert.doesNotMatch(
      dialogText,
      /continue to pay|checkout|stripe|£\s*\d+|per month|season pass|winter pass|capshock/i,
      `${viewport.name}: Alerts dialog must contain no payment, checkout, or unrelated support copy`,
    );
    assert.equal(await page.locator("#payment, #pay, #plan, #channel").count(), 0);

    // Every interactive element in the waitlist dialog meets 48px tap targets with zero overflow and zero axe issues.
    const dialogTargets = await page.evaluate(() => {
      const items = [...document.querySelectorAll("#modal button, #modal input")].filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      return {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        controls: items.map((el) => {
          const rect = el.getBoundingClientRect();
          return { id: el.id, width: rect.width, height: rect.height };
        }),
      };
    });
    assert.equal(dialogTargets.scrollWidth, viewport.width);
    assert.ok(dialogTargets.controls.length >= 3);
    for (const control of dialogTargets.controls) {
      assert.ok(
        control.width >= 48 && control.height >= 48,
        `${viewport.name} dialog target ${JSON.stringify(control)}`,
      );
    }
    const { violations } = await new AxeBuilder({ page }).analyze();
    assert.deepEqual(
      violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
      [],
      `${viewport.name}: accessibility violations in Alerts waitlist dialog`,
    );

    // Invalid email is rejected client-side without leaving the dialog or calling checkout/waitlist.
    const emailInput = page.getByLabel("Email address", { exact: true });
    const submitButton = page.getByRole("button", { name: "Join free waitlist", exact: true });
    await emailInput.fill("bad-email");
    await submitButton.click();
    assert.equal(await emailInput.getAttribute("aria-invalid"), "true");
    assert.equal(await emailInput.inputValue(), "bad-email");
    assert.match(await page.locator("#waitlistError").innerText(), /valid email/i);
    assert.equal(requests.filter((u) => u.includes("/api/waitlist")).length, 0);

    // Valid email posts to /api/waitlist (persisted in local Miniflare R2) and never calls /api/checkout or Stripe.
    const email = `watcher-${viewport.name}@example.com`;
    const firstResponse = page.waitForResponse((res) => res.url().endsWith("/api/waitlist"));
    await emailInput.fill(email);
    await submitButton.click();
    assert.equal((await firstResponse).status(), 200);
    await page
      .locator("#message")
      .getByText(/on the waitlist.*no charge/i)
      .waitFor();
    assert.equal(new URL(page.url()).pathname, "/");
    assert.equal(await emailInput.inputValue(), "");
    assert.equal(await emailInput.evaluate((el) => el.matches(":user-invalid")), false);

    // Duplicate email submission succeeds idempotently.
    const dupResponse = page.waitForResponse((res) => res.url().endsWith("/api/waitlist"));
    await emailInput.fill(email.toUpperCase());
    await submitButton.click();
    assert.equal((await dupResponse).status(), 200);
    await page
      .locator("#message")
      .getByText(/on the waitlist.*no charge/i)
      .waitFor();

    // Rate-limited and server error responses keep the user's input intact so they can retry.
    await page.route("**/api/waitlist", (route) =>
      route.fulfill({
        status: 429,
        headers: { "Retry-After": "60" },
        json: { error: "Too many attempts. Wait a minute and try again." },
      }),
    );
    await emailInput.fill("throttled@example.com");
    await submitButton.click();
    await page
      .locator("#message")
      .getByText(/too many attempts/i)
      .waitFor();
    assert.equal(await emailInput.inputValue(), "throttled@example.com");

    await page.unroute("**/api/waitlist");
    await page.route("**/api/waitlist", (route) =>
      route.fulfill({ status: 503, json: { error: "Waitlist signup is unavailable right now. Try again shortly." } }),
    );
    await emailInput.fill("retry@example.com");
    await submitButton.click();
    await page
      .locator("#message")
      .getByText(/unavailable/i)
      .waitFor();
    assert.equal(await emailInput.inputValue(), "retry@example.com");

    // Escape closes the dialog and returns focus to the Alerts opener.
    await page.keyboard.press("Escape");
    assert.ok(await dialog.isHidden());
    assert.ok(await alertsButton.evaluate((el) => el === document.activeElement));

    // Confirm zero requests ever touched checkout or Stripe.
    const forbidden = requests.filter(
      (u) => u.includes("/api/checkout") || u.includes("/checkout/") || u.includes("stripe"),
    );
    assert.deepEqual(forbidden, [], `${viewport.name}: Alerts flow must never reach checkout or Stripe`);
    assert.deepEqual(errors, []);
    await context.close();
  }

  // Real local Workers RateLimit binding throttles bursts from the same client IP with HTTP 429.
  for (let i = 0; i < 10; i++) {
    const res = await fetch(origin + "/api/waitlist", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.42" },
      body: JSON.stringify({ email: `burst-${i}@example.com` }),
    });
    assert.equal(res.status, 200, `request ${i + 1} within burst limit should succeed`);
  }
  const throttled = await fetch(origin + "/api/waitlist", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.42" },
    body: JSON.stringify({ email: "burst-over@example.com" }),
  });
  assert.equal(throttled.status, 429, "11th request within 60s from same IP must be rate limited");
  assert.equal(throttled.headers.get("retry-after"), "60");

  // Navigating to Alerts from a local report opens the waitlist dialog with zero checkout/Stripe calls.
  const reportPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const reportRequests = [];
  reportPage.on("request", (req) => reportRequests.push(req.url()));
  const londonHtml = await (await report("/tonight/london")).text();
  await reportPage.route(origin + "/tonight/london", (route) =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body: londonHtml }),
  );
  await reportPage.route("**/api/grid", (route) => route.fulfill({ status: 503, body: "" }));
  await reportPage.goto(origin + "/tonight/london");
  await reportPage.getByRole("link", { name: "Alerts", exact: true }).click();
  await reportPage.getByRole("heading", { name: "Alerts waitlist", exact: true }).waitFor();
  const reportDialogText = await reportPage.getByRole("dialog").innerText();
  assert.match(reportDialogText, /not live yet/i);
  assert.match(reportDialogText, /no charge/i);
  assert.doesNotMatch(reportDialogText, /continue to pay|checkout|stripe|£\s*\d+/i);
  assert.deepEqual(
    reportRequests.filter((u) => u.includes("/api/checkout") || u.includes("/checkout/") || u.includes("stripe")),
    [],
  );
  await reportPage.close();
});
