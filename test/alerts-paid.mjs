import assert from "node:assert/strict";
import test from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright";
import { createServer } from "vite";
import { isolatedStats } from "./cold.mjs";
import { report } from "./reports.mjs";
import { encodeBase64Url } from "../src/push.ts";

const port = Number(process.env.ALERTS_PAID_PORT ?? 5189);
const origin = "http://localhost:" + port;
const viewports = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 390, height: 844 },
];

async function makeBrowserKeys() {
  const vapid = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const vapidPub = encodeBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", vapid.publicKey)));
  const client = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const p256dh = encodeBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", client.publicKey)));
  const auth = encodeBase64Url(crypto.getRandomValues(new Uint8Array(16)));
  return { vapidPub, p256dh, auth };
}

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
        hasPrimaryClass: node.classList.contains("primary"),
        bgLuminance: luminance(style.backgroundColor),
        textLuminance: luminance(style.color),
        borderLuminance: luminance(style.borderTopColor),
        fontWeight: Number(style.fontWeight),
        width: Number(rect.width.toFixed(2)),
        height: Number(rect.height.toFixed(2)),
      };
    };
    return {
      alerts: describe(document.getElementById("alerts")),
      locate: describe(document.getElementById("locate")),
    };
  });
}

async function auditDialogTargets(page, label, viewportWidth) {
  const result = await page.evaluate(() => {
    const controls = [...document.querySelectorAll("#modal button, #modal input, #modal select, #modal a")]
      .filter((el) => {
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") return false;
        const target = el.matches('input[type="checkbox"]') ? (el.closest("label") ?? el) : el;
        const rect = target.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      })
      .map((el) => {
        const target = el.matches('input[type="checkbox"]') ? (el.closest("label") ?? el) : el;
        const rect = target.getBoundingClientRect();
        return { id: el.id || el.name || el.tagName, width: rect.width, height: rect.height };
      });
    return {
      scrollWidth: document.documentElement.scrollWidth,
      controls,
    };
  });
  assert.equal(result.scrollWidth, viewportWidth, `${label}: horizontal overflow`);
  assert.ok(result.controls.length >= 4, `${label}: expected visible controls in modal`);
  for (const control of result.controls) {
    assert.ok(control.width >= 48 && control.height >= 48, `${label}: control below 48x48 ${JSON.stringify(control)}`);
  }
}

function installPushMock(page, { p256dh, auth, endpoint }) {
  return page.addInitScript(
    ({ subP256dh, subAuth, subEndpoint }) => {
      window.__pushPermission = "granted";
      window.__subscribeCount = 0;
      window.__unsubscribeCount = 0;
      window.__swActivated = false;
      const notificationApi = {
        permission: "default",
        requestPermission: async () => {
          notificationApi.permission = window.__pushPermission;
          return window.__pushPermission;
        },
      };
      Object.defineProperty(window, "Notification", {
        configurable: true,
        value: notificationApi,
      });
      Object.defineProperty(window, "PushManager", {
        configurable: true,
        value: function PushManager() {},
      });
      let currentSub = null;
      const makeSub = (suffix = "", appKey = null) => {
        const keyBuffer = appKey
          ? Uint8Array.from(appKey instanceof ArrayBuffer ? new Uint8Array(appKey) : appKey).buffer
          : null;
        return {
          endpoint: subEndpoint + suffix,
          options: { userVisibleOnly: true, applicationServerKey: keyBuffer },
          toJSON: () => ({
            endpoint: subEndpoint + suffix,
            keys: { p256dh: subP256dh, auth: subAuth },
          }),
          unsubscribe: async () => {
            window.__unsubscribeCount++;
            currentSub = null;
            return true;
          },
        };
      };
      window.__seedExistingSub = (keyArray, suffix = "-stale") => {
        currentSub = makeSub(suffix, keyArray);
      };
      window.__setPermission = (perm) => {
        notificationApi.permission = perm;
        window.__pushPermission = perm;
      };
      const activeRegistration = {
        active: { state: "activated" },
        pushManager: {
          getSubscription: async () => currentSub,
          subscribe: async (opts) => {
            window.__subscribeCount++;
            const suffix = window.__subscribeCount > 1 ? `-${window.__subscribeCount}` : "";
            currentSub = makeSub(suffix, opts?.applicationServerKey ?? null);
            return currentSub;
          },
        },
      };
      const inactiveRegistration = {
        active: null,
        pushManager: {
          getSubscription: async () => {
            throw new Error("Service worker is not active yet");
          },
          subscribe: async () => {
            throw new Error("Service worker is not active yet");
          },
        },
      };
      let readyPromise = Promise.resolve(activeRegistration);
      Object.defineProperty(navigator, "serviceWorker", {
        configurable: true,
        value: {
          register: async (scriptUrl) => {
            window.__registeredSw = scriptUrl;
            window.__swActivated = false;
            readyPromise = new Promise((resolve) => {
              setTimeout(() => {
                window.__swActivated = true;
                resolve(activeRegistration);
              }, 25);
            });
            return inactiveRegistration;
          },
          get ready() {
            return readyPromise;
          },
        },
      });
    },
    { subP256dh: p256dh, subAuth: auth, subEndpoint: endpoint },
  );
}

