# ADR-123: Speaker-Published Session Materials

## Status
Accepted (2026-09-12). Extends [ADR-045](045-managed-file-storage-and-avatars.md) from images to
documents: the framework gains a document content sniffer, a blob-name sanitizer and stored response
headers, and ADC gains a `SessionAsset` aggregate that uses them. ADR-045's avatar-only scope
statement ("no other managed uploads exist") is superseded by this record. Revised 2026-10-01 (the upload-options overload is abstract and the template then enabled on-upload malware scanning by default, reversed 2026-10-28; see Revision below). Revised 2026-10-06: all three delete paths schedule blob removal inside the delete's transaction, so there is no post-commit tail. Revised 2026-10-07: anchors refreshed after the v1.233.0 release. Revised 2026-10-21: the file upload action now runs a claim-level pre-check that refuses a caller with neither a speaker_id claim nor the manage capability before the handler (the per-session decision stays in the handler), and anchors were refreshed. Revised 2026-10-26: the Azure storage implementation now lives in the MMCA.Common.Azure adapter and the S3 and GCS adapters implement the same abstract options overload, and anchors were refreshed. Revised 2026-10-28: the template now writes Defender for Storage, on-upload malware scanning included, off by default as a 2026-10-26 cost decision, the parameter switches the whole plan, and scanning also needs a subscription-level plan only the subscription owner can enable, so Part 5 and the scanning trade-off were rewritten and anchors refreshed. Revised 2026-11-23: the gateway's path-scoped body-size raise is now a dedicated YARP route with a per-route MaxRequestBodySize rather than Program.cs code, the duplicated-literal trade-off counts the gateway and UI.Web copies, and anchors were refreshed. Revised 2026-12-06: Part 5 no longer claims an account-scoped data-plane grant in the template covers the session-assets container (the template declares none; bootstrap-identities.ps1 grants Storage Blob Data Contributor per identity and per container), the UI.Web literal's test is named correctly as SameOriginApiProxySettingsTests, and anchors were refreshed. Revised 2026-12-08: anchors refreshed after the template's storage, data-plane comment and Defender settings blocks and the identifier alias moved. Revised 2026-12-18: anchors refreshed after the Conference host, the Bicep template, the identity bootstrap script and two delete command files shifted lines. Revised 2027-01-01: the materials list runs under its own output-cache policy, which neither answers a speaker or a privileged reader from the shared entry nor stores into it, upload cleanup also covers a storage call that reports failure, the two statements that every other Conference write or controller is purely attribute-gated are narrowed, and Part 5 drops a note about a template comment that has been corrected.

## Context
A speaker finishes a talk and forty people want the deck. Until now ADC's only answer was
`Session.ResourceLinks`, a free-text field imported from Sessionize: the speaker types URLs into
Sessionize, a refresh overwrites whatever was there (BR-48), and an attendee gets an unordered,
unvalidated paragraph rendered as plain text. Nothing is hosted, nothing is ordered, nothing
survives a link rotting, and a speaker who has a PDF rather than a public URL has nowhere to put it.

[ADR-045](045-managed-file-storage-and-avatars.md) already built managed blob storage, so the
storage half of the problem looks solved. It is not, and the reason is the part of that record that
does the security work. An avatar is safe because it is **re-encoded pixel by pixel**: decode,
strip all metadata, write a fresh JPEG, so only pixels survive and a polyglot or an EXIF payload
dies in the transcode. A slide deck cannot be treated that way. A `.pptx` that comes out of a
re-encoder is either byte-identical to what went in or it is a broken file, so the bytes are stored
as the user supplied them and the defence has to be a **gate at the door** instead of a transform.
There was no such gate in the framework: `ImageContentSniffer` knows image signatures and nothing
else.

Two smaller gaps came with it. A user-supplied file name is part of a blob name and therefore part
of a URL, and nothing in the framework reduced one to a safe segment. And `IFileStorageService`
stored bytes plus a content type, which is all an avatar needs, but a document also needs the
response headers that decide whether the browser renders it or saves it, and under what name.

On the ADC side the modelling question was where the material hangs. `Session` is the most
re-imported entity in the system and already owns three child collections (`SessionSpeakers`,
`SessionQuestionAnswers`, `SessionCategoryItems`). The authorization question was newer: most
other Conference writes are capability-gated, the exceptions being the attendee feedback answers
(owned by whoever wrote them) and a speaker's edit of their own profile (BR-214), and none of those
shapes can express "the speaker of this session, and only that session".

