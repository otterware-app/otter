const decode = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const address = (text: string | undefined) => {
  const value = decode(text ?? "").toLowerCase();
  return value.includes("@") ? value : undefined;
};

/**
 * A message in Gmail on the web, as agents link one (`https://mail.google.com/mail/u/0/#inbox/<id>`):
 * its Gmail API id, and the account's address when the link names it rather than a number.
 */
export function gmailWebLink(href: string): { id: string; email?: string } | null {
  const match =
    /^https?:\/\/mail\.google\.com\/mail\/(?:u\/([^/?#]+)\/?)?(?:\?([^#]*))?#(.+)$/i.exec(
      href.trim(),
    );
  if (!match) return null;
  const id = match[3]!.split("?")[0]!.split("/").pop()!;
  if (!/^[0-9a-f]{12,16}$/i.test(id)) return null;
  const authuser = (match[2] ?? "")
    .split("&")
    .map((pair) => pair.split("="))
    .find(([name]) => name === "authuser")?.[1];
  const email = address(match[1]) ?? address(authuser);
  return email ? { id: id.toLowerCase(), email } : { id: id.toLowerCase() };
}
