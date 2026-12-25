# ADR-053: Dual-Registry Package Publishing (nuget.org plus GitHub Packages)

## Status
Accepted (2026-07-25). Amended (2026-07-25) to put the pre-decision Context statements in the past tense, to
record the `MMCA.` ID prefix reservation as then-pending, to scope the "documented install path" claim to what
is actually updated, and to split the packaging metadata between `Directory.Build.props` and the per-package
csproj files. Amended (2026-07-28): that reservation has been granted, so the Decision now records it as done
rather than pending. See also [ADR-101](101-common-metapackage.md) (2026-08-29, v1.170.0): the `MMCA.Common`
metapackage joins the set published to both registries from the same tag, with no workflow change; it shortens
the install line this record made credential-free from six references to one. Revised (2026-08-31): the
per-package counts this record used to spell out are replaced by a pointer to `MMCA.Common/FACTS.md`
(generated and CI-gated, so it cannot drift), and the fork behavior is corrected to what `release.yml`
actually does. Revised (2026-09-01): the two build comments this record used to quote no longer carry a
package count of their own (`release.yml`, `Directory.Build.props`), so that note is dropped and
`MMCA.Common/FACTS.md` is the single place the published set is enumerated. Revised (2026-09-19):
`release.yml` has since gained a deployment-environment gate, a merged-main ancestry assertion and a
locked-mode restore, and the Trade-offs section now enumerates the added gates. Revised (2026-10-07): the
Decision names the SHA-pinned `NuGet/login` action, and the Trade-offs record that the two publishing jobs run
independently, so a release can land half-published. Revised 2026-10-26: newly added packages extended the
FACTS list and the solution file. Revised 2026-11-23: `release.yml` now gates in two pack jobs that both
publish jobs need, so a gate failure blocks every push, while any publish-job failure or a withheld approval
can still leave a release half-published; the MAUI pack job now restores `--locked-mode` and runs the
vulnerability audit. Revised 2026-12-06: the analyzers-off note is scoped to the ubuntu pack job (the MAUI
build runs analyzers on the tag), the Trade-offs add the tag-format, CHANGELOG, MAUI workload-pin and two-SBOM
gates and drop the stale audit remark, and the Helpdesk exchange is recorded as SHA-pinned and owner-guarded.
Revised 2026-12-18: the GitHub Packages mirror note no longer claims prerelease restores (`release.yml`
refuses a prerelease tag).

## Context
The `MMCA.Common.*` packages have shipped to GitHub Packages since the first release (the package
list and its count are generated and CI-gated in `MMCA.Common/FACTS.md`, so this record links
to them rather than restating them). That was the right default while the framework had exactly one consumer group (this account's own
repositories), which already authenticate to GitHub for other reasons.

It stopped being right the moment the framework was documented publicly. GitHub Packages' **NuGet**
registry requires a personal access token with `read:packages` for a restore, **even when the
package and its repository are public**: only the Container registry supports anonymous pulls. The
practical consequences:

- The `dotnet add package MMCA.Common.API` line printed in the README, in the getting-started guide,
  and in a two-dozen-article series failed for every reader who ran it. They got a 401, not a
  package.
- A reader who wants to try the framework must first create a GitHub PAT and hand-write a
  `nuget.config` with credentials. That is a larger ask than the framework itself, and it happens
  before they have seen any value.
- The packages were invisible to discovery. A nuget.org search API query for `MMCA.Common` returned
  `totalHits: 0`, so the primary place .NET developers look for libraries had never heard of them.
- There is no download signal. Package downloads are the only honest adoption metric available for a
  library, and GitHub Packages does not surface one publicly.

Consumers inside this workspace (MMCA.ADC, MMCA.Store, MMCA.Helpdesk) are unaffected by any of this:
they already restore successfully, and their `local.props` source mode bypasses packages entirely.
So this is purely about people outside the account.

## Decision
Every release publishes to **both** registries, from the same tag, in the same workflow run (two
pack jobs that gate, then two publish jobs that push, see Trade-offs).

