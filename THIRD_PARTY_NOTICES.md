# Third-party notices

Otter is MIT licensed ([LICENSE](LICENSE)). It includes, or is derived from, the work below.
The packages it depends on, each with its license, are listed in the app: Settings → General →
Open-source licenses ([how the list is made](docs/development.md#open-source-licenses)).

## T3 Code

https://github.com/pingdotgg/t3code, MIT, by T3 Tools Inc. and its contributors.

Otter's agents are modelled on T3 Code: how chats are listed, queued, steered and searched, the
phone app's layout, the data home, the release trains. Most of that is our own code written
after theirs. These files are ported or adapted from T3 Code's source:

- The color themes and their editor: `packages/shared/src/theme-palettes.ts`,
  `apps/otter-web/src/main/theme/` (`custom-themes.ts`, `theme-color.ts`, `theme-files.ts`,
  `theme-palette.ts`, `vscode-theme-import.ts` and their tests),
  `apps/otter-web/src/main/settings/theme/`
  (`theme-editor-host.tsx`, `theme-editor-panel.tsx`, `theme-editor-frame.tsx`,
  `theme-editor-draft.ts`, `theme-editor-roles.ts`, `theme-editor-store.ts`, `save-theme.ts`,
  `theme-import-dialog.tsx`, `import-theme.ts`, `theme-json-editor.tsx`, `theme-color-picker.tsx`,
  `theme-inspector.ts` and `use-theme-role-usage.ts`)
- UI components in `packages/ui/src/components/`: `alert.tsx`, `popover.tsx`, `toggle.tsx`,
  `toggle-group.tsx`, `tooltip.tsx` (after shadcn/ui and coss ui, below), and the color picker,
  `apps/otter-web/src/main/settings/theme/color-picker.tsx`
- Toasts: `packages/ui/src/components/toast.tsx`, `packages/ui/src/lib/toast-layout.ts`
- Trackpad swipes back and forward: `apps/otter-web/src/main/history-swipe.tsx` and its test
- Panel animations: `apps/otter-web/src/main/panel-animations.ts`,
  `apps/otter-web/src/main/settings/panel-animations-preview.tsx`
- The iPhone apps' over-the-air updates: `packages/mobile/src/updates.ts` and its test
- Dragging chats in `extensions/agents/ui/sidebar/` (`drag.ts`, `chat-list.tsx`,
  `motion.ts` and `pointer.ts`)
- What an agent left running after a reply: `extensions/agents/client/background-work.ts` and
  `extensions/agents/ui/transcript/background-row.tsx`
- Pictures of a page an agent works in: `extensions/browser/desktop/agent/capture.ts`,
  the parked page's style in `extensions/browser/ui/page-host.tsx`, and leaving a page that hangs
  in `extensions/browser/desktop/agent.ts`
- The list of open-source licenses: `scripts/lib/third-party-licenses.ts` and its test,
  `scripts/sync-third-party-license-notices.ts`, `packages/shared/src/third-party-licenses.ts`
- Parts of `packages/ui/src/styles/globals.css` (contrast, borders, the settings search pulse) and
  `apps/otter-web/src/styles.css` (the top bar's fade, the shine on running
  work) and of `extensions/agents/ui/chat-queue.tsx`

```
MIT License

Copyright (c) 2026 T3 Tools Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## shadcn/ui and coss ui

https://ui.shadcn.com (MIT, Copyright (c) 2023 shadcn) and https://coss.com/ui. The components
in `packages/ui/src/components/` follow their components, on Base UI.

## PDF.js

https://github.com/mozilla/pdf.js, Apache-2.0, Copyright Mozilla and individual contributors.
`extensions/mail/ui/pdf-viewer.css` is the text layer of `pdfjs-dist/web/pdf_viewer.css`,
modified.

## Inter

https://github.com/rsms/inter, SIL Open Font License 1.1, Copyright (c) 2016 The Inter Project
Authors. Bundled in the web and desktop app (`@fontsource-variable/inter`), the Expo iPhone apps
(`packages/ui-native/fonts/`, with its license).

## Geist and Geist Mono

https://github.com/vercel/geist-font, SIL Open Font License 1.1, Copyright 2024 The Geist Project
Authors. Bundled in the web and desktop app for the Margin theme (`@fontsource-variable/geist`,
`@fontsource-variable/geist-mono`).

## Newsreader

https://github.com/productiontype/Newsreader, SIL Open Font License 1.1, Copyright 2020 The
Newsreader Project Authors. Bundled in the web and desktop app for the Margin theme
(`@fontsource-variable/newsreader`).

## OpenClaw

https://github.com/openclaw/openclaw, MIT, by the OpenClaw Foundation.

Calls with an OpenClaw agent follow OpenClaw's own Gateway-relay Talk client, the Control UI's
browser Talk: how it answers the voice's tool calls, steers the agent's work and holds answers
until the voice has finished speaking. `extensions/openclaw/core/openclaw-talk.ts` is adapted
from it.

```
MIT License

Copyright (c) 2026 OpenClaw Foundation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Names and marks

Gmail, Google Calendar and Google Meet are trademarks of Google LLC; Outlook, Microsoft Teams
and Microsoft 365 of Microsoft; Claude and Claude Code of Anthropic; Codex and OpenAI of
OpenAI; Todoist of Doist; Zoom of Zoom Communications; Webex of Cisco; T3 Code and T3 Chat of
T3 Tools Inc.; VS Code of Microsoft; OpenClaw and Hermes of their makers. Their names and
marks say which service or agent Otter connects to, or which app a color theme comes from.
Otter is not affiliated with, endorsed by or sponsored by any of them.