await test("Paid Web Push alerts UI enforces honest CTAs, delivery address, 48px targets, cold #air and test alert unlock", async (t) => {
  const keys = await makeBrowserKeys();
  const server = await createServer({ server: { port, strictPort: true } });
  await server.listen();
  t.after(() => server.close());
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  t.after(() => browser.close());

  const seedPage = await browser.newPage();
  const demo = await (await seedPage.request.get(origin + "/api/demo")).json();
  await seedPage.close();
  const now = Date.UTC(2026, 11, 28, 22);
  const liveGrid = {
    ...demo,
    start: now,
    mode: "live",
    kp: 4.3,
    field: Array(81 * 39).fill(50),
    observed: new Date(now - 4 * 60000).toISOString(),
    forecast: new Date(now + 46 * 60000).toISOString(),
    kpObserved: now - 2 * 60000,
    metUpdated: now - 12 * 60000,
  };

  for (const viewport of viewports) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const fakeEndpoint = "https://fcm.googleapis.com/fcm/send/clearsky-browser-4f8a";
    await installPushMock(page, { p256dh: keys.p256dh, auth: keys.auth, endpoint: fakeEndpoint });

    let configPayload = { mode: "unavailable", ready: false, vapidPublicKey: null };
    const checkoutBodies = [];
    const registerBodies = [];
    let holdRegister = null;

    await page.route("**/api/grid", (route) => route.fulfill({ json: liveGrid }));
    await page.route("**/api/bz", (route) => route.fulfill({ json: {} }));
    await page.route("**/api/alerts/config", (route) => route.fulfill({ json: configPayload }));
    await page.route("**/api/alerts/register-push", async (route) => {
      const body = route.request().postDataJSON();
      registerBodies.push(body);
      if (holdRegister) await holdRegister;
      await route.continue();
    });
    await page.route("**/api/checkout", async (route) => {
      const body = route.request().postDataJSON();
      checkoutBodies.push(body);
      await route.fulfill({ json: { url: "https://checkout.stripe.com/c/pay/cs_test_browser" } });
    });
    await page.route("https://checkout.stripe.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><h1>Stripe Test Checkout</h1>" }),
    );

    await page.goto(origin);
    await page.locator("#markers button").first().waitFor();

    // 1. Cold #air canvas stays painted
    const air = await isolatedStats(page, "air");
    assert.ok(
      air.opaque > 0 && air.fraction > 0.5 && air.distinct > 20,
      `${viewport.name} cold #air: ${JSON.stringify(air)}`,
    );

    // 2. Quiet neutral header Alerts button (>= 48x48, quieter than Find a place)
    const prominence = await measureProminence(page);
    assert.equal(prominence.alerts.hasPrimaryClass, false);
    assert.ok(prominence.alerts.width >= 48 && prominence.alerts.height >= 48);
    assert.ok(prominence.alerts.bgLuminance < prominence.locate.bgLuminance);
    assert.ok(prominence.alerts.textLuminance < prominence.locate.textLuminance);
    assert.ok(prominence.alerts.fontWeight < prominence.locate.fontWeight);

    // 3. Unavailable config disables checkout honestly
    const alertsButton = page.getByRole("button", { name: "Alerts", exact: true });
    await alertsButton.focus();
    await alertsButton.click();
    await page.getByRole("heading", { name: "Clear-sky alerts", exact: true }).waitFor();
    assert.equal(await page.locator("#waitlist").count(), 0);
    await page.getByText(/delivery is unavailable/i).waitFor();
    assert.equal(await page.locator("#pay").isDisabled(), true);
    assert.equal(await page.locator("#enablePush").isDisabled(), true);
    await auditDialogTargets(page, `${viewport.name} unavailable dialog`, viewport.width);
    assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations, []);
    await page.keyboard.press("Escape");
    assert.ok(await alertsButton.evaluate((el) => el === document.activeElement));

    // 4. Live mode: live price labels, no test-mode note
    configPayload = { mode: "live", ready: true, vapidPublicKey: keys.vapidPub };
    await alertsButton.click();
    await page.locator("#pay").getByText("Pay £9 for winter alerts", { exact: true }).waitFor();
    assert.equal(await page.locator("#planNote").isHidden(), true);
    await page.locator("#plan").selectOption("monthly_alerts");
    assert.equal(await page.locator("#pay").innerText(), "Pay £5/month for alerts");
    await page.locator("#plan").selectOption("season_pass");
    await page.keyboard.press("Escape");

    // 5. Test mode: explicit "Test checkout, no charge" note + honest CTA + push registration + checkout
    configPayload = { mode: "test", ready: true, vapidPublicKey: keys.vapidPub };
    await alertsButton.click();
    await page.locator("#payment").getByText("Test checkout, no charge", { exact: true }).waitFor();
    assert.equal(await page.locator("#pay").innerText(), "Continue to test checkout (£9, no charge)");
    await page.locator("#plan").selectOption("monthly_alerts");
    assert.equal(await page.locator("#pay").innerText(), "Continue to test checkout (£5/month, no charge)");
    await page.locator("#plan").selectOption("season_pass");

    // Delivery address input is visible, readonly, required
    const deliveryInput = page.getByLabel("Delivery address", { exact: true });
    assert.equal(await deliveryInput.isVisible(), true);
    assert.equal(await deliveryInput.getAttribute("readonly"), "");
    assert.equal(await deliveryInput.getAttribute("required"), "");
    assert.equal(await deliveryInput.inputValue(), "");

    // Submitting without registering push blocks checkout and focuses Enable browser alerts
    await page.locator("#pay").click();
    assert.equal(await deliveryInput.getAttribute("aria-invalid"), "true");
    assert.equal(checkoutBodies.length, 0);
    assert.ok(await page.locator("#enablePush").evaluate((el) => el === document.activeElement));

    // Blank cloud limit is rejected instead of coercing "" to 0
    await page.locator("#max").fill("");
    await page.getByRole("button", { name: "Enable browser alerts", exact: true }).click();
    assert.equal(await page.locator("#max").getAttribute("aria-invalid"), "true");
    assert.ok(await page.locator("#max").evaluate((el) => el === document.activeElement));
    assert.equal(registerBodies.length, 0);
    await page.locator("#max").fill("25");

    // Denied permission gives an honest error without populating delivery address
    await page.evaluate(() => {
      window.__pushPermission = "denied";
    });
    await page.getByRole("button", { name: "Enable browser alerts", exact: true }).click();
    await page
      .locator("#deliveryStatus")
      .getByText(/notifications are blocked/i)
      .waitFor();
    assert.equal(await deliveryInput.inputValue(), "");

    // Seed a mismatched VAPID key subscription to verify unsubscribe + re-subscribe after delayed SW activation
    await page.evaluate(() => {
      window.__pushPermission = "granted";
      window.__seedExistingSub(Array(65).fill(9), "-oldkey");
    });
    const regResponse = page.waitForResponse((res) => res.url().endsWith("/api/alerts/register-push"));
    await page.getByRole("button", { name: "Enable browser alerts", exact: true }).click();
    assert.equal((await regResponse).status(), 200);
    assert.equal(await page.evaluate(() => window.__registeredSw), "/sw.js");
    assert.equal(await page.evaluate(() => window.__swActivated), true);
    assert.equal(await page.evaluate(() => window.__unsubscribeCount), 1);
    assert.equal(await page.evaluate(() => window.__subscribeCount), 1);
    assert.equal(await deliveryInput.inputValue(), "Browser push · fcm.googleapis.com (…4f8a)");
    assert.equal(await deliveryInput.getAttribute("aria-invalid"), "false");
    assert.equal(registerBodies.length, 1);

    // Revoking browser permission after registration clears stale setup and blocks checkout
    await page.evaluate(() => {
      window.__setPermission("denied");
    });
    await page.locator("#pay").click();
    await page
      .locator("#deliveryStatus")
      .getByText(/notifications are blocked/i)
      .waitFor();
    assert.equal(await deliveryInput.inputValue(), "");
    assert.equal(await deliveryInput.getAttribute("aria-invalid"), "true");
    assert.equal(checkoutBodies.length, 0);
    assert.ok(await page.locator("#enablePush").evaluate((el) => el === document.activeElement));

    // Re-grant permission and re-register cleanly
    await page.evaluate(() => {
      window.__setPermission("granted");
    });
    const regAgain = page.waitForResponse((res) => res.url().endsWith("/api/alerts/register-push"));
    await page.getByRole("button", { name: "Enable browser alerts", exact: true }).click();
    assert.equal((await regAgain).status(), 200);
    assert.equal(await deliveryInput.inputValue(), "Browser push · fcm.googleapis.com (…4f8a)");
    assert.equal(registerBodies.length, 2);

    await auditDialogTargets(page, `${viewport.name} test-mode dialog`, viewport.width);
    assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations, []);

    // Plan is snapshotted and locked while setup refresh + checkout run
    await page.locator("#min").fill("35");
    let releaseRegister;
    holdRegister = new Promise((resolve) => {
      releaseRegister = resolve;
    });
    const refreshWait = page.waitForRequest((req) => req.url().endsWith("/api/alerts/register-push"));
    const checkoutWait = page.waitForResponse((res) => res.url().endsWith("/api/checkout"));
    await page.locator("#pay").click();
    await refreshWait;
    assert.equal(await page.locator("#plan").isDisabled(), true);
    assert.equal(await page.locator("#pay").isDisabled(), true);
    await page.evaluate(() => {
      document.getElementById("plan").value = "monthly_alerts";
    });
    releaseRegister();
    holdRegister = null;
    await checkoutWait;
    await page.getByRole("heading", { name: "Stripe Test Checkout", exact: true }).waitFor();
    assert.equal(checkoutBodies.length, 1);
    assert.deepEqual(Object.keys(checkoutBodies[0]).sort(), ["plan", "setupId"]);
    assert.equal(checkoutBodies[0].plan, "season_pass");
    assert.match(checkoutBodies[0].setupId, /^[0-9a-f-]{36}$/i);

    // 6. Checkout unlock flow: /checkout/success -> #access -> Test disclosure -> Send test alert -> reconnect
    const accessToken = crypto.randomUUID();
    const testRequests = [];
    const updateRequests = [];
    let entitlementPayload = {
      status: "active",
      active: true,
      mode: "test",
      plan: "season_pass",
      expiresAt: "2027-04-30T23:59:59Z",
      token: accessToken,
      channel: "Push",
      maskedEndpoint: "fcm.googleapis.com (…4f8a)",
      pushGone: false,
    };
    await page.route("**/api/entitlement?*", (route) => route.fulfill({ json: entitlementPayload }));
    await page.route("**/api/alerts/test", async (route) => {
      testRequests.push(route.request().postDataJSON());
      await route.fulfill({ json: { ok: true, status: 201, maskedEndpoint: "fcm.googleapis.com (…4f8a)" } });
    });
    await page.route("**/api/alerts/update-push", async (route) => {
      updateRequests.push(route.request().postDataJSON());
      await route.fulfill({ json: { ok: true, maskedEndpoint: "fcm.googleapis.com (…8a-2)" } });
    });

    await page.goto(origin + "/checkout/success?session_id=cs_test_browser_unlock");
    await page.getByRole("heading", { name: "Access confirmed", exact: true }).waitFor();
    assert.equal(await page.locator("#accessModeNote").isVisible(), true);
    assert.equal(await page.locator("#accessModeNote").innerText(), "Test checkout, no charge");
    assert.match(await page.locator("#accessDelivery").innerText(), /Browser push · fcm\.googleapis\.com \(…4f8a\)/);
    await auditDialogTargets(page, `${viewport.name} access dialog`, viewport.width);
    assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations, []);

    const sendTestButton = page.getByRole("button", { name: "Send test alert", exact: true });
    await sendTestButton.click();
    await page
      .locator("#message")
      .getByText(/Alert accepted by push service/i)
      .waitFor();
    assert.deepEqual(testRequests, [{ token: accessToken }]);

    // Expired push state (`pushGone: true`) on private ?token= link preserves Test disclosure & reconnects cleanly
    entitlementPayload = { ...entitlementPayload, pushGone: true };
    await page.goto(origin + "/checkout/success?token=" + accessToken);
    const reconnectButton = page.getByRole("button", { name: "Re-enable browser alerts", exact: true });
    await reconnectButton.waitFor();
    assert.equal(await page.locator("#accessModeNote").isVisible(), true);
    assert.equal(await page.locator("#accessModeNote").innerText(), "Test checkout, no charge");
    await auditDialogTargets(page, `${viewport.name} access dialog with reconnect`, viewport.width);
    assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations, []);
    await reconnectButton.click();
    await page
      .locator("#message")
      .getByText(/Browser alerts reconnected/i)
      .waitFor();
    assert.equal(updateRequests.length, 1);
    assert.equal(updateRequests[0].token, accessToken);
    assert.equal(await reconnectButton.isHidden(), true);

    // Live-mode entitlement hides the test checkout disclosure
    entitlementPayload = { ...entitlementPayload, mode: "live", pushGone: false };
    await page.goto(origin + "/checkout/success?token=" + accessToken);
    await page.getByRole("heading", { name: "Access confirmed", exact: true }).waitFor();
    assert.equal(await page.locator("#accessModeNote").isHidden(), true);

    assert.deepEqual(consoleErrors, [], `${viewport.name}: unexpected console errors`);
    assert.deepEqual(pageErrors, [], `${viewport.name}: unexpected page errors`);
    await context.close();
  }

  // Real local Workers RateLimit binding throttles bursts on /api/alerts/register-push with HTTP 429.
  const payload = JSON.stringify({
    subscription: {
      endpoint: "https://fcm.googleapis.com/fcm/send/burst-4f8a",
      keys: { p256dh: keys.p256dh, auth: keys.auth },
    },
    pins: ["57.07,-3.66"],
    aurora: 30,
    cloud: 25,
  });
  for (let i = 0; i < 10; i++) {
    const res = await fetch(origin + "/api/alerts/register-push", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.77" },
      body: payload,
    });
    assert.equal(res.status, 200, `request ${i + 1} within burst limit should succeed`);
  }
  const throttled = await fetch(origin + "/api/alerts/register-push", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.77" },
    body: payload,
  });
  assert.equal(throttled.status, 429, "11th request within 60s from same IP must be rate limited");
  assert.equal(throttled.headers.get("retry-after"), "60");

  // Navigating to Alerts from a local report opens the paid alerts dialog
  const reportPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const londonHtml = await (await report("/tonight/london")).text();
  await reportPage.route(origin + "/tonight/london", (route) =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body: londonHtml }),
  );
  await reportPage.route("**/api/grid", (route) => route.fulfill({ json: liveGrid }));
  await reportPage.route("**/api/bz", (route) => route.fulfill({ json: {} }));
  await reportPage.route("**/api/alerts/config", (route) =>
    route.fulfill({ json: { mode: "test", ready: true, vapidPublicKey: keys.vapidPub } }),
  );
  await reportPage.goto(origin + "/tonight/london");
  await reportPage.getByRole("link", { name: "Alerts", exact: true }).click();
  await reportPage.getByRole("heading", { name: "Clear-sky alerts", exact: true }).waitFor();
  assert.equal(await reportPage.locator("#deliveryAddress").isVisible(), true);
  assert.equal(
    await reportPage.locator("#payment").getByText("Test checkout, no charge", { exact: true }).isVisible(),
    true,
  );
  await reportPage.close();

  // Stale setup 409 handling: VAPID key rotation refreshes & retries checkout; mode switch stops & updates CTA honestly.
  {
    const rotatedKeys = await makeBrowserKeys();
    const staleContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const stalePage = await staleContext.newPage();
    const stalePageErrors = [];
    stalePage.on("pageerror", (err) => stalePageErrors.push(err.message));
    await installPushMock(stalePage, {
      p256dh: keys.p256dh,
      auth: keys.auth,
      endpoint: "https://fcm.googleapis.com/fcm/send/stale-409-3e1a",
    });

    let staleConfig = { mode: "test", ready: true, vapidPublicKey: keys.vapidPub };
    const staleCheckoutCalls = [];
    let staleCheckoutHandler = async (route) => route.fulfill({ status: 409, json: { code: "setup_stale" } });
    await stalePage.route("**/api/grid", (route) => route.fulfill({ json: liveGrid }));
    await stalePage.route("**/api/bz", (route) => route.fulfill({ json: {} }));
    await stalePage.route("**/api/alerts/config", (route) => route.fulfill({ json: staleConfig }));
    await stalePage.route("**/api/alerts/register-push", async (route) => {
      await route.fulfill({ json: { setupId: crypto.randomUUID(), maskedEndpoint: "fcm.googleapis.com (…3e1a)" } });
    });
    await stalePage.route("**/api/checkout", async (route) => {
      staleCheckoutCalls.push(route.request().postDataJSON());
      await staleCheckoutHandler(route);
    });
    await stalePage.route("https://checkout.stripe.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><h1>Stripe Rotated Checkout</h1>" }),
    );

    await stalePage.goto(origin);
    await stalePage.locator("#markers button").first().waitFor();
    await stalePage.getByRole("button", { name: "Alerts", exact: true }).click();
    await stalePage.locator("#pay").getByText("Continue to test checkout (£9, no charge)", { exact: true }).waitFor();
    await stalePage.getByRole("button", { name: "Enable browser alerts", exact: true }).click();
    await stalePage
      .locator("#deliveryStatus")
      .getByText(/registered for alerts/i)
      .waitFor();

    // Case A: Billing mode switched test -> live on 409 => must NOT silently proceed to live charge; updates CTA & clears setup.
    staleConfig = { mode: "live", ready: true, vapidPublicKey: keys.vapidPub };
    await stalePage.locator("#pay").click();
    await stalePage.locator("#pay").getByText("Pay £9 for winter alerts", { exact: true }).waitFor();
    assert.equal(await stalePage.locator("#planNote").isHidden(), true);
    assert.equal(await stalePage.locator("#deliveryAddress").inputValue(), "");
    assert.equal(staleCheckoutCalls.length, 1, "mode change on 409 must NOT auto-retry live checkout");
    assert.ok(await stalePage.locator("#enablePush").evaluate((el) => el === document.activeElement));

    // Case B: VAPID key rotated in same mode (live -> live) on 409 => refreshes config, re-subscribes, and retries checkout!
    await stalePage.getByRole("button", { name: "Enable browser alerts", exact: true }).click();
    await stalePage
      .locator("#deliveryStatus")
      .getByText(/registered for alerts/i)
      .waitFor();
    const subsBeforeRotation = await stalePage.evaluate(() => window.__subscribeCount);
    let rotationCalls = 0;
    staleConfig = { mode: "live", ready: true, vapidPublicKey: rotatedKeys.vapidPub };
    staleCheckoutHandler = async (route) => {
      rotationCalls++;
      if (rotationCalls === 1) return route.fulfill({ status: 409, json: { code: "setup_stale" } });
      return route.fulfill({ json: { url: "https://checkout.stripe.com/c/pay/cs_live_rotated" } });
    };
    await stalePage.locator("#pay").click();
    await stalePage.getByRole("heading", { name: "Stripe Rotated Checkout", exact: true }).waitFor();
    assert.equal(rotationCalls, 2);
    assert.notEqual(staleCheckoutCalls.at(-1).setupId, staleCheckoutCalls.at(-2).setupId);
    assert.ok(subsBeforeRotation >= 1);
    assert.deepEqual(stalePageErrors, []);
    await staleContext.close();
  }
});