## Decision
**Session materials are a separate Conference aggregate, written by the session's own speakers or by
an organizer, stored in a public-read container under an unguessable blob name, and admitted only by
a framework-level content gate that reads the real bytes.** Six parts carry that.

**1. `SessionAsset` is its own aggregate, not a child of `Session`.**
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/SessionAssets/SessionAsset.cs`, where the
reasoning is given.) It carries `EventId` and `SessionId` as plain foreign keys with **no navigation
properties** (the relationships are declared without navigations at
`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/SessionAssets/SessionAssetConfiguration.cs`),
so a Sessionize refresh walking `Session` cannot see them and cannot overwrite them. One aggregate covers both
kinds, `File` and `Link`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/SessionAssets/SessionAssetKind.cs`), because
the public page renders them as one ordered list and they differ only in which optional columns carry a value;
the pairing rule (a file must carry a blob name, a link must not) is a domain invariant
(`.../SessionAssetInvariants.cs`). The identifier is a **server-minted GUID** rather than the module's usual
database integer
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`,
minted at `SessionAsset.cs`), because the id is a path segment of a public blob name and a sequential one
would let anyone who downloaded a single asset walk the container. The asset URL is validated as an absolute
`http` or `https` URL in the domain (`SessionAssetInvariants.cs`), so a `javascript:` or `data:` value is
refused once rather than sanitized at each render site.

**2. Authorization is capability OR ownership, decided in the handlers.** A caller may manage a session's
materials if they hold `conference:session-assets:manage`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Authorization/ConferencePermissions.cs`,
granted to Organizer through the full Conference set and to ContentEditor through the ContentManagement set;
the grants are declared once in
`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Authorization/ConferencePermissionGrants.cs`,
applied by the service at `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/DependencyInjection.cs`
and by the token-minting Identity host at
`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Authorization/TokenPermissionGrants.cs`, per
`ConferencePermissionGrants.cs`) **or** if their token's `speaker_id` claim is among the session's current,
non-deleted speakers. The second leg is data, not a capability, so no attribute can express it: the
controller's write actions inherit a plain class-level `[Authorize]`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/SessionAssets/SessionAssetsController.cs`)
and every handler re-asks `SessionAssetAccessService`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/SessionAssets/SessionAssetAccessService.cs`,
the decision), which reads the session's own `SessionSpeakers` rows. The file upload action alone adds a
claim-level pre-check that refuses a caller holding neither a `speaker_id` claim nor the capability before its
handler runs (`SessionAssetsController.cs`); it settles no per-session question, and the link, update and
delete actions have none. Reading the speaker list rather than the asset's `UploadedBySpeakerId` is
deliberate: a co-speaker can fix a colleague's typo, and a speaker removed from the session loses the right
immediately without any row being rewritten.

**3. The anonymous read applies the public-session rule and answers empty, not 404.** The list
action is `[AllowAnonymous]` (`SessionAssetsController.cs`), because it is part of the public session
page, and output-cached under its own policy, `ConferenceCacheTags.SessionAssetsPolicy`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Caching/ConferenceCacheTags.cs`,
registered in `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`). The entry still
carries the sessions tag, which is the tag every successful asset write evicts. A caller who
cannot see the session gets an **empty list**
(`.../SessionAssets/UseCases/GetBySession/GetSessionAssetsHandler.cs`), so a guessed session id
cannot confirm that an unannounced talk has materials. Visibility reuses the same BR-49 status
allow-list every other public read uses, plus BR-108's published-event rule
(`SessionAssetAccessService.cs`). A speaker or a privileged reader sees more than the public
projection, so they are never answered from the shared cache entry and never stored into it:
`SessionAssetsOutputCachePolicy` turns off both lookup and storage for any caller with a `speaker_id`
claim
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Caching/SessionAssetsOutputCachePolicy.cs`),
and the shared policy it wraps does the same for the bypass roles and for holders of
`conference:session-assets:manage`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/PublicEndpointOutputCachePolicy.cs`). The
action also turns storage off itself for those callers, as a second guard
(`SessionAssetsController.cs`).

**4. Document safety is a framework gate, not an ADC one.** Three additions to MMCA.Common, all
under `MMCA.Common.Application/Interfaces/Infrastructure/Storage/`:

