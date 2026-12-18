# ADR-053: Dual-Registry Package Publishing (nuget.org plus GitHub Packages)

## Status
Accepted (2026-07-25). Amended (2026-07-25) to put the pre-decision Context statements in the past
tense, to record the `MMCA.` ID prefix reservation as then-pending, to scope the
"documented install path" claim to what is actually updated, and to split the packaging metadata
between `Directory.Build.props` and the per-package csproj files. Amended (2026-07-28): that
reservation has been granted, so the Decision now records it as done rather than pending. See also
[ADR-101](101-common-metapackage.md) (2026-08-29, v1.170.0): the `MMCA.Common` metapackage joins the
set published to both registries from the same tag, with no workflow change; it shortens the install
line this record made credential-free from six references to one. Revised (2026-08-31): the
per-package counts this record used to spell out are replaced by a pointer to
`MMCA.Common/FACTS.md:19-43` (generated and CI-gated, so it cannot drift), and the fork behavior is
corrected to what `release.yml` actually does. Revised (2026-09-01): the two build comments this
record used to quote no longer carry a package count of their own (`release.yml:140-143`,
`Directory.Build.props:68`), so that note is dropped and `MMCA.Common/FACTS.md:19-43` is the single
place the published set is enumerated; the `release.yml` line anchors are re-pinned to the current
file. Revised (2026-09-19): `release.yml` has since gained a deployment-environment gate, a
merged-main ancestry assertion and a locked-mode restore, and the Trade-offs section now enumerates
the added gates. Revised (2026-10-01): every `release.yml` line number quoted below is re-pinned to
the current file (see Revision below). Revised (2026-10-07): anchors re-pinned to the current
`release.yml` and `ci.yml`, the Decision names the SHA-pinned `NuGet/login` action, and the Trade-offs record
that the two publishing jobs run independently, so a release can land half-published. Revised
2026-10-21: anchors refreshed after the MAUI job's timeout comment grew by two lines, shifting
every later `publish-maui` anchor in `release.yml` by +2. Revised 2026-10-26: anchors refreshed
after the `ci.yml` canaries moved back to `:475-476` and `:693-694` and newly added packages
extended the FACTS list and the solution file. Revised 2026-10-28: anchors refreshed after the
`ci.yml` canaries moved to `:507-508` and `:725-726` in the 2026-10-26 `ci.yml` change. Revised
2026-11-23: `release.yml` now gates in two pack jobs that both publish jobs need, so a gate failure
blocks every push, while any publish-job failure or a withheld approval can still leave a release
half-published; the MAUI pack job now restores `--locked-mode` and runs the vulnerability audit.
Revised 2026-12-06: the analyzers-off note is scoped to the ubuntu pack job (the MAUI build runs
analyzers on the tag), the Trade-offs add the tag-format, CHANGELOG, MAUI workload-pin and two-SBOM
gates and drop the stale audit remark, the Helpdesk exchange is recorded as SHA-pinned and
owner-guarded, and every `release.yml` anchor is re-pinned. Revised 2026-12-08: anchors refreshed
after the `ci.yml` canaries moved to `:717` and `:958`. Revised 2026-12-18: the GitHub Packages
mirror note no longer claims prerelease restores (`release.yml` refuses a prerelease tag), and the
`release.yml` anchors are refreshed after the exact-SDK pin in the publish jobs (v1.343.0).

