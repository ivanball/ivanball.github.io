# ADR-150: Authenticated Origin on Background Hops (a Signed Identity on Messages and Rows)

## Status
Accepted (2026-12-18). Released in MMCA.Common v1.343.0 (`MMCA.Common/CHANGELOG.md:229`, the
origin-signing entry at `:261`; adoption steps at `MMCA.Common/UPGRADING.md:415-440`).
Revised 2026-12-24 (MMCA.Common v1.353.0): the AppHost side of signing is framework code and each app's
local copy is gone; see Revision (2026-12-24).
Revised 2026-12-24 (MMCA.Common v1.354.0): an event handled in the process that raised it hands its origin on in
memory, unsigned; see Revision (2026-12-24): in-process dispatch.

## Context
Work that leaves the request that caused it still has to run as that request's caller. Three hops do
this: a broker message, an outbox row ([ADR-003](003-outbox-dual-dispatch.md)) and an internal-command
row ([ADR-114](114-internal-commands-durable-job-queue.md)). Each carries the user id, roles,
permission claims, tenant and correlation id
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs:15-19`), and the receiving
side rebuilds a principal and a tenant from them before any handler runs (`:220-265`). An event handled in the process
that raised it is not a hop and is not signed (see the Revision (2026-12-24) on in-process dispatch).

- **The carried identity was trusted as written.** Anyone able to publish to the broker or write to one
  of those tables could run a handler as any user, permission set and tenant (STRIDE-S-001/T-001,
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigner.cs:14-18`).
- **Work is in flight when a host upgrades.** Messages and rows written by the previous version carry no
  signature, and they have to drain (`.../Messaging/OriginSigning/OriginSigningSettings.cs:17-23`).
- **Services share the broker.** A publisher that does not sign sends messages the others refuse once
  they enforce (`OriginSigningSettings.cs:21-22`).

Below, `OriginSigning/` is `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/`.

## Decision
1. **Sign the origin when it is written, verify it before it is restored.** `OriginSigner` computes an
   HMAC-SHA256 (`OriginSigning/OriginSigner.cs:188`) written as `v1.{keyId}.{mac}`, the MAC in base64url
   (`:93`), and compares in fixed time (`:159`). The input is length-prefixed, so a value cannot be
   shifted into its neighbor (`:28-29`, `:203-207`).
2. **The signature binds the identity to its subject.** It covers the hop, the message or row id, the
   event or command type, a SHA-256 of the body or payload, the user id, roles, permissions, view-as
   claims, tenant and correlation id (`OriginSigner.cs:169-186`, built at
   `OriginSigning/OriginEnvelope.cs:58-72` and `:85-104`). A signature therefore does not verify on
   another message, row or hop (`OriginEnvelope.cs:13-14`, `OriginSigning/OriginHop.cs:3`).
3. **An origin that carries nothing is neither signed nor checked.** With no user, roles, permissions,
   view-as claims or tenant, the restored context is anonymous whatever the signature says
   (`OriginEnvelope.cs:40-52`, `OriginSigner.cs:86`, `:106`). A correlation id alone does not count.
