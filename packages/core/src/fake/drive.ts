import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
/**
 * The made-up Otter Drive (index.ts): drive.otterware.app as Otter Drive's plugin asks it
 * (extensions/otter-drive/core/drive.ts). Robin's own drive, the Acme Team drive, a folder and
 * documents others shared with them, written by their agents: Markdown, text, JSON, tables, a
 * chart, a page and a PDF, some with several versions. Its session is the made-up Otter
 * account's, from the made-up relay. Its state is a file of the app's own, so renames, versions,
 * moves and sharing stay.
 */
import {
  API_VERSION,
  DEFAULT_API_URL,
  type Folder as ContractFolder,
  type ShareRole,
} from "@otter/contracts/drive";
import { fromBase64, toBase64, utf8Decode, utf8Encode } from "@otter/shared/bytes";
import type { Platform } from "@otter/runtime/platform";
import { DEMO_USER, DRIVE_TOKEN } from "./relay.ts";

const FILE = "demo-drive.json";
/** Seeds again when the seed changes. */
const STATE_VERSION = 1;
const ME = DEMO_USER.id;
const LATENCY_MS = 30;
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

type Role = ContractFolder["role"];
type Person = { userId: string | null; email: string; name: string | null };
type Entry = Person & { id: string; role: ShareRole; viaLink: boolean };
type Link = { token: string; role: ShareRole };
type Folder = {
  id: string;
  name: string;
  slug: string;
  parentId: string | null;
  kind: "personal" | "shared" | "folder";
  /** A drive's (a folder with no parent). */
  ownerId?: string;
  people: Entry[];
  link: Link | null;
};
type Version = {
  number: number;
  label: string;
  entryPath: string;
  contentType: string;
  createdAt: string;
  createdBy: string | null;
  byteSize: number;
  text?: string;
  base64?: string;
};
type Doc = {
  id: string;
  folderId: string;
  slug: string;
  title: string;
  description: string;
  updatedAt: string;
  archivedAt: string | null;
  current: number | null;
  versions: Version[];
  people: Entry[];
  link: Link | null;
};
type ApiKey = { id: string; name: string | null; start: string | null; createdAt: string };
type State = {
  version: number;
  next: number;
  folders: Folder[];
  docs: Doc[];
  apiKeys: ApiKey[];
};
const readBody = S.decodeUnknownOption(S.fromJsonString(S.Record(recordKey, S.Unknown)));
const isState = S.is(
  S.Struct({
    version: S.Literal(STATE_VERSION),
    next: S.Finite,
    docs: S.Array(S.Unknown),
    folders: S.Array(S.Unknown),
    apiKeys: S.Array(S.Unknown),
  }),
);
const readState = S.decodeUnknownOption(S.declare((value): value is State => isState(value)));

type Upload = {
  id: string;
  docId: string;
  label: string;
  entryPath: string;
  contentType: string;
  bytes: Uint8Array | null;
};

const ROBIN: Person = { userId: ME, email: DEMO_USER.email, name: DEMO_USER.name };
const SAM: Person = { userId: "drive-user-sam", email: "sam@acme.example", name: "Sam Park" };
const PRIYA: Person = {
  userId: "drive-user-priya",
  email: "priya@acme.example",
  name: "Priya Natarajan",
};
const TOM: Person = { userId: "drive-user-tom", email: "tom@acme.example", name: "Tom Becker" };
const JORDAN: Person = {
  userId: "drive-user-jordan",
  email: "jordan.lee@contoso.example",
  name: "Jordan Lee",
};
const PEOPLE = [ROBIN, SAM, PRIYA, TOM, JORDAN];

const MEMO_SUMMARY_DRAFT = `Q3 closed at **€1.42M ARR**, up 18% on Q2, with net revenue retention at 112%. Offline search shipped to every desktop user on 12 September and is now the most used feature after the inbox itself.`;
const MEMO_SUMMARY = `${MEMO_SUMMARY_DRAFT} We ask the board to approve two backend hires, so the redesign lands in January rather than March.`;

const MEMO_NUMBERS = `## Highlights

- **Revenue**: ARR €1.42M (+18% QoQ), with 41 new team accounts; the largest is Northwind, at 60 seats.
- **Product**: offline search, the iPhone app's new notifications, and Otter Drive in beta.
- **Retention**: monthly logo churn fell to 1.9%, from 2.6% in Q2.
- **Support**: the median first reply took 3h 10m, down from 5h 45m.

## Numbers

| Metric | Q2 | Q3 | Change |
| --- | ---: | ---: | ---: |
| ARR | €1.20M | €1.42M | +18% |
| Paying teams | 318 | 359 | +13% |
| Net revenue retention | 108% | 112% | +4 pts |
| Monthly logo churn | 2.6% | 1.9% | −0.7 pts |
| Gross margin | 74% | 77% | +3 pts |
| Median first reply | 5h 45m | 3h 10m | −45% |
`;

const MEMO_PLAN = `## Hiring plan

Two backend engineers from November, at €7.4k a month each with 30% overhead: **€96k** to the end of March. With two hires, the new index and the redesign ship mid-January; with one, in February.

1. Open both roles this week (Priya owns the pipeline).
2. First interviews by 14 November.
3. Offers out before the December freeze.

## Risks

- **Gmail API quota**: our heaviest teams reach 70% of the per-user limit at peak. The relay's batching work in Q4 brings that under 50%.
- **Hiring in December** is slow: if only one hire lands, the redesign slips to February.
- **Drive storage costs** grow with each team on the beta; we'll price it before it leaves beta.

## Asks of the board

1. Approve the two backend hires (€96k to the end of March).
2. Agree the Q4 focus: the redesign first, then Drive out of beta.
`;

const memo = (summary: string, plan: boolean) => `# Q3 board memo

*For the October board meeting. Drafted from the Q3 close, the Q4 planning thread and the product dashboard.*

## Summary

${summary}

${MEMO_NUMBERS}${plan ? `\n${MEMO_PLAN}` : ""}`;

const Q2_MEMO = `# Q2 board memo

*Superseded by the Q3 memo.*

## Summary

Q2 closed at €1.20M ARR, up 11% on Q1. The iPhone app reached 4.7 stars, and offline search went into beta with twelve teams.

## Asks of the board

1. Approve the Drive beta for every paying team.
`;

