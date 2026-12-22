import type { Emit } from "@otter/core/extension-kit";
import { stringOf } from "./rows.ts";
import { isPartOfShownTexts, withoutPrefix, withoutShownTexts } from "./repeated-text.ts";

export function openClawMessageText(message: unknown): string {
  const content = (message as { content?: unknown })?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: Record<string, unknown>) => {
      if (part?.type === "text") return String(part.text ?? "");
      if (part?.type !== "image") return "";
      const source = part.source as
        | { data?: string; media_type?: string; url?: string }
        | undefined;
      const href =
        typeof part.artifactId === "string"
          ? `otter-artifact:${encodeURIComponent(part.artifactId)}`
          : (part.url ??
            source?.url ??
            (source?.data ? `data:${source.media_type};base64,${source.data}` : undefined));
      if (typeof href !== "string") return "";
      const alt = String(part.alt ?? "Image").replace(/[[\]\\]/g, "");
      return `\n\n![${alt}](<${href}>)\n\n`;
    })
    .join("");
}

const imagesIn = (message: unknown): string[] => {
  const content = (message as { content?: unknown })?.content;
  if (!Array.isArray(content)) return [];
  return content
    .filter((part) => part?.type === "image")
    .map((part) => openClawMessageText({ content: [part] }))
    .filter(Boolean);
};

const appearsIn = (texts: string[], image: string): boolean =>
  texts.some((text) => text.includes(image.trim()));

function withoutImages(images: string[], text: string): string {
  if (images.length === 0) return text;
  return images
    .reduce((rest, image) => rest.replace(image, "").replace(image.trim(), ""), text)
    .trimEnd();
}

const shareStart = (a: string, b: string): boolean => a.startsWith(b) || b.startsWith(a);

interface Passage {
  id: string;
  itemId: string | undefined;
  shown: string;
  received: string;
  repeatedPrefix: string;
  mayRepeatLastItem: boolean;
  ended: boolean;
  writtenByChat: boolean;
}

interface Run {
  agentWrote: boolean;
  chatReply: string;
  passages: Passage[];
  byItem: Map<string, Passage>;
}

interface Update {
  itemId: string | undefined;
  text: string | undefined;
  delta: string;
  replace: boolean;
}

const newRun = (): Run => ({
  agentWrote: false,
  chatReply: "",
  passages: [],
  byItem: new Map(),
});

const newPassage = (id: string, itemId?: string): Passage => ({
  id,
  itemId,
  shown: "",
  received: "",
  repeatedPrefix: "",
  mayRepeatLastItem: false,
  ended: false,
  writtenByChat: false,
});

const assistantUpdate = (data: Record<string, unknown>): Update => ({
  itemId: stringOf(data.itemId),
  text: stringOf(data.text),
  delta: stringOf(data.delta) ?? "",
  replace: Boolean(data.replace),
});

export class OpenClawText {
  private run = newRun();
  private current: Passage;
  private lastItem = { shown: "", received: "" };
  private openPreamble: Passage | null = null;
  private unnamedPassages = 0;

  constructor(
    private requestId: string,
    private emit: Emit,
  ) {
    this.current = this.open(newPassage(`${requestId}:text:0`));
  }

  boundary(): void {
    this.current = this.open(newPassage(this.nextId()));
    this.lastItem = { shown: "", received: "" };
    this.openPreamble = null;
  }

  nextRun(): void {
    this.run = newRun();
    this.boundary();
  }

  replay(): void {
    const { ended, shown } = this.current;
    if (!ended && shown) this.emitWhole(this.current);
  }

  preamble(itemId: string | undefined, text: string, ended: boolean): void {
    const earlier = this.earlierPassage(itemId);
    if (earlier) return this.updateEarlier(earlier, { itemId, text, delta: "", replace: ended });
    if (this.isUnclaimedChat() && shareStart(text, this.current.shown)) this.claimChat(itemId);
    else if (this.startsPreamble(itemId)) this.openItem(itemId);
    const { shown, received } = this.current;
    const isNews = ended ? text !== shown : !shown.startsWith(text) && !received.startsWith(text);
    if (isNews) this.receive(text, ended);
    this.openPreamble = ended ? null : this.current;
    this.current.ended ||= ended;
  }