## Context
The `MMCA.Common.*` packages have shipped to GitHub Packages since the first release (the package
list and its count are generated and CI-gated in `MMCA.Common/FACTS.md:20-52`, so this record links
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
  (`release.yml:237`, `:498`), and adds a second push to `https://api.nuget.org/v3/index.json`
  with `--skip-duplicate` (`release.yml:259`, `:515`). The workflow runs in two stages
  (`release.yml:13-22`): a `pack` job (ubuntu, `release.yml:24-25`) and a `pack-maui` job
  (windows, `release.yml:329-330`) hold `contents: read` only (`release.yml:30-31`, `:335-336`)
  and run every step that runs repository or package code (`release.yml:13-15`), then hand the
  packed files as an artifact to `publish` (`release.yml:185`) and `publish-maui`
  (`release.yml:450`). Both publish jobs run on ubuntu (`release.yml:187`, `:452`), check out and
  build nothing, and only download, attest and push.
  Both publish jobs push to both registries, so when both succeed (see Trade-offs) the lockstep
  release stays whole across every published id: the packable projects in `MMCA.Common.slnx`
  (`MMCA.Common.slnx:12-52`) pack in the ubuntu job, and `MMCA.Common.UI.Maui` packs in the windows
  job (ADR-042 splits the MAUI package into its own job) and is pushed from ubuntu by
  `publish-maui` (`release.yml:448-452`). `MMCA.Common/FACTS.md:20-52` is the source of truth for
  that set, and the workflow comment that introduces the MAUI pack job points at it rather than
  restating a count (`release.yml:325-328`). A `github-release` job (`release.yml:268-269`) needs
  both publish jobs, so the GitHub release is created only after every push succeeded.
- **Authentication to nuget.org is trusted publishing, not a stored API key.** Each publishing job
  requests a GitHub OIDC token (`permissions: id-token: write`) and exchanges it through
  `NuGet/login`, pinned by commit SHA with a `# v1` comment (`release.yml:250`, `:506`), for an API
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
- The nuget.org steps are guarded by `github.repository_owner == 'ivanball'` (`release.yml:249`,
  `:256`, `:505`, `:512`), so a fork skips the trusted-publishing exchange it can never satisfy
  instead of failing on it. The guard covers the nuget.org steps only. The GitHub Packages push
  target is hardcoded to the `ivanball` namespace (`release.yml:237`, `:498`), which a fork's own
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
  each pack job's one pack step (`release.yml:152-155`, `:418-421`) are the bytes its publish job
  sends to both feeds, so the registries receive identical content whenever both pushes succeed.
  Each publish job pushes to GitHub Packages (`release.yml:237`, `:498`) before the nuget.org login
  and push (`release.yml:248-259`, `:504-515`), so a failed nuget.org step leaves GitHub Packages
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
  `release.yml`, both publishing jobs declare `environment: release` (`release.yml:193`, `:457`), so
  each waits on that environment's protection rules (a required reviewer and a `v*` deployment
  policy, stated in the `publish` comment at `release.yml:190-192`), which are configured in
  repository settings and are therefore not reviewable from this repository. Both pack jobs first
  refuse any tag that is not exactly `vMAJOR.MINOR.PATCH` (`release.yml:37-47`, `:339-350`), and
  both refuse to continue unless the tagged commit is an
  ancestor of `origin/main` (`release.yml:62-70`, `:365-374`), because a `v*` tag is the one ref
  pushed outside the branch-protection flow; both restore `--locked-mode` (`release.yml:117`,
  `:401`), so an irreversible push cannot carry a transitive version nobody reviewed; both run
  the same fail-closed vulnerability audit action (`release.yml:131-136`, `:405-410`); and both run
  the SBOM hard gate (`release.yml:161-167`, `:423-431`). The ubuntu pack job also refuses a tag
  whose version has no non-empty `CHANGELOG.md` section (`release.yml:78-93`) and adds a test floor
  of `--minimum-expected-tests 22500` (`release.yml:150`); `pack-maui` runs no tests, and installs
  the MAUI workload at the version pinned in `MAUI_WORKLOAD_VERSION` (`release.yml:9-11`, `:394`).
  Both publish jobs attest build provenance on the bytes they push (`release.yml:217-222`,
  `:479-484`). The ubuntu pack build turns analyzers off (`release.yml:125`), so for the main set
  the analyzers and the remaining gates run on the merged pull request rather than on the tag; the
  MAUI build does not pass that switch (`release.yml:416`), so its analyzers do run on the tag. The
  ancestry assertion is what makes the PR-only checks cover the tagged tree: its comment names the
  FACTS drift gate, the Helpdesk consumer canary (`ci.yml:717`, `consumer-source-build`), the
  package-consumption canary (`ci.yml:958`, `package-consumption`), ui-e2e and the perf gate
  (`release.yml:54-61`, `:357-364`), and lists the vulnerability audit among the checks the tag
  re-runs. The `github-release` job repeats the tag-format and CHANGELOG checks
  (`release.yml:297-300`, `:306-316`) and refuses to create a release without exactly two SBOMs
  (`release.yml:317-322`), but it runs after the pushes, so those checks guard the GitHub release
  only, not the registries.