- `release.yml` keeps its `dotnet nuget push` to `https://nuget.pkg.github.com/ivanball/index.json`
  (`release.yml`), and adds a second push to `https://api.nuget.org/v3/index.json`
  with `--skip-duplicate` (`release.yml`). The workflow runs in two stages
  (`release.yml`): a `pack` job (ubuntu, `release.yml`) and a `pack-maui` job
  (windows, `release.yml`) hold `contents: read` only (`release.yml`)
  and run every step that runs repository or package code (`release.yml`), then hand the
  packed files as an artifact to `publish` (`release.yml`) and `publish-maui`
  (`release.yml`). Both publish jobs run on ubuntu (`release.yml`), check out and
  build nothing, and only download, attest and push.
  Both publish jobs push to both registries, so when both succeed (see Trade-offs) the lockstep
  release stays whole across every published id: the packable projects in `MMCA.Common.slnx`
  (`MMCA.Common.slnx`) pack in the ubuntu job, and `MMCA.Common.UI.Maui` packs in the windows
  job (ADR-042 splits the MAUI package into its own job) and is pushed from ubuntu by
  `publish-maui` (`release.yml`). `MMCA.Common/FACTS.md` is the source of truth for
  that set, and the workflow comment that introduces the MAUI pack job points at it rather than
  restating a count (`release.yml`). A `github-release` job (`release.yml`) needs
  both publish jobs, so the GitHub release is created only after every push succeeded.
- **Authentication to nuget.org is trusted publishing, not a stored API key.** Each publishing job
  requests a GitHub OIDC token (`permissions: id-token: write`) and exchanges it through
  `NuGet/login`, pinned by commit SHA with a `# v1` comment (`release.yml`), for an API
  key valid for one hour, immediately before the push. No long-lived credential exists in the
  repository. nuget.org itself now marks API keys "Not recommended" and
  redirects its own API-keys page to trusted publishing.
- The exchange is authorized by a **policy on nuget.org pinned to the permanent GitHub ids** of the
  owner (`ivanball`, #9340301), the repository (`MMCA.Common`, #1190658420), and **this workflow
  file**. Those ids are what defeat a resurrection attack: deleting the repo and recreating it under
  the same name produces different ids, and the policy stops matching.
- **One policy covers both jobs**, because it keys on the workflow file rather than the job. Each
  job still needs its own `id-token: write` permission and its own exchange: a short-lived key is
  single-use and cannot cross a job boundary.
- The nuget.org steps are guarded by `github.repository_owner == 'ivanball'` (`release.yml`), so a fork skips the trusted-publishing exchange it can never satisfy
  instead of failing on it. The guard covers the nuget.org steps only. The GitHub Packages push
  target is hardcoded to the `ivanball` namespace (`release.yml`), which a fork's own
  `GITHUB_TOKEN` has no write scope for, so a fork's run reaches that push and fails there. Releasing
  from a fork is therefore not a path this workflow supports on either registry.
- **The `MMCA.` ID prefix reservation has been granted** (2026-07-28), so the ids are protected from
  being taken by anyone else: every published `MMCA.Common.*` id reports `verified: true` in the
  nuget.org search index, where it reported `verified: false` while the request was pending.
  Reservation is a manual account-level action (see Trade-offs), which is why it could never be
  closed out from this repository. API keys remain available for a manual push from a command line,
  which trusted publishing does not cover, but no automated path uses one.
- **nuget.org is the documented install path.** The README already installs with a plain
  `dotnet add package` and carries the nuget.org badges, and the getting-started guide is moved onto
  the same path in this change. GitHub Packages is retained as a mirror, not deprecated: it is where
  internal-consumer restores keep working with no change (MMCA.ADC and MMCA.Store map `MMCA.*` to
  it in their `nuget.config`).
- Package listing metadata is treated as part of the deliverable, not an afterthought:
  `PackageProjectUrl`, `PackageIcon`, and `PackageTags` are set once in `Directory.Build.props`,
  which also packs the icon and sets `PackageReadmeFile`. Each package's `Description` and its
  `README.md` pack item stay in the individual csproj, so every package carries its own one-line
  pitch above the shared repository README, and the listing page is the funnel.
- **No backfill.** nuget.org starts at the first release published after this decision. Older
  versions remain available on GitHub Packages only.

## Rationale
- **The install line has to be true.** Documentation that cannot be followed is worse than no
  documentation, because the reader concludes the project is broken rather than that the registry is
  unusual. Every other adoption improvement is downstream of this one.
- **Publishing to both costs one workflow step.** There is no maintenance split: the nupkgs from
  each pack job's one pack step (`release.yml`) are the bytes its publish job
  sends to both feeds, so the registries receive identical content whenever both pushes succeed.
  Each publish job pushes to GitHub Packages (`release.yml`) before the nuget.org login
  and push (`release.yml`), so a failed nuget.org step leaves GitHub Packages
  ahead until the release is re-run.
- **A credential that cannot be stored cannot be leaked.** A stored key would also have carried a
  365-day maximum lifetime, and expiry is the failure mode a presence check cannot catch: the secret
  is still there, so the step still runs, and the release fails at the push. Trusted publishing
  removes the rotation obligation rather than scheduling it.
- **The owner guard beats a secret-presence guard.** It states the actual condition (this is the
  canonical repository) instead of inferring it from configuration, and it keeps the exchange from
  running anywhere the policy could not authorize it.
- **nuget.org is irreversible per version, so the conservative scope is right.** `--skip-duplicate`
  keeps a re-run idempotent, and starting clean avoids publishing a long tail of old versions that
  nobody asked for and that can never be deleted (only unlisted).
- **Reserving the ID prefix is cheap insurance.** Package ids on nuget.org are first-come; an
  unreserved `MMCA.` namespace is a supply-chain risk (ADR-038 covers provenance for the artifacts
  themselves).

## Trade-offs
- **A published version can never be withdrawn.** nuget.org allows unlisting, not deletion. A bad
  release is now permanent public history, which raises the stakes on the release gates. Inside
  `release.yml`, both publishing jobs declare `environment: release` (`release.yml`), so
  each waits on that environment's protection rules (a required reviewer and a `v*` deployment
  policy, stated in the `publish` comment at `release.yml`), which are configured in
  repository settings and are therefore not reviewable from this repository. Both pack jobs first
  refuse any tag that is not exactly `vMAJOR.MINOR.PATCH` (`release.yml`), and
  both refuse to continue unless the tagged commit is an
  ancestor of `origin/main` (`release.yml`), because a `v*` tag is the one ref
  pushed outside the branch-protection flow; both restore `--locked-mode` (`release.yml`), so an irreversible push cannot carry a transitive version nobody reviewed; both run
  the same fail-closed vulnerability audit action (`release.yml`); and both run
  the SBOM hard gate (`release.yml`). The ubuntu pack job also refuses a tag
  whose version has no non-empty `CHANGELOG.md` section (`release.yml`) and adds a test floor
  of `--minimum-expected-tests 22500` (`release.yml`); `pack-maui` runs no tests, and installs
  the MAUI workload at the version pinned in `MAUI_WORKLOAD_VERSION` (`release.yml`).
  Both publish jobs attest build provenance on the bytes they push (`release.yml`). The ubuntu pack build turns analyzers off (`release.yml`), so for the main set
  the analyzers and the remaining gates run on the merged pull request rather than on the tag; the
  MAUI build does not pass that switch (`release.yml`), so its analyzers do run on the tag. The
  ancestry assertion is what makes the PR-only checks cover the tagged tree: its comment names the
  FACTS drift gate, the Helpdesk consumer canary (`ci.yml`, `consumer-source-build`), the
  package-consumption canary (`ci.yml`, `package-consumption`), ui-e2e and the perf gate
  (`release.yml`), and lists the vulnerability audit among the checks the tag
  re-runs. The `github-release` job repeats the tag-format and CHANGELOG checks
  (`release.yml`) and refuses to create a release without exactly two SBOMs
  (`release.yml`), but it runs after the pushes, so those checks guard the GitHub release
  only, not the registries.
