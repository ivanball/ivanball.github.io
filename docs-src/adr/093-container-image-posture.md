# ADR-093: Container Image Build and Runtime Posture

## Status
Accepted (2026-08-23) for the three build decisions below. The two runtime postures below were
recorded as **undecided** at that date: they described what the images did and the trade-off each
one carried, not a decision to keep doing it. Both are closed. Revised 2026-09-03: the Container
Apps sizing that decision 3's cold-start argument rests on is now uniform across all six ADC apps,
so the 4-vs-2 split that argument cited is gone. See Revision (2026-09-03) at the end.
Revised 2026-09-07 (base images are digest-pinned, every final stage drops to `USER $APP_UID`,
image builds restore in locked mode, and both consumers scan the built image with Trivy).
Revised 2026-09-10: the locked-mode inventory is restated per image (nine of eleven build-stage
restores, the two UI images excluded by design), and the Trivy scan is report-only in **both**
consumers, not gating in ADC. See Revision (2026-09-10) at the end.
Revised 2026-09-19: the body now states the closed runtime postures in the present tense, instead of
leaving the superseded "open" wording standing beside the revisions that closed it.
Revised 2026-09-25 (re-anchored every `deploy.yml` citation, which moved with both workflows, the
Trivy step included; recorded that Store's scan runs only on a leg that rebuilt its image; the
locked-mode table's Dockerfile citations were re-checked and still hold).
Revised 2026-10-01 (three Context and decision 4 statements corrected against the files). See
Revision (2026-10-01).
Revised 2026-10-06: the Trivy scan is a recorded non-gating decision in both consumers and runs on
every leg, Store's re-tagged legs included (so the 2026-09-25 note above no longer holds); ADC
container sizing is no longer uniform, because `conferenceMode` scales four apps up and Identity
further for conference day while the 0.25 vCPU / 0.5 GiB baseline still applies outside it; and
the build job's per-image gate (build only a changed image, re-tag the rest) is described. See
Revision (2026-10-06).
Revised 2026-10-07: ADC's unchanged-leg re-tag also refreshes `latest` against the ACR purge, the
SBOM step is recorded as pull-request-only, the publish-property citation is corrected, and every
`deploy.yml` and `main.bicep` anchor is refreshed after both workflow prunes.
Revised 2026-10-19: Store's unchanged-leg re-tag also refreshes `latest` against the ACR purge, so the open gap recorded on 2026-10-07 is closed and both consumers re-tag the same way.
Revised 2026-10-21: anchors refreshed after the `deploy.yml` and `main.bicep` growth in both consumers; no decision or posture changed. See Revision (2026-10-21).
Revised 2026-10-26: anchors refreshed after further `deploy.yml` growth in both consumers (+1), `main.bicep` growth (+36) and a one-line shift in the ADC Gateway Dockerfile; no decision or posture changed. See Revision (2026-10-26).
Revised 2026-10-28: anchors refreshed after a three-line shift in the ADC `main.bicep` per-app sizing and port blocks; no decision or posture changed. See Revision (2026-10-28).
Revised 2026-11-04: the Trivy scan gates the deploy in both consumers (the baseline was clean), and all eleven runtime stages are chiseled images. See Revision (2026-11-04).
Revised 2026-11-23: ADC's images carry the ADR-141 dual framework line (an 11.0 production runtime,
a 10.0 rollback runtime, `latest` pushed only by the production line), every image builds on
`sdk:11.0`, the service images copy only project and lock files before restore, the image build
skips analyzers on `main`, and the live sections now state the gating Trivy scan instead of the
superseded report-only posture. See Revision (2026-11-23).
Revised 2026-12-06: all eleven build-stage restores are locked (the two web-host images now carry
lock files and pass `--locked-mode`), both consumers deploy and Trivy-scan each image by the `sha256`
digest its leg resolved rather than by the commit-sha tag, the ACR purge splits into an image step
and two `buildcache` steps, and every Dockerfile, workflow and Bicep anchor is refreshed. See
Revision (2026-12-06).
Revised 2026-12-08: anchors refreshed after further `deploy.yml` growth (+17 in the build job) and
`main.bicep` growth (+6 to +19) in ADC; no decision or posture changed. See Revision (2026-12-08).
Revised 2026-12-18: every final stage declares `HEALTHCHECK NONE`, now recorded in decision 4;
decision 4 also states that the four Gateway and web-host images expose 8080 alone and that Store
Sales runs the same mixed port profile as ADC Notification; and ADC's Dockerfile `USER` and
`main.bicep` sizing and port anchors are refreshed. See Revision (2026-12-18).
Revised 2027-01-01: Context states that ADC keys its layer cache per image and framework line, not per framework
line alone; no decision or posture changed. See Revision (2027-01-01).
## Context
Eleven Dockerfiles produce every deployable container in the two Azure-hosted applications: six in
MMCA.ADC (four services, the Gateway, the Blazor web host) and five in MMCA.Store (three services,
the Gateway, the Blazor web host). They are uniform by copy, not by a shared base file or a template,
and the two repositories differ in shape. Store's five are four-stage files (`base` on
`mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled-extra`, `build` on
`mcr.microsoft.com/dotnet/sdk:11.0`, `publish`, `final`:
`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Dockerfile`); the app targets
net10.0 and runs on the 10.0 runtime, built by the .NET 11 SDK the workspace pins. ADC's
six build one of the two framework lines of ADR-141 per build: `ARG MMCA_NET=net11.0` before the
first stage (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Dockerfile`) selects between
two runtime bases, `base-net11.0` on `aspnet:11.0-resolute-chiseled-extra` and
`base-net10.0` on `aspnet:10.0-noble-chiseled-extra`, through `FROM base-${MMCA_NET} AS
base`, and reaches MSBuild as `ENV MmcaNet` in the build stage, which picks the
target framework and the lock file set; then come `build` on `sdk:11.0`, `publish`
and `final`. net11.0 is the production line and net10.0 the rollback line, chosen by the
`runtime` input of the deploy workflow (`MMCA.ADC/.github/workflows/deploy.yml`). The
other differences between files are the project path, the `COPY` granularity (the two web-host
images also copy the `.slnx`, and the seven service images open with a pinned
`# syntax=docker/dockerfile:1.29.0` directive, for the `COPY --parents` restore layer), one
publish property (`PublishReadyToRun=true`, `.../MMCA.ADC.Conference.Service/Dockerfile`), and the
exposed ports (8080 and 8081 in the seven service images, 8080 alone in the four Gateway and web-host
images, see decision 4), plus
one in the ADC Notification image alone: its base stage also exposes the 8082 probe port, under a
three-line port comment (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Dockerfile`),
which shifts its later lines by four against Conference. The
build-stage restore is not a difference: all eleven pass `--locked-mode`, the two web-host images
included (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Dockerfile`; `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Dockerfile`).
Every base image is named by `sha256` digest with the tag kept as a readable suffix. The SDK digest
is one value in all eleven files (`.../MMCA.ADC.Conference.Service/Dockerfile`, `.../MMCA.Store.Sales.Service/Dockerfile`). The runtime digest is not: ADC production runs the
11.0 runtime, and only ADC's net10.0 line names the same 10.0 runtime digest as Store
(`.../MMCA.ADC.Conference.Service/Dockerfile`, `.../MMCA.Store.Sales.Service/Dockerfile`).
All six of ADC's images also copy both lock files beside each project (`packages.lock.json` for
net11.0, `packages.net10.0.lock.json` for net10.0, `.../MMCA.ADC.Conference.Service/Dockerfile`, `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Dockerfile`, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Dockerfile`), because
`MMCA.ADC/Directory.Build.props` points `NuGetLockFilePath` at the second one on the net10.0 line,
and every ADC project, UI.Web and its WebAssembly client included, keeps lock files
(`RestorePackagesWithLockFile` is `true` for all of them, `MMCA.ADC/Directory.Build.props`).
Nothing in the repositories reconciles them: an edit to one is an edit to one.

That uniformity encodes three decisions that were made once, defended in Dockerfile comments, and
never written down anywhere a reader of the architecture library would find them. It also left two
runtime properties in the state of "what the default gave us", which was worth recording as such so
that a later hardening pass started from a stated position rather than from a discovery. That pass
ran on 2026-09-07 and closed both.

The images are built in CI, not by hand: a fan-out `build-images` matrix job with one leg per image
(`MMCA.ADC/.github/workflows/deploy.yml` for the six ADC legs, `MMCA.Store/.github/workflows/deploy.yml` for
the five Store legs). A leg whose image changed runs `docker/build-push-action@v7` over a buildx builder
(`MMCA.ADC/.github/workflows/deploy.yml`) and pushes the image to ACR under the commit sha. Store always
pushes `latest` beside it (`MMCA.Store/.github/workflows/deploy.yml`); ADC pushes `latest` only when the build
is for the net11.0 production line, so a net10.0 rollback build pushes the sha tag alone
(`MMCA.ADC/.github/workflows/deploy.yml`). ADC passes the line and the analyzer switch as build arguments
(`MMCA_NET` and `RUN_ANALYZERS`). Both cache layers in that same registry with `mode=max`, ADC under one cache
ref per image and framework line (`buildcache:<image>-<MMCA_NET>`, `MMCA.ADC/.github/workflows/deploy.yml`),
Store under one ref per image (`buildcache:<image>`, `MMCA.Store/.github/workflows/deploy.yml`). The build
step is gated per image on `matrix.changed` (ADC `MMCA.ADC/.github/workflows/deploy.yml`, Store
`MMCA.Store/.github/workflows/deploy.yml`); a leg whose image is unchanged skips the build and instead re-tags
the last `latest` to the commit sha with `az acr import` (ADC `MMCA.ADC/.github/workflows/deploy.yml`, Store
`MMCA.Store/.github/workflows/deploy.yml`), so the leg still succeeds and every image exists under the commit
sha (rationale `MMCA.ADC/.github/workflows/deploy.yml`). That sha tag is only the lookup key: each leg then
resolves the `sha256` digest this run produced (the digest the build reported, or the one the re-tag wrote)
and hands it to the deploy job as a one-line artifact (ADC in its `deploy.yml`, Store in
`MMCA.Store/.github/workflows/deploy.yml`), because a tag is mutable and a digest is not. Both re-tag steps
then run a second `az acr import` that copies the new sha tag back onto `latest` (ADC in its `deploy.yml`,
Store in `MMCA.Store/.github/workflows/deploy.yml`): the digest is the same, only the tag's update time moves,
so the daily ACR purge of the image repositories (`acr purge --filter 'mmca-adc-.*:.*' --ago 3d --keep 3
--untagged`, `MMCA.ADC/infra/foundation.bicep`; `--filter 'mmca-.*:.*'` with the same arguments,
`MMCA.Store/infra/foundation.bicep`) does not age out the tag an unchanged leg reads from. Two more purge
steps in each registry handle the layer cache on its own: one drops a `buildcache` tag unused for 30 days
(`--filter 'buildcache:.*' --ago 30d`, in both ADC and Store), and one trims untagged cache manifests
(`--filter 'buildcache:.*' --ago 1h --keep 10 --untagged`, in both); the image filter excludes `buildcache` so
the 3-day rule never reaches a cache tag (rationale `MMCA.ADC/infra/foundation.bicep`). Without the second
import, an image left unchanged across enough deploys would lose `latest`, because only a rebuilt leg pushes
it (`MMCA.Store/.github/workflows/deploy.yml`), and the next unchanged leg would fail and block the deploy.
The job runs concurrently with the e2e gate and rolls nothing out; that separation is ADR-080's subject, not
this one's.

## Decision
**1. The GitHub Packages credential is a BuildKit secret, never an `ARG` or `ENV`.** Both
applications' `nuget.config` source-maps `MMCA.*` to GitHub Packages, so every restore inside an
image needs a token. It arrives as `--secret id=github_token`, mounted into the restore `RUN`
(`.../MMCA.ADC.Conference.Service/Dockerfile`) and again into the publish `RUN`,
because publish performs its own restore pass. The value is read out of `/run/secrets/github_token`
into a shell-local `GITHUB_TOKEN` that lives only for that command, which is the variable
`nuget.config` expands. The Dockerfile states the reason in place: a build-arg promoted to `ENV`
lands in image layers, the build cache, and `docker history`. CI passes it as a
`secrets:` input to the build action, not a `build-args:` input
(`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`), and the workflow repeats the constraint in its
own comments (`MMCA.ADC/.github/workflows/deploy.yml`). Secret *content* is deliberately not
part of the BuildKit cache key, so rotating the token does not invalidate the restore layer; that is
safe only because the package set is pinned by committed lock files and any
`Directory.Packages.props` change lands in a `COPY` layer that busts the cache anyway
(`MMCA.ADC/.github/workflows/deploy.yml`).

**2. There is deliberately no separate `dotnet build` stage.** The `build` stage restores and stops;
`publish` does its own restore and build. This is a measured decision, dated in the file: on
2026-07-24 (CI run 30115729720) the build stage emitted `bin/Release/<tfm>/` while the
ReadyToRun publish emitted `bin/Release/<tfm>/linux-x64/`, because the SDK infers a RID for
ReadyToRun. Different paths, so publish never reused build output and every image compiled twice,
about 75 seconds of pure waste per image
(`.../MMCA.ADC.Conference.Service/Dockerfile`). The Store Dockerfiles carry the same note and
cite the ADC measurement rather than repeating it
(`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Dockerfile`). Analyzer gating
(`TreatWarningsAsErrors`, `AnalysisMode=All`) does not depend on the stage either: it runs in the
pull-request jobs on the same tree, and the image publish passes `-p:RunAnalyzers=$RUN_ANALYZERS`
(`.../MMCA.ADC.Conference.Service/Dockerfile`, default `true`), which the deploy workflow sets to `false` on `main` and `true` on any other ref
(`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`).
Source generators run either way. The two web-host images, which do not use ReadyToRun, drop the
stage for the weaker reason that it is one redundant MSBuild evaluation
(`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Dockerfile`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Dockerfile`).

