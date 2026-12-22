import { describe, expect, it } from "vite-plus/test";
import { TextStream } from "@otter/core/extension-kit";
import type { ChatEvent } from "@otter/core/extension-kit";
import { OpenClawText, openClawMessageText } from "./openclaw-stream.ts";

function transcript(events: ChatEvent[]): string[] {
  const messages = new Map<string, string>();
  for (const event of events) {
    if (event.type === "delta")
      messages.set(event.id!, (messages.get(event.id!) ?? "") + event.text);
    else if (event.type === "text") messages.set(event.id, event.text);
  }
  return [...messages.values()];
}

describe("assistant messages", () => {
  it("retains streamed commentary and a later complete reply that had no deltas", () => {
    const events: ChatEvent[] = [];
    const stream = new TextStream("run", (event) => events.push(event));
    stream.start("commentary");
    stream.append("I'll resume the LinkedIn cancellation.");
    stream.snapshot("I'll resume the LinkedIn cancellation.");
    stream.start("answer");
    stream.snapshot("Cancelled successfully.\n\n[View screenshot](/tmp/confirmation.png)");
    expect(transcript(events)).toEqual([
      "I'll resume the LinkedIn cancellation.",
      "Cancelled successfully.\n\n[View screenshot](/tmp/confirmation.png)",
    ]);
  });

  it("replaces raw MEDIA text with the resolved image and honors empty replacements", () => {
    const events: ChatEvent[] = [];
    const stream = new TextStream("run", (event) => events.push(event));
    stream.append("Done.\nMEDIA:/tmp/image.png");
    stream.snapshot("Done.\n![image](data:image/png;base64,aGVsbG8=)");
    expect(transcript(events)).toEqual(["Done.\n![image](data:image/png;base64,aGVsbG8=)"]);
    stream.snapshot("");
    expect(transcript(events)).toEqual([""]);
  });
});

