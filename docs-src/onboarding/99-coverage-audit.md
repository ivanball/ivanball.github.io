# Phase 4, Coverage Audit

This audit reconciles the written guide against the mechanically-extracted inventory, logs every
deliberate exception, verifies the grouping/ordering rules, proves all 34 rubric categories are
explained, and lists what could not be determined from source. All counts are reproducible from
`Tools/invtool/` (`classify.ps1`, `plan.ps1`, `verify.ps1`). Sections 1 to 6 describe the guide as it
is now; the dated regeneration notes in section 1 are a log, and each one is true of its own date only.

---

## 1. Coverage reconciliation

| Quantity | Count | Source |
|----------|------:|--------|
| `.cs` files scanned | 6,625 | `00-inventory.md` |
|, in-scope | 6,400 | |
|, generated/excluded | 225 | logged exception section 2.1 |
| Type declaration rows (incl. partial-class fragments) | 9,839 | `00-inventory.md` |
| **Distinct type nodes (partials collapsed)** | **9,492** | the master checklist |
| -> mapped to a functional group | 9,492 | `classify.ps1` (0 unmapped) |
| -> individually sectioned (named in a chapter) | 4,562 | `verify.ps1` |
| -> rolled up by project (G25 test classes) | 4,930 | logged exception section 2.2 |
| `###` sections written across 29 chapters | 4,445 | covering the 4,562 (sibling families share a section, section 2.3) |
| Chapter overviews written | 29 | one per group |

**Cross-check result** (2026-12-25 pass): `verify.ps1` confirms **0** of the 4,562 individually-sectioned
types are missing from their group chapter: every one is named in a `###` heading or in a table cell of
its own. 9,492 = 4,562 individually sectioned + 4,930 rolled up. Nothing is dropped and nothing is
double-counted (each type maps to exactly one group).

> **Caveat on what `verify.ps1` proves.** Its coverage check matches the bare type name, as a heading or
> as a whole table cell; a type named only in passing does not count. Two types that share a name inside
> one chapter satisfy the check together, so it can miss a gap between them. It also proves that every
> full file path names a tracked file, that every in-guide link lands on a heading the site renders, and
> that no page carries a source line number. It proves nothing about whether a sentence is true: that
> takes a reading of the source, and the latest note below says what the last full reading covered.