**3. `PublishReadyToRun=true` on the nine service and gateway images, and only those.** The four ADC
services and the ADC Gateway (`.../MMCA.ADC.Conference.Service/Dockerfile`, `.../MMCA.ADC.Identity.Service/Dockerfile`, `.../MMCA.ADC.Engagement.Service/Dockerfile`, `.../MMCA.ADC.Notification.Service/Dockerfile`, `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Dockerfile`)
and the three Store services and the Store Gateway
(`.../MMCA.Store.Catalog.Service/Dockerfile`, `.../MMCA.Store.Identity.Service/Dockerfile`, `.../MMCA.Store.Sales.Service/Dockerfile`, `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Dockerfile`) AOT-compile IL at publish time. The two
Blazor web hosts do not (`.../MMCA.ADC.UI.Web/Dockerfile`, `.../MMCA.Store.UI.Web/Dockerfile`). The stated purpose is cold start: deploys, restarts and
scale-out replicas skip first-request JIT (`.../MMCA.ADC.Conference.Service/Dockerfile`), and
the containers those replicas land on are fractional-vCPU Container Apps. Outside conference mode
all six ADC apps (identity, conference, engagement, notification, gateway, ui) run on 0.25 vCPU /
0.5 GiB: notification declares it literally (`MMCA.ADC/infra/main.bicep`), and the other five
take it as the baseline branch of `conferenceScaledResources` (conference, engagement, gateway, ui) or `conferenceIdentityResources` (identity). The `conferenceMode` parameter lifts those four to 0.5 vCPU / 1 GiB and
Identity to 1.0 vCPU / 2 GiB for conference day. On that much CPU, JIT time
is not noise.