- **A gate failure blocks every push, but a push failure can still leave a release
  half-published.** `publish` and `publish-maui` both declare `needs: [pack, pack-maui]`
  (`release.yml`), so no registry receives any package of the lockstep set until every
  gate in both pack jobs has passed. The two publish jobs do not need each other, so they run in
  parallel after both pack jobs, and each waits on its own `release` approval (`release.yml`): a push failure in one, or one approval withheld, does not stop the other's pushes. The
  lockstep release is whole only when both publish jobs succeed, which is also the condition for the
  `github-release` job (`release.yml`).
- **Two registries can report different availability.** nuget.org indexing lags a push by minutes,
  so immediately after a release the two feeds disagree briefly. Consumers pinned to exact versions
  are unaffected; anyone restoring the newest version within that window may not see it yet.
- **Public download counts cut both ways.** A visible number that stays near zero is a discouraging
  signal. Accepted deliberately: an honest adoption metric is worth more than no metric, and it is
  the input to the whole distribution effort.
- **The workflow file name is now load-bearing.** The trusted-publishing policy names
  `release.yml`, so renaming or splitting that file silently breaks publishing until the policy is
  edited on nuget.org. That is the price of binding the credential to a specific workflow, and it is
  the same property that makes the credential safe.
- **Publishing configuration now lives in two places**, the workflow and an account-level policy
  that no reviewer can see in a pull request. A stored secret had the same split; this trades an
  invisible secret for an invisible policy, and gains a policy that cannot be exfiltrated.