- **A gate failure blocks every push, but a push failure can still leave a release
  half-published.** `publish` and `publish-maui` both declare `needs: [pack, pack-maui]`
  (`release.yml:186`, `:451`), so no registry receives any package of the lockstep set until every
  gate in both pack jobs has passed. The two publish jobs do not need each other, so they run in
  parallel after both pack jobs, and each waits on its own `release` approval (`release.yml:193`,
  `:457`): a push failure in one, or one approval withheld, does not stop the other's pushes. The
  lockstep release is whole only when both publish jobs succeed, which is also the condition for the
  `github-release` job (`release.yml:268-269`).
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
  `release-templates.yml:153-162` runs a second one as `ivanball` to publish `MMCA.Templates`,
  through the same SHA-pinned `NuGet/login` (`release-templates.yml:154`), in a job guarded on the
  tag and the `ivanball` owner (`release-templates.yml:126`) that waits on its own `release`
  environment (`release-templates.yml:133`). If its policy is owner-scoped too,
  it can also authorize pushes of the `MMCA.Common.*` ids; the policies themselves live on nuget.org
  and are not determinable from source.
- **Prefix reservation is a manual, account-level action** that cannot be expressed in this
  repository, so that half of the decision is not enforceable by code review.

## Revision (2026-10-01)
No decision changed; the record is re-pinned to `release.yml` as of MMCA.Common v1.216.0 and two
statements are corrected. Re-pinned: the GitHub Packages pushes (`release.yml:118`, `:237`), the
nuget.org pushes (`:138`, `:253`), the owner guards (`:130`, `:137`, `:244`, `:251`), the MAUI job
comment (`:140-143`), the environment declarations (`:19`, `:152`), the ancestry assertions
(`:38-46`, `:171-180`), the locked-mode restore (`:66`), the SBOM gates (`:104-108`, `:217-224`),
`MMCA.Common.slnx:8-34`, `MMCA.Common/FACTS.md:19-43`, and the CI jobs (`ci.yml:475`, `:693`).
Corrected: the gate list is no longer "six, four inside `release.yml`", because the ubuntu job also
runs a fail-closed vulnerability audit (`release.yml:79-82`) and a test floor (`:84-87`), and the
locked-mode restore and the audit cover the ubuntu job only (the MAUI build restores implicitly,
`release.yml:203-204`), so the ADR-038 cross-reference no longer claims all three run before either
push. The owner-scope trade-off now notes the second trusted-publishing exchange in MMCA.Helpdesk
(`release-templates.yml:61-70`).

## Revision (2026-10-07)
Re-verified against current source. The decision is unchanged: both jobs still push to GitHub
Packages and to nuget.org with `--skip-duplicate`, behind owner guards that cover only the nuget.org
login and push steps. What moved is line numbers in two files: in `release.yml`, two lines added to the audit step
at `release.yml:83-84` shift every later anchor by +2; in `ci.yml`, the two CI canaries moved from
`ci.yml:475` and `:693` to `ci.yml:422-423` and `:640` (-53). Three statements of detail changed.

1. The Decision now names the trusted-publishing action as Common actually uses it: `NuGet/login`
   pinned by commit SHA with a `# v1` comment (`release.yml:133`, `:247`), which matches the
   Trade-offs contrast with MMCA.Helpdesk's unpinned `NuGet/login@v1`
   (`release-templates.yml:63`).
2. The Trade-offs gain the job-independence entry: `publish` (`release.yml:11`) and `publish-maui`
   (`release.yml:146`) declare no `needs:`, so a failure in one job does not stop the other's
   pushes and the lockstep release stays whole only when both succeed (`release.yml:148-150`).