**4. Every image is published with `UseAppHost=false` and started through the shared runtime.** The
`final` stage is the `base` stage plus the publish output, `ENV ASPNETCORE_ENVIRONMENT=Production`,
`HEALTHCHECK NONE`, `USER $APP_UID` (added 2026-09-07, see the revision below) and
`ENTRYPOINT ["dotnet", "<Host>.dll"]`
(`.../MMCA.ADC.Conference.Service/Dockerfile`, `UseAppHost=false`). The base stage of
the seven service images exposes 8080 and 8081 (`.../MMCA.Store.Sales.Service/Dockerfile`), and ADC Notification's also exposes its 8082 probe
port (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Dockerfile`, port comment). The four Gateway and web-host images expose 8080 alone, the one listener that serves both
traffic and the health probes (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Dockerfile`; `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Dockerfile`; `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Dockerfile`; `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Dockerfile`).
`EXPOSE` is documentation only: Container Apps reaches the ports the Bicep names. For ADC's Identity,
Conference and Engagement, 8080 is the h2c ingress
endpoint and 8081 the HTTP/1.1 health-probe listener (Identity
`MMCA.ADC/infra/main.bicep`, Conference, Engagement), and Store's Identity and Catalog are the same
(`MMCA.Store/infra/main.bicep`). One service in each application
serves h2c gRPC on 8081 instead, the ADR-012 mixed profile, behind an `http` main ingress on 8080:
ADC Notification, with its probe listener on 8082
(`MMCA.ADC/infra/main.bicep`), and Store Sales, which is probed on 8080
(`MMCA.Store/infra/main.bicep`, probes). No image installs a package, adds
a shell script, or runs a health-check command of its own: all eleven say so with
`HEALTHCHECK NONE` (`.../MMCA.ADC.Conference.Service/Dockerfile`; `.../MMCA.Store.Sales.Service/Dockerfile`), because the chiseled base has no shell
or HTTP client to run a check and Container Apps ignores the instruction. Liveness and readiness are
the Container Apps probes configured in Bicep.

## Runtime postures (closed 2026-09-07)
**The base image is pinned by digest.** All eleven images name every runtime and SDK image by
`sha256`, with the tag left in place as a readable suffix (ADC
`.../MMCA.ADC.Conference.Service/Dockerfile`; Store
`.../MMCA.Store.Sales.Service/Dockerfile`). Every runtime base is a chiseled `-extra`
image (no shell or package manager, ICU and tzdata kept): `11.0-resolute-chiseled-extra` for ADC's
production line, `10.0-noble-chiseled-extra` for ADC's net10.0 line and for all of Store. A rebuild
of the same commit now resolves
the same runtime layer, and Microsoft's monthly runtime patches arrive as a Dependabot bump of the
digest rather than as a side effect of rebuilding (ADR-038). That restores the symmetry with the
application layer, which is pinned too: the deployment references each image by the `sha256` digest
its `build-images` leg resolved, not by the mutable commit-sha tag and not by `latest`, and refuses
to deploy an image with no pinned digest (ADC `MMCA.ADC/.github/workflows/deploy.yml`, `image_ref()`, calls; Store `MMCA.Store/.github/workflows/deploy.yml`, `image_ref()`). See Revision (2026-09-07) item 1 and Revision (2026-12-06).

**Every image drops privileges.** `USER $APP_UID` comes after every `COPY` in the final stage of
all eleven (ADC Conference, Engagement and Identity `Dockerfile`, ADC Notification, ADC
Gateway, ADC UI.Web, Store services, Store Gateway, Store UI.Web). It
is the last instruction before the entrypoint in ADC; in Store only `HEALTHCHECK NONE` sits between
them. The .NET base image is what defines the uid. The
comment above the line records what kept the change to one line per file: nothing in these images
writes to the container filesystem at runtime, and every port the host binds is 8080 or higher,
outside the range a non-root user cannot bind
(`.../MMCA.ADC.Conference.Service/Dockerfile`). See Revision (2026-09-07) item 2.

