import { useState } from "react";

import { KEY_DRILL_COUNT, KeyTrainer } from "./key-trainer";
import { ShortcutKeys } from "./keycap";
import { StepHeader } from "./step-controls";

export function KeysStep() {
  const [done, setDone] = useState(0);
  return (
    <>
      <StepHeader
        title="Learn a few keys"
        description={
          <>
            The same keys as Gmail, so your hands already know them. Try them here; nothing touches
            your mail.{" "}
            <span className="tabular-nums text-foreground">
              {done} of {KEY_DRILL_COUNT}
            </span>
          </>
        }
      />
      <KeyTrainer onProgress={setDone} />
      <p className="mt-6 flex items-center justify-center gap-2 text-body text-muted-foreground">
        <ShortcutKeys command="keybindings.show" />
        lists every shortcut. Remap any of them, or add your own, in Settings → Keybindings.
      </p>
    </>
  );
}