  assistant(data: Record<string, unknown>): void {
    const update = assistantUpdate(data);
    if (update.text === undefined && !update.delta) return;
    this.run.agentWrote = true;
    const earlier = this.earlierPassage(update.itemId);
    if (earlier) return this.updateEarlier(earlier, update);
    if (this.continuesChat(update)) this.claimChat(update.itemId);
    else if (this.startsAssistantItem(update.itemId)) {
      this.openItem(update.itemId);
      this.current.mayRepeatLastItem = Boolean(this.lastItem.shown || this.lastItem.received);
    }
    if (!this.isStale(update)) this.receive(this.wholeText(update), update.replace);
  }

  chat(payload: Record<string, unknown>, final = false): void {
    const reply = payload.message
      ? openClawMessageText(payload.message)
      : `${payload.replace ? "" : this.run.chatReply}${String(payload.deltaText ?? "")}`;
    const { shown, ended } = this.current;
    if (!this.run.agentWrote && !this.openPreamble) this.mirrorChat(reply);
    else if (!final) this.run.chatReply = reply;
    else if (shown && !ended && this.mayComplete(reply))
      this.completeCurrent(reply, payload.message);
    else this.showUnseenFinal(reply);
  }

  private nextId(): string {
    return `${this.requestId}:text:${++this.unnamedPassages}`;
  }

  private open(passage: Passage): Passage {
    this.run.passages.push(passage);
    return passage;
  }

  private openItem(itemId: string | undefined): void {
    const { shown, received } = this.current;
    this.lastItem = {
      shown: shown || this.lastItem.shown,
      received: received || this.lastItem.received,
    };
    this.current = this.open(newPassage(itemId ?? this.nextId(), itemId));
  }

  private openForChat(): void {
    this.current = this.open({
      ...this.current,
      id: this.nextId(),
      itemId: undefined,
      shown: "",
      ended: false,
    });
    this.openPreamble = null;
  }

  private startsPreamble(itemId: string | undefined): boolean {
    if (itemId) return itemId !== this.current.itemId;
    return !this.openPreamble || this.current.ended;
  }

  private startsAssistantItem(itemId: string | undefined): boolean {
    return itemId ? itemId !== this.current.itemId : this.current.ended;
  }

  private allShown(): string[] {
    return this.run.passages.map((passage) => passage.shown);
  }

  private shownBeforeCurrent(): string[] {
    return this.allShown().slice(0, -1);
  }

  private earlierPassage(itemId: string | undefined): Passage | undefined {
    return itemId && itemId !== this.current.itemId ? this.run.byItem.get(itemId) : undefined;
  }

  private updateEarlier(passage: Passage, { text, delta, replace }: Update): void {
    const whole = text ?? (replace ? delta : undefined);
    if (whole === undefined) return this.rewriteEarlier(passage, passage.shown + delta);
    const visible = withoutPrefix(passage.repeatedPrefix, whole) ?? whole;
    if (replace || visible.startsWith(passage.shown)) this.rewriteEarlier(passage, visible);
  }

  private rewriteEarlier(passage: Passage, text: string): void {
    if (text === passage.shown) return;
    passage.shown = text;
    this.emitWhole(passage);
  }

  private isUnclaimedChat(): boolean {
    return this.current.writtenByChat && Boolean(this.current.shown);
  }

  private continuesChat({ text, replace }: Update): boolean {
    if (!this.isUnclaimedChat()) return false;
    if (text === undefined) return !replace;
    const { shown } = this.current;
    const rest = withoutShownTexts(this.shownBeforeCurrent(), text);
    if (!rest || !shareStart(rest, shown)) return Boolean(text) && shareStart(text, shown);
    const prefix = text.slice(0, text.length - rest.length).trimEnd();
    if (withoutPrefix(prefix, text) === rest) this.current.repeatedPrefix = prefix;
    return true;
  }

