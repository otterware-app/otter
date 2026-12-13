import { openLink } from "@otter/otter-web/extension-kit";
import { Button } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import { Textarea } from "@otter/ui/components/textarea";
import { toast } from "@otter/ui/components/toast";
import { useEffect, useRef, useState } from "react";
import { accountingApi, type BankApplication } from "../../shared/api";
import { errorText, useBankApplication, useRefresh } from "../../shared/hooks";
import { useDialogActions, useDialogVisit } from "../actions";

/** Settings' way to it: set up, replace or remove, with no bank to connect after. */
export function OwnBankApplicationDialog() {
  const { close } = useDialogVisit();
  const application = useBankApplication();
  return application.data ? (
    <BankApplicationDialog application={application.data} onDone={close} onLeave={close} />
  ) : null;
}

export function BankApplicationDialog({
  application,
  onDone,
  onLeave,
}: {
  application: BankApplication;
  /** Saved: what comes next. */
  onDone: () => void;
  /** Left without saving. */
  onLeave: () => void;
}) {
  const refresh = useRefresh();
  const file = useRef<HTMLInputElement>(null);
  const [appId, setAppId] = useState(application.appId ?? "");
  const [privateKey, setPrivateKey] = useState("");
  const { submit, current, pending } = useDialogActions();
  const { close } = useDialogVisit();
  const lastRead = useRef(0);
  useEffect(
    () => () => {
      lastRead.current++;
    },
    [],
  );
  const readKey = async (key: File) => {
    const id = ++lastRead.current;
    try {
      const data = await key.text();
      if (id === lastRead.current && current()) setPrivateKey(data);
    } catch (error) {
      if (id === lastRead.current && current()) toast.error(errorText(error));
    }
  };
  const saved = useRef(false);
  const leave = () => (saved.current ? onDone() : onLeave());
  const run = (work: () => Promise<unknown>, done: string, then: () => void) =>
    submit(async () => {
      await work();
      if (!current()) return;
      await refresh();
      if (!current()) return;
      toast.success(done);
      then();
    });
  return (
    <Dialog
      open
      size="large"
      title="Your Enable Banking application"
      description="Banks are reached through Enable Banking, a licensed service, as an application that is yours: free for your own accounts, and nobody else's stands in. You set it up once, for every workspace you own. Otter keeps its key sealed, to sync for you."
      onOpenChange={(open) => !open && (saved.current || !pending) && leave()}
      confirmLabel={pending ? "Checking…" : "Save"}
      confirmDisabled={appId.trim().length < 8 || privateKey.trim().length < 200 || pending}
      onConfirm={() =>
        run(
          () =>
            accountingApi.setBankApplication({
              appId: appId.trim(),
              privateKey: privateKey.trim(),
            }),
          "Your Enable Banking application is set",
          () => {
            saved.current = true;
          },
        )
      }
      destructiveAction={
        application.appId
          ? {
              label: "Remove",
              onClick: () =>
                run(
                  () => accountingApi.removeBankApplication(),
                  "Removed. Its bank connections have ended; their entries stay.",
                  close,
                ),
            }
          : undefined
      }
    >
      <div className="flex flex-col gap-4">
        <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-body text-muted-foreground">
          <li>
            Sign up at{" "}
            <button
              type="button"
              className="text-foreground underline underline-offset-2"
              onClick={() => openLink("https://enablebanking.com/")}
            >
              enablebanking.com
            </button>{" "}
            and add an application for production.
          </li>
          <li>
            Give it this redirect URL:
            <span className="mt-1 flex items-center gap-1.5">
              <code className="min-w-0 flex-1 rounded-md bg-foreground/[0.06] px-2 py-1 text-xs break-all text-foreground select-all">
                {application.redirectUrl}
              </code>
              <Button
                size="xs"
                onClick={() =>
                  void navigator.clipboard.writeText(application.redirectUrl).then(
                    () => toast.success("Copied"),
                    () => toast.error("Couldn't copy it."),
                  )
                }
              >
                Copy
              </Button>
            </span>
          </li>
          <li>
            Add your own bank accounts to it there: that is what makes it work without a contract.
          </li>
          <li>Bring its application ID and the private key it gave you.</li>
        </ol>
        <Field label="Application ID">
          <Input
            value={appId}
            maxLength={100}
            font="mono"
            placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
            onChange={(e) => setAppId(e.target.value)}
          />
        </Field>
        <Field
          label="Private key"
          description={
            application.appId
              ? "Kept sealed and never shown again. Paste it only to replace it."
              : "The .pem file. Kept sealed for this workspace, and never shown again."
          }
        >
          <div className="flex flex-col gap-1.5">
            <Textarea
              value={privateKey}
              spellCheck={false}
              placeholder="-----BEGIN PRIVATE KEY-----"
              className="max-h-24 min-h-16 font-mono text-xs"
              onChange={(e) => {
                lastRead.current++;
                setPrivateKey(e.target.value);
              }}
            />
            <input
              ref={file}
              type="file"
              accept=".pem,.key,.txt"
              className="hidden"
              onChange={(e) => {
                const picked = e.target.files?.[0];
                if (picked) void readKey(picked);
                e.target.value = "";
              }}
            />
            <Button size="xs" className="self-start" onClick={() => file.current?.click()}>
              Choose the key file…
            </Button>
          </div>
        </Field>
      </div>
    </Dialog>
  );
}