4. **The signature travels with the origin, with no schema change.**
   - Broker: the `MMCA-Origin-Signature` header
     (`MMCA.Common/Source/Core/MMCA.Common.Shared/Messaging/MessageHeaders.cs:49`), stamped last over the
     final headers and body
     (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMessageBus.cs:91-96`).
   - Rows: a `sig` member inside the existing `UserPermissions` value (`.../Context/OriginClaims.cs:28-32`,
     `:81-85`), stamped on every added outbox and internal-command row by one save interceptor
     (`.../Persistence/Interceptors/OriginSigningSaveChangesInterceptor.cs:47-94`), registered after the
     domain-event interceptor so the rows that one adds are signed too
     (`.../Persistence/DbContexts/ApplicationDbContext.Model.cs:43-47`).
5. **Three modes, `Permissive` by default** (`OriginSigning/OriginSigningSettings.cs:34`), bound from
   `MessageBus:OriginSigning` (`:28`).

   | Mode | Signs | Unsigned or failed origin |
   | --- | --- | --- |
   | `Off` | No | Restored as it arrives (`OriginSigning/OriginSigningMode.cs:9-10`) |
   | `Permissive` | When a key is configured | Restored, with a Warning and a count (`:12-17`) |
   | `Enforce` | Yes | Refused, from `EnforceAfterUtc` on; before it, as `Permissive` (`:19-25`) |

   With no key, `Permissive` signs and checks nothing (`OriginSigner.cs:65`).
6. **A refused message is dead-lettered; a refused row runs without its captured identity.** The broker pipeline
   returns a dead-letter disposition with reason `origin-unverified` before any handler or retry
   (`.../Messaging/Consumers/BrokerReceivePipeline.cs:50`, `:125-135`). An outbox or internal-command row
   goes through `AmbientOrigin.RestoreRow`, which then restores only the correlation id: no captured user,
   roles, permissions or tenant (`AmbientOrigin.cs:302-308`; callers
   `.../Persistence/Outbox/Processing/OutboxProcessor.Dispatch.cs:128-139` and
   `.../Persistence/InternalCommands/Processing/InternalCommandProcessor.cs:444`, `:600`). The scope is
   then tenantless for an internal command (`InternalCommandProcessor.cs:440`, `:599`) and for an outbox
   row on a shared target. An outbox row on a per-tenant database target keeps that target's tenant, set
   when the scope is opened (`OutboxProcessor.Dispatch.cs:117-121`,
   `.../Persistence/DataSources/TenantDataSourceTargets.cs:110-113`) and left in place by the restore
   (`AmbientOrigin.cs:323-327`). Each refusal logs one Error (`OriginSigner.cs:119-123`, `:234-237`).
7. **The grace window ends at a fixed instant.** `EnforceAfterUtc` is compared with the clock on every
   check (`OriginSigner.cs:77-79`), so enforcement starts with no restart and no second deployment
   (`OriginSigningSettings.cs:17-20`); null enforces at once (`:38`). It must be a literal: a value
   computed at deploy time reopens the window on every deployment (`:38-39`).
8. **Internal commands queued before the upgrade are signed once inside the window.** At process start,
   and only while the window is open, the processor signs pending unsigned rows due at or after the cutoff
   (`.../Persistence/InternalCommands/Processing/InternalCommandProcessor.OriginSigning.cs:24-38`,
   `:66-82`). Rows due earlier drain unsigned inside the window (`:20-21`).
9. **Rotation is by key id.** Every configured key verifies and `CurrentKeyId` names the one that signs
   (`OriginSigningSettings.cs:11-14`, `OriginSigner.cs:58-61`, `:144`). An operator adds the new key,
   moves `CurrentKeyId`, and removes the old key once nothing signed with it can still be pending
   (`MMCA.Common/UPGRADING.md:435-436`). A token signing key must not be reused here;
   that rule is guidance, not a check (`OriginSigningSettings.cs:14`).
10. **A bad configuration stops the host; a missing one warns.** Options validation runs at start
    (`OriginSigning/OriginSigningRegistration.cs:27-31`) and refuses a key under 32 characters, a malformed
    key id, a `CurrentKeyId` that names no key, and `Enforce` with no key
    (`OriginSigning/OriginSigningSettingsValidator.cs:17-39`). Outside Development, a host that uses a
    broker or drains internal commands with signing inactive logs one startup Warning
    (`OriginSigning/OriginSigningNoticeService.cs:20-35`; registered at
    `.../MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:107` and
    `DependencyInjection.Jobs.cs:187`).
11. **Every check is counted.** `mmca.origin.verifications` on the `MMCA.Common.OriginSigning` meter is
    tagged `hop`, `outcome` (verified, unsigned, malformed, unknown-key, mismatch) and `action` (accepted,
    rejected) (`OriginSigning/OriginSigningMetrics.cs:12`, `:16-25`). The Aspire service defaults export it
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:72`).

