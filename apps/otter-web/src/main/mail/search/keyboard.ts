export function searchKey(
  event: Pick<KeyboardEvent, "key" | "isComposing" | "defaultPrevented">,
  query: string,
) {
  if (event.isComposing || event.defaultPrevented) return;
  if (event.key === "Escape") return query.trim() ? "clear" : "exit";
  if (event.key === "ArrowDown") return "results";
  if (event.key === "Enter" && query.trim()) return "commit";
}
