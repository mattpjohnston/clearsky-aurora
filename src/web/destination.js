export function validateDestination(channel, input) {
  if (typeof input !== "string" || input.length > 500) return null;
  const value = input.trim();
  switch (channel) {
    case "Email":
      return /^[^@\s]+@[a-z\d](?:[a-z\d-]*[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]*[a-z\d])?)+$/i.test(value) ? value : null;
    case "Pushover":
      return /^[a-z\d]{30}$/i.test(value) ? value : null;
    case "Telegram":
      return /^@[a-z][a-z\d_]{4,31}$/i.test(value) ? value : null;
    case "Webhook": {
      if (!/^https:\/\/[^\s/\\]+[^\s\\]*$/i.test(value)) return null;
      const url = URL.parse(value);
      return url && !url.username && !url.password ? value : null;
    }
    default:
      return null;
  }
}
