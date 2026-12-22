import { useState } from "react";
import * as S from "effect/Schema";
import {
  driveMembersResponseSchema,
  type DriveMember,
  type ShareRole,
} from "@otter/contracts/drive";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "#/lib/api";
import { Button } from "@/ui/button";
import { Input } from "@/ui/input";
import { RowSelect } from "@/ui/select";
import { toast } from "@/ui/toast";
import { copy } from "../clipboard";
import { announceFoldersChanged, folderLink } from "../folders";
import { DriveScope, useSettingsDrive } from "./drive-scope";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settings-ui";

const readMembers = S.decodeUnknownSync(driveMembersResponseSchema);

export function MembersPane() {
  const { drive } = useSettingsDrive();
  const qc = useQueryClient();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<ShareRole>("editor");
  const [saving, setSaving] = useState(false);
  const enabled = drive?.kind === "shared" && drive.role === "owner";
  const base = `/api/v1/folders/${drive?.id}`;
  const queryKey = ["drive-members", drive?.id];
  const query = useQuery({
    queryKey,
    enabled,
    queryFn: async () => readMembers(await api(`${base}/members`)),
  });

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    if (!enabled) return;
    setSaving(true);
    try {
      await api(`${base}/members`, {
        method: "POST",
        body: JSON.stringify({ email, role }),
      });
      setEmail("");
      await qc.invalidateQueries({ queryKey });
      toast.success("Access granted. Share a link to this drive with them.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }
  async function remove(id: string) {
    try {
      await api(`${base}/members/${id}`, {
        method: "DELETE",
      });
      await qc.invalidateQueries({ queryKey });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  }

  async function transfer(member: DriveMember) {
    if (
      !member.userId ||
      !confirm(`Transfer this shared drive to ${member.email}? You will become an editor.`)
    )
      return;
    try {
      await api(`${base}/owner`, {
        method: "POST",
        body: JSON.stringify({ userId: member.userId }),
      });
      announceFoldersChanged();
      void qc.invalidateQueries({ queryKey: ["actor"] });
      toast.success("Ownership transferred");
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    }
  }

  return (
    <SettingsPageContainer
      scope={<DriveScope />}
      title="Members"
      description={
        drive?.kind === "shared"
          ? `Access to ${drive.name} includes all its folders and documents.`
          : "My Drive is yours alone. Share its folders and documents from their menus, or create a shared drive for a team."
      }
    >
      {enabled ? (
        <>
          <SettingsSection title="Invite people">
            <SettingsRow
              title="Google email"
              description="They sign in with this Google account. No email is sent; copy and send them the drive link."
            >
              <form onSubmit={invite} className="mt-3 flex gap-2">
                <Input
                  aria-label="Email to invite"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                <RowSelect
                  ariaLabel="Access"
                  value={role}
                  options={[
                    { value: "editor", label: "Can edit" },
                    { value: "viewer", label: "Can view" },
                  ]}
                  onValueChange={(v) => setRole(v as typeof role)}
                />
                <Button type="submit" disabled={saving}>
                  Invite
                </Button>
              </form>
            </SettingsRow>
            <SettingsRow
              title="Drive link"
              control={
                <Button onClick={() => void copy(folderLink(drive), "Link copied")}>
                  Copy link
                </Button>
              }
            />
          </SettingsSection>
          <SettingsSection title="People with access">
            {query.data?.data.map((m) => (
              <SettingsRow
                key={m.id}
                title={m.email}
                description={`${m.role === "editor" ? "Can edit" : "Can view"}${m.userId ? "" : " · Pending sign-in"}`}
                control={
                  <div className="flex gap-2">
                    {m.userId ? <Button onClick={() => void transfer(m)}>Make owner</Button> : null}
                    <Button variant="ghost-destructive" onClick={() => void remove(m.id)}>
                      Remove
                    </Button>
                  </div>
                }
              />
            ))}
            {query.error ? <p role="alert">{query.error.message}</p> : null}
            {query.data?.data.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">Only you have access.</p>
            ) : null}
          </SettingsSection>
        </>
      ) : drive?.kind === "shared" ? (
        <p className="p-4 text-sm text-muted-foreground">The drive owner manages invitations.</p>
      ) : null}
    </SettingsPageContainer>
  );
}