- **`DocumentContentSniffer`** (`DocumentContentSniffer.cs`) accepts pdf, pptx, docx, xlsx, zip,
  txt and md, and only when the **bytes and the extension agree** (`Detect`, with a memory
  overload); the
  client-declared content type is never consulted, so a `.pdf` name over zip bytes and an executable
  renamed to `.docx` are both refused. Office Open XML is the interesting case, because every one of
  those three formats is a zip: the sniffer requires the zip signature **and** a `[Content_Types].xml`
  entry at the package root, reads **entry names only** (opening an entry
  stream is what a zip bomb waits for), and bails out of an archive declaring more than 4096 entries. Text formats must decode as NUL-free UTF-8. The canonical MIME
  type the sniffer returns is what gets stored, so the type a browser is later served is derived from
  the bytes.
- **`BlobNames.SanitizeFileName`** (`BlobNames.cs`) reduces a user-supplied name to
  `A-Z a-z 0-9 . _ -`, collapses runs of dots so no `..` can appear, trims leading and trailing
  separators, lower-cases the extension and bounds the length, falling back to `file` when nothing
  survives.
- **`FileUploadOptions`** (`FileUploadOptions.cs`) carries the `Content-Disposition` and
  `Cache-Control` headers stored **with the blob**, built by `Attachment` or `Inline`
  with RFC 6266 / RFC 5987 encoding of the user-facing file name. They are delivered through a new
  `UploadAsync` overload that is **abstract** (`IFileStorageService.cs`), so every implementation
  must declare it rather than inherit a default that dropped the options (the null default declares it and
  fails with not-configured, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Storage/NullFileStorageService.cs`). Each
  cloud adapter implements it, stores the headers with the object, and forwards its three-argument
  overload to it with `FileUploadOptions.None`: `AzureBlobFileStorageService` in MMCA.Common.Azure
  writes them onto `BlobHttpHeaders`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Storage/AzureBlobFileStorageService.cs`, headers, forward), `S3FileStorageService` in MMCA.Common.Aws
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Storage/S3FileStorageService.cs`, headers, forward) and `GcsFileStorageService` in MMCA.Common.Gcp
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Storage/GcsFileStorageService.cs`, headers, forward).

ADC's upload handler sniffs first and stores the canonical type
(`.../SessionAssets/UseCases/UploadFile/UploadSessionAssetHandler.cs`), and picks the
disposition by format: a PDF is `inline`, so it opens in the browser's own viewer, and everything
else is `attachment`, both with an immutable one-year `Cache-Control` that is
safe precisely because a blob name carries a fresh asset id and therefore never changes content.

**5. Storage reuses ADR-045 with its own container, and downloads go straight to the blob.** The Conference
service registers the same `AddAzureBlobFileStorage`
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`) against a new **public-read
`session-assets` container** on the existing storage account (`MMCA.ADC/infra/main.bicep`, container name
injected). The template declares no data-plane role assignment for it, or for any container: the deploy
identity lacks `roleAssignments/write` (ADR-061), so `MMCA.ADC/scripts/security/bootstrap-identities.ps1`
grants Storage Blob Data Contributor per identity and per container, the Conference identity on
`session-assets` alone (template comment in `main.bicep`). The blob name is
`{eventId}/{sessionId}/{assetId}/{sanitized-file-name}` (`UploadSessionAssetHandler.cs`), which is what makes
a public container acceptable: the GUID segment is unguessable, so holding one asset URL reveals nothing about
any other. Attendees download from blob storage directly, as they already do for avatars, with no API proxy
and no CDN in front. Where storage is not configured, the null default stands and an upload fails with
`SessionAsset.StorageNotConfigured` while links keep working, which is the local-dev posture. Microsoft
Defender for Storage, on-upload malware scanning included, is switched as a whole by the bicep parameter
`enableSessionAssetMalwareScanning`, **defaulting to false** since 2026-10-26 as a cost decision
(`MMCA.ADC/infra/main.bicep`). The settings resource is declared unconditionally and writes both the plan's
`isEnabled` and `malwareScanning.onUpload.isEnabled` from that parameter, so the default actively writes the
plan off instead of leaving an earlier plan running under an incremental deploy; when it is on, the per-GB
scanning cost is bounded by a 50 GB monthly cap. The parameter alone does not give scanning: its description
records that on-upload scanning never activated on this subscription because it needs the subscription-level
DefenderForStorageV2 plan, which only the subscription owner can enable, and says to set it true only together
with that plan. The content gate is the control; malware scanning, where enabled, is defence in depth behind
it.

**6. Blob removal is an internal command scheduled in the delete's transaction.** Deleting the row and
deleting the bytes are two different systems, so the second is scheduled as the durable internal command
`Conference.DeleteSessionAssetBlob.v1`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/SessionAssets/UseCases/DeleteSessionAssetBlob/DeleteSessionAssetBlobInternalCommand.cs`)
on [ADR-114](114-internal-commands-durable-job-queue.md)'s queue, mirroring what Identity already does for
avatars. Four paths schedule it: an asset delete
(`.../SessionAssets/UseCases/Delete/DeleteSessionAssetHandler.cs`, before the save; the command is
`ITransactional`, `DeleteSessionAssetCommand.cs`), a session delete
(`.../Sessions/UseCases/Delete/DeleteSessionHandler.cs` opens the transaction, `OnDeletingAsync` soft-deletes
the assets in the same save, and schedules their blobs), an event delete
(`.../Events/UseCases/Delete/DeleteEventHandler.cs` opens the transaction, assets loaded, blobs scheduled
before the save, cascading through `EventCascadeDeletionDomainService.CascadeDelete` which now takes the
event's assets as a fifth collection,
`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/EventCascadeDeletionDomainService.cs`),
and an upload that did not end in a committed row: storage reported a failure (it can keep the bytes and
still do so), the aggregate refused the row, or the upload, the sort-order read or the save threw
(`UploadSessionAssetHandler.cs`). The three delete paths schedule **inside** the delete's transaction, before
its save, so the internal-command row commits with the soft-delete or not at all: the processor only sees it
once the delete has committed, so a rolled-back delete never removes a file its row still points at, and a
scheduling failure fails the delete, which rolls back, rather than committing it without the file's removal.
There is no post-commit tail. Only the upload-orphan path schedules outside a transaction, from
`ScheduleOrphanCleanupAsync` (`UploadSessionAssetHandler.cs`), and only it logs a blob that could not be
scheduled as one that must be removed by hand.

