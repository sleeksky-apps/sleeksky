# sleeksky-packages

The developer tools on npm (`@sleeksky/cli`, `@sleeksky/create-app`, `@sleeksky/sky`, `sleeksky`).

## Releases

The release rules are in the `sleeksky` skill ([reference/releases.md](https://github.com/sleeksky-apps/plugins/blob/main/skills/sleeksky/reference/releases.md); enforced by `sky-controller/src/release-channels.ts`). `@sleeksky/cli` carries them: `publish` goes to dev and checks destructive migrations need a MAJOR version; `promote` moves a release forward. Keep its help text and README in step with the skill.