- **The policy is scoped to an owner, not to a package glob.** It authorizes publishing for every
  package owned by `ivanball`, which is broader than a glob-limited key would have been. Acceptable
  because the counterweight is far tighter: this policy's exchange only happens from one
  repository's one workflow file. It is not the account's only exchange: MMCA.Helpdesk's
  `release-templates.yml` runs a second one as `ivanball` to publish `MMCA.Templates`,
  through the same SHA-pinned `NuGet/login` (`release-templates.yml`), in a job guarded on the
  tag and the `ivanball` owner (`release-templates.yml`) that waits on its own `release`
  environment (`release-templates.yml`). If its policy is owner-scoped too,
  it can also authorize pushes of the `MMCA.Common.*` ids; the policies themselves live on nuget.org
  and are not determinable from source.
- **Prefix reservation is a manual, account-level action** that cannot be expressed in this
  repository, so that half of the decision is not enforceable by code review.

## Revision (2026-10-01)
No decision changed; the record is re-pinned to `release.yml` as of MMCA.Common v1.216.0 and two
statements are corrected. Re-pinned: the GitHub Packages pushes (`release.yml`), the
nuget.org pushes, the owner guards, the MAUI job
comment, the environment declarations, the ancestry assertions, the locked-mode restore, the SBOM gates,
`MMCA.Common.slnx`, `MMCA.Common/FACTS.md`, and the CI jobs (`ci.yml`).
Corrected: the gate list is no longer "six, four inside `release.yml`", because the ubuntu job also
runs a fail-closed vulnerability audit (`release.yml`) and a test floor, and the
locked-mode restore and the audit cover the ubuntu job only (the MAUI build restores implicitly, `release.yml`), so the ADR-038 cross-reference no longer claims all three run before either
push. The owner-scope trade-off now notes the second trusted-publishing exchange in MMCA.Helpdesk
(`release-templates.yml`).

## Revision (2026-10-07)
Re-verified against current source. The decision is unchanged: both jobs still push to GitHub Packages and to
nuget.org with `--skip-duplicate`, behind owner guards that cover only the nuget.org login and push steps.
Three statements of detail changed.

1. The Decision now names the trusted-publishing action as Common actually uses it: `NuGet/login`
   pinned by commit SHA with a `# v1` comment (`release.yml`), which matches the
   Trade-offs contrast with MMCA.Helpdesk's unpinned `NuGet/login@v1`
   (`release-templates.yml`).
2. The Trade-offs gain the job-independence entry: `publish` (`release.yml`) and `publish-maui`
   (`release.yml`) declare no `needs:`, so a failure in one job does not stop the other's
   pushes and the lockstep release stays whole only when both succeed (`release.yml`).
3. The code references in this ADR were re-checked against the source.
4. The Rationale no longer says one pack step feeds both registries: each job has its own pack step
   (`release.yml`) and pushes to GitHub Packages before the guarded
   nuget.org login and push, so a failed nuget.org step leaves the two
   registries with different content until the release is re-run.

## Revision (2026-10-21)
Re-verified against current source. The decision is unchanged: both jobs still push to GitHub Packages and
then, behind the owner guard, log in through the SHA-pinned `NuGet/login` and push to nuget.org with
`--skip-duplicate`; the MAUI job still has no restore step of its own and its build carries no
`--locked-mode`.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source (MMCA.Common v1.261.0). The decision is unchanged: both jobs still push to
GitHub Packages and then, behind the owner guard, log in through the SHA-pinned `NuGet/login` and push to
nuget.org with `--skip-duplicate`. The published-package list in FACTS and the packable projects in the
solution file each grew with newly added packages (among them `MMCA.Common.Aws` and `MMCA.Common.Gcp`).

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision is unchanged: both jobs still push to GitHub Packages and
then, behind the owner guard, log in through the SHA-pinned `NuGet/login` and push to nuget.org with
`--skip-duplicate`, and the ancestry comment (`release.yml`) still names the Helpdesk consumer canary and the
package-consumption canary.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The decision is unchanged: every release still pushes to GitHub
Packages and then, behind the owner guard, logs in through the SHA-pinned `NuGet/login` and pushes
to nuget.org with `--skip-duplicate`, the trusted-publishing policy is still bound to the
`release.yml` file name (`release.yml`), and `release.yml` still has no backfill path. What moved is the
workflow structure: `release.yml` now splits each package set into a gating pack job and a pushing
publish job, which changes the job-independence trade-off and the MAUI gates.

