---
name: review-architecture
description: Otter's monthly architecture review - read how the code has changed, find where its structure makes work harder, and propose at most three changes without editing anything. Use for the scheduled review, or when asked whether the architecture still holds up.
---

# Review Otter's architecture

Read and propose. Change no code, open no pull request or issue, start no subagents.

## Look

1. Read `AGENTS.md` and [architecture](../../../docs/architecture.md), then the last month of
   merges: `git log --since=1.month --merges --first-parent origin/main`.
2. Follow three or four features from that month through the code. How many packages did each touch,
   and which edits only repeated something said elsewhere?
3. Run `pnpm hotspots`. Which files do unrelated features keep meeting in?
4. Look for rules `AGENTS.md` states that the code no longer follows, packages that always change
   together, two ways of doing one thing, layers that only pass calls along, and code scattered over
   files too small to mean anything alone.
5. See how far [Effect and types](../../../docs/architecture.md#effect-and-types) holds: flows that
   leave Effect midway, failures callers can't tell apart, outside data read with a cast. Say which
   flow would gain the most from moving next.
6. Read what the last reviews proposed, if this thread has them, and what became of it.

## Propose

At most three, the most valuable first. None is a fine answer. For each:

- **The problem**, with the commits or files that show it. No evidence, no proposal.
- **The change**, in a few sentences, and what gets deleted.
- **What it makes easier**, for a feature likely to come.
- **Its size and risk**, and the first step that is useful alone.

Prefer removing to adding. Otter is one person's side project with about 20 users: don't propose
what only a bigger team or audience would need. Say when a rule in `AGENTS.md` or a doc is out of
date, and give the wording that would replace it.

End by asking which, if any, to build.