**Limits.** 50 MB per file and at most 10 live assets per session, both stated once on `SessionAssetLimits`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/SessionAssets/SessionAssetLimits.cs`),
alongside the accepted-extension allow-list that the browser file picker and the server share; the per-session
cap is enforced by a grouped count at `SessionAssetAccessService.cs`. The transport cap is the file size plus
64 KB of multipart headroom (`SessionAssetLimits.cs`), because a file at exactly the limit is otherwise
refused by Kestrel with a bare 413 before the friendly validation error can run; the controller applies it
with `[RequestSizeLimit]` (`SessionAssetsController.cs`). The YARP gateway terminates the request before the
service sees it, so the body-size raise there is **path-scoped to `/SessionAssets/file` alone**: that path has
its own route, `conference-session-assets-file`, which carries YARP's per-route `MaxRequestBodySize` and wins
over the `/SessionAssets` catch-all with `Order` -1
(`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`), not a global raise: every other route keeps its
default budget. Both gateway routes are anonymous, as every gateway route is. The UI.Web same-origin proxy
raises its own cap for that one path too, also path-scoped but by a different mechanism: its
`MaxRequestBodySizeByPath` entry (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json`) is read by
MMCA.Common's `SameOriginApiProxyEndpoint`, which sets `IHttpMaxRequestBodySizeFeature` per matching request
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyEndpoint.cs`,
assignment).

**UI.** Speakers and organizers manage a session's materials through
`Conference.UI/Pages/SessionAssets/SessionAssetsPanel.razor`, hosted on both the speaker dashboard
and the organizer session detail page; attendees see them through
`SessionAssetsDownloadList.razor`, rendered on
`Conference.UI/Pages/Public/Sessions/PublicSessionDetail.razor` beneath the existing resource links.

**Visibility is immediate.** An asset appears as soon as its session is publicly visible; there is no
embargo, no separate publish step and no "materials posted" notification. A speaker who uploads
early is publishing early, which is the behaviour speakers asked for and the one that needs no state
machine.

**`Session.ResourceLinks` stays.** It is Sessionize-sourced, it is rendered exactly as before, and
assets are a separate ordered list beneath it (BR-116b). Migrating free text into structured rows
would mean parsing prose that a refresh can rewrite at any time.

## Rationale
Four alternatives were weighed.

**A child collection on `Session`.** The obvious DDD answer, and wrong for this entity. `Session` is
imported from Sessionize and re-imported on every refresh, which overwrites matched entities (BR-48),
so material authored here would sit inside the one aggregate in the module that a sync is licensed to
rewrite. It already owns three collections, so a fourth would be loaded by every handler that touches
a session for any reason. Making assets their own aggregate costs two denormalized foreign keys and
an explicit cascade in the delete handlers, and buys immunity from the refresh plus a read path that
touches one table.

**Proxying downloads through the API.** A controller action that streams the blob would let the
server re-check authorization per download and hide the storage URL. Rejected on both halves: there
is **no authorization requirement on reads** (a public session's materials are public by definition,
which is the whole point of publishing them), so the check it would perform is one that always
passes, and every megabyte would then be paid for twice, once out of storage and once out of the
container app, with the app's request timeout and memory now sitting in the path of a 50 MB transfer
on conference-venue wifi. The unguessable blob name is what protects a not-yet-public asset, and it
protects it without a hop.

**An ADC-local sniffer, skipping a Common release.** Tempting, because the feature is ADC's and a
framework release is a heavier step than a module file. Rejected because the thing being written is a
**security gate**, and a security gate that lives in one consumer is a security gate the next
consumer writes again, slightly differently. Store has document-shaped uploads ahead of it (invoices,
product manuals) and MMCA.Helpdesk's ticket attachments are the same problem verbatim. One sniffer,
one test suite, one place to fix a format quirk, and the extension cost is bounded: the sniffer and
`BlobNames` are dependency-free static classes, `FileUploadOptions` is a dependency-free sealed record
(`FileUploadOptions.cs`), and the `UploadAsync` overload is abstract, so every implementation must
declare it rather than inherit a default that silently dropped the headers (`IFileStorageService.cs`).

**Embargo until the session ends (deferred, not rejected).** Holding materials back until a talk
finishes is a real request from organizers who do not want the deck read instead of the talk
attended. It is deferred rather than decided: it needs a per-event policy, a clock the public read
consults, and an answer for what a speaker sees in the meantime, which is a state machine this
feature does not need to exist. The current rule is the simple one, assets follow the session's own
visibility, and the embargo can be added later as a filter on a read that is already centralized in
one access service.

Two further follow-ups are recorded as deferred, not decided: a per-event embargo window (above) and
an attendee "materials posted" notification on a bookmarked session.

## Trade-offs
- **The container is public-read, so a URL is a credential.** Anyone holding a blob URL can fetch it,
  forever, with no session and no referrer check. That is accepted for the same reason ADR-045
  accepted it for avatars: this content exists to be downloaded by anonymous visitors. The
  unguessability lives entirely in the GUID path segment, so anything that leaks a URL (a speaker
  pasting it into a public chat before the session is announced) leaks the file.
- **Bytes are stored as uploaded, so the gate is the only defence.** Unlike an avatar, nothing about
  a stored deck has been transformed, so a payload the sniffer's format rules admit is a payload the
  container serves. The sniffer bounds the format, not the content; Defender for Storage exists for
  exactly that residue, but the template writes it off by default as a cost decision
  (`MMCA.ADC/infra/main.bicep`), and on-upload scanning also needs a
  subscription-level plan only the subscription owner can enable, so the posture the
  template deploys is format-checked but not malware-scanned.
- **Blob cleanup is eventually consistent.** Every delete path commits the blob-removal row with the
  delete, but the processor runs it later, so between the commit and the queue's next tick the file
  is still fetchable by anyone holding its URL. A delete whose row cannot be scheduled fails and rolls
  back; only an upload-orphan blob that cannot be scheduled is logged as needing removal by hand,
  and there is no reconciler that walks the container looking for blobs with no row.
- **The gateway carries a duplicated literal.** The Gateway references no Conference assembly, so its
  50 MB plus 64 KB body limit is a literal in its route configuration rather than
  `SessionAssetLimits.MaxRequestBytes` (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`),
  and `RouteMapTests` pins it against its own restated constant, written as the expression
  `50L * 1024 * 1024 + 64 * 1024` (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs`, asserted). The UI.Web proxy holds the same
  literal (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json`), tied to the constant itself
  by `MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/SameOriginApiProxySettingsTests.cs`. The real
  enforcement is the service-side attribute, but four values have to be changed together: the
  constant, the gateway literal, the gateway test's restated constant and the UI.Web literal (whose
  test fails otherwise). The gateway's reasoning comment also restates the number
  (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`).
- **Two authorization shapes now live in one module: rules an attribute states, and rules that depend
  on data.** Most Conference write actions are readable from their attributes; these are not, because
  half their rule is data. They are not the only
  exception: the speaker self-edit compares the `speaker_id` claim with the route id in the action
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Speakers/SpeakersController.cs`,
  `UpdateAsync`), and the feedback answer updates and deletes check row ownership in their handlers
  (for example `UpdateSessionQuestionAnswerHandler.cs`). Session materials are the only Conference
  writes whose right comes from the session's speaker rows; in the Engagement module, live-poll
  management and audience-question moderation use the same basis
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/Services/LivePollAuthorization.cs`,
  `CanManage`). The handlers are the authority
  for the per-session decision and the controller stamps the claim; the one thing it decides itself
  is a claim-level pre-check on the file upload, which refuses a caller holding neither a
  `speaker_id` claim nor the manage capability before the 50 MB buffer, the sniff and the handler run
  (`SessionAssetsController.cs`). It does not stop the upload being buffered: MVC form binding
  has already spooled the multipart body to a temp file before the action runs, and refusing earlier
  needs a claim-level policy evaluated before binding, which the source records as a follow-up. That split is correct and is also the kind of thing a
  reviewer scanning attributes will miss. The architecture test that pins the anonymous surface names the list
  action explicitly for that reason.
- **A speaker can publish to the public web with no review.** The capability model deliberately gives
  a session's speakers the same authority an organizer has over that session. The counterweights are
  the format gate, the size and count caps, and soft-delete, which lets an organizer take material
  down without losing the record that it existed.

## Revision (2026-10-01)
Two parts of the decision changed. The options-carrying `IFileStorageService.UploadAsync` overload is no
longer a default interface member: it is abstract
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Storage/IFileStorageService.cs`),
recorded as a breaking change in MMCA.Common v1.210.0 (`MMCA.Common/CHANGELOG.md`) because the default
implementation dropped the options, and `AzureBlobFileStorageService` now forwards its three-argument overload
to the options overload (`AzureBlobFileStorageService.cs`). The Rationale sentence on the extension cost now
says so, and describes `FileUploadOptions` as a sealed record (`FileUploadOptions.cs`). On-upload malware
scanning now defaults to on in the template (`MMCA.ADC/infra/main.bicep`, resource, cap), because the deploy
identity's Contributor role was verified to cover the settings write; only the cost reason remains and the cap
bounds it. Production does not match the template: an `az rest` GET of the storage account's
`defenderForStorageSettings/current` (api-version 2022-12-01-preview) on 2026-10-01 returned `isEnabled=true`
and `overrideSubscriptionLevelSettings=true` but `malwareScanning.onUpload.isEnabled=false` with
`capGBPerMonth=-1`; that read is the evidence for the deployed state. The grants are now declared in the
Shared project (`ConferencePermissionGrants.cs`) and applied by both the Conference service and the Identity
host. The "UI slice" note is removed because both components are wired into three pages
(`SpeakerDashboard.razor`, `SessionDetail.razor`, `PublicSessionDetail.razor`).

