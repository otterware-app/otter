import { toast } from "@otter/ui/components/toast";
import { useEffect, useMemo, useState } from "react";
import { accountingApi, type ImportLine, type ImportPreview } from "../../shared/api";
import { errorText, useOverview } from "../../shared/hooks";
import { columnNames, guessMapping, mapRows, type Mapping } from "../../shared/import/mapping";
import { minorDigits } from "../../shared/money";
import { useDialogActions } from "../actions";
import { readFile, statementAccount, MAX_LINES, type Read } from "./statement-file";

const NO_LINES: ImportLine[] = [];

function useStatementFile(initial: File | undefined, current: () => boolean) {
  const [picked, setPicked] = useState(initial);
  const [read, setRead] = useState<Read | null>(null);
  const reading = !!picked;
  const [part, setPart] = useState(0);
  const [mappings, setMappings] = useState<Mapping[]>([]);
  const open = (file?: File) => {
    setRead(null);
    setPicked(file);
  };
  useEffect(() => {
    if (!picked) return;
    let active = true;
    async function readStatement(file: File) {
      try {
        const data = await readFile(file);
        if (!active || !current()) return;
        setMappings(data.kind === "table" ? data.sheets.map((s) => guessMapping(s.rows)) : []);
        setPart(0);
        setRead(data);
      } catch (error) {
        if (active && current()) toast.error(errorText(error));
      } finally {
        if (active && current()) setPicked(undefined);
      }
    }
    void readStatement(picked);
    return () => {
      active = false;
    };
  }, [picked, current]);
  const setMapping = (patch: Partial<Mapping>) =>
    setMappings((now) => now.map((m, i) => (i === part ? { ...m, ...patch } : m)));
  const parts =
    read?.kind === "coda"
      ? read.statements.map((s, i) => s.iban ?? `Statement ${i + 1}`)
      : (read?.sheets.map((sheet) => sheet.name) ?? []);
  const statement = read?.kind === "coda" ? read.statements[part] : undefined;
  const rows = read?.kind === "table" ? read.sheets[part]?.rows : undefined;
  const mapping = mappings[part];
  const names = rows && mapping ? columnNames(rows, mapping) : [];
  return { read, reading, open, part, setPart, parts, statement, rows, mapping, setMapping, names };
}

type PreviewRequest = { workspace: string; accountId: string; lines: ImportLine[] };
type Answer = { request: PreviewRequest; preview?: ImportPreview; key?: string; error?: string };

function usePreview(request: PreviewRequest | null, current: () => boolean) {
  const [checked, setChecked] = useState<Answer | null>(null);
  useEffect(() => {
    if (!request) return;
    let active = true;
    const timer = setTimeout(() => {
      if (!current()) return;
      const { workspace, accountId, lines } = request;
      void accountingApi.previewImport(workspace, { accountId, lines }).then(
        (preview) => {
          if (active && current()) setChecked({ request, preview, key: crypto.randomUUID() });
        },
        (error) => {
          if (active && current()) setChecked({ request, error: errorText(error) });
        },
      );
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [request, current]);
  return checked?.request === request ? checked : null;
}

export function useStatementImport(workspace: string, accountId?: string, file?: File) {
  const { pending, close, save, current } = useDialogActions(workspace);
  const accounts = (useOverview(workspace).data?.accounts ?? []).filter((a) => !a.archived);
  const [chosen, setChosen] = useState<string | null>(accountId ?? null);
  const { statement, rows, ...source } = useStatementFile(file, current);
  const { mapping, read } = source;
  const account = statementAccount(accounts, chosen, statement?.iban);
  const digits = account ? minorDigits(account.currency) : 2;
  const mapped = useMemo(
    () => (rows && mapping ? mapRows(rows, mapping, digits) : null),
    [rows, mapping, digits],
  );
  const lines = statement?.lines ?? mapped?.lines ?? NO_LINES;
  const tooMany = lines.length > MAX_LINES;

  // Two files with identical columns can have different lines. A preview and retry key
  // belong to the exact lines shown for this account.
  const selected = account?.id;
  const request = useMemo(
    () => (selected && lines.length && !tooMany ? { workspace, accountId: selected, lines } : null),
    [workspace, selected, lines, tooMany],
  );
  const answer = usePreview(request, current);
  const run = () => {
    if (!read || !account || !answer?.preview?.new || !answer.key) return;
    const { key } = answer;
    return save(
      () =>
        accountingApi.importLines(workspace, {
          accountId: account.id,
          name: read.name,
          format: read.kind === "coda" ? "coda" : read.format,
          lines,
          key,
        }),
      ({ data }) =>
        data.added
          ? `Imported ${data.added === 1 ? "an entry" : `${data.added.toLocaleString()} entries`} into ${account.name}`
          : "Nothing new: the ledger already had every line",
    );
  };
  return {
    ...source,
    accounts,
    account,
    setChosen,
    lines,
    tooMany,
    mapped,
    preview: answer?.preview,
    checking: answer?.error,
    run,
    pending,
    close,
  };
}
