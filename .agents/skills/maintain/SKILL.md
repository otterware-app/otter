---
name: maintain
description: Otter's weekly maintenance run - find the one thing most worth fixing (a real error, an untested risky path, unchecked data or a half-Effect flow, or a hotspot) and open at most one small pull request for it. Use for the scheduled maintenance run, or when asked to do maintenance or look after the codebase's health.
---

# Maintain Otter

One run, one thing, at most one small pull request. A run that finds nothing worth doing says so
and stops: that's a good result. Work alone, without subagents, and never merge.

About 20 people use Otter, so quiet error reports don't mean it works. One person's error counts,
and a bug is better found here than by them.

## Before choosing

1. Work from the latest `origin/main`, in a worktree of your own, on a branch named
   `maintain/<what>`. Never touch the main checkout or its changes.
2. See what earlier runs did:
   `gh pr list --state all --search "head:maintain/" --limit 20 --json number,title,state,headRefName,files,createdAt`.
   If one is still open, stop and say it's waiting. Don't redo what one closed unmerged tried.
3. Leave alone any file another open pull request changes (`gh pr list --json number,title,files`).

## Choose: the first of these that has something

1. **A real error.** Unresolved Sentry issues new or back since the last run, in the
   [projects](../../../docs/error-reports.md) of the apps. One event is enough. Skip what isn't
   Otter's fault (the network, a provider's outage). Reproduce it in a test that fails, then fix the
   cause. The pull request says `Fixes <SHORT-ID>`. If you can't reach Sentry, say so in the report
   and go on.
2. **A risky path without a good test.** Sending, drafts, sync, sign-in or Accounting's ledger. Pick
   one behavior whose failure loses or repeats someone's mail, work or money. Break the code on
   purpose: if no test fails, write the one that does, then restore the code. A bug it uncovers is
   the pull request.
3. **Outside data nobody checks, or a flow half in Effect.** See
   [Effect and types](../../../docs/architecture.md#effect-and-types). Take one boundary where a
   provider's or gateway's answer is cast rather than read by a schema, or one backend flow that
   leaves Effect midway or hides a failure its caller should tell apart. Start where a mistake costs
   the most: sending, sync, sign-in. Convert the whole flow or none of it, and show what the types
   or the schema now catch. Alternate with hotspots: if the last run did this, look there first.
4. **A hotspot.** `pnpm hotspots` ranks files by branches times recent changes. Go through the top
   five, skipping any a run handled in the last month. Read the recent commits to learn why each
   keeps changing. Unrelated features meeting in one file is worth fixing; one feature under way
   usually isn't. Name one specific problem, like "every new mail action edits three places here",
   and fix that. The score isn't the goal: splitting a file lowers it and may help nothing. What
   helps is the next feature touching fewer files.
   A clone `pnpm health` lists, or code kept only for what came before, counts here too.

## Change it

- Keep it small enough to review in ten minutes. If it needs more, report it instead.
- Never split a file or function to make it shorter. A long file that reads top to bottom is fine.
  Extract only what has a name of its own and is easier to understand apart, and leave no shims,
  re-exports or single-use wrappers behind. If a reader must open more files to follow the same
  thing, it got worse. Merging scattered pieces back together is a good change too.
- Cleanup changes no behavior. When its tests are thin, add them first, passing on the old code.
- Never raise a limit in `vite.config.ts`, `.jscpd.json` or `scripts/health.test.ts`, ignore more in
  `knip.jsonc`, or weaken a test. When the work leaves room under a limit, lower it.
- A problem seen before becomes a lint rule or an architecture test, so it can't return.
- Changes to sign-in, a server's data or a ledger migration are reported, not made.

## Hand it over

Run the checks in `AGENTS.md` (Verifying), then open the pull request with the `pr` skill. Its Why
says what you found and how you know: the Sentry issue, the break no test caught, or the commits
behind the hotspot.

End with a few plain lines: what you chose and why, the pull request, and anything seen but left
alone. Error reports and mail are private and the repository is public: no names, addresses or
content from them in a pull request, commit or test.