1. The Decision now records the two stages (`release.yml`): `pack` (ubuntu, `release.yml`) and `pack-maui` (windows, `release.yml`) hold `contents: read` only
   (`release.yml`) and run every step that runs repository or package code
   (`release.yml`, with analyzers off); `publish`
   (`release.yml`) and `publish-maui` (`release.yml`) both run on ubuntu
   (`release.yml`), check out nothing, and download, attest and push. So
   `MMCA.Common.UI.Maui` packs on windows but is pushed from ubuntu (`release.yml`).
2. The Decision adds the `github-release` job (`release.yml`), which needs both publish
   jobs.
3. The Trade-offs entry on job independence is rewritten: both publish jobs declare
   `needs: [pack, pack-maui]` (`release.yml`), so a gate failure in either pack job
   blocks every registry push. The residual risk is narrower: the publish jobs still do not need
   each other and each waits on its own `release` approval (`release.yml`), so any
   publish-job failure (download, attestation, login, push, cancellation or the 10-minute timeout, `release.yml`) or a withheld approval can still leave a release half-published. The MAUI timeout
   comment no longer names that outcome: `timeout-minutes: 40` now sits on `pack-maui`
   (`release.yml`) and its comment (`release.yml`) cites workload-install variance.
4. The MAUI gates changed: `pack-maui` now restores `--locked-mode` (`release.yml`), runs
   the same vulnerability audit action (`release.yml`) and builds `--no-restore`
   (`release.yml`). Only the test floor stays ubuntu-only, now
   `--minimum-expected-tests 22500` (`release.yml`). The ADR-038 note in Related is corrected to
   match.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision is unchanged: every release still gates in two pack jobs that
both publish jobs need, then pushes to GitHub Packages and, behind the owner guard, logs in through the
SHA-pinned `NuGet/login` and pushes to nuget.org with `--skip-duplicate`. `release.yml` grew a tag-format
gate, a CHANGELOG gate and a MAUI workload pin, and three statements of detail changed.

1. The analyzers-off statement is scoped to the ubuntu pack build (`release.yml`). The
   `pack-maui` build passes no `RunAnalyzers=false` (`release.yml`), so the MAUI package's
   analyzers run on the tag as well as on the pull request.
2. The Trade-offs gate list adds the gates the file now carries: the tag-format check in both pack
   jobs (`release.yml`), the CHANGELOG section check in the ubuntu pack job
   (`release.yml`), the MAUI workload version pin (`release.yml`, used), and
   the `github-release` job's repeat of the tag and CHANGELOG checks plus its two-SBOM check
   (`release.yml`), which run after the pushes. The remark that
   the ancestry comment still lists the vulnerability audit among the PR-only checks is dropped:
   that comment now lists the audit among what the tag re-runs (`release.yml`).
3. The Helpdesk exchange is no longer an unpinned contrast: `release-templates.yml` uses the
   same SHA-pinned `NuGet/login` as `release.yml`, and the job carries a tag-and-owner guard
   (`release-templates.yml`) and a `release` environment (`release-templates.yml`).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision is unchanged, and the `release.yml` ancestry comment still
names both CI canaries (`release.yml`). The trusted-publishing policy details and the prefix reservation live
on nuget.org and are not re-verified from source.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision is unchanged: every release still gates in two pack jobs that
both publish jobs need, then pushes to GitHub Packages and, behind the owner guard, logs in through the
SHA-pinned `NuGet/login` and pushes to nuget.org with `--skip-duplicate`. What changed is one statement of
detail. The trusted-publishing policy details and the prefix reservation live on nuget.org and are not
re-verified from source.

1. The Decision no longer says GitHub Packages serves prerelease restores: both pack jobs refuse any
   tag that is not exactly `vMAJOR.MINOR.PATCH` (`release.yml`), so the workflow publishes
   no prerelease to either registry. The internal-consumer half holds: MMCA.ADC
   (`nuget.config`) and MMCA.Store (`nuget.config`) map `MMCA.*` to GitHub Packages.
2. The code references in this ADR were re-checked against the source.

## Related
ADR-016 (lockstep versioning: every package ships at one version, so both registries receive the
same set of ids per release, enumerated in `MMCA.Common/FACTS.md`),
ADR-038 (supply-chain provenance: the locked-mode restore, the vulnerability audit and the SBOM hard
gate run in both pack jobs, which both publish jobs need, so all three run before any push; keyless
publishing extends that posture to the credential itself),
ADR-042 (the MAUI package's separate windows pack job, whose package the ubuntu `publish-maui` job
pushes to both registries to keep the release whole).
