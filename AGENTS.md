# sleeksky-packages

The developer tools on npm (`@sleeksky/cli`, `@sleeksky/create-app`, `@sleeksky/sky`, `sleeksky`).

## Releases

Plan: `claude-artifacts/PLAN-release-channels.md` (in `play/sleeksky`). Rules in code: `sky-controller/src/release-channels.ts`.

- **Channels.** Every publish goes to **dev**. A release is promoted, never rebuilt: dev → stg → ga (`npx @sleeksky/cli promote <version> --to stg|ga`, or Promote on admin.sleeksky.com › Packages › Releases). Dev accounts get every release at once, stg accounts (customers' Early access) get stg releases at once, everyone gets GA releases in batches (5%, 25%, all). Promote only when the user asks, GA above all.
- **Rule 1, never downgrade.** An app never moves to a lower version, even when its account moves to a channel behind it.
- **Rule 2, forward only.** A channel only moves to a newer version, and a release reaches ga through stg (operators can send a hotfix from dev straight to ga).
- **Rule 3, migrations are cumulative.** Every release carries the full migration history; skipped versions' migrations still run, in order. Never ship migrations as a diff from the last release.
- **Rule 4, roll forward.** Data is never rolled back. Apps can be pinned back only to versions with the same `MAJOR.MINOR` (same schema); anything else is fixed with a new release.
- **Versions say what a release does to data** (`MAJOR.MINOR.PATCH` in `sleeksky.json`): raise **PATCH** for code only, **MINOR** for migrations that only add (tables, columns, indexes), **MAJOR** for destructive ones (drop, rename, rewrite data; needs `--data-note`). The platform refuses a bump that doesn't match the new migrations.
- **Release notes** for a GA release cover everything since the previous GA release; write them when promoting to GA.

`@sleeksky/cli` carries these: `publish` goes to dev and checks destructive migrations need a MAJOR version; `promote` moves a release forward. Keep its help text and README in step with the rules.

## Claude's memory

Claude Code keeps this repo's memory in `.claude/memory/` (set by `autoMemoryDirectory` in `.claude/settings.local.json`). Both are ignored by git, so memory stays on this machine. Rules everyone should follow belong in this file, not in memory.
