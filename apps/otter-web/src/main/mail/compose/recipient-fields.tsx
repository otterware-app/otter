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
  return (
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
        <RecipientInput ref={toRef} value={to} onChange={(to) => update({ to })} ariaLabel="To" />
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
      {showSubject && (
        <ComposerField label="Subject">
          <SubjectInput value={fields.subject} onChange={fields.setSubject} />
        </ComposerField>
      )}
    </>
  );
}