3. Anchors re-verified against current source: the GitHub Packages pushes (`release.yml:120`,
   `:239`), the nuget.org pushes (`:140`, `:255`), the owner guards (`:132`, `:139`, `:246`,
   `:253`), the MAUI job comment (`:142-145`), the environment declarations (`:19`, `:154`), the
   ancestry assertions (`:38-46`, `:173-182`), the vulnerability audit (`:79-84`), the test floor
   (`:86-89`), the provenance attestations (`:97-100`, `:214-217`), the SBOM gates (`:106-110`,
   `:219-226`), the MAUI build (`:205-206`), and the CI jobs (`ci.yml:422-423`, `:640`). The
   locked-mode restore (`release.yml:66`) and the ancestry comment (`release.yml:31-35`) are
   unchanged.
4. The Rationale no longer says one pack step feeds both registries: each job has its own pack step
   (`release.yml:92`, `:209`) and pushes to GitHub Packages (`:120`, `:239`) before the guarded
   nuget.org login and push (`:131-140`, `:245-255`), so a failed nuget.org step leaves the two
   registries with different content until the release is re-run.

## Revision (2026-10-21)
Re-verified against current source. The decision is unchanged: both jobs still push to GitHub
Packages and then, behind the owner guard, log in through the SHA-pinned `NuGet/login` and push to
nuget.org with `--skip-duplicate`; the MAUI job still has no restore step of its own and its build
carries no `--locked-mode`. What moved is line numbers in the `publish-maui` job only: its timeout
comment now spans `release.yml:148-152` (the half-published wording is at `:151`), two lines longer,
so every later anchor in that job shifts by +2. Every `publish` job anchor holds.

1. Anchors re-verified against current source: the GitHub Packages pushes (`release.yml:120`,
   `:241`), the nuget.org pushes (`:140`, `:257`), the SHA-pinned `NuGet/login` lines (`:133`,
   `:249`), the owner guards (`:132`, `:139`, `:248`, `:255`), the nuget.org login and push pairs
   (`:131-140`, `:247-257`), the MAUI timeout comment (`:148-152`), the environment declarations
   (`:19`, `:156`), the ancestry assertions (`:38-46`, `:175-184`), the MAUI build (`:207-208`), the
   pack steps (`:92`, `:211`), the provenance attestations (`:97-100`, `:216-219`) and the SBOM gates
   (`:106-110`, `:221-228`). Unchanged: `publish` (`release.yml:11`), `publish-maui` (`:146`), the
   MAUI job comment (`:142-145`), the ancestry comment (`:31-35`), the locked-mode restore (`:66`),
   the vulnerability audit (`:79-84`) and the test floor (`:86-89`).

## Revision (2026-10-26)
Re-verified against current source (MMCA.Common v1.261.0). The decision is unchanged: both jobs
still push to GitHub Packages and then, behind the owner guard, log in through the SHA-pinned
`NuGet/login` and push to nuget.org with `--skip-duplicate`, and every `release.yml` anchor holds.
What moved is anchors outside `release.yml`: the two CI canaries in `ci.yml` are back at their
2026-10-01 lines, and the published-package list in FACTS and the packable projects in the solution
file each grew with newly added packages (among them `MMCA.Common.Aws` and `MMCA.Common.Gcp`).

1. Anchors re-verified against current source: the Helpdesk consumer canary
   (`.github/workflows/ci.yml:475-476`, `consumer-source-build`) and the package-consumption canary
   (`ci.yml:693-694`, `package-consumption`), where `ci.yml:422-423` is now a coverage-job step;
   the published set (`MMCA.Common/FACTS.md:19-47`, heading at `:19`, list at `:22-47` ending with
   the `MMCA.Common` metapackage); and the packable projects (`MMCA.Common.slnx:8-38`, from the
   metapackage at `:8` to `MMCA.Common.Testing.UI` at `:38`). Unchanged: `publish`
   (`release.yml:11`), `publish-maui` (`:146`), the environment declarations (`:19`, `:156`), the
   locked-mode restore (`:66`), the pack steps (`:92`, `:211`), the GitHub Packages pushes (`:120`,
   `:241`), the SHA-pinned `NuGet/login` lines (`:133`, `:249`), the nuget.org pushes (`:140`,
   `:257`) and the ancestry comment (`:31-35`).

