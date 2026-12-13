# otterware.app

Otter's site: Otter's page (`/`), a page per module (`/mail/`, `/calendar/`, `/drive/`,
`/tasks/`, `/agents/`), and Otter's changelog, privacy policy and terms (`/mail/changelog/`,
`/mail/privacy/`, `/mail/terms/`). Otter itself is at `otter.otterware.app`, Otter Drive at
`drive.otterware.app`, and the Otter account at `accounts.otterware.app`; those show no
marketing, this site does.

Plain HTML and CSS in `public/`, assembled in `dist/` by `scripts/build.ts` and served by a
Cloudflare Worker. Workers Builds deploys it on pushes to `main`. Never deploy it by hand.

## Development

From the repo root (or in this directory):

```sh
pnpm --filter @otter/website dev       # http://localhost:4321, rebuilt at each visit
pnpm --filter @otter/website build     # dist/
pnpm --filter @otter/website test
pnpm --filter @otter/website typecheck
```

## Layout

- `public/`: the pages and their files. `index.html` is Otter's page; `mail/`, `calendar/`,
  `drive/`, `tasks/` and `agents/` the modules' (`mail/privacy/` and `mail/terms/` are Otter's
  policy and terms, which Google's OAuth consent screen links to, so they keep their URLs; so
  does the changelog at `mail/changelog/`). `img/` holds every image, all made in
  `design/marketing.pen` (see `design/README.md`): the brushed Otter mark and module icons, the
  paintings, heroes and screens. `style.css` styles every page; `site.js` renames the nav's
  account link once this browser is signed in to Otter.
- Every page has an empty `<nav class="nav"></nav>` and `<footer></footer>`, filled by
  `scripts/layout.ts`, and names what it is about with `<body data-app="mail">` (`otter` for
  Otter's own pages), which marks it in the nav and points "Sign in" at Otter.
- `scripts/changelog.ts` builds `/mail/changelog/` directly from `../../changelog` (markdown notes
  and `images/`) and the current released version in `../otter-desktop/package.json`, using
  `@otter/shared/changelog`.
- `scripts/build.ts` assembles `dist/` (wrangler runs it before deploying); `scripts/dev.ts`
  serves the site for development.

## Copy & design

- The look: warm paper, ink, Geist, sober oil-painted still lifes for mood, and Otter's own
  screens shown plainly and large. Every screen shown is Otter's current UI from
  `../../design/otter.pen`, with content written for the site; check every claim against
  `../../docs/features.md` before it goes on a page.
- Follow the product vocabulary in the root `AGENTS.md`: **Otter** (never "Otter Mail" except
  the iPhone app), **modules**, **plugins**, **connectors**, **agents**, and **Scheduled**.
- Keep it small: plain HTML and CSS, a script only where a page needs one, no framework. Say
  only what ships (mark what's coming as soon). When a module launches, moves or goes away,
  update the nav (`scripts/layout.ts`), Otter's page and the footer.