## Revision (2026-10-06)
- Part 6 and the "Blob cleanup is eventually consistent" trade-off are corrected: all three delete
  paths now schedule `Conference.DeleteSessionAssetBlob.v1` inside the delete's transaction, before
  its save (`DeleteSessionAssetHandler.cs`, `DeleteSessionHandler.cs` and `DeleteEventHandler.cs`), and a scheduling failure fails and rolls back the
  delete. There is no post-commit tail; only the upload-orphan path schedules outside a transaction
  and logs an unscheduled blob for removal by hand (`UploadSessionAssetHandler.cs`).
- The code references in this ADR were re-checked against the source.
- Every live-section anchor was re-verified against current source this pass (permissions,
  Conference service registration, bicep container, grant and scanning resource, Gateway body-size
  raise, delete handlers).

## Revision (2026-10-07)
Re-verified against current source. The decision, the six parts, the limits and the trade-offs are unchanged,
and the template still enables on-upload scanning with the 50 GB cap while the recorded production read
(2026-10-01) is not re-checked here.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The decision, the six parts, the limits and the template's on-upload
scanning default with the 50 GB cap are unchanged, and the recorded production read (2026-10-01) is not
re-checked here. One trade-off wording moved.

1. The "Two authorization shapes" trade-off no longer says the controller only stamps the claim. The
   file upload action runs a claim-level pre-check (M213) that answers `SessionAsset.Forbidden` to a
   caller holding neither a `speaker_id` claim nor the manage capability, before the size check, the
   format sniff and the handler
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/SessionAssets/SessionAssetsController.cs`).
   The per-session decision stays in the handlers through `SessionAssetAccessService.cs`. The
   pre-check runs after MVC form binding has already buffered the multipart body to a temp file; a
   claim-level policy evaluated before binding is a recorded follow-up (`SessionAssetsController.cs`),
   so the trade-off states that residual. Part 2 of the decision now names the same pre-check; the link,
   update and delete actions carry none.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The decision, the six parts, the limits, the trade-offs and the template's
on-upload scanning default with the 50 GB cap are unchanged, and the recorded production read (2026-10-01) is
not re-checked here. Part 4 now names every storage adapter.

1. Part 4 no longer places `AzureBlobFileStorageService` in MMCA.Common.Infrastructure: it lives in
   the MMCA.Common.Azure adapter
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Storage/AzureBlobFileStorageService.cs`), and
   two more adapters implement the abstract options overload the same way, forwarding their
   three-argument overload with `FileUploadOptions.None` and storing both headers with the object:
   `S3FileStorageService` in MMCA.Common.Aws
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Storage/S3FileStorageService.cs`, overload, headers) and `GcsFileStorageService` in MMCA.Common.Gcp
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Storage/GcsFileStorageService.cs`, overload, headers).
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision, parts 1 to 4 and 6, the limits and every trade-off
but one are unchanged. The template's Defender for Storage default moved, so Part 5 and the "Bytes
are stored as uploaded" trade-off are rewritten. The 2026-10-01 statements that on-upload scanning
defaults to on and that the Contributor role covers the write, the 2026-10-07 statement that the
template still enables on-upload scanning, and the 2026-10-21 and 2026-10-26 statements that the
on-upload scanning default is unchanged no longer hold.