## Revision (2026-10-28)
Re-verified against current source. The decision is unchanged: both jobs still push to GitHub
Packages and then, behind the owner guard, log in through the SHA-pinned `NuGet/login` and push to
nuget.org with `--skip-duplicate`, and the ancestry comment (`release.yml:31-35`) still names the
Helpdesk consumer canary and the package-consumption canary. What moved is the two CI canaries in
`ci.yml`, both 32 lines further down than the 2026-10-26 revision records; the anchors in that
revision are left as written.

1. Anchors re-verified against current source: the Helpdesk consumer canary
   (`.github/workflows/ci.yml:507-508`, `consumer-source-build`) and the package-consumption canary
   (`ci.yml:725-726`, `package-consumption`). The lines the 2026-10-26 revision cites are other
   steps now: `ci.yml:475-476` is the tail of the coverage summary step, `ci.yml:693-694` is the
   `sqlcmd` body of the migration-verify `query()` helper, and `ci.yml:422-423` is the hot-path
   benchmark step of the `performance-smoke` job (`ci.yml:395`), not a coverage-job step (the
   `coverage` job starts at `ci.yml:442`).

## Revision (2026-11-23)
Re-verified against current source. The decision is unchanged: every release still pushes to GitHub
Packages and then, behind the owner guard, logs in through the SHA-pinned `NuGet/login` and pushes
to nuget.org with `--skip-duplicate`, the trusted-publishing policy is still bound to the
`release.yml` file name (`release.yml:174-177`), and `release.yml` still has no backfill path. What moved is the
workflow structure: `release.yml` now splits each package set into a gating pack job and a pushing
publish job, which changes the job-independence trade-off and the MAUI gates.

1. The Decision now records the two stages (`release.yml:10-19`): `pack` (ubuntu,
   `release.yml:21-22`) and `pack-maui` (windows, `release.yml:235-236`) hold `contents: read` only
   (`release.yml:27-28`, `:241-242`) and run every step that runs repository or package code
   (`release.yml:10-12`, with analyzers off at `:85`); `publish`
   (`release.yml:132`) and `publish-maui` (`release.yml:341`) both run on ubuntu
   (`release.yml:134`, `:343`), check out nothing, and download, attest and push. So
   `MMCA.Common.UI.Maui` packs on windows but is pushed from ubuntu (`release.yml:339-343`).
2. The Decision adds the `github-release` job (`release.yml:196-197`), which needs both publish
   jobs.
3. The Trade-offs entry on job independence is rewritten: both publish jobs declare
   `needs: [pack, pack-maui]` (`release.yml:133`, `:342`), so a gate failure in either pack job
   blocks every registry push. The residual risk is narrower: the publish jobs still do not need
   each other and each waits on its own `release` approval (`release.yml:140`, `:348`), so any
   publish-job failure (download, attestation, login, push, cancellation or the 10-minute timeout,
   `release.yml:136`, `:345`) or a withheld approval can still leave a release half-published. The MAUI timeout
   comment no longer names that outcome: `timeout-minutes: 40` now sits on `pack-maui`
   (`release.yml:240`) and its comment (`release.yml:237-239`) cites workload-install variance.
4. The MAUI gates changed: `pack-maui` now restores `--locked-mode` (`release.yml:297-298`), runs
   the same vulnerability audit action (`release.yml:302-307`) and builds `--no-restore`
   (`release.yml:309-310`). Only the test floor stays ubuntu-only, now
   `--minimum-expected-tests 22500` (`release.yml:101`). The ADR-038 note in Related is corrected to
   match.