const COMPETITORS: [string, number, number, number][] = [
  ["Larkspur Mail", 0, 9, 15],
  ["Brightinbox", 0, 12, 20],
  ["Fernmail", 0, 8, 14],
  ["Quillbox", 0, 10, 18],
  ["Hearth", 0, 7, 12],
  ["Paperplane", 0, 11, 19],
  ["Juniper Mail", 0, 9, 16],
  ["Corvid", 0, 14, 24],
  ["Tidewater", 0, 6, 11],
  ["Ostra", 0, 13, 22],
];

function competitorPricing(count: number): string {
  const rows = [
    "Competitor,Plan,Monthly (€/seat),Annual (€/seat/mo),Seats included,Storage (GB),AI assistant,Last checked",
  ];
  COMPETITORS.slice(0, count).forEach(([name, ...prices], i) => {
    ["Free", "Pro", "Team"].forEach((plan, p) => {
      const monthly = prices[p]!;
      const annual = monthly ? (monthly * 0.8).toFixed(2) : "0";
      const seats = p === 2 ? 5 + (i % 3) * 5 : 1;
      const storage = [5, 50, 200][p]! + (i % 4) * 5;
      const ai = p === 0 ? "No" : p === 1 && i % 3 === 0 ? "Add-on" : "Included";
      rows.push(
        `${name},${plan},${monthly},${annual},${seats},${storage},${ai},2026-11-${String(10 + i).padStart(2, "0")}`,
      );
    });
  });
  return `${rows.join("\n")}\n`;
}

function churnByCohort(): string {
  const months = ["Dec 2025", "Jan 2026", "Feb 2026", "Mar 2026", "Apr 2026", "May 2026"];
  const rows = ["Cohort,Teams,Month 1,Month 2,Month 3,Month 4,Month 5,Month 6"];
  months.forEach((month, i) => {
    const retained = [97 - (i % 2), 94 - (i % 3), 92 - (i % 2), 90, 89 - (i % 2), 88].slice(
      0,
      months.length - i,
    );
    rows.push(`${month},${42 + i * 7},${retained.map((r) => `${r}%`).join(",")}`);
  });
  return `${rows.join("\n")}\n`;
}

const INTERVIEWS = `Customer interviews, week of 24 November
Summarized by Robin's agent from five calls (recordings in the team folder).

1. Northwind (60 seats), Olu, operations lead
   - Uses Otter on Mac and iPhone; the team lives in shared drives.
   - Wants agents to file signed contracts into Drive on their own.
   - Pain: approving an agent's draft on the phone takes too many taps.

2. Contoso Design (12 seats), Jordan, studio manager
   - Moved from Outlook's app last month; calendar invites "just work".
   - Asked for a weekly digest of what the agents did, by email.

3. Acme Robotics (25 seats), Sam, CTO
   - Heavy Gmail quota users at month end (invoice runs).
   - Would pay for a team plan with an audit log of agent actions.

4. Fernway Clinic (8 seats), front desk
   - Mostly IMAP; wants sign-in codes copied from mail on the phone too.
   - Nervous about agents sending mail: keep approvals on by default.

5. Riverside Books (3 seats), owner
   - Uses Scheduled every morning for the order summary.
   - Asked for a cheaper plan for two people.

Themes
   - Approvals on the phone: fewer taps (3 of 5).
   - Drive as where the agents' work lands (2 of 5).
   - An audit log for teams (2 of 5).
`;

const CHECKLIST = `# Launch checklist: the redesign

Owner: Sam · Target: 14 January · Updated by the team's agents as items close.

## Product

- [x] New reader layout behind the flag
- [x] Offline search on the new index
- [x] Keyboard shortcuts sheet (⌘/)
- [ ] Dark mode pass on the composer
- [ ] Empty states for Drive and Tasks

## Quality

- [x] Crash-free sessions above 99.8% on nightly for two weeks
- [ ] Performance budget: open a 500-message thread in under 300 ms
- [ ] Screen reader pass on the sidebar and reader

## Launch

- [ ] Changelog note and screenshots
- [ ] Landing page live (see "Release landing page")
- [ ] Email to every team admin, 13 January
- [ ] Support macros for the new layout

## After

- [ ] Review the first week's feedback, 21 January
- [ ] Turn the flag off for everyone, 28 January
`;

const ONBOARDING = `${JSON.stringify(
  {
    version: 3,
    steps: [
      { id: "welcome", title: "Your daily work, with your agents", skippable: false },
      { id: "connect-mail", title: "Add your mail", providers: ["gmail", "outlook", "imap"] },
      { id: "calendar", title: "See your week", optional: true },
      { id: "drive", title: "Where your agents' work lands", optional: true, beta: true },
      { id: "first-agent", title: "Add an agent", kinds: ["claude", "codex", "openclaw"] },
    ],
    experiments: { shortTour: { enabled: true, share: 0.5 }, skipCalendar: { enabled: false } },
    updatedBy: "onboarding agent",
  },
  null,
  2,
)}\n`;

const AGENDA = `# Board meeting, 9 December

Prepared by Jordan's agent. Pre-reads: the Q3 board memo and the hiring plan.

1. **Q3 results** (Robin, 20 min)
2. **Hiring plan** (Priya, 15 min): two backend hires, €96k to March
3. **Drive pricing** (Sam, 15 min)
4. **Q4 focus** (all, 20 min)
5. Any other business

## Decisions needed

- The two hires
- Drive's price before it leaves beta
`;

const HIRING = `# Hiring plan 2027

*Priya's plan, kept current by her agent from the pipeline. Edit freely.*

## Roles

| Role | Team | Start | Status |
| --- | --- | --- | --- |
| Backend engineer | Sync | November | Interviewing (4) |
| Backend engineer | Drive | November | Interviewing (2) |
| Product designer | Mail | February | Opening in January |
| Support lead | Customers | March | Not started |

## Budget

Two backend hires at €7.4k a month with 30% overhead cost €96k to the end of March, inside the plan the board approved.

## Process

1. A short call with Priya.
2. A paid take-home (four hours, €400).
3. A day with the team.
4. References, then an offer within a week.
`;