1. The template no longer enables on-upload malware scanning by default:
   `enableSessionAssetMalwareScanning` defaults to false (`MMCA.ADC/infra/main.bicep`), recorded
   in its description as a 2026-10-26 cost decision. The parameter now switches the whole
   Defender for Storage plan as well as on-upload scanning: the settings resource is declared
   unconditionally, and `isEnabled` and `malwareScanning.onUpload.isEnabled` both follow it, so false actively writes the plan off on an incremental deploy. The 50 GB cap stays. Part 5 no longer says the deploy identity's
   Contributor role covers the settings write: the current resource comment and the
   parameter description carry no such justification.
2. Part 5 now states that the parameter alone does not give scanning: its description records that
   on-upload scanning needs the subscription-level DefenderForStorageV2 plan, which only the
   subscription owner can enable, and says to set it true only together with that plan.
   The "Production diverges from the template" sentence is removed from Part 5 and the trade-off,
   because the template itself now writes scanning off; the 2026-10-01 production read stays in
   that revision and is not re-checked here.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The decision, the six parts, the per-file and per-session limits, the
template's Defender for Storage default (off) and the 50 GB cap are unchanged. The gateway's body-size raise
moved from code into route configuration, so the Limits paragraph and the duplicated-literal trade-off are
rewritten. The 2026-10-26 statement that the raise lives in the gateway's `Program.cs` no longer holds.