**The image scan gates the deploy.** Each deploy scans every leg's image with Trivy by the same
digest the deploy job rolls out (`image-ref` `...@<digest>`, ADC
`MMCA.ADC/.github/workflows/deploy.yml`, Store `MMCA.Store/.github/workflows/deploy.yml`),
so the scanned image is the deployed image. The action is pinned by SHA, with
`severity: CRITICAL,HIGH`, `ignore-unfixed: true`, `exit-code: '1'` and no `continue-on-error` (ADC
`MMCA.ADC/.github/workflows/deploy.yml`; Store
`MMCA.Store/.github/workflows/deploy.yml`), so a fixable
CRITICAL or HIGH finding fails that `build-images` leg, and the deploy job proceeds only on
`needs.build-images.result == 'success'` (ADC, Store
`MMCA.Store/.github/workflows/deploy.yml`). Both scan every leg, including a leg that only
re-tagged an unchanged image (ADC `MMCA.ADC/.github/workflows/deploy.yml`, Store
`MMCA.Store/.github/workflows/deploy.yml`), so a CVE disclosed after an image was built
still blocks the next rollout until the digest is bumped or the CVE is accepted in a `.trivyignore`
with a justification. The supply-chain job generates its CycloneDX SBOM from the solution filter, on
pull requests only, through the shared MMCA.Common `cyclonedx-sbom` composite action pinned to a
Common release, which fails on a missing or zero-component BOM
(`MMCA.ADC/.github/workflows/deploy.yml`, condition, action, filter; `MMCA.Store/.github/workflows/deploy.yml`, condition, action, filter), so
it describes the NuGet graph and not the image, which leaves the Trivy scan as the only thing in
either pipeline that looks at the base layer at all (`MMCA.ADC/.github/workflows/deploy.yml`).
See Revision (2026-11-04).

## Rationale
- **A secret that is never a layer cannot leak from a layer.** BuildKit secret mounts are the only
  mechanism that keeps the credential out of the image, the build cache and `docker history` at the
  same time, and the cost is one extra line per `RUN`. The alternative that looks simpler (an `ARG`
  plus `ENV`) is the exact anti-pattern the mount exists to replace.
- **The build stage was measured, not assumed.** The decision to drop it rests on an observed
  duplicate compile with a named CI run and a number attached, which is also why the comment stayed
  in the file: the stage looks like an obvious optimization and would otherwise be re-added by the
  next reader.
- **ReadyToRun buys the scarcest resource.** On 0.25 vCPU, first-request JIT is a visible tail on
  every deploy and scale-out. Paying it once at publish, in CI, on a runner with more CPU than the
  container will ever have, is the trade the deployment topology asks for.
- **The web hosts are excluded for a reason, not by omission.** Their Dockerfiles say so in place:
  without ReadyToRun the publish RID path matches the build path, which is what makes the missing
  build stage cheap rather than wasteful there.
- **Recording an undecided posture is worth more than implying a decision.** Writing "floating tag,
  root user, no image scan" down as open is what let the 2026-09-07 hardening pass argue about the
  trade-off instead of rediscovering the state: the digest pin and the non-root user closed two of
  those three on 2026-09-07, and the scan became a gate on 2026-11-04 once its baseline was clean.

## Trade-offs
- **Eleven copies drift independently.** There is no shared base Dockerfile and no test that
  compares them, so a fix applied to one image is applied to one image. The ReadyToRun split (nine
  yes, two no) is deliberate, but it means "they are all the same" is already false and a reader
  cannot rely on any single file as the canonical one.
