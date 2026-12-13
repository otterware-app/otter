/**
 * What a chat's screen does about the chat its route names: shows the chat that replaced it in
 * its place, or leaves one that's gone. Only while in front: router calls act on the screen in
 * front, so a file open over the chat would be the one replaced.
 */
export function chatRouteAction({
  focused,
  ready,
  exists,
  replacedBy,
}: {
  focused: boolean;
  ready: boolean;
  exists: boolean;
  replacedBy: string | undefined;
}): { replace: string } | "leave" | null {
  if (!focused) return null;
  if (replacedBy) return { replace: replacedBy };
  return ready && !exists ? "leave" : null;
}
