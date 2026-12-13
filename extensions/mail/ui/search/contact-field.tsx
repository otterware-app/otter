import { useState } from "react";
import { useSuggestContacts } from "../../client/hooks.ts";
import { getOperator, setOperator } from "../../client/gmail-query.ts";
import { DropdownMenuItem } from "@otter/ui/components/dropdown-menu";
import { FIELD } from "./styles";

export function ContactField({
  query,
  operator,
  onChange,
}: {
  query: string;
  operator: "from" | "to";
  onChange: (q: string) => void;
}) {
  const [value, setValue] = useState(() => getOperator(query, operator) ?? "");
  const contacts = useSuggestContacts(value, value.trim().length > 1);
  return (
    <>
      <input
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        autoFocus={operator === "from"}
        className={FIELD}
        placeholder={operator === "from" ? "Sender name or email" : "Recipient name or email"}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.key !== "Escape") event.stopPropagation();
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onChange(setOperator(query, operator, value));
          }
        }}
      />
      {(contacts.data ?? []).slice(0, 5).map((c) => (
        <DropdownMenuItem
          key={c.email}
          onClick={() => onChange(setOperator(query, operator, c.email))}
        >
          <span className="min-w-0 truncate">
            {c.name ? `${c.name} · ` : ""}
            <span className="text-muted-foreground">{c.email}</span>
          </span>
        </DropdownMenuItem>
      ))}
    </>
  );
}