const LANDING = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>The new Otter</title>
<style>
  body { margin: 0; font: 16px/1.6 -apple-system, system-ui, sans-serif; color: #1f2937; background: #f8fafc; }
  header { padding: 72px 24px 48px; text-align: center; background: linear-gradient(180deg, #eef2ff, #f8fafc); }
  h1 { margin: 0 0 12px; font-size: 44px; letter-spacing: -0.02em; }
  header p { margin: 0 auto; max-width: 560px; font-size: 19px; color: #4b5563; }
  .cta { display: inline-block; margin-top: 28px; padding: 12px 22px; border-radius: 10px; background: #4f46e5; color: white; text-decoration: none; font-weight: 600; }
  main { max-width: 920px; margin: 0 auto; padding: 24px; display: grid; gap: 20px; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); }
  section { padding: 22px; border-radius: 14px; background: white; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
  h2 { margin: 0 0 6px; font-size: 18px; }
  section p { margin: 0; color: #4b5563; }
  footer { padding: 40px 24px; text-align: center; color: #6b7280; font-size: 14px; }
</style>
</head>
<body>
<header>
  <h1>Calmer mail, faster agents</h1>
  <p>The new Otter reads like a book, searches offline in milliseconds, and keeps what your agents make in one place.</p>
  <a class="cta" href="#">Get the new Otter</a>
</header>
<main>
  <section><h2>A reader that breathes</h2><p>Wider margins, quieter chrome, and threads that open in under 300 ms.</p></section>
  <section><h2>Offline search</h2><p>Every message on this device, searchable on a plane.</p></section>
  <section><h2>Drive, beside your mail</h2><p>Reports, tables and pages your agents write, versioned and shareable.</p></section>
</main>
<footer>Draft for 14 January · written by the launch agent · not live</footer>
</body>
</html>
`;

/** A one-page PDF with Helvetica text: offsets counted, so any reader opens it. */
function pdf(title: string, lines: string[]): Uint8Array {
  const escape = (text: string) => text.replace(/[\\()]/g, "\\$&");
  const stream = [
    "BT",
    "/F1 18 Tf",
    "72 740 Td",
    `(${escape(title)}) Tj`,
    "/F1 11 Tf",
    "16 TL",
    "0 -12 Td",
    ...lines.map((line) => `(${escape(line)}) '`),
    "ET",
  ].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) out += `${String(at).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return utf8Encode(out);
}

const AGREEMENT = pdf("Northwind services agreement", [
  "Between Otterware Ltd. and Northwind Traders, signed 18 November 2026.",
  "",
  "1. Services. Otter for 60 seats, with Drive, agents and priority support.",
  "2. Term. Twelve months from 1 December 2026, renewing yearly.",
  "3. Fees. EUR 14.50 per seat per month, billed annually: EUR 10,440.",
  "4. Data. Mail stays with Northwind's providers; Drive in the EU region.",
  "5. Support. First reply within four business hours.",
  "6. Termination. Either side, with 60 days' notice before renewal.",
  "",
  "Signed for Otterware: Robin Otter",
  "Signed for Northwind: Olu Adeyemi",
]);

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let c = ~0;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}

/** An 8-bit palette PNG, its pixels stored uncompressed (no zlib on the phone). */
function png(width: number, height: number, palette: number[][], pixels: Uint8Array): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(utf8Encode(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const header = new Uint8Array(13);
  new DataView(header.buffer).setUint32(0, width);
  new DataView(header.buffer).setUint32(4, height);
  header.set([8, 3, 0, 0, 0], 8);
  const BLOCK = 65_535;
  const zlib = new Uint8Array(2 + pixels.length + Math.ceil(pixels.length / BLOCK) * 5 + 4);
  zlib.set([0x78, 0x01]);
  let at = 2;
  for (let i = 0; i < pixels.length; i += BLOCK) {
    const part = pixels.subarray(i, i + BLOCK);
    const n = part.length;
    zlib.set(
      [i + BLOCK >= pixels.length ? 1 : 0, n & 0xff, n >> 8, ~n & 0xff, (~n >> 8) & 0xff],
      at,
    );
    zlib.set(part, at + 5);
    at += 5 + n;
  }
  let a = 1;
  let b = 0;
  for (const byte of pixels) {
    a = (a + byte) % 65_521;
    b = (b + a) % 65_521;
  }
  new DataView(zlib.buffer).setUint32(at, ((b << 16) | a) >>> 0);
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("PLTE", new Uint8Array(palette.flat())),
    chunk("IDAT", zlib),
    chunk("IEND", new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** Twelve weeks of signups as bars, the latest in orange. */
function signupsChart(): Uint8Array {
  const width = 320;
  const height = 200;
  const left = 28;
  const top = 16;
  const bottom = 180;
  const values = [42, 48, 51, 47, 58, 63, 61, 70, 74, 79, 86, 97];
  const pixels = new Uint8Array(height * (width + 1));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const slot = Math.floor((x - left) / 24);
      const value = values[slot];
      const inBar =
        x >= left &&
        value !== undefined &&
        (x - left) % 24 >= 4 &&
        (x - left) % 24 < 20 &&
        y < bottom &&
        y >= bottom - value * 1.6;
      const color =
        (x === left && y >= top && y <= bottom) || (y === bottom && x >= left && x < width - 4)
          ? 2
          : inBar
            ? slot === values.length - 1
              ? 4
              : 3
            : x > left && y >= top && y < bottom && (bottom - y) % 41 === 0
              ? 1
              : 0;
      pixels[y * (width + 1) + 1 + x] = color;
    }
  }
  return png(
    width,
    height,
    [
      [255, 255, 255],
      [229, 231, 235],
      [107, 114, 128],
      [99, 102, 241],
      [249, 115, 22],
    ],
    pixels,
  );
}

const textual = (contentType: string, path: string) =>
  /^text\/|json/.test(contentType) ||
  ["md", "markdown", "txt", "json", "csv", "tsv", "html"].includes(
    path.split(".").pop()?.toLowerCase() ?? "",
  );

function makeVersion(
  number: number,
  label: string,
  entryPath: string,
  contentType: string,
  createdAt: string,
  createdBy: string | null,
  body: string | Uint8Array,
): Version {
  const bytes = typeof body === "string" ? utf8Encode(body) : body;
  return {
    number,
    label,
    entryPath,
    contentType,
    createdAt,
    createdBy,
    byteSize: bytes.length,
    ...(textual(contentType, entryPath)
      ? { text: utf8Decode(bytes) }
      : { base64: toBase64(bytes) }),
  };
}

const entry = (id: string, person: Person, role: ShareRole): Entry => ({
  id,
  ...person,
  role,
  viaLink: false,
});

function seed(now: number): State {
  const ago = (days: number, hours = 0) => new Date(now - days * DAY - hours * HOUR).toISOString();
  const folder = (
    id: string,
    name: string,
    parentId: string | null,
    kind: Folder["kind"],
    extra: Partial<Folder> = {},
  ): Folder => ({
    id,
    name,
    slug: id.replace(/^(drive|folder)-/, ""),
    parentId,
    kind,
    people: [],
    link: null,
    ...extra,
  });
  const doc = (
    id: string,
    folderId: string,
    title: string,
    description: string,
    versions: Version[],
    extra: Partial<Doc> = {},
  ): Doc => ({
    id,
    folderId,
    slug: id.replace(/^doc-/, ""),
    title,
    description,
    updatedAt: versions.at(-1)!.createdAt,
    archivedAt: null,
    current: versions.length,
    versions,
    people: [],
    link: null,
    ...extra,
  });
  const robin = ROBIN.name;
  return {
    version: STATE_VERSION,
    next: 1,
    apiKeys: [{ id: "key-cli", name: "otterdrive CLI", start: "otw_k3", createdAt: ago(40) }],
    folders: [
      folder("drive-robin", "My Drive", null, "personal", { ownerId: ME }),
      folder("folder-reports", "Reports", "drive-robin", "folder"),
      folder("folder-research", "Research", "drive-robin", "folder", {
        people: [entry("entry-research-sam", SAM, "viewer")],
      }),
      folder("drive-acme", "Acme Team", null, "shared", {
        ownerId: SAM.userId!,
        people: [
          entry("entry-acme-robin", ROBIN, "editor"),
          entry("entry-acme-priya", PRIYA, "editor"),
          entry("entry-acme-tom", TOM, "viewer"),
        ],
      }),
      folder("folder-launch", "Launch", "drive-acme", "folder"),
      folder("drive-jordan", "My Drive", null, "personal", { ownerId: JORDAN.userId! }),
      folder("folder-board-prep", "Board prep", "drive-jordan", "folder", {
        people: [entry("entry-board-robin", ROBIN, "viewer")],
        link: { token: "board-prep-link", role: "viewer" },
      }),
      folder("drive-priya", "My Drive", null, "personal", { ownerId: PRIYA.userId! }),
      folder("drive-tom", "My Drive", null, "personal", { ownerId: TOM.userId! }),
    ],
    docs: [
      doc(
        "doc-q3-board-memo",
        "folder-reports",
        "Q3 board memo",
        "Drafted by Robin's agent from the Q3 close and the Q4 planning thread.",
        [
          makeVersion(
            1,
            "First draft from the Q3 close",
            "memo.md",
            "text/markdown",
            ago(6, 3),
            robin,
            memo(MEMO_SUMMARY_DRAFT, false),
          ),
          makeVersion(
            2,
            "Added the hiring plan and risks",
            "memo.md",
            "text/markdown",
            ago(3, 5),
            robin,
            memo(MEMO_SUMMARY_DRAFT, true),
          ),
          makeVersion(
            3,
            "Tightened the summary",
            "memo.md",
            "text/markdown",
            ago(0, 4),
            robin,
            memo(MEMO_SUMMARY, true),
          ),
        ],
        {
          people: [
            entry("entry-memo-jordan", JORDAN, "viewer"),
            entry("entry-memo-priya", PRIYA, "editor"),
          ],
          link: { token: "q3-memo-link", role: "viewer" },
        },
      ),
      doc(
        "doc-q2-board-memo",
        "folder-reports",
        "Q2 board memo",
        "Last quarter's memo.",
        [makeVersion(1, "Final", "memo.md", "text/markdown", ago(95), robin, Q2_MEMO)],
        { archivedAt: ago(5) },
      ),
      doc(
        "doc-northwind-agreement",
        "folder-reports",
        "Northwind services agreement (signed)",
        "Filed by Robin's agent from Olu's email of 18 November.",
        [
          makeVersion(
            1,
            "Signed copy from email",
            "northwind-agreement.pdf",
            "application/pdf",
            ago(15, 2),
            robin,
            AGREEMENT,
          ),
        ],
      ),
      doc(
        "doc-competitor-pricing",
        "folder-research",
        "Competitor pricing",
        "Every plan of ten mail apps, checked weekly by the research agent.",
        [
          makeVersion(
            1,
            "First pass: eight apps",
            "pricing.csv",
            "text/csv",
            ago(9),
            robin,
            competitorPricing(8),
          ),
          makeVersion(
            2,
            "Added Corvid and Ostra; prices checked",
            "pricing.csv",
            "text/csv",
            ago(1, 6),
            robin,
            competitorPricing(10),
          ),
        ],
      ),
      doc(
        "doc-weekly-signups",
        "folder-research",
        "Weekly signups",
        "Twelve weeks of new teams, drawn by the analytics agent every Monday.",
        [makeVersion(1, "Week 48", "signups.png", "image/png", ago(2, 1), robin, signupsChart())],
      ),
      doc(
        "doc-customer-interviews",
        "drive-robin",
        "Customer interview notes",
        "Five calls from last week, summarized by Robin's agent.",
        [
          makeVersion(
            1,
            "Summarized five calls",
            "interviews.txt",
            "text/plain",
            ago(4, 8),
            robin,
            INTERVIEWS,
          ),
        ],
      ),
      doc(
        "doc-launch-checklist",
        "folder-launch",
        "Launch checklist",
        "The redesign's launch, ticked off by the team's agents.",
        [
          makeVersion(
            1,
            "From the planning meeting",
            "checklist.md",
            "text/markdown",
            ago(12),
            SAM.name,
            CHECKLIST.replace(/- \[x\]/g, "- [ ]"),
          ),
          makeVersion(
            2,
            "Ticked off what shipped this week",
            "checklist.md",
            "text/markdown",
            ago(0, 9),
            SAM.name,
            CHECKLIST,
          ),
        ],
      ),
      doc(
        "doc-landing-page",
        "folder-launch",
        "Release landing page",
        "The page for the redesign, drafted by the launch agent.",
        [
          makeVersion(
            1,
            "Draft for review",
            "index.html",
            "text/html",
            ago(2, 4),
            PRIYA.name,
            LANDING,
          ),
        ],
        { link: { token: "landing-link", role: "viewer" } },
      ),
      doc(
        "doc-onboarding-config",
        "drive-acme",
        "Onboarding flow config",
        "The steps a new team sees, kept by the onboarding agent.",
        [
          makeVersion(
            1,
            "Version 3 of the flow",
            "onboarding.json",
            "application/json",
            ago(7),
            TOM.name,
            ONBOARDING,
          ),
        ],
      ),
      doc(
        "doc-board-agenda",
        "folder-board-prep",
        "Board meeting agenda",
        "For 9 December, prepared by Jordan's agent.",
        [
          makeVersion(
            1,
            "Agenda and pre-reads",
            "agenda.md",
            "text/markdown",
            ago(1, 2),
            JORDAN.name,
            AGENDA,
          ),
        ],
      ),
      doc(
        "doc-hiring-plan",
        "drive-priya",
        "Hiring plan 2027",
        "Priya's plan, kept current from the pipeline.",
        [
          makeVersion(
            1,
            "Updated from the pipeline",
            "hiring-plan.md",
            "text/markdown",
            ago(0, 7),
            PRIYA.name,
            HIRING,
          ),
        ],
        { people: [entry("entry-hiring-robin", ROBIN, "editor")] },
      ),
      doc(
        "doc-churn-by-cohort",
        "drive-tom",
        "Churn by cohort",
        "Monthly retention of each signup cohort.",
        [
          makeVersion(
            1,
            "Through November",
            "churn.csv",
            "text/csv",
            ago(3),
            TOM.name,
            churnByCohort(),
          ),
        ],
        { people: [entry("entry-churn-robin", ROBIN, "viewer")] },
      ),
    ],
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const fail = (status: number, message: string) => json({ error: { message } }, status);
const data = (value: unknown) => json({ data: value });

const mine = (people: Entry[]) => people.find((e) => e.userId === ME)?.role ?? null;
const canEdit = (role: Role | null) => role === "owner" || role === "editor";

const versionJson = (v: Version) => ({
  id: `version-${v.createdAt}-${v.number}`,
  contentHash: `demo-${v.number}-${v.byteSize}`,
  number: v.number,
  label: v.label,
  entryPath: v.entryPath,
  createdAt: v.createdAt,
  createdBy: v.createdBy
    ? {
        id: PEOPLE.find((person) => person.name === v.createdBy)?.userId ?? "demo",
        name: v.createdBy,
        type: "user",
      }
    : null,
  fileCount: 1,
  byteSize: v.byteSize,
});

const versionBytes = (v: Version) =>
  v.text !== undefined ? utf8Encode(v.text) : fromBase64(v.base64!);
const dataUrl = (v: Version) =>
  `data:${v.contentType};base64,${v.base64 ?? toBase64(utf8Encode(v.text ?? ""))}`;
const escapeHtml = (text: string) =>
  text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

/**
 * A PDF's preview as a page of its text: a sandboxed frame can't run the browser's PDF viewer,
 * and Drive's own viewer is a page too. Reads the text pdf() writes; another PDF shows its name.
 */
function pdfPage(v: Version): string {
  const lines = [...utf8Decode(versionBytes(v)).matchAll(/\(((?:\\.|[^\\)])*)\) (?:Tj|')/g)].map(
    (m) => escapeHtml(m[1]!.replace(/\\(.)/g, "$1")),
  );
  const [title = escapeHtml(v.entryPath), ...rest] = lines;
  const page = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#e5e7eb;font:15px/1.6 Helvetica,Arial,sans-serif"><article style="max-width:640px;min-height:80vh;margin:24px auto;padding:56px 64px;background:white;box-shadow:0 1px 4px rgba(0,0,0,.15)"><h1 style="font-size:22px;font-weight:500">${title}</h1>${rest.map((line) => (line ? `<p style="margin:0">${line}</p>` : "<br>")).join("")}</article></body>`;
  return `data:text/html;charset=utf-8;base64,${toBase64(utf8Encode(page))}`;
}

const previewUrl = (v: Version) => (v.contentType === "application/pdf" ? pdfPage(v) : dataUrl(v));

const currentOf = (doc: Doc) => doc.versions.find((v) => v.number === doc.current) ?? null;

const slugify = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "folder";

const requestBytes = (body: unknown): Uint8Array =>
  typeof body === "string"
    ? utf8Encode(body)
    : body instanceof Uint8Array
      ? body
      : body instanceof ArrayBuffer
        ? new Uint8Array(body)
        : new Uint8Array();

export async function installFakeDrive(
  files: Platform["files"],
  next: typeof globalThis.fetch = globalThis.fetch,
): Promise<typeof globalThis.fetch> {
  const bytes = await files.read(FILE);
  const saved = bytes ? Option.getOrNull(readState(JSON.parse(utf8Decode(bytes)))) : null;
  const state = saved ?? seed(Date.now());
  if (!saved) await files.write(FILE, JSON.stringify(state));

  const uploads = new Map<string, Upload>();

  const save = () => files.write(FILE, JSON.stringify(state));
  const nextId = (prefix: string) => `${prefix}-${state.next++}`;

  const folderById = (id: string | null | undefined) => state.folders.find((f) => f.id === id);

  function driveOf(folder: Folder): Folder {
    let current = folder;
    for (let parent = folderById(current.parentId); parent; parent = folderById(parent.parentId))
      current = parent;
    return current;
  }

  function folderRole(folder: Folder | undefined): Role | null {
    for (let f = folder; f; f = folderById(f.parentId)) {
      if (f.ownerId === ME) return "owner";
      const role = mine(f.people);
      if (role) return role;
    }
    return null;
  }

  const docRole = (doc: Doc): Role | null =>
    mine(doc.people) ?? folderRole(folderById(doc.folderId));

  const folderJson = (f: Folder) => ({
    id: f.id,
    name: f.name,
    slug: f.slug,
    parentId: f.parentId,
    kind: f.kind,
    role: folderRole(f),
    shared: f.people.length > 0 || f.link !== null,
  });

  function docJson(doc: Doc) {
    const current = currentOf(doc);
    return {
      id: doc.id,
      ownerUserId: driveOf(folderById(doc.folderId)!).ownerId ?? null,
      createdAt: doc.versions[0]?.createdAt ?? doc.updatedAt,
      folderId: doc.folderId,
      role: docRole(doc),
      shared: doc.people.length > 0 || doc.link !== null,
      slug: doc.slug,
      title: doc.title,
      description: doc.description,
      updatedAt: doc.updatedAt,
      archivedAt: doc.archivedAt,
      url: `${DEFAULT_API_URL}/${folderById(doc.folderId)?.slug ?? "shared"}/a/${doc.slug}`,
      thumbnailUrl:
        current?.contentType.startsWith("image/") && (current.base64?.length ?? 0) < 300_000
          ? dataUrl(current)
          : null,
      versionCount: doc.versions.length,
      currentVersion: current ? versionJson(current) : null,
    };
  }

  function sharingJson(target: Folder | Doc) {
    const isFolder = "kind" in target;
    const home = isFolder ? target : folderById(target.folderId)!;
    const drive = driveOf(home);
    const role = isFolder ? folderRole(target) : docRole(target);
    const inherited: { entry: Entry; from: Folder }[] = [];
    let inheritedLink = null;
    for (
      let f = isFolder ? folderById(target.parentId) : home;
      f?.parentId;
      f = folderById(f.parentId)
    ) {
      for (const e of f.people) inherited.push({ entry: e, from: f });
      if (f.link && !inheritedLink)
        inheritedLink = { folderId: f.id, folderName: f.name, role: f.link.role };
    }
    const owner = PEOPLE.find((p) => p.userId === drive.ownerId) ?? ROBIN;
    const person = (e: Entry, from: Folder | null) => ({
      id: e.id,
      userId: e.userId,
      email: e.email,
      name: e.name,
      image: null,
      role: e.role,
      viaLink: e.viaLink,
      inheritedFrom: from ? { id: from.id, name: from.name } : null,
    });
    return {
      resource: {
        type: isFolder ? "folder" : "artifact",
        id: target.id,
        name: isFolder ? target.name : target.title,
        folderKind: isFolder ? target.kind : null,
      },
      drive: {
        id: drive.id,
        name: drive.name,
        kind: drive.kind === "shared" ? "shared" : "personal",
        memberCount: drive.kind === "shared" ? drive.people.length + 1 : 1,
      },
      owner: { ...owner, image: null },
      role: role ?? "viewer",
      canShare: canEdit(role),
      people: [
        ...inherited.map(({ entry, from }) => person(entry, from)),
        ...target.people.map((e) => person(e, null)),
      ],
      link: target.link
        ? { url: `${DEFAULT_API_URL}/s/${target.link.token}`, role: target.link.role }
        : null,
      inheritedLink,
    };
  }

  async function answerSharing(
    target: Folder | Doc,
    rest: string[],
    method: string,
    body: Record<string, unknown>,
  ): Promise<Response> {
    const role = "kind" in target ? folderRole(target) : docRole(target);
    const route = `${method} ${rest.join("/")}`;
    if (route === "GET ") return data(sharingJson(target));
    if (route === "POST people") {
      if (!canEdit(role)) return fail(403, "Only editors can share this.");
      const home = "kind" in target ? target : folderById(target.folderId)!;
      const owner = PEOPLE.find((p) => p.userId === driveOf(home).ownerId);
      for (const raw of (body.emails as string[] | undefined) ?? []) {
        const email = raw.trim().toLowerCase();
        if (!email || email === owner?.email) continue;
        const existing = target.people.find((e) => e.email === email);
        if (existing) existing.role = body.role as ShareRole;
        else
          target.people.push(
            entry(
              nextId("entry"),
              PEOPLE.find((p) => p.email === email) ?? { userId: null, email, name: null },
              body.role as ShareRole,
            ),
          );
      }
      await save();
      return json({ data: sharingJson(target), notified: body.notify === true });
    }
    if (rest[0] === "people" && rest[1]) {
      const found = target.people.find((e) => e.id === rest[1]);
      if (!found) return fail(404, "They don't have access.");
      const self = found.userId === ME;
      if (!canEdit(role) && !(self && method === "DELETE"))
        return fail(403, "Only editors can change who has access.");
      if (method === "PATCH") found.role = body.role as ShareRole;
      else if (method === "DELETE") target.people = target.people.filter((e) => e !== found);
      else return fail(405, "Not allowed.");
      await save();
      return self && method === "DELETE"
        ? new Response(null, { status: 204 })
        : data(sharingJson(target));
    }
    if (rest[0] === "link" && (method === "PUT" || method === "DELETE")) {
      if (!canEdit(role)) return fail(403, "Only editors can change the link.");
      target.link =
        method === "PUT"
          ? { token: target.link?.token ?? nextId("link"), role: body.role as ShareRole }
          : null;
      await save();
      return data(sharingJson(target));
    }
    return fail(404, "The made-up Otter Drive doesn't do that.");
  }

  function findDoc(ref: string, folderId: string | null): Doc | undefined {
    const doc =
      state.docs.find((d) => d.id === ref) ??
      (folderId ? state.docs.find((d) => d.slug === ref && d.folderId === folderId) : undefined);
    return doc && docRole(doc) ? doc : undefined;
  }

  const sharedWithMe = () => [
    ...state.folders
      .filter((f) => f.kind === "folder" && mine(f.people) && !folderRole(folderById(f.parentId)))
      .map((f) => ({ type: "folder", folderSlug: f.slug, folder: folderJson(f) })),
    ...state.docs
      .filter(
        (d) =>
          mine(d.people) &&
          !folderRole(folderById(d.folderId)) &&
          d.current !== null &&
          !d.archivedAt,
      )
      .map((d) => ({
        type: "artifact",
        folderSlug: folderById(d.folderId)?.slug ?? "",
        artifact: docJson(d),
      })),
  ];

  const within = (folder: Folder, ancestor: Folder) => {
    for (let f: Folder | undefined = folder; f; f = folderById(f.parentId))
      if (f.id === ancestor.id) return true;
    return false;
  };

  async function answerArtifact(
    doc: Doc,
    rest: string[],
    method: string,
    url: URL,
    body: Record<string, unknown>,
  ): Promise<Response> {
    const role = docRole(doc);
    const route = `${method} ${rest.join("/")}`;
    const versionAsked = Number(url.searchParams.get("version")) || doc.current;
    const asked = doc.versions.find((v) => v.number === versionAsked);
    if (rest[0] === "sharing") return answerSharing(doc, rest.slice(1), method, body);
    switch (route) {
      case "GET ":
        return data(docJson(doc));
      case "GET versions":
        return data(doc.versions.map(versionJson).sort((a, b) => b.number - a.number));
      case "GET preview":
        if (!asked) return fail(404, "That version isn't there.");
        return data({
          url: previewUrl(asked),
          contentType: asked.contentType,
          version: versionJson(asked),
        });
      case "GET content":
        if (!asked || url.searchParams.get("path") !== asked.entryPath)
          return fail(404, "That file isn't in this version.");
        return new Response(versionBytes(asked) as BodyInit, {
          headers: { "Content-Type": asked.contentType },
        });
      case "GET download":
        return new Response(
          new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...Array<number>(18).fill(0)]),
          {
            headers: { "Content-Type": "application/zip" },
          },
        );
    }
    if (!canEdit(role)) return fail(403, "You can only view this document.");
    const now = new Date().toISOString();
    switch (route) {
      case "PATCH ":
        if (typeof body.title === "string") doc.title = body.title;
        if (typeof body.description === "string") doc.description = body.description;
        doc.updatedAt = now;
        break;
      case "DELETE ":
        doc.archivedAt = now;
        break;
      case "POST restore":
        doc.archivedAt = null;
        break;
      case "DELETE permanent":
      case "DELETE draft":
        if (route === "DELETE draft" && doc.versions.length) return fail(409, "It isn't a draft.");
        state.docs = state.docs.filter((d) => d !== doc);
        await save();
        return data({ id: doc.id });
      case "POST move": {
        const destination = folderById(body.folderId as string);
        if (!destination || !canEdit(folderRole(destination)))
          return fail(403, "You can't add documents to that folder.");
        doc.folderId = destination.id;
        break;
      }
      case "POST promote": {
        if (!doc.versions.some((v) => v.number === body.version))
          return fail(404, "That version isn't there.");
        doc.current = body.version as number;
        doc.updatedAt = now;
        break;
      }
      case "POST uploads": {
        if (body.expectedCurrentVersion !== doc.versions.length)
          return fail(409, "A newer version was added meanwhile. Open it again and retry.");
        const file = (body.files as { path: string; contentType: string }[] | undefined)?.[0];
        if (!file) return fail(400, "Upload a file.");
        const upload: Upload = {
          id: nextId("upload"),
          docId: doc.id,
          label: String(body.label ?? ""),
          entryPath: String(body.entryPath ?? file.path),
          contentType: file.contentType,
          bytes: null,
        };
        uploads.set(upload.id, upload);
        return data({
          id: upload.id,
          artifactId: doc.id,
          expiresAt: new Date(Date.now() + 2 * HOUR).toISOString(),
          files: [
            {
              path: file.path,
              uploadUrl: `${DEFAULT_API_URL}/api/${API_VERSION}/uploads/${upload.id}/file`,
            },
          ],
        });
      }
      default:
        return fail(404, "The made-up Otter Drive doesn't do that.");
    }
    await save();
    return data(docJson(doc));
  }

  async function answerFolder(
    folder: Folder,
    rest: string[],
    method: string,
    body: Record<string, unknown>,
  ): Promise<Response> {
    const role = folderRole(folder);
    if (rest[0] === "sharing") return answerSharing(folder, rest.slice(1), method, body);
    const route = `${method} ${rest.join("/")}`;
    if (route === "GET members")
      return data(
        folder.people.map((e) => ({ id: e.id, email: e.email, role: e.role, userId: e.userId })),
      );
    if (route === "GET storage") {
      const docs = state.docs.filter((d) => within(folderById(d.folderId)!, folder));
      const versions = docs.flatMap((d) => d.versions);
      return data({
        defaultBackendId: null,
        otterware: {
          fileCount: versions.length,
          byteSize: versions.reduce((sum, v) => sum + v.byteSize, 0),
        },
        backends: [],
      });
    }
    if (rest[0] === "storage")
      return fail(400, "The made-up Otter Drive keeps its documents itself.");
    if (!canEdit(role)) return fail(403, "You can only view this folder.");
    if (route === "PATCH ") {
      if (typeof body.name === "string") folder.name = body.name;
      if (typeof body.parentId === "string") {
        const parent = folderById(body.parentId);
        if (!parent || within(parent, folder) || !canEdit(folderRole(parent)))
          return fail(400, "It can't move there.");
        folder.parentId = parent.id;
      }
    } else if (route === "DELETE ") {
      if (folder.kind === "personal") return fail(400, "My Drive can't be deleted.");
      if (folder.kind === "shared" && role !== "owner")
        return fail(403, "Only its owner can delete a drive.");
      const live = state.docs.some((d) => d.folderId === folder.id && !d.archivedAt);
      if (live || state.folders.some((f) => f.parentId === folder.id))
        return fail(409, "Only an empty folder can be deleted.");
      state.docs = state.docs.filter((d) => d.folderId !== folder.id);
      state.folders = state.folders.filter((f) => f !== folder);
    } else if (route === "POST owner") {
      if (role !== "owner" || !folder.ownerId) return fail(403, "Only its owner can give it away.");
      const next = folder.people.find((e) => e.userId === body.userId);
      if (!next) return fail(400, "Only a member can own it.");
      folder.ownerId = next.userId!;
      folder.people = [
        ...folder.people.filter((e) => e !== next),
        entry(nextId("entry"), ROBIN, "editor"),
      ];
    } else {
      return fail(404, "The made-up Otter Drive doesn't do that.");
    }
    await save();
    return method === "DELETE" ? data({ id: folder.id }) : data(folderJson(folder));
  }

  async function answerDrive(
    url: URL,
    method: string,
    headers: Headers,
    rawBody: unknown,
  ): Promise<Response> {
    const path = url.pathname;
    if (headers.get("authorization") !== `Bearer ${DRIVE_TOKEN}`) return fail(401, "Unauthorized");
    const text =
      rawBody instanceof Uint8Array &&
      headers.get("content-type") === "application/json" &&
      !path.startsWith(`/api/${API_VERSION}/uploads/`)
        ? utf8Decode(rawBody)
        : rawBody;
    const body: Record<string, unknown> =
      typeof text === "string" ? Option.getOrElse(readBody(text), () => ({})) : {};

    if (path === "/api/auth/api-key/list") return json({ apiKeys: state.apiKeys });
    if (path === "/api/auth/api-key/create") {
      const id = nextId("key");
      state.apiKeys.push({
        id,
        name: String(body.name ?? ""),
        start: "otw_de",
        createdAt: new Date().toISOString(),
      });
      await save();
      return json({ key: `otw_demo_${id}` });
    }
    if (path === "/api/auth/api-key/delete") {
      state.apiKeys = state.apiKeys.filter((k) => k.id !== body.keyId);
      await save();
      return json({ success: true });
    }

    const parts = path
      .replace(new RegExp(`^/api/${API_VERSION}/?`), "")
      .split("/")
      .filter(Boolean)
      .map(decodeURIComponent);
    const folderHeader = headers.get("x-otterdrive-folder");
    const [kind, id, ...rest] = parts;

    if (kind === "me") return data({ userId: ME });
    if (kind === "people") {
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      return data(
        PEOPLE.filter(
          (p) => p.userId !== ME && `${p.name} ${p.email}`.toLowerCase().includes(q),
        ).map((p) => ({ ...p, image: null })),
      );
    }
    if (kind === "shared") return data(sharedWithMe());
    if (kind === "links" && id && method === "POST") {
      const target =
        state.folders.find((f) => f.link?.token === id) ??
        state.docs.find((d) => d.link?.token === id);
      if (!target) return fail(404, "This link was turned off.");
      const reached = "kind" in target ? folderRole(target) : docRole(target);
      if (!reached) {
        target.people.push({ ...entry(nextId("entry"), ROBIN, target.link!.role), viaLink: true });
        await save();
      }
      return "kind" in target
        ? data({ type: "folder", folderId: target.id, slug: null })
        : data({ type: "artifact", folderId: target.folderId, slug: target.slug });
    }

    if (kind === "uploads" && id) {
      const upload = uploads.get(id);
      if (!upload) return fail(404, "That upload expired. Try again.");
      if (method === "PUT") {
        upload.bytes = requestBytes(rawBody);
        return new Response(null, { status: 200 });
      }
      if (method === "POST" && rest[0] === "complete") {
        const doc = state.docs.find((d) => d.id === upload.docId);
        if (!doc || !upload.bytes) return fail(400, "The file never arrived.");
        uploads.delete(id);
        const created = makeVersion(
          doc.versions.length + 1,
          upload.label,
          upload.entryPath,
          upload.contentType,
          new Date().toISOString(),
          ROBIN.name,
          upload.bytes,
        );
        doc.versions.push(created);
        doc.current = created.number;
        doc.updatedAt = created.createdAt;
        await save();
        return data({ artifact: docJson(doc), version: versionJson(created) });
      }
    }

    if (kind === "folders") {
      if (!id && method === "GET")
        return data(state.folders.filter((f) => folderRole(f)).map(folderJson));
      if (!id && method === "POST") {
        const name = String(body.name ?? "").trim();
        if (!name) return fail(400, "Give it a name.");
        const parent = folderById(body.parentId as string | undefined);
        const drive = body.kind === "shared";
        if (!drive && (!parent || !canEdit(folderRole(parent))))
          return fail(403, "You can't add folders there.");
        const created: Folder = {
          id: nextId(drive ? "drive" : "folder"),
          name,
          slug: `${slugify(name)}-${state.next}`,
          parentId: drive ? null : parent!.id,
          kind: drive ? "shared" : "folder",
          ...(drive ? { ownerId: ME } : {}),
          people: [],
          link: null,
        };
        state.folders.push(created);
        await save();
        return data(folderJson(created));
      }
      const folder = folderById(id);
      if (!folder || !folderRole(folder)) return fail(404, "That folder isn't there.");
      return answerFolder(folder, rest, method, body);
    }

    if (kind === "artifacts") {
      if (!id && method === "GET") {
        const folder = folderById(folderHeader);
        if (!folder || !folderRole(folder)) return fail(404, "That folder isn't there.");
        const archived = url.searchParams.get("archived") === "only";
        const list = state.docs
          .filter(
            (d) => d.folderId === folder.id && d.current !== null && !!d.archivedAt === archived,
          )
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        const start = Number(url.searchParams.get("cursor") ?? 0);
        const limit = Number(url.searchParams.get("limit") ?? 50);
        const links = url.searchParams.get("preview") === "true";
        return json({
          data: list.slice(start, start + limit).map((d) => {
            const current = currentOf(d);
            return links && current
              ? {
                  ...docJson(d),
                  preview: {
                    url: previewUrl(current),
                    expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
                    contentType: current.contentType,
                  },
                }
              : docJson(d);
          }),
          pagination: { nextCursor: start + limit < list.length ? String(start + limit) : null },
        });
      }
      if (!id && method === "POST") {
        const folder = folderById(folderHeader);
        if (!folder || !canEdit(folderRole(folder)))
          return fail(403, "You can't add documents to that folder.");
        const created: Doc = {
          id: nextId("doc"),
          folderId: folder.id,
          slug: String(body.slug ?? nextId("document")),
          title: String(body.title ?? "Untitled"),
          description: String(body.description ?? ""),
          updatedAt: new Date().toISOString(),
          archivedAt: null,
          current: null,
          versions: [],
          people: [],
          link: null,
        };
        state.docs.push(created);
        await save();
        return data(docJson(created));
      }
      const doc = id ? findDoc(id, folderHeader) : undefined;
      if (!doc) return fail(404, "That document isn't there.");
      return answerArtifact(doc, rest, method, url, body);
    }

    return fail(404, "The made-up Otter Drive doesn't do that.");
  }
  return async (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request ? request.url : String(input));
    if (url.origin !== DEFAULT_API_URL) return next(input, init);
    const response = await answerDrive(
      url,
      (init?.method ?? request?.method ?? "GET").toUpperCase(),
      new Headers(init?.headers ?? request?.headers),
      init?.body,
    );
    await new Promise((resolve) => setTimeout(resolve, LATENCY_MS));
    return response;
  };
}
