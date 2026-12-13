import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { useState } from "react";
import { useDialogActions } from "../actions";
import { accountingApi, type Account, type Workspace } from "../../shared/api";
import { ACCOUNT_KINDS } from "../../shared/filters";
import { parseMoney } from "../../shared/money";
import { openingBalance } from "./entry-fields";

const CURRENCIES = ["EUR", "USD", "GBP", "CHF", "SEK", "NOK", "DKK", "PLN", "CAD", "AUD", "JPY"];

export function AccountDialog({ workspace, account }: { workspace: Workspace; account?: Account }) {
  const { pending, close, save: change } = useDialogActions(workspace.id);
  const [name, setName] = useState(account?.name ?? "");
  const [kind, setKind] = useState<Account["kind"]>(account?.kind ?? "bank");
  const [currency, setCurrency] = useState(account?.currency ?? workspace.currency);
  const [institution, setInstitution] = useState(account?.institution ?? "");
  const [number, setNumber] = useState(account?.number ?? "");
  const [opening, setOpening] = useState(account ? openingBalance(account) : "");
  const openingMinor = opening.trim() === "" ? 0 : parseMoney(opening, currency);
  const cash = kind === "cash";

  const save = () => {
    if (openingMinor === null) return;

    const fields = {
      name: name.trim(),
      kind,
      institution: cash ? null : institution.trim() || null,
      number: cash ? null : number.trim() || null,
      openingMinor,
    };
    return account
      ? change(() => accountingApi.updateAccount(workspace.id, account.id, fields), "Account saved")
      : change(
          () => accountingApi.createAccount(workspace.id, { ...fields, currency }),
          `Added ${fields.name}`,
        );
  };

  return (
    <Dialog
      open
      title={account ? "Edit account" : "New account"}
      onOpenChange={(open) => !open && close()}
      confirmLabel={account ? "Save" : "Add account"}
      confirmDisabled={!name.trim() || openingMinor === null || pending}
      onConfirm={save}
      destructiveAction={
        account
          ? {
              label: account.archived ? "Restore" : "Archive",
              onClick: () =>
                change(
                  () =>
                    accountingApi.updateAccount(workspace.id, account.id, {
                      archived: !account.archived,
                    }),
                  account.archived ? `Restored ${account.name}` : `Archived ${account.name}`,
                ).then(close),
            }
          : undefined
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Name">
          <Input
            autoFocus
            value={name}
            maxLength={120}
            placeholder={cash ? "Wallet" : "Main account"}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Kind">
            <Select
              value={kind}
              items={Object.entries(ACCOUNT_KINDS).map(([value, label]) => ({ value, label }))}
              onValueChange={(next) => next && setKind(next as Account["kind"])}
            >
              <SelectTrigger aria-label="Kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(ACCOUNT_KINDS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Currency">
            <Select
              value={currency}
              disabled={Boolean(account)}
              onValueChange={(next) => next && setCurrency(next)}
            >
              <SelectTrigger aria-label="Currency">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CURRENCIES.map((code) => (
                  <SelectItem key={code} value={code}>
                    {code}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
        {cash ? null : (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Bank">
              <Input
                value={institution}
                maxLength={120}
                placeholder="N26"
                onChange={(e) => setInstitution(e.target.value)}
              />
            </Field>
            <Field label="IBAN or card number">
              <Input value={number} maxLength={64} onChange={(e) => setNumber(e.target.value)} />
            </Field>
          </div>
        )}
        <Field
          label="Opening balance"
          description="What it held before the first entry you import or add."
          error={openingMinor === null ? "Not an amount." : undefined}
        >
          <Input
            inputMode="decimal"
            placeholder="0.00"
            value={opening}
            className="tabular-nums"
            onChange={(e) => setOpening(e.target.value)}
          />
        </Field>
      </div>
    </Dialog>
  );
}