  private claimChat(itemId: string | undefined): void {
    const { current } = this;
    current.writtenByChat = false;
    current.itemId = itemId;
    current.received = current.shown;
    if (itemId) this.run.byItem.set(itemId, current);
  }

  private wholeText({ text, delta, replace }: Update): string {
    return text ?? (replace ? delta : this.current.received + delta);
  }

  private isStale({ text, replace }: Update): boolean {
    const { shown, received, repeatedPrefix } = this.current;
    if (replace || text === undefined || !shown) return false;
    const visible = withoutPrefix(repeatedPrefix, text) ?? text;
    return shown.startsWith(visible) || received.startsWith(text);
  }

  private receive(text: string, replace: boolean): void {
    this.current.received = text;
    const visible = this.withoutRepeats(text);
    if (visible || (replace && visible !== null)) this.write(visible);
  }

  private withoutRepeats(text: string): string | null {
    const { current, lastItem } = this;
    const rest = withoutPrefix(current.repeatedPrefix, text);
    if (rest !== null) return rest;
    current.repeatedPrefix = "";
    if (!current.mayRepeatLastItem) return text;
    const lastTexts = [lastItem.received, lastItem.shown];
    if (lastTexts.some((last) => last.startsWith(text))) return null;
    current.mayRepeatLastItem = false;
    current.repeatedPrefix = lastTexts.find((last) => withoutPrefix(last, text) !== null) ?? "";
    return withoutPrefix(current.repeatedPrefix, text) ?? text;
  }

  private write(text: string): void {
    const { current } = this;
    const { id, shown, itemId } = current;
    if (text === shown) return;
    current.shown = text;
    if (itemId) this.run.byItem.set(itemId, current);
    if (!text.startsWith(shown)) return this.emitWhole(current);
    const added = text.slice(shown.length);
    this.emit({ requestId: this.requestId, type: "delta", id, text: added });
  }

  private emitWhole({ id, shown }: Passage): void {
    this.emit({ requestId: this.requestId, type: "text", id, text: shown });
  }

  private mirrorChat(reply: string): void {
    this.run.chatReply = reply;
    const { writtenByChat, ended, itemId, shown } = this.current;
    const before = writtenByChat ? this.shownBeforeCurrent() : this.allShown();
    const unseen = isPartOfShownTexts(before, reply) ? "" : withoutShownTexts(before, reply);
    if (!writtenByChat) {
      if (!unseen) return;
      if (ended || itemId !== undefined || shown) this.openForChat();
      this.current.writtenByChat = true;
    }
    this.write(unseen);
  }

  private showUnseenFinal(reply: string): void {
    const unseen = withoutShownTexts(this.allShown(), reply);
    if (!unseen) return;
    if (this.current.ended || this.openPreamble) this.openForChat();
    this.current.writtenByChat = true;
    this.write(unseen);
  }

  private mayComplete(reply: string): boolean {
    if (!this.openPreamble) return true;
    const { current } = this;
    const isAnswer = this.openPreamble !== current;
    return (
      isAnswer && withoutShownTexts(this.shownBeforeCurrent(), reply).startsWith(current.shown)
    );
  }

  private completeCurrent(reply: string, message: unknown): void {
    const { shown } = this.current;
    const before = this.shownBeforeCurrent();
    const images = imagesIn(message);
    const shownBefore = images.filter(
      (image) => !appearsIn([shown], image) && appearsIn(before, image),
    );
    const extended = [withoutShownTexts(before, reply), reply]
      .map((text) => withoutImages(shownBefore, text))
      .find((text) => text.startsWith(shown));
    if (extended) this.write(extended);
    const missing = images.filter((image) => !appearsIn(this.allShown(), image));
    this.write(this.current.shown + missing.join(""));
  }
}