describe("OpenClaw text projections", () => {
  it("keeps commentary and final text without duplicating chat snapshots", () => {
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.assistant({ itemId: "intro", text: "I'll resume", delta: "I'll resume" });
    text.chat({ message: { content: "I'll resume" } });
    text.assistant({ itemId: "intro", text: "I'll resume the LinkedIn cancellation." });
    text.boundary();
    text.assistant({ itemId: "answer", text: "Cancelled successfully." });
    text.chat(
      { message: { content: "I'll resume the LinkedIn cancellation.\nCancelled successfully." } },
      true,
    );
    expect(transcript(events)).toEqual([
      "I'll resume the LinkedIn cancellation.",
      "Cancelled successfully.",
    ]);
  });

  it("shows each preamble between tool calls as its own text, apart from the answer", () => {
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.preamble("c1", "I'll check", false);
    text.preamble("c1", "I'll check the catalog first.", true);
    text.boundary();
    text.preamble("c2", "The scan is complete.", true);
    text.chat({ message: { content: "All passed." } });
    expect(transcript(events)).toEqual([
      "I'll check the catalog first.",
      "The scan is complete.",
      "All passed.",
    ]);
  });

  it("supports compact deltas, distinct assistant items, and revisions", () => {
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.assistant({ itemId: "a", text: "Checking" });
    text.assistant({ itemId: "a", delta: " now" });
    text.assistant({ itemId: "b", text: "Wrong" });
    text.assistant({ itemId: "b", text: "Correct", replace: true });
    expect(transcript(events)).toEqual(["Checking now", "Correct"]);
  });

  it("falls back to chat-only gateways and to a non-streaming final after tools", () => {
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.chat({ message: { content: "Checking" } });
    text.chat({ deltaText: " now" });
    text.boundary();
    text.chat({ message: { content: "Checking nowDone" } }, true);
    expect(transcript(events)).toEqual(["Checking now", "Done"]);
    const nextEvents: ChatEvent[] = [];
    const next = new OpenClawText("next", (event) => nextEvents.push(event));
    next.assistant({ text: "Checking" });
    next.boundary();
    next.chat({ message: { content: "Done" } }, true);
    expect(transcript(nextEvents)).toEqual(["Checking", "Done"]);
  });

  it("shows a reply re-sent under a new item, or again as the final message, once", () => {
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.assistant({ itemId: "a", text: "Done." });
    text.assistant({ itemId: "b", delta: "Do" });
    text.assistant({ itemId: "b", delta: "ne." });
    text.assistant({ itemId: "c", text: "" });
    text.chat({ message: { content: "Done." } }, true);
    expect(transcript(events)).toEqual(["Done."]);
  });

  it("still shows a new item that only starts like the one before", () => {
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.assistant({ itemId: "a", text: "Done." });
    text.assistant({ itemId: "b", delta: "Do" });
    text.assistant({ itemId: "b", delta: "ing more." });
    expect(transcript(events)).toEqual(["Done.", "Doing more."]);
  });

  it("keeps generated image references in live replies and session history", () => {
    const message = {
      content: [
        { type: "thinking", thinking: "private" },
        { type: "text", text: "Done." },
        {
          type: "image",
          artifactId: "managed:image:123",
          alt: "Confirmation",
          url: "/api/private",
        },
      ],
    };
    expect(openClawMessageText(message)).toBe(
      "Done.\n\n![Confirmation](<otter-artifact:managed%3Aimage%3A123>)\n\n",
    );
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.assistant({ text: "Done." });
    text.chat({ message }, true);
    expect(transcript(events)).toEqual([openClawMessageText(message)]);
  });

  it("extends the answer with a longer final after a preamble that never ended", () => {
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.preamble("p1", "Checking the index.", false);
    text.assistant({ itemId: "a1", text: "The index is" });
    text.chat({ message: { content: "The index is healthy." } }, true);
    expect(transcript(events)).toEqual(["Checking the index.", "The index is healthy."]);
  });

  it("shows a final of its own after an answer that followed an unfinished preamble", () => {
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.preamble("p1", "Checking.", false);
    text.assistant({ itemId: "a1", text: "Found 3 records." });
    text.chat({ message: { content: "They are A, B and C." } }, true);
    expect(transcript(events)).toEqual(["Checking.", "Found 3 records.", "They are A, B and C."]);
  });

  it("reconciles preamble then assistant for the same item without duplicating", () => {
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.preamble("p1", "Scanning the workspace", false);
    text.assistant({ itemId: "p1", text: "Scanning the workspace files." });
    text.preamble("p1", "Scanning the workspace files.", true);
    text.assistant({ itemId: "p1", text: "Scanning the workspace files." });
    text.boundary();
    text.assistant({ itemId: "p1", text: "Scanning the workspace files." });
    text.preamble("p2", "Running checks.", true);
    text.boundary();
    text.assistant({ itemId: "final", text: "All checks passed." });
    text.chat(
      {
        message: {
          content: "Scanning the workspace files.\n\nRunning checks.\n\nAll checks passed.",
        },
      },
      true,
    );
    expect(transcript(events)).toEqual([
      "Scanning the workspace files.",
      "Running checks.",
      "All checks passed.",
    ]);
  });

  it("reconciles assistant then preamble for the same item without regressing or duplicating", () => {
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.assistant({ itemId: "m1", text: "Inspecting the report." });
    text.preamble("m1", "Inspecting", false);
    text.preamble("m1", "Inspecting the report.", true);
    text.boundary();
    text.preamble("m1", "Inspecting the report.", true);
    text.assistant({ itemId: "m2", text: "Summary is ready." });
    expect(transcript(events)).toEqual(["Inspecting the report.", "Summary is ready."]);
  });

  it("reconciles preamble with chat deltas and cumulative finals", () => {
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.preamble("c1", "Checking the index.", false);
    text.chat({ message: { content: "Checking the index." } });
    text.preamble("c1", "Checking the index.", true);
    text.chat({ message: { content: "Checking the index." } });
    text.boundary();
    text.chat({ message: { content: "Checking the index.\n\nIndex is up to date." } }, true);
    expect(transcript(events)).toEqual(["Checking the index.", "Index is up to date."]);

    const mirrorEvents: ChatEvent[] = [];
    const mirror = new OpenClawText("mirror", (event) => mirrorEvents.push(event));
    mirror.preamble("c1", "Queued the background check.", true);
    mirror.chat({ message: { content: "Queued the background check." } });
    mirror.chat({ message: { content: "Queued the background check." } }, true);
    expect(transcript(mirrorEvents)).toEqual(["Queued the background check."]);
  });

  it("strips cumulative prefixes when assistant itemId changes", () => {
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.assistant({ itemId: "a", text: "First paragraph." });
    text.assistant({ itemId: "b", text: "First paragraph.\n\nSecond paragraph." });
    text.assistant({
      itemId: "c",
      text: "First paragraph.\n\nSecond paragraph.\n\nThird paragraph.",
    });
    expect(transcript(events)).toEqual([
      "First paragraph.",
      "Second paragraph.",
      "Third paragraph.",
    ]);

    const deltaEvents: ChatEvent[] = [];
    const deltas = new OpenClawText("deltas", (event) => deltaEvents.push(event));
    deltas.assistant({ itemId: "a", text: "First paragraph." });
    deltas.assistant({ itemId: "b", delta: "First " });
    deltas.assistant({ itemId: "b", delta: "paragraph." });
    deltas.assistant({ itemId: "b", delta: "\n\n" });
    deltas.assistant({ itemId: "b", delta: "Second paragraph." });
    expect(transcript(deltaEvents)).toEqual(["First paragraph.", "Second paragraph."]);

    const wordEvents: ChatEvent[] = [];
    const words = new OpenClawText("words", (event) => wordEvents.push(event));
    words.assistant({ itemId: "a", text: "Ok" });
    words.assistant({ itemId: "b", text: "Okay, moving on." });
    expect(transcript(wordEvents)).toEqual(["Ok", "Okay, moving on."]);
  });

  it("does not re-emit pre-tool text on chat final after boundary", () => {
    const echoEvents: ChatEvent[] = [];
    const echo = new OpenClawText("echo", (event) => echoEvents.push(event));
    echo.assistant({ itemId: "a1", text: "Started the export job." });
    echo.boundary();
    echo.chat({ message: { content: "Started the export job." } }, true);
    expect(transcript(echoEvents)).toEqual(["Started the export job."]);

    const cumEvents: ChatEvent[] = [];
    const cum = new OpenClawText("cum", (event) => cumEvents.push(event));
    cum.assistant({ itemId: "a1", text: "Reading the log." });
    cum.boundary();
    cum.chat({ message: { content: "Reading the log.\n\nNo errors found." } }, true);
    expect(transcript(cumEvents)).toEqual(["Reading the log.", "No errors found."]);
  });

  it("preserves legitimate repeated text across tool boundaries and continuation runs", () => {
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.assistant({ itemId: "a1", text: "Checking the next batch." });
    text.boundary();
    text.assistant({ itemId: "a2", text: "Checking the next batch." });
    text.boundary();
    text.assistant({ itemId: "a3", text: "All batches complete." });
    text.nextRun();
    text.assistant({ itemId: "a4", text: "All batches complete." });
    expect(transcript(events)).toEqual([
      "Checking the next batch.",
      "Checking the next batch.",
      "All batches complete.",
      "All batches complete.",
    ]);
  });

  it("buffers partial chat mirrors of a completed preamble without leaving fragments", () => {
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.preamble("p1", "Checking synthetic fixture.", true);
    text.chat({ message: { content: "Checking" } });
    text.chat({ message: { content: "Checking synthetic fixture." } }, true);
    expect(transcript(events)).toEqual(["Checking synthetic fixture."]);
  });

  it("updates the adopted emitted id on late updates after preamble adopts chat text", () => {
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.chat({ message: { content: "Checking" } });
    text.preamble("p1", "Checking synthetic", true);
    text.boundary();
    text.preamble("p1", "Checking synthetic fixture.", true);
    expect(transcript(events)).toEqual(["Checking synthetic fixture."]);
  });

  it("keeps distinct completed preambles with identical text as separate items", () => {
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.preamble("p1", "Checking status.", true);
    text.preamble("p2", "Checking status.", true);
    expect(transcript(events)).toEqual(["Checking status.", "Checking status."]);
  });

  it("applies a final chat snapshot that extends the active assistant item", () => {
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.preamble("p1", "Checking the index.", true);
    text.boundary();
    text.assistant({ itemId: "a1", text: "The index" });
    text.chat({ message: { content: "Checking the index.\n\nThe index is up to date." } }, true);
    expect(transcript(events)).toEqual(["Checking the index.", "The index is up to date."]);
  });

  it("clears the current item when an explicit cumulative replace retracts the new suffix", () => {
    const events: ChatEvent[] = [];
    const text = new OpenClawText("run", (event) => events.push(event));
    text.assistant({ itemId: "a1", text: "First paragraph." });
    text.assistant({ itemId: "a2", text: "First paragraph.\n\nTemporary suffix." });
    text.assistant({ itemId: "a2", text: "First paragraph.", replace: true });
    expect(transcript(events)).toEqual(["First paragraph.", ""]);
  });

  it("reconciles replace:true chat mirror, late cumulative item updates, repeated-prefix final, chat+delta adoption, terminal preamble retraction, and multi-image finals", () => {
    // S1: replace:true chat mirror of a completed preamble
    const s1: ChatEvent[] = [];
    const t1 = new OpenClawText("s1", (e) => s1.push(e));
    t1.preamble("p1", "Checking synthetic fixture.", true);
    t1.chat({ deltaText: "Checking synthetic fixture.", replace: true }, true);
    expect(transcript(s1)).toEqual(["Checking synthetic fixture."]);

    // S2: late cumulative update on an item whose prefix was stripped
    const s2: ChatEvent[] = [];
    const t2 = new OpenClawText("s2", (e) => s2.push(e));
    t2.assistant({ itemId: "a1", text: "First paragraph." });
    t2.assistant({ itemId: "a2", text: "First paragraph.\n\nSecond paragraph." });
    t2.boundary();
    t2.assistant({
      itemId: "a2",
      text: "First paragraph.\n\nSecond paragraph. More detail.",
    });
    expect(transcript(s2)).toEqual(["First paragraph.", "Second paragraph. More detail."]);

    // S5: final extends active item that legitimately repeats earlier text
    const s5: ChatEvent[] = [];
    const t5 = new OpenClawText("s5", (e) => s5.push(e));
    t5.assistant({ itemId: "a1", text: "Checking the index." });
    t5.boundary();
    t5.assistant({ itemId: "a2", text: "Checking the index." });
    t5.chat({ message: { content: "Checking the index. Done." } }, true);
    expect(transcript(s5)).toEqual(["Checking the index.", "Checking the index. Done."]);

    // N1: ID-less assistant delta after chat snapshot preserves prefix
    const n1: ChatEvent[] = [];
    const t3 = new OpenClawText("n1", (e) => n1.push(e));
    t3.chat({ message: { content: "Checking" } });
    t3.assistant({ delta: " the index." });
    expect(transcript(n1)).toEqual(["Checking the index."]);

    // N2: terminal preamble retraction replaces earlier text
    const n2: ChatEvent[] = [];
    const t4 = new OpenClawText("n2", (e) => n2.push(e));
    t4.preamble("p1", "Checking every index.", false);
    t4.preamble("p1", "Checking", true);
    expect(transcript(n2)).toEqual(["Checking"]);

    // N3: final snapshot with two images separated by text does not duplicate images
    const n3: ChatEvent[] = [];
    const t6 = new OpenClawText("n3", (e) => n3.push(e));
    t6.assistant({ itemId: "a1", text: "Here are two charts:" });
    t6.chat(
      {
        message: {
          content: [
            { type: "text", text: "Here are two charts:" },
            { type: "image", url: "https://example.test/1.png", alt: "One" },
            { type: "text", text: "Between them." },
            { type: "image", url: "https://example.test/2.png", alt: "Two" },
          ],
        },
      },
      true,
    );
    const out = transcript(n3).join("\n");
    expect(out.match(/1\.png/g)).toHaveLength(1);
    expect(out.match(/2\.png/g)).toHaveLength(1);
  });

  it("handles successive replace chat snapshots, post-boundary retraction, chat-stripped assistant adoption, delta-only prior updates, and first-item final echo", () => {
    // S1: two successive cumulative replace:true chat snapshots after a completed preamble
    const s1: ChatEvent[] = [];
    const t1 = new OpenClawText("s1b", (e) => s1.push(e));
    t1.preamble("p1", "Checking the index.", true);
    t1.chat({ deltaText: "Checking the index.\n\nThe index", replace: true });
    t1.chat({ deltaText: "Checking the index.\n\nThe index is current.", replace: true }, true);
    expect(transcript(s1)).toEqual(["Checking the index.", "The index is current."]);

    // N2: post-boundary terminal preamble retraction and empty terminal snapshot
    const n2: ChatEvent[] = [];
    const t2 = new OpenClawText("n2b", (e) => n2.push(e));
    t2.preamble("p1", "Checking every index.", false);
    t2.boundary();
    t2.preamble("p1", "Checking", true);
    expect(transcript(n2)).toEqual(["Checking"]);
    const n2Empty: ChatEvent[] = [];
    const t2e = new OpenClawText("n2e", (e) => n2Empty.push(e));
    t2e.preamble("p1", "Temporary note.", false);
    t2e.preamble("p1", "", true);
    expect(transcript(n2Empty)).toEqual([""]);

    // N5: chat strips preamble to partial answer, then raw cumulative assistant adopts it
    const n5: ChatEvent[] = [];
    const t5 = new OpenClawText("n5", (e) => n5.push(e));
    t5.preamble("p1", "Checking the index.", true);
    t5.chat({ message: { content: "Checking the index.\n\nThe index" } });
    t5.assistant({
      itemId: "a1",
      text: "Checking the index.\n\nThe index is current.",
    });
    expect(transcript(n5)).toEqual(["Checking the index.", "The index is current."]);

    // N6: delta-only update to known prior item after boundary
    const n6: ChatEvent[] = [];
    const t6 = new OpenClawText("n6", (e) => n6.push(e));
    t6.assistant({ itemId: "a1", text: "Checking" });
    t6.boundary();
    t6.assistant({ itemId: "a1", delta: " the index." });
    expect(transcript(n6)).toEqual(["Checking the index."]);

    // N7: chat final echoing only first of two completed items does not duplicate
    const n7: ChatEvent[] = [];
    const t7 = new OpenClawText("n7", (e) => n7.push(e));
    t7.assistant({ itemId: "a1", text: "First update." });
    t7.boundary();
    t7.assistant({ itemId: "a2", text: "Second update." });
    t7.boundary();
    t7.chat({ message: { content: "First update." } }, true);
    expect(transcript(n7)).toEqual(["First update.", "Second update."]);

    // N5 (multi-preamble): two completed preambles stripped by chat, then raw cumulative assistant adopts
    const n5m: ChatEvent[] = [];
    const t5m = new OpenClawText("n5m", (e) => n5m.push(e));
    t5m.preamble("p1", "Step one.", true);
    t5m.preamble("p2", "Step two.", true);
    t5m.chat({ message: { content: "Step one.\n\nStep two.\n\nThe answer" } });
    t5m.assistant({ itemId: "a1", text: "Step one.\n\nStep two.\n\nThe answer is ready." });
    expect(transcript(n5m)).toEqual(["Step one.", "Step two.", "The answer is ready."]);

    // N6 (repeated text on stripped item): late delta does not re-strip visible suffix
    const n6r: ChatEvent[] = [];
    const t6r = new OpenClawText("n6r", (e) => n6r.push(e));
    t6r.assistant({ itemId: "a1", text: "Only this batch." });
    t6r.assistant({ itemId: "a2", text: "Only this batch.\n\nOnly this" });
    t6r.boundary();
    t6r.assistant({ itemId: "a2", delta: " batch. All done." });
    expect(transcript(n6r)).toEqual(["Only this batch.", "Only this batch. All done."]);

    // N8: final containing A\n\nB after emitting A, B, C across boundaries does not duplicate A\n\nB
    const n8: ChatEvent[] = [];
    const t8 = new OpenClawText("n8", (e) => n8.push(e));
    t8.assistant({ itemId: "a1", text: "A" });
    t8.boundary();
    t8.assistant({ itemId: "a2", text: "B" });
    t8.boundary();
    t8.assistant({ itemId: "a3", text: "C" });
    t8.boundary();
    t8.chat({ message: { content: "A\n\nB" } }, true);
    expect(transcript(n8)).toEqual(["A", "B", "C"]);

    // N6 (replace: true delta on prior stripped item): strips prefix instead of duplicating it
    const n6Replace: ChatEvent[] = [];
    const t6Rep = new OpenClawText("n6-rep", (e) => n6Replace.push(e));
    t6Rep.assistant({ itemId: "a1", text: "Step one." });
    t6Rep.assistant({ itemId: "a2", text: "Step one.\n\nThe temporary answer." });
    t6Rep.boundary();
    t6Rep.assistant({
      itemId: "a2",
      delta: "Step one.\n\nThe corrected answer.",
      replace: true,
    });
    expect(transcript(n6Replace)).toEqual(["Step one.", "The corrected answer."]);

    // N9: adopting a non-cumulative assistant update whose text starts with an earlier preamble does not strip it
    const n9: ChatEvent[] = [];
    const t9 = new OpenClawText("n9", (e) => n9.push(e));
    t9.preamble("p1", "Done.", true);
    t9.chat({ message: { content: "Done.\n\nDone. More" } });
    t9.assistant({ itemId: "a1", text: "Done. More details." });
    expect(transcript(n9)).toEqual(["Done.", "Done. More details."]);

    // N10: stale cumulative snapshot does not shorten already-visible stripped text
    const n10: ChatEvent[] = [];
    const t10 = new OpenClawText("n10", (e) => n10.push(e));
    t10.preamble("p1", "Step one.", true);
    t10.chat({ message: { content: "Step one.\n\nThe answer is ready." } });
    t10.assistant({ itemId: "a1", text: "Step one.\n\nThe answer" });
    expect(transcript(n10)).toEqual(["Step one.", "The answer is ready."]);

    // N11: trailing multi-segment echo B\n\nC after A, B, C does not duplicate B\n\nC
    const n11: ChatEvent[] = [];
    const t11 = new OpenClawText("n11", (e) => n11.push(e));
    t11.assistant({ itemId: "a1", text: "A" });
    t11.boundary();
    t11.assistant({ itemId: "a2", text: "B" });
    t11.boundary();
    t11.assistant({ itemId: "a3", text: "C" });
    t11.boundary();
    t11.chat({ message: { content: "B\n\nC" } }, true);
    expect(transcript(n11)).toEqual(["A", "B", "C"]);

    // N12: final message image already emitted in an earlier segment is not appended again
    const n12: ChatEvent[] = [];
    const t12 = new OpenClawText("n12", (e) => n12.push(e));
    t12.assistant({
      itemId: "a1",
      text: "Chart ready.\n\n![Chart](<otter-artifact:art-1>)",
    });
    t12.boundary();
    t12.assistant({ itemId: "a2", text: "Summary complete." });
    t12.chat(
      {
        message: {
          content: [
            { type: "text", text: "Summary complete." },
            { type: "image", artifactId: "art-1", alt: "Chart" },
          ],
        },
      },
      true,
    );
    expect(transcript(n12)).toEqual([
      "Chart ready.\n\n![Chart](<otter-artifact:art-1>)",
      "Summary complete.",
    ]);
  });
});