> **Regeneration note (re-verified against current source, polyglot-persistence update).** This audit
> was regenerated after the **polyglot-persistence framework enhancement** (MMCA.Common commit
> `74c0372`, [ADR-018](https://ivanball.github.io/docs/adr/018-polyglot-persistence.html)) and the matching ADC change. The net change since the previous pass (**+25**
> distinct nodes: 1,826 → 1,851) is:
> - **G03 (+3):** the cross-source specification helper, `CrossSourceSpecification` + its
>   `ParameterReplacer` (Application layer) and the new `InlineSpecification<T,TId>` (Domain layer)
>   that resolve a related principal's keys and filter by foreign-key `IN`, so a predicate stays
>   translatable when the principal lives in a different physical data source.
> - **G07 (+1):** the unified engine-aware `EntityTypeConfiguration<T,TId>` base (declares its engine
>   via `[UseDataSource]`); the three `…SQLServer/Sqlite/Cosmos` bases are now thin shims over it.
> - **G18 (+1 net):** ADC Conference's public-session filter was refactored from the cross-source-unsafe
>   `PublicSessionSpecification` (removed) to `GetPublicSessionFilterQuery` + `GetPublicSessionFilterHandler`
>   built on `CrossSourceSpecification`.
> - **G25 (+20):** the polyglot test suites (`CrossSourceSpecificationTests`, `SpecificationFitnessTests`,
>   `CosmosConfigurationPortabilityTests`, `DatabaseInitializationExtensionsTests`, plus fixtures) and the
>   shared `SpecificationConventionTestsBase` + the opt-in `SpecificationsDoNotNavigateToOtherEntities`
>   fitness rule, against the removed `PublicSessionSpecificationTests`.
>
> The Aspire hosting API was also renamed (`WithDataSource` → `WithSQLServerDataSource`, plus new
> `WithCosmosDataSource`/`WithSqliteDataSource`), and ADRs 011–018 (which post-date the first build) are
> now cross-referenced where their patterns are taught.

> **Regeneration note (re-verified against current source, permission-authorization + TimeProvider
> update).** This audit was regenerated again after the **permission-based authorization** mechanism
> (MMCA.Common commit `bc6c5d7`, released v1.80.0) and ADC's adoption of it (commit `ac5b175`), together
> with a framework-wide move off ambient `DateTime.UtcNow` to an injected `TimeProvider`. The net change
> since the polyglot pass (**+16** distinct nodes: 1,851 → 1,867) is:
> - **G08 (+9):** the Common permission mechanism, `IPermissionRegistry` / `PermissionRegistry` /
>   `PermissionRegistryBuilder` / `AuthClaimTypes` (Shared) and `HasPermissionAttribute` /
>   `PermissionAuthorizationHandler` / `PermissionPolicy` / `PermissionPolicyProvider` /
>   `PermissionRequirement` (API). `AuthorizationExtensions` gained `AddPermissions`, and `RoleNames`
>   gained `ContentEditor`.
> - **G17 (+1):** ADC's `ConferencePermissions` capability catalog (Conference.Shared).
> - **G23 (+2):** ADC's `IdentityPermissions` catalog (Identity.Shared) and the `AuthenticationValidators`
>   parameter object (Identity.Application) that keeps `AuthenticationService` under the constructor-arity
>   ceiling. `UserRole` gained `ContentEditor`.
> - **G25 (+4):** the new permission tests, `PermissionRegistryTests`, `PermissionAuthorizationHandlerTests`,
>   `PermissionPolicyProviderTests` (Common), and `ConferencePermissionGrantsTests` (ADC).
>
> TimeProvider adoption changed signatures without adding types: `TokenService` (G08),
> `UserNotification.MarkAsRead` + the two notification read handlers (G10), `Event.RecordSessionizeRefresh`
> (G17), `RefreshFromSessionizeHandler` (G18), and `AuthenticationService` (G23) now take or inject the
> clock. [ADR-019](https://ivanball.github.io/docs/adr/019-rate-limiting.html) (layered rate limiting) was added to the ADR set (001–019) and is cross-referenced where
> rate limiting is taught (G08/G12).

> **Regeneration note (re-verified against current source, v1.83.0 full drift sweep).** This audit was
> regenerated again at **framework v1.83.0** (MMCA.Common `b9a6a28`; MMCA.ADC `17dce5a`; FACTS.md is the
> source of truth for the version / 13-package / 23-ADR figures). The net change since the permission pass
> (**+2** distinct nodes: 1,867 to 1,869) is entirely in **G25 (+2):** `FixedTimeProvider` (the injected-`TimeProvider`
> test clock in `MarkAllNotificationsReadHandlerTests.cs`) and `RateLimitPartitionTests`
> ([ADR-019](https://ivanball.github.io/docs/adr/019-rate-limiting.html)). Both are per-project test types
> and roll up by project (768 to 770), so the individually-sectioned count is unchanged at 1,099. No type was
> added, removed, or regrouped outside G25.
> - **Two moved declaration citations** were re-verified and corrected: `BaseDomainEvent`
>   (`MMCA.Common/Source/Core/MMCA.Common.Domain/DomainEvents/BaseDomainEvent.cs` to, an `<remarks>`
>   block now documenting the creation-time `DateOccurred` default as a deliberate choice, comment-only, >   commit `b99f46c`) and `OpenApiEndpointExtensions`
>   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/OpenApiEndpointExtensions.cs` to),
>   which gained an opt-in **Scalar OpenAPI UI** helper (`MapCommonScalarUi`, behind the non-production guard,
>   commit `706df4d`); the G12 section now documents it.
> - **Four ADRs finalized since the last pass (020-023) are now cross-referenced** where their patterns are
>   taught. The code for all four predated the last guide pass (the types were already in the baseline), so
>   the sections existed but did not yet cite the ADRs: **[ADR-020](https://ivanball.github.io/docs/adr/020-permission-based-authorization.html)** (permission authorization) in G08 (the
>   permission-policy sections + the `IPermissionRegistry`/`PermissionRegistry`/`PermissionRegistryBuilder`
>   registry), **[ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)** (consumer inbox idempotency) in G04 (the `IInboxStore`/`EfInboxStore`/`InboxMessage`
>   sections), **[ADR-022](https://ivanball.github.io/docs/adr/022-browser-session-cookie-auth.html)** (browser session-cookie auth) in G08 (the session-cookie subsystem), and **[ADR-023](https://ivanball.github.io/docs/adr/023-security-response-headers.html)**
>   (security response headers + pluggable CSP) in G16 (`SecurityHeadersMiddleware`/`ICspPolicyProvider` in
>   `MMCA.Common.Aspire`) and G24 (ADC's `BlazorCspPolicyProvider`).
> - **G08 unit repack (no content lost).** Re-running `plan.ps1` repartitioned G08's sections units: the
>   session-cookie (`MMCA.Common.API.SessionCookies`) and permission (`MMCA.Common.API.Authorization`)
>   namespaces shifted the level-ordered packing, so G08 was re-authored across five units (p00 overview +
>   p01 to p04, 49 `###` sections) to restore the twelve session-cookie sections and re-home the JWT/token/DTO/
>   registry sections without any drop or duplicate (`verify.ps1`: 0 missing; no new same-name-collision
>   headings). The G25 per-project rollup (`-p07`) was reconciled to **770**, correcting four pre-existing
>   undercounts (`MMCA.Common.Shared.Tests` 18 to 19, `MMCA.Common.API.Tests` 37 to 40,
>   `MMCA.Common.Application.Tests` 133 to 134, `MMCA.ADC.Conference.API.Tests` 13 to 14). Scope note: `build/facts`
>   (the new FACTS.md generator in the MMCA.Common repo root) is build tooling, not framework/app source, and
>   is excluded from the inventory by the same rule as `Tools/invtool`.

> **Regeneration note (re-verified against current source, v1.93.0 full drift sweep).** Regenerated at
> **framework v1.93.0** (MMCA.Common `3e72bfa`; MMCA.ADC `89d8439`; FACTS.md is the source of truth for the
> version / 13-package / **34-ADR (001-034)** figures). Net change since the v1.83.0 pass: **+41** distinct
> nodes (1,869 → 1,910), individually-sectioned 1,099 → **1,137**, rolled-up 770 → **773**, `###` sections
> 883 → **931**. The change is **+73 added, 9 removed (all G25 test renames/consolidation), 0 regrouped**,
> clustered around the post-v1.83 ADRs (`verify.ps1`: 0 missing; rubric 34/34):
> - **i18n / multi-locale ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html), supersedes [ADR-011](https://ivanball.github.io/docs/adr/011-single-locale-i18n.html)).** Server-side edge error localization keyed by
>   `Error.Code`: **G12 (+5)** `ErrorLocalizer` / `IErrorLocalizer` / `ErrorResourceSource`
>   (`MMCA.Common.API/Localization/`), `ErrorResources` (`MMCA.Common.API/Resources/ErrorResources.cs`),
>   and `SupportedCultures` (`MMCA.Common.Shared/Globalization/SupportedCultures.cs`, re-homed from the
>   `Shared`-to-G08 catch-all into G12 beside the edge localizer via a new classifier rule). Per-module
>   localized error resources: **G20 (+1)** `ConferenceErrorResources`, **G22 (+1)** `EngagementErrorResources`,
>   **G23 (+1)** `IdentityErrorResources`. Culture bootstrap + forwarding in **G15**: `MmcaCultureBootstrap`,
>   `CultureDelegatingHandler`, `SharedResource`, the `IUserPreferenceReader/Writer` + `ApiUserPreferenceReader/Writer`
>   pair, `UserPreferences` / `UserPreferencesRequest` (`MMCA.Common.UI/`).
> - **Day/Dark theme ([ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html)).** **G15** `ThemeService` (`MMCA.Common.UI/Services/ThemeService.cs`) plus the
>   per-user preference plumbing above; **G23 (+6)** `ChangePreferences{Command,Handler,Request}` /
>   `GetUserPreferences{Query,Handler}` / `UserPreferencesResponse` persist `PreferredCulture` / `PreferredTheme`.
>   *Honest adoption note:* the `AddUserPreferences` EF migration is **not yet applied to the production ADC /
>   Store Identity databases**, so the Profile preferences endpoint errors in prod until it is (stated in G23).
> - **PII redaction (§30 / [ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)).** **G02 (+2)** `PiiRedactor` + its private nested `RedactableProperty`
>   (`MMCA.Common.Domain/Privacy/PiiRedactor.cs`, commit `b2b0aae`) mask `[Pii]`-marked members for
>   log/telemetry-safe output; a new classifier rule routes `MMCA.Common.Domain.Privacy.*` to G02 beside the
>   existing `PiiAttribute` / `IAnonymizable`.
> - **G25 (+12 net, 874 total).** New reusable/fitness infra sectioned in full: `LocalizationResourceTestsBase`
>   + `TranslationCompletenessTests` ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) resx parity), `PiiErasureContractFitnessTests` + `DataSubjectSample`
>   (§30/[ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)), `SliceCohesionTests`/`SliceCohesionTestsBase` (§5 VSA), `MarkupSnapshot`/`MarkupSnapshotResult`
>   (§28), `ConstructorDependencyCountTests` / `FormsConventionTests` / `FrameworkVersionConsistencyTests`. New
>   **`MMCA.Common.Benchmarks`** project (4 BenchmarkDotNet types: `SpecificationBenchmarks` / `SampleItem` /
>   `MinValueSpec` / `ActiveSpec`, §12 perf smoke) added to the per-project rollup. The 9 removed are G25 renames
>   (`OrganizerSpeaker*Tests` / `SpeakerProfileTests` / `AttendeeBookmarkEdgeCaseTests` → `CrossService*`;
>   `IntegrationTestBase` / `*Fixture` / `*Collection` / `TestWebApplicationFactory` consolidated).
> - **ADRs 024-034 are now cross-referenced** where their patterns are taught even when they added no type
>   (their code predated the baseline): **[ADR-024](https://ivanball.github.io/docs/adr/024-push-notifications.html)** (two-channel notifications) in G10, **[ADR-025](https://ivanball.github.io/docs/adr/025-startup-warmup-readiness.html)** (startup
>   warm-up/readiness) in G16, **[ADR-026](https://ivanball.github.io/docs/adr/026-caching-strategy.html)** (two-tier caching) in G09, **[ADR-029](https://ivanball.github.io/docs/adr/029-authentication-brute-force-protection.html)** (brute-force protection) /
>   **[ADR-032](https://ivanball.github.io/docs/adr/032-password-hashing.html)** (password hashing) / **[ADR-033](https://ivanball.github.io/docs/adr/033-resource-ownership-authorization.html)** (resource-ownership, `OwnerOrAdminFilter`/`OwnershipHelper`,
>   Store-adopted) in G08, **[ADR-030](https://ivanball.github.io/docs/adr/030-startup-sole-migrator.html)** (startup sole-migrator) in G07/G12, **[ADR-031](https://ivanball.github.io/docs/adr/031-feature-flag-management.html)** (feature-flag management)
>   and **[ADR-034](https://ivanball.github.io/docs/adr/034-generic-entity-query-layer.html)** (generic entity controllers + dynamic query contract) in G12/G03. The primer's ADR table was
>   extended 019 → 034 and its §27 note rewritten ([ADR-011](https://ivanball.github.io/docs/adr/011-single-locale-i18n.html) → [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)), with a new §20 day/dark-theme note ([ADR-028](https://ivanball.github.io/docs/adr/028-dark-theme-mode.html)).
> - **Pipeline governance changes** (classifier/extractor, in the uncommittable workspace `Tools/invtool`): one
>   new prefix rule `Domain.Privacy → G02`, one `Shared.Globalization → G12` (SupportedCultures), `Benchmarks → G25`
>   test-detection, and an extractor exclusion of `build/facts` (the FACTS.md generator) so `FactsGenerator` no
>   longer leaks into the inventory. Cycles 13 → **14** (a new G25 test SCC). Edge resolution: **6,238** namespace-
>   visible (~98%) + **140** globally-unique fallback, **25** dropped ambiguous.

> **Regeneration note (re-verified against current source, v1.103.1 full drift sweep).** Regenerated at
> **framework v1.103.1** (MMCA.Common `62fefa9`, MMCA.ADC `bdf8604d`, both clean; FACTS.md is the source of
> truth for the version / **14-package** / ADR-range figures, the fourteenth package being the new
> `MMCA.Common.UI.Web` project). Net change since the v1.93.0 pass: **+31** distinct nodes (1,910 → 1,941),
> individually-sectioned 1,137 → **1,166**, rolled-up 773 → **775**, `###` sections 931 → **996**
> (`verify.ps1`: 0 missing; rubric 34/34). The change is **+34 added, 2 removed, 8 moved repo-to-repo, 1
> two-to-one merge, 0 regrouped**, clustered around the move-to-Common extraction Waves 2-3 and the i18n
> pseudo-localization gate:
> - **Shared authentication workflow ([ADR-032](https://ivanball.github.io/docs/adr/032-password-hashing.html), Wave 3, MMCA.Common commit `69dfd53`).** **G08 (+4, 54 total):**
>   `AuthenticationServiceBase<TUser>` (`MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`),
>   `IAuthUser` (`MMCA.Common.Domain/Auth/IAuthUser.cs`), `OwnerOrAdminFilterOptions`
>   (`MMCA.Common.API/Authorization/OwnerOrAdminFilterOptions.cs`), plus `AuthenticationValidators` moved in
>   from ADC Identity.Application (byte-identical body). ADC's `AuthenticationService` is now a thin subclass
>   supplying per-app hooks (its G23 section was rewritten accordingly). One new classifier prefix rule,
>   `MMCA.Common.Domain.Auth → G08` (user-approved 2026-07-04), resolved the only unmapped type.
> - **Edge controller bases hoisted (G12 +5, 52 total):** `OAuthControllerBase` and `ServiceInfoControllerBase`
>   (new, with nested `ServiceInfoResponse`/`ServiceInfoV2Response` moved from ADC's `ServiceInfoController`),
>   plus `ExternalAuthExtensions` moved from ADC Identity.API (the ADC copies were deleted).
> - **UI auth/CSP plumbing hoisted + pseudo-loc gate (G15 +11, 80 total).** Moved in: `BlazorCspPolicyProvider`
>   and `ServerTokenStorageService` (into the new `MMCA.Common.UI.Web` project, whose `DependencyInjection` is
>   also new), `WasmTokenStorageService`, `ChildEntityServiceBase`, and `ConfigurationOAuthUISettings` (a 2-to-1
>   merge of ADC's `AdcOAuthUISettings` + `WasmOAuthUISettings`, the sole -1 in the node arithmetic). New for the
>   [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) pseudo-localization gate: `PseudoLocalizer` / `PseudoStringLocalizer` / `PseudoStringLocalizerFactory` /
>   `ResxMudLocalizer` (`MMCA.Common.UI/Globalization/`) and `MudTranslations`. **G16 (+1, 15 total):**
>   `GatewayCorsExtensions`. Donor chapters shrank accordingly: G20 38 → 36, G21 71 → 70, G23 68 → 66, G24 35 → 30.
> - **G22 (-1, 56 total):** `OwnBookmarkSpecification` deleted as dead code (zero call sites at prior HEAD
>   `89d8439`; its ownership-scoping role had already been superseded by the shared `OwnerOrAdminFilter`, [ADR-033](https://ivanball.github.io/docs/adr/033-resource-ownership-authorization.html)).
> - **G25 (+21 net, 895 total).** New sectioned infrastructure: six Testing.Architecture bases
>   (`BrandColorTokenTestsBase`, `ConstructorDependencyCountTestsBase`, `DataResidencyTestsBase`,
>   `FormsConventionTestsBase`, `FrameworkVersionConsistencyTestsBase`, `LocalizedTextConventionTestsBase`),
>   the `WebVitalsCollector`/`WebVitalsSample`/`WebVitalsArtifact` trio, `AuthorizationTestsBase`,
>   `SecurityHeadersTestsBase`, and `SqlServerIntegrationTestFixtureBase<TEntryPoint>`; plus rolled-up test
>   classes (pseudo-loc and web-vitals suites, `LocalizedTextConventionTests` in both repos). ADC's
>   `ProtectedPageExtensions` was removed, functionally superseded by `AuthorizationTestsBase` (different shape,
>   tracked as removed+added, not moved). Rollup reconciled: `MMCA.Common.UI.Tests` 26 → 31,
>   `MMCA.Common.UI.E2E.Tests` 7 → 9.
> - **Level repack (no content lost).** The new Common bases changed dependency Levels, which re-sorted
>   `plan.ps1`'s packing in G08/G12/G15/G18/G21/G22/G23/G25. 48 units (10 overviews + 37 section units + the G25
>   rollup) were re-authored to the new unit boundaries and the orphaned part `group-25-adc-host-composition-p03`
>   (all-stale sections) was deleted (`verify.ps1`: 0 missing, no duplicate headings). G18's inputs repacked with
>   zero content change, so its parts were deliberately left as-is (chapter coverage is unaffected; part/unit
>   alignment catches up on the next G18-touching pass).
> - **Corrections made while re-verifying:** the stale G23 callout that the Profile preferences endpoint errors
>   in production was removed (the `AddUserPreferences` migrations were since applied; applied-state itself is
>   Not determinable from source), `IdentitySettings` is now documented as an unwired placeholder (no
>   `Configure<IdentitySettings>` and no reader anywhere in MMCA.ADC; the live BR-213 registration throttle is
>   Common's `LoginProtectionSettings.MaxRegistrationsPerIpPerHour`), and `EngagementUIModule`'s stale XML-doc
>   claim of contributing navigation items is corrected to the code's actual `NavItems = []`. Cycles 14 → **13**
>   (the extraction dissolved one SCC). Edge resolution: **143** globally-unique fallback, **25** dropped ambiguous.

> **Regeneration note (re-verified against current source, v1.111.0 full drift sweep + new group creation).**
> Regenerated at **framework v1.111.0** (MMCA.Common `c50d86f`, clean; MMCA.ADC `f3aba4b9`, working tree dirty
> only on three governance files unrelated to this pass: `ArchitectureScorecard.md`, `RemediationBacklog.md`,
> `infra/main.bicep`; `FACTS.md` is the source of truth for the version / 14-package / ADR-range (001-041)
> figures). Net change since the v1.103.1 pass: **+346** distinct nodes (1,941 -> 2,287), individually-sectioned
> 1,166 -> **1,284**, rolled-up 775 -> **1,003**, `###` sections 996 -> **1,143** across the now-26 chapters
> (`verify.ps1`: 0 missing; rubric 34/34). The change is **+346 added, 0 removed, 0 moved repo-to-repo,
> 7 regrouped (all approved classifier fixes, below)**, clustered around the v1.106.0-v1.111.0 release train:
> - **New group created (governance event, user-approved 2026-07-10): G26, "ADC Engagement Live Layer
>   (Real-Time Polls & Session Q&A)"**, chapter file `group-23-engagement-live-layer.md` (89 types). All 89
>   land mechanically in G22 via the broad `MMCA.ADC.Engagement` prefix rule, but G22's charter is explicitly
>   the async Session-Bookmarks slice; the live layer (added whole in MMCA.ADC commits `58476d84`/`e2f304ea`)
>   is a synchronous, SignalR-hub-channel-driven ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)), cross-service (gRPC) audience-interaction
>   capability with its own aggregates (`LivePoll`/`LivePollOption`/`LivePollVote`,
>   `SessionQuestion`/`SessionQuestionUpvote`), 7 CQRS use-case folders, 2 controllers, and the
>   HappeningNow / SessionLive / PresenterView UI. Approved with **mid-list placement directly after G22**
>   (IDs are append-only, so the new group ID is G26 while the chapter takes file slot 23); renumber fallout:
>   identity-module 23 -> 24, adc-host-composition 24 -> 25, testing-infrastructure 25 -> 26 (17 part files
>   renamed content-unchanged, 3 stale assembled chapters deleted, 110 link occurrences fixed across 30 files).
> - **Three approved regroups** (catch-all fallback landings, classifier O-override/prefix fixes dated
>   2026-07-10 in `Tools/invtool/classify.ps1`): the [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html) hub-channel trio `ILiveChannelPublisher` /
>   `NullLiveChannelPublisher` / `SignalRLiveChannelPublisher` from the G07 fallback to **G10** (exact
>   structural sibling of the push-sender trio); the Result JSON round-trip trio `ResultJsonConverterFactory` /
>   `ResultConverter` / `PropertyReader` (`MMCA.Common.Shared/Serialization/ResultJsonConverterFactory.cs`)
>   from the G08 `Shared` catch-all to **G01** (the three form a 3-node cycle with `Result` itself); and
>   `HttpResilienceDefaults` (`MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs`) to **G16**, since
>   its only consumers are ServiceDefaults (`MMCA.Common.Aspire/Extensions.cs`) and the typed gRPC
>   client (`MMCA.Common.Grpc/DependencyInjection.cs`), which re-apply the same Polly values.
> - **Per-group adds:** G04 +1 `OutboxFinalizer`
>   (`MMCA.Common.Infrastructure/Persistence/Outbox/OutboxFinalizer.cs`, the v1.110.0 async outbox
>   finalize); G05 +1 `QueryCacheKeyLocks` (nested in `CachingQueryDecorator.cs`, cache-stampede lock);
>   G12 +2 [ADR-040](https://ivanball.github.io/docs/adr/040-authenticated-output-caching-for-public-reads.html) authenticated output caching (`OutputCacheOptionsExtensions.cs`, >   `PublicEndpointOutputCachePolicy.cs`); G15 +1 `ChannelSubscription` (nested in
>   `NotificationHubService.cs`, a new L2 cycle); G17 +7 two-event-home + live-validation contracts
>   (`MMCA.ADC.Conference.Shared/Events/`: `CurrentEventSelector`, `CurrentEventDefaults`, `EventLiveInfo`,
>   `SessionLiveInfo`, `IEventLiveValidationService`, `DisabledEventLiveValidationService`,
>   `QuestionModerationDefault`); G18 +3 (`EventLiveValidationService.cs` + the `GetSpeakersByEventFilter`
>   query/handler); G20 +3 cross-service live-validation gRPC (`EventLiveValidationServiceGrpcAdapter.cs`, >   `GrpcErrorTrailerParser.cs`, `EventLiveValidationGrpcService.cs`); G10 +6 (adds
>   `LiveChannelPublisherGrpcAdapter.cs`, `LiveChannelGrpcService.cs`, the new Notification.Contracts
>   `DependencyInjection.cs`, plus the 3 regrouped in); G01 +3 and G16 +1 regrouped in; G26 +89 (the new
>   chapter); G25 +229 rolled-up test classes (the v1.106.0 unit/integration/E2E programs plus the live-layer
>   suites), including the new individually-sectioned `UserPreferencesTestsBase` (Testing.E2E), lifting the
>   sectioned G25 infrastructure count 120 -> 121.
> - **Repack alignment repair.** `plan.ps1`'s repack shifted unit boundaries through G17/G18, so the first
>   assembly dropped 9 sections (the 5 DecisionSupport records and the 4 Questions/Update use-case types) and
>   duplicated 23 headings between re-authored and stale parts. Thirteen stale parts (G17 p01/p03/p04/p05,
>   G18 p04/p06-p13) were re-authored to the new boundaries; final `verify.ps1` reports 0 missing and the two
>   chapters have no same-type duplicate headings (the remaining `### StatusBucket` pair is two distinct
>   nested enums: `GetCategoryDistributionHandler.cs` and `GetSessionSelectionDashboardHandler.cs`).
>   G12's p02-p05 part/unit misalignment (chapter-complete, duplicate-free) is pre-existing and catches up on
>   the next G12-touching pass, per the same convention as the v1.103.1 G18 note.
> - **Corrections made while re-verifying** (spot-checks + re-author passes): the G15 overview's claim that
>   `LayoutSettings` is validated on start was fixed (only `ApiSettings` has
>   `.ValidateDataAnnotations().ValidateOnStart()`, `MMCA.Common.UI/DependencyInjection.cs`; >   `LayoutSettings` is bind-only with defaults); the `Speaker` section's claim that category-item
>   adds have no duplicate guard was fixed (the guard exists at `Speaker.cs`; the unguarded add is
>   `AddSpeakerQuestionAnswer`); the `Event` walkthrough was refreshed including the new
>   `QuestionModerationDefault` field (`Event.cs`, BR-233).
> - **ADR cross-references:** [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html) (hub channels) is now cited in G10/G15 and throughout the new
>   live-layer chapter; [ADR-040](https://ivanball.github.io/docs/adr/040-authenticated-output-caching-for-public-reads.html) (authenticated output caching) in G12/G20. **[ADR-041](https://ivanball.github.io/docs/adr/041-observability-and-telemetry.html) (observability) is not
>   yet cross-referenced anywhere in the guide**; its natural home is the devops-aspire chapter, which is
>   outside this pass's scope. Flagged for the next devops-touching pass rather than cited without
>   re-verifying that chapter.
> - Cycles 13 -> **16** (new: the G15 `NotificationHubService`/`ChannelSubscription` pair and two G25 test
>   SCCs around `CosmosConfigurationPortabilityTests`/`DatabaseInitializationExtensionsTests`/
>   `FixedAssemblyProvider`/`MultiSourceSqliteIntegrationTests`); all three verified in-group. Edge
>   resolution: **192** globally-unique fallback, **26** dropped ambiguous.

> **Regeneration note (re-verified against current source, v1.116.0 full drift sweep + G27 chapter authored).**
> Regenerated at **framework v1.116.0** (MMCA.Common `09cf78e`, clean; MMCA.ADC `2632af6c`, clean; `FACTS.md`
> is the source of truth for the version / **15-package** / **48-ADR (001-048)** figures, the fifteenth
> package being `MMCA.Common.UI.Maui`, the one MAUI-TFM package, [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)). Net change since the v1.111.0 pass:
> **+210** distinct nodes (2,287 -> **2,497**), individually-sectioned 1,284 -> **1,465**, rolled-up 1,003 ->
> **1,032**, `###` sections 1,143 -> **1,397** across the now-**27** chapters (`verify.ps1`: 0 missing; rubric
> 34/34). The change is **+210 added, 0 removed, several repo-to-repo moves, 0 confident type-level regroups**,
> clustered around the v1.106.0-v1.116.0 release train (ADRs 042-048). **Data-quality caveat:** an earlier
> incomplete session had already regenerated the mechanical files (`out/`, `00-group-taxonomy.md`,
> `00-inventory.md`, `00-dependency-manifest.md`, `_units/`, `_typemap.tsv`) to this 2,497/27-group state
> without authoring the new chapter or touching the front-matter prose, so the exact prior `00-nodes.tsv`
> snapshot no longer existed on disk; this delta was reconstructed from git history (`v1.111.0..HEAD` /
> `f3aba4b9..HEAD`) cross-referenced against the fresh inventory, not a byte-exact file diff. The node totals
> and classifier output are exact; the per-type added/moved attributions are git-derived.
> - **New group created (governance event, user-approved 2026-07-16): G27, "Device Capability Abstraction
>   Layer (Native Contracts, MAUI, Browser & Fallback Adapters)"**, chapter file `group-26-device-capability-layer.md`
>   (**87** types, 87 `###` sections). Per-capability interface contracts in `MMCA.Common.UI/Services/Capabilities/`
>   (biometric, geocoding/geolocation, speech, push registration, media/clipboard/screenshot, haptics, share,
>   external auth/links, local cache/notifications, connectivity/battery/accessibility, deep links) plus their
>   **MAUI-native** (`MMCA.Common.UI.Maui/Capabilities/`), **browser-JS-interop** (`.../Capabilities/Browser/`),
>   and **inert-fallback** (`.../Capabilities/Fallbacks/`) implementations, selected per host at DI composition
>   time ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)/043/044/045). Why no existing group fit: G15 (the natural `MMCA.Common.UI.*` catch-all) is
>   generic MudBlazor building blocks/theme/base-pages, whereas this is a distinct one-contract-plus-three-adapters
>   concern spanning three assemblies (`MMCA.Common.UI`, `MMCA.Common.UI.Web`, `MMCA.Common.UI.Maui`) unified by
>   the platform-adapter pattern, not by MudBlazor. The classifier rules that carve G27 out ahead of the G15
>   catch-all (`Tools/invtool/classify.ps1`, the `MMCA.Common.UI.Services.Capabilities`/`MMCA.Common.UI.Maui`
>   prefix rules + the `IFormFactor`/`WasmFormFactor`/`WebFormFactor` O-overrides) were already present on disk;
>   this pass authored the chapter and reconciled the front matter to match. Approved with **mid-list placement
>   directly after ADC Host Composition** (chapter slot 26, ID G27 append-only); renumber fallout: the testing
>   chapter shifts to slot 27 (`group-28-testing-infrastructure.md`, its file name unchanged from the prior
>   append-only-ID artifact, so no part renames or link rewrites were needed).
> - **[ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html) managed file storage / avatars (G07 +13, 70 -> 83).** `IFileStorageService`
>   (`MMCA.Common.Application/Interfaces/Infrastructure/IFileStorageService.cs`), `AzureBlobFileStorageService`
>   / `NullFileStorageService` (`MMCA.Common.Infrastructure/Services/`), `IImageProcessor` /
>   `ImageSharpImageProcessor` (decode, auto-orient, exact-square crop, strip metadata, re-encode JPEG),
>   `ImageContentSniffer` (moved in from ADC's `SetUserAvatar` slice), `FileStorageSettings`, plus [ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)'s
>   `INativePushSender` / `IPushDeviceRegistrar` + Azure/Null impls landing in the same infrastructure group.
> - **[ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html) native push (G10 +8, 45 -> 53), shipped inert.** `AzureNotificationHubNativePushSender`
>   (`MMCA.Common.Infrastructure/Services/AzureNotificationHubNativePushSender.cs`), `DeviceInstallationRequest`
>   (`MMCA.Common.Shared/Notifications/PushNotifications/DeviceInstallationRequest.cs`), the OS-level FCM/APNs
>   third leg + `DevicesController` control plane. Honest security note captured while spot-checking: the class
>   XML-doc claims ownership "is stamped server-side" without qualification, but only `PUT`/`UpsertAsync` stamps
>   the caller's `UserId`; `DeleteAsync` (`DevicesController.cs`) is scoped only by the client-generated
>   (non-enumerable) `installationId` with no ownership check. The G10 overview now describes the code's actual
>   behavior, not the comment's overclaim (code wins, per the guide's ground rule).
> - **Other per-group adds:** G08 +2 (external-auth-broker contract `IExternalAuthBroker` /
>   `UnavailableExternalAuthBroker`, [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)/043); G12 +2 ([ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html) app-association/deep-link endpoints
>   `AppAssociationEndpointExtensions` / `AppAssociationOptions`, hoisted from ADC, plus the [ADR-046](https://ivanball.github.io/docs/adr/046-http-api-versioning.html) versioning
>   and [ADR-047](https://ivanball.github.io/docs/adr/047-soft-deleted-user-session-revocation.html) soft-deleted-user-revocation surfaces cross-referenced); G14 +2, G15 +1 net (most new UI
>   capability surface was diverted to the G27 prefix rule ahead of the G15 catch-all, so net movement understates
>   churn); G17 +2, G18 +7 (`Sessions/UseCases/ExportCalendar` .ics slice, [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)), G20 +1 (`NowNextDTO` public
>   snapshot), G21 +9 (calendar/QR export UI, OfflineBanner, PresenterLayout onto Common theme providers), G22
>   +11 (`UserEngagementExportService` cross-service gRPC export slice), G26 +3, G23/Identity +12 ([ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html) user
>   avatar end to end: `SetUserAvatar`/`GetUserAvatar`/`RemoveUserAvatar` use-case family), G24/Host +4
>   (device-capability DI wiring, `AppLockKeyMigration` one-time preference migrator), G25/Testing +46 (new
>   reusable `RouteAuthorizationTestsBase` + OpenAPI/ProblemDetails/ServiceInfo-versioning contract bases + the
>   shared `HttpTestDoubles` UI harness consolidated from 3 ADC copies, plus per-project growth across every
>   touched module).
> - **ADRs 042-048 are now cross-referenced** where their patterns are taught: **042** (device-capability) in
>   the new G27 chapter + G08/G24; **043** (mobile deep links / app association / native OAuth callback) in
>   G12/G27; **044** (native push) in G07/G10; **045** (managed file storage + avatars) in G07/G23; **046**
>   (HTTP API versioning) in G12/G20/G25; **047** (soft-deleted-user session revocation) in G12; **048**
>   (primitive identifier type aliases) in G02/G14 where the alias convention is taught.
> - **Corrections made while re-verifying** (adversarial spot-checks on the authored overviews): the G08 auth
>   overview's 7 `MMCA.Common.API` citations were pointing at `Source/Core/` instead of the real
>   `Source/Presentation/MMCA.Common.API` layer (corrected; the section parts had it right), and its
>   `TokenService` algorithm re-check citation was split to (the `ValidAlgorithms` pin passed into
>   `ValidateToken`) + (the post-return header re-check); the G10 DevicesController DELETE
>   overclaim above; a G10 `[ApiVersion]` citation range widened ->.
> - Cycles **16** (unchanged this pass, re-verified via invtool). Edge resolution: **8,596** namespace-visible
>   (~97%), **237** globally-unique fallback, **26** dropped ambiguous. **[ADR-041](https://ivanball.github.io/docs/adr/041-observability-and-telemetry.html) (observability)** remains not
>   cross-referenced in the guide; its natural home is the devops-aspire chapter, outside this pass's scope
>   (still flagged, as at v1.111.0).

> **Regeneration note (re-verified against current source, v1.121.0 full drift sweep).** Regenerated at
> **framework v1.121.0** (MMCA.Common `658786b`, clean, prior-documented `09cf78e`; MMCA.ADC `cf69cb8e`,
> clean, prior-documented `2632af6c`; `FACTS.md` is the source of truth for the version / **15-package** /
> **50-ADR (001-050)** figures). Net change since the v1.116.0 pass: **+90** distinct nodes (2,497 ->
> **2,587**), individually-sectioned 1,465 -> **1,495**, rolled-up 1,032 -> **1,092**, `###` sections
> 1,397 -> **1,421** across the (unchanged) **27** chapters (`verify.ps1`: 0 missing; rubric 34/34). The
> change is **+26 production types added, 1 removed, 8 types moved G24 -> G21, 0 confident type-level
> regroups**, plus a **+64 net test-only rollup**. No new functional group was needed (`classify.ps1`:
> **0 unmapped**).
> - **G02 +1 (27 -> 28):** `IRowVersioned` (`MMCA.Common.Domain/Interfaces/IRowVersioned.cs`), the
>   opt-in optimistic-concurrency marker consumed by `EFRepository` and the audit interceptor ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)
>   cited from the source doc comment; the ADR text itself was not opened this pass).
> - **G03 +1 (25 -> 26):** `FilterValueParser`
>   (`MMCA.Common.Application/Services/Filtering/FilterValueParser.cs`), which ships the IN-operator
>   dynamic-filter feature by parsing comma-delimited value lists (int/Guid lists skip unparseable
>   entries; the string-list path only splits + trims).
> - **G07 +2 (83 -> 85):** `SoftDeleteUniqueIndexConvention`
>   (`.../Persistence/Conventions/SoftDeleteUniqueIndexConvention.cs`) and `DeferredDispatch`
>   (`.../Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`), the latter a new **6th
>   member** of the L6 persistence cycle (see section 3).
> - **G18 +9 (202 -> 211):** the batch `GetSessionBookmarkCountsQuery`/`Handler` bookmark-count perf slice
>   (`Speakers/UseCases/GetSessionBookmarkCounts/`, commit `fa420f65`), the six per-field
>   `Session*Rules<T>` validation-rule family (`Sessions/Validation/SessionValidationRules.cs`:
>   Description/Status/LiveUrl/RecordingUrl/AccessibilityInfo/ResourceLinks) and `SessionRoomScheduling`
>   (`Sessions/Validation/SessionRoomScheduling.cs`).
> - **G21 +10 (79 -> 89):** the **8 ADC Home-page view-model types moved in from G24** (see moves below)
>   plus `ScorePollSignal` / `ScorePollTracker`
>   (`Pages/SessionSelection/ScorePollTracker.cs`, commit `adee5058`), the AI-scoring poll recovery
>   state machine.
> - **G22 +5 (67 -> 72):** the durable [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html) live-channel publish queue, `LiveChannelPublishWorkItem` /
>   `ILiveChannelPublishQueue` / `LiveChannelPublishQueue` (`Engagement.Application/Live/`) +
>   `LiveChannelPublishProcessor` (`Engagement.Infrastructure/Live/LiveChannelPublishProcessor.cs`, >   commit `bf99b92a`).
> - **G23/Identity +4 (78 -> 82):** the external-login lifetime fix `IExternalLoginEmailVerifier`
>   (`Identity.Application/Users/IExternalLoginEmailVerifier.cs`) + `HttpContextExternalLoginEmailVerifier`
>   (`Identity.API/Authentication/HttpContextExternalLoginEmailVerifier.cs`, commit `cf69cb8e`) and
>   `ListPageActions` (`Identity.UI/Common/ListPageActions.cs`).
> - **G10/G20/G22/G23 shared add:** a same-shaped `KestrelConfiguration` was added once per extractable
>   ADC service host (Notification/Conference/Engagement/Identity, 4 total), sectioned in the module's
>   chapter (counted in each group's delta above; G10 53 -> 54, G20 40 -> 41).
> - **Moved (de-duplication, commit `adee5058`): 8 ADC Home-page types G24 -> G21.** `ADCHome`,
>   `ADCEventInfo`, `ConferenceTrackInfo`, `EventPhase`, `KeynoteSpeakerInfo`, `SponsorInfo`,
>   `SponsorTierInfo`, `ADCCollectionResult` were duplicated across both host shells
>   (`MMCA.ADC.UI/Pages/ADCHome.razor.cs` + `MMCA.ADC.UI.Web.Client/Pages/ADCHome.razor.cs`, 16 nodes) and
>   were consolidated into one shared component `MMCA.ADC.Conference.UI/Pages/Home/ADCHome.razor.cs` (8
>   nodes). Net: **G24/Host 34 -> 18** (-16), G21 +8 of its +10. Their prose sections moved to the
>   Conference UI chapter and are cross-linked from G24.
> - **Removed (1): `AnonymousAuthenticationStateProvider`** (Gallery stub), superseded by
>   `GalleryAuthenticationStateProvider` + `GalleryFakeAuthenticationHandler`
>   (`MMCA.Common.UI.Gallery/Stubs/`, a different shape, tracked as remove + add).
> - **G25/Testing +64 net (1,170 -> 1,242, mostly rolled up):** 6 newly individually-sectioned reusable
>   bases (`DecoratorPipelineOrderTestsBase<...>`, `HandlerTestBase<THandler>`,
>   `HandlerResultConventionTestsBase`, `RawQueryableConventionTestsBase`, the two Gallery stubs above) plus
>   per-project [Fact] growth (Common.Application.Tests 147 -> 160, Common.Infrastructure.Tests 157 -> 171,
>   ADC.Identity.IntegrationTests 28 -> 33, ADC.Architecture.Tests 26 -> 30, ADC.Engagement.UI.Tests 14 ->
>   19, and new `MMCA.ADC.Notification.API.Tests` / `.Application.Tests` / `ServiceBusEmulator.IntegrationTests`
>   projects; ADC.Conference.Application.Tests 139 -> 133 net decrease via consolidation).
> - Cycles **16** (unchanged this pass, re-verified via invtool), but the **L6 persistence cycle grew from
>   5 to 6 members** with `DeferredDispatch` added (section 3). Edge resolution: **8,868** namespace-visible
>   (~96%), **331** globally-unique fallback, **27** dropped ambiguous. **[ADR-041](https://ivanball.github.io/docs/adr/041-observability-and-telemetry.html) (observability)** remains
>   not cross-referenced in the guide (still flagged; its home is the devops-aspire chapter, outside scope).
> - **Authoring-methodology note (honest process record).** Adding 90 nodes shifted `plan.ps1`'s write-unit
>   packing boundaries mid-chapter across G10/G18/G25(Testing), so several pre-existing types were pushed
>   into a different part than the drift delta first flagged. A verification pass (duplicate-heading scan +
>   per-part membership diff, beyond `verify.ps1`'s presence-only check) caught 17 fall-through types and 17
>   transient duplicate sections in the testing chapter; a second targeted author wave over the shifted
>   parts (G10 p02-p04, G18 p07-p15, G25 p01/p04/p05/p07) restored parts-to-units 1:1 (final: 0 missing, 0
>   new duplicates). One part (`group-18 p15`) was authored to a stray path and relocated. The node totals
>   and classifier output are exact; the per-type attributions are commit-anchored where a commit is cited.

> **Regeneration note (re-verified against current source, v1.123.0 full drift sweep).** Regenerated
> 2026-07-23 at **framework v1.123.0** (MMCA.Common `c911480`, clean, prior-documented `658786b`;
> MMCA.ADC `160f59f5`, clean, prior-documented `cf69cb8e`; `FACTS.md` remains the source of truth for
> the version / package / ADR figures). Net change since the v1.121.0 pass: **+1** distinct node
> (2,587 -> **2,588**; declaration rows 2,674 -> 2,676), individually-sectioned 1,495 -> **1,494**,
> rolled-up 1,092 -> **1,094**, `###` sections 1,421 -> **1,436** across the (unchanged) **27**
> chapters (`verify.ps1`: 0 missing; rubric 34/34). The change is **+1 production type added, 2
> removed, 0 regrouped**, plus a **+2 net test-only rollup**. No new functional group was needed
> (`classify.ps1`: **0 unmapped**).
> - **G03 +1 (26 -> 27):** `LongFilterStrategy`
>   (`MMCA.Common.Application/Services/Filtering/LongFilterStrategy.cs`), the v1.122.0 long-typed
>   dynamic-filter strategy (comparisons plus IN/BETWEEN/IS EMPTY), joining the
>   Bool/DateTime/Decimal/Guid/Int/String sibling family. The chapter also repaired a pre-existing
>   gap: `EntityQueryParameters<TEntity>`, `ParameterReplacer`, `IEntityQueryPipeline`,
>   `EntityQueryPipeline`, `INavigationMetadataProvider`, and `NavigationMetadataProvider` were
>   previously narrated only in overview prose behind `#anchor` links with no matching anchors; they
>   now have real `###` sections (part p02).
> - **G04 -2 (31 -> 29):** `IIntegrationEventPublisher` (interface,
>   `MMCA.Common.Application/Interfaces/IIntegrationEventPublisher.cs`) and `IntegrationEventPublisher`
>   (adapter, `MMCA.Common.Infrastructure/Services/IntegrationEventPublisher.cs`) removed in the
>   v1.123.0 IEventBus consolidation (Common commit `e5d25b5`, PR #104); callers publish through
>   `IEventBus` directly and the chapter overview was rewritten to drop the adapter pattern.
> - **G18 (no count change):** `GetNowNextQuery` now implements `IQueryCacheable` ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) Wave 8:
>   `CacheKey` under the Session-aggregate prefix, 30s `CacheDuration`); its citation moved
>   `GetNowNextQuery.cs -> :23` and its computed Level moved 0 -> 7, relocating its section within
>   the chapter (old unit p05 -> p14).
> - **G25/Testing +2 net (1,242 -> 1,244, all rolled up):** +`LongFilterStrategyTests`,
>   +`GetNowNextQueryCacheTests`, +`WarningCountingLogger` (nested, >   `DistributedCacheServiceTests.cs`); -`IntegrationEventPublisherTests`;
>   `RecordingIntegrationEventPublisher` renamed in place to `RecordingEventBus`
>   (`TestSupport.cs`, retargeted from the deleted contract to `IEventBus`, net-zero). Extractor
>   artifact honestly recorded: the new nested `Item` fixture in `LongFilterStrategyTests.cs`
>   collides by name+namespace with the sibling files' existing fixture, so declaration rows rose +2
>   while distinct nodes rose +1 for that hunk.
> - Citation-line-only shifts corrected across G03/G04/G09/G14/G25 (e.g.
>   `DistributedCacheService.cs -> :17`, Infrastructure `DependencyInjection.cs -> :37` after
>   losing the adapter registration, `InProcessMessageBus.cs -> :19`). Cycles **16** (unchanged,
>   same membership, re-verified via invtool). Edge resolution: **8,871** namespace-visible (~96%),
>   **331** globally-unique fallback, **27** dropped ambiguous (rounded figures unchanged).
> - **Post-author verification record:** an adversarial spot-check flagged and corrected two authored
>   claims before this note was written: the testing-chapter overview's "eighteen
>   `ArchitectureRules.*` partial files" (actual: **16**, with no `Aggregates` partial; aggregate
>   rules live inside `ArchitectureRules.Entities.cs` and are exercised via
>   `Bases/AggregateConventionTestsBase.cs`) and a G03 claim that `StringFilterStrategy`'s nine
>   operators are the family's largest set (the DateTime/Decimal/Int/Long strategies have ten each),
>   plus three minor citation-precision slips in the testing overview.

> **Regeneration note (re-verified against current source, v1.128.0 full drift sweep).** Regenerated
> 2026-07-25 at **framework v1.128.0** (MMCA.Common `3dff29b`, clean, prior-documented `c911480`;
> MMCA.ADC `ec7a0c4a`, clean, prior-documented `160f59f5`; `FACTS.md` remains the source of truth for
> the version / package / ADR figures). Net change since the v1.123.0 pass: **+49** distinct nodes
> (2,588 -> **2,637**; declaration rows 2,676 -> 2,727; files scanned 2,210 -> 2,252, generated
> exclusions 78 -> 88), individually-sectioned 1,494 -> **1,517**, rolled-up 1,094 -> **1,120**,
> `###` sections 1,436 -> **1,456** across the (unchanged) **27** chapters (`verify.ps1`: 0 missing;
> rubric 34/34). The change is **+23 production types added, 0 removed, 0 regrouped, 0 moved**, plus a
> **+26 test-only rollup**. No new functional group was needed (`classify.ps1`: **0 unmapped**).
> - **G03 +2 (27 -> 29):** `DynamicQueryConfig`
>   (`MMCA.Common.Application/Services/Filtering/DynamicQueryConfig.cs`) and `PagingMath`
>   (`MMCA.Common.Application/Services/Query/PagingMath.cs`), the extracted page-size clamp shared
>   by the query pipeline and the controller base.
> - **G07 +5 (85 -> 90):** the `ExecuteUpdateAsync` set-builder pair `IUpdatePropertySetter<TEntity>`
>   (`MMCA.Common.Application/Interfaces/Infrastructure/IUpdatePropertySetter.cs`) and
>   `UpdatePropertySetterBuilder<TEntity>`
>   (`MMCA.Common.Infrastructure/Persistence/Repositories/UpdatePropertySetterBuilder.cs`);
>   `PeriodicBackgroundService` (`MMCA.Common.Infrastructure/Services/PeriodicBackgroundService.cs`);
>   and two nested types now surfaced by the extractor, `DetectChangesScope`
>   (`MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs`) and
>   `AggregateCapture`
>   (`MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`).
> - **G08 +3 (56 -> 59):** `AllowMissingOwnerAttribute`
>   (`MMCA.Common.API/Authorization/AllowMissingOwnerAttribute.cs`) and the striped async lock
>   `KeyedSemaphoreStripe` + its nested `Releaser`
>   (`MMCA.Common.Shared/Concurrency/KeyedSemaphoreStripe.cs`).
> - **G09 +2 (4 -> 6):** `CacheKeyPrefixOptions` and `CacheKeyNamespace`
>   (`MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs`), doubling the caching chapter.
> - **G12 +1 (56 -> 57):** `ConcurrencyTokenRequest` (`MMCA.Common.Shared/DTOs/ConcurrencyTokenRequest.cs`),
>   the shared row-version DTO the v1.125.0 sweep swapped every lifecycle-transition record onto
>   ([ADR-035](https://ivanball.github.io/docs/adr/035-entity-lifecycle-toggles.html)).
> - **G17 +1 (85 -> 86)** and **G22 +1 (72 -> 73):** the per-module transition requests built on that
>   DTO, `EventTransitionRequest` (`MMCA.ADC.Conference.Shared/Events/EventTransitionRequest.cs`) and
>   `LifecycleTransitionRequest` (`MMCA.ADC.Engagement.Shared/LifecycleTransitionRequest.cs`).
> - **G18 +5 (211 -> 216):** the AI session-scoring queue `ISessionScoringQueue` /
>   `SessionScoringEnqueueResult` (`.../DecisionSupport/ScoreEventSessions/ISessionScoringQueue.cs`
>) + `SessionScoringQueue` (`.../ScoreEventSessions/SessionScoringQueue.cs`), and the
>   server-side speaker filter `GetSessionsBySpeakerFilterQuery` / `GetSessionsBySpeakerFilterHandler`
>   (`.../GetSessionsBySpeakerFilter/GetSessionsBySpeakerFilterQuery.cs`, `...Handler.cs`) that
>   replaced the client-side virtual filter.
> - **G19 +1 (27 -> 28):** `SessionScoringProcessor`
>   (`MMCA.ADC.Conference.Infrastructure/Services/SessionScoringProcessor.cs`), the background
>   drain for that queue.
> - **Chapter 23 / G26 +2 (92 -> 94):** the atomic counter handlers `LivePollVoteChangedHandler`
>   (`MMCA.ADC.Engagement.Application/LivePolls/DomainEventHandlers/LivePollVoteChangedHandler.cs`)
>   and `SessionQuestionUpvoteChangedHandler`
>   (`MMCA.ADC.Engagement.Application/SessionQuestions/DomainEventHandlers/SessionQuestionUpvoteChangedHandler.cs`).
> - **G25/Testing +26 net (1,244 -> 1,270, all rolled up; individually-sectioned reusable infrastructure
>   stays at 150):** new suites across `MMCA.Common.Application.Tests`, `MMCA.Common.Infrastructure.Tests`,
>   `MMCA.Common.Shared.Tests`, `MMCA.Common.Benchmarks`, `MMCA.ADC.Conference.Application.Tests` and
>   `MMCA.ADC.Engagement.Application.Tests`, plus a brand-new project
>   **`MMCA.Common.Infrastructure.Redis.Tests`** (1 type, `DistributedCacheServiceRedisTests`) which
>   gets its own row in the per-project rollup table.
> - Cycles **16 -> 18**: two new test-only SCCs, `MidSaveContextCreatingDbContext` /
>   `ReentrantSaveInterceptor` and `FailingSaveInterceptor` / `OutboxRoutingTestDbContext`, both wholly
>   inside the testing group (all four assigned `G25`), and the
>   `CosmosConfigurationPortabilityTests` SCC's level shifted 9 -> 10. Edge resolution: **9,038**
>   namespace-visible (~96%), **335** globally-unique fallback, **28** dropped ambiguous.
> - **Post-author verification record:** re-authoring under a repacked unit layout dropped three
>   pre-existing sections whose types had shifted across unit boundaries into a part that was not in
>   the re-author set (`GetSessionBookmarkCountQuery`, `GetSessionBookmarkCountHandler`,
>   `SessionEventIdRules<T>`, all group-18). `verify.ps1` caught it (3 missing); the sections were
>   restored into their new home unit and re-verified line by line against current source, which
>   surfaced one genuine drift corrected in the restored text: the bookmark-count endpoint's output-cache
>   policy is now `BookmarkCountsCache`, not `ConferencePublicCache`
>   (`MMCA.ADC.Conference.API/Controllers/SpeakersController.cs`). A second spot-check corrected a
>   loose anchor in the group-08 overview: 75-octet folding and the CRLF writes both live in
>   `IcsCalendarBuilder.AppendLine` (`MMCA.Common.Shared/Calendars/IcsCalendarBuilder.cs`), not at
>. Final run: **0 missing, rubric 34/34**.

> **Regeneration note (re-verified against current source, v1.131.0 full drift sweep).** Regenerated
> 2026-07-28 at **framework v1.131.0** (MMCA.Common `2c52aa9`, clean, prior-documented `3dff29b`;
> MMCA.ADC `2ec77796`, clean, prior-documented `ec7a0c4a`; `FACTS.md` remains the source of truth for
> the version / package / ADR figures). Net change since the v1.128.0 pass: **+8** distinct nodes
> (2,637 -> **2,645**; declaration rows 2,727 -> 2,735; files scanned 2,252 -> 2,260, generated
> exclusions unchanged at 88), individually-sectioned 1,517 -> **1,524**, rolled-up 1,120 -> **1,121**,
> across the (unchanged) **27** chapters (`verify.ps1`: 0 missing; rubric 34/34). The change is
> **+7 individually-sectioned types added, 0 removed, 0 regrouped**, plus a **+1 net test-only rollup**
> (+2 added, -1 removed) and **2 citation-line corrections**. No new functional group was needed
> (`classify.ps1`: **0 unmapped**). The whole delta traces to one change: ADC commit `01551f14`
> ("Bump MMCA.Common to v1.131.0 and adopt the shared health-check and test bases", #77) and the
> framework work it consumes.
> - **G16 +1 (16 -> 17):** `HealthCheckTags`
>   (`MMCA.Common.Aspire/HealthCheckTags.cs`), the shared liveness/readiness tag vocabulary the
>   service hosts now register against. The chapter repacked from one sections unit to two, which
>   relocated the existing `HttpResilienceDefaults` section into the new `p02` unit unchanged.
> - **G22 +1 (73 -> 74)** and **G23 +1 (82 -> 83):** `SelfHttpWarmupTask`, one per extractable service
>   host (`MMCA.ADC.Engagement.Service/SelfHttpWarmupTask.cs` and
>   `MMCA.ADC.Identity.Service/SelfHttpWarmupTask.cs`). They are two distinct classes that share a
>   name, taught in their own service chapters. The Conference service has no equivalent today.
> - **G25 +5 (1,270 -> 1,275), of which +4 are individually sectioned:** the shared host bases
>   `ProductionHostApplicationFactory<TEntryPoint>` (`MMCA.Common.Testing/ProductionHostApplicationFactory.cs`)
>   and `GracefulShutdownTestsBase<TEntryPoint>` (`MMCA.Common.Testing/GracefulShutdownTestsBase.cs`),
>   the fitness base `ObservabilityConventionTestsBase`
>   (`MMCA.Common.Testing.Architecture/Bases/ObservabilityConventionTestsBase.cs`) and its own
>   suite `ObservabilityConventionTestsBaseTests`
>   (`MMCA.Common.Architecture.Tests/ObservabilityConventionTestsBaseTests.cs`); plus two rolled-up
>   suites, `AuthControllerBaseRateLimitTests`
>   (`MMCA.Common.API.Tests/Controllers/AuthControllerBaseRateLimitTests.cs`) and
>   `InfrastructureHealthChecksTests` (`MMCA.Common.Aspire.Tests/Health/InfrastructureHealthChecksTests.cs`).
>   The one **removal** this pass is ADC's local `GatewayApplicationFactory`
>   (`MMCA.ADC.Gateway.Tests/GatewayApplicationFactory.cs`), deleted in `01551f14` and functionally
>   superseded by the shared generic base above; because the shapes differ (local concrete factory vs
>   shared generic base) it is tracked as remove + add, not a move, per the earlier
>   `AnonymousAuthenticationStateProvider` precedent. Reusable-infrastructure sections rose 150 -> 154;
>   the per-project rollup table moved `MMCA.ADC.Gateway.Tests` 6 -> 5, `MMCA.Common.API.Tests` 65 -> 66
>   and `MMCA.Common.Aspire.Tests` 11 -> 12.
> - **Citation-only corrections (no behavior change):** `AuthControllerBase`
>   (`MMCA.Common.API/Controllers/AuthControllerBase.cs`) `:16 -> :40` in
>   [group-12](group-12-api-hosting-mapping.md), and `AuthController`
>   (`MMCA.ADC.Identity.API/Controllers/AuthController.cs`) `:25 -> :26` in
>   [group-24](group-24-identity-module.md). Three rolled-up test classes also shifted lines
>   (`ConstructorDependencyCountTests` `:11 -> :17`, `GracefulShutdownTests` `:14 -> :9`,
>   `ObservabilityConventionTests` `:17 -> :7`); they are cited only in
>   [`00-inventory.md`](00-inventory.md), which regenerates.
> - **Cycles 18 -> 19, and the 19th is a phantom.** The new SCC pairs the two `SelfHttpWarmupTask`
>   classes with each other. Neither references the other; they are unrelated types in different
>   services that the extractor's globally-unique-name fallback cannot tell apart. It is the first
>   cycle whose members sit in two different groups (`G22` and `G23`), and correctly so, since each
>   chapter teaches its own class. Recorded here rather than suppressed, because
>   `00-dependency-manifest.md` is generated and will keep reporting it until the fallback gains
>   namespace disambiguation or one class is renamed. Edge resolution: **9,050** namespace-visible
>   (~96%), **338** globally-unique fallback (335 -> 338), **28** dropped ambiguous (unchanged).
> - **Correction to the prior pass's section count.** The v1.128.0 note recorded `###` sections as
>   1,436 -> 1,456. The assembled corpus at that commit actually held **1,439**, so the recorded figure
>   was overstated by 17; it appears to have been inferred rather than measured. This pass measures it
>   directly from `concat.ps1`'s per-chapter output: **1,439 -> 1,446**, exactly +7 for the seven new
>   individually-sectioned types (group-16 16 -> 17, group-22 64 -> 65, group-24 65 -> 66, group-27
>   145 -> 149; group-12 unchanged at 57, its edit being citation-only). Coverage was never affected:
>   `verify.ps1` checks names, not section totals, and reported 0 missing at both passes.
> - **Post-author verification record:** the spot-check pass returned two DRIFTED verdicts on prose
>   this run authored, both confirmed against source and corrected before assembly. (1) The group-22
>   overview attributed the design-time migrations factory's configuration-assembly handle to the
>   Application-layer `AssemblyReference`; the factory actually uses
>   `MMCA.ADC.Engagement.Infrastructure.AssemblyReference`
>   (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Engagement/DesignTimeSQLServerDbContextFactory.cs`),
>   which is the correct layer because the `IEntityTypeConfiguration` classes live in Infrastructure.
>   (2) The group-12 `ApiControllerBase` section claimed the shared `internal static` `ErrorHttpMapping`
>   members let `UnhandledResultFailureFilter` produce a "byte-identical" body. Only the status code
>   and the `errors` extension are shared; `Title`/`Detail` deliberately differ ("Unhandled result
>   failure" / "The action returned a Result.Failure that was not mapped to an HTTP error response."
>   at `MMCA.Common.API/Middleware/UnhandledResultFailureFilter.cs` against "Operation failed" /
>   "One or more errors occurred." at `MMCA.Common.API/Controllers/ApiControllerBase.cs`), so a
>   response that fell through the filter stays distinguishable from one the controller mapped on
>   purpose. Final run after both corrections: **0 missing, rubric 34/34**.
> - **One code-side fix landed out of this sweep.** Authoring the group-16 chapter surfaced a stale
>   in-code comment: `OutboxPollFilterProcessor` explained its duplicated activity-name literals with
>   "the Aspire package has no project references by design", which stopped being true when
>   `MMCA.Common.Aspire` took a `ProjectReference` on `MMCA.Common.Shared` for `HttpResilienceDefaults`.
>   Corrected in MMCA.Common `006812e` (PR #167, merged after this sweep's extraction at `2c52aa9`):
>   the real reason is that the package does not reference `MMCA.Common.Infrastructure`, where
>   `OutboxProcessor` lives, so `AddServiceDefaults` stays usable from a host that does not take the
>   persistence stack. That commit lengthened the comment by three lines, shifting the citations inside
>   the type's body, so the group-16 overview and section were re-cited against `006812e`
>   (`OnEnd` `:24 -> :27`, parent-chain walk `:34 -> :37`, the both-names match `:36-37 -> :39-40`, the
>   `Recorded` clear `:42 -> :45`, the null guard `:26-30 -> :29-33`, the two constants
>   `:20-21 -> :23-24`, the comment itself `:17-19 -> :17-22`). The type's own declaration line
>   is above the comment and did not move, so the generated inventory, taxonomy and node set are
>   unaffected and were not re-extracted. The chapter prose also repeated the false
>   "no project references" reason in two places; both now state the Infrastructure-specific one.

> **Regeneration note (re-verified against current source, v1.135.0 full drift sweep).** Regenerated at
> **framework v1.135.0** (MMCA.Common `f292233`; MMCA.ADC `995a7886`; both clean; `FACTS.md` is the source
> of truth for the version and package figures). Net change since the v1.131.0 pass: **+92** distinct
> nodes (2,645 to **2,737**), individually-sectioned 1,524 to **1,556**, rolled-up 1,121 to **1,181**,
> cycles 19 to **20**. `classify.ps1`: **0 unmapped**, so no new functional group was needed and the
> chapter count stays at 27. `verify.ps1`: **0 missing, rubric 34/34**. `###` sections 1,446 to
> **1,442**, which is a *fall* despite 43 new sections because this pass also removed 47 duplicate or
> dead ones (see the dedup paragraph below): 1,446 - 47 + 43 = 1,442, measured from `concat.ps1`'s
> per-chapter output rather than inferred. The delta traces to the bug-hunt remediation waves in both
> repos (MMCA.Common #177/#179/#180, MMCA.ADC #88 to #94) and releases v1.132.0 through v1.135.0.
> - **34 new individually-sectioned types, +60 rolled-up test types, 2 removed.** G05 +1
>   (`IDistributedLock`, `MMCA.Common.Application/Interfaces/IDistributedLock.cs`); G07 +1
>   (`TransactionCommitAmbiguousException`, >   `MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/TransactionCommitAmbiguousException.cs`);
>   G14 +4 (the distributed-lock implementations and their handles, `Infrastructure/Concurrency/`);
>   G15 +3 (`ICultureApplier`, `EndpointCultureApplier`, `ChannelReferenceCounter`); G17 +1
>   (`ConferenceReadAudience`, `Conference.Shared/Authorization/ConferenceReadAudience.cs`);
>   G18 +13 (the six `GetPublic*Filter` query/handler pairs, `PublicConferenceVisibility`,
>   `PublicSessionStatusSpecification`, `LocalityLookupEntry`); G20 +2 (`PublicLookupReader`,
>   `CurrentUserServiceExtensions`); G21 +1 (`SessionSelectionFilterOptions`) and **-2**
>   (`SponsorInfo`, `SponsorTierInfo`, both deleted from `ADCHome.razor.cs`, whose sections and inbound
>   links were removed); G22 +5 (the now-and-next slice plus `LiveEventListener`); G26 +3 (the MAUI
>   culture applier, initializer and store). The clusters are the BR-49/BR-239 public-visibility
>   projection, the culture-applier boundary ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)),
>   distributed locking behind the idempotency filter, and reference-counted hub-channel membership
>   ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)).
> - **The `DbContexts.Factory` family was written for the first time (+9 sections).** `IDbContextFactory`,
>   `IPhysicalDbContextFactory`, `PhysicalDbContextFactory`, `ApplicationDbContextEFFactory`, the three
>   `Default*DbContextFactory` engine shims, `DbContextFactory` and `IdentityInsertGroup` had **no
>   sections at all** despite other chapters cross-linking to them, so those anchors resolved nowhere.
>   Closing them dropped the anchor-less count from 107 to 64 (§5, item 4).
> - **47 duplicate or dead sections removed.** Earlier passes re-authored a repacked part into its
>   successor without removing the predecessor, so seven chapters taught the same type twice: the
>   assembled corpus held **42** duplicate headings, 28 of them in group-07 alone, where `p02`'s 13
>   sections were a strict subset of `p03`'s 14 and `p04`'s 15 a subset of `p05`'s 16. The stale copies
>   were the losers on evidence (`p02` cited `ApplicationDbContext.cs` and `class`; `p03` cites
> and `class (abstract)`), so four fully-redundant part files were deleted and the individual
>   duplicates removed from `group-04-p02`, `group-19-p01`, `group-23-p07` and `group-24-p02`. One
>   deletion was caught and reverted: `group-25-p03` also held the **WinUI** `App`
>   (`MMCA.ADC.UI/Platforms/Windows/App.xaml.cs`), a distinct type from `p01`'s `App`
>   (`MMCA.ADC.UI/App.xaml.cs`), so a name-based subset test wrongly read it as redundant; that
>   section was restored. A (section + citation) pair check across the whole corpus now reports **0**
>   duplicates.
> - **137 section-header citations corrected mechanically** from the fresh inventory across 35 parts
>   (3 same-name cases were left alone as ambiguous). This only fixes the declaration line in each
>   section's meta line; see §5 item 5 for why that is not sufficient.
> - **8 sections repaired after an adversarial prose check returned 8 DRIFTED out of 8.** The sampled
>   sections were the ones whose declaration line had moved furthest, and several described behaviour
>   that has since inverted: `SafeDomainEventHandler<TDomainEvent>` was documented as swallowing handler
>   exceptions when the current code uses an exception filter that logs and **rethrows**
>   (`SafeDomainEventHandler.cs`); `WarmupHostedService` was documented as having no per-task
>   deadline, with the hang called out as an open gap, when a `WaitAsync(_taskTimeout, ...)` timeout and
>   a fourth `LogTaskTimedOut` message now exist (`WarmupHostedService.cs`);
>   `QueryCacheKeyLocks` was documented as a `ConcurrentDictionary<string, SemaphoreSlim>` keyed exactly
>   when it is now a fixed-width `KeyedSemaphoreStripe` that buckets keys (`CachingQueryDecorator.cs`);
>   `MemoryCacheService`'s claimed load-bearing write ordering no longer exists; `SpeakerLocalityHelper`'s
>   `FindLocalityCategory` is now the plural `FindLocalityCategories` returning every match
>   (`SpeakerLocalityHelper.cs`); and `ConferenceTrackInfo` described twelve tracks with names that
>   appear nowhere in source against the real eight (`ADCHome.razor.cs`). `PropertyAccessor` and
>   `AggregateCapture` were citation-stale throughout. All eight were rewritten against current source.
> - **The 20th cycle is genuine, unlike the 19th.** `CommitFailingDbContext` and `FailingDatabaseFacade`
>   (`MMCA.Common.Infrastructure.Tests/Persistence/DbContextFactoryCommitAmbiguityTests.cs` and
>) really do reference each other: the context holds the facade and the facade takes the context.
>   Both are rolled-up test doubles, so no chapter section is affected. Edge resolution: **9,543**
>   namespace-visible (~96%), **348** globally-unique fallback (338 to 348), **28** dropped ambiguous
>   (unchanged).
> - **Method note.** The mechanical plan repacked G18 (16 to 17 units) and G26 (10 to 11), and the
>   workflow's default apply path would have re-authored all 28 of those parts from their new rosters.
>   That was deliberately **not** done: parts and unit boundaries have been out of sync for many passes
>   (44 of 123 sections units at this pass), so a wholesale rewrite drops the sections that migrated
>   elsewhere, which is exactly what produced the 42 duplicates above. New sections were inserted into
>   the part where their siblings already live, leaving every other section byte-identical.

> **Regeneration note (re-verified against current source, v1.142.0 full drift sweep).** Regenerated at
> **framework v1.142.0** (MMCA.Common `710d29d`; MMCA.ADC `e50ce9b8`; both clean; `FACTS.md` is the
> source of truth for the version and package figures). Net change since the v1.135.0 pass: **+127**
> distinct nodes (2,737 to **2,864**), individually-sectioned 1,556 to **1,598**, rolled-up 1,181 to
> **1,266**, cycles 20 to **21**. `classify.ps1`: **0 unmapped**, no new functional group needed, the
> chapter count stays at 27. `verify.ps1`: **0 missing, rubric 34/34**. `###` sections 1,442 to
> **1,388** (28 stale duplicate copies deleted after the full-roster re-author, plus sibling-family
> consolidation in the rewritten parts; measured from `concat.ps1`'s per-chapter output). The delta
> traces to the production-patterns extraction program and releases v1.136.0 through v1.142.0.
> - **The dominant cluster is the user-account use-case extraction to Common.** The generic
>   `ChangePassword`/`ChangePreferences`/`DeleteUser`/`GetUserPreferences` handler bases plus the
>   user-scoping contracts (`IUserScopedRequest`, `IUserOwnedRequest`, `UserOwnershipRule`,
>   `SoftDeletedUserValidator<TUser>`, `UserUseCaseLog`) landed in G14
>   (`MMCA.Common.Application/Users/`), the preference/erasure domain contracts (`IErasableUser`,
>   `IPasswordChangeableUser`, `IUserPreferences`) in G08 (`MMCA.Common.Domain/Auth/`),
>   `OwnedByUserSpecification<TEntity, TIdentifierType>` in G03
>   (`MMCA.Common.Domain/Specifications/OwnedByUserSpecification.cs`), and
>   `UserAccountAuthControllerBase` in G12. The ADC Identity originals (`ChangePreferencesRequest`,
>   `GetUserPreferencesQuery`, `UserPreferencesResponse`, the non-generic `SoftDeletedUserValidator`)
>   were deleted from G23, and the Conference `OwnEventQuestionAnswerSpecification` /
>   `OwnSessionQuestionAnswerSpecification` pair was replaced by the generic specification (G18).
> - **Hosting extraction (G16/G24/G27-device).** The four per-service `KestrelConfiguration` classes
>   were replaced by `KestrelEndpointExtensions` + `KestrelListenerSpec`
>   (`MMCA.Common.Aspire/Kestrel/`), self-warmup gained the shared `SelfHttpWarmupTaskBase`
>   (`MMCA.Common.Aspire/Warmup/`), and `MauiTokenStorageService` moved from `MMCA.ADC.UI` to
>   `MMCA.Common.UI.Maui` (joined by the new `MainPageBase`).
> - **New framework surface.** G07 +9 (the four value converters under
>   `MMCA.Common.Infrastructure/Persistence/Conversions/`, `EntityTypeBuilderExtensions` /
>   `IndexBuilderExtensions`, `IdentityModuleDbSeederBase<TUser>` + `SeedAccount`,
>   `SoftDeleteFilterSql`); G04 +1 (`OutboxMetrics`); G12 +2 (`IdempotencyMetrics`,
>   `UserAccountAuthControllerBase`); G08 +7; G14 +12; G16 +4; G18 +2 (`SessionizeSyncWarnings`,
>   `SessionScoringWorkItem`); G20 -2 (`PublicLookupReader` removed, Kestrel config extracted);
>   G25 +99 net rolled-up test types plus new individually-sectioned testing bases
>   (`CrossServiceFixtureBase`, `DependencyInjectionAssert`, `TestPolling`,
>   `ModuleConformanceTestsBase<TModule>`, `WebVitalsBudget`).
> - **The 21st cycle is genuine and test-only.** `RecordingDistributedLock` and its nested `Handle`
>   (`MMCA.ADC.Conference.Infrastructure.Tests/Services/SessionScoringProcessorTests.cs` and
>) reference each other; both are rolled-up test doubles, so no chapter section is affected.
>   Edge resolution: **9,964** namespace-visible (~97%), **358** globally-unique fallback (348 to
>   358), **28** dropped ambiguous (unchanged).
> - **Method note: this pass re-authored to the new rosters, then deduplicated.** 53 approved units
>   were re-authored from current source (15 overviews, 37 sections units, the G25 rollup), and the
>   G18 repack fallout was closed by re-authoring **all 18** of its sections units so parts and unit
>   boundaries are back in sync there. The re-author left 28 stale duplicate section copies behind in
>   six not-re-authored parts; each was deleted in favor of the freshly authored owner copy, which
>   emptied three part files entirely (`group-07-...-p07`, `group-26-...-p09`, `group-27-...-p07`,
>   removed). A duplicate scan against the prior corpus now reports only legitimate same-name
>   families (e.g. the five per-assembly Identity `DependencyInjection` classes, the fifth being the
>   newly added `MMCA.ADC.Identity.API/DependencyInjection.cs`).
> - **Spot-checks.** All 15 re-authored overviews plus the G25 rollup were adversarially spot-checked:
>   14 CONFIRMED, one DRIFTED on a citation nit (the G10 overview called all four notification
>   defaults no-ops; `IEmailSender`'s default is the real `SmtpEmailSender`, >   `MMCA.Common.Infrastructure/DependencyInjection.cs`, `INotificationRecipientProvider`'s
>   no-op default lives at `MMCA.Common.Application/Notifications/DependencyInjection.cs`); the
>   sentence was corrected in place and re-verified against source.

> **Regeneration note (re-verified against current source, v1.152.0 full drift sweep).** Regenerated at
> **framework v1.152.0** (MMCA.Common `3ba8d13`; MMCA.ADC `e129c82f`; both clean; `FACTS.md` is the
> source of truth for the version and package figures). Net change since the v1.142.0 pass: **+400**
> distinct nodes (2,864 to **3,264**), individually-sectioned 1,598 to **1,804**, rolled-up 1,266 to
> **1,460**, cycles 21 to **26**, `###` sections 1,388 to **1,740**. `classify.ps1`: **0 unmapped**, no
> new functional group needed, the chapter count stays at 27. `verify.ps1`: **0 missing, rubric 34/34**.
> One honest caveat up front: this delta spans releases **v1.143.0 through v1.152.0** (roughly ten
> releases with no intervening onboarding sweep), so per-type attribution below is derived from the
> mechanical inventory diff, not from per-release narration.
> - **The dominant application cluster is the Engagement build-out (G22 +100, 78 to 178).** The shipped
>   conference-day features: the QR badge check-in surface (organizer scanning, manual fallback,
>   attendee self-service from printed room/sponsor codes, attendance rollup), the points economy (an
>   append-only ledger plus the opt-in public leaderboard with GDPR erasure), and their use cases,
>   persistence, API and UI. The chapter's fourteen sections units plus overview were re-authored to
>   the new roster and the `00-index.md` concern line now names all four capability families.
> - **The dominant framework cluster is the enterprise wave (v1.150.0, ADRs 073-078; +61 across
>   G02/G05/G07/G08/G09/G12/G14/G16).** Audit trail (`AuditTrailEntry`,
>   `AuditTrailSaveChangesInterceptor`, `MMCA.Common.Infrastructure/Persistence/AuditTrail/`), the
>   scheduler (`IScheduledJob`, `ScheduledJobRunner`, `SchedulerMetrics`), multi-tenancy
>   (`TenantContext`, `TenantSaveChangesInterceptor`, `TenantResolutionMiddleware`,
>   `TenancySettings`), hybrid caching (`HybridCacheService`, `RedisPrefixScanner`), and the GDPR
>   data-export generalization (`ExportUserDataHandlerBase<TUser, TQuery>`,
>   `DataExportControllerBase<TQuery>`, `IUserDataExportSection`, `CsvWriter`).
> - **The one removed type is a move-to-Common, not a deletion.** `UserDataExportDTO` left
>   `MMCA.ADC.Identity.Shared.Users` and reappears in G08 under `MMCA.Common.Shared.Privacy`
>   alongside `UserDataExportSectionDTO` and `PrivacyFeatures`; the ADC Identity chapter (G24)
>   sections were updated accordingly.
> - **Conference additions (+44 across G17-G21):** sponsors (the `AddSponsors` migration family and
>   home-page sponsor rail), the per-event organizer contact email, the room-name unique index, and
>   decision-support/session additions; plus **+194** rolled-up test types in the testing chapter
>   (G25 classifier id, chapter 27) covering all of the above.
> - **Graph and cycle movement.** Edge resolution: **11,706** namespace-visible (~96%), **481**
>   globally-unique fallback (358 to 481), **28** dropped ambiguous (unchanged). Cycles 21 to 26;
>   three of the 26 are now identical-name fallback artifacts rather than real dependencies (the
>   `SelfHttpWarmupTask` service pair, plus the new test pairs `Priority` at
>   `MMCA.Common.Infrastructure.Tests/Persistence/Conversions/EnumerationValueConverterTests.cs` /
>   `MMCA.Common.Shared.Tests/ValueObjects/EnumerationTests.cs` and `GateTestContext` at
>   `MMCA.Common.Infrastructure.Tests/Persistence/AuditTrail/AuditTrailModelGateTests.cs` /
>   `MMCA.Common.Infrastructure.Tests/Scheduling/SchedulerModelGateTests.cs`). The largest new
>   genuine cycle is the eight-member G07 interceptor SCC around `ApplicationDbContext` (now including
>   `AuditTrailSaveChangesInterceptor` and `TenantSaveChangesInterceptor`).
> - **Method note: this pass re-authored 118 units, then deduplicated against unit rosters.** The
>   approved scope was 102 units (83 sections units mapped from the added/moved type sets, 17
>   overviews, the testing rollup); the G18 repack fallout then required its remaining 11 sections
>   units (`plan.ps1` regrew the chapter to 19 sections units), and five newly-packed units with no
>   prior part (G07 p02/p11, G14 p06, G21 p07, testing p07) were authored to close the packing.
>   Deduplication removed **71** stale duplicate section copies across 11 not-re-authored parts,
>   emptying five part files (removed). 35 sole-copy sections remain in parts whose new roster no
>   longer lists them (placement drift, coverage intact per `verify.ps1`); they reconcile at the next
>   repack re-author.
> - **Spot-checks.** All 16 authored overview/rollup parts were adversarially spot-checked: 15
>   CONFIRMED, one DRIFTED on a citation nit (the G02 overview cited the PII-erasure fitness rule at
>   `ArchitectureRules.Governance.cs`, a shared helper; the rule method
>   `EntitiesWithPiiImplementAnonymizable` lives at `ArchitectureRules.Governance.cs`); the
>   citation was corrected in place, alongside one cosmetic line-count fix in the G05 overview flagged
>   by an otherwise-CONFIRMED check.

> **Regeneration note (re-verified against current source, devops-scope refresh, 2026-08-14).** A scoped
> refresh of the five hand-authored DevOps chapters (outside the type pipeline; last refreshed
> 2026-08-02) against MMCA.Common `3ba8d13` and MMCA.ADC `e129c82f`. Each chapter was drift-checked
> read-only first, then re-authored targeted-sections-only; all five verdicts were TARGETED, no full
> re-author and no node-count change (the type inventory was already current from the v1.152.0 sweep).
> - **devops-cicd (3 fixes):** the integration-tests gate now guards roughly 390 `[Fact]` methods
>   (was 330), the three freshness jobs grant two read privileges, `actions: read` plus
>   `contents: read` (`deploy.yml/610-612/667-669`), and the Testcontainers-tier description
>   cite moved to `cross-service-tests.yml`.
> - **devops-iac:** new coverage for the post-08-02 pure-insertion bicep additions: the daily ACR
>   purge task (`foundation.bicep`, a third foundation resource), the two
>   `Telemetry__Disable*Metrics` env vars on all six apps (`main.bicep`), the private
>   DataProtection key-ring container (`main.bicep`) with Identity/UI wiring (>) and the explicitly-not-implemented Key Vault Crypto User follow-up, the
>   `KeyVault__Uri` config source on five apps (Gateway excluded), and the
>   `Scheduler__PollingIntervalSeconds` / `Outbox__DeadLetterRetentionDays` settings; every
>   `main.bicep`/`foundation.bicep` cite was re-derived (insertion offsets of +15 to +101).
> - **devops-aspire:** the Gateway's three forwarder configs with explicit activity timeouts and the
>   two new `Gateway:*` knobs (`Gateway/Program.cs`), the eighth `MMCA.Common.Aspire.Hosting`
>   extension `WithE2eRegistrationThrottleLift` (`Extensions.cs`, replacing the inline AppHost
>   throttle lift), a new subsection for `AddCommonKeyVaultConfiguration` / `AddCommonDataProtection` /
>   `AddScheduledJobs` (each no-ops when its config key is absent), the four-meter OTel list, and a
>   full AppHost/Extensions cite sweep.
> - **devops-runbooks:** the restore-drill narrative was inverted to match source: the DR doc now
>   documents three automated paths with the weekly cron as the enforcing one, and a six-row drill
>   ledger, latest 2026-08-10 (`DISASTER-RECOVERY.md`); the stale OPERATIONS.md 3-day-window
>   caution was dropped (fixed at source in ADC `1dd53f8d`); roughly 20 `main.bicep` cites re-anchored.
> - **devops-testing:** all 45 per-project rows re-derived from the regenerated inventory (methodology
>   unchanged: distinct inventory nodes), roll-ups now 875 Common + 658 ADC = 1,533 types (was 1,246);
>   FACTS-owned fitness numbers moved to 100 methods / 32 bases / 78 executed by Common's own build
>   (`FACTS.md`), with `ModuleConformanceTestsBase` and its Common-repo test class newly
>   covered; the shipped-package roll-up is now 95 (was 89).

> **Regeneration note (re-verified against current source, 2026-08-18 full drift sweep).** Regenerated
> with MMCA.Common at `0b19b56` and MMCA.ADC at `018ccc50` (both clean; `FACTS.md` stays the source of
> truth for version and package figures). Net change since the v1.152.0 pass: **+201** distinct nodes
> (3,264 to **3,465**), 0 removed, individually-sectioned 1,804 to **1,890**, rolled-up 1,460 to
> **1,575**, `###` sections 1,740 to **1,834**, cycles 26 to **30** (four new deliberate
> fitness-test/map pairs: `CancellationTokenFitnessTests`+`CancellationTestMap`,
> `IdempotencyFitnessTests`+`IdempotencyTestMap`, `NamespaceCycleFitnessTests`+`CycleTestMap`,
> `EventScopeFitnessTests`+`FakeConsumerMap`; the three name-collision artifact pairs are unchanged).
> Edge resolution moved to **12,293** namespace-visible (~96%), **493** globally-unique fallback, **29**
> dropped ambiguous. `classify.ps1`: **0 unmapped**; `verify.ps1`: **0 missing, rubric 34/34**.
> - **Governance event, two classifier rules approved 2026-08-18 (no new group needed).**
>   `MMCA.Common.Domain.IntegrationEvents` maps to G04, created for the first framework-shipped
>   concrete integration event, `OutputCacheEvictionRequested`
>   (`MMCA.Common.Domain/IntegrationEvents/OutputCacheEvictionRequested.cs`, a frozen-contract
>   candidate per its ADR-010 versioning remarks); and `MMCA.ADC.Gateway` maps to G16, created for the
>   first first-party type in the Gateway host, `Http2ForwardingConfigFilter`
>   (`MMCA.ADC.Gateway/Http2ForwardingConfigFilter.cs`, the `ForwardHttp2` h2c rollback switch),
>   placed with the gateway edge teaching in group-16. Both were unmapped refusals; neither is a
>   cohesive new subsystem, so the chapter count stays at 27.
> - **Framework edge hardening dominates the Common delta (G12 +11, G16 +9).** Optimistic HTTP
>   concurrency (`ConcurrencyETag`, `SupportsIfMatchAttribute`), Redis fixed-window rate limiting
>   (`RedisFixedWindowRateLimiter` and settings/lease/algorithm), event-driven output-cache eviction
>   (the `OutputCacheEviction*` handler/extensions/metrics in `MMCA.Common.API/Caching/`), the
>   idempotency opt-out `NonIdempotentAttribute`, and the gateway hardening family
>   (`DownstreamServiceHealthCheck`, `GatewayCorrelationExtensions`/`Middleware`,
>   `GatewayDownstreamRegistry`, `GatewayHealthCheckExtensions`, `GatewayRateLimitingExtensions`/
>   `Settings` in `MMCA.Common.Aspire/Gateway/`).
> - **The CQRS pipeline grew two decorator families (G05 +7):** `AuthorizationCommandDecorator`/
>   `AuthorizationQueryDecorator` (with `IRequiresPermission`), `TimeoutCommandDecorator`/
>   `TimeoutQueryDecorator` (with `IHasTimeout`), and the `CqrsMetrics` meter they record into.
> - **The specification stack relocated Application to Domain (G03 +7, G07 +3, G01 +3).**
>   `QuerySpecification<T,TId>`, `OrderExpression`, `SpecificationComposer`, `SpecificationExtensions`
>   and `ParameterReplacer` now sit in `MMCA.Common.Domain/Specifications/` as their own files
>   (`ParameterReplacer` moved out of `CrossSourceSpecification.cs`), `SpecificationEvaluator` has its
>   own file under Infrastructure, and keyset pagination arrived end to end: `KeysetPageRequest`/
>   `KeysetCollectionResult<T>`/`KeysetCursor` (`MMCA.Common.Shared/Abstractions/KeysetPagination.cs`)
>   plus `KeysetQueryBuilder` (Infrastructure).
> - **Messaging resilience (G04 +2, G14 +1, G07 +1):** `FaultIntegrationEventConsumer<TEvent>`,
>   `InboxDisabledWarningService`, `BrokerMetrics` and `BrokerResilienceDefaults`.
> - **ADC additions:** the `SessionScoringSweepJob` background job with `SessionScoreStamp`/
>   `SessionScoringCandidate` (G19 +3), `UserSessionBookmarkCacheEvictionHandler` (G22 +1), and
>   notification DTO projection (`PushNotificationDTOProjection`/`Projector`, G10 +2).
> - **The device-capability chapter flipped its adoption story:** 13 `Maui*` capability services in
>   `MMCA.Common.UI.Maui` are now fully implemented (they were inert fallbacks at the last pass), with
>   `ServerTokenStorageService`/`WebFormFactor` web counterparts; the chapter overview and four
>   section parts were re-authored to the implemented reality.
> - **Testing growth (G25 +152 nodes):** roughly 250 new per-`[Fact]` classes net across ten test
>   assemblies, rolled up per the standing exception, plus four new individually-sectioned reusable
>   bases (`CancellationTokenConventionTestsBase`, `IdempotencyConventionTestsBase`,
>   `NamespaceCycleTestsBase`, `ProtoContractTestsBase`) and the `ProtoScope`/`ProtoScopeKind` model.
> - **Authoring pass and verification:** 24 units re-authored across 12 chapters. Adversarial
>   spot-checks returned CONFIRMED on all sampled units after one repair: the G16 overview claimed
>   every `GatewayRateLimitingSettings` property carries `[Range]`, but `BypassPathPrefixes`
>   (`MMCA.Common.Aspire/Gateway/GatewayRateLimitingSettings.cs`) does not; the prose now says the
>   three numeric properties. The v1.135.0 backlog of sections with corrected citations but unverified
>   bodies remains open outside the parts re-authored here.

> **Regeneration note (re-verified against current source, 2026-08-23 full drift sweep).** Regenerated
> at MMCA.Common `0110aee` + MMCA.ADC `96f0919a` (both clean; prior pass `0b19b56` / `018ccc50`).
> Net change: **+203** distinct nodes (3,465 to **3,668**), 0 removed, 0 regrouped; `classify.ps1`
> reports 0 unmapped and the per-group counts sum to 3,668. Individually-sectioned types 1,890 to
> **2,001**, roll-ups 1,575 to **1,667**, `###` sections 1,834 to **1,910**, cycles 30 to **34**.
> - **Password-reset vertical (G08 +8, G12 +5, G14 +2, [ADR-091](https://ivanball.github.io/docs/adr/091-cache-backed-password-reset.html)):** the cache-backed
>   forgot/reset-password flow: `ForgotPasswordHandlerBase<TUser, TCommand>`
>   (`MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs`) and its
>   Reset sibling, `PasswordResetTokenService` (`MMCA.Common.Infrastructure/Auth/PasswordResetTokenService.cs`),
>   `PasswordResetSettings` (`MMCA.Common.Application/Auth/PasswordResetSettings.cs`), and
>   `PasswordResetAuthControllerBase<TForgotPasswordCommand, TResetPasswordCommand>`
>   (`MMCA.Common.API/Controllers/PasswordResetAuthControllerBase.cs`).
> - **Event upcasting (G03 +1, G05 +2, [ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html)):** `IEventUpcaster<in TSource, out TTarget>`
>   and `EventUpcasterRegistry` (`MMCA.Common.Application/Services/EventUpcasterRegistry.cs`).
> - **ADC Conference application (G18 +33):** the session-selection decision-support vertical
>   (`GetContentSimilarity`, `GetSessionSelectionDashboard`, `GetSpeakerSessionOverlap`, >   `GetCategoryDistribution` under `MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/`, >   incl. `IAiScoringService` at `.../ScoreEventSessions/IAiScoringService.cs`), calendar export
>   (`ExportEventCalendarQuery`/`ExportSessionCalendarQuery`), and new sponsor/category/question
>   update use-cases; G17 +4, G19 +1, G20 +1, G21 +9, G23/Identity +5, G26/Live +1, G15 +2, G07 +2
>   ride the same waves.
> - **Testing growth (G25 +127):** per-`[Fact]` classes rolled up per the standing exception; the
>   individually-sectioned reusable base set in group-27 now counts 240 types.
> - **Level-repack fallout (the reason 17 extra parts were re-authored):** `plan.ps1`'s repack moved
>   174 existing sections across unit boundaries beyond the delta-touched units (G08, G15, G18 p03/p06-p16,
>   G19, G21, G22). A deterministic heading-vs-membership scan over `parts/` confirms 0 stale sections
>   remain; the residual duplicate headings in group-23/group-24 are distinct same-name types (two
>   `OptionState` component states; `UserDeleted` domain event vs integration event), not leftovers.
> - **Cycles 30 to 34:** four new SCCs, each wholly inside one group: two in G12
>   (`InsecureJwtMetadataWarningStartupFilter` / `WebApplicationBuilderExtensions` and
>   `MiddlewarePipelineBuilder` / `WebApplicationExtensions`) and two test-only in G25
>   (`AnonymousEndpointTestsBaseTests` / `DriftedTests` / `StaleAllowListTests` / `ConformantTests`,
>   and `EventUpcasterFitnessTests` / `UpcasterTestMap`).
> - **Outside the type pipeline:** `devops-iac` was re-authored against the 2026-08-22 FinOps
>   second-stage Bicep changes (`MMCA.ADC/infra/main.bicep`, `foundation.bicep`; ADC PRs #135/#136);
>   `CONCEPT-MAPS.md` needed no change (27 groups, 15 packages unchanged); the `00-primer.md` ADR
>   table gained rows 090-096 from the canonical index.
> - **Authoring pass and verification:** 73 parts re-authored across 16 group chapters (52 approved
>   units + the 17 repack-fallout units + 3 G18 units + `devops-iac`), authored against real source
>   with `path:line` citations. `verify.ps1`: **0 missing**, rubric **34/34**. All adversarial
>   spot-checks (overviews of G03/G05/G07/G08/G12, G08-p02, G15-p04) returned CONFIRMED.

---


> **Regeneration note (re-verified against current source, 2026-09-02 full drift sweep).** Regenerated
> at MMCA.Common `5f4d9e2` + MMCA.ADC `2b77dc07` (both clean; prior pass `0110aee` / `96f0919a`, ten
> Common releases v1.161 to v1.181 in between). Net change: **+537** distinct nodes (3,668 to **4,205**),
> 593 added and 56 removed by name, **813** relocated (same type, new `file`), 0 regrouped;
> `classify.ps1` reports 0 unmapped and the per-group counts sum to 4,205. Individually-sectioned types
> 2,001 to **2,273**, roll-ups 1,667 to **1,932**, `###` sections 1,910 to **2,188**, cycles 34 to **36**,
> edges 15,334 by namespace / 586 by unique-name fallback / 38 dropped.
> - **Governance event, classifier extension (G16 +14):** the new `MMCA.Common.Gateway` package
>   (`Source/Hosting/MMCA.Common.Gateway/`, v1.163 hardening wave) fit no rule and `classify.ps1` refused
>   by design. Approved 2026-09-02: one prefix rule `MMCA.Common.Gateway` to **G16**, the same home the
>   2026-08-18 decision gave the ADC gateway host types (that namespace now holds 0 types, its
>   `Http2ForwardingConfigFilter` having moved into the package). No new group. Members: `GatewaySettings`
>   and its six nested settings records (`MMCA.Common.Gateway/GatewaySettings.cs`),
>   `GatewayReverseProxyExtensions` (`GatewayReverseProxyExtensions.cs`), `ForwardedHeadersExtensions`
>   (`ForwardedHeadersExtensions.cs`), the two `Configuration/*ConfigFilter` types,
>   `RateLimiting/GatewayRoutePolicyExtensions.cs` and `Transforms/GatewayTraceHeaderTransformProvider.cs`.
> - **Multi-device refresh sessions (G08 +11, G07 +3, [ADR-097](https://ivanball.github.io/docs/adr/097-multi-device-refresh-sessions.html)):**
>   `RefreshSession` (`MMCA.Common.Domain/Auth/RefreshSession.cs`), `IRefreshSessionStore`,
>   `SessionStampingTokenService`, `RefreshSessionSettings`, `EFRefreshSessionStore` and
>   `RefreshSessionCleanupService`; `AuthorizationPolicies` removed. PBKDF2-only hashing
>   ([ADR-102](https://ivanball.github.io/docs/adr/102-pbkdf2-only-password-hashing.html)) is a body change to `PasswordHasher`, not a type change.
> - **Generic write side (G05 +19, G18 +26/-8, G12 +4, [ADR-099](https://ivanball.github.io/docs/adr/099-generic-write-side-entity-commands.html)):**
>   `UpdateEntityCommand<TEntity, TUpdateRequest, TIdentifierType>`, `IEntityUpdateApplier<...>`,
>   `MutateEntityHandlerCore<...>`, the child-entity handler bases and `CqrsContractInspector`
>   (`MMCA.Common.Application/UseCases/`), `CrudEntityControllerBase<...>` in the API; in ADC the
>   hand-written `Update{Activity,ConferenceCategory,Sponsor}Command/Handler` pairs are gone, replaced by
>   per-entity `*UpdateApplier` + `*FieldRules<T>` families.
> - **Outbox from messaging mode (G04 +4, G14 +6, [ADR-100](https://ivanball.github.io/docs/adr/100-outbox-opt-in-resolved-from-messaging-mode.html)):**
>   `OutboxDisabledNoticeService`, `EventNameResolver`, `ScopedIntegrationEventHandlerBase<T>`,
>   `DecoratorPipelineSeal`, `ServiceBusEmulatorSupport`; the `I*Settings` interfaces
>   (`IApplicationSettings`, `IConnectionStringSettings`, `IJwtSettings`, `ISmtpSettings`,
>   `IPushNotificationSettings`) and the `DefaultEngineDbContextFactories` family removed.
> - **Move-to-Common wave (G15 +27, G16 +12, G27 +3):** `IPublicLinkBuilder`, `NavigationPublicLinkBuilder`,
>   `InfiniteScrollSentinel`, `ListPageActions`, `MauiPublicLinkBuilder` and `ConcurrencyETag`
>   (`MMCA.Common.Shared/Http/ConcurrencyETag.cs`) left their ADC chapters for the Common ones;
>   `IUiReadCache`/`UiReadCache`, the toast/dialog services and `ModelValidation` are new in G15; the h2c
>   health-check family, `BrokerSelection` and `ServiceBusEmulatorResource` are new in G16.
> - **ADC Conference UI (G21 +44):** per-entity `*CreateModel`/`*EditModel`/`*FormModel` families,
>   `EventFilteredListPageBase<TDto>`, `DetailPageBase`, `ScorePollHost`; Engagement/Live/Identity/Host
>   ride the same waves (+4/+4/+3/+1).
> - **Testing growth (G25 +383):** per-`[Fact]` classes rolled up per the standing exception; the
>   individually-sectioned base set in group-27 gained `MmcaGatewayHardeningTestsBase<TEntryPoint>`,
>   `ServiceBusEmulatorFixtureBase`, `DataResidencyTestsBase` ([ADR-105](https://ivanball.github.io/docs/adr/105-data-residency-build-gate.html)) and
>   `BunitComponentTestBase` ([ADR-103](https://ivanball.github.io/docs/adr/103-bunit-component-test-tier.html)).
> - **Outside the type pipeline:** all five `devops-*` chapters were re-authored (every cited workflow,
>   Bicep and AppHost file had newer commits: ADC `deploy.yml` 7 commits incl. the revision-activation
>   gate, Common `ci.yml`/`release.yml` 08-31, `main.bicep` 8 commits); `devops-cicd` dropped the removed
>   `cutover-per-service-dbs.yml` and, per the approved coverage-gap fix, gained a section on
>   `claude.yml`/`claude-code-review.yml` (both repos) and ADC `maui-audit.yml`. `CONCEPT-MAPS.md` moved
>   from fifteen to the FACTS-owned 17 packages. The `00-primer.md` ADR table gained rows 097-106, struck
>   032 (by 102) and 050 (by 097), and amended 003/026/034.
> - **Authoring pass and verification:** 184 of 196 units re-authored (112 in a first wave cut off by a
>   spend limit, 72 in the resumed wave; 11 unchanged units reused as-is) plus the five devops chapters and
>   the concept maps, all against real source with `path:line` citations. `verify.ps1`: **0 missing**,
>   rubric **34/34**. Adversarial spot-checks: G18-p19 CONFIRMED; G20-p00 DRIFTED on four `Program.cs`
>   walkthrough lines off by one to two (corrected to); G18-p18
>   DRIFTED on an invented `Checkbox` question type (corrected to `Text`; `QuestionInvariants.cs`
>   switches only on Rating, Text and Email).

> **Regeneration note (re-verified against current source, 2026-09-05 full drift sweep).** Regenerated
> at MMCA.Common `f994eb1` + MMCA.ADC `977a9776` (both clean; prior pass `5f4d9e2` / `2b77dc07`, five
> Common releases in between: v1.182.0 to v1.186.0). Net change: **+46** distinct nodes (4,211 to
> **4,257**), 68 added and 22 removed by name, **418** line-shifted and **1,278** relocated (same type,
> new namespace and/or path with no diff hunk in its span), 111 body-changed, 43 regrouped;
> `classify.ps1` reports 0 unmapped and the per-group counts sum to 4,257. Individually-sectioned
> types 2,273 to **2,286**, roll-ups 1,932 to **1,971**, `###` sections 2,188 to **2,204**, cycles 36
> to **37**, edges 15,415 by namespace / 589 by unique-name fallback / 42 dropped.
> - **Per-group movement** (25 of 27 groups moved; G01 and G06 are unchanged):
>   - **G02 Domain Building Blocks** (36): `Money` body (`Money.cs`, a doc-comment cref only); 10 relocated by the v1.184.0 namespace split.
>   - **G03 Querying** (38), **G05 CQRS pipeline** (57), **G11 Navigation** (12), **G12 API hosting** (81), **G20 Conference API/gRPC** (44), **G21 Conference UI** (146, 126 relocated) and **G27 Device capability layer** (99, 83 relocated): citation-only drift from the namespace split, fixed by `fixcites.ps1` with no author.
>   - **G04 Events + Outbox** (37): `IntegrationEventConsumerExtensions` body (`IntegrationEventConsumerExtensions.cs`); `OutboxSettings` regrouped in from G14.
>   - **G07 Persistence & EF Core** (122): `DomainEventSaveChangesInterceptor` body (`DomainEventSaveChangesInterceptor.cs`); the 11 persistence/audit-trail/connection-string/data-source/tenancy settings types regrouped in from G14; 13 host-level services (file storage, image processing, native push, `TenantContext`, the upcasting/fault consumers, `PeriodicBackgroundService`) regrouped out to G14.
>   - **G08 Auth** (90): `JwtSettings`, `JwksSettings`, `JwtSigningAlgorithm` regrouped in from G14. **G09 Caching** (9): `CacheSettings` regrouped in from G14.
>   - **G10 Notifications** (57): `NotificationHub` body (`NotificationHub.cs`). **G13 gRPC contracts** (6): `DependencyInjection` body (`DependencyInjection.cs`).
>   - **G14 Module system** (69): `DeleteUserHandlerBase<TUser, TCommand>` (`DeleteUserHandlerBase.cs`), two `DependencyInjection` roots and `UserUseCaseLog` (`UserUseCaseLog.cs`) body-changed; 16 settings types out to G04/G07/G08/G09, 13 host-level services in from G07 (net 72 to 69).
>   - **G15 Common UI** (117): `AuthenticatedServiceBase` (`AuthenticatedServiceBase.cs`; namespace now `MMCA.Common.UI.Services.Api`, tokens via `...Services.Auth.Tokens`) and `ResultUiExtensions` (`ResultUiExtensions.cs`) body-changed.
>   - **G16 Aspire** (60): added `HealthEndpointPaths` (`HealthEndpointPaths.cs`), `ProbeTelemetryFilter` (`ProbeTelemetryFilter.cs`) and `ProbeTelemetryFilterProcessor` (`ProbeTelemetryFilterProcessor.cs`), the probe-telemetry suppression; `DownstreamServiceHealthCheck` and `Extensions` (`Extensions.cs`) body-changed.
>   - **G17 Conference domain** (99): `Event` (`Event.cs`), `SessionAiScore` (`SessionAiScore.cs`) and `SessionAiScoreDTO` (`SessionAiScoreDTO.cs`) body-changed (model + prompt versioning persisted per score, ADR-111).
>   - **G18 Conference application** (303): `IAiScoringService` (`IAiScoringService.cs`, now carries `ModelId` + `PromptVersion`), `ScoreEventSessionsHandler`, `GetSessionSelectionDashboardHandler` and `EventDTOMapper` (`EventDTOMapper.cs`) body-changed.
>   - **G19 Conference infrastructure** (37): added `AnthropicOutputConfig` (`AnthropicScoringService.cs`), `AnthropicJsonSchemaFormat`, `AnthropicUsage` and `ScoringInstruments` (schema-constrained output + token metering); `AnthropicScoringService` and its request/response records, `EventConfiguration` and `SessionAiScoreConfiguration` body-changed.
>   - **G22 Engagement module** (193) / **G26 Engagement live layer** (85): 14 types regrouped from the live layer into the module chapter (the `SessionLive`/`LivePoll`/`SessionQuestion`/`LiveEvent` UI services, the `SessionLookupService` family and the three live-poll EF configurations).
>   - **G23 Identity module** (90): `DeleteUserHandler` body (`DeleteUserHandler.cs`). **G24 ADC host** (17): `AppDelegate` (`AppDelegate.cs`) and `MauiProgram` (`MauiProgram.cs`) body-changed.
>   - **G25 Testing** (2,315): +61 / -22 by name (nested fakes and specs re-homed per test class, e.g. `BetaSpecification`, `FakeEntity`, `DriftedTests`; the new 11-type `MMCA.ADC.Conference.Scoring.Evaluation.Tests` project with `GoldenReplayTests`, `PromptContractTests`, `LiveJudgeTests`; per-repo `FolderWidthTests` subclasses, ADR-109; the probe-telemetry tests), 80 body-changed; the per-project rollup counts moved for five projects (Common Infrastructure 380 to 403, Aspire 41 to 44, Shared 44 to 45, ADC Conference Infrastructure 14 to 15, Scoring.Evaluation 0 to 11).
> - **Handled mechanically (no re-authoring):** 6,742 citation remaps over 193 part files (209 flagged for an author: 119 inside a modified range, 80 ambiguous basenames, 10 in deleted files); 624 section blockquotes rewritten for the relocated types that carry their own section (the other relocated types are rolled-up test classes with no blockquote); 867 section repacks (57 flagged); after authoring, 170 cross-links to the 43 regrouped types retargeted by script, one stray leftover part (live-layer p08, three sections already moved) removed, and a duplicate rollup narrative that the unit split had left in testing p08 removed.
> - **Authoring pass:** 66 units re-authored (9 overview, 1 rollup, 56 sections) across 19 groups plus 4 devops chapters, all against real source with `path:line` citations; 1,154 tool calls in total against 15,266 on the 2026-09-02 sweep. Adversarial spot-checks: G04-p00, G07-p00, G08-p00, G09-p00, G14-p00, G16-p00 all CONFIRMED.
> - **Outside the type pipeline:** 4 of 5 `devops-*` chapters refreshed, each because a file it cites has newer commits than the chapter: `devops-cicd`, `devops-testing` and `devops-aspire` for MMCA.ADC `deploy.yml` 4598c679 (2026-09-05: AI scoring evaluation gate TD-22, `scoring` path filter, cross-browser freshness gate), `devops-iac` for MMCA.ADC `infra/main.bicep` 4598c679 (AI-scoring token-ceiling alert) and MMCA.Common `samples/deployment/main.bicep` dd0b6a9 (SQL connection string as a Key Vault `sql-conn` secretRef). The `devops-testing` per-project test-type table was reconciled to this scan (Common 1,420, ADC 770, combined 2,190).
>   - Coverage gap logged as an exception: `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Fixtures/observability-main.bicep` is an architecture-test fixture (input to the observability-convention fitness base), not deployed infrastructure, so no devops chapter covers it.
> - **CONCEPT-MAPS.md:** 289 mechanical checks, 0 mismatches; no relationship-level edit, because none of the 43 regrouped types is named in a diagram.
> - **Verification:** `verify.ps1`: **0 missing**, rubric **34/34**.
> - **Governance events:** no new group. Classifier change accepted by the user on 2026-09-05: 36 dead `O` overrides in `classify.ps1` (keyed on pre-split namespaces) were re-keyed to the post-split namespaces, which produced the 43 regroups above (G14 settings to G07/G08/G09/G04; G07 host-level services to G14; G26 live UI services to G22).
> - **Same-day follow-up pass (2026-09-05, second PR):**
>   - **Rubric v2 retag** ([ADR-110](https://ivanball.github.io/docs/adr/110-rubric-v2-category-realignment.html)): the 297 section-16 Maintainability tags became section 15 Best Practices & Code Quality (289) or section 34 Architecture Governance & Documentation (8, where the sentence is about coupling, tech debt or shotgun surgery); the 137 section-10 Cross-Cutting tags moved to the category that absorbed their criterion, chosen by the tag's own sentence (12 Performance & Scalability 49, 29 Resilience 27, 17 DevOps & Deployment 20, 6 CQRS & Event-Driven 19, 9 API & Contract Design 12, 13 Observability 10); 35 outbox/bus/consumer sections in groups 04 and 14 gained `[Rubric §10, Messaging & Integration Architecture]` and 25 AI session-scoring sections gained `[Rubric §16, AI-Native Application Architecture]`; the primer's Part A list, the concept-map rubric diagram, the matrix below and the authoring spec now carry the v2 names. `verify.ps1` still reports 34/34.
>   - **devops-iac bicep cites:** an evidence-verifier sample (44 of 221 `main.bicep` cites) found every single-line pinpoint cite in the six-app section landing one line early on the preceding comment; 61 cites were corrected (26 comment-landing singles, 27 shorthand `:N` numbers, 8 verifier-specific items incl. one wrong parameter mapping), all against the committed f2623329.
>   - **Flagged citations:** of the 209 flagged at the gate, 100 had already been fixed by the sweep's authors, 6 were resolved by the new `fixcites.ps1 -Residual` text-match pass, and the remaining 92 went to 36 per-part author agents (one part each, 15-call budget): about a third were genuinely stale and were corrected (line shifts after the namespace split, a file moved from `Services/` to `Sessions/Scoring/`, the soft-deleted-user marker write that moved from ADC's `DeleteUserHandler` into `DeleteUserHandlerBase.cs`), the rest were baseline-absent false positives confirmed correct against today's source; a handful of sentences also had their pre-split namespace text corrected.
>   - **Same-name headings:** the renderer already dedups repeated heading slugs (`dependencyinjection`, `dependencyinjection-1`, ...) in document order; the new `fixlinks.ps1` computes those effective anchors from the assembled part order, records them in `_typemap.tsv` (now one row per type instance with a `Namespace` column), and retargets cross-links by namespace proximity: 68 links rewritten, 33 typemap anchors suffixed, 76 confirmed already on the right instance, 58 left on the first instance (26 from overview parts, which carry no namespace, and 32 equidistant ties).
>   - **Pipeline additions** (all dry-run by default): `fixcites.ps1 -Residual`, `fixlinks.ps1`, `repack.ps1` stray-part deletion and orphan-narrative cleanup, `devops-staleness.ps1` test-count diff (`_testcounts.json`) feeding the devops-testing author, `plan.ps1` typemap `Namespace` column.

> **Regeneration note (re-verified against current source, 2026-09-15 full drift sweep).** Regenerated
> at MMCA.Common `3a98862` + MMCA.ADC `be87e1fc` (both clean; prior pass `f994eb1` / `977a9776`,
> sixteen Common releases in between: v1.187.0 to v1.202.0). Net change: **+555** distinct nodes
> (4,263 to **4,818**), 595 added and 40 removed by name, **100** relocated (same type, new
> `file`), 367 body-only, 0 regrouped; `classify.ps1` reports 0 unmapped and the per-group counts
> sum to 4,818. Individually-sectioned types 2,286 to **2,568**, roll-ups 1,971 to **2,250**, `###`
> sections 2,204 to **2,482**, cycles 37 to **44**, edges 17,598 by namespace / 724 by unique-name
> fallback / 101 dropped.
> - **Per-group movement** (24 of 28 groups moved; G01, G06, G11 and G13 are unchanged):
>   - **G02 Domain Building Blocks** (36): `AuditableAggregateRootEntity<TIdentifierType>` body (`AuditableAggregateRootEntity.cs`, a doc-comment change; the author verified no section edit was needed).
>   - **G03 Querying** (42): added `QueryTagScope` and its nested `AmbientScope` (`QueryTagScope.cs`) plus `QueryFieldContract` (`QueryFieldContract.cs`), the v1.192.0 query tags, and `StronglyTypedIdFilterStrategy<TSelf, TValue>` (`StronglyTypedIdFilterStrategy.cs`, ADR-115); `EntityQueryService`, `EntityQueryPipeline`, `EntityQueryParameters`, `QueryFieldService` and `QueryFilterService` body-changed.
>   - **G04 Events + Outbox** (38): added `OutboxOrigin` (`OutboxOrigin.cs`, the v1.195.0 outbox-origin column); `BrokerEventBus`, `BrokerMessageBus`, `InProcessEventBus`, `IntegrationEventConsumer<TEvent>`, `OutboxMessage` and `OutboxProcessor` body-changed.
>   - **G05 CQRS pipeline** (61): added `AuthorizationGate` (`AuthorizationGate.cs`, the v1.201.0 permission-claim gate), `IRequiresMfa` (`IRequiresMfa.cs`, ADR-116), `ISharedQueryCache` (`ISharedQueryCache.cs`) and `UserCacheKey` (`UserCacheKey.cs`); the authorization, caching and logging decorators, `IQueryCacheable` and `MutateEntityHandlerCore` (`MutateEntityHandlerBase.cs`) body-changed.
>   - **G07 Persistence & EF Core** (161): +40 / -1 by name. The internal-command job queue (`InternalCommandProcessor.cs`, `InternalCommandScheduler.cs`, `InternalCommandDispatcher.cs`, cleanup, metrics, administration and settings, ADR-114); the PostgreSQL engine (`PostgreSQLDbContext.cs`, `EntityTypeConfigurationPostgreSQL.cs`, ADR-113); the strongly typed id converter, comparer and model configuration (`StronglyTypedIdValueConverter.cs`, `StronglyTypedIdModelConfiguration.cs`, ADR-115); `RestrictDeleteByDefaultConvention` (`RestrictDeleteByDefaultConvention.cs`, ADR-119); the stored permission grants (`EFPermissionGrantStore.cs`, `PermissionGrantCache.cs`, `PermissionGrantRefreshService.cs`, `PermissionGrantModelGate.cs`, ADR-116); `EFRawSqlQueryExecutor` (`EFRawSqlQueryExecutor.cs`); `SensitiveDataLoggingGate` (`SensitiveDataLoggingGate.cs`, ADR-122); the upload guards `DocumentContentSniffer`, `FileUploadOptions` and `BlobNames` (`DocumentContentSniffer.cs`, v1.199.0); `EfCoreConcurrencyConflictDetector`, `UtcDateTimeConverter`, `QueryTags`. `ValReturn<T>` removed. 28 body-changed, among them `ApplicationDbContext`, `DbContextFactory`, `EFRepository`, `KeysetQueryBuilder` and `DesignTimeDbContextOptions`.
>   - **G08 Auth** (152): +63 / -1 by name. Two-factor contracts (`ITwoFactorService.cs`, `ITwoFactorStore.cs`, `ITwoFactorAuthenticator.cs`, `RecoveryCodeSet`), email confirmation (`EmailConfirmationTokenService.cs`, its requests, validators, errors and settings), stored permission grants and role administration (`PermissionGrant.cs`, `IPermissionGrantStore.cs`, `IPermissionCatalog.cs`, `IRoleAdministrationService.cs`, `StoredPermissionRoleAdministrationService.cs`, `LayeredPermissionRegistry.cs`, `AdministrationPermissions.cs`), user administration contracts (`IUserAdministrationService.cs`, `IUserAdminDTO.cs`, `SetUserRolesRequest`), the feature-flag lifecycle (`FeatureFlagRegistry.cs`, `FeatureFlagAttribute.cs`, `FeatureFlagLifetime.cs`), fallback authorization (`FallbackAuthorizationHandler.cs`), `IStronglyTypedId<TSelf, TValue>` and `StronglyTypedId` (`IStronglyTypedId.cs`, `StronglyTypedId.cs`), `RefreshSessionRevocation`, `MessageHeaders`, `AuthErrorCodes`. `RoleNames` removed from Common (the role vocabulary is app-owned since v1.201.0; it now lives in ADC Identity, G23). 18 body-changed, among them `TokenService` (`TokenService.cs`, one `permission` claim per effective permission), `AuthenticationServiceBase<TUser>`, `OwnerOrAdminFilterOptions` (`BypassRole` required), `PermissionRegistry` and `UnconfiguredPermissionRegistry`.
>   - **G09 Caching** (9): `CacheKeyNamespace` and `CacheKeyPrefixOptions` body (`CacheKeyPrefix.cs`).
>   - **G10 Notifications** (59): added `LiveChannelJoinAuthorizer` (`LiveChannelJoinAuthorizer.cs`) and `NotificationPermissionGrants` (`NotificationPermissionGrants.cs`); `NotificationHub`, `SmtpEmailSender` (transport security per ADR-122), `NotificationFeatures` and `DependencyInjection` body-changed.
>   - **G12 API hosting** (85): added `UsersAdminControllerBase<TUserDto>` (`UsersAdminControllerBase.cs`) and `RolesAdminControllerBase` (`RolesAdminControllerBase.cs`) (ADR-116) plus `StronglyTypedIdSchemaTransformer` and `StronglyTypedIdParameterTransformer` (`StronglyTypedIdSchemaTransformer.cs`); 8 body-changed, among them `MiddlewarePipelineBuilder`, `OAuthControllerBase`, `RateLimitingSettings` and `WebApplicationBuilderExtensions`.
>   - **G14 Module system** (86): added the internal-command contracts (`IInternalCommand.cs`, `IInternalCommandScheduler.cs`, `IInternalCommandAdministration.cs`, `InternalCommandDeadLetter`, `InternalCommandNameAttribute.cs`), `AmbientOrigin` and `ConsumerOriginRestore` (`AmbientOrigin.cs`, `ConsumerOriginRestore.cs`), `ApplicationNamespace` (`ApplicationNamespace.cs`), the two-factor and email-confirmation handler bases (`BeginTwoFactorEnrollmentHandlerBase.cs`, `ConfirmTwoFactorEnrollmentHandlerBase.cs`, `DisableTwoFactorHandlerBase.cs`, `RegenerateRecoveryCodesHandlerBase.cs`, `ConfirmEmailHandlerBase.cs`, `SendEmailConfirmationHandlerBase.cs`), `ImpersonatingCurrentUserService` and `ScopedUserOverride` (`ImpersonatingCurrentUserService.cs`, `ScopedUserOverride.cs`), `SmtpTransportSecurity` (`SmtpTransportSecurity.cs`, ADR-122); 16 body-changed, among them the user use-case handler bases (`DeleteUserHandlerBase.cs`, `ExportUserDataHandlerBase.cs`, `ChangePasswordHandlerBase.cs`) and both `DependencyInjection` roots.
>   - **G15 Common UI** (133): added the role and user administration UI (`RoleAdminList.razor.cs`, `RoleAdminEdit.razor.cs`, `UserAdminList.razor.cs`, their `RoleAdminService` / `UserAdminService<TUserDto>` clients, service contracts and resources), `TrustedCallerHandler` (`TrustedCallerHandler.cs`, v1.191.0), `OAuthFlowStateStore` (`OAuthFlowStateStore.cs`) and `BiometricGate` (`BiometricGate.razor.cs`); 12 body-changed, among them `NavItem` (`NavItem.cs`, `RequiredPermission`), `NotificationUIModule` (gated on the manage permission), `AuthUIService`, `MudToastService` (live-region toasts, v1.194.0), `MMCATheme` and `LayoutSettings`.
>   - **G16 Aspire** (65): added `CachedHealthReportProvider` and `HealthReportCacheOptions` (`CachedHealthReportProvider.cs`, `HealthReportCacheOptions.cs`) and ADC's `AdcAppHostFixture` / `AdcAppHostCollection` / `AdcAppHostSmokeTests` (`AdcAppHostFixture.cs`, `AdcAppHostSmokeTests.cs`, on the new `MMCA.Common.Testing.Aspire` base, ADR-117); `AppHostCompositionSmokeTests` removed; `SecurityHeadersMiddleware` (`SecurityHeaders.cs`), `GatewayRateLimitingExtensions`, `OutboxPollFilterProcessor` and both `Extensions` roots body-changed.
>   - **G17 Conference domain** (107): added the `SessionAsset` aggregate with its kind, invariants, limits, event and DTO (`SessionAsset.cs`, `SessionAssetChanged.cs`, `SessionAssetInvariants.cs`, ADR-123), `ConferencePermissionGrants` (`ConferencePermissionGrants.cs`) and `SessionizeCodeFormat` (`SessionizeCodeFormat.cs`); `Session`, `SessionDTO`, `ConferencePermissions`, `ConferenceFeatures` and the cascade-deletion domain service body-changed.
>   - **G18 Conference application** (335): +38 / -6 by name. The session-asset use cases (`UploadSessionAssetHandler.cs`, `AddSessionAssetLinkHandler.cs`, `UpdateSessionAssetHandler.cs`, `DeleteSessionAssetHandler.cs`, `GetSessionAssetsHandler.cs`, the validation rule sets, `SessionAssetAccessService.cs`), `ScoreEventSessionsInternalCommand` and its handler (`ScoreEventSessionsInternalCommand.cs`, `ScoreEventSessionsInternalCommandHandler.cs`: scoring moved from the in-process queue onto an internal command, ADR-114), `DeleteSessionAssetBlobInternalCommand`, `SessionScoringRunner` (`SessionScoringRunner.cs`), `ISessionScoresCacheEvictor`, and per-aggregate `EntityQueryService` subclasses; removed `ScoreEventSessionsCommand` / `ScoreEventSessionsHandler`, `ISessionScoringQueue` / `SessionScoringQueue`, `SessionScoringWorkItem` and `SessionScoringEnqueueResult`. 11 body-changed, among them `DeleteEventHandler`, `DeleteSessionHandler`, `RefreshFromSessionizeHandler` and `UserRegisteredHandler`.
>   - **G19 Conference infrastructure** (27): +2 / -12 by name. The hand-rolled Anthropic request/response records (`AnthropicRequest`, `AnthropicResponse`, `AnthropicMessage`, `AnthropicContentBlock`, `AnthropicOutputConfig`, `AnthropicJsonSchemaFormat`, `AnthropicUsage`), `ScoringInstruments`, `SessionScoringProcessor`, `SessionScoringSweepJob`, `SessionScoringCandidate` and `SessionScoreStamp` are gone: the model call now goes through `MMCA.Common.AI` (ADR-120) and the sweep through an internal command (ADR-114). Added `SessionAssetConfiguration` (`SessionAssetConfiguration.cs`) and `OutputCacheSessionScoresCacheEvictor`; `AnthropicScoringService`, `ModuleApplicationDbContext`, `SessionConfiguration` and `SessionizeService` body-changed.
>   - **G20 Conference API** (45): added `SessionAssetsController` (`SessionAssetsController.cs`); `SessionSelectionController`, `EventQuestionAnswersController`, `SessionQuestionAnswersController` and `DependencyInjection` body-changed.
>   - **G21 Conference UI** (153): added `SessionAssetsPanel` (`SessionAssetsPanel.razor.cs`), `SessionAssetsDownloadList`, `SessionAssetService` (`SessionAssetService.cs`), `ISessionAssetUIService`, `SessionAssetDisplay` and the two asset request records; `SpeakerDetail`, `PublicSpeakerDetail` and `DependencyInjection` body-changed.
>   - **G22 Engagement module** (194): added `EngagementPermissionGrants` (`EngagementPermissionGrants.cs`); `EngagementFeatures` and `DependencyInjection` body-changed. **G26 Engagement live layer** (85): 9 body-changed (`LivePollsController.cs`, `SessionQuestionsController.cs`, `SubmitQuestionHandler.cs`, `CreateLivePollHandler.cs`, `GetPollResultsHandler.cs`, `LivePollAuthorization.cs`, `SessionLive.razor.cs`, ...), the permission-marker adoption.
>   - **G23 Identity module** (113): added `RoleNames` (`RoleNames.cs`, moved here from Common Auth), `AdminRolesController` (`AdminRolesController.cs`), `UsersAdminController`, `UserAdministrationService`, `UserAdminDTO`, the `RoleList` / `RoleEdit` / `UserDetail` pages (`RoleList.razor.cs`, `RoleEdit.razor.cs`, `UserDetail.razor.cs`), email confirmation end to end (`ConfirmEmail.razor.cs`, `EmailConfirmationController.cs`, `EmailConfirmationService.cs`, `SendEmailConfirmationHandler.cs`, `ConfirmEmailHandler.cs`), `DeleteAvatarBlobInternalCommand` and its handler, `IdentityPermissionGrants`, `TokenPermissionGrants` (`TokenPermissionGrants.cs`) and `AuthenticationServiceSettings`; 21 body-changed, among them `User` (`User.cs`), `AuthController`, `AuthenticationService`, `DeleteUserHandler`, `SetUserAvatarHandler`, `IdentityUIModule` and `UserList`.
>   - **G24 ADC host** (22): added `BoundedCircuitHandler` with `BlazorCircuitLimitSettings` / `BlazorCircuitLimitExtensions` (`BoundedCircuitHandler.cs`, `BlazorCircuitLimitSettings.cs`) and `UiRateLimitingSettings` / `UiRateLimitingExtensions` (`UiRateLimitingSettings.cs`), the v1.188.0 security hardening; `App` (`App.xaml.cs`) and `MainActivity` body-changed.
>   - **G27 Device capability layer** (103): added `IAppLifecycleNotifier`, `AppLifecycleNotifier`, `AppResumedEventArgs` and `WindowLifecycleExtensions` (`IAppLifecycleNotifier.cs`, `AppLifecycleNotifier.cs`, `WindowLifecycleExtensions.cs`); the three local-cache stores, `ILocalCacheStore`, `DeepLinkDispatcher`, `MauiExternalAuthBroker` and `DependencyInjection` body-changed.
>   - **G28 Common AI Integration** (8): a new group, all eight types added: `AiSettings` and `AiProvider` (`AiSettings.cs`), `AiServiceCollectionExtensions` (`DependencyInjection.cs`), `BoundedChatClient` (`BoundedChatClient.cs`), `UsageRecordingChatClient` (`UsageRecordingChatClient.cs`), `AiUsageMeter` (`AiUsageMeter.cs`), `IAiTokenEstimator` (`IAiTokenEstimator.cs`) and `PromptContract` (`PromptContract.cs`), the v1.192.0 `MMCA.Common.AI` package (ADR-120).
>   - **G25 Testing** (2,643): +341 / -19 by name (the new `MMCA.Common.Testing.Aspire` package and its own tests, `MMCA.Common.AI.Tests`, `MMCA.Common.Infrastructure.PostgreSQL.Tests`, and the internal-command, permission-grant, strongly-typed-id, two-factor and email-confirmation test classes: Common Infrastructure +90, Application +54, Architecture +34, API +15, Shared +13, ADC Conference Application +21; removed the ADC scoring queue / processor / sweep tests and their fakes), 181 body-changed, 56 line-shifted; the per-project rollup counts moved for 26 projects (reconciled in `devops-testing`, see below).
> - **Handled mechanically (no re-authoring):** 3,387 citation remaps over 176 part files; 0 relocations rewritten (this delta had none); 854 section repacks with 41 flagged (13 testing-family splits across the renumbered `group-28` parts, 27 orphan headings for the removed Anthropic records, scoring queue types and `ValReturn<T>` plus the testing rollup headings, and the `RoleNames` move into `group-24-identity-module-p02`); 2 emptied part files deleted; links fixed in 96 files by the renumber. Citations flagged for an author: 379 at the gate, 23 then resolved by `fixcites.ps1 -Residual`; a dry-run re-check after the authoring pass still lists **132** across 57 parts (69 old-line-text-not-found, 21 range-end-not-found, 18 ambiguous basenames, the rest baseline-absent, deleted-file or already-correct false positives), left for a per-part follow-up pass like the 2026-09-05 one.
> - **Authoring pass:** 189 units re-authored (22 overview, 1 rollup, 166 sections) across 24 groups, all against real source with `path:line` citations, at concurrency 5 on the sections model. Adversarial spot-checks: G03-p00, G04-p00, G05-p00, G07-p00, G08-p00, G09-p00 all CONFIRMED.
> - **Outside the type pipeline:** 5 of 5 `devops-*` chapters refreshed, each because a file it cites has newer commits than the chapter: `devops-aspire`, `devops-cicd` and `devops-testing` for MMCA.ADC `deploy.yml` 64d6ffee / 29f7997d (2026-09-07 to 2026-09-10: the DataProtection KEK URI, the drift-plan fixes) and `cross-service-tests.yml` c64b9fe2 / d841f798 (the AppHost smoke tier and its ephemeral RS256 keypair); `devops-cicd` also for MMCA.Common `ci.yml` 14435b9 / 960221b (the AppHost integration test base and the PostgreSQL engine) and the 2026-09-07 security-hardening commits on every `claude*.yml`, `cost-guard.yml`, `dr-drill.yml`, `e2e.yml`, `load-test.yml`, `maui-audit.yml` and `release.yml`; `devops-iac` for MMCA.ADC `infra/main.bicep` (eight commits up to d5297706: the session-asset container, the v1.195.0 circuit-open alert) and the Identity service `appsettings.json` 5c87387e (stored permission grants); `devops-runbooks` for `dr-drill.yml` 88a129fe. The `devops-testing` per-project test-type table was reconciled to this scan (Common 1,647, ADC 824, combined 2,471; 26 projects had moved).
>   - Coverage gap: unchanged; `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Fixtures/observability-main.bicep` remains the logged exception (an architecture-test fixture, not deployed infrastructure).
> - **CONCEPT-MAPS.md:** 9 mechanical mismatches corrected: the group count 27 to 28 (the preamble twice, section 3 three times), the section 3 node label `G27` re-pointed from Testing to Common AI Integration (Testing is now `G28`), the package count 17 to 19 in section 1 (three claims, per `MMCA.Common/FACTS.md`), and ADR-052 marked superseded by ADR-121 in section 13.
> - **Verification:** `verify.ps1`: **0 missing**, rubric **34/34**.
> - **Governance events (approved by the user on 2026-09-14):** new group **G28 "Common AI Integration"** (`group-27-common-ai-integration.md`, 8 members, all from `MMCA.Common.AI`); no existing group fit because the package is self-contained (a `FrameworkReference` only, no first-party group dependency) and its concern, a governed language-model boundary, belongs to none of the persistence, pipeline or UI groups. It was inserted above the testing group in `classify.ps1`, so the testing chapter moved from slot 27 to slot 28 (`group-28-testing-infrastructure.md`: 26 part files renamed, the stale `group-27-testing-infrastructure.md` deleted, links fixed in 96 files). Second event: the G25 rule was extended so the assemblies `MMCA.Common.Testing.Aspire` and `MMCA.Common.Testing.Aspire.AppHostTests` route to Testing & Quality Infrastructure (a classifier gap, not a new group). The primer's ADR table gained rows 112 to 123 and struck 052 (superseded by 121).

> **Regeneration note (re-verified against current source, 2026-09-19 full drift sweep).** Regenerated
> at MMCA.Common `90ffa7a` + MMCA.ADC `3f203a03` (both clean; prior pass `3a98862` /
> `be87e1fc`, Common releases v1.203.0, v1.204.0 and v1.205.0 in between). Net change: **+79** distinct nodes (4,826 to **4,905**),
> 87 added and 8 removed by name, **19** relocated (same type, new `file`),
> 78 body-only, 0 regrouped; `classify.ps1` reports 0 unmapped and the per-group counts
> sum to 4,905. Individually-sectioned types 2,568 to **2,624**, roll-ups 2,250 to **2,281**,
> `###` sections 2,482 to **2,554**, cycles 44 to **44**,
> edges 17,963 by namespace / 736 by unique-name fallback / 101 dropped.
> The 8 "removed" names are not deletions: four are generic-arity renames whose new arity was already sectioned
> (`UpdateEntityCommand`/`UpdateEntityHandler` lost `TApplier`, `MutateEntityHandlerBase` lost `TEntityDTO`,
> `StronglyTypedIdFilterStrategy` gained `<TSelf, TValue>`) and four are baseline duplicates the prior taxonomy
> rolled into the testing group for lack of a membership row (`Result<T>`, `ResultConverter<T>`, `IEventUpcaster`,
> `AppHostFixtureBase<TAppHost>`); no section was deleted.
> - **Per-group movement** (13 of 28 groups moved; the rest are unchanged):
>   - **G02 Domain Building Blocks** (members 36): body 1, lineShift 3. The `IBaseEntity<TIdentifierType>` hunk is an XML-doc tag change only (`<c>init</c>` to `<see langword>`), so the section was verified and left byte-identical; the three `Enumeration` cites moved with the fitness-rule remark correction (Common #421).
>   - **G04 Domain & Integration Events + Outbox Dual-Dispatch** (members 38): body 1. `OutputCacheEvictionRequested` span touched by the scorecard-lever sweep (Common #412); walkthrough re-verified against current source.
>   - **G12 API Hosting, Middleware, Idempotency & DTO/Contract Mapping** (members 85): body 1. `EntityControllerBase` hunks are XML-doc tag changes; section verified, no textual change.
>   - **G14 Module System, Composition & Configuration** (members 86): body 2, lineShift 1. `DependencyInjection` and `MessageBusSettings` gained the broker-messaging registration path (Common #412; covered by the new `DependencyInjectionBrokerMessagingTests`).
>   - **G15 Common UI Framework** (members 138): added 5, body 8, lineShift 2. Added `BlazorCspSettings` + `BlazorCspSettingsValidator` (configurable frame-src allow-list for the Blazor CSP, Common #417), `InvariantMudLocalizationInterceptor`, `StringLocalizerPluralExtensions` and `BuiltInStrings` (the MAUI culture-pin fix, ADR-027, Common #411); body changes in `BlazorCspPolicyProvider`, `NotificationSend`, `RoleAdminEdit`, `MoneyExtensions`, `RegisterModel`/`ResetPasswordModel` and both `DependencyInjection` roots.
>   - **G16 Aspire Orchestration & Service Defaults** (members 65): body 1. `Extensions` (ServiceDefaults) touched by Common #412; re-verified.
>   - **G17 ADC Conference - Domain Model & Module Contracts** (members 112): added 5, body 3. The new **Partner aggregate** (`MMCA.ADC.Conference.Domain/Partners/Partner.cs`, ADC #207): `Partner`, `PartnerInvariants`, `PartnerType`, `PartnerDTO`, `PartnerChanged`; `ConferencePermissions` gained the Partners permissions and `EventCascadeDeletionDomainService` now cascades partners.
>   - **G18 ADC Conference - Application & Use Cases** (members 353): added 18, body 2. The Partner use-case slice end to end (create/update handlers, request mappers and validators, the per-field `Partner*Rules<T>` family, `PartnerDTOMapper`, `PartnerNavigationPopulator`, `GetPublicPartnerFilterQuery`/`Handler`); `DeleteEventHandler` and the module `DependencyInjection` registered them (ADC #207).
>   - **G19 ADC Conference - Infrastructure & Persistence** (members 28): added 1, body 2. `PartnerConfiguration` (EF config) plus the `ModuleApplicationDbContext` DbSet and `ConferenceModuleDbSeeder` rows for it (ADC #207).
>   - **G20 ADC Conference - API, gRPC Contracts & Service Host** (members 46): added 1. `PartnersController` (`MMCA.ADC.Conference.API/Controllers/Partners/PartnersController.cs`) with its 5-minute public output-cache policy (ADC #207).
>   - **G21 ADC Conference - UI** (members 168): added 15, body 16, lineShift 6. The Partner pages and models (`PartnerList`, `PartnerDetail`, `PartnerCreate`, `PartnerFormModel`/`CreateModel`/`EditModel`, `IPartnerUIService`/`PartnerService`), the home-page content alignment (`ADCHome`, `ADCHomeContent`, `ADCPartnerInfo`, `ADCPartnerCollectionResult`, ADC #207), `VenueMapLinks`, `SessionAssetComposer`, `SessionBookmarkButton` and the static category chips / Happening Now links fix (ADC #208); the `*Detail` pages migrated to `DetailPageBase`.
>   - **G28 Common AI Integration** (members 12): added 4, body 4. The guardrail layer (`IChatGuardrail`, `GuardrailVerdict`, `GuardrailChatClient`, `ChatGuardrailException`, Common #412) inserted into the delegating-client pipeline built by `AiServiceCollectionExtensions`; `AiUsageMeter`, `UsageRecordingChatClient` and `PromptContract` re-verified.
>   - **G25 Testing & Quality Infrastructure** (members 2681): added 38, removed 8, body 37, lineShift 7. The Partner test suites across Domain/Application/API/UI/E2E (`PartnerTests`, `PartnerInvariantsTests`, `CreatePartnerHandlerTests`, `PartnersControllerTests`, `PartnerListPage`/`DetailPage`/`CreatePage`, `OrganizerPartnerManagementTests`), the guardrail tests, `SqlClientEntraAuthenticationTests` (Common #415), `SliceCohesionFitnessTests` + the `SliceFixtures` handler bases, `SampleDeploymentObservabilityTests`; the 8 removals are the arity renames and duplicates above.
> - **Handled mechanically (no re-authoring):** citation remaps 645 over 103 part file(s), 78 flagged for a human (41 inside a modified range, 37 ambiguous `DependencyInjection.cs` basenames); 0 relocations; repack moves 502, 18 flagged (12 testing family headings whose members now span parts, kept as family tables in their first part; 6 orphan module-name headings in the testing chapter, removed).
> - **Pipeline fix this pass:** `repack.ps1` recorded the type name of each moved section as its first letter, so the delta could not see where a section had moved and flagged every repack-touched unit as unsectioned (89 units instead of 64). Fixed at harness commit `25c718d` before authoring.
> - **Authoring pass:** 62 units re-authored (8 overview, 1 rollup, 53 sections) across 15 groups, all against real source
>   with `path:line` citations; sections units on sonnet from per-unit briefs, overview/rollup/devops/concept-maps on opus. Struck at the gate as false positives: two Engagement/Identity parts whose only reason was the multi-layer `AssemblyReference`/`ClassReference` headings the coverage check cannot count. Six adversarial spot-checks (the five Conference overviews and the Common UI overview): all **CONFIRMED**.
> - **Outside the type pipeline:** 3 of 5 `devops-*` chapters refreshed, each because a file it cites has newer commits than the chapter;
>   `devops-cicd` was struck because its only newer commit is the `claude-code-action` version bump (Common #407) and the chapter names the action without a version.
>   - `devops-aspire`: `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json` (0a77a9fe, 2026-09-17, Partner aggregate, ADC #207).
>   - `devops-iac`: `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json` (e3f01c5b, 2026-09-15, NuGet audit sweep, ADC #205) and `MMCA.Common/samples/deployment/main.bicep` (630afc9, 2026-09-15, Common #412).
>   - `devops-testing`: nine per-project test counts reconciled to the inventory (Architecture.Tests 196 to 203, Conference.UI.Tests 56 to 63, E2E.Tests 88 to 92, Conference.Application.Tests 184 to 191, Conference.Domain.Tests 31 to 34, UI.Tests 136 to 140, Infrastructure.Tests 493 to 494, Aspire.Tests 49 to 50, Conference.API.Tests 21 to 22).
>   - Coverage gap: unchanged; `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Fixtures/observability-main.bicep` remains the logged exception (a test fixture, not an operational file).
> - **CONCEPT-MAPS.md:** 294 mechanical checks, 0 mismatches; one relationship-level edit, the section 12 module diagram now lists Partner among the Conference aggregates (`Partner.cs`).
> - **Verification:** `verify.ps1`: **0 missing**, rubric **34/34**.
> - **Governance events:** none (no new group, no classifier rule; `classify.ps1` 0 unmapped). Primer ADR table gained rows 124 (UI host as its own hardened edge, g25) and 125 (parameterized SQL only, g07/g28).

> **Regeneration note (re-verified against current source, 2026-09-23 full drift sweep).** Regenerated
> at MMCA.Common `0527211` + MMCA.ADC `0883e184` (both clean; prior pass `90ffa7a` /
> `3f203a03`, spanning Common releases v1.206.0 through v1.209.0). Net change: **+76** distinct nodes (4,913 to **4,989**),
> 93 added and 17 removed by name, **13** line-shifted (same type, new `file`),
> 61 body-only, 0 regrouped; `classify.ps1` reports 0 unmapped and the per-group counts
> sum to 4,989. Individually-sectioned types 2,624 to **2,671**, roll-ups 2,281 to **2,318**,
> `###` sections 2,554 to **2,601**, cycles 44 to **45**,
> edges 18,261 by namespace / 745 by unique-name fallback / 101 dropped.
> - **Per-group movement** (16 of 28 groups moved; the rest are unchanged):
>   - **G04 Events + Outbox** (38): body 1. `OutboxProcessor` reshaped by the Common v1.206.0 internals pass (#422); walkthrough re-verified.
>   - **G07 Persistence & EF Core** (162): added 1, body 1. `LookupRow<TId, TName>` is the new id/name projection row read by `EFReadRepository<TEntity, TIdentifierType>`.
>   - **G08 Authentication & Authorization** (153): added 1, body 3. `EmailIdentity` is the shared address normalizer now used by `EmailConfirmationTokenService`, `LoginProtectionService` and `PasswordResetTokenService` for every email-derived cache key.
>   - **G12 API Hosting** (85): body 1. `WebApplicationBuilderExtensions` gained the v1.209.0 consumer wiring (#436).
>   - **G14 Module System & Composition** (86): body 2. The Application and Infrastructure `DependencyInjection` roots moved with the AI and gate-coverage waves.
>   - **G15 Common UI Framework** (143): added 5. The Blazor Server UI-host hardening kit (`BoundedCircuitHandler`, `BlazorCircuitLimitSettings`/`Extensions`, `UiRateLimitingSettings`/`Extensions`) was extracted from ADC into `MMCA.Common.UI.Web.Hardening` (v1.206.0, #422); its sections moved here from G24.
>   - **G16 Aspire Orchestration** (65): body 1. `Extensions` (service defaults) re-verified.
>   - **G17 Conference Domain** (112): body 1. `ConferenceFeatures` now carries a second flag, `SessionScoring` (the scoring kill switch, ADC #214).
>   - **G18 Conference Application** (358): added 5, body 3. The batch event-feedback slice (`BatchAddEventQuestionAnswers*`, `EventQuestionAnswerRules`, ADC #217) plus scoring-runner changes.
>   - **G19 Conference Infrastructure** (29): added 2, removed 1, body 2. `AnthropicScoringService` replaced by the provider-agnostic `SessionScoringService` plus `SessionScoreResponseGuardrail` (ADC #215/#217).
>   - **G20 Conference API** (52): added 6, body 5. The controller split (`EventLifecycleController`, `SessionCalendarController`, `SpeakerLinksController`, `SpeakerSessionsController`, ADC #214) and the batch-answer request DTOs.
>   - **G22 Engagement Module** (195): added 1, body 3. `LivePollVotingController` split out; `EventFeedback` now posts one batch.
>   - **G26 Engagement Live Layer** (85): body 1. `LivePollsController` lost its voting actions to the new controller.
>   - **G24 ADC Host Composition** (17): removed 5. The hardening kit left for Common (see G15).
>   - **G28 Common AI Integration** (32): added 21, removed 1, body 7. `MMCA.Common.AI` became provider-agnostic (v1.207.0, #425): the `AiProvider` enum gave way to `IAiProviderFactory` + the Anthropic adapter package, plus `ChatToolPolicy`, `IChatRequestRedactor`, the golden-replay evaluation base, and `ContentPolicyGuardrail` (v1.208.0, #428).
>   - **G25 Testing & Quality Infrastructure** (2,730): added 51, removed 10, body 30. Tests for all of the above, the constructor-dependency fitness fixtures, and seven rollup counts moved.
> - **Handled mechanically (no re-authoring):** 950 citation remaps, 8 more by baseline-text match, 606 section repacks, 26 cross-link anchor rewrites; 515 citations flagged for an author.
> - **Authoring pass:** 131 units: 64 driven by the delta (10 overview, 1 rollup, 47 sections, 5 devops, concept maps) plus 67 parts opened only to repair the flagged citations, each author working from the citation list and current source. Adversarial spot-check: 6 of 6 CONFIRMED. The rollup narrative that the repack had stranded in p25 and a stale copy of the rollup table in p29 were reunited with the rollup unit under a new `## Test suites by module` heading.
> - **Outside the type pipeline:** 5 of 5 `devops-*` chapters refreshed (devops-aspire, devops-cicd, devops-iac, devops-runbooks, devops-testing) against ADC #213/#215/#216/#217/#219 and Common #436; `devops-testing` per-project counts reconciled to the inventory.
>   - Coverage gap: unchanged; `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Fixtures/observability-main.bicep` remains the logged exception.
> - **CONCEPT-MAPS.md:** 3 mechanical mismatches corrected (section 1 said 19 NuGet packages three times; `FACTS.md` says 22), and the heading anchor moved with the number.
> - **Verification:** `verify.ps1`: **0 missing**, rollup contract **0 failures**, rubric **34/34**. A path-and-length check over 7,412 full-path cites found 80 that point at a missing file or past end-of-file; 75 predate this pass (abbreviated component paths and older test-base paths) and are an open item, the 5 this pass introduced were fixed.
> - **Governance events:** none (no new group, no classifier rule). Primer ADR table gained rows 126 (event sourcing not adopted, g02/g04) and 127 (actor model not adopted, g07/g09/g10); row 124 now links g15 alongside g25.

> **Regeneration note (re-verified against current source, 2026-09-26 full drift sweep).** Regenerated
> at MMCA.Common `834a8fa` + MMCA.ADC `3a32fd34` (both clean; prior pass `0527211` /
> `0883e184`, spanning Common releases v1.210.0 and v1.211.0). Net change: **+37** distinct nodes (4,997 to **5,034**),
> 80 added and 43 removed by name, **47** line-shifted (same type, new `file`),
> 287 body-only, 0 regrouped; `classify.ps1` reports 0 unmapped and the per-group counts
> sum to 5,034. Individually-sectioned types 2,671 to **2,704**, roll-ups 2,318 to **2,330**,
> `###` sections 2,601 to **2,647**, cycles 45 to **46**,
> edges 18,427 by namespace / 745 by unique-name fallback / 97 dropped.
> - **Per-group movement** (16 of 28 groups moved; the rest are unchanged):
>   - **G04 Events + Outbox** (38): body 5. `OutboxProcessor`, `OutboxSignal`, `OutboxCleanupService`, `OutboxAdministration` and `InProcessEventBus` reworked: the processor's wait-and-wake loop now runs on the shared polling core (Common #440), plus code-health wave 2 edits (#439).
>   - **G07 Persistence & EF Core** (165): added 3, body 20. `PollingLoop` and `WakeUpSignal` (`Persistence.Polling`) are the polling core the outbox and internal-command processors now share (#440); `ColumnWidth` (`Persistence.Conversions`) is new in #439, which also touched the three engine contexts, `UnitOfWork`/`IUnitOfWork`, the interceptors, `EFRepository<TEntity, TIdentifierType>`, data-source routing and the cleanup jobs.
>   - **G08 Authentication & Authorization** (153): body 1. `TokenService` (#439).
>   - **G10 Notifications** (59): body 3. The three notification query handlers (#439).
>   - **G12 API Hosting** (88): added 3, body 4. `CommonForwardedHeaders` + `CommonForwardedHeadersExtensions` and `EntityCsvExporter<TEntityDTO>` extracted into Common by the drift-analysis wave (v1.211.0, #443); the HTTPS-redirect exemption now keys on negotiated cleartext HTTP/2 (`MiddlewarePipelineBuilder.IsCleartextHttp2`).
>   - **G14 Module System & Composition** (88): added 2, body 4. `DeleteBlobInternalCommandHandlerBase<TCommand>` + `IDeleteBlobInternalCommand` extracted (#443) and now back both ADC blob-delete commands; `ScheduledJobRunner`, `PeriodicBackgroundService` and the two password-handler bases edited (#439/#440).
>   - **G15 Common UI Framework** (153): added 10, body 2. The v1.211.0 extractions (#443): `DetailPageBase` (from the Conference UI), the email-confirmation page and UI service (`ConfirmEmail`, `ConfirmationState`, `IEmailConfirmationUIService`, `EmailConfirmationUIService`, from the Identity UI), the client-config endpoint (`ClientConfigBuilder`, `ClientConfigEndpointExtensions`, `MmcaClientConfigBootstrap`), `RatingStars` and `TokenHydrationWarmup`.
>   - **G17 Conference Domain** (111): added 1, removed 2, body 2. `SessionStatuses` moved from the Domain to the Shared project; `IEventCascadeDeletionDomainService` is gone because `EventCascadeDeletionDomainService` is now a static class (ADC #220); the `SessionDTO` description limit rose to 8,000 for long Sessionize abstracts (#224).
>   - **G18 Conference Application** (358): body 18. The scoring runner and its internal command (#224, the poll no longer finishing early), read-side handlers moved onto read repositories (#220), `SessionSyncStrategy` (#224), and the session-asset blob delete on the new Common base (#221/#222).
>   - **G20 Conference API** (52): body 2. `SessionsController` (default title sort, #223) and `SessionSelectionController` (#224).
>   - **G21 Conference UI** (162): added 1, removed 7, body 24. `DetailPageBase` left for Common (every page link now targets the G15 section); `ADCHome` binds `EventDTO`/`SponsorDTO`/`PartnerDTO` through the UI services, so its six private info/result records are gone; `SessionStatusDisplay` is new; the create/detail pages and the scoring poll tracker were edited (#220/#222/#224).
>   - **G22 Engagement Module** (194): removed 1, body 5. `IBookmarkManagementDomainService` is gone; `BookmarkManagementDomainService` is static (#220).
>   - **G26 Engagement Live Layer** (85): body 5. The five poll and question query handlers (#220).
>   - **G23 Identity Module** (107): removed 6, body 7. The email-confirmation UI moved to Common (see G15), `IdentitySettings` and `AuthenticationServiceSettings` were removed, and the avatar blob delete runs on the Common base (#221/#222).
>   - **G24 ADC Host Composition** (17): body 1. `DeviceUIModule` (#220).
>   - **G25 Testing & Quality Infrastructure** (2,771): added 60, removed 27, body 184. Tests for all of the above (15 new Common architecture fitness fixtures, 12 Common UI tests); `MMCA.ADC.Conference.Shared.Tests` fell 18 to 9 with the `SessionStatuses` move, and 14 rollup counts moved.
> - **Handled mechanically (no re-authoring):** 1,076 citation remaps, 4 more by baseline-text match, 633 section repacks, 33 cross-link rewrites; 174 citations flagged for an author.
> - **Authoring pass:** 130 units: 107 driven by the delta (9 overview, 1 rollup, 92 sections, 5 devops) plus 23 parts opened only to repair flagged citations; 59 units carried a citation-repair list. Sections units ran on sonnet from their briefs, the rest on opus. Adversarial spot-check: 6 of 6 CONFIRMED.
> - **Outside the type pipeline:** 5 of 5 `devops-*` chapters refreshed against ADC #222 (`dr-drill.yml` timeout 30 to 60 minutes, the UI host log in the E2E artifact, the audit-trail DML auditing and per-service cost tags in `main.bicep`, which also shifted every later `main.bicep` cite); `devops-testing` per-project counts reconciled to the inventory.
>   - Coverage gap: unchanged; `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Fixtures/observability-main.bicep` remains the logged exception.
> - **CONCEPT-MAPS.md:** unchanged. The one mechanical flag ("four AI packages" against the 22-package total) was a false positive: four is the AI subset, and `MMCA.Common/FACTS.md` lists exactly those four.
> - **Verification:** `verify.ps1`: **0 missing**, rollup contract **0 failures**, citation integrity **0 failures**, rubric **34/34**. `verify.ps1` gained a fourth check this pass, **anchor integrity**: every in-guide `#anchor` link must land on a heading id the renderer emits. Before it existed, a rougher scan had already fixed 46 links pointing at an existing type in the wrong chapter (40 of them `RoleNames`, which lives in G23, not G08). Its first run then found **591** dead links across 24,498. Most were two systematic classes, now repaired by `fixlinks.ps1` on every pass: 426 links to rolled-up test classes (catalogued by project, so never given a heading; they now link the per-project rollup table) and 128 to single members of a family section (now the family heading). The rest were renamed or re-slugged headings, fixed by hand, and the cycles link now uses a stable `#cycles` id. The same pass found a stale second copy of the per-project rollup table rendering above the current one (the rollup unit's id moved when the group grew); it was removed, and the rollup contract now fails on a duplicated row or a restated count that disagrees with the inventory. The last **26** named types that no longer exist in source (mostly the earlier scoring pipeline, `ScoreEventSessionsHandler`, `AnthropicScoringService`, `SessionScoringProcessor`, `SessionScoringQueue`), in prose the type-drift pipeline never reopens because the sections holding it were unchanged. A follow-up pass re-authored those sentences in 15 parts from current source (the durable scoring internal command, `ScoreEventSessionsInternalCommandHandler` plus `SessionScoringRunner`, and the AppHost smoke tier in `devops-aspire`); spot-check 4 CONFIRMED, 2 DRIFTED on framing only (an unchartered but intended rollup subsection, an evidence row that is not a cite). Anchor integrity **0 failures**.
> - **Governance events:** none (no new group, no classifier rule). The primer ADR table already matches the 127-record index.

> **Regeneration note (re-verified against current source, 2026-10-02 full drift sweep).** Regenerated
> at MMCA.Common `cd0026df` + MMCA.ADC `024e4a98` (both clean; prior pass `834a8fa` /
> `3a32fd34`, Common releases v1.212.0 through v1.218.1 in between). Net change: **+192** distinct nodes (5,042 to **5,234**),
> 205 added and 13 removed by name, **186** relocated (same type, new `file`),
> 581 body-only, 0 regrouped; `classify.ps1` reports 0 (after the approved `MMCA.Common.LoadTests` rule below; the first run refused 14) unmapped and the per-group counts
> sum to 5,234. Individually-sectioned types 2,704 to **2,776**, roll-ups 2,330 to **2,458**,
> `###` sections 2,647 to **2,720**, cycles 46 to **47**,
> edges 19,214 by namespace / 786 by unique-name fallback / 101 dropped.
> - **Per-group movement** (26 of 28 groups moved; the rest are unchanged):
>   - **G02 Domain Building Blocks (Entities, Value Objects, Aggregates)** (members 36): body 3, lineShift 5. PiiRedactor now finds [Pii] through Attribute.IsDefined with inherit: true so an override sees the base declaration, DateRange.Overlaps became inclusive at both ends, and AuditableAggregateRootEntity.SetItems always copies into a fresh list; these are the Common bug-hunt 2026-09-30 and 1.218.0 remediation waves (0cf2a909, e9c28d15), anchored by MMCA.Common/Source/Core/MMCA.Common.Domain/Privacy/PiiRedactor.cs.
>   - **G03 Querying: Specifications, Filtering & the Entity Query Service** (members 42): body 4. StringFilterStrategy.CanParseValue now overrides for the IN operator only and QueryFilterService gained validation hooks, with the three new RS0026 SuppressMessage attributes shifting QueryFieldService anchors; the filter fix is Common 1.213.1 (11434c80, server-mapped filter applied verbatim), anchored by MMCA.Common/Source/Core/MMCA.Common.Application/Services/Filtering/StringFilterStrategy.cs.
>   - **G04 Domain & Integration Events + Outbox Dual-Dispatch** (members 38): body 6. OutboxProcessor, OutboxCleanupService, OutboxAdministration and the event buses now take FrameworkTableTargets and gate on context.Engine.Capabilities.IsRelational instead of ApplicationDbContext.SupportsOutbox, and EfInboxStore takes TimeProvider; this is the 1.218.0 constructor-narrowing (ceiling 7) and per-engine contract plus the 1.216.0 TimeProvider change, anchored by MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs.
>   - **G05 CQRS: Commands, Queries & the Decorator Pipeline** (members 61): lineShift 2. No type body changed; TransactionalCommandDecorator and CacheKeyLocks only moved lines (CacheKeyLocks because ICacheService gained TryGetAsync and GetFromSharedStoreAsync), reason for the decorator shift not stated in source, anchored by MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/TransactionalCommandDecorator.cs.
>   - **G06 Validation** (members 22): body 1, lineShift 11. StrongPasswordRules<T> now takes its lengths and four character classes from the new PasswordComplexity type in Common.Shared (Level 0 to 1), and the other CommonValidationRules fragments shifted one line; the stated driver is the 1.218.0 password-rule parity gate (3 non-ASCII rows), anchored by MMCA.Common/Source/Core/MMCA.Common.Application/Validation/CommonValidationRules.cs.
>   - **G07 Persistence & EF Core** (members 177): added 13, removed 1, body 39, lineShift 10. Per-engine strategy replaces enum branching: IDataSourceEngine, DataSourceEngines, DataSourceEngineCapabilities, MigrationPolicy, RowVersionStrategy, IExplicitKeyInsertDialect, ExplicitKeyInsertGroup, four engine classes and FrameworkTableTargets were added and IdentityInsertGroup removed (RequestIdentityInsert became RequestExplicitKeyInsert), so adding an engine no longer needs a hand hunt for branches (ADR-130, e9c28d15), anchored by MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/IDataSourceEngine.cs.
>   - **G08 Authentication & Authorization** (members 162): added 9, body 21, lineShift 6. Refresh-session issue, rotation, reuse detection and session cap moved out of AuthenticationServiceBase (10 to 7 constructor dependencies) into the new IAuthSessionIssuer/AuthSessionIssuer, the SessionCookieStore family (ISessionCookieStore, SessionCookieSettings, SessionClaimsToken, SessionRefreshOutcome) was added for the same-origin proxy, and PasswordComplexity was added (e9c28d15, ADR-131), anchored by MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs.
>   - **G09 Caching** (members 9): body 4. ICacheService gained GetFromSharedStoreAsync so single-use auth records (OAuth code, reset and confirmation tokens, last 2FA step) skip the local L1 tier, plus TryGetAsync for value-type misses, and MemoryCacheService now applies Cache:DefaultDuration; reasons are a record redeemable from another replica's L1 for 30s (0439838b) and the bug-hunt items L47 and L57 (0cf2a909), anchored by MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/ICacheService.cs.
>   - **G10 Notifications (Push + In-App Inbox + Email)** (members 59): body 9. MarkAllNotificationsReadHandler became one set-based ExecuteUpdateAsync (bug-hunt L49), and ADC LiveChannelGrpcService now rejects blank or over-long channel keys, event names, bad characters and payloads over 64 KiB so the anonymous internal surface is bounded (9b423f97), anchored by MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/UserNotifications/UseCases/MarkAllRead/MarkAllNotificationsReadHandler.cs.
>   - **G12 API Hosting, Middleware, Idempotency & DTO/Contract Mapping** (members 88): body 14. AuthControllerBase login and register are [NonIdempotent] so token pairs never enter the replay cache (M137), EntityControllerBase.ExportAsync is fail-closed unless AllowUnscopedExport is set (403 Export.RowScopeRequired, 1.218.0 privacy item #30), and startup gained InitializeDatabaseUnlessDesignTimeAsync, anchored by MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs.
>   - **G13 gRPC & Inter-Service Contracts** (members 7): added 1, body 3. GrpcWireFormat was added so UTC DateTime and invariant decimal wire strings are written and parsed in one tested place, replacing nine service and adapter copies in ADC and Store (0439838b), anchored by MMCA.Common/Source/Presentation/MMCA.Common.Grpc/GrpcWireFormat.cs.
>   - **G14 Module System, Composition & Configuration** (members 87): removed 1, body 19, lineShift 1. UserUseCaseLog was removed and each Users handler base now declares its own private partial [LoggerMessage] methods (event ids unchanged, 46 verified identical), ModuleLoader keeps loadable types and logs Error on a ReflectionTypeLoadException instead of a Warning, and ScheduledJobRunner stamps under its own 5-second token (1.218.0 slices refactor, 0439838b, M119), anchored by MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs.
>   - **G15 Common UI Framework (MudBlazor components, theme, base pages)** (members 174): added 21, body 42, lineShift 3. The same-origin API proxy family was added to MMCA.Common.UI.Web (SameOriginApiProxyEndpoint, SameOriginProxyInvoker, SessionHandoffEndpoints, HandoffTokenRefresher and others) so access and refresh tokens stay in HttpOnly cookies (ADR-131), PagedReadAll moved in from ADC, IdempotentReadRetry and NotificationPageGate were added, and the bundled Bootstrap stylesheet was dropped, anchored by MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxyEndpoint.cs.
>   - **G16 Aspire Orchestration & Service Defaults** (members 65): body 5. Service-default HTTP retry now skips POST and PATCH (a timed-out attempt may still be running; L80), and a Telemetry:DisableAspNetCoreMetrics knob and Live Metrics off-switch were added for idle-billing cost (d4824b36, ADC e882f40e), anchored by MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs.
>   - **G17 ADC Conference - Domain Model & Module Contracts** (members 111): body 5. Conference domain invariants tightened: Speaker optional fields and Category type are length-checked (M139), question entity and type compared ordinally (M143), speaker link URLs must be absolute http(s) (M161), from the ADC bug-hunt remediation (495c3167), anchored by MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/SpeakerInvariants.cs.
>   - **G18 ADC Conference - Application & Use Cases** (members 358): added 1, removed 1, body 15. SpeakerQuestionAnswerNavigationPopulator was removed, UserDeletedFeedbackHandler was added so erasure also deletes Conference feedback answers (L106), UpdateEventQuestionAnswerHandler now applies the create-path rules via EnsureAnswerIsValid (M140), and RefreshFromSessionizeCommand is no longer ITransactional so the throttle stamp commits alone (L96), all from ADC 495c3167, anchored by MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/UpdateEventQuestionAnswer/UpdateEventQuestionAnswerHandler.cs.
>   - **G19 ADC Conference - Infrastructure & Persistence** (members 29): body 1. SessionScoringService body changed only in comments (the PII guardrail is now composed by AddConferenceAiGuardrails and the fail-closed path is described as a direct construction over a bare chat client), from the ADR-audit comment fix (3478eb27), anchored by MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Sessions/Scoring/SessionScoringService.cs.
>   - **G20 ADC Conference - API, gRPC Contracts & Service Host** (members 52): body 20. Every Conference controller that returns a null read scope now sets AllowUnscopedExport (privileged-reader predicate, Organizer check or true for reference data) to match Common 1.218.0's fail-closed CSV export (024e4a98), and EventLiveValidationServiceGrpcAdapter returns a failure Result for a malformed speaker id instead of throwing (9b423f97), anchored by MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/RoomsController.cs.
>   - **G21 ADC Conference - UI** (members 163): added 1, body 40, lineShift 1. Public pages now share PublicReadAudience.IsPrivilegedReaderAsync (cancellation propagates, no bare catch), the Conference and Engagement UI read time through TimeProvider, session create and edit enforce end-after-start (BR-122), and the AI scoring panel counts this run's scores, from ADC 9b423f97, 495c3167 and 85ef8c18, anchored by MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/PublicReadAudience.cs.
>   - **G22 ADC Engagement Module (Session Bookmarks)** (members 196): added 2, body 13, lineShift 1. UserDeletedBookmarksHandler and UserDeletedBadgeHandler were added so UserDeleted erases session bookmarks and the attendee badge (L106), and SetLeaderboardParticipationHandler plus BookmarkService bodies changed for the terminal erased opt-in (L100) and cancellation-aware retry (L104), from ADC 495c3167, anchored by MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/CheckIns/IntegrationEventHandlers/UserDeletedBadgeHandler.cs.
>   - **G26 ADC Engagement Live Layer (Real-Time Polls & Session Q&A)** (members 87): added 2, body 5. UserDeletedVotesHandler and UserDeletedSessionQuestionsHandler were added to the UserDeleted fan-out (L106), CastVote and ToggleUpvote treat a lost first-insert unique-index race as success (M146), the poll and question reads apply the published-scope gate (L105), and HappeningNow reads time through TimeProvider, from ADC 495c3167 and 9b423f97, anchored by MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/UseCases/CastVote/CastVoteHandler.cs.
>   - **G23 ADC Identity Module (Users, Profiles, GDPR Export/Erasure)** (members 108): added 1, body 4, lineShift 1. AuthenticationService now takes IAuthSessionIssuer in place of ITokenService, TimeProvider, IRefreshSessionStore and RefreshSessionSettings, JwtAudience was added for a fail-fast JWT audience, and user name and device columns widened to nvarchar (M148), from ADC 024e4a98, 9b423f97 and 495c3167, anchored by MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs.
>   - **G24 ADC Application Host, UI Shell & Cross-Module Composition** (members 17): body 1. AppDelegate (iOS) now asks DeepLinkDispatcher.IsAppRelativeRoute before publishing a universal link, because Publish throws on a non-app-relative route and an exception out of a UIKit delegate callback terminates the app (SEC-Common-88, mirrors MainActivity), from ADC 495c3167 and 46271321, anchored by MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Platforms/iOS/AppDelegate.cs.
>   - **G27 Device Capability Abstraction Layer (Native Contracts, MAUI, Browser & Fallback Adapters)** (members 103): body 7, lineShift 2. IExternalLinkService.OpenAsync now returns Task<bool> so map navigation reports the real outcome (L70), BrowserExternalLinkService explains why noopener hides a blocked tab, and MauiPushRegistrationService serializes registration passes (L79), from the Common bug-hunt wave C-5 (0cf2a909), anchored by MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Interop/IExternalLinkService.cs.
>   - **G28 Common AI Integration** (members 32): body 4, lineShift 1. PiiRedactionGuardrail now scrubs tool results, tool-call string arguments and reasoning text (M136), ChatToolPolicy fails closed on unrecognised consequential-marker shapes (M135), AiSettings rejects Ai:Timeout above one hour at startup (L90), and ReplayChatClient records under a lock (L84), from the Common bug-hunt wave C-6 (0cf2a909), anchored by MMCA.Common/Source/Core/MMCA.Common.AI/Guardrails/PiiRedactionGuardrail.cs.
>   - **G25 Testing & Quality Infrastructure** (members 2923): added 154, removed 10, body 296, lineShift 142. New gates landed in Common 1.218.0 (FrameworkConstructorDependencyTests with a 7-dependency ceiling, PiiConventionTests, PasswordRuleParityTests, EditorRequiredParameterConventionTests, DataSourceBranchingFitnessTests), a weekly MMCA.Common.LoadTests tier (OutboxThroughputLoadTests, PagedQueryLoadTests) and a sqlserver-integration tier were added, and many existing test bodies moved with the bug-hunt, same-origin proxy and gRPC adapter changes, anchored by MMCA.Common/Tests/Performance/MMCA.Common.LoadTests/OutboxThroughputLoadTests.cs.
> - **Handled mechanically (no re-authoring):** citation remaps 3,589 over 212 part file(s), 405 flagged for a human; 18 more fixed by the residual baseline-text match; 0 relocations; repack moved 609 sections, 19 flagged; fixlinks rewrote 4 anchors.
> - **Authoring pass:** 162 units re-authored (13 overview, 1 rollup, 148 sections) across 25 groups, all against real source
>   with `path:line` citations. Spot-checks (`evidence-verifier`): first pass 5 CONFIRMED (g07, g09, g13, g14, g15 overviews) and 1 DRIFTED (g08 overview still placed the refresh-session workflow in `AuthenticationServiceBase.cs`, re-anchored to `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs`). A short-form cite scan then found 299 `File.cs:N` cites past end-of-file in 56 parts (198 in parts re-authored this pass), which `verify.ps1` did not check; a 70-unit citation fix pass took that to 0. Its spot-checks: 4 CONFIRMED (g04, g08, g23, g28 overviews), 2 DRIFTED in group-02 (a non-existent `Email` implicit operator, stale Store `Order.cs` cites), both corrected by hand against `MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Contact/Email.cs` and `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs`.
> - **Outside the type pipeline:** 5 of 5 `devops-*` chapters refreshed (devops-aspire, devops-cicd, devops-iac, devops-runbooks, devops-testing),
>   each because a file it cites has newer commits than the chapter.
>   - `devops-aspire`: MMCA.ADC/.github/workflows/cross-service-tests.yml: 1 commit(s) [9b423f97 2026-10-01 Conference-day hardening, tighter deploy gates, shared Common code; bump MMCA.Common to v1.216.0 (#233)] | MMCA.ADC/.github/workflows/deploy.yml: 3 commit(s) [024e4a98 2026-10-01 Adopt MMCA.Common 1.218.1 (remediation wave) (#236); 2140ebd1 2026-10-01 chore(deps): Bump the github-actions group across 1 directory with 4 updates (#231)] | MMCA.ADC/infra/main.bicep: 1 commit(s) [e882f40e 2026-09-29 chore(infra): idle-billing cost settings (Live Metrics off, ASP.NET Core metrics drop, 120s gateway probes) (#226)] | MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json: 1 commit(s) [e882f40e 2026-09-29 chore(infra): idle-billing cost settings (Live Metrics off, ASP.NET Core metrics drop, 120s gateway probes) (#226)] | MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Dockerfile: 1 commit(s) [9b423f97 2026-10-01 Conference-day hardening, tighter deploy gates, shared Common code; bump MMCA.Common to v1.216.0 (#233)] | MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Dockerfile: 1 commit(s) [9b423f97 2026-10-01 Conference-day hardening, tighter deploy gates, shared Common code; bump MMCA.Common to v1.216.0 (#233)]
>   - `devops-cicd`: MMCA.ADC/.github/workflows/claude-code-review.yml: 1 commit(s) [2140ebd1 2026-10-01 chore(deps): Bump the github-actions group across 1 directory with 4 updates (#231)] | MMCA.ADC/.github/workflows/claude.yml: 1 commit(s) [2140ebd1 2026-10-01 chore(deps): Bump the github-actions group across 1 directory with 4 updates (#231)] | MMCA.ADC/.github/workflows/cost-guard.yml: 1 commit(s) [2140ebd1 2026-10-01 chore(deps): Bump the github-actions group across 1 directory with 4 updates (#231)] | MMCA.ADC/.github/workflows/cross-service-tests.yml: 1 commit(s) [9b423f97 2026-10-01 Conference-day hardening, tighter deploy gates, shared Common code; bump MMCA.Common to v1.216.0 (#233)] | MMCA.ADC/.github/workflows/deploy.yml: 3 commit(s) [024e4a98 2026-10-01 Adopt MMCA.Common 1.218.1 (remediation wave) (#236); 2140ebd1 2026-10-01 chore(deps): Bump the github-actions group across 1 directory with 4 updates (#231)] | MMCA.ADC/.github/workflows/dr-drill.yml: 2 commit(s) [2140ebd1 2026-10-01 chore(deps): Bump the github-actions group across 1 directory with 4 updates (#231); 9b423f97 2026-10-01 Conference-day hardening, tighter deploy gates, shared Common code; bump MMCA.Common to v1.216.0 (#233)] | MMCA.ADC/.github/workflows/e2e.yml: 1 commit(s) [9b423f97 2026-10-01 Conference-day hardening, tighter deploy gates, shared Common code; bump MMCA.Common to v1.216.0 (#233)] | MMCA.ADC/.github/workflows/load-test.yml: 1 commit(s) [2140ebd1 2026-10-01 chore(deps): Bump the github-actions group across 1 directory with 4 updates (#231)] | MMCA.Common/.github/workflows/ci.yml: 2 commit(s) [1f4df71f 2026-10-01 docs: fix stale source comments found by the 2026-10-01 ADR audit (#468); 0439838b 2026-10-01 feat: auth-cache hardening, tighter gates, shared consumer code (v1.216.0) (#463)] | MMCA.Common/.github/workflows/claude-code-review.yml: 2 commit(s) [0439838b 2026-10-01 feat: auth-cache hardening, tighter gates, shared consumer code (v1.216.0) (#463); 693038e7 2026-09-30 ci: Bump anthropics/claude-code-action from 1.0.231 to 1.0.235 (#446)] | MMCA.Common/.github/workflows/claude.yml: 2 commit(s) [0439838b 2026-10-01 feat: auth-cache hardening, tighter gates, shared consumer code (v1.216.0) (#463); 693038e7 2026-09-30 ci: Bump anthropics/claude-code-action from 1.0.231 to 1.0.235 (#446)] | MMCA.Common/.github/workflows/release.yml: 1 commit(s) [0439838b 2026-10-01 feat: auth-cache hardening, tighter gates, shared consumer code (v1.216.0) (#463)]
>   - `devops-iac`: MMCA.ADC/infra/main.bicep: 1 commit(s) [e882f40e 2026-09-29 chore(infra): idle-billing cost settings (Live Metrics off, ASP.NET Core metrics drop, 120s gateway probes) (#226)] | MMCA.Common/samples/deployment/main.bicep: 1 commit(s) [e9c28d15 2026-10-01 feat!: remediation backlog wave (1.218.0) (#469)]
>   - `devops-runbooks`: MMCA.ADC/.github/workflows/dr-drill.yml: 2 commit(s) [2140ebd1 2026-10-01 chore(deps): Bump the github-actions group across 1 directory with 4 updates (#231); 9b423f97 2026-10-01 Conference-day hardening, tighter deploy gates, shared Common code; bump MMCA.Common to v1.216.0 (#233)]
>   - `devops-testing`: MMCA.ADC/.github/workflows/cross-service-tests.yml: 1 commit(s) [9b423f97 2026-10-01 Conference-day hardening, tighter deploy gates, shared Common code; bump MMCA.Common to v1.216.0 (#233)] | MMCA.ADC/.github/workflows/deploy.yml: 3 commit(s) [024e4a98 2026-10-01 Adopt MMCA.Common 1.218.1 (remediation wave) (#236); 2140ebd1 2026-10-01 chore(deps): Bump the github-actions group across 1 directory with 4 updates (#231)] | MMCA.ADC/.github/workflows/e2e.yml: 1 commit(s) [9b423f97 2026-10-01 Conference-day hardening, tighter deploy gates, shared Common code; bump MMCA.Common to v1.216.0 (#233)] | MMCA.Common/.github/workflows/ci.yml: 2 commit(s) [1f4df71f 2026-10-01 docs: fix stale source comments found by the 2026-10-01 ADR audit (#468); 0439838b 2026-10-01 feat: auth-cache hardening, tighter gates, shared consumer code (v1.216.0) (#463)] | test-count drift: MMCA.Common.Shared.Tests chapter 58 vs inventory 60; MMCA.Common.Domain.Tests chapter 62 vs inventory 64; MMCA.Common.Application.Tests chapter 398 vs inventory 401; MMCA.Common.Infrastructure.Tests chapter 499 vs inventory 514; MMCA.Common.API.Tests chapter 155 vs inventory 170; MMCA.Common.Grpc.Tests chapter 16 vs inventory 18; MMCA.Common.UI.Tests chapter 152 vs inventory 170; MMCA.Common.UI.Web.Tests chapter 12 vs inventory 24; MMCA.Common.Aspire.Tests chapter 50 vs inventory 52; MMCA.Common.Architecture.Tests chapter 230 vs inventory 254; MMCA.Common.UI.E2E.Tests chapter 20 vs inventory 21; MMCA.ADC.Identity.Shared.Tests chapter 2 vs inventory 3; MMCA.ADC.Conference.Application.Tests chapter 193 vs inventory 196; MMCA.ADC.Conference.UI.Tests chapter 66 vs inventory 81; MMCA.ADC.Engagement.Application.Tests chapter 65 vs inventory 70; MMCA.ADC.Architecture.Tests chapter 56 vs inventory 57; MMCA.ADC.Services.Tests chapter 7 vs inventory 17
>   - Coverage gaps (operational files no chapter mentions): MMCA.Common/.github/workflows/load-tests.yml, MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Fixtures/observability-main.bicep. `load-tests.yml` is now covered in `devops-testing`; `observability-main.bicep` is an architecture-test fixture, not an operational file, and stays uncovered by design.
> - **CONCEPT-MAPS.md:** 1 mechanical mismatch(es) corrected. The flagged number ("four AI packages" vs the 22-package total) was a checker false positive and stands (FACTS.md lists exactly four AI packages). Non-numeric drift fixed: map 8 gains the per-engine `IDataSourceEngine` strategy and the PostgreSQL shim (ADR-130), map 9 moves session issuance and rotation to `AuthSessionIssuer`, map 11 adds the same-origin proxy.
> - **Verification:** `verify.ps1`: **0 missing**, rubric **34/34**, 0 rollup, 0 citation (7,971 full-path cites), 0 anchor (25,310 links), and the new short-cite check 0. `verify.ps1` gained check 5 (short-form `File.cs:line` past end-of-file, exit bit 16) with a `test-verify.ps1` negative case (38/38 pass).
> - **Governance event:** a classifier rule, no new group. The new `MMCA.Common.LoadTests` assembly (14 types, e.g. `MMCA.Common/Tests/Performance/MMCA.Common.LoadTests/OutboxThroughputLoadTests.cs`) routes to G25 Testing & Quality Infrastructure beside `MMCA.Common.Benchmarks` (user-approved 2026-10-01; `Tools/invtool/classify.ps1`).

> **Regeneration note (re-verified against current source, 2026-10-08 full drift sweep).** Regenerated
> at MMCA.Common `55e427b3` + MMCA.ADC `bac50ead` (both clean; prior pass `cd0026df` /
> `024e4a98`, Common releases v1.219.0 through v1.233.0 in between). Net change: **+270** distinct nodes (5,242 to **5,512**),
> 284 added and 14 removed by name, **221** relocated (same type, new `file`),
> 652 body-only, 0 regrouped; `classify.ps1` reports 0 unmapped and the per-group counts
> sum to 5,512. Individually-sectioned types 2,776 to **2,874**, roll-ups 2,458 to **2,638**,
> `###` sections 2,720 to **2,817**, cycles 47 to **49**,
> edges 20,396 by namespace / 835 by unique-name fallback / 109 dropped.
> - **Per-group movement** (26 of 28 groups moved; the rest are unchanged):
>   - **G01 Result & Error Handling** (members 16): body 3, lineShift 1. `Error`, `ErrorType` and `ErrorTypeSeverity` changed in the remediation from the 2026-10-02 ADC local test run (Common #473), anchored by MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Error.cs.
>   - **G02 Domain Building Blocks (Entities, Value Objects, Aggregates)** (members 36): body 4, lineShift 2. `Money`, `DateTimeRange`, `CurrencyJsonConverter` and `DomainHelper` changed in the bug-hunt ninth wave (Common #516, 1.232.0) and the run-7 defects (#518), anchored by MMCA.Common/Source/Core/MMCA.Common.Shared/ValueObjects/Financial/Currency.cs.
>   - **G03 Querying: Specifications, Filtering & the Entity Query Service** (members 42): body 6, lineShift 3. The specification composers (`AndSpecification`, `OrSpecification`, `NotSpecification`, `SpecificationComposer`), `EntityQueryService` and `QueryFieldService` changed in the bug-hunt ninth wave (Common #516), anchored by MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/Specification.cs.
>   - **G04 Domain & Integration Events + Outbox Dual-Dispatch** (members 38): body 8, lineShift 1. `OutboxMessage`, `OutboxFinalizer`, `OutboxProcessor`, both event buses and the integration-event consumer changed for multi-replica safety (outbox leases, Common #520) and the bug-hunt ninth wave (#516), anchored by MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerEventBus.cs.
>   - **G05 CQRS: Commands, Queries & the Decorator Pipeline** (members 61): body 5, lineShift 4. The create and add-child handler bases, `MutateEntityHandlerCore` and both feature-gate decorators changed in the bug-hunt ninth wave (Common #516) and the ADC run-6 defects (#504). `IQueryCacheable` now has no production adopter in Common or ADC, because ADC's `GetNowNextQuery` opts out in favour of its Redis-backed output-cache policy (MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/NowNext/GetNowNextQuery.cs, ADC #256); the stale adopter claims in g05, g09 and g22 were corrected by hand after the authoring pass. Anchored by MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/ChildEntityHandlerBase.cs.
>   - **G07 Persistence & EF Core** (members 181): added 4, body 20, lineShift 11. `EnrolledCommandWake` (a wake owed to an uncommitted transaction, released only after commit, Common #476), `LocalLease`, `OwnedDependents` and `ExplicitKeyInsertRoundOrder` were added, and the interceptors, `UnitOfWork` and the data-source resolver changed in the bug-hunt ninth wave (#516) and run-7 defects (#518), anchored by MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/EnrolledCommandWake.cs.
>   - **G08 Authentication & Authorization** (members 172): added 10, body 21, lineShift 5. The opt-in terms-acceptance contracts (`LegalAcceptancePolicy`, `LegalAcceptanceDTO`, `ILegalAcceptanceService`, `AcceptLegalTermsRequest` and their options, routes and errors) were added by Common #486, and `BrowserOrigin` joined the cookie-session family; the session issuer and cookie refresher changed for refresh grace under multiple replicas (#520), anchored by MMCA.Common/Source/Core/MMCA.Common.Shared/Legal/AcceptLegalTermsRequest.cs.
>   - **G09 Caching** (members 9): body 2. `ICacheService` and `HybridCacheService` changed in the run-7 defects (Common #518) and multi-replica safety (#520), anchored by MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs.
>   - **G10 Notifications (Push + In-App Inbox + Email)** (members 59): body 6. The inbox read handlers, `NotificationHub`, `NotificationScopeKey` and the gRPC live-channel adapter changed in the bug-hunt ninth wave (Common #516) and ADC run-5 defects (#498), anchored by MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/UserNotifications/UseCases/GetInbox/GetMyNotificationsHandler.cs.
>   - **G12 API Hosting, Middleware, Idempotency & DTO/Contract Mapping** (members 92): added 4, body 15, lineShift 3. `LegalAcceptanceControllerBase` and `EmailConfirmationControllerBase` were added (the email-confirmation actions moved here from ADC, which now only supplies its command records), `JwtAudience` moved here from the ADC Identity module, and `ApiVersionReportingResultFilter` was added, anchored by MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/ApiVersionReportingResultFilter.cs.
>   - **G13 gRPC & Inter-Service Contracts** (members 7): body 1, lineShift 1. `ResultGrpcExtensions` changed in the remediation from the 2026-10-02 ADC local test run (Common #473), anchored by MMCA.Common/Source/Presentation/MMCA.Common.Grpc/ResultGrpcExtensions.cs.
>   - **G14 Module System, Composition & Configuration** (members 90): added 3, body 11. `FaultEndpointConfigurator`, `OriginSnapshot` and `RestoreHandle` were added around the consumer origin-restore path, and `ImageSharpImageProcessor` now restricts its decoders under the 2026-10-07 ImageSharp advisory hold (Common #525), anchored by MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumerExtensions.cs.
>   - **G15 Common UI Framework (MudBlazor components, theme, base pages)** (members 195): added 21, body 44, lineShift 8. The shared `ChangePasswordCard`, the terms-acceptance UI service (`ILegalAcceptanceUIService`, `LegalAcceptanceUIService`, `LegalSettings`), `BrowserOriginHandler`, `ComponentLifetimeExtensions` and `IInitialThemeModeSource` were added from the drift-plan items (Common #513) and the legal feature (#486), anchored by MMCA.Common/Source/Presentation/MMCA.Common.UI/Resources/AuthFieldMessages.cs.
>   - **G16 Aspire Orchestration & Service Defaults** (members 63): added 2, removed 4, body 7, lineShift 10. `BrokerSelection` moved into `MMCA.Common.Aspire.Hosting` and `LeadingSlashPathPrefixesAttribute` was added; ADC's `AdcAppHostSmokeTests` fixture family was removed, anchored by MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/BrokerSelection.cs.
>   - **G17 ADC Conference - Domain Model & Module Contracts** (members 112): added 1, body 13. `SessionCalendarExport` was added as the shared exportability rule, and the event and question invariants changed in the ADC bug-hunt ninth wave (ADC #254) and the legal feature (#244), anchored by MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/SessionCalendarExport.cs.
>   - **G18 ADC Conference - Application & Use Cases** (members 364): added 6, body 30, lineShift 19. The event validation rules split into per-field families (`EventDescriptionRules`, `EventVenueAddressRules`, `EventVenueMapUrlRules`, `EventWiFiInfoRules`, `SponsorTierRules`) and `UserDeletedSpeakerUnlinkHandler` was added, from the ADC bug-hunt ninth wave (#254) and the speaker fixes (#239), anchored by MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/Validation/EventValidationRules.cs.
>   - **G19 ADC Conference - Infrastructure & Persistence** (members 29): body 3. `ConferenceModuleDbSeeder`, `EventConfiguration` and `SessionScoringService` changed in the bug-hunt ninth wave (ADC #254) and multi-replica safety (#256), anchored by MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/Seeding/ConferenceModuleDbSeeder.cs.
>   - **G20 ADC Conference - API, gRPC Contracts & Service Host** (members 54): added 2, body 11, lineShift 8. `ConferenceBrokerConsumers` and `ConferenceGrpcEndpoints` were extracted from the service host, and the controllers changed in the run-7 defects (ADC #255), anchored by MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/ConferenceBrokerConsumers.cs.
>   - **G21 ADC Conference - UI** (members 167): added 4, body 52, lineShift 1. The public session list was split into `PublicSessionEventCatalog`, `PublicSessionEventScope`, `PublicSessionBookmarkState` and `NewestLoadTracker` (TD-16, ADC #264), and most page bodies changed in the test-run-2 defects (#240) and the drift plan (#253), anchored by MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/NewestLoadTracker.cs.
>   - **G22 ADC Engagement Module (Session Bookmarks)** (members 200): added 4, body 25, lineShift 5. `BookmarkCacheEvictionProcessor` and `BookmarkCacheEvictionSignal` pace the session-cache evictions that `UserSessionBookmarkCacheEvictionHandler` now only flags (conference mode, ADC #241), and the user-engagement export gained poll-vote and question-upvote rows, anchored by MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Caching/BookmarkCacheEvictionProcessor.cs.
>   - **G26 ADC Engagement Live Layer (Real-Time Polls & Session Q&A)** (members 87): body 14, lineShift 2. The moderation and question reads, `HappeningNow` and `LivePollAuthorization` changed in the drift plan (ADC #253) and test-run-2 defects (#240), anchored by MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/GetModerationQueue/GetModerationQueueHandler.cs.
>   - **G23 ADC Identity Module (Users, Profiles, GDPR Export/Erasure)** (members 113): added 6, removed 1, body 17. `LegalAcceptanceController`, `LegalAcceptanceService` and the `LegalAndDataCard` profile card were added with the Terms and Privacy feature (ADC #244), the data export gained poll-vote and upvote rows, `SyntheticAccounts` was added for the load test, and `JwtAudience` left for Common, anchored by MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/LegalAcceptanceController.cs.
>   - **G24 ADC Application Host, UI Shell & Cross-Module Composition** (members 17): body 3. `App`, `MainActivity` and `MauiProgram` changed in the ADC run-5 defects (#249), anchored by MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/App.xaml.cs.
>   - **G27 Device Capability Abstraction Layer (Native Contracts, MAUI, Browser & Fallback Adapters)** (members 105): added 2, body 8. `MauiThemeStore` and `MauiInitialThemeModeSource` were added so the MAUI head restores the theme before first paint, and several MAUI services changed in the ADC run-5 and run-6 defects (Common #498, #504), anchored by MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Theme/MauiInitialThemeModeSource.cs.
>   - **G28 Common AI Integration** (members 32): body 2. `BoundedChatClient` and `PiiRedactionGuardrail` changed in the bug-hunt ninth wave (Common #516), anchored by MMCA.Common/Source/Core/MMCA.Common.AI/Chat/BoundedChatClient.cs.
>   - **G25 Testing & Quality Infrastructure** (members 3137): added 215, removed 9, body 321, lineShift 137. The legal feature (ADC #244) and the two bug-hunt waves (Common #516, ADC #254) account for most added and changed test classes; new gates include the ADC route contract (`NavigationContractTests`, TD-16, ADC #264) and cross-service host isolation (Common #476), anchored by MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Api/NavigationContractTests.cs.
> - **Handled mechanically (no re-authoring):** citation remaps 4,387 over 229 part file(s), 381 flagged for a human; 33 more fixed by the residual baseline-text match; 0 relocations; repack moved 1,176 sections, 4 flagged (all 4 resolved by the repack itself: the three `AdcAppHost*` orphan headings removed, `JwtAudience` sectioned once in g12); fixlinks rewrote 1 anchor.
> - **Authoring pass:** 181 units re-authored (16 overview, 1 rollup, 164 sections, the sections on sonnet) across 26 groups, all against real source
>   with `path:line` citations. Spot-checks (`evidence-verifier`): 5 CONFIRMED (g07, g08, g09, g12, g14 overviews) and 1 DRIFTED (g04 overview, two off-by-one cites corrected to MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumer.cs). A post-apply fix pass then cleared what the authors left: 12 full-path and 17 short-form cites past end-of-file (16 re-anchored by one `source-grounded-author`, which also renumbered 40 more stale cites in the same sections and corrected two sentences, and one test-data string reworded), 4 anchors retargeted to g12 for `LegalAcceptanceControllerBase` and `JwtAudience`, the `IQueryCacheable` adopter claim in five parts, and 108 stale `ci.yml` cites in `devops-cicd` and `devops-testing` (Common #523 removed 82 lines from it and `devops-staleness.ps1` did not flag the file, because Website #241 committed both chapters after that change without renumbering these cites) plus two `ui-e2e` coverage claims the workflow no longer makes, found by an `evidence-verifier` pass over all 189 `ci.yml` cites.
> - **Outside the type pipeline:** 5 of 5 `devops-*` chapters refreshed (devops-aspire, devops-cicd, devops-iac, devops-runbooks, devops-testing),
>   each because a file it cites has newer commits than the chapter: ADC `deploy.yml` and `cost-guard.yml` (ADC #264, #261), ADC `infra/main.bicep` (comment-only, #261), ADC `dr-drill.yml` (#245), Common `release.yml` (#524) and the Common freshness-gate action (#523, #476); `devops-testing` also reconciled all 31 per-project test counts to the inventory.
>   - Coverage gaps (operational files no chapter mentions): `MMCA.ADC/.github/workflows/conference-day-load-test.yml` is now covered in `devops-runbooks`; the three `.bicep` files under `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Fixtures/` are architecture-test fixtures, not operational files, and stay uncovered by design.
> - **CONCEPT-MAPS.md:** unchanged. The one flagged number ("four AI packages" vs the 22-package total) is the same checker false positive as the 2026-10-02 pass and stands (FACTS.md lists exactly four AI packages).
> - **Verification:** `verify.ps1`: **0 missing**, rubric **34/34**, 0 rollup, 0 citation (8,637 full-path cites), 0 anchor (25,923 links), 0 short-cite (15,421 cites); exit 0.
> - **Governance events:** none (no new group, no classifier rule).

> **Regeneration note (re-verified against current source, 2026-10-22 full drift sweep).** Regenerated
> at MMCA.Common `51c321fe` + MMCA.ADC `4a273123` (both clean; prior pass `55e427b3` /
> `bac50ead`, nineteen Common releases in between, v1.234.0 to v1.250.0). Net change: **+267** distinct nodes (5,520 to **5,787**),
> 281 added and 14 removed by name, **126** relocated (same type, new `file`),
> 676 body-only, 0 regrouped; `classify.ps1` reports 0 unmapped and the per-group counts
> sum to 5,787. Individually-sectioned types 2,874 to **2,975**, roll-ups 2,638 to **2,812**,
> `###` sections 2,817 to **2,917**, cycles 49 to **51**,
> edges 21,400 by namespace / 912 by unique-name fallback / 114 dropped.
> - **Per-group movement** (24 of 28 groups moved; the rest are unchanged):
>   - **G02 Domain Building Blocks** (members 37): added 1. `SensitiveAttribute`, the non-PII credential marker the audit-trail interceptor now redacts alongside the `IAuthUser` hash and salt (v1.242.0 audit credential redaction).
>   - **G03 Querying** (members 44): added 2, body 3. `EmailFilterStrategy` (and its private `Needle`) give `Email` value-object columns a case-folded string filter; the grid filter operators and the is-empty filter fix (v1.236.0, v1.249.0) reworked `QueryFilterService` and `EntityQueryService`.
>   - **G04 Events + Outbox** (members 39): added 1, body 9. `ClaimedBatch` and the batched processed stamps with lazy lease renewal in `OutboxProcessor` (v1.240.0, #550); `OutboxOrigin`/`OutboxMessage` carry the captured permissions.
>   - **G05 CQRS pipeline** (members 61): body 1, lineShift 1. `CreateEntityHandlerBase` (the create handler base the inherited POST Location fix touched, v1.234.0).
>   - **G07 Persistence & EF Core** (members 181): body 23, lineShift 7. The audit trail (`AuditTrailSaveChangesInterceptor`, `AuditTrailEntry`: credential redaction, v1.242.0), `IdentityModuleDbSeederBase<TUser>` (replica race, v1.235.0), the internal-command family, the refresh-session and permission-grant stores, `EncryptedStringConverter`, and `TenancySettings`/`TenantResolutionStrategy` (claim-only tenancy, v1.243.0).
>   - **G08 Auth** (members 174): added 3, removed 1, body 15, lineShift 4. The admin signed-in-devices surface (`IUserSessionsAdministrationService`, `UserSessionsAdministrationService`, v1.236.0) and the shared `QueryFilterKeys`; `UserAdministrationQuery` retired when the Users list moved onto the generic query path.
>   - **G09 Caching** (members 9): body 3. The hybrid `TryGet` presence probe and the shared-store read (v1.234.0).
>   - **G10 Notifications** (members 59): body 5. `NotificationHub`, the SignalR push sender and live-channel publisher, `DevicesController` and `AttendeeNotificationRecipientProvider`.
>   - **G12 API hosting** (members 94): added 2, body 16. `AppleUserNameClaims` keeps the name from the first Sign in with Apple authorization (v1.234.2); `PaginationHeaderExtensions`; the output-cache coalescing fix on public endpoints (v1.238.0).
>   - **G13 gRPC contracts** (members 16): added 9, body 2. The service-token family (`IServiceTokenProvider`, `ServiceTokenProvider`, `ServiceTokenClientInterceptor`, `ServiceTokenSettings` and helpers), opt-in per typed client (v1.243.0, v1.244.0).
>   - **G14 Module system** (members 92): added 2, body 15, lineShift 2. `TwoFactorAttemptKey` and `UserEmailResources`; the shared identity handler bases (password, two-factor, delete-user, email confirmation), `SoftDeletedUserValidator<TUser>`, the origin snapshot/restore pair, and the native-push registrar and payloads.
>   - **G15 Common UI** (members 202): added 7, body 39, lineShift 5. The app device label (`AppUserAgent`), `UserSessionsTable`, the pending-toast service family (v1.249.0), `InfiniteScrollObserver<TOwner>`, `FieldRefusal`; WCAG 2.5.3 label-in-name and contrast fixes (v1.236.0 to v1.250.0).
>   - **G16 Aspire** (members 64): added 1, body 4, lineShift 1. `GatewaySettingsValidator`; the Gateway correlation, reverse-proxy and security-headers middleware.
>   - **G17 Conference domain** (members 117): added 5, body 5. The cross-service user-conference export contract (`IUserConferenceExportService` plus its DTOs and a disabled fallback) for the GDPR export.
>   - **G18 Conference application** (members 365): added 2, removed 1, body 7. `UserConferenceExportService`; `UserDeletedSpeakerErasureHandler` replaces `UserDeletedSpeakerUnlinkHandler` and anonymizes a linked speaker's email on user erasure (ADC #282).
>   - **G20 Conference API/gRPC** (members 56): added 2, body 19. The export over gRPC (`UserConferenceExportGrpcService`, `UserConferenceExportServiceGrpcAdapter`).
>   - **G21 Conference UI** (members 168): added 1, body 51, lineShift 3. `CommittedWriteReload`; the run 8 to run 12 manual-test fixes and the Sessionize missing-session warning (ADC #266 to #284).
>   - **G22 Engagement module** (members 206): added 6, body 41, lineShift 6. The erased-account guard on bookmark, badge and check-in writes (`ErasedUser`, `ErasedUserConfiguration`, `ErasedUserGuard`, ADC #286), points once per time slot (`SessionTimeSlotPoints`, ADC #276), `OrganizerEventPicker`, `SessionFeedbackAnswers`.
>   - **G26 Engagement live layer** (members 88): added 1, body 14, lineShift 1. Speaker poll prep and delete (`DeleteLivePollCommand`, ADC #274).
>   - **G23 Identity module** (members 117): added 6, removed 2, body 22, lineShift 2. The Users list on the generic path (`UserListEntityQueryService`, `UserListService`, `UserListDTOMapper`) retires `GetUsersQuery`/`GetUsersHandler`; the conference section of the GDPR export (`ConferenceUserDataExportSection` and DTOs).
>   - **G24 ADC host composition** (members 17): body 1. `MauiProgram` (the MAUI head composition).
>   - **G27 Device capability layer** (members 106): added 1, body 5, lineShift 1. `MauiAppUserAgentHandler` stamps the app device label on MAUI requests.
>   - **G28 Common AI** (members 32): body 5. `UsageRecordingChatClient`, `AiUsageMeter`, and the content-policy and PII-redaction guardrails with `ContentPolicySettings`.
>   - **G25 Testing & Quality** (members 3364): added 229, removed 10, body 371, lineShift 93, relocate 1. The v1.243.0/v1.244.0 fitness bases (`SubstitutabilityTestsBase`, `PiiInventoryTestsBase`, `KeyboardOperabilityTestsBase`, `TenantResolutionTestsBase`, `OpenApiBreakingChangeDetector`) and their ADC adoptions, the nav-guard contract tests, and the drift-analysis shared pieces lifted into Common (v1.246.0); the removed names are retired fixtures and the deleted `GetUsersHandlerTests`/`UserDeletedSpeakerUnlinkHandlerTests`.
> - **Handled mechanically (no re-authoring):** citation remaps 2,776 over 217 part file(s), 353 flagged for an author (10 resolved by the baseline-text residual pass); repack moves 634, 4 flagged (the four orphan headings of removed types, deleted by their authors).
>   - The one relocation (`UserAgentSummaryTests`, moved under `Services/Auth/Devices/`) was rewritten by the citation remap; `_citation-remap.json` counts it as a remap, not a blockquote relocation.
> - **Authoring pass:** 178 units re-authored (19 overview, 1 rollup, 158 sections on sonnet) across 24 groups, all against real source
>   with `path:line` citations. Adversarial spot-checks: 6 of 6 CONFIRMED (g02, g03, g04, g08, g09, g12 overviews). A post-assembly fix pass cleared 38 verify failures the authors left (cites to the deleted `GetUsersHandler.cs` and the moved `PiiConventionTests.cs`, links to removed headings, and short cites past the end of shrunken files such as `IPushDeviceRegistrar.cs` and `LivePollResultsDTO.cs`).
> - **Outside the type pipeline:** 5 of 5 `devops-*` chapters refreshed (devops-aspire, devops-cicd, devops-iac, devops-runbooks, devops-testing),
>   each because a file it cites has newer commits than the chapter: ADC `deploy.yml` (#281), `cost-guard.yml` and `maui-audit.yml` (#280), `infra/main.bicep` (#283 to #286), the Gateway `Dockerfile` (#286); Common `ci.yml` (#558, #563), `release.yml` (#558), `load-tests.yml` (#558) and the NuGet audit action (#587). `devops-testing` also reconciled 30 per-project test counts to the inventory.
>   - Coverage gaps (operational files no chapter mentions): the three `.bicep` files under `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Fixtures/` are test fixtures, not deployed templates, and stay logged as an exception as in the 2026-10-08 pass.
> - **CONCEPT-MAPS.md:** unchanged; 305 mechanical checks, 0 mismatches, and no relationship-level drift in the delta (no regroup, no new group).
> - **Verification:** `verify.ps1`: **0 missing**, rubric **34/34**, 0 rollup, 0 citation (8,856 full-path cites), 0 anchor (26,443 links), 0 short-cite (15,901 cites); exit 0.
> - **Governance events:** none (no new group, no classifier rule).

> **Regeneration note (re-verified against current source, 2026-10-29 full drift sweep).** Regenerated
> at MMCA.Common `8658c6cf` + MMCA.ADC `360d86eab` (both clean; prior pass `51c321fe` /
> `4a273123`, sixteen Common releases in between, v1.251.0 to v1.265.1). Net change: **+283** distinct nodes (5,795 to **6,078**),
> 325 added and 42 removed by name, **108** relocated (same type, new `file`),
> 335 body-only, 0 regrouped; `classify.ps1` reports 0 unmapped (after the G29 group below; the first
> run refused 68 types) and the per-group counts sum to 6,078. Individually-sectioned types 2,975 to **3,083**, roll-ups 2,812 to **2,995**,
> `###` sections 2,917 to **3,024**, cycles 51 to **54**,
> edges 22,237 by namespace / 943 by unique-name fallback / 119 dropped.
> - **Per-group movement** (26 of 29 groups moved; the rest are unchanged):
>   - **G02 Domain Building Blocks** (members 39): added 2, body 2. `UsPostalRegion` and `UsPostalRegions`, the US state/territory/military-region table behind the new address rules; `AuditableAggregateRootEntity<TIdentifierType>` and `Money` (the round-trip constructor now throws `JsonException` on a missing currency).
>   - **G03 Querying** (members 44): body 1. `EntityQueryService` unwraps `GetByIdAsync` through `Result.TryGetValue`.
>   - **G04 Events + Outbox** (members 39): body 4, lineShift 1. `OutboxSettings.DeadLetterRetentionDays` and `OutboxCleanupService` (the window runs from `LockedUntil`), the terminal unresolvable-type path in `OutboxProcessor`, the `SafeDomainEventHandler` rethrow message.
>   - **G05 CQRS pipeline** (members 61): body 4, lineShift 1. The create, add-child and mutate-payload handler bases and `IAuditTrailReader`.
>   - **G06 Validation** (members 26): added 4. `UsAddressValidator` and its `UsCityRules<T>`, `UsStateRules<T>` and `UsZipCodeRules<T>` rule sets over `UsPostalRegions`.
>   - **G07 Persistence & EF Core** (members 182): added 2, removed 1, body 10, lineShift 11. `INpgsqlDataSourceConfigurator` and `NpgsqlDataSources` (the hook the RDS and Cloud SQL IAM adapters plug into); `IWriteRepository` loses `UpdateAsync`/`UpdateRange`; the audit-trail and domain-event interceptors; `IImageProcessor` leaves for ADC Identity (#608).
>   - **G08 Auth** (members 176): added 2, body 12, lineShift 3. Versioned password hashing with rehash on sign-in ([ADR-133](https://ivanball.github.io/docs/adr/133-versioned-password-hash-work-factor.html)): `IPasswordRehashableUser`, `IPasswordHasher.NeedsRehash`, `AuthenticationServiceLog`; `AuthSessionIssuer` reuse handling and `ClaimsPrincipalExtensions.GetRoleValues`.
>   - **G10 Notifications** (members 59): body 5. `SendPushNotificationHandler`, `LiveChannelJoinAuthorizer`, `NotificationsController` and the two notification `DependencyInjection` roots (the Notification Hubs registration moved to `MMCA.Common.Azure`, #596).
>   - **G12 API hosting** (members 95): added 1, body 13. `ConcurrencyConflictMetrics`; `DbUpdateExceptionHandler`, the controller bases and `EntityCsvExporter`.
>   - **G13 gRPC contracts** (members 16): body 2. `GrpcResilienceDefaults` folded into the `Grpc`-prefixed members of `HttpResilienceDefaults`; `ResultGrpcExtensions`.
>   - **G14 Module system** (members 95): added 11, removed 8, body 9, lineShift 4. The broker transport abstraction (`IBrokerTransport`, `BrokerTransportContext`, `BrokerTransportPolicies`, `MessageBusProviders` replacing the `MessageBusProvider` enum, RabbitMQ and PostgreSQL transports, #600), `CloudAdapterTripwire`, `StartupConfigurationSummaryService`, `ApplicationNamespace` ([ADR-135](https://ivanball.github.io/docs/adr/135-application-namespace-keyspace-isolation.html)); the Azure Blob, Notification Hubs and Service Bus types and their settings left for `MMCA.Common.Azure` (#596), and `ImageSharpImageProcessor` was retired (#603).
>   - **G15 Common UI** (members 207): added 5, body 17, lineShift 5. `ServiceWorkerEndpointExtensions` (the installable web app, [ADR-136](https://ivanball.github.io/docs/adr/136-installable-web-app-service-worker.html), v1.264.0, #620), `ISessionAwareTokenStorage`, `StaleToastSweeper`, `ColorModeStamp`, `DetailLoadState`.
>   - **G16 Aspire** (members 69): added 8, removed 3, body 5. The host-integration tripwire family and the PostgreSQL health check, `GatewayRetryAfter`/`RetryAfterHeader`; `DataProtectionExtensions` and `KeyVaultConfigurationExtensions` moved into `MMCA.Common.Azure` as `AzureDataProtectionExtensions` and `AzureKeyVaultConfigurationExtensions` (#596).
>   - **G17 Conference domain** (members 117): body 4. `Category`, `Event`, `Session`, `Speaker`.
>   - **G18 Conference application** (members 365): body 20, lineShift 4. The add-child handlers (rooms, asset links, category items, speakers, question answers).
>   - **G19 Conference infrastructure** (members 29): body 1. `ConferenceModuleDbSeeder`.
>   - **G20 Conference API/gRPC** (members 56): body 13. The child-collection controllers (category items, question answers, rooms, session assets, event speakers) and `EventsController`.
>   - **G21 Conference UI** (members 168): body 21, lineShift 14. `ADCHome`, `ActivityDetail`, `EventDetail`, the category detail and items panels, `CommittedWriteReload`.
>   - **G22 Engagement module** (members 206): body 27, lineShift 8. The check-in surface (`CheckInProcessor`, `CheckInService`, `CheckInScan`, `CheckInState`, `CheckInAttendeeHandler`) and `BookmarksController`.
>   - **G26 Engagement live layer** (members 88): body 16. The live-poll handlers (create, close, delete, vote, open polls, results).
>   - **G23 Identity module** (members 119): added 2, body 9, lineShift 1. `IImageProcessor` and `SkiaSharpImageProcessor` now live in ADC Identity (image normalization left the framework, v1.259.0, #608); `AuthenticationService`, `User`, `SetUserAvatarHandler`, `UserAdministrationService`.
>   - **G24 ADC host composition** (members 17): body 1. `MainActivity` (the Android head).
>   - **G27 Device capability layer** (members 106): body 1. `DeepLinkDispatcher`.
>   - **G28 Common AI** (members 33): added 1, body 3. `ContentMetadata`; `ChatToolPolicy` and the content-policy and PII-redaction guardrails.
>   - **G29 Common Cloud Provider Adapters** (members 67): added 67, a new group and chapter (see Governance events).
>   - **G25 Testing & Quality** (members 3562): added 220, removed 30, body 135, lineShift 56, relocate 5. The cloud-vendor isolation fitness base and tests (`CloudVendorIsolationTestsBase`, `CloudVendorRulesTests`), the vendor emulator fixtures and fakes (`LocalStackFixture`, `FakeGcsServerFixture`, `FirestoreEmulatorFixture`, `FakeFcmMessagingClient`, `InMemoryGcsStorageClient`) and the adapter test projects; the chapter moved from slot 28 to slot 29 (`group-29-testing-infrastructure.md`: 41 part files renamed, the stale `group-28-testing-infrastructure.md` removed, every link retargeted).
> - **Handled mechanically (no re-authoring):** citation remaps 2,401 over 216 part file(s), 248 flagged for an author (5 resolved by the baseline-text residual pass); repack moves 333, 13 flagged (five sections of types that moved chapter, eight orphan headings of removed types, deleted or rewritten by their authors).
>   - The 5 relocated types are all in G25; the remap found no section blockquote to rewrite for them, so `_citation-remap.json` reports 0 relocations.
> - **Authoring pass:** 160 units re-authored (13 overview, 1 rollup, 140 sections on opus, 5 devops, CONCEPT-MAPS) across 27 groups, all against real source
>   with `path:line` citations. Adversarial spot-checks: 6 of 6 CONFIRMED (g02, g06, g07, g08, g12, g14 overviews). A post-assembly fix pass cleared 34 verify failures the authors left (links to the sections that moved to the cloud adapter and Identity chapters, links to the removed `MessageBusProvider`, `GrpcResilienceDefaults` and `ServiceBusEmulatorFixtureBase` headings, cites past the end of the shrunken `DependencyInjection.Notifications.cs` and `MMCA.Common.Aspire.csproj`, and a test-fixture file name `Probe.razor` that is only ever written to a temp directory), plus three stale cites authors left at the tool budget; the `GrpcResilienceDefaults` sentence in the gRPC overview was also wrong, not just unlinked, and now states the gRPC-specific 8 s attempt and 20 s total timeouts (`HttpResilienceDefaults.cs`).
> - **Outside the type pipeline:** 5 of 5 `devops-*` chapters refreshed (devops-aspire, devops-cicd, devops-iac, devops-runbooks, devops-testing),
>   each because a file it cites has newer commits than the chapter: ADC `deploy.yml` (#289, #290), `e2e.yml` (#295), `infra/main.bicep` (#297, #303), `Directory.Packages.props` (#300, #301); Common `ci.yml` (#615, #616), `release.yml` (#603, #609), `load-tests.yml` (#603, #609), `samples/deployment/main.bicep` (#596) and `MMCA.Common.LayerEnforcement.targets` (#600, #630). `devops-testing` also reconciled 19 per-project test counts to the inventory.
>   - Coverage gaps (operational files no chapter mentions): the three `.bicep` files under `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Fixtures/` are test fixtures, not deployed templates, and stay logged as an exception as in the 2026-10-08 pass.
> - **CONCEPT-MAPS.md:** 10 mechanical mismatches of 306 corrected (the group count 28 to 29 in the preamble and section 3, the `G28` label that now names the cloud adapters, the package count 22 to 26 in section 1, and the superseded ADR-102 cited as live in sections 9 and 13); section 1 now names the three adapter packages and the section 3 group map carries the new chapter as its own node.
> - **Verification:** `verify.ps1`: **0 missing**, rubric **34/34**, 0 rollup, 0 citation (9,334 full-path cites), 0 anchor (27,472 links), 0 short-cite (16,850 cites); exit 0.
> - **Governance events:** one new group, approved by the maintainer 2026-10-29. **G29 Common Cloud Provider Adapters (AWS, Azure, GCP)** (`group-28-common-cloud-provider-adapters.md`, 67 types): the `MMCA.Common.Aws`, `MMCA.Common.Azure` and `MMCA.Common.Gcp` adapter packages (#596, #600, [ADR-134](https://ivanball.github.io/docs/adr/134-cloud-neutral-core-vendor-adapters.html)), mapped by three namespace-prefix rules in `classify.ps1`. No existing group fit: the adapters span messaging, push, storage, secrets, database IAM auth, data protection and telemetry, and nothing else covers storage, secrets or IAM auth, so spreading them across functional chapters would scatter one package over six. A second classifier change routes the `MMCA.Common.Testing.Azure` assembly (`ServiceBusEmulatorFixtureBase`) to G25 as a rolled-up test assembly, like `MMCA.Common.Testing.Aspire`. The new group sits above Testing, which renumbers to chapter 29.

> **Regeneration note (re-verified against current source, 2026-11-25 full drift sweep).** Regenerated
> at MMCA.Common `72fb9b96` + MMCA.ADC `a7985ca96` (both clean; prior pass `8658c6cf` /
> `360d86eab`, fifty-three Common releases in between, v1.266.0 to v1.318.0). Net change: **+2,013** distinct nodes (6,087 to **8,100**),
> 2,176 added and 163 removed by name, **510** relocated (same type, new `file`),
> 1,589 body-only, 4 regrouped; `classify.ps1` reports 0 unmapped (after the classifier rules below; the first
> run refused 55 types) and the per-group counts sum to 8,100. Individually-sectioned types 3,083 to **4,055**, roll-ups 2,995 to **4,045**,
> `###` sections 3,024 to **3,968**, cycles 54 to **74**,
> edges 30,323 by namespace / 1,294 by unique-name fallback / 232 dropped.
> - **Per-group movement** (28 of 29 groups moved; G11 is unchanged):
>   - **G01 Result & Error Handling** (members 21): added 5, body 1. The `CsvReader` family (`CsvReader`, `Parser`, `CsvTable`, `CsvRow`) in `Shared.Serialization` and `EntityChange<TEntityDTO, TIdentifierType>`, the change-feed row ([ADR-144](https://ivanball.github.io/docs/adr/144-offline-writes-and-delta-reads.html)); `Error` gains `TooManyRequests` and `RetryAfter`.
>   - **G02 Domain Building Blocks** (members 39): body 8, lineShift 1. Audit and row-version bases and `CommonInvariants`.
>   - **G03 Querying** (members 45): added 1, body 8, lineShift 7. `ChangeFeedSpecification<TEntity, TIdentifierType>`, the server side of delta reads ([ADR-144](https://ivanball.github.io/docs/adr/144-offline-writes-and-delta-reads.html)).
>   - **G04 Events + Outbox** (members 91): added 52, body 13, lineShift 6. Outbound webhooks end to end (`Application.Webhooks` with its delivery and subscription slices, `Infrastructure.Webhooks`, the `Shared.Webhooks` contracts; [ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html)) and the process-manager primitive (`ProcessManagerAggregateRoot<TIdentifierType>`, timeouts over internal commands; [ADR-143](https://ivanball.github.io/docs/adr/143-process-manager-primitive.html)), both regrouped here by classifier rule; the bus prose now describes the framework's own broker transports (MassTransit left in v1.316.0, [ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html)).
>   - **G05 CQRS pipeline** (members 64): added 3, body 16, lineShift 5. `ViewAsCommandDecorator<TCommand, TResult>` (a view-as session refuses commands), `CrossServiceCacheKeys` and `EntityCachePrefix`; the mutate and child-entity handler bases.
>   - **G06 Validation** (members 26): lineShift 12. Citations only.
>   - **G07 Persistence & EF Core** (members 202): added 20, body 41, lineShift 14. Internal-command persistence, the passkey and machine-client stores and their model builders.
>   - **G08 Auth** (members 267): added 96, removed 1, body 45, lineShift 10. Passkeys (`Application.Auth.Passkeys`, `MMCA.Common.Passkeys`; [ADR-139](https://ivanball.github.io/docs/adr/139-passkeys-webauthn-opt-in-sign-in.html)), machine clients ([ADR-140](https://ivanball.github.io/docs/adr/140-machine-clients-oauth-client-credentials.html)), view-as grants ([ADR-137](https://ivanball.github.io/docs/adr/137-read-only-view-as-support-access.html)), sign-in links and the OIDC response contracts; `AuthenticationRequest` removed.
>   - **G09 Caching** (members 12): added 5, removed 2, body 7. Generation-based cache prefixes (`CachePrefixContract`, `CachePrefixGenerations`) replace prefix scanning, and the Redis options configurator; `DistributedCacheService` and `RedisPrefixScanner` removed.
>   - **G10 Notifications** (members 58): removed 1, body 11, lineShift 1. `PushNotificationDTOProjection` removed.
>   - **G12 API hosting** (members 151): added 53, removed 1, body 25, lineShift 1, regrouped 4. The per-module `MmcaServiceHost` builder (`MMCA.Common.ServiceHost`), runtime feature-flag overrides across every layer (the four `Shared.FeatureFlags` types regrouped in from G08), CSV and form-file uploads, and the remaining-window rate limiter.
>   - **G13 gRPC contracts** (members 17): added 1, body 3, lineShift 1. `ServiceCallerClaimsPrincipalExtensions` for the service-token caller policy.
>   - **G14 Module system** (members 138): added 48, removed 5, body 34, lineShift 5. The native broker transports and receive pipeline (`Infrastructure.Messaging.Transports`, `.Broker`, `.Consumers`) that replaced MassTransit, plus the shared sign-in-link handler bases; the fault-consumer pair and the root assembly markers removed.
>   - **G15 Common UI** (members 309): added 106, removed 4, body 70, lineShift 17. Auth UI (passkeys, two-factor, sign-in links, OIDC discovery, page-permission policies, view-as banner), the offline write queue ([ADR-144](https://ivanball.github.io/docs/adr/144-offline-writes-and-delta-reads.html)), administration pages, audit history, the page bases ([ADR-146](https://ivanball.github.io/docs/adr/146-ui-page-bases-and-list-shell.html)); the UI read cache removed.
>   - **G16 Aspire** (members 89): added 22, removed 2, body 22, lineShift 10. Aspire hosting and health helpers, gateway connect-retry forwarding, the ADC AppHost outage tier and the shared MailDev ports.
>   - **G17 Conference domain** (members 121): added 4, body 28, lineShift 3. Room check-in codes (`RoomCheckInCodeDTO`, `RoomCheckInSettings`), `ConferenceCacheTags` and `EventErrorCodes`.
>   - **G18 Conference application** (members 373): added 8, body 72, lineShift 19. The `RotateRoomCheckInCode` slice and speaker handlers.
>   - **G19 Conference infrastructure** (members 29): added 1, removed 1, body 7. `ModuleApplicationDbContext` removed.
>   - **G20 Conference API/gRPC** (members 72): added 16, body 31, lineShift 13. The Conference MCP tool surface (`Conference.API.Mcp`, 12 types; [ADR-138](https://ivanball.github.io/docs/adr/138-mcp-endpoint-over-module-queries.html)).
>   - **G21 Conference UI** (members 170): added 2, body 49, lineShift 6. Two pages.
>   - **G22 Engagement module** (members 341): added 140, removed 5, body 70, lineShift 16. Ticket rosters end to end (import, invitations, linking; `Engagement.Application.Tickets` 59 and `Engagement.Shared.Tickets` 37); `BookmarkService` and `IBookmarkUIService` removed.
>   - **G26 Engagement live layer** (members 88): body 18, lineShift 2. Live-poll and session-question handlers.
>   - **G23 Identity module** (members 150): added 33, removed 2, body 42, lineShift 4. User administration, passkeys controller, service-account provisioning, view-as subject resolution and data-export tickets; the Identity-domain `UserDeleted` removed (the integration event in `Identity.Shared` remains).
>   - **G24 ADC host composition** (members 17): body 5, lineShift 2.
>   - **G27 Device capability layer** (members 112): added 7, removed 1, body 15, lineShift 1. The passkey capability (`IPasskeyCapability` with browser and unavailable adapters) and MAUI device metadata; `MauiTokenStorageService` removed.
>   - **G28 Common AI** (members 46): added 13, body 8, lineShift 1. The `MMCA.Common.Mcp` package (12 types, mapped here by classifier rule) and `IPromptInjectionGuardrail`.
>   - **G29 Common Cloud Provider Adapters** (members 119): added 55, removed 3, body 28, lineShift 1. Azure and AWS messaging transports and notification senders, AWS telemetry; the three Azure start-up extension classes moved to `MMCA.Common.Azure.Startup` (type-forwarded).
>   - **G25 Testing & Quality** (members 4921): added 1485, removed 135, body 912, lineShift 352, relocate 3. Mostly new tests (Architecture.Tests 207, Infrastructure.Tests 205, API.Tests 170, UI.Tests 164, Application.Tests 111) and 35 new `Testing.Architecture` bases; the 22 shared `Tests/Shared` bases are now sectioned (see Governance events).
> - **Handled mechanically (no re-authoring):** citation remaps 7,734 over 267 part file(s), 1,668 flagged for an author (39 resolved by the baseline-text residual pass); repack moves 1,797, 27 flagged.
>   - The 3 relocated types are all in G25; the remap found no section blockquote to rewrite for them, so `_citation-remap.json` reports 0 relocations.
> - **Authoring pass:** 324 units re-authored on opus (27 overview, 288 sections, 1 rollup, 5 devops, CONCEPT-MAPS) across 27 groups, all against real source
>   with `path:line` citations. Two targeted fix passes followed: 112 units cleared 28 missing sections and 407 citation and link failures, then 43 units rewrote the stale MassTransit prose (25 parts, four devops chapters, CONCEPT-MAPS) and retargeted links to five deleted types. Adversarial spot-checks: main pass 5 of 6 CONFIRMED (g05 overview DRIFTED on one cite, fixed); fix pass one 3 of 6 (the g04 overview's MassTransit prose and the devops-cicd job span went to fix pass two; devops-testing's claims all held); fix pass two 2 of 6 (four overview cite drifts, fixed in session).
> - **Outside the type pipeline:** 5 of 5 `devops-*` chapters refreshed (devops-aspire, devops-cicd, devops-iac, devops-runbooks, devops-testing),
>   each because a file it cites has newer commits than the chapter: ADC `deploy.yml` (#372, #375), `infra/main.bicep` (#372, #376), `Directory.Packages.props`; Common `ci.yml` (#803, #808), `release.yml`; plus the per-project test-count drift and seven test projects with no row in devops-testing.
>   - Coverage gaps (operational files no chapter mentions): `MMCA.ADC/.github/workflows/secret-scan.yml` is now covered in devops-cicd and `apphost-tests.yml` in devops-testing; the four `.bicep` files under `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Fixtures/` are test fixtures, not deployed templates, and stay logged here.
> - **CONCEPT-MAPS.md:** the package count 26 to 30 (section 1), the MassTransit bus and transport labels, the ADR-086 node and the subsystem-to-group placements. Two checker findings were false positives and left alone (a same-name E2E `PointsEntry` record, and the three cloud adapter packages compared to the package total).
> - **Verification:** `verify.ps1`: **0 missing**, rubric **34/34**, 0 rollup, 0 citation (12,396 full-path cites), 0 anchor (34,271 links), 0 short-cite (20,986 cites); exit 0.
> - **Governance events:** classifier rules approved by the maintainer 2026-11-24, no new group. The 55 unmapped types (namespaces added after the last sweep) map by prefix: `MMCA.Common.Mcp` to G28, `Passkeys` to G08, `RateLimiting` and `ServiceHost` to G12, `MailDev` to G16, `Tests.Shared` and `Testing.Aspire.AppHostTests` to G25. Webhooks and ProcessManagers map whole-subsystem to G04 and FeatureFlags to G12, ahead of the Shared, Application and Infrastructure catch-alls that had been scattering their other layers across G14, G07 and G08. The extractor names the linked-source folders `MMCA.Common.Tests.Shared` and `MMCA.Common.Build` instead of `(unknown)`, and the 22 shared test bases are sectioned like the other reusable test bases rather than rolled up.

> **Regeneration note (re-verified against current source, 2026-12-01 full drift sweep).** Regenerated
> at MMCA.Common `0134db6e` (v1.327.0, merged to main, not yet tagged) + MMCA.ADC `9045d7dc5` (both read from
> clean detached worktrees; prior pass `72fb9b96` / `a7985ca96`, nine Common releases in between, v1.319.0 to
> v1.327.0). Net change: **+224** distinct nodes (8,112 to **8,336**), 320 added and 96 removed by name. The
> type pass ran at Common `cdfe592a` (729 body-only, 266 line-shift, 62 relocated, 3 regrouped); the
> reconciliation to `0134db6e` then added 53 types, removed 3 and moved 114 more `file`s. `classify.ps1`
> reports 0 unmapped (after the two classifier rules below; the first run refused 4 types) and the per-group
> counts sum to 8,336. Individually-sectioned types 4,055 to **4,131**, roll-ups 4,045 to **4,205**,
> `###` sections 3,968 to **4,049**, cycles 74 to **79**,
> edges 31,243 by namespace / 1,316 by unique-name fallback / 235 dropped.
> - **Per-group movement** (28 of 29 groups moved; G28 is unchanged):
>   - **G01 Result & Error Handling** (members 19): added 1, removed 3, body 5. The v1.323.0 error taxonomy drops `DomainException`, `DomainInvariantViolationException` and `ResultExtensions`; `CsvWriter` moves from `MMCA.Common.API.Export` into `Shared.Serialization` beside `CsvReader` (v1.327.0).
>   - **G02 Domain Building Blocks** (members 34): removed 5, body 1. Unused domain surface trimmed in v1.323.0: `DateRange`, `DateTimeRange`, `PhoneNumber` with `PhoneNumberInvariants`, and `RedactableProperty`.
>   - **G03 Querying** (members 46): added 2, body 8, relocate 5, regrouped 1. `PageWindow` and the nested `TrackedView` in `EntityQueryService`; `DomainEventDispatcher` regrouped in from G04, the navigation metadata provider pair out to G11.
>   - **G04 Events + Outbox** (members 98): added 8, body 17. The per-handler inbox (`InboxConsumer`, `InboxConsumerNameAttribute`, `EfInboxRecorder`, `InboxConsumeScope` with its `Entry` and `Handle`), per-event `InProcessDispatch`, and `WebhookSubscriptionModelContributor`.
>   - **G05 CQRS pipeline** (members 70): added 8, removed 2, body 11. Shared decorator gates (`FeatureFlagGate`, `ValidationGate`, `TimeoutBudget`, `ResultFailure<TResult>`), `ICounterStore`, `IInboxRecorder`, `INavigationPopulatorCoverage` and `IAuditTrailWriter`; `CacheKeyLocks` and `IRequiresMfa` removed.
>   - **G06 Validation** (members 24): removed 2, body 9. `PasswordRules<T>` and `UsAddressValidator` removed.
>   - **G07 Persistence & EF Core** (members 208): added 10, removed 4, body 27. The `IModelContributor` optional-table contributors and `ModelContributorPhase` ([ADR-148](https://ivanball.github.io/docs/adr/148-model-contributors-for-optional-framework-tables.html)), `NavigationPopulatorStartupValidator` and `AuditTrailWriter`; `PermissionGrantModelGate`, `CosmosIntIdValueGenerator` and the two `PhoneNumber` converters removed.
>   - **G08 Auth** (members 270): added 4, removed 1, body 26. The shared `RegisterRequestValidator` and `ChangePasswordRequestValidator` (previously per-app in ADC Identity), `RotationGraceEntry` and `IEmailIdentifiedUser`; `SessionCookieRequest` removed.
>   - **G09 Caching** (members 15): added 3, body 4. The fixed-window counter stores (`CounterWindow`, `InMemoryCounterStore`, `RedisCounterStore`).
>   - **G10 Notifications** (members 61): added 4, removed 1, body 10. Paged push delivery (`DeliverPushNotificationPageInternalCommand` and its handler), `NotificationSettings` and its recipient-provider validator; `NullNotificationRecipientProvider` removed.
>   - **G11 Navigation populators** (members 14): body 2, regrouped 2. `INavigationMetadataProvider` and `NavigationMetadataProvider` regrouped in from G03.
>   - **G12 API hosting** (members 151): added 3, removed 3, body 17. `FeatureFlagOverrideModelContributor`, `OAuthReturnUrls` and `RedisCounterScript` (by classifier rule); `DomainExceptionHandler`, `FeatureFlagOverrideModelGate` and the API `CsvWriter` removed.
>   - **G13 gRPC contracts** (members 20): added 3, body 6. gRPC resilience: `GrpcCircuitBreakerPredicate`, `GrpcDeadlineObserverHandler`, `GrpcDefaultDeadlineInterceptor`.
>   - **G14 Module system** (members 147): added 9, body 21. The framework's own assembly scanning and decoration (`ServiceCollectionDecoration`, `ScanRegistration`, `DecorationKey`; Scrutor removed in v1.324.0, mapped by classifier rule), `InboxHandlerLoop`, `NotificationCleanupService`, `QueryCachingOptIn`, `ScheduledJobModelContributor`, `UserEmailLookup` and `ResolvedAccount`.
>   - **G15 Common UI** (members 313): added 6, removed 2, body 40. `AnonymousApiRequest`, `IListLayoutSource`, `JsInteropFailure`, `SignOutNavigator`, `SnackbarDefaults` and `ScopedMemo<T>`; `NavigationHistoryService` and `DefaultOAuthUISettings` removed.
>   - **G16 Aspire** (members 89): body 9.
>   - **G17 Conference domain** (members 121): body 2.
>   - **G18 Conference application** (members 359): added 1, removed 15, body 51. The hand-written Conference navigation populators removed; `EventSessionizeCodeUniqueness` added.
>   - **G19 Conference infrastructure** (members 29): body 1.
>   - **G20 Conference API/gRPC** (members 72): body 5.
>   - **G21 Conference UI** (members 171): added 1, body 21. `MyScheduleArrival`.
>   - **G22 Engagement module** (members 341): body 17.
>   - **G26 Engagement live layer** (members 86): removed 2, body 3. `LivePollNavigationPopulator` and `LivePollOptionNavigationPopulator` removed.
>   - **G23 Identity module** (members 148): removed 2, body 17. The per-app register and change-password validators removed (Common's shared ones in G08 replace them).
>   - **G24 ADC host composition** (members 18): added 1, body 2. `SceneDelegate`, the iOS UIScene life cycle (ADC #381).
>   - **G27 Device capability layer** (members 120): added 8, body 4. `RepeatScanFilter` and the sensitive-file save capability (`ISensitiveFileSaver` with browser, null and MAUI savers, `SafeFileName`, `SensitiveFileStagingFolder`, `SensitiveFileStagingPurgeInitializer`).
>   - **G29 Common Cloud Provider Adapters** (members 119): body 8.
>   - **G25 Testing & Quality** (members 5,127): added 248, removed 54, body 385, relocate 56. Mostly new and reshaped tests; the per-project rollup and the devops-testing totals now reconcile to the inventory.
> - **Handled mechanically (no re-authoring):** citation remaps 4,443 over 269 part files, 1,171 flagged for an author; 6 section blockquotes rewritten for relocated types (the other 56 relocated types are rolled-up G25 tests with no section); repack moves 1,220, then 87 more after the reconciliation re-plan.
> - **Authoring pass:** 245 units re-authored on opus (22 overview, 217 sections, 1 rollup, 5 devops) across 29 groups, all against real source
>   with `path:line` citations. Adversarial spot-check: 6 units, 4 CONFIRMED and 2 DRIFTED (the G03 and G06 overviews: stale `EntityQueryService.cs` lines, and validation rules that had changed); both were corrected in the fix pass. Three targeted passes followed: 129 parts (408 fixes to citation, anchor and missing-section failures), a reconciliation of 172 parts to `0134db6e` (1,224 items), and a residual pass over 47 parts (120 claims). The reconciliation was needed because another session moved the shared MMCA.Common checkout onto the v1.327.0 release branch while the authors were reading it; the sweep then read only pinned worktrees, remapped 154 citations by script where the diff proved the old tree, and had agents re-check the rest.
> - **Outside the type pipeline:** 5 of 5 `devops-*` chapters refreshed (devops-aspire, devops-cicd, devops-iac, devops-runbooks, devops-testing),
>   each because a file it cites has newer commits than the chapter: ADC `infra/main.bicep` (#384, #388), `Directory.Packages.props` and `Directory.Build.props` (#381); Common `Directory.Packages.props` (the 2026-12-01 NuGet audit); plus the per-project test-count drift (Common in-solution 3,400 to 3,438, all 3,561 to 3,599).
>   - Coverage gaps (operational files no chapter mentions): the four `.bicep` fixtures under `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Fixtures/` are fitness-test inputs, not deployment files; logged as an exception, as in the previous pass.
> - **CONCEPT-MAPS.md:** unchanged. Both checker findings were false positives (a same-name E2E `PointsEntry` record, and the three cloud adapter packages compared against the 30-package total).
> - **Verification:** `verify.ps1` against the pinned trees: **0 missing**, rubric **34/34**, 0 rollup, 0 citation (13,042 full-path cites), 0 anchor (34,984 links), 0 short-cite (21,864 cites); exit 0.
> - **Known residual:** the residual pass reported 63 items in 26 parts that it did not change. Some are citations in sections no pass was scoped to (the `LocalLease` and `CapturedState` sections of G07, the `SendSignInLinkHandlerBase<TUser, TCommand>` section of G14). Others are source-comment drift in MMCA.Common itself (`SafeDomainEventHandler`, `UserAccountAuthControllerBase`, `EntityTypeExtensions`), where only the guide was corrected. They carry to the next sweep (`Tools/invtool/out/_residual-result-2026-12-01.json`).
> - **Governance events:** classifier rules approved by the maintainer 2026-12-01, no new group. Two `Source/Build/` linked files map by prefix: `MMCA.Common.DependencyInjection` to G14 and `MMCA.Common.Redis` to G12. ADR-148 was added to the primer's ADR table.

> **Regeneration note (re-verified against current source, 2026-12-04 full drift sweep).** Regenerated
> at MMCA.Common `08d52064` + MMCA.ADC `56d8787bc` (both clean; prior pass `0134db6e` /
> `9045d7dc5`, with Common releases v1.328.0 to v1.333.0 in between: the 26-29, DevOps, 01-08 and 09-16
> second-pass onboarding waves, then the identity, token-key, edge and MAUI hardening of v1.332.0 (#850),
> adopted by ADC in #393 to #397). Net change: **+265** distinct nodes (8,349 to **8,614**),
> 374 added and 109 removed by name, **425** relocated (same type, new `file`),
> 1,167 body-only, 0 regrouped; `classify.ps1` reports 0 unmapped and the per-group counts
> sum to 8,614. Individually-sectioned types 4,131 to **4,248**, roll-ups 4,205 to **4,366**,
> `###` sections 4,049 to **4,158**, cycles 79 to **81**,
> edges 32,328 by namespace / 1,369 by unique-name fallback / 268 dropped.
> - **Per-group movement** (28 of 29 groups moved; G01 is unchanged):
>   - **G02 Domain Building Blocks** (members 33): `DomainHelper` removed; `Currency`/`Money` reshaped (the `None` sentinel crosses the wire as a zero amount's empty code).
>   - **G03 Querying** (members 46): the three `Decimal`/`Int`/`LongFilterStrategy` classes folded into one generic `NumericFilterStrategy<TNumber>`; `KeyCarrier<TPrincipalId>` and `TypeAndNameIgnoreCaseComparer` added.
>   - **G04 Events + Outbox** (members 100): `InboxSettings` and `InboxPosture` added (inbox on/off and retention as one posture); outbox claim and dead-letter paths reworked.
>   - **G05 CQRS pipeline** (members 71): `RequestShape<T>` added to `ValidationGate`; 8 decorator bodies changed.
>   - **G06 Validation** (members 23): `UsCityRules<T>` removed.
>   - **G07 Persistence** (members 205): the `DeferredDispatch` record replaced by a per-context deferred-dispatch queue in `DomainEventSaveChangesInterceptor`; `IDbSeeder`, the two nullable value converters and `ReadRepositoryExtensions` removed; `KeyFix` and `UnknownStoredValue` added.
>   - **G08 Auth** (members 282): the v1.332.0 hardening (#850): the `Source/Build/` linked `JwtAlgorithms` and `JwtKeyMaterial` ([ADR-149](https://ivanball.github.io/docs/adr/149-crypto-agility-for-token-signing.html)), `AccountClaimService`, `CookieSessionEnder`, `AuthSecurityMetrics`, `OidcReservedProviderNames` and the permission-role edit unit.
>   - **G09 Caching** (members 16): `CacheKeyPrefixOptionsValidator` added.
>   - **G10 Notifications** (members 62): push dead-letter handler and `LiveChannelVisibilityCache` added; `DisabledUserNotificationExportService` and `PushNotificationCreated` removed.
>   - **G11 Navigation populators** (members 15): `BoundedChildLoad<TChildEntity, TChildIdentifierType>` added.
>   - **G12 API hosting** (members 162): `JwtKeyStrengthValidator`/`JwksKeyStrengthValidator` (ADR-149), `JsonRequestBodyLimitMiddleware`, `RedisOutageCircuit`, the serialized JWKS/discovery document caches and rate-limit partition keys added; `JwtForwardingDelegatingHandler` removed.
>   - **G13 gRPC** (members 20): 3 bodies changed, no membership change.
>   - **G14 Module system** (members 155): internal-command dead-letter handling, the PostgreSQL dead-letter cleanup service and the RabbitMQ connection-security notice added.
>   - **G15 Common UI** (members 317): client-config OAuth/OIDC flags and the replay-verdict types added; `IApiSettings` removed.
>   - **G16 Aspire** (members 89): `AccessTokenQueryRedactionProcessor` added (access tokens stripped from traced query strings); `GatewayRetryAfter` removed.
>   - **G17 Conference domain** (members 117): `SpeakerPhotoSettings` added; the content-similarity DTOs and three `Disabled*` fallbacks removed.
>   - **G18 Conference application** (members 364): the category-distribution, content-similarity, bookmark-count and speaker-overlap analytics slices and `SpeakerDeletedHandler` removed; the feedback participant gate, the room/speaker-bio field-rule families, `ManualIdAllocator` and the Sessionize sync kind added.
>   - **G19 Conference infrastructure** (members 28): `ConferenceCategoryConfiguration` renamed `CategoryConfiguration`; the session-scores cache evictor removed.
>   - **G20 Conference API** (members 72): 24 bodies changed, no membership change.
>   - **G21 Conference UI** (members 172): `ADCHomePageContent` moved in from G24 (a repack flag handed to the authors); `EventSpeakerService`/`IEventSpeakerUIService` and `FeedbackQuestionLoader` removed.
>   - **G22 Engagement** (members 363): the verified-participant gate (#397), live-scope gates, badge regeneration and the insight-suppression cells added; `OptionState` moved in from G26; check-in DTOs and three `Disabled*` fallbacks removed.
>   - **G26 Engagement live layer** (members 83): `LivePollChanged` removed and `OptionState` moved to G22; 39 bodies changed.
>   - **G23 Identity** (members 143): `UserDTO`/`UserDTOMapper`, the external-login email verifier and two `Disabled*` fallbacks removed; the attendee keyset specification added.
>   - **G24 ADC host** (members 18): `AppActionTitleRefresher` and `DevelopmentCertificatePolicy` added; `ADCHomePageContent` moved to G21.
>   - **G27 Device capabilities** (members 123): `IFormFactor` and its three adapters removed; the local-cache key store, app-snapshot protection and notification-tap routing added.
>   - **G28 Common AI** (members 50): the `Source/Build/` linked `InvisibleText` rule (with `InvisibleKind`, `InvisibleRune`) and `NamespacedDistributedCache` added.
>   - **G29 Cloud adapters** (members 121): secret-reload logging for AWS and GCP added.
>   - **G25 Testing & Quality** (members 5,345): added 253, removed 48, body 582; most new types are in `MMCA.Common.Architecture.Tests` (50), `Infrastructure.Tests` (46), `API.Tests` (32) and `Application.Tests` (28). The per-project rollup and `devops-testing` counts were reconciled to the inventory.
> - **Handled mechanically (no re-authoring):** citation remaps 7,326 over 322 part files, 1,214 flagged for an author (all handed to the authors as per-part repair lists, 35 resolved by the residual text match); repack moves 1,994, 61 flagged.
> - **Authoring pass:** 328 units re-authored on opus (302 delta units: 27 overview, 274 sections, 1 rollup; 21 citation-repair-only units; 5 devops) across 29 groups, all against real source
>   with `path:line` citations. Adversarial spot-check: 6 units, 4 CONFIRMED and 2 DRIFTED (a stale `DomainEventSaveChangesInterceptor.cs` range in the G02 overview, and `IAuditTrailWriter` unmentioned in the G05 overview), both fixed in the follow-up pass.
> - **Outside the type pipeline:** 5 of 5 `devops-*` chapters refreshed (devops-aspire, devops-cicd, devops-iac, devops-runbooks, devops-testing),
>   each because a file it cites has newer commits than the chapter: ADC `deploy.yml`, `e2e.yml` and `infra/main.bicep` (#392, #393, #395, #397); Common `ci.yml`, `release.yml` and `samples/deployment/main.bicep` (#843, #850); plus the per-project test-count drift.
>   - Coverage gaps: `MMCA.ADC/.github/workflows/nuget-audit.yml` is now covered in `devops-cicd` (maintainer-approved 2026-12-04). The five `.bicep` fixtures under `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Fixtures/` are test inputs, not operational files, and stay out of the devops chapters.
> - **CONCEPT-MAPS.md:** unchanged. Both checker findings were false positives again (the same-name E2E `PointsEntry` record, and the three cloud adapter packages compared against the 30-package total).
> - **Verification:** `verify.ps1` against the pinned trees: **0 missing**, rubric **34/34**, 0 rollup, 0 citation (14,020 full-path cites), 0 anchor (36,420 links), 0 short-cite (23,565). The first post-author run reported 11 citation, 56 anchor and 12 short-cite failures (mostly prose still naming types this window removed, such as the `Disabled*` module stubs, `UserDTO` and `IFormFactor`); a follow-up pass re-authored those sentences from source rather than unlinking them.
> - **Governance events:** classifier rules approved by the maintainer 2026-12-04, no new group. Two more `Source/Build/` linked files map by prefix: `MMCA.Common.Auth` to G08 and `MMCA.Common.Text` to G28. ADR-149 was added to the primer's ADR table.

> **Regeneration note (re-verified against current source, 2026-12-11 full drift sweep).** Regenerated
> at MMCA.Common `3e329abf` + MMCA.ADC `28fca7509` (both clean; prior pass `08d52064` /
> `56d8787bc`, with Common releases v1.334.0 to v1.344.0 in between: the 26-29 and DevOps second-pass
> onboarding carrier (#857), the levers wave and Run 22 fixes of v1.339.0 (#868), the 2026-12-08 NuGet audit (#876),
> the STRIDE remediation and .NET December patch (#886) and the owner items of v1.344.0, adopted by ADC in #400 to #417).
> Net change: **+236** distinct nodes (8,627 to **8,863**),
> 271 added and 35 removed by name, **405** relocated (same type, new `file`),
> 796 body-only, 0 regrouped; `classify.ps1` reports 0 unmapped and the per-group counts
> sum to 8,863. Individually-sectioned types 4,248 to **4,383**, roll-ups 4,366 to **4,480**,
> `###` sections 4,158 to **4,295**, cycles 81 to **83**,
> edges 33,322 by namespace / 1,420 by unique-name fallback / 284 dropped.
> - **Per-group movement** (29 of 29 groups moved):
>   - **G01 Result & Error Handling** (members 19): `Result.cs` body changed, no membership change.
>   - **G02 Domain Building Blocks** (members 33): `[Pii]` and the address/common invariants, `Email` and `Money` reworked; no membership change.
>   - **G03 Querying** (members 46): `EntityQueryService`, `FilterValueParser` and the filter-strategy contract changed; no membership change.
>   - **G04 Events + Outbox** (members 100): `OutboxProcessor` split into `Fetch`/`Claim`/`Dispatch`/`Retry`/`Outcomes`/`Log` partials and `ApplicationDbContext` into `Model`/`QueryFilters`/`FrameworkTables` partials, which moved most of the chapter's cites; broker bus bodies changed.
>   - **G05 CQRS pipeline** (members 75): `AuthorizationNotRequiredAttribute` and the entity-scope trio (`EntityScope`, `IEntityScopeProvider<TEntity, TIdentifierType>`, `IEntityScopeSource`) added; `AuthorizationGate` and the child-entity handler bases changed.
>   - **G06 Validation** (members 23): address and common rule bodies changed, no membership change.
>   - **G07 Persistence** (members 207): `OriginSigningSaveChangesInterceptor` and `StagedCapture` added; audit-trail, domain-event interceptor and tenancy settings bodies changed.
>   - **G08 Auth** (members 286): `AuthUserCredentialExtensions`, `HttpsUrl`, `LockoutScope` and `UtcDateTimeExtensions` added; `AuthenticationServiceBase` split into `Login`/`Registration`/`Sessions`/`SignInGates`/`AlternateSignIn` partials; request validators and `AccountClaimService` changed.
>   - **G09 Caching** (members 16): `CacheKeyPrefix` and `ICacheService` bodies changed.
>   - **G10 Notifications** (members 63): `DeviceInstallationId` added; device registration and push-page delivery changed.
>   - **G11 Navigation populators** (members 15): `NavigationLoader` body changed.
>   - **G12 API hosting** (members 165): `ClientAddressPartitionKey`, `EntityReadScope` and `RegisteredRateLimitingSettings` added; anonymous rate limiting moved into `WebApplicationBuilderExtensions.AnonymousRateLimiting.cs`; admin controller bases changed.
>   - **G13 gRPC** (members 20): `GrpcResultExceptionInterceptor` body changed.
>   - **G14 Module system** (members 170): the origin-signing family (`OriginSigner`, `OriginEnvelope`, `OriginHop`, `OriginClaims`, `OriginVerdict`, its settings, validator, metrics and notice service) and the key-ring persistence notice added (15 types); `ModuleLoader` and `PeriodicBackgroundService` changed.
>   - **G15 Common UI** (members 330): the identity-transition family, circuit-routed token storage, `ApiFile`/`ApiFileFetcher` and the translation-overlay localizer added (13 types); `DataGridListPageBase` split into partials (`Fetch`, `PagedLoad`, `StatePersistence`, `Restore`, `FirstRender`, `Navigation`, `Layout`, `FetchParameters`).
>   - **G16 Aspire** (members 92): `BackgroundHopSettings`, `GatewayTenantHeaderTransformProvider` and `LogRedactionExtensions` added; gateway extensions changed.
>   - **G17 Conference domain** (members 118): `UserConferenceLinkedSpeakerExportDTO` added; `Event`, `CurrentEventSelector` and the invariants changed.
>   - **G18 Conference application** (members 360): the six single-answer `Add{Event,Session}QuestionAnswer*` command/validator/handler types removed (the `BatchAdd*` commands are now the only create path, `EventQuestionAnswersController.cs`); `CategoryItemAssignments` and `GetSessionBookmarkCountsQueryValidator` added.
>   - **G19 Conference infrastructure** (members 28): seeder, room/asset configurations and scoring service bodies changed.
>   - **G20 Conference API** (members 72): `McpSessionList`/`McpSpeakerList` added; the two `Add*QuestionAnswerRequest` records removed with their use cases.
>   - **G21 Conference UI** (members 172): speaker detail/dashboard services and the activity form changed, no membership change.
>   - **G22 Engagement** (members 372): ticket reassignment (`ReassignTicketCommand`/`Handler`/`Request`/`Validator`, `TicketReassign`), `SendTicketInvitesCommand`, `TicketClaimRateLimitPolicy` and the check-in commands added; the ticket query family now spans two units (`GetMyTicketsQuery` with the roster queries, which gained `IRequiresPermission`).
>   - **G26 Engagement live layer** (members 83): poll queries, `HappeningNow`, `PresenterView` and moderation bodies changed.
>   - **G23 Identity** (members 145): `RoleDisplayNames` (one localized display name per role, `RoleDisplayNames.cs`) and `UserDataExportLinkedSpeakerDTO` added; `AuthenticationService` and the attendee gRPC service changed.
>   - **G24 ADC host** (members 18): MAUI shell and now-next widget bodies changed.
>   - **G27 Device capabilities** (members 128): `IStagedFileViewer`/`MauiStagedFileViewer`, `LinkLocationSubscription`, `SameRouteDeepLinkNotifier` and `SensitiveFileStagingTransitionParticipant` added.
>   - **G28 Common AI** (members 56): `IAiTokenEstimator` removed (estimation is the static `BoundedChatClient.EstimateInputTokens`, `BoundedChatClient.cs`); the response-scorer family (`IResponseScorer`, `ResponseScore`, `ResponseScorers`, `TextScorer`, `ScoredCorpusTestsBase`), `JsonStringValues` and `McpToolAudit` added.
>   - **G29 Cloud adapters** (members 123): `AwsCallFailure` and `EndpointResult` added; SNS, SQS, Blob, FCM and Azure Monitor adapters changed.
>   - **G25 Testing & Quality** (members 5,528): added 196, removed 26, body 290, relocate 5; most new types are in `MMCA.Common.Architecture.Tests` (51), `UI.Tests` (24), `Infrastructure.Tests` (23) and `AI.Tests` (11). Removed doubles include `NullTokenRefresher`, `RecordingDomainEventDispatcher`, `FixedTokenEstimator` and the `IFakeExportService` pair. The relocations are the `FolderWidthTests` family moving under `Governance/Layout/` and two login-protection doubles moving under `Auth/LoginProtection/`. The per-project rollup and `devops-testing` counts (25 rows drifted) were reconciled to the inventory.
> - **Handled mechanically (no re-authoring):** citation remaps 7,729 over 329 part files, 997 flagged for an author (handed over as per-part repair lists, 19 resolved by the residual text match); repack moves 2,054, 14 flagged (13 orphan headings of removed types, deleted by their authors, and the G22 ticket-query family split). `_delta.json` counts 5 relocated types; 2 section blockquotes needed rewriting (`_citation-remap.json`).
> - **Authoring pass:** 337 units re-authored on opus (298 delta units: 19 overview, 278 sections, 1 rollup; 34 citation-repair-only units; 5 devops) across 29 groups, all against real source
>   with `path:line` citations. Adversarial spot-check: 6 units, 4 CONFIRMED and 2 DRIFTED (a `FallbackAuthorizationHandler.cs` range in the G08 overview, now, fixed in the follow-up pass; and the G07 overview's length, 1,491 lines against a 4-12 paragraph spec, a standing shape not introduced this window).
> - **Outside the type pipeline:** 5 of 5 `devops-*` chapters refreshed (devops-aspire, devops-cicd, devops-iac, devops-runbooks, devops-testing),
>   each because a file it cites has newer commits than the chapter: ADC `deploy.yml`, `e2e.yml`, `infra/main.bicep` and the two Dockerfiles (#407, #412, #413, #415, #417); Common `ci.yml`, `release.yml` and `samples/deployment/main.bicep` (#857, #868, #886); plus the per-project test-count drift.
>   - Coverage gaps: the five `.bicep` fixtures under `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Fixtures/` are test inputs, not operational files, and stay out of the devops chapters (same decision as 2026-12-04).
> - **CONCEPT-MAPS.md:** unchanged; 314 mechanical checks, 0 mismatches, and no regroup or new group in this window to move a relationship.
> - **Verification:** `verify.ps1` against the pinned trees: **0 missing**, rubric **34/34**, 0 rollup, 0 citation, 0 anchor, 0 short-cite. The first post-author run reported 26 citation, 25 anchor and 63 short-cite failures, almost all cites into the four files split into partials this window (`OutboxProcessor`, `ApplicationDbContext`, `DataGridListPageBase`, `AuthenticationServiceBase`) and links to the removed question-answer types; a follow-up pass re-anchored each cite against the partial it now lives in and re-authored the sentences naming removed types from source rather than unlinking them.
> - **Out-of-scope drift pass:** authors flagged 82 sentences in 72 parts, outside the sections they were scoped to, as possibly stale. A second pass checked each against source: **45** were stale and were rewritten (for example the `ITenantEntity` claim that a null tenant sees every tenant's rows, now "fails closed" per `ApplicationDbContext.QueryFilters.cs`; `FrameworkMeterNames` now lists thirteen meters, `Extensions.Telemetry.cs`; the Store runbook cites in `devops-runbooks`), **36** already matched the code, and **1** section header level was corrected from `_typemap.tsv`. Two leftovers are cosmetic: two Level 5 sections in the G15 admin-services part sit out of name order, and some Level 6 sections in a G25 architecture-tests part do too.
> - **Governance events:** none (no new group, no classifier rule).

> **Regeneration note (re-verified against current source, 2026-12-18 full drift sweep).** Regenerated
> at MMCA.Common `d989be7a` + MMCA.ADC `b47fd7e5d` (both clean; prior pass `3e329abf` /
> `28fca7509`, with Common releases v1.345.0 and v1.346.0 in between, plus two merged commits not yet released:
> the native-completion PKCE fix (#904) and the dead-letter count by reason (#905); ADC moved through #418 to #423).
> Net change: **+22** distinct nodes (8,863 to **8,885**),
> 23 added and 1 removed by name, **34** line-shifted (same type, new `file`),
> 123 body-only, 0 relocated, 0 regrouped; `classify.ps1` reports 0 unmapped and the per-group counts
> sum to 8,885. Individually-sectioned types 4,383 to **4,386**, roll-ups 4,480 to **4,499**,
> `###` sections 4,295 to **4,299**, cycles 83 to **83**,
> edges 33,443 by namespace / 1,432 by unique-name fallback / 284 dropped.
> - **Per-group movement** (17 of 29 groups moved; the rest are unchanged):
>   - **G04 Events + Outbox** (members 100): `WebhookFanOutHandler<TEvent>` logs `{WebhookEventId}` instead of the reserved `{EventId}`.
>   - **G07 Persistence** (members 207): `UserNotificationConfiguration` gains an unfiltered `(PushNotificationId, UserId)` index for the push-delivery retry guard.
>   - **G08 Auth** (members 286): `ISignInLinkTokenService.HasOutstandingAsync` and its implementation added, so a caller can avoid superseding a live link; the login decoy-cost remark in `AuthenticationServiceBase` reworded.
>   - **G12 API hosting** (members 165): `OAuthReturnUrls` treats an empty code challenge as absent; `OversizeFormResourceFilter` lets a truncated multipart body reach model binding (a 400, not a 500); `RateLimitingSettings` remarks cover the anonymous partition.
>   - **G13 gRPC** (members 20): two doc-comment lines of `ResultGrpcExtensions`; the section already matched.
>   - **G14 Module system** (members 170): `BrokerMetrics.CountDeadLetter` counts every dead-lettered message with a `reason` tag, called from `BrokerReceivePipeline` and `PostgreSqlReceiver`; the decorator-order remark in `DependencyInjection` corrected.
>   - **G15 Common UI** (members 331): `NotificationListener` gained a code-behind; the badge polls less while the real-time connection is up (`NotificationBellOptions`, `NotificationState`, `NotificationBell`, `NotificationInbox`); `BlazorWebHostExtensions` compresses rendered pages outside Development.
>   - **G16 Aspire** (members 92): `GatewayRateLimitingSettings` remarks on where anonymous traffic is limited.
>   - **G17 Conference domain** (members 118): `ConferenceCacheTags` gives the bookmark counts their own tag and policy.
>   - **G18 Conference application** (members 360): log templates renamed to `{ConferenceEventId}` across the event, room, speaker and scoring handlers.
>   - **G19 Conference infrastructure** (members 28): `SessionScoringService` prompt rewritten for the Cloud + AI Conference (prompt version 2026-12-15.1).
>   - **G20 Conference API** (members 72): log template rename in `SessionSelectionController`.
>   - **G21 Conference UI** (members 171): `PreConferenceWorkshopInfo` removed with the home page's workshop cards; `ADCHomeContent.Keynote` is null until a speaker is announced; the live-to-ended timer re-arms when it fires early; the organizer feedback pages reload on a same-route id change.
>   - **G22 Engagement** (members 372): log template renames; bookmark eviction targets the counts tag alone; `LiveEventService` shares in-flight reads; the two ticket-claim 429 bodies are identical.
>   - **G26 Engagement live layer** (members 83): `HappeningNow` and `SessionLive` moved their loading into `.Loading.cs` partials; log template renames in the poll handlers.
>   - **G23 Identity** (members 145): `SkiaSharpImageProcessor` decodes at a reduced size (new `.Decoding.cs` partial); `SendSignInLinkHandler` leaves a live invite link alone.
>   - **G25 Testing & Quality** (members 5,550): added 22, body 51, lineShift 26; the new types are the command-pipeline benchmark family (8), the log-template fitness tests (3) and UI, API and web-host test classes with their doubles.
> - **Handled mechanically (no re-authoring):** citation remaps 300 over 93 part files, 65 flagged for an author; 0 relocations; repack moves 507 (503 of them in the testing chapter), 2 flagged.
> - **Authoring pass:** 96 group units assigned on opus (76 delta units: 3 overview, 72 sections, 1 rollup; 20 citation-repair-only units) plus the 5 devops chapters, all against real source
>   with `path:line` citations. Several testing units needed no edit: `delta.ps1` flagged members as having no section when they already had one. Adversarial spot-check: 6 units, 5 CONFIRMED and 1 DRIFTED (the rollup unit's "Test suites by module" section, a standing shape not introduced this window; its 68 rollup rows match the inventory).
> - **Outside the type pipeline:** 5 of 5 `devops-*` chapters refreshed (devops-aspire, devops-cicd, devops-iac, devops-runbooks, devops-testing),
>   each because a file it cites has newer commits than the chapter: ADC `deploy.yml` (#421), `infra/main.bicep`, `load-test.yml` and `conference-day-load-test.yml` (#423); Common `ci.yml` (#900) and `samples/deployment/main.bicep` (#900, #905); plus 9 per-project test counts. `devops-cicd` took a second pass: the first author ran out of its call budget before editing.
>   - Coverage gaps: the five `.bicep` fixtures under `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Fixtures/` are test inputs, not operational files, and stay out of the devops chapters (same decision as 2026-12-04).
> - **CONCEPT-MAPS.md:** unchanged; 314 mechanical checks, 0 mismatches, and no regroup or new group in this window to move a relationship.
> - **Front matter:** ADR-150 added to the primer's decision table.
> - **Verification:** `verify.ps1`: **0 missing**, rubric **34/34**, 0 rollup, 0 citation, 0 anchor, 0 short-cite. The first post-author run reported 1 citation failure (the `NotificationListener` toast call, now in the code-behind) and 1 anchor failure (a link to the removed `PreConferenceWorkshopInfo`); both sections were corrected from source.
> - **Known stale, not fixed this pass:** authors reported further stale sentences and short-form line cites in sections of unchanged types, mostly in the ADC architecture-test parts of the testing chapter. They predate this window.
> - **Tooling:** `delta.ps1` folds same-name types of different generic arity (`Result`, `Result<T>`) into one node, as the extractor does. Before that, each second form read as removed on every run.
> - **Governance events:** none (no new group, no classifier rule).

> **Regeneration note (2026-12-25, full fact check of every page).** Regenerated at MMCA.Common
> `72be7248` (v1.355.0) + MMCA.ADC `a8d2e610b` (both clean; prior pass `d989be7a` / `b47fd7e5d`, with
> Common releases v1.347.0 to v1.355.0 in between). Net change: **+521** distinct nodes (8,885 to
> **9,406**), 536 added and 15 removed by name, 608 with a changed body, 0 regrouped; `classify.ps1`
> reports 0 unmapped. Individually-sectioned types 4,386 to **4,535**, roll-ups 4,499 to **4,871**,
> `###` sections 4,299 to **4,421**, cycles 83 to **91**.
> - **What was read.** Every chapter and DevOps page was compared with the source, not only the parts
>   with a changed type. Chapters 2, 3, 5 to 7, 9 to 14 and 16 to 19 had a full fact pass on 2026-12-19 and
>   2026-12-20, so there the sections whose source changed since were re-checked in full and the others
>   were skimmed. All other chapters and pages were checked in full.
> - **What was corrected.** The first reading corrected 5,713 statements. A second, independent reading of
>   the changed text (26,043 sentences) found 420 more, and a search for repeated copies of the mistakes
>   found and corrected 287 across the guide.
> - **Line numbers are gone.** Prose now points at code by file path and member name, because line numbers
>   went stale with every edit. The generated inventory, manifest and taxonomy keep theirs, since a script
>   rebuilds them. `verify.ps1` fails if one returns.
> - **Generated text corrected.** The taxonomy page's design notes and charters were fixed text that had
>   gone stale (13 cycles "never split", a single `DbContext`); the cycle figures are now counted on every
>   run. Sections 1 to 6 of this page were rewritten from current numbers for the same reason.
> - **Verification:** `verify.ps1` exits 0: 0 missing types, 0 roll-up, path, link, file-name or
>   line-number failures, rubric 34/34.
> - **Governance events:** none (no new group, no classifier rule).

> **Regeneration note (2026-12-25, second full fact check, for the 1.356.0 release).** Regenerated at
> MMCA.Common `a484aecf` (v1.356.0) + MMCA.ADC `7bbc79357` (both clean; prior pass `72be7248` /
> `a8d2e610b`, no other Common release in between). Net change: **+86** distinct nodes (9,406 to **9,492**),
> 89 added and 3 removed by name, 240 with a changed body, 0 regrouped; `classify.ps1` reports 0 unmapped.
> Individually-sectioned types 4,535 to **4,562**, roll-ups 4,871 to **4,930**, `###` sections 4,421 to
> **4,445**, cycles **91** before and after.
> - **Why every page was read again.** A blind sample of 100 sections that the previous pass had checked
>   still held 20 wrong statements, so the check was widened from the changed types to the whole guide.
> - **What was read.** Every section of every chapter and every DevOps page was compared with the source
>   (5,257 section readings, 4,386 statements corrected). A second, independent reading covered the changed
>   text. The primer, the index, the concept maps, the per-project table and all 29 chapter overviews were
>   then read in full once more: about 8,600 sentences, 749 corrected.
> - **What to expect now.** At the end, four parts drawn at random were read in full: 17 of about 620
>   sentences (2.8%) were still not exact. All were fine points of scope or wording, and all were corrected.
>   The type sections outside that sample can be expected to hold a similar share.
> - **What rests on something other than the source.** Some statements about vendor limits, platform
>   behaviour and dated measurements were compared only with the code comments, templates or runbooks that
>   record them.
> - **Tooling.** `classify.ps1` now recognizes a cycle made only of same-named types whose members live in
>   different groups, so the crossing cycles it reports went from three to four, and `verify.ps1` reads a type count
>   with a thousands separator.
> - **Verification:** `verify.ps1` exits 0: 0 missing types, 0 roll-up, path, link, file-name or
>   line-number failures, rubric 34/34. `CONCEPT-MAPS.md`: 362 mechanical checks, 0 mismatches.
> - **Governance events:** none (no new group, no classifier rule).

---

## 2. Exceptions log (every deliberate omission, with reason)

### 2.1 Generated / scaffolded code, not sectioned (225 files)
EF Core migrations (`/Migrations/`, `.Migrations.SqlServer`), `ModelSnapshot`, `*.Designer.cs`,
`*.g.cs`, `GlobalUsings.g.cs`, and `AssemblyInfo.cs` are excluded by rule (`Tools/invtool` `IsGenerated`).
The **mechanisms** that produce them are taught instead: the `DbContext`, the migration workflow, and
the `.proto`/gRPC contracts (see [group-07](group-07-persistence-ef-core.md),
[group-13](group-13-grpc-contracts.md), and [devops-testing](devops-testing.md)). The full file list is
in [`00-inventory.md`](00-inventory.md#generated--excluded-artifacts-no-type-sections-written).

### 2.2 Per-`[Fact]` test classes, rolled up by project (4,930 types)
Per the guide's TESTS note, individual test classes are **not** given per-type sections. The
[Testing chapter (group-29)](group-29-testing-infrastructure.md) instead:
- sections the **reusable** test infrastructure in full, **1,166** types by assembly:
  `MMCA.Common.Architecture.Tests` 751, `MMCA.Common.Testing.Architecture` 134,
  `MMCA.ADC.Architecture.Tests` 111, `MMCA.Common.Testing` 50, `MMCA.Common.Testing.E2E` 41,
  `MMCA.Common.Testing.UI` 34, `MMCA.Common.Tests.Shared` 31 and `MMCA.Common.UI.Gallery` 14, and
- rolls the remaining **4,930** types of the test projects (including the `MMCA.Common.Benchmarks`
  perf-smoke project) into a **per-project table** (purpose + style:
  unit / integration / fitness / E2E / component / performance-smoke).
Every one of the 4,930 remains individually listed with its file in
[`00-inventory.md`](00-inventory.md). This is the only category of first-party type not given its own
prose section.

### 2.3 Sibling-family grouping (sibling families fold into shared sections)
Near-identical families (per-entity `Add*/Remove*/Update*` commands, `*DTOMapper`, `*CreateRequest`,
`*Validator`, per-type filter strategies, etc.) are taught in one `### A, B, C` section that explains
the shared shape once. **Every** grouped type is still named individually via the section's
table, with its file, so coverage is complete (this is what `verify.ps1` checks). The 4,562
individually-sectioned types are covered by 4,445 `###` sections. In the testing chapter a few types are
described both in a family section and in a section of their own; both descriptions were checked and kept,
because other sections link to each.

---

## 3. Grouping & ordering verification

- **Every type in exactly one group.** `classify.ps1` assigns all 9,492 nodes via name-level overrides
  (for the grab-bag `MMCA.Common.*Interfaces*/Services` namespaces) + ordered namespace-prefix rules;
  it reports **0 unmapped** and the per-group counts sum to 9,492. See
  [`00-group-taxonomy.md`](00-group-taxonomy.md).
- **Within-group order.** The write-units were packed namespace by namespace, lower dependency levels
  first, with sibling types kept together. That is a reading order, not a proof: a section can come before
  one it depends on, and the text links to it. The strictly level-sorted list is the membership table in
  [`00-group-taxonomy.md`](00-group-taxonomy.md).
- **Cycles kept together, with one deliberate split.** Checked mechanically at the 2026-12-25 pass (each
  manifest cycle's members mapped to their groups through `out/00-assigned.csv`): **87 of the 91**
  dependency cycles (SCCs) sit inside a single group. Of the four that cross a group line, three are not
  real cycles but matches by name: a test-local `Speaker` and `Session` (`G25`) are pulled into the
  Conference `Speaker` and `Session` aggregate cycles (`G17`), and the Conference domain cannot reference a
  test project; and the `SelfHttpWarmupTask` classes of the Engagement and Identity services (chapters 22
  and 24) share a name, not a reference. The fourth is real: the 24-member persistence SCC (`ApplicationDbContext`, its four per-engine contexts
  and engines, the save-changes interceptors, the conventions and `DataSourceModelCacheKeyFactory`) is
  taught in [group-07](group-07-persistence-ef-core.md), except `InProcessDispatch` and
  `OutboxFinalizer`, which belong to the outbox and are taught in [group-04](group-04-events-outbox.md).
  The Event/Session/Speaker/Category aggregate cycles are in
  [group-17](group-17-conference-domain.md), the `Address` with `AddressInvariants` and `Currency` with
  `CurrencyJsonConverter` pairs in [group-02](group-02-domain-building-blocks.md), and the test-only
  cycles in [group-29](group-29-testing-infrastructure.md). Full list:
  [manifest](00-dependency-manifest.md#cycles).
- **Cross-group forward references are allowed and cross-linked.** Because group order is functional
  (not a strict global topological sort), some sections reference a first-party type whose home group
  comes later. `_typemap.tsv` (type → group file + anchor) gives authors the target, and `verify.ps1`
  checks that every link lands on a rendered heading.
  Representative forward references (lower group → later group), each cross-linked in the text:
  - `ErrorType`/`Result` (group-01) → `ApiControllerBase`/`ErrorHttpMapping` (group-12) and
    `ResultGrpcExtensions` (group-13) for the HTTP/gRPC mapping.
  - `EntityQueryService` (group-03) → the repository contracts and `EFRepository` (group-07).
  - The Common base classes (groups 01 to 16) → their ADC consumers (groups 17 to 25) throughout.
  *Scope note:* this list is representative, not exhaustive; the anchor check
  covers the links that are not named here.

---

## 4. Rubric coverage matrix
<a id="rubric-coverage-matrix"></a>

Every one of the 34 categories is explained at least once against real code. "First tagged in" is the
earliest group chapter whose text carries the `[Rubric §N]` tag. "Most often tagged in" lists the up to
three other chapters that carry the tag most, in chapter order, plus the DevOps page that develops the
category where there is one. Both columns were counted from the chapters at the 2026-12-25 pass.

| § | Category | First tagged in | Most often tagged in |
|---|----------|-----------------|----------------------|
| §1 | SOLID Principles | [group-02](group-02-domain-building-blocks.md) | [group-08](group-08-auth.md), [group-18](group-18-conference-application.md), [group-22](group-22-engagement-module.md) |
| §2 | Design Patterns | [group-01](group-01-result-error-handling.md) | [group-14](group-14-module-system-composition.md), [group-18](group-18-conference-application.md), [group-24](group-24-identity-module.md) |
| §3 | Clean Architecture | [group-01](group-01-result-error-handling.md) | [group-07](group-07-persistence-ef-core.md), [group-18](group-18-conference-application.md), [group-29](group-29-testing-infrastructure.md) |
| §4 | Domain-Driven Design | [group-02](group-02-domain-building-blocks.md) | [group-17](group-17-conference-domain.md), [group-18](group-18-conference-application.md), [group-29](group-29-testing-infrastructure.md) |
| §5 | Vertical Slice Architecture | [group-03](group-03-querying-specifications.md) | [group-18](group-18-conference-application.md), [group-22](group-22-engagement-module.md), [group-29](group-29-testing-infrastructure.md) |
| §6 | CQRS & Event-Driven | [group-02](group-02-domain-building-blocks.md) | [group-04](group-04-events-outbox.md), [group-18](group-18-conference-application.md), [group-29](group-29-testing-infrastructure.md) |
| §7 | Microservices Readiness | [group-01](group-01-result-error-handling.md) | [group-22](group-22-engagement-module.md), [group-24](group-24-identity-module.md), [group-29](group-29-testing-infrastructure.md), [devops-iac](devops-iac.md) |
| §8 | Data Architecture | [group-02](group-02-domain-building-blocks.md) | [group-07](group-07-persistence-ef-core.md), [group-18](group-18-conference-application.md), [group-29](group-29-testing-infrastructure.md) |
| §9 | API & Contract Design | [group-01](group-01-result-error-handling.md) | [group-12](group-12-api-hosting-mapping.md), [group-22](group-22-engagement-module.md), [group-29](group-29-testing-infrastructure.md) |
| §10 | Messaging & Integration Architecture | [group-04](group-04-events-outbox.md) | [group-14](group-14-module-system-composition.md), [group-28](group-28-common-cloud-provider-adapters.md), [group-29](group-29-testing-infrastructure.md) |
| §11 | Security | [group-01](group-01-result-error-handling.md) | [group-08](group-08-auth.md), [group-18](group-18-conference-application.md), [group-29](group-29-testing-infrastructure.md) |
| §12 | Performance & Scalability | [group-01](group-01-result-error-handling.md) | [group-12](group-12-api-hosting-mapping.md), [group-18](group-18-conference-application.md), [group-22](group-22-engagement-module.md) |
| §13 | Observability & Operability | [group-02](group-02-domain-building-blocks.md) | [group-12](group-12-api-hosting-mapping.md), [group-14](group-14-module-system-composition.md), [group-16](group-16-aspire-orchestration.md), [devops-aspire](devops-aspire.md) |
| §14 | Testability & Test Strategy | [group-03](group-03-querying-specifications.md) | [group-15](group-15-common-ui-framework.md), [group-18](group-18-conference-application.md), [group-29](group-29-testing-infrastructure.md), [devops-testing](devops-testing.md) |
| §15 | Best Practices & Code Quality | [group-01](group-01-result-error-handling.md) | [group-18](group-18-conference-application.md), [group-21](group-21-conference-ui.md), [group-29](group-29-testing-infrastructure.md) |
| §16 | AI-Native Application Architecture | [group-17](group-17-conference-domain.md) | [group-19](group-19-conference-infrastructure.md), [group-27](group-27-common-ai-integration.md), [group-29](group-29-testing-infrastructure.md) |
| §17 | DevOps & Deployment | [group-04](group-04-events-outbox.md) | [group-14](group-14-module-system-composition.md), [group-16](group-16-aspire-orchestration.md), [group-29](group-29-testing-infrastructure.md), [devops-cicd](devops-cicd.md) |
| §18 | UI Architecture & Component Design | [group-08](group-08-auth.md) | [group-15](group-15-common-ui-framework.md), [group-21](group-21-conference-ui.md), [group-26](group-26-device-capability-layer.md) |
| §19 | State Management & Data Flow | [group-08](group-08-auth.md) | [group-15](group-15-common-ui-framework.md), [group-21](group-21-conference-ui.md), [group-22](group-22-engagement-module.md) |
| §20 | Design System, Theming & Consistency | [group-08](group-08-auth.md) | [group-15](group-15-common-ui-framework.md), [group-21](group-21-conference-ui.md), [group-29](group-29-testing-infrastructure.md) |
| §21 | Accessibility (a11y) | [group-15](group-15-common-ui-framework.md) | [group-22](group-22-engagement-module.md), [group-26](group-26-device-capability-layer.md), [group-29](group-29-testing-infrastructure.md), [devops-testing](devops-testing.md) |
| §22 | Responsive & Cross-Browser/Device | [group-15](group-15-common-ui-framework.md) | [group-21](group-21-conference-ui.md), [group-26](group-26-device-capability-layer.md), [group-29](group-29-testing-infrastructure.md) |
| §23 | Front-End Performance & Rendering | [group-15](group-15-common-ui-framework.md) | [group-21](group-21-conference-ui.md), [group-26](group-26-device-capability-layer.md), [group-29](group-29-testing-infrastructure.md) |
| §24 | Forms, Validation & UX Safety | [group-05](group-05-cqrs-pipeline.md) | [group-15](group-15-common-ui-framework.md), [group-18](group-18-conference-application.md), [group-21](group-21-conference-ui.md) |
| §25 | Navigation, Routing & Information Architecture | [group-15](group-15-common-ui-framework.md) | [group-21](group-21-conference-ui.md), [group-26](group-26-device-capability-layer.md), [group-29](group-29-testing-infrastructure.md) |
| §26 | Front-End Security | [group-06](group-06-validation.md) | [group-15](group-15-common-ui-framework.md), [group-21](group-21-conference-ui.md), [group-26](group-26-device-capability-layer.md) |
| §27 | Internationalization & Localization | [group-01](group-01-result-error-handling.md) | [group-15](group-15-common-ui-framework.md), [group-21](group-21-conference-ui.md), [group-29](group-29-testing-infrastructure.md) |
| §28 | Front-End Testing & Quality | [group-15](group-15-common-ui-framework.md) | [group-21](group-21-conference-ui.md), [group-22](group-22-engagement-module.md), [group-29](group-29-testing-infrastructure.md), [devops-testing](devops-testing.md) |
| §29 | Resilience, Reliability & Business Continuity | [group-02](group-02-domain-building-blocks.md) | [group-15](group-15-common-ui-framework.md), [group-16](group-16-aspire-orchestration.md), [group-22](group-22-engagement-module.md), [devops-runbooks](devops-runbooks.md) |
| §30 | Compliance, Privacy & Data Governance | [group-02](group-02-domain-building-blocks.md) | [group-22](group-22-engagement-module.md), [group-24](group-24-identity-module.md), [group-29](group-29-testing-infrastructure.md) |
| §31 | Cost Efficiency / FinOps | [group-02](group-02-domain-building-blocks.md) | [group-04](group-04-events-outbox.md), [group-16](group-16-aspire-orchestration.md), [group-29](group-29-testing-infrastructure.md), [devops-cicd](devops-cicd.md) |
| §32 | Dependency & Supply-Chain | [group-08](group-08-auth.md) | [group-15](group-15-common-ui-framework.md), [group-28](group-28-common-cloud-provider-adapters.md), [group-29](group-29-testing-infrastructure.md), [devops-cicd](devops-cicd.md) |
| §33 | Developer Experience & Inner Loop | [group-04](group-04-events-outbox.md) | [group-15](group-15-common-ui-framework.md), [group-16](group-16-aspire-orchestration.md), [group-29](group-29-testing-infrastructure.md), [devops-aspire](devops-aspire.md) |
| §34 | Architecture Governance & Documentation | [group-02](group-02-domain-building-blocks.md) | [group-12](group-12-api-hosting-mapping.md), [group-16](group-16-aspire-orchestration.md), [group-29](group-29-testing-infrastructure.md) |

**Result: 34 / 34 categories explained.** (`verify.ps1` confirms that all 34 `§N` tokens appear across
the chapters.)

---

## 5. Open questions / not determinable from source

1. **Only SQL Server is live in ADC.** The framework ships an engine for SQL Server, PostgreSQL, SQLite
   and Cosmos DB ([ADR-018](https://ivanball.github.io/docs/adr/018-polyglot-persistence.html),
   [ADR-130](https://ivanball.github.io/docs/adr/130-per-engine-data-source-strategy.html)) and tests
   them, but every ADC entity is mapped to SQL Server and no ADC source file names another engine. The
   guide teaches the others as framework capability, not as something ADC runs in production.
2. **Edge-resolution approximation.** The dependency graph is a *syntactic* (namespace-aware) resolve,
   not a full semantic compiler bind: about 95% of edges bind by namespace visibility (36,299 at the
   2026-12-25 pass), the rest by a globally-unique-name fallback (1,730 edges), and 334 references are
   dropped as ambiguous. The approximation is also what produces the three phantom cross-group cycles in
   section 3. It is accurate enough for the leveling spine
   ([manifest accuracy note](00-dependency-manifest.md#edge-resolution--accuracy)).
3. **Whether a sentence is true is not mechanically checkable.** `verify.ps1` proves names, paths and
   links; a description of behaviour goes stale without failing any check. Only a reading of the source
   finds that, and the last full one is described in the newest note in section 1.
4. **Live state is outside the source.** What a chapter says about deployed Azure resources rests on the
   templates, the workflows and the private runbooks; measured figures (telemetry shares, memory, load)
   rest on the comments that record them. The repository settings the DevOps pages quote were read on
   2026-12-25 and can change without a commit.
5. **ADR-112 (Catalog owns effective pricing) has no teaching chapter, by design.** Its worked example
   (VariantDiscount, the effective-price computation, the checkout snapshot) lives in MMCA.Store, which
   [00-index](00-index.md) places outside this guide's two codebases. The primer row for ADR-112 says so.
   It becomes a gap only if the guide's scope grows to include Store.

---

## 6. How to regenerate this audit

```
# from C:\Projects\MMCA
dotnet run --project Tools/invtool -- Tools/invtool/out MMCA.Common MMCA.ADC   # inventory + manifest
#   copy out/00-inventory.md and out/00-dependency-manifest.md into Website/docs-src/onboarding/
pwsh Tools/invtool/classify.ps1        # 00-group-taxonomy.md; refuses to write while a type is unmapped
pwsh Tools/invtool/plan.ps1            # write-units and _typemap.tsv
pwsh Tools/invtool/delta.ps1           # what changed since the last pass
pwsh Tools/invtool/fixlinks.ps1 -Apply # retarget links of moved types and family members
#   author the changed parts under Docs/Onboarding/parts/
node Tools/invtool/striplines.mjs --check   # no source line numbers in the text
pwsh Tools/invtool/concat.ps1          # parts -> group-NN-*.md
pwsh Tools/invtool/verify.ps1          # must exit 0
```
The full procedure, with the approval gate and the authoring rules, is the `/update-onboarding` command in
the private harness repository.