1. The gateway no longer raises the body cap in `Program.cs`, which holds no session-asset code. The
   raise is a dedicated YARP route, `conference-session-assets-file`, matching `/SessionAssets/file`
   alone with `Order` -1 so it wins over the `/SessionAssets` catch-all and carrying the per-route
   `MaxRequestBodySize` 52494336
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`, reasoning); both
   routes are anonymous. It is still path-scoped, not global. The UI.Web same-origin
   proxy raises its own cap for the same path through its `MaxRequestBodySizeByPath` setting
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json`), which
   `SameOriginApiProxyEndpoint.cs` applies per request.
2. The "duplicated literal" trade-off now names the four values that move together: the constant
   (`SessionAssetLimits.cs`), the gateway literal (`appsettings.json`, restated in its comment)
   pinned by `RouteMapTests` against its own restated constant
   (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs`), and the UI.Web literal
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json`), which
   `MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/SameOriginApiProxyBodySizeTests.cs` ties to
   `SessionAssetLimits.MaxRequestBytes` directly. Part 2 also names where the Identity host applies
   the grants (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Authorization/TokenPermissionGrants.cs`).
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision, the limits, the template's Defender for Storage default
(off) with the 50 GB cap and the gateway's dedicated upload route are unchanged. Part 5's data-plane grant
changed on 2026-12-02 and one test file was misnamed. The account-scoped grant the 2026-11-23 list cites no
longer exists.

1. Part 5's grant moved out of the template (ADC #392, 2026-12-02). Until then the template declared an
   account-scoped Storage Blob Data Contributor assignment covering the `session-assets` container; that
   change removed it. The template now declares no data-plane role assignment: the deploy identity lacks
   `roleAssignments/write` (ADR-061), so its comment hands the grants to the operator script
   (`MMCA.ADC/infra/main.bicep`), and `MMCA.ADC/scripts/security/bootstrap-identities.ps1` grants that role
   per identity and per container, the Conference identity on `session-assets` alone. The app-setting comment
   at `main.bicep` still describes the old account-scoped grant (source comment drift).
2. The "duplicated literal" trade-off names the real UI.Web test: the tie to
   `SessionAssetLimits.MaxRequestBytes` is in
   `MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/SameOriginApiProxySettingsTests.cs` (config key); no `SameOriginApiProxyBodySizeTests.cs` exists. The gateway test's restated constant is
   the expression `50L * 1024 * 1024 + 64 * 1024`
   (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/RouteMapTests.cs`, asserted).
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision, the six parts, the limits, the trade-offs, the template's
Defender for Storage default (off) with the 50 GB cap and the per-identity, per-container data-plane grants in
the operator script are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The audited claims hold in substance: the public-read container, the
per-identity, per-container data-plane grants in the operator script, the template's Defender for Storage
default (off) with the 50 GB cap, and the durable blob-removal command are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The decision, parts 1, 2 and 4, the limits, the public-read container, the
per-identity, per-container data-plane grants and the template's Defender for Storage default (off) with the
50 GB cap are unchanged. The list's cache policy (Part 3) and the upload cleanup (Part 6) changed, two
comparisons with the rest of the module were too broad, and one source-comment note in Part 5 no longer
applies. The recorded production read (2026-10-01) is not re-checked here.

