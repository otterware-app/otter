import { useEffect, useRef, useState } from "react";
import { useConnectionSignIn } from "@otter/client/connections";
import { readableError } from "@otter/client/errors";
import type { SharedMailAccess } from "@otter/contracts";
import type { MailAccount } from "@otter/contracts/mail-model";
import { mailApi } from "./api.ts";

type Results = Awaited<ReturnType<typeof mailApi.listSharedMailboxes>>;

export function useSharedMailbox(account: MailAccount, onAdded: (added: MailAccount) => void) {
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const signIn = useConnectionSignIn();
  const [email, editEmail] = useState("");
  const [results, setResults] = useState<Results>();
  const [granted, setGranted] = useState(account.sharedMail);
  const [busy, setBusy] = useState<"search" | "add">();
  const [error, setError] = useState("");
  function setEmail(value: string) {
    editEmail(value);
    setError("");
  }
  async function allow(access: SharedMailAccess) {
    if (granted === "directory" || granted === access) return true;
    const result = await signIn.mutateAsync({ account, sharedMail: access });
    if (!active.current) return false;
    if (result && result.id !== account.id)
      throw new Error(`Choose ${account.email} when signing in.`);
    if (result) setGranted(access);
    return !!result;
  }
  async function find(pageToken?: string) {
    setError("");
    setBusy("search");
    try {
      if (!(await allow("directory"))) return;
      const next = await mailApi.listSharedMailboxes(account.id, pageToken);
      setResults({
        ...next,
        mailboxes: [...(pageToken ? (results?.mailboxes ?? []) : []), ...next.mailboxes],
      });
    } catch (err) {
      setError(readableError(err));
    } finally {
      setBusy(undefined);
    }
  }
  async function add() {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError("Enter the shared mailbox’s email address.");
      return;
    }
    setError("");
    setBusy("add");
    try {
      if (!(await allow("address"))) return;
      const selected = results?.mailboxes.find((m) => m.email === email.trim().toLowerCase());
      const added = await mailApi.addSharedMailbox(account.id, email, selected?.userId);
      if (active.current) onAdded(added);
    } catch (err) {
      setError(readableError(err));
    } finally {
      setBusy(undefined);
    }
  }
  return { signIn, email, setEmail, results, busy, error, find, add };
}

export function useSharedFolders(account: MailAccount, onError: (message: string) => void) {
  const [results, setResults] = useState<Awaited<ReturnType<typeof mailApi.listSharedFolders>>>();
  const [busy, setBusy] = useState(false);
  const selected = account.sharedFolders ?? [];
  async function change(path?: string) {
    setBusy(true);
    try {
      if (path) await mailApi.setSharedFolder(account.id, path, !selected.includes(path));
      else setResults(await mailApi.listSharedFolders(account.id));
    } catch (error) {
      onError(readableError(error));
    } finally {
      setBusy(false);
    }
  }
  const paths = new Set([...selected, ...(results ?? []).map((f) => f.path)]);
  return { results, busy, change, paths, selected };
}