**Gates.** An altered identity header and an unsigned message claiming a user are dead-lettered with no
handler call
(`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/OriginSigning/BrokerOriginSigningTests.cs:48`,
`:62`). A change to the user, roles, permissions, tenant, correlation id, payload, subject id, type
or hop fails verification (`OriginSignerTests.cs:36`, `:51`, same folder), as does a changed view-as actor or
a dropped view-as marker (`:82-92`). Altered and unsigned rows lose their identity
(`.../Persistence/InternalCommands/Processing/InternalCommandOriginSigningTests.cs:67`, `:84`;
`.../Persistence/Outbox/Processing/OutboxOriginSigningTests.cs:77`, `:94`). `OriginSigner` is one of the
reviewed key-holding types the cryptography rule allows
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Cryptography/CryptographyUsageTests.cs:31-32`).

## Rationale
- **Verification sits where identity is restored.** Both row processors share `RestoreRow`, and every
  broker transport delivers through one pipeline ([ADR-118](118-message-transport-library-policy.md)), so
  a new transport inherits the check.
- **Retrying cannot help a forged message.** It is refused before the retry loop because no retry can make
  the origin genuine (`BrokerReceivePipeline.cs:125-127`).
- **A refused row keeps its correlation id.** The id carries no authority and still links the trace
  (`OutboxOriginSigningTests.cs:90`).
- **One deployment is enough.** The keys, `Enforce` and the future cutoff ship together
  (`OriginSigningSettings.cs:17-20`), and the metric shows before the cutoff whether two services hold
  different keys (`MMCA.Common/UPGRADING.md:430-431`).

## Trade-offs
What the signature does not protect:

- **An anonymous origin.** A message or row that carries no identity is not checked, its body included
  (`OriginSigner.cs:104-109`, `BrokerOriginSigningTests.cs:93`). A party with write access can still make a
  handler run anonymously on a payload it chose.
- **A refused row still runs.** It loses its identity, not its payload (`AmbientOrigin.cs:307`). A handler
  that checks neither user nor tenant does its work, and so does one that checks only the tenant when the
  outbox row sits in a per-tenant database, where the target's tenant stays resolved
  (`OutboxProcessor.Dispatch.cs:117-121`, `AmbientOrigin.cs:323-327`).
- **Replay.** The signed input has no timestamp or nonce (`OriginSigner.cs:169-186`), so an exact copy of a
  signed message verifies again. Duplicate suppression belongs to the consumer inbox
  ([ADR-021](021-consumer-inbox-idempotency.md)).
- **A holder of the key.** The key is symmetric and shared by every service on the broker or database
  (`MMCA.Common/UPGRADING.md:423-426`), so one compromised service can sign an origin for any of them.
- **Fields outside the envelope.** The trace and redelivery-count headers and a row's schedule and retry
  state are not inputs (`OriginEnvelope.cs:62-71`, `:85-94`).
- **The grace window.** Until the cutoff a forged origin runs with a Warning, and the pass in step 8 signs
  any unsigned internal command already queued for after it: the window trusts unsigned rows by design
  (`InternalCommandProcessor.OriginSigning.cs:21-22`).

Operational costs:

- **Key sets must match.** A service with a different key fails every origin from the others
  (`MMCA.ADC/infra/main.bicep:2612-2613`).
- **Removing a key too early refuses genuine work.** Anything still pending under it reads as
  `unknown-key` (`OriginSigner.cs:144-147`).
- **Outbox rows have no counterpart to step 8.** The pass reads only internal commands
  (`InternalCommandProcessor.OriginSigning.cs:66`), so an unsigned outbox row that carries an identity and
  is still pending at the cutoff is dispatched without it.

## Alternatives rejected
Each of these is named and refused in source, which gives the reason but no date.

- **A cutoff computed at deploy time.** It reopens the grace window on every deployment
  (`OriginSigningSettings.cs:38-39`, `MMCA.ADC/infra/main.bicep:2625-2626`).
- **A key generated on every deployment.** It rotates the key each time and fails every message still in
  flight (`MMCA.ADC/infra/main.bicep:2615-2616`, `MMCA.Store/infra/main.bicep:2167-2168`).
- **A signing call at each row writer.** The domain-event capture, both event buses, the command scheduler
  and any row a host adds all pass through a save, so one interceptor covers them
  (`OriginSigningSaveChangesInterceptor.cs:17-19`).

## Consequences
- **MMCA.ADC** gives Identity, Conference, Engagement and Notification one shared key, `Enforce` and the
  literal cutoff `2026-12-12T18:00:00Z` (`MMCA.ADC/infra/main.bicep:2627-2639`, applied at `:2735`, `:3046`,
  `:3205`, `:3384`).
- **MMCA.Store** does the same for Catalog, Sales and Identity with its own key and the same cutoff
  (`MMCA.Store/infra/main.bicep:2176-2188`, applied at `:2541`, `:2700`, `:2870`).
- **Both deploy workflows create the key only when it is absent**, and the template only references it
  (`MMCA.ADC/.github/workflows/deploy.yml:2181-2194`, `MMCA.Store/.github/workflows/deploy.yml:1887-1897`),
  as [ADR-061](061-runtime-secret-management.md) records. With per-app identities an operator creates and
  grants it before the first deploy (`MMCA.ADC/infra/OPERATIONS.md:994-1030`).
- **Both AppHosts enforce locally** with a generated, persisted key, through the framework's
  `AddOriginSigningKey` and `WithOriginSigning`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/OriginSigningExtensions.cs:48`, `:72`; called at
  `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:243-248` and
  `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:267-271`). A fitness test in each
  repo pins the key on every broker app, the literal cutoff and the AppHost copy of it
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/Deployment/BackgroundHopDeploymentTests.cs:29`,
  `:47`, `:138`; `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/Deployment/BackgroundHopDeploymentTests.cs:28`,
  `:46`, `:120`).
- **MMCA.Helpdesk** ships no deployment. Its AppHost hands the web host a generated key, `Enforce` and
  the same literal cutoff (`MMCA.Helpdesk/Source/Hosting/MMCA.Helpdesk.AppHost/Program.cs:86-96`). Tests pin
  the generated key, its id and the mode, not the cutoff
  (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Hosting/AppHostOriginSigningTests.cs:24`,
  `:48`); the template drops them when scaffolded without Aspire
  (`MMCA.Helpdesk/.template.config/template.json:537-540`). An app built from it supplies its own key
  (`MMCA.Helpdesk/README.md:157-168`).