- **The restore layer depends on every project file.** Rather than list the projects each service
  reaches through its references (its own module layers, its own per-database migrations project, which references only that module's Infrastructure, and peer `Contracts` and `Shared` projects:
  `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/MMCA.ADC.Conference.Service.csproj`, `MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Conference/MMCA.ADC.Migrations.SqlServer.Conference.csproj`, `MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Sales/MMCA.Store.Migrations.SqlServer.Sales.csproj`),
  the service images copy every `Source/**/*.csproj` and its lock files with `COPY --parents` (`.../MMCA.ADC.Conference.Service/Dockerfile`, `.../MMCA.Store.Sales.Service/Dockerfile`) and copy the rest of `Source/` only after it
  (Store). A source-only edit leaves the restore layer cached (Store), but a change to any project or lock file under `Source/`, or to one of the five root
  build-configuration files copied before it (Store), busts it for every service
  image; a project or lock file under `Tests/` does not. The Gateway and web-host images copy individual `.csproj` files, each
  with its lock files, and keep a finer-grained cache (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Dockerfile`).
- **ReadyToRun costs build time and image size.** It compiles per RID at publish, which is time
  spent on every image build and bytes carried in every layer, in exchange for latency at start.
- **The token is still a token.** Passing it as a secret protects the image, not the feed
  relationship: the build still requires a credential with `packages:read` even though the same
  packages are published credential-free to nuget.org (ADR-053), because both applications keep
  their `MMCA.*` source mapping on GitHub Packages.
- **The gate can block a deploy for a reason outside the diff.** A base-layer vulnerability that no
  scanner reports, in a container whose process runs as root, was the combination worth closing
  first, and the digest pin plus `USER $APP_UID` closed it; the gating scan closed the rest. The
  cost is that a CVE disclosed against a pinned digest, or a failure of the scan action itself,
  fails every deploy until the digest is bumped, the CVE is accepted in `.trivyignore`, or the job
  is re-run (`MMCA.ADC/.github/workflows/deploy.yml`).

## Revision (2026-09-07)
The open postures this record listed are closed in both consumers, from the 2026-09-07 security
review.

1. **Base images are pinned by digest** (SEC-ADC-32 / SEC-ADC-54 / SEC-Store-45 / SEC-Store-57). Each
   Dockerfile names the runtime and SDK images by `sha256` with the tag left as a readable suffix, so
   a rebuild resolves the same layers: for example
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Dockerfile`, and
   `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Dockerfile`. Dependabot's docker
   ecosystem (ADR-038) is what keeps a digest pin from becoming a pin to a stale, unpatched layer.
2. **The final stage runs as a non-root user** (SEC-ADC-58). `USER $APP_UID` is the last instruction
   before the entrypoint in every image (ADC `Dockerfile`, Store `Dockerfile`). The variable is
   set by the .NET base image, so the app does not have to invent a uid.
3. **The image build restores in locked mode** (SEC-Store-44 / SEC-ADC-31). The restore inside the
   build stage passes `--locked-mode` (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Dockerfile`, rationale), which is what makes the shipped artifact's package graph the one the lock
   file and the CI vulnerability gate actually saw. The publish restore is deliberately left unlocked,
   and one image per repo is unlocked outright: see the 2026-09-10 revision for the current inventory.
4. **The built image is scanned, and since 2026-11-04 the scan gates the deploy** (Revision (2026-11-04) item 2; the rest of this item records the report-only posture that preceded it). Each deploy scans every image with Trivy
   (`MMCA.ADC/.github/workflows/deploy.yml`, action pinned by SHA; `MMCA.Store/.github/workflows/deploy.yml`). Neither gates: both steps carry
   `continue-on-error: true` (ADC, Store), so ADC's `exit-code: '1'` marks
   the step failed without failing the job, and Store's `exit-code: '0'` does not even do
   that. The flip to gating is recorded as a follow-up beside each (ADC, Store), and `ignore-unfixed: true` stays either way.

## Related
[ADR-038](038-supply-chain-provenance.md) (supply-chain provenance: it gates the **package** graph
with lock files, a vulnerability audit and an SBOM, and stops at the repository boundary, so the
image layers this ADR describes are outside its coverage),
[ADR-080](080-deploy-rollout-revision-rollback.md) (what happens to these images after they are
built: the revision-only rollout and automatic image rollback, whose `build-images` phase is the job
described here), [ADR-064](064-deploy-recency-gates.md) (the proof-of-recency preconditions on a
deploy, none of which observes the image contents, which is the gap the gating image scan above
covers),
[ADR-141](141-two-framework-lines-from-one-tree.md) (the net11.0 and net10.0 framework lines that
select ADC's runtime base image, lock file set and `latest` tag),
[ADR-053](053-dual-registry-package-publishing.md) (the dual-registry publishing that makes the credential
in decision 1 a repository-mapping choice rather than a necessity).

## Revision (2026-09-03)

**Container sizing is uniform, so the ReadyToRun argument applies evenly.** Decision 3 justified
ReadyToRun by the CPU the replicas land on and cited a split: four ADC apps at 0.25 vCPU / 0.5 GiB
and two at 0.5 vCPU / 1 GiB. There is no split now. All six ADC container apps, identity,
conference, engagement, notification, gateway and ui, are declared
`resources: { cpu: json('0.25'), memory: '0.5Gi' }`
(`MMCA.ADC/infra/main.bicep`), so every image in that application
starts on a quarter of a vCPU.

The two that moved are conference and gateway, and each records the measurement and its rollback in
place rather than in a commit message: conference averages 0.012-0.017 cores with a p95 under 0.03
against the 0.5 vCPU it previously held, its working set runs 320-380 MB, and a p95 of 376 MB is 73
percent of the new 512 MiB limit, which is called out as the one to watch
(`MMCA.ADC/infra/main.bicep`); the gateway shows the same CPU profile with a 190-235 MB
working set because it is pure YARP forwarding with no `DbContext`
(`MMCA.ADC/infra/main.bicep`). Reverting either to `{ cpu: json('0.5'), memory: '1Gi' }`
is one line and one deploy.

Both comments note the consequence that matters here: startup CPU spikes are throttled by the
smaller quota, so cold start roughly doubles, and revision overlap keeps the previous revision
serving until readiness goes green so traffic does not see it. That raises rather than weakens the
case for publishing the service and gateway images ReadyToRun, since the JIT work removed at
publish time is work the container no longer has quota to do quickly.

The code references in this ADR were re-checked against the source.

## Revision (2026-09-10)

**Locked mode is back on Store's four non-UI images, and the inventory is stated per image rather
than by one example.** The anchor in Revision (2026-09-07) item 3 pointed at a line that had stopped
carrying `--locked-mode`, so the record claimed a control the command no longer applied. It applies again, and
the current state is:

| Repo | Image | Locked |
| --- | --- | --- |
| Store | `Source/Hosts/MMCA.Store.Gateway/Dockerfile` | yes |
| Store | `Source/Services/MMCA.Store.Catalog.Service/Dockerfile` | yes |
| Store | `Source/Services/MMCA.Store.Identity.Service/Dockerfile` | yes |
| Store | `Source/Services/MMCA.Store.Sales.Service/Dockerfile` | yes |
| Store | `Source/Hosts/UI/MMCA.Store.UI.Web/Dockerfile` | no, by design |
| ADC | `Source/Hosts/MMCA.ADC.Gateway/Dockerfile` | yes |
| ADC | `Source/Services/MMCA.ADC.Conference.Service/Dockerfile` | yes |
| ADC | `Source/Services/MMCA.ADC.Engagement.Service/Dockerfile` | yes |
| ADC | `Source/Services/MMCA.ADC.Identity.Service/Dockerfile` | yes |
| ADC | `Source/Services/MMCA.ADC.Notification.Service/Dockerfile` | yes |
| ADC | `Source/Hosts/UI/MMCA.ADC.UI.Web/Dockerfile` | no, by design |

Nine of eleven, and the two exclusions are the same one in each repo. **The UI image is unlocked
because it has no lock file to check against**: Store's Blazor host and its WebAssembly client both
set `<RestorePackagesWithLockFile>false</RestorePackagesWithLockFile>`
(`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/MMCA.Store.UI.Web.csproj`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web.Client/MMCA.Store.UI.Web.Client.csproj`), and ADC's
pair carries the same opt-out
(`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/MMCA.ADC.UI.Web.csproj`, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web.Client/MMCA.ADC.UI.Web.Client.csproj`, with the reason
stated in the Dockerfile itself at
`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Dockerfile`). Passing `--locked-mode` there would fail
every build rather than gate anything, so the flag's absence is the correct configuration and not an
unclosed hole.

**The publish restore stays unlocked in every image, in both repos.** ReadyToRun publishes to a
RID-specific path, which pulls a RID graph the committed lock does not describe, and locked mode
answers that with NU1004 regardless of whether anything actually drifted. Locking the build restore
is the narrow control that works: it is the restore whose graph the CI vulnerability gate and the
committed lock both saw, and it runs before the publish, so a drifted pin still fails the image
build. The SEC-Store-44 comment above Store's Sales restore now says exactly that
(`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Dockerfile`), which is the property a
rationale comment has to have: it describes the command beneath it.

**Related correction, same revision.** Revision (2026-09-07) item 4 asserted that ADC's Trivy scan
fails the job while Store's is report-only for one cycle, and the asymmetry does not exist: ADC's step carries
`continue-on-error: true` (`MMCA.ADC/.github/workflows/deploy.yml`), so its `exit-code: '1'` marks the step failed and lets the job pass. Both consumers are report-only. ADC's own
comment names floating base images as the reason to stay non-gating, and that reason
is stale: the base images are digest-pinned (Revision (2026-09-07) item 1), so ADC can either flip
`continue-on-error` to `false` or rewrite the comment to state the real remaining reason. That choice
is left open here rather than decided.

## Revision (2026-10-01)

No decision or rationale changed. Three statements in Context and decision 4 no longer matched the
files and are corrected in place. **The digest pair is shared, not per repository**: all eleven
Dockerfiles name the same `aspnet` and `sdk` digests
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Dockerfile`, `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Dockerfile`). **The Dockerfiles also differ
in the build-stage restore**: nine pass `--locked-mode` and the two web-host images do not
(`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Dockerfile`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Dockerfile`), which the Revision (2026-09-10) table
already recorded. **8081 is not the gRPC port on the cited image**: on Identity, Conference and
Engagement it is the HTTP/1.1 health-probe listener beside the h2c ingress on 8080
(`MMCA.ADC/infra/main.bicep`), and only Notification serves h2c gRPC on 8081, with its
probe on 8082 (`MMCA.ADC/infra/main.bicep`).

No behavior changed; the workflows and Dockerfiles moved. The ADC Trivy step in
`MMCA.ADC/.github/workflows/deploy.yml` is `continue-on-error` with `exit-code: '1'`, and Store's in
`MMCA.Store/.github/workflows/deploy.yml` is `continue-on-error` with `exit-code: '0'`; the Store services
carry the non-root `USER` line in their `Dockerfile`; and ADC's Trivy comment still names a floating base
image as the reason to stay non-gating, so the stale-reason finding in Revision (2026-09-10) still stands.

## Revision (2026-10-06)

**One Trivy posture in both consumers, recorded as a decision.** Both deploy workflows run the scan
the same way: on every image leg, the re-tagged unchanged images included, with `exit-code: '1'` so a
CRITICAL or HIGH finding marks the step failed, and `continue-on-error: true` so the finding never
fails the job or stops the rollout (ADC `MMCA.ADC/.github/workflows/deploy.yml`, `continue-on-error`, pin, `exit-code`; Store
`MMCA.Store/.github/workflows/deploy.yml`, `continue-on-error`, pin, `exit-code`). Store's scan carries no `matrix.changed` guard and runs after the re-tag step,
so a leg that only re-tagged is scanned too. ADC's step comment gives the same reason
for staying non-gating, observing the baseline, so the stale-reason finding of Revision
(2026-09-10) and Revision (2026-10-01) is closed. Both comments name the same exit: flip
`continue-on-error` to `false` once the baseline is clean or the residue is justified in a
`.trivyignore` (ADC, Store). This replaces the open item: the scan is a
deliberate non-gating report in both repos, not a difference between them.

Also corrected in this pass:

- **ADC sizing is no longer uniform.** Decision 3 and the Revision (2026-09-03) premise said all six ADC apps
  are declared 0.25 vCPU / 0.5 GiB. That is now the baseline only: `conferenceMode`
  (`MMCA.ADC/infra/main.bicep`) lifts conference, engagement, gateway and ui to 0.5 vCPU / 1 GiB through
  `conferenceScaledResources` and Identity to 1.0 vCPU / 2 GiB through `conferenceIdentityResources`, and only
  notification keeps a literal 0.25 / 0.5Gi. The ReadyToRun argument holds at the baseline.
- **The build job gates per image.** Context now states that only a changed image is built and
  pushed (`matrix.changed`, ADC `MMCA.ADC/.github/workflows/deploy.yml`, Store
  `MMCA.Store/.github/workflows/deploy.yml`), and that an unchanged leg re-tags `latest` to the
  commit sha instead.
- **The 2026-09-25 Status note is superseded**: Store's Trivy scan runs on every leg, not only on a
  leg that rebuilt its image (see the paragraph above). The Revision (2026-10-01) claim that every
  `deploy.yml` and `main.bicep` citation in the live sections was current did not hold for the
  `build-images`, buildx, tag, cache, `secrets:`, SBOM, sha-reference, sizing and port anchors.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)

Re-verified against current source. No decision, runtime posture or rationale changed: the secret mount, the
missing build stage, the ReadyToRun split, the shared-runtime entrypoint, the digest pin, `USER $APP_UID`, the
non-gating Trivy scan on every leg and the `conferenceMode` sizing all read as recorded. What moved is the
build job's description.

1. **ADC's re-tag step keeps `latest` alive.** After importing `latest` onto the commit sha, an
   unchanged ADC leg runs a second `az acr import` that copies the sha tag back onto `latest`
   (`MMCA.ADC/.github/workflows/deploy.yml`). The digest is the same; only the tag's update
   time moves, so the daily ACR purge (which keeps the most recently updated tags per repository)
   does not delete the tag the next unchanged leg reads from. This applies
   to every unchanged ADC leg. Store's re-tag step performs only the first import
   (`MMCA.Store/.github/workflows/deploy.yml`) under the same purge
   (`MMCA.Store/infra/foundation.bicep`), so Store's unchanged legs carry the failure mode ADC's
   second import prevents. Context now says so and records it as an open gap, not a decision.
2. **The SBOM step runs on pull requests only.** Both steps carry an `if:` on
   `github.event_name == 'pull_request'` (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`), and the solution-filter input sits at
   `MMCA.ADC/.github/workflows/deploy.yml` and `MMCA.Store/.github/workflows/deploy.yml`.
   Runtime postures now states that, which does not change the conclusion: the SBOM describes the
   NuGet graph, not the image.
3. **The publish-property citation pointed at the stage lines.** Context cited
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Dockerfile` for the one differing
   publish property; those are the four `FROM` lines. The property, `PublishReadyToRun=true`, is, and Context now cites both.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-19)

No decision, runtime posture or rationale changed. The open gap recorded in Context and in item 1 of Revision
(2026-10-07) is closed: Store's "Re-tag unchanged ... image to this commit sha" step now runs the same second
`az acr import` ADC runs, copying the commit-sha tag back onto `latest` with `--force`
(`MMCA.Store/.github/workflows/deploy.yml`, rationale copied from ADC). Store's registry runs the same daily
purge (`MMCA.Store/infra/foundation.bicep`), so an image left unchanged across many deploys keeps a fresh
`latest` and the next unchanged leg can still read it. Context now describes both consumers' re-tag steps
together. Workflow and Bicep references outside that paragraph were not re-verified in this revision.

## Revision (2026-10-21)

Re-verified against current source. No decision, runtime posture or rationale changed: the `secrets:` input,
the PR-only SBOM, the non-gating Trivy scan on every leg (`continue-on-error: true`, `exit-code: '1'`,
`ignore-unfixed: true` in both consumers), the sha-addressed deployment, the `conferenceMode` sizing and the
port topology all read as recorded. The re-tag paragraph in Context still holds. The open-gap wording of
Revision (2026-10-07) item 1 is kept as written; Revision (2026-10-19) and the Context paragraph record it as
closed.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)

Re-verified against current source. No decision, runtime posture or rationale changed: the per-image
`matrix.changed` gate, the two-import re-tag that keeps `latest` alive in both consumers, the `secrets:`
input, the PR-only SBOM, the non-gating Trivy scan on every leg (`continue-on-error: true`, `exit-code: '1'`,
`ignore-unfixed: true` in both), the sha-addressed deployment, the `conferenceMode` sizing, the port topology
and `USER $APP_UID` in all eleven images all read as recorded.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)

Re-verified against current source. No decision, runtime posture or rationale changed: the `conferenceMode`
sizing (0.25 vCPU / 0.5 GiB baseline, notification literal, the two conditional resource variables) and the
port topology (h2c ingress on 8080 with the HTTP/1.1 probe listener on 8081 for Identity, Conference and
Engagement; Notification's `http` main ingress on 8080, h2c gRPC on an additional 8081 port mapping and probe
on 8082) all read as recorded.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-04)

The image scan is a deploy gate in both consumers, and every runtime stage is a chiseled image. This closes
the open gate recorded in Context ("What stays open is the gate, not the image") and the non-gating decision
of Revision (2026-10-06): the exit both workflows named, a clean baseline, was met. Decision 4 now reads as
item 2 below. The earlier Revision sections keep the posture they recorded on their dates.

1. **Chiseled runtime images** (ADC #321, Store #254). All eleven final stages run on
   `mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled-extra`, still digest-pinned
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Dockerfile`, `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Dockerfile`; six of six ADC and five of
   five Store Dockerfiles). The `-extra` variant carries ICU and tzdata, which the `es` culture and
   time-zone conversions need. A chiseled image ships no shell and no package manager, which shrinks
   the base layer the scan below inspects.
