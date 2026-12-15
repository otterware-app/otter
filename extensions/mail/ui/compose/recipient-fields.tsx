import { useEffect, useRef, useState } from "react";
import { splitAddressList, parseAddressEntry } from "../../client/address.ts";
import { CcBccToggles, ComposerField, SubjectInput } from "./composer-layout";
import { RecipientInput } from "./recipient-input";

import type { ComposeFields } from "./use-compose-fields";

export function RecipientFields({
  fields,
  showSubject = false,
}: {
  fields: ComposeFields;
  showSubject?: boolean;
}) {
  const {
    recipients: { to, cc, bcc, ccVisible, bccVisible },
    toRef,
    update,
  } = fields;
  const [compact, collapse] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const card = anchor.current?.closest("[data-composer]");
    const onFocus = (e: Event) => {
      if (e.target instanceof HTMLElement && e.target.isContentEditable) collapse(true);
    };
    card?.addEventListener("focusin", onFocus);
    return () => card?.removeEventListener("focusin", onFocus);
  }, []);
  const addresses = splitAddressList(to);
  const collapsed =
    compact &&
    !!addresses.length &&
    addresses.every((a) => parseAddressEntry(a).email.includes("@")) &&
    !bccVisible &&
    (cc.trim() || !ccVisible);
  return (
    <>
      <span ref={anchor} hidden />
      {collapsed ? (
        <ComposerField label="To">
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-left text-sm hover:underline"
            onClick={() => collapse(false)}
            aria-label={"Edit recipients, " + to}
          >
            {to}
            {cc ? " · Cc " + cc : ""}
          </button>
        </ComposerField>
      ) : (
        <>
          <ComposerField
            label="To"
            trailing={
              <CcBccToggles
                showCc={ccVisible}
                showBcc={bccVisible}
                onShowCc={() => update({ ccVisible: true })}
                onShowBcc={() => update({ bccVisible: true })}
              />
            }
          >
            <RecipientInput
              ref={toRef}
              value={to}
              onChange={(to) => update({ to })}
              ariaLabel="To"
            />
          </ComposerField>
          {ccVisible && (
            <ComposerField label="Cc">
              <RecipientInput value={cc} onChange={(cc) => update({ cc })} ariaLabel="Cc" />
            </ComposerField>
          )}
          {bccVisible && (
            <ComposerField label="Bcc">
              <RecipientInput value={bcc} onChange={(bcc) => update({ bcc })} ariaLabel="Bcc" />
            </ComposerField>
          )}
        </>
      )}
      {showSubject && (
        <ComposerField label="Subject">
          <SubjectInput value={fields.subject} onChange={fields.setSubject} />
        </ComposerField>
      )}
    </>
  );
}
