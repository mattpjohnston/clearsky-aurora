import { validateDestination } from "./web/destination.js";

export function stripeMode(key: string | undefined) {
  const mode = /^(?:sk|rk)_(live|test)_[A-Za-z0-9_-]+$/.exec(key ?? "")?.[1];
  return mode === "live" || mode === "test" ? mode : undefined;
}
export const passEnd = "2027-04-30T23:59:59Z";
export const prices = { season_pass: 900, monthly_alerts: 500 };

export async function checkout(req: Request, key: string | undefined, fulfilmentReady: boolean) {
  const fail = (error: string, status = 400) => Response.json({ error }, { status });
  if (!req.headers.get("content-type")?.startsWith("application/json")) return fail("Send JSON.", 415);
  if (Number(req.headers.get("content-length")) > 4096) return fail("Request too large.", 413);
  const input = await req.json<Record<string, unknown>>().catch(() => null);
  const plan = input?.["plan"];
  if (!input || (plan !== "season_pass" && plan !== "monthly_alerts")) return fail("Choose a plan.");
  const { pins = [], channel = "Email", aurora = 30, cloud = 25 } = input;
  if (
    !Array.isArray(pins) ||
    pins.length < 1 ||
    pins.length > 5 ||
    pins.some(
      (pin: unknown) =>
        typeof pin !== "string" ||
        !/^[-\d.]+,[-\d.]+$/.test(pin) ||
        pin.length > 24 ||
        pin.split(",").some((s, i) => !(Math.abs(Number(s)) <= (i ? 180 : 90))),
    ) ||
    typeof channel !== "string" ||
    !["Email", "Pushover", "Telegram", "Webhook"].includes(channel) ||
    typeof aurora !== "number" ||
    aurora < 1 ||
    aurora > 100 ||
    typeof cloud !== "number" ||
    cloud < 0 ||
    cloud > 25
  )
    return fail("Check the pins and alert thresholds.");
  const destination = validateDestination(channel, input["destination"]);
  if (!destination) return fail("Enter a valid delivery destination.");
  const mode = stripeMode(key);
  if (!mode || (mode === "live" && !fulfilmentReady))
    return fail("Checkout is unavailable. Your settings are still here.", 503);
  const monthly = plan === "monthly_alerts";
  if (!monthly && Date.now() >= Date.parse(passEnd) + 1000) return fail("The winter season has ended.");
  const origin = new URL(req.url).origin;
  const body = new URLSearchParams({
    mode: monthly ? "subscription" : "payment",
    success_url: origin + "/checkout/success?session_id={CHECKOUT_SESSION_ID}",
    cancel_url: origin + "/checkout/cancel",
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "gbp",
    "line_items[0][price_data][unit_amount]": String(prices[plan]),
    "line_items[0][price_data][product_data][name]":
      "ClearSky Aurora " + (monthly ? "Dual-Gate Alerts" : "Winter 2026/27 Season Pass"),
    "metadata[plan]": plan,
    "metadata[pins]": pins.join(";"),
    "metadata[channel]": channel,
    "metadata[destination]": destination,
    "metadata[aurora]": String(aurora),
    "metadata[cloud]": String(cloud),
  });
  if (monthly) body.set("line_items[0][price_data][recurring][interval]", "month");
  try {
    const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { Authorization: "Bearer " + key },
      body,
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const data = await res.json<{ url: string; livemode: boolean }>();
      if (data.livemode === (mode === "live") && new URL(data.url).origin === "https://checkout.stripe.com")
        return Response.json({ url: data.url });
    }
  } catch {}
  return fail("Stripe could not open checkout. Try again.", 502);
}
