import type {
  AccessEntry,
  CreateSharesInput,
  Person,
  ShareRole,
  Sharing,
} from "@otter/contracts/drive";

export const ROLE_LABEL: Record<ShareRole, string> = { viewer: "Viewer", editor: "Editor" };
export const SHARE_ROLES: ShareRole[] = ["viewer", "editor"];

export type Recipients = {
  emails: string[];
  draft: string;
  invalid?: string;
};

export const EMPTY_RECIPIENTS: Recipients = { emails: [], draft: "" };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function completeEmail(draft: string) {
  const email = draft.trim();
  return EMAIL.test(email) ? email.toLowerCase() : null;
}

// A complete address counts even if the user clicks Send before it becomes a chip.
function pendingEmails({ emails, draft }: Recipients) {
  const email = completeEmail(draft);
  return email && !emails.includes(email) ? [...emails, email] : emails;
}

export function pendingInvitation(
  recipients: Recipients,
  role: ShareRole,
  notify: boolean,
  message: string,
): CreateSharesInput | null {
  const emails = pendingEmails(recipients);
  if (!emails.length) return null;
  const note = message.trim();
  return { emails, role, notify, ...(note ? { message: note } : {}) };
}

export function addRecipients(emails: string[], values: string[]): Recipients {
  const next = new Set(emails);
  const rejected: string[] = [];
  for (const raw of values) {
    const email = raw.trim().replace(/^<|>$/g, "").toLowerCase();
    if (!email) continue;
    if (EMAIL.test(email)) next.add(email);
    else rejected.push(raw.trim());
  }
  return {
    emails: [...next],
    draft: rejected.join(" "),
    ...(rejected[0] ? { invalid: rejected[0] } : {}),
  };
}

export function suggestPeople(
  people: Person[],
  sharing: Pick<Sharing, "owner" | "people">,
  emails: string[],
) {
  const taken = new Set(
    [sharing.owner.email, ...sharing.people.map((entry) => entry.email), ...emails].map((email) =>
      email.toLowerCase(),
    ),
  );
  return people.filter((person) => !taken.has(person.email.toLowerCase())).slice(0, 5);
}

export function recipientNames(people: string[]) {
  if (people.length <= 2) return people.join(" and ");
  return `${people.slice(0, 2).join(", ")} and ${people.length - 2} more`;
}

export function shareDetails(
  target: { type: "folder" | "artifact"; name: string },
  data: Sharing | undefined,
) {
  const isDrive = data?.resource.folderKind === "shared";
  const isMyDrive = data?.resource.folderKind === "personal";
  const title = isDrive ? `Manage members of “${target.name}”` : `Share “${target.name}”`;
  const description = isDrive
    ? "Members can open everything in this shared drive. Editors also add and change it."
    : isMyDrive
      ? "My Drive is yours alone. Share the folders and documents in it instead."
      : data && !data.canShare
        ? "You can see who has access. Ask an editor to share it with more people."
        : target.type === "folder"
          ? "People get access to the folder and everything in it."
          : "People get access to this document.";
  return { isDrive, isMyDrive, title, description };
}

export function personAccess(sharing: Sharing, entry: AccessEntry, userId: string | undefined) {
  const self = userId !== undefined && entry.userId === userId;
  // Direct recipients can remove themselves from a document or folder, but not a drive.
  const canLeave = self && sharing.resource.folderKind !== "shared";
  return {
    self,
    canRemove: !entry.inheritedFrom && (sharing.canShare || canLeave),
    canChangeRole: !entry.inheritedFrom && sharing.canShare,
  };
}

export function linkDescription({ link, drive }: Sharing) {
  if (link)
    return link.role === "editor"
      ? "Anyone with the link can view; people who sign in with it can edit"
      : "Anyone on the internet with the link can view";
  const where =
    drive.kind === "shared" ? `members of ${drive.name} and the people added` : "the people added";
  return `Only ${where} can open it`;
}