5. Anchors re-verified against current source: the GitHub Packages pushes (`release.yml:168`,
   `:376`), the nuget.org pushes (`:188`, `:391`), the SHA-pinned `NuGet/login` lines (`:181`,
   `:384`), the owner guards (`:180`, `:187`, `:383`, `:390`), the login and push pairs
   (`:179-188`, `:382-391`), the environment declarations (`:140`, `:348`) and their rule comment
   (`:137-139`), the ancestry assertions (`:43-51`, `:257-266`) and comments (`:35-42`,
   `:249-256`), the locked-mode restore (`:75`), the vulnerability audit (`:91-96`), the pack steps
   (`:103-104`, `:312-313`), the SBOM gates (`:110-114`, `:315-322`), the provenance attestations
   (`:156-159`, `:364-367`), the MAUI pack job comment (`:231-234`), the CI canaries
   (`ci.yml:676`, `consumer-source-build`; `ci.yml:924`, `package-consumption`; `ci.yml:507` is now
   the `performance-smoke` job), the published set (`MMCA.Common/FACTS.md:20-52`, heading at `:20`,
   the `MMCA.Common` metapackage at `:52`), the packable projects (`MMCA.Common.slnx:11-45`, from the
   metapackage at `:11` to `MMCA.Common.Testing.UI` at `:45`), and the Helpdesk exchange
   (`release-templates.yml:77-86`, unpinned `NuGet/login@v1` at `:79`).

## Revision (2026-12-06)
Re-verified against current source. The decision is unchanged: every release still gates in two
pack jobs that both publish jobs need, then pushes to GitHub Packages and, behind the owner guard,
logs in through the SHA-pinned `NuGet/login` and pushes to nuget.org with `--skip-duplicate`. What
moved is every `release.yml` anchor (the file grew a tag-format gate, a CHANGELOG gate and a MAUI
workload pin) plus three statements of detail.

1. The analyzers-off statement is scoped to the ubuntu pack build (`release.yml:125`). The
   `pack-maui` build passes no `RunAnalyzers=false` (`release.yml:414`), so the MAUI package's
   analyzers run on the tag as well as on the pull request.
2. The Trade-offs gate list adds the gates the file now carries: the tag-format check in both pack
   jobs (`release.yml:37-47`, `:337-348`), the CHANGELOG section check in the ubuntu pack job
   (`release.yml:78-93`), the MAUI workload version pin (`release.yml:9-11`, used at `:392`), and
   the `github-release` job's repeat of the tag and CHANGELOG checks plus its two-SBOM check
   (`release.yml:295-298`, `:304-314`, `:315-320`), which run after the pushes. The remark that
   the ancestry comment still lists the vulnerability audit among the PR-only checks is dropped:
   that comment now lists the audit among what the tag re-runs (`release.yml:55`, `:356`).
3. The Helpdesk exchange is no longer an unpinned contrast: `release-templates.yml:154` uses the
   same SHA-pinned `NuGet/login` as `release.yml:248`, and the job carries a tag-and-owner guard
   (`release-templates.yml:126`) and a `release` environment (`release-templates.yml:133`).
4. Anchors re-verified against current source: the stage comment (`release.yml:13-22`), `pack`
   (`:24-25`), `pack-maui` (`:327-328`), `contents: read` (`:30-31`, `:333-334`), `publish`
   (`:185-187`), `publish-maui` (`:446-450`), `github-release` (`:266-267`), the environment
   declarations (`:193`, `:455`) and rule comment (`:190-192`), the ancestry assertions (`:62-70`,
   `:363-372`) and comments (`:54-61`, `:355-362`), the locked-mode restores (`:117`, `:399`), the
   vulnerability audits (`:131-136`, `:403-408`), the test floor (`:150`), the pack steps
   (`:152-155`, `:416-419`), the SBOM gates (`:161-167`, `:421-429`), the provenance attestations
   (`:217-222`, `:477-482`), the GitHub Packages pushes (`:235`, `:494`), the SHA-pinned
   `NuGet/login` lines (`:248`, `:502`), the owner guards (`:247`, `:254`, `:501`, `:508`), the
   login and push pairs (`:246-257`, `:500-511`), the nuget.org pushes (`:257`, `:511`), the MAUI
   pack job comment (`:323-326`), the CI canaries (`ci.yml:705`, `consumer-source-build`;
   `ci.yml:946`, `package-consumption`), and the packable projects (`MMCA.Common.slnx:12-52`, from
   the metapackage at `:12` to `MMCA.Common.Testing.UI` at `:52`). Unchanged: the published set
   (`MMCA.Common/FACTS.md:20-52`).

