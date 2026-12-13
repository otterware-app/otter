const decode = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/**
 * Compose's fields from a mailto: link (RFC 6068). Parsed by hand: React Native's URL reads no
 * path but an http(s) one, and a mailto's "+" is a plus, not a space.
 */
export function mailtoFields(href: string) {
  const [address = "", query = ""] = href
    .replace(/^mailto:/i, "")
    .split("#")[0]!
    .split("?");
  const fields = { to: decode(address), cc: "", bcc: "", subject: "", body: "" };
  for (const pair of query.split("&")) {
    const [name = "", ...value] = pair.split("=");
    const key = decode(name).toLowerCase();
    const text = decode(value.join("="));
    if (key === "to" || key === "cc" || key === "bcc") {
      fields[key] = [fields[key], text].filter(Boolean).join(", ");
    } else if (key === "subject" || key === "body") {
      fields[key] = text;
    }
  }
  return fields;
}

export function composeHref(href: string) {
  const fields = mailtoFields(href);
  const query = Object.entries(fields)
    .filter(([, value]) => value)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&");
  return query ? `/compose?${query}` : "/compose";
}