2. **The scan gates.** The per-image Trivy step no longer carries `continue-on-error`, so a fixable
   CRITICAL or HIGH finding fails that `build-images` leg (`MMCA.ADC/.github/workflows/deploy.yml`, action pinned by SHA, `exit-code: '1'`; `MMCA.Store/.github/workflows/deploy.yml`), and the deploy job requires `build-images` to succeed (ADC, Store), so nothing rolls out. The baseline that justified the flip: all eleven chiseled images
   scanned 0 OS and 0 dotnet-core CRITICAL/HIGH on the v1.277.0 deploys. Every leg is still scanned,
   re-tagged unchanged images included, and `ignore-unfixed: true` stays.
3. **The two exits, and the cost accepted.** A finding is cleared by bumping the base-image digest
   to a patched one, or by accepting a specific CVE in a repo-root `.trivyignore` with a written
   justification and a review date (the comment beside each step, ADC, Store). An infrastructure failure of the action itself (an ACR pull, a
   vulnerability-database download) now also blocks a deploy; the remedy is re-running the failed
   job, not bypassing the gate.

## Revision (2026-11-23)

Re-verified against current source. The three build decisions, decision 4's shared-runtime entrypoint, the
digest pin, `USER $APP_UID` in all eleven images, the per-image `matrix.changed` gate, the two-import re-tag,
the PR-only SBOM, the sha-addressed deployment, the `conferenceMode` sizing and the port topology all read as
recorded. What moved is the image shape in ADC (the ADR-141 dual framework line), the SDK version, the
restore-layer copy and the analyzer switch on `main`. The live sections also still described the report-only
Trivy posture that Revision (2026-11-04) superseded; they now state the gate. The earlier Revision sections
keep the posture they recorded on their dates, including Revision (2026-11-04) item 1, which named
`10.0-noble-chiseled-extra` as the base of all eleven final stages.