## Revision (2026-12-08)
Re-verified against current source. The decision is unchanged, and the `release.yml` ancestry
comment still names both CI canaries (`release.yml:57-58`, `:358-359`). What moved is the two
canary jobs in `ci.yml`, each 12 lines further down than the 2026-12-06 revision records; the
anchors in that revision are left as written. The trusted-publishing policy details and the prefix
reservation live on nuget.org and are not re-verified from source.

1. Anchors re-verified against current source: the Helpdesk consumer canary (`ci.yml:717`,
   `consumer-source-build`) and the package-consumption canary (`ci.yml:958`,
   `package-consumption`), re-pointed in the Trade-offs.

## Revision (2026-12-18)
Re-verified against current source. The decision is unchanged: every release still gates in two
pack jobs that both publish jobs need, then pushes to GitHub Packages and, behind the owner guard,
logs in through the SHA-pinned `NuGet/login` and pushes to nuget.org with `--skip-duplicate`. What
moved is line numbers in `release.yml`, where the comment on the exact SDK pin in each publish job
(`release.yml:224-230`, `:486-492`) grew by two lines in v1.343.0, plus one statement of detail. The
trusted-publishing policy details and the prefix reservation live on nuget.org and are not
re-verified from source.

1. The Decision no longer says GitHub Packages serves prerelease restores: both pack jobs refuse any
   tag that is not exactly `vMAJOR.MINOR.PATCH` (`release.yml:43`, `:346`), so the workflow publishes
   no prerelease to either registry. The internal-consumer half holds: MMCA.ADC
   (`nuget.config:17-18`) and MMCA.Store (`nuget.config:17-18`) map `MMCA.*` to GitHub Packages.
2. Anchors re-verified against current source: the GitHub Packages pushes (`release.yml:237`,
   `:498`), the SHA-pinned `NuGet/login` lines (`:250`, `:506`), the owner guards (`:249`, `:256`,
   `:505`, `:512`), the login and push pairs (`:248-259`, `:504-515`), the nuget.org pushes (`:259`,
   `:515`), `github-release` (`:268-269`) with its tag, CHANGELOG and two-SBOM checks (`:297-300`,
   `:306-316`, `:317-322`), the MAUI pack job comment (`:325-328`), `pack-maui` (`:329-330`) with
   its `contents: read` (`:335-336`), tag-format check (`:339-350`), ancestry comment and assertion
   (`:357-364`, `:365-374`), workload install (`:394`), locked-mode restore (`:401`), vulnerability
   audit (`:405-410`), build (`:416`), pack step (`:418-421`) and SBOM gate (`:423-431`), and
   `publish-maui` (`:448-452`) with its environment declaration (`:457`) and provenance attestation
   (`:479-484`). Unchanged: every `release.yml` anchor up to `:222`, the CI canaries (`ci.yml:717`,
   `:958`), the published set (`MMCA.Common/FACTS.md:20-52`), the packable projects
   (`MMCA.Common.slnx:12-52`) and the Helpdesk exchange (`release-templates.yml:153-162`).

## Related
ADR-016 (lockstep versioning: every package ships at one version, so both registries receive the
same set of ids per release, enumerated in `MMCA.Common/FACTS.md:20-52`),
ADR-038 (supply-chain provenance: the locked-mode restore, the vulnerability audit and the SBOM hard
gate run in both pack jobs, which both publish jobs need, so all three run before any push; keyless
publishing extends that posture to the credential itself),
ADR-042 (the MAUI package's separate windows pack job, whose package the ubuntu `publish-maui` job
pushes to both registries to keep the release whole).