describe("OpenClaw text events", () => {
  function recorded(act: (text: OpenClawText) => void): string[] {
    const events: string[] = [];
    act(
      new OpenClawText("run", (event) => {
        if (event.type === "delta" || event.type === "text")
          events.push(`${event.type} ${event.id} ${event.text}`);
      }),
    );
    return events;
  }

  it("gives text without an item its own id after every boundary", () => {
    expect(
      recorded((text) => {
        text.assistant({ delta: "One" });
        text.boundary();
        text.boundary();
        text.assistant({ delta: "Two" });
        text.nextRun();
        text.assistant({ delta: "Three" });
      }),
    ).toEqual(["delta run:text:0 One", "delta run:text:2 Two", "delta run:text:3 Three"]);
  });

  it("replays the open text whole, and nothing once its item ended", () => {
    expect(
      recorded((text) => {
        text.replay();
        text.preamble("p1", "Check", false);
        text.preamble("p1", "Checking", false);
        text.replay();
        text.preamble("p1", "Checking", true);
        text.replay();
      }),
    ).toEqual(["delta p1 Check", "delta p1 ing", "text p1 Checking"]);
  });

  it("receives the whole preamble so far each time, and separates unnamed ones by their end", () => {
    expect(
      recorded((text) => {
        text.preamble(undefined, "Look", false);
        text.preamble(undefined, "Looking", false);
        text.preamble(undefined, "Lo", false);
        text.preamble(undefined, "Looking.", true);
        text.preamble(undefined, "Looking.", true);
      }),
    ).toEqual([
      "delta run:text:1 Look",
      "delta run:text:1 ing",
      "delta run:text:1 .",
      "delta run:text:2 Looking.",
    ]);
  });

  it("revises an earlier item in place, growing it unless told to replace it", () => {
    expect(
      recorded((text) => {
        text.assistant({ itemId: "a", text: "First." });
        text.assistant({ itemId: "b", text: "Second." });
        text.assistant({ itemId: "a", text: "Fir" });
        text.assistant({ itemId: "a", text: "Other." });
        text.assistant({ itemId: "a", text: "First. More." });
        text.assistant({ itemId: "a", text: "", replace: true });
        text.assistant({ itemId: "b", delta: " Still open." });
      }),
    ).toEqual([
      "delta a First.",
      "delta b Second.",
      "text a First. More.",
      "text a ",
      "delta b  Still open.",
    ]);
  });

  it("empties a chat reply that turns out to repeat what was shown, then shows what follows it", () => {
    expect(
      recorded((text) => {
        text.preamble("p1", "Step one.", true);
        text.chat({ deltaText: "Other" });
        text.chat({ deltaText: "Step", replace: true });
        text.chat({ deltaText: " one.\n\nAnswer" });
      }),
    ).toEqual([
      "delta p1 Step one.",
      "delta run:text:1 Other",
      "text run:text:1 ",
      "delta run:text:1 Answer",
    ]);
  });

  it("ignores chat deltas while a preamble is open or once the agent stream has text", () => {
    expect(
      recorded((text) => {
        text.preamble("p1", "Looking", false);
        text.chat({ deltaText: "Unrelated" });
        text.assistant({ itemId: "a", text: "Answer" });
        text.chat({ deltaText: " more" });
      }),
    ).toEqual(["delta p1 Looking", "delta a Answer"]);
  });

  it("keeps an unrelated assistant item apart from the chat reply before it", () => {
    expect(
      recorded((text) => {
        text.chat({ deltaText: "Hello" });
        text.assistant({ itemId: "a", text: "Goodbye" });
      }),
    ).toEqual(["delta run:text:0 Hello", "delta a Goodbye"]);
  });

  it("completes the open text from a final, then adds only images shown nowhere", () => {
    const image = (name: string) => ({ type: "image", url: name, alt: name });
    expect(
      recorded((text) => {
        text.assistant({ itemId: "a", text: "Before ![one](<one>)" });
        text.boundary();
        text.assistant({ itemId: "b", text: "Two charts" });
        text.chat(
          {
            message: {
              content: [
                image("one"),
                { type: "text", text: "Two charts" },
                image("two"),
                { type: "image" },
              ],
            },
          },
          true,
        );
      }),
    ).toEqual(["delta a Before ![one](<one>)", "delta b Two charts", "delta b \n\n![two](<two>)"]);
  });
});
