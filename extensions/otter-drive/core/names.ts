import * as Effect from "effect/Effect";
import * as Random from "effect/Random";

export const safeName = (name: string) =>
  name
    .replace(/[\\/]+/g, "-")
    .replace(/\.\.+/g, ".")
    .trim()
    .slice(0, 200);

/** A slug from the title, with a short random tail so two saves never collide. */
export const slugFor = Effect.fnUntraced(function* (title: string) {
  const base = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  const tail = yield* Random.nextIntBetween(0, 36 ** 3, { halfOpen: true });
  return `${base || "email"}-${tail.toString(36).padStart(3, "0")}`;
});

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function emailPage(subject: string, html: string | null, text: string | null): string {
  const body = html ?? `<pre style="white-space:pre-wrap;font:inherit">${escape(text ?? "")}</pre>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(subject)}</title></head><body>${body}</body></html>`;
}