1. **ADC builds one of two framework lines per image.** `ARG MMCA_NET=net11.0`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Dockerfile`) selects
   `base-net11.0` on `aspnet:11.0-resolute-chiseled-extra` or `base-net10.0` on
   `aspnet:10.0-noble-chiseled-extra` through `FROM base-${MMCA_NET}`, and sets
   `ENV MmcaNet` in the build stage, so an ADC file has six `FROM` lines where Store's has four
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Dockerfile`). The deploy
   workflow feeds the value from its `runtime` input (`MMCA.ADC/.github/workflows/deploy.yml`, build argument). ADC production therefore runs the 11.0 runtime; only its net10.0
   line shares Store's 10.0 runtime digest. Context and Runtime postures now say so.
2. **Every image builds on `sdk:11.0`**, one digest in all eleven files
   (`.../MMCA.ADC.Conference.Service/Dockerfile`, `.../MMCA.Store.Sales.Service/Dockerfile`);
   Store still targets net10.0 and runs on the 10.0 runtime.
3. **ADC pushes `latest` from the production line only.** The `tags:` block adds `latest` only when
   `MMCA_NET == 'net11.0'` (`MMCA.ADC/.github/workflows/deploy.yml`), so a
   net10.0 rollback build pushes the sha tag alone, and the layer cache ref carries the line. Store pushes both tags on every build
   (`MMCA.Store/.github/workflows/deploy.yml`) under one cache ref per image.
4. **ADC locks against the selected line's lock file.** Five of the six ADC images (the four
   services and the Gateway) copy both `packages.lock.json` and `packages.net10.0.lock.json`
   (`.../MMCA.ADC.Conference.Service/Dockerfile`, `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Dockerfile`);
   UI.Web copies only `.csproj` files, because its two projects keep no lock file
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Dockerfile`). And `MMCA.ADC/Directory.Build.props` points `NuGetLockFilePath` at the second on net10.0. The
   nine-of-eleven locked restore inventory holds: Store Gateway, Store Catalog, Identity and
   Sales, ADC Gateway, ADC Conference, Engagement, Identity and Notification;
   unlocked by design, ADC UI.Web and Store UI.Web.
5. **The service images no longer copy all of `Source/` before restore.** They copy only the project
   and lock files with `COPY --parents` (`.../MMCA.ADC.Conference.Service/Dockerfile`, `.../MMCA.Store.Sales.Service/Dockerfile`) under a pinned `# syntax=docker/dockerfile:1.29.0`
   directive (in all seven service files), then the full tree after restore (Store), so a source-only edit leaves the restore layer cached. The Trade-offs bullet that called
   the cache coarse is rewritten to the current cost.
6. **The image publish skips analyzers on `main`.** Publish passes `-p:RunAnalyzers=$RUN_ANALYZERS`
   (`.../MMCA.ADC.Conference.Service/Dockerfile`, default `true`), and the workflow sets
   it to `false` on `main` (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`) because the pull-request jobs already ran the
   analyzers on the same tree. Decision 2 no longer says analyzer gating runs inside publish.
7. **The live sections state the gating scan.** Runtime postures, the last Trade-offs bullet, the
   last Rationale bullet and the ADR-064 entry in Related described the report-only scan as current.
   Source has no `continue-on-error` on either step (ADC
   `MMCA.ADC/.github/workflows/deploy.yml`, Store
   `MMCA.Store/.github/workflows/deploy.yml`), and the deploy job proceeds only when
   `build-images` succeeded (ADC, Store).
8. **The ACR purge and SBOM details.** Both registries purge with
   `acr purge --filter '.*:.*' --ago 3d --keep 3 --untagged` and trim the layer cache with a second
   line (`--filter 'buildcache:.*' --ago 1h --keep 10 --untagged`; `MMCA.ADC/infra/foundation.bicep`, `MMCA.Store/infra/foundation.bicep`). The SBOM
   step runs the shared MMCA.Common `cyclonedx-sbom` composite action pinned to the v1.313.0 release
   commit and fails on a missing or empty BOM (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`).
9. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)

Re-verified against current source. The three build decisions, decision 4's shared-runtime entrypoint, the
digest-pinned base images, `USER $APP_UID` in all eleven images, the ReadyToRun split (nine yes, two no), the
per-image `matrix.changed` gate, the two-import re-tag, the PR-only SBOM, the gating Trivy scan on every leg,
the `conferenceMode` sizing (0.25 / 0.5Gi baseline, 0.5 / 1Gi scaled, 1.0 / 2Gi Identity) and the Bicep port
topology all read as recorded. What moved is the locked-restore inventory, the way the deployment and the scan
address an image, the ACR purge and the Notification image's base stage (it now also exposes its 8082 probe
port under a three-line port comment, `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Dockerfile`).
The earlier Revision sections keep the posture they recorded on their dates, including the "nine of eleven"
table and the "no, by design" rows of Revision (2026-09-10) and item 4 of Revision (2026-11-23).

1. **Eleven of eleven build-stage restores are locked.** Both web-host images now pass
   `--locked-mode` (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Dockerfile`; `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Dockerfile`, which records
   that the former NETSDK1124 opt-out no longer reproduces) and copy each project's lock files beside
   its `.csproj` (ADC UI.Web, both lines' files; Store UI.Web). The
   `RestorePackagesWithLockFile=false` opt-out is gone: `MMCA.ADC/Directory.Build.props` sets it to
   `true` for every project (UI.Web and UI.Web.Client named in the comment), and no Store
   UI project overrides it. All six ADC images therefore copy both `packages.lock.json` and
   `packages.net10.0.lock.json`. The other nine restores hold: Store Gateway
   `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Dockerfile`, Store Catalog, Identity and Sales, ADC Gateway `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Dockerfile`, ADC Conference,
   Engagement and Identity, ADC Notification
   `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Dockerfile`. The publish restore stays
   unlocked in every image, as Revision (2026-09-10) recorded. `NuGetLockFilePath` on the net10.0 line
   is set at `MMCA.ADC/Directory.Build.props`.
2. **Both consumers deploy and scan by digest, not by the sha tag.** Each `build-images` leg resolves
   the `sha256` digest this run produced (the build's reported digest, or the one the re-tag import
   wrote), fails on a malformed one, and hands it to the deploy job as a one-line artifact (ADC
   `MMCA.ADC/.github/workflows/deploy.yml`, Store
   `MMCA.Store/.github/workflows/deploy.yml`). Trivy scans `...@<digest>` (ADC, Store), and the deploy job's `image_ref()` builds every image reference from that digest
   and refuses to deploy one with no pinned digest (ADC, Store). The commit
   sha tag is still pushed (ADC, Store) and re-tagged, but only as the lookup key for
   the digest. Runtime postures and Context now say so; the Revision (2026-11-23) phrase
   "sha-addressed deployment" no longer describes the pipeline.
3. **The ACR purge is three steps per registry.** The image step names only the image repositories
   (`--filter 'mmca-adc-.*:.*' --ago 3d --keep 3 --untagged`, `MMCA.ADC/infra/foundation.bicep`; `--filter 'mmca-.*:.*'`, `MMCA.Store/infra/foundation.bicep`), a `buildcache` tag unused for 30
   days is dropped (ADC, Store), and untagged cache manifests are trimmed (`--ago 1h
   --keep 10 --untagged`, ADC, Store). The rationale (`MMCA.ADC/infra/foundation.bicep`)
   is that the earlier `'.*:.*'` filter also matched `buildcache`, so the 3-day rule kept stale cache
   tags and could purge a live one.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)

Re-verified against current source. The three build decisions, decision 4's shared-runtime entrypoint, the
per-image `matrix.changed` gate, the two-import re-tag that keeps `latest` alive, `latest` pushed only by the
net11.0 line, the BuildKit `secrets:` input, the per-line cache ref, the digest-addressed deployment and scan,
the gating Trivy scan on every leg, the PR-only SBOM, the `conferenceMode` sizing (0.25 / 0.5Gi baseline, 0.5
/ 1Gi scaled, 1.0 / 2Gi Identity) and the Bicep port topology all read as recorded. Store references were not
part of this pass.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)

Re-verified against current source. The three build decisions, decision 4's shared-runtime entrypoint, the
digest-pinned chiseled bases, the non-root user in all eleven images, the `conferenceMode` sizing (0.25 /
0.5Gi baseline, 0.5 / 1Gi scaled, 1.0 / 2Gi Identity) and ADC's Bicep port topology all read as recorded. What
moved is one explicit directive the record did not mention, the instruction order in Store's final stages, and
two port statements that did not hold for all eleven images. Context, Decisions 3 and 4 and Runtime postures
are updated in place.

1. **Every final stage declares `HEALTHCHECK NONE`.** ADC Conference, Engagement and Identity
   `Dockerfile`, ADC Notification, ADC Gateway, ADC UI.Web, Store services, Store Gateway, Store UI.Web. The
   chiseled base has no shell or HTTP client to run a check, and Container Apps ignores the
   instruction and uses the probes in Bicep, so the behavior is unchanged: the directive states the
   absence instead of leaving it unset.
2. **`USER $APP_UID` is not the last instruction before the entrypoint in Store.** Store places
   `HEALTHCHECK NONE` after `USER`
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Dockerfile`); ADC places it before
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Dockerfile`). Runtime postures
   now says so. The process runs as the same non-root user either way.
3. **The Gateway and web-host images expose 8080 alone.** Decision 4 gave 8080 and 8081 for every
   image; that holds for the seven service images only. The other four have one listener for traffic
   and probes (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Dockerfile`, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Dockerfile`, `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Dockerfile`, `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Dockerfile`). Context lists the difference too.
4. **Notification is not the only mixed-profile service.** Store Sales also serves h2c gRPC on 8081
   behind an `http` ingress on 8080 (`MMCA.Store/infra/main.bicep`). It has no
   separate probe listener: its probes use 8080. Decision 4 now names both services,
   and gives the Store Identity and Catalog ports.
5. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)

Re-verified against current source for the layer-cache statement in Context only. No decision, runtime posture
or rationale changed: both consumers still cache layers in their own registry with `mode=max`. The wording of
ADC's cache key was imprecise and is corrected in place.

1. **ADC's cache ref is per image and per framework line.** Context said one ref per framework line, which
   reads as one cache shared by all six images. The `cache-from` and `cache-to` inputs of the build step use
   `buildcache:<image>-<MMCA_NET>` (`MMCA.ADC/.github/workflows/deploy.yml`), so each image keeps its own
   cache on each line, and a net10.0 rollback build neither reads nor overwrites the production line's layers.
   Store builds one line and uses `buildcache:<image>` (`MMCA.Store/.github/workflows/deploy.yml`).
