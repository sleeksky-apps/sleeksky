# sleeksky-packages

The developer tools on npm (`@sleeksky/cli`, `@sleeksky/create-app`, `@sleeksky/sky`, `sleeksky`).

## Releases

The release rules are in the `sleeksky` skill ([reference/releases.md](https://github.com/sleeksky-apps/plugins/blob/main/skills/sleeksky/reference/releases.md); enforced by `sky-controller/src/release-channels.ts`). `@sleeksky/cli` carries them: `publish` goes to dev and checks destructive migrations need a MAJOR version; `promote` moves a release forward. Keep its help text and README in step with the skill.

## `@sleeksky/sky` mirrors the controller

The stand-in in `packages/sky` answers the same calls as the platform's controller (`sky-controller/src/sky-api.ts` and its calls into apps), so apps run and test the same way without the platform. A change to that interface lands in both, in the same piece of work: the stand-in's behaviour, `.d.ts` types, README and local console. Then publish `@sleeksky/sky` and update the skill's `reference/runtime.md` if the contract changed.

## Publishing

Raising a package's `version` and pushing to `main` publishes it to npm (`.github/workflows/publish.yml`, details in
`README.md`); tests run on every push and pull request. So raise a version only when the change is ready to ship,
and raise it in the same commit as the change. A controller change that needs a new stand-in: publish
`@sleeksky/sky` first, then deploy the controller, then raise the dependency in the apps that need it.
