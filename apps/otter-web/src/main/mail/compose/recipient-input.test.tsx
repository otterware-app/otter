// @vitest-environment jsdom
import { useEffect, useRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { RecipientInput } from "./recipient-input";
import { useComposeFields } from "./use-compose-fields";

vi.mock("@otter/client/mail/hooks", () => ({
  useDebouncedValue: (value: string) => value,
  useSuggestContacts: () => ({ data: [] }),
}));
vi.mock("../sender-avatar", () => ({ SenderAvatar: () => null }));
afterEach(cleanup);

function Mode({ forward }: { forward: boolean }) {
  const { recipients, toRef, update, suggest } = useComposeFields({ to: "original@example.test" });
  const previous = useRef(forward);
  useEffect(() => {
    suggest({ to: forward ? "" : "original@example.test" }, previous.current !== forward);
    previous.current = forward;
  }, [forward, suggest]);
  useEffect(() => {
    if (forward) toRef.current?.focus();
  }, [forward, toRef]);
  return forward ? (
    <RecipientInput
      ref={toRef}
      value={recipients.to}
      ariaLabel="To"
      onChange={(to) => update({ to })}
    />
  ) : null;
}

it("does not restore the reply recipient by focusing Forward in the same commit", () => {
  const view = render(<Mode forward={false} />);
  view.rerender(<Mode forward />);
  expect(document.activeElement).toBe(screen.getByLabelText("To"));
  expect(screen.queryByText("original@example.test")).toBeNull();
  expect(screen.queryByLabelText("Remove original@example.test")).toBeNull();
});

it("does not tell the editor the provisional address was edited when focus moves", () => {
  const onChange = vi.fn();
  const view = render(
    <RecipientInput value="from@example.test" ariaLabel="To" onChange={onChange} />,
  );
  const input = screen.getByLabelText("To");
  fireEvent.focus(input);
  view.rerender(<RecipientInput value="reply@example.test" ariaLabel="To" onChange={onChange} />);
  fireEvent.blur(input);
  expect(onChange).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Remove reply@example.test")).toBeTruthy();
});

it("preserves punctuation inside a quoted display name in a paste", () => {
  const onChange = vi.fn();
  render(<RecipientInput value="" ariaLabel="Cc" onChange={onChange} />);
  const raw = '"Miller, Jamie; Sales" <jamie@example.test>; second@example.test';
  fireEvent.paste(screen.getByLabelText("Cc"), { clipboardData: { getData: () => raw } });
  expect(onChange).toHaveBeenLastCalledWith(
    '"Miller, Jamie; Sales" <jamie@example.test>, second@example.test',
  );
});