1. Part 3 no longer says the list is cached under the sessions policy. It has its own,
   `ConferenceCacheTags.SessionAssetsPolicy`, registered in
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs` as `SessionAssetsOutputCachePolicy`.
   A caller with a `speaker_id` claim, a bypass role or `conference:session-assets:manage` skips both
   cache lookup and cache storage; the earlier text named storage only. The controller's own storage-off
   line stays as a second guard, and the entry still carries the sessions tag that asset writes evict.
2. Part 6 widens the upload path. `UploadSessionAssetHandler.HandleAsync` also schedules the blob's removal
   when the storage call itself reports a failure or throws, because the bytes may have been kept. The
   count of four paths is unchanged.
3. The Context and the "Two authorization shapes" trade-off no longer say that every other Conference
   write is capability-gated or that every other controller is readable from its attributes. The speaker
   self-edit (`SpeakersController.UpdateAsync`) and the attendee feedback answers
   (`UpdateSessionQuestionAnswerHandler.cs`) also decide on data, so the trade-off now names its two
   shapes as attribute-stated rules and data-dependent rules. Within Conference, session materials are
   the only writes whose right comes from the session's speaker rows; Engagement's live polls and
   question moderation use the same basis (`LivePollAuthorization.cs`).
4. Part 5 drops the sentence about an app-setting comment that described an account-scoped grant. The
   comment in `MMCA.ADC/infra/main.bicep` now says the template declares no grant and points at
   `bootstrap-identities.ps1`, which closes the source comment drift the 2026-12-06 list records.

## Related
[ADR-045](045-managed-file-storage-and-avatars.md) (the storage abstraction, the image path this
record is the document sibling of, and the avatar-only scope statement this supersedes),
[ADR-114](114-internal-commands-durable-job-queue.md) (the durable queue the blob deletions ride),
[ADR-119](119-restrict-delete-by-default.md) (why the two foreign keys do not cascade in the
database, leaving the cascade to the delete handlers),
[ADR-020](020-permission-based-authorization.md) (the capability registry the manage permission joins),
[ADR-035](035-optimistic-concurrency.md) (the `If-Match` contract the asset update honors),
[ADR-005](005-soft-delete-vs-erasure.md) (the soft-delete lifecycle the asset rows follow),
[ADR-109](109-feature-by-folder-convention.md) (the aggregate-per-folder layout the new files follow).