- **Watch** `mmca.origin.verifications`: after the cutoff a non-zero `unsigned` or `mismatch` rate is the
  signal to look at (`OriginSigning/OriginSigningMetrics.cs:19-20`).

## Revision (2026-12-24)
The signing decision is unchanged. ADC and Store each kept the same AppHost class that generated the key and
wrote the signing settings on every service. That code now ships once, in `MMCA.Common.Aspire.Hosting`
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/OriginSigningExtensions.cs`):

1. **`AddOriginSigningKey()`** adds the key as a generated secret parameter, persisted to the AppHost's user
   secrets (`:48-58`). Its default name is the one both apps already used, so adopting it regenerates no
   developer key (`:30-34`).
2. **`WithOriginSigning(key, enforceAfter)`** sets the key under the id `local`, the mode `Enforce` and the
   cutoff (`:72-86`). The cutoff stays the app's argument, because it has to equal the one its template
   deploys; each repo's `BackgroundHopDeploymentTests` still compares the two.
3. **`WithoutAnonymousRateLimit()`** turns off a service's anonymous per-address window (`:93-98`), which the
   removed classes also did. [ADR-019](019-rate-limiting.md) owns why the services run without it.

An AppHost adds one key and chains `WithOriginSigning` on every service that publishes, consumes or drains.
The setting names are pinned to the option types they bind to by the framework's own tests
(`MMCA.Common/Tests/Hosting/MMCA.Common.Aspire.Hosting.Tests/Signing/OriginSigningExtensionsTests.cs:48`,
`:69`). MMCA.Helpdesk still writes the settings by hand. Production is not affected: the templates set their
own.

## Revision (2026-12-24): in-process dispatch
MMCA.Common v1.354.0. The signing decision and its three hops are unchanged.

1. **A fourth place hands an origin on.** While an event is handled in the process that raised it, the scopes its
   handlers open get the tenant and correlation id of the scope that saved
   (`AmbientOrigin.PublishSaver`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs:372-379`).
   The values are read from that scope and stay in memory. Nobody with access to the broker or to a table can change
   them, so there is nothing to sign or to verify.
2. **The user.** In a web request none is handed on, and the handler's scope reads the request's own principal. Inside a
   hop the user of the scope that saved is handed on, which for the hop's own scope is the restored one
   (`AmbientOrigin.cs:365-377`).
3. **A refused row stays refused.** Its scope has no captured user or tenant, so an event it raises hands on neither. A
   row in a per-tenant database hands on that database's tenant, as Decision 6 describes.
4. Anchors into `AmbientOrigin.cs` and `TenantDataSourceTargets.cs` are refreshed.

## Related
[ADR-003](003-outbox-dual-dispatch.md) (the outbox rows whose captured context is verified before dispatch),
[ADR-021](021-consumer-inbox-idempotency.md) (the inbox, consulted only after the origin verifies),
[ADR-061](061-runtime-secret-management.md) (the vault reference that delivers the key),
[ADR-073](073-multi-tenancy-model.md) (a refused row's captured tenant is not restored; a per-tenant outbox
target keeps its own),
[ADR-087](087-broker-poison-message-handling.md) (dead-lettering, including messages refused
before any handler runs),
[ADR-114](114-internal-commands-durable-job-queue.md) (the job queue whose rows restore the caller's context),
[ADR-118](118-message-transport-library-policy.md) (the one receive pipeline every transport delivers through),
[ADR-149](149-crypto-agility-for-token-signing.md) (rotation by key id for token signing, with separate keys).
