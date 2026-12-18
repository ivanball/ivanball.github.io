# 19. ADC Conference - Infrastructure & Persistence

**What this chapter covers.** This is the **adapter** layer of the Conference module, the place where
the engine-agnostic domain meets concrete technology. Three concerns live here: (1) **persistence
mapping**, the 19 EF Core entity configurations that turn plain domain classes into SQL Server tables
(the module declares no `DbContext` of its own), and the seeder that puts the real conference events
and feedback questions into a fresh database; (2) **outbound integration**, the typed
`HttpClient` that talks to **Sessionize** (the conference's session-submission platform) under a
configurable response ceiling, and the AI
session scorer that runs one proposal through the framework's governed chat client, together with the
response guardrail that pipeline runs on every scoring answer; and (3) the **DI wiring** that registers
those services and composes the Conference AI guardrails. It is the per-module realization of Clean
Architecture's ports and adapters idea: the [Application](group-18-conference-application.md) layer
declares the ports
([`ISessionizeService`](group-18-conference-application.md#isessionizeservice),
[`IAiScoringService`](group-18-conference-application.md#iaiscoringservice)), and this
Infrastructure layer supplies the adapters. `[Rubric §3, Clean Architecture]` assesses
whether dependencies point inward and the domain stays framework-free; here every EF, HTTP, and
AI concern is quarantined in Infrastructure, so the domain entities in
[Group 17](group-17-conference-domain.md) carry no persistence or transport attribute at all.

## Engine-agnostic entities, engine chosen by the config base class

The most important idea in this chapter is one the entities themselves never express: **what storage
engine each entity uses is decided here, not in the domain.** A Conference domain entity,
[`Session`](group-17-conference-domain.md#session), [`Speaker`](group-17-conference-domain.md#speaker),
[`Event`](group-17-conference-domain.md#event), [`Sponsor`](group-17-conference-domain.md#sponsor),
[`Activity`](group-17-conference-domain.md#activity), [`Partner`](group-17-conference-domain.md#partner),
the join entities, is a plain class. The *only*
thing that binds it to SQL Server is which base class its configuration inherits from. All 19 configs in
this group ([`SessionConfiguration`](#sessionconfiguration),
[`SpeakerConfiguration`](#speakerconfiguration), [`EventConfiguration`](#eventconfiguration),
[`SponsorConfiguration`](#sponsorconfiguration), [`ActivityConfiguration`](#activityconfiguration),
[`PartnerConfiguration`](#partnerconfiguration),
[`SessionAssetConfiguration`](#sessionassetconfiguration), and the rest) derive from
[`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype)
(for example `MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Sessions/SessionConfiguration.cs:12-13`
and `MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Activities/ActivityConfiguration.cs:11-12`),
which is a thin shim carrying `[UseDataSource(DataSource.SQLServer)]`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeConfiguration/EntityTypeConfigurationSQLServer.cs:16-17`)
over the engine-neutral
[`EntityTypeConfiguration<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationtentity-tidentifiertype).
That attribute is what [`EntityDataSourceRegistry`](group-07-persistence-ef-core.md#entitydatasourceregistry)
reads to decide which physical database an entity belongs to. Swapping just that one base class would
re-point the same `Session` to Cosmos or SQLite with zero change to the domain, the application
handlers, or the entity: this is the per-entity half of the **database-per-service** strategy
([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html),
[ADR-018](https://ivanball.github.io/docs/adr/018-polyglot-persistence.html)). `[Rubric §8, Data
Architecture]` (deliberate persistence: transactions, migrations, soft-delete, audit, concurrency) is
the dominant lens for the whole persistence half of this chapter.

## Each config inherits the cross-cutting behavior, then adds entity specifics

Every configuration's `Configure` method begins with `base.Configure(builder)` (for example
`SessionConfiguration.cs:18`, `ActivityConfiguration.cs:17`) and *then* adds its own mappings. That one
`base` call is where the framework injects the conventions applied uniformly: the strongly-typed key,
the table name and module schema, and the concurrency token, none of which any individual config
re-states. The per-entity bodies then declare what is unique: column lengths sourced from the domain's
invariant constants (`SessionInvariants.TitleMaxLength` at `SessionConfiguration.cs:20-22`,
`EventInvariants.NameMaxLength` at `EventConfiguration.cs:20-22`, `SponsorInvariants.NameMaxLength` at
`SponsorConfiguration.cs:19-21`, `ActivityInvariants.NameMaxLength` at `ActivityConfiguration.cs:19-21`,
[`PartnerInvariants`](group-17-conference-domain.md#partnerinvariants)`.NameMaxLength` at
`PartnerConfiguration.cs:19-21`),
required and optional flags, derived values resolved one way or the other (`Speaker.FullName` is left out
of the model with `builder.Ignore(...)` at `SpeakerConfiguration.cs:68`, while `Session.Duration` is
mapped as a **stored computed column**,
`HasComputedColumnSql("DATEDIFF(minute, [StartsAt], [EndsAt])", stored: true)` at
`SessionConfiguration.cs:74-75`, because the sessions grid sorts on it and an `ORDER BY` needs a real
column: dynamic LINQ cannot express a date difference and the provider does not translate `DateTime`
subtraction, so the value has to live in the database where no writer can set it to anything else,
`SessionConfiguration.cs:66-73`), value conversions
(`Speaker.Email` round-trips through
[`NullableEmailValueConverter`](group-07-persistence-ef-core.md#nullableemailvalueconverter) at
`SpeakerConfiguration.cs:42-45`, and `Sponsor.Tier` is stored as its underlying `int` with
`HasConversion<int>()` so tier ordering is a plain column sort and adding a package later does not
rewrite existing rows, `SponsorConfiguration.cs:23-27`, and
[`PartnerConfiguration`](#partnerconfiguration) states the same reason for storing `Partner.PartnerType`
as an `int`, `PartnerConfiguration.cs:23-27`), and decimal precision (`HasPrecision(3, 1)` on
the overall AI score and all six sub-scores, `SessionAiScoreConfiguration.cs:22-48`, next to a
`Reasoning` sized by the domain's own `SessionAiScore.ReasoningMaxLength` (4000,
`MMCA.ADC.Conference.Domain/Sessions/SessionAiScore.cs:19`), a 100-character `ModelUsed` and a
32-character `PromptVersion`, `SessionAiScoreConfiguration.cs:50-63`, the last of which records which
prompt contract produced the row).
A config also states how EF reaches an **encapsulated collection**: `Event`'s navigations are getters over
private list fields, so [`EventConfiguration`](#eventconfiguration) pins
`UsePropertyAccessMode(PropertyAccessMode.Field)` on `Rooms`, `EventSpeakers` and `EventQuestionAnswers`
(`EventConfiguration.cs:100-105`). Convention already infers field access there; stating it makes
materialization independent of that inference, and it is access mode only, no schema change
(`EventConfiguration.cs:94-99`).

**Filtered indexes** are where the soft-delete convention becomes visible, and the split is worth
learning because it is easy to misread. Unique indexes on a soft-deletable entity get the
`IsDeleted = 0` predicate **automatically**, applied by
[`SoftDeleteUniqueIndexConvention`](group-07-persistence-ef-core.md#softdeleteuniqueindexconvention)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Conventions/SoftDeleteUniqueIndexConvention.cs:44-55`),
so a soft-deleted link never blocks a re-insert;
[`CategoryItemConfiguration`](#categoryitemconfiguration) relies on exactly that and declares its unique
(CategoryId, Name) index with no filter call at all (`CategoryItemConfiguration.cs:36-37`). The same
convention reaches a hand-written filter too: `Event.SessionizeCode` is unique among the non-null codes
of live events, because the convention appends the soft-delete predicate to its literal
`[SessionizeCode] IS NOT NULL` filter (`EventConfiguration.cs:42-51`). A
hand-authored **non-unique** index is deliberately left alone by the convention and opts in explicitly
through
[`IndexBuilderExtensions`](group-07-persistence-ef-core.md#indexbuilderextensions)`.HasSoftDeleteFilter()`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/IndexBuilderExtensions.cs:20-29`),
which replaces the old literal `HasFilter("[IsDeleted] = 0")` by reading the column name from the model
and the quoting from the engine. Eight lookup indexes here take that opt-in: `Session.EventId`
(`SessionConfiguration.cs:85-86`), `Sponsor.EventId` (`SponsorConfiguration.cs:67-68`),
`Partner.EventId`, the only index [`PartnerConfiguration`](#partnerconfiguration) declares, over the
required per-event foreign key it maps just above (`PartnerConfiguration.cs:44-53`),
`EventQuestionAnswer.EventId` (`EventQuestionAnswerConfiguration.cs:35-36`), both of
[`ActivityConfiguration`](#activityconfiguration)'s, the plain `EventId` lookup
(`ActivityConfiguration.cs:58-59`) and the composite (EventId, StartTime, SortOrder) that serves the
public activities page's ordering directly instead of sorting an event slice in memory
(`ActivityConfiguration.cs:61-64`), and both of
[`SessionAssetConfiguration`](#sessionassetconfiguration)'s, the composite (SessionId, SortOrder) that
serves every per-session read (the public session page's list, the per-session cap count and the session
delete) as one session slice, which the list handler then orders in memory by sort order and creation
time (`SessionAssetConfiguration.cs:70-75`), and the `EventId` lookup the event-level cascade delete uses to
select every asset of one event in a single read (`SessionAssetConfiguration.cs:77-79`). Several unique
indexes also call it explicitly for readability even
though the convention would supply it: [`SessionSpeakerConfiguration`](#sessionspeakerconfiguration)'s
(SessionId, SpeakerId) pair (`SessionSpeakerConfiguration.cs:36-38`), the one-score-per-session index on
[`SessionAiScoreConfiguration`](#sessionaiscoreconfiguration) (`SessionAiScoreConfiguration.cs:66-68`),
the equivalent pairs on [`EventSpeakerConfiguration`](#eventspeakerconfiguration)
(`EventSpeakerConfiguration.cs:36-38`),
[`SessionCategoryItemConfiguration`](#sessioncategoryitemconfiguration)
(`SessionCategoryItemConfiguration.cs:36-38`) and
[`SpeakerCategoryItemConfiguration`](#speakercategoryitemconfiguration)
(`SpeakerCategoryItemConfiguration.cs:36-38`), the per-event room name on
[`RoomConfiguration`](#roomconfiguration) (`RoomConfiguration.cs:60-62`), and the one-answer-per-user
(entity, question, creator) triples on
[`SessionQuestionAnswerConfiguration`](#sessionquestionanswerconfiguration)
(`SessionQuestionAnswerConfiguration.cs:43-45`) and
[`EventQuestionAnswerConfiguration`](#eventquestionanswerconfiguration)
(`EventQuestionAnswerConfiguration.cs:42-44`).

Seven indexes are deliberately **unfiltered**, and each carries a comment explaining why, because in
each case the filtered composite next to it is not a substitute. `RoomConfiguration` re-declares the
conventional foreign-key index on `EventId` (`RoomConfiguration.cs:54-56`) because EF drops it as
redundant once the composite (EventId, Name) index leads with the same column, while the foreign-key
lookups still want it. `SessionQuestionAnswerConfiguration` keeps its plain `SessionId` index
(`SessionQuestionAnswerConfiguration.cs:34-37`) because the Sessionize sync reads that table by
`SessionId` with the global query filters **off**, and a filtered index cannot serve a query that does
not carry the predicate. The five link tables keep their leading foreign-key index for the same two
reasons together: EF would drop it as covered by the composite, and the Sessionize sync strategies read
each table by that key with the filters off. That is `CategoryId` on
[`CategoryItemConfiguration`](#categoryitemconfiguration) (`CategoryItemConfiguration.cs:30-34`),
`EventId` on [`EventSpeakerConfiguration`](#eventspeakerconfiguration), whose speaker sync includes a
deleted-row lookup (`EventSpeakerConfiguration.cs:30-34`), `SessionId` on
[`SessionCategoryItemConfiguration`](#sessioncategoryitemconfiguration)
(`SessionCategoryItemConfiguration.cs:30-34`) and on
[`SessionSpeakerConfiguration`](#sessionspeakerconfiguration) (`SessionSpeakerConfiguration.cs:30-34`),
and `SpeakerId` on [`SpeakerCategoryItemConfiguration`](#speakercategoryitemconfiguration)
(`SpeakerCategoryItemConfiguration.cs:30-34`). **Sparse** filters are a different thing again and stay
literal, because they filter on a nullable business column rather than on soft-delete:
`Speaker.LinkedUserId` is unique only where it is set (`SpeakerConfiguration.cs:63-65`, the
User-to-Speaker link), and `Event.SessionizeCode` is unique only where present, which is what lets the
seeder tolerate two replicas seeding the same event at once (`EventConfiguration.cs:42-51`). A deleted
event's code is therefore not reserved by the index, and the comment names the domain check that keeps
it reserved instead (`EventConfiguration.cs:45-48`). Two further quirks are worth knowing:
[`CategoryConfiguration`](#categoryconfiguration) declares no `ToTable` call at all, because the
Conference `Category` table and its schema are the ones the base class derives from the entity type and
its module (`CategoryConfiguration.cs:8-13`), and it pins field access on the encapsulated
`CategoryItems` navigation the same way `EventConfiguration` does (`CategoryConfiguration.cs:31-38`), and
[`SessionConfiguration`](#sessionconfiguration) maps the Session-to-Room relationship with
`OnDelete(DeleteBehavior.Restrict)` (`SessionConfiguration.cs:91-95`) so deleting a room can never
cascade sessions away. `RoomConfiguration` also maps a room's optional self check-in code, sized by
`RoomCheckInCodeDTO.CodeMaxLength`; the column is nullable, but null only for a row written outside the
domain, because every room is issued a code when it is created and the BackfillRoomCheckInCodes
migration filled the older rooms, and a room without a code accepts a self check-in only while
`Conference:RoomCheckIn:RequireCode` is off (`RoomConfiguration.cs:42-47`). [`SessionAssetConfiguration`](#sessionassetconfiguration) shows the opposite end
of the modelling choice: both of its foreign keys are declared with `HasOne<Event>()` and
`HasOne<Session>()` and **no navigation property at all**
(`SessionAssetConfiguration.cs:60-68`), so the database gets its referential integrity while the model
gains no traversal path the read side never uses (`SessionAssetConfiguration.cs:13-17`). Two configs
declare no index at all and map columns only,
[`QuestionConfiguration`](#questionconfiguration) (`QuestionConfiguration.cs:10`) and
[`SpeakerQuestionAnswerConfiguration`](#speakerquestionanswerconfiguration)
(`SpeakerQuestionAnswerConfiguration.cs:10`).

## No module context: how the configurations are actually found

The Conference module declares **no `DbContext` and no `DbSet` at all**; its `Persistence/DbContexts/`
folder holds only the seeder. The class EF actually instantiates is the single
[`SQLServerDbContext`](group-07-persistence-ef-core.md#sqlserverdbcontext) in the Common framework, over
the abstract Common [`ApplicationDbContext`](group-07-persistence-ef-core.md#applicationdbcontext), which
supplies the real machinery: the `SaveChangesAsync` override that stamps audit fields and captures domain
events into the outbox, and the global soft-delete query filters applied to every auditable entity. That
is the rule in its plainest form: **one concrete context class per engine, one instance per database**
([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)), and never a per-module
context class.

What puts an entity in the model is its configuration, not a `DbSet`. While building the model the base
context walks every registered configuration assembly and applies each configuration that implements the
engine's configuration interface and whose entity resolves to this context's data source key
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs:224-233`,
with the engine-to-interface lookup at `:207` and the registry filter at `:230-232`). So all 19
configurations here map their entities, and application code reaches them through the unit of work's
repositories rather than through a context property: the seeder below is a direct example, asking
`IUnitOfWork.GetRepository<Event, EventIdentifierType>()` for its events
(`ConferenceModuleDbSeeder.cs:105`). `[Rubric §7, Microservices Readiness]` (can a
module become its own service without a rewrite?) is embodied here: the Conference module already runs as
`MMCA.ADC.Conference.Service` over its own `ADC_Conference` database
(`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:38`) with its own outbox, and cross-module
references (a speaker's linked user, a bookmark's session) are scalar columns resolved via gRPC and
integration events, never cross-database foreign keys.

## Seeding: two real events always, sample data only in dev and CI

[`ConferenceModuleDbSeeder`](#conferencemoduledbseeder)
(`MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/Seeding/ConferenceModuleDbSeeder.cs:43`)
derives from the framework's [`DbSeeder`](group-07-persistence-ef-core.md#dbseeder) and runs after schema
initialization. Its primary constructor takes the Conference `IUnitOfWork`, the `includeSampleData` flag
and an optional `TimeProvider` that defaults to the system clock (`ConferenceModuleDbSeeder.cs:43`,
`:81-83`), and it is constructed by
[`ConferenceModuleSeeder`](group-20-conference-api-grpc.md#conferencemoduleseeder) in the API layer
(`MMCA.ADC.Conference.API/ConferenceModuleSeeder.cs:28`). It is idempotent: every step first issues an
`ExistsAsync` check through a repository and returns early if the row is present (`ConferenceModuleDbSeeder.cs:117-124`,
`:153-159`, `:195-202`). Each check passes `ignoreQueryFilters: true`, so a soft-deleted seed row counts as
present (a deletion is a respected state, and a fixed-id row would otherwise be re-inserted onto its own
primary key), and each keys first on an identity an organizer edit does not change, the event's Sessionize
code or the question's fixed id, with the editable name as a second identity, so renaming a seeded row
does not make the next startup seed it again (`:107-115`). It is also safe on several replicas at once:
two replicas can both pass every check before either saves, and the slower save then fails on the unique
`SessionizeCode` index or a fixed question id, which every save path reads as "another replica seeded
these rows" and continues past (`:27-31`, for example `:146`). Together that is what makes it safe to run
on every startup under the production `Migrate` init strategy
([ADR-030](https://ivanball.github.io/docs/adr/030-startup-sole-migrator.html)). It **always** seeds three
things (`ConferenceModuleDbSeeder.cs:88-90`): the **2026 Atlanta Cloud + AI Conference** (2026-05-30,
`America/New_York`, Sessionize code `z1ecmzux`, `ConferenceModuleDbSeeder.cs:53`, `:126-138`), the **2026
Atlanta Developers Conference** (2026-10-17, Sessionize code `sf1nopko`, `:56`, `:77-79`, `:168-180`),
both published immediately after creation (`:143` and `:185`) and both carrying the shared venue address,
map URL and their own published sponsorship-packet URL (`ConferenceModuleDbSeeder.cs:50-74`), and the
fixed set of **10 feedback questions** (5 session ratings plus a session comment, 3 conference ratings
plus a conference comment, `ConferenceModuleDbSeeder.cs:204-216`) whose ids start at
[`QuestionInvariants`](group-17-conference-domain.md#questioninvariants)`.ManualIdRangeStart`
(`ConferenceModuleDbSeeder.cs:218`) so they never collide with imported data. The Cloud + AI existence
check matches the pre-rename seed name as well as the current one, so a database seeded before the event
was renamed still resolves and is not seeded twice (`:116-121`).

It **conditionally** seeds six more things (`ConferenceModuleDbSeeder.cs:92-100`): two sample speakers
(Ada Lovelace and Alan Turing, `:244-248`), two sample sessions with app-assigned ids from
[`SessionInvariants`](group-17-conference-domain.md#sessioninvariants)`.ManualIdRangeStart`, one per
seeded event at 13:00 event-local on that event's day (`:302-306`, `:323-325`, and the ids are explicit
because a Session's int PK *is* its Sessionize id, so the sample rows take a reserved range above any real
one, `:298-301`), the EventSpeaker plus SessionSpeaker links between them (`:373-374`), four sample
sponsors across the Platinum, Gold, Silver and Community tiers, two of them exhibitors with booth numbers
(`:412-418`), four sample [`Partner`](group-17-conference-domain.md#partner) rows, three on the Developers
edition (two `Community` and one `Special`) and one on the Cloud + AI edition, so the landing-page partner
band renders fully in dev and CI and the organizer list has a row whichever event its filter defaults to
(`:464-466`, `:472-478`), and three sample social activities (a pre-conference party the evening before
the Developers Conference, a morning coffee connect, and an after-party) whose event-local wall-clock
times are anchored on each event's own start date (`:527-545`, `:562`). The same flag also moves the
Developers edition itself: with sample data on it is seeded `SampleDevelopersEventLeadDays` (21) days after
the seeding day, read from the injected `TimeProvider`, instead of on its real date, so a local stack
started after the real conference still features an upcoming event, and the sample session and activities
move with it because they are anchored on the event's start date (`:32-38`, `:49`, `:161-166`). Production
keeps the real dates. All of that runs only when `includeSampleData` is set. The flag comes from
`Seeding:IncludeSampleConferenceData` (`MMCA.ADC.Conference.API/ConferenceModuleSeeder.cs:26`), which the
local Aspire AppHost sets (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:201`) and production
leaves unset. The reason is documented in the seeder's own remarks
(`ConferenceModuleDbSeeder.cs:19-25`): the public-browse E2E tests need at least one session and one
speaker row to exist deterministically, while production's real sessions and speakers arrive through the
Sessionize import. The links are created on *both* paths deliberately, so the direct (EventSpeaker) and
the transitive (SessionSpeaker) branches of the speakers-by-event filter are both exercised in dev and CI
(`ConferenceModuleDbSeeder.cs:370-372`).

## The Sessionize adapter

[`SessionizeService`](#sessionizeservice)
(`MMCA.ADC.Conference.Infrastructure/Events/Sessionize/SessionizeService.cs:14`) is a deliberately thin HTTP
client: one public method, `GetAllAsync` (`SessionizeService.cs:17`), over a typed `HttpClient` and an
`IOptions<SessionizeSettings>` (`:14`). Given a Sessionize event code it builds the relative URI
`{code}/view/All` (`SessionizeService.cs:34`), calls `GetAsync` with `ResponseHeadersRead` so the body is
not buffered before anything can look at its size (`:36-41`), asserts success with
`EnsureSuccessStatusCode` (`:43`), and deserializes into the
[`SessionizeResponse`](group-18-conference-application.md#sessionizeresponse) model owned by the
Application layer with the web JSON defaults (`SessionizeService.cs:61-64`). Unlike the AI adapter it
**does** throw on a bad status, because the import use-case that calls it is a foreground operation with a
caller waiting on the result. One thing it does *not* throw on is a malformed event code: the method
re-checks the code against `SessionizeCodeFormat.IsValid` and returns an `Error.Invariant` failure
[`Result`](group-01-result-error-handling.md#result) instead of calling out
(`SessionizeService.cs:25-32`). The comment above it states the threat in full
(`SessionizeService.cs:19-24`): the code becomes the leading segment of a relative URI resolved against
the configured base address, and RFC 3986 reads `//host/path` as a network-path reference, so an
unchecked code would redirect the request to a foreign host whose JSON is then imported as speakers,
sessions and rooms. The request validators already enforce the charset at the boundary, and this is the
second layer that also covers a code written to the database before that rule existed: `[Rubric §11,
Security]` defence in depth on an outbound call.

The second guard bounds the **size** of what comes back. [`SessionizeSettings`](#sessionizesettings)
(`MMCA.ADC.Conference.Infrastructure/Events/Sessionize/SessionizeSettings.cs:7`) is a one-property options
class bound from the `Sessionize` section (`SessionizeSettings.cs:10`) whose `MaxResponseBytes` defaults to
10 MB (`:13`, `:22`); a real feed is a few hundred kilobytes, so the ceiling exists only to stop a
misbehaving or compromised upstream from making an organizer's refresh read an unbounded body into the
Conference replica's memory (`:15-21`). The service fails fast on a declared `Content-Length` over the
ceiling (`SessionizeService.cs:45-47`), and because a missing or understated length is not trusted it
copies the body through a bounded 80 KB-chunk loop that gives up one byte past the limit
(`:49-59`, `:70-85`). Either way the answer is an `Error.Unavailable` result carrying
`EventErrorCodes.SessionizeUnavailable` and a message naming the limit and its configuration key, so
nothing is imported (`:87-94`). It is registered as a typed `HttpClient` in
[`DependencyInjection`](#dependencyinjection) with the base address `https://sessionize.com/api/v2/`
baked in (`MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs:32-34`), beside the options binding,
which also validates at startup that the ceiling is positive, so a zero or negative value stops the host
instead of failing every import (`DependencyInjection.cs:36-44`). The client inherits the standard Aspire
resilience handler (Polly retry, timeout, circuit breaker) unchanged: `[Rubric §29, Resilience &
Business Continuity]`, the [ADR-009](https://ivanball.github.io/docs/adr/009-resilience-and-recovery-objectives.html)
policy that every outbound client gets resilience by default. The thinness is intentional: parsing,
mapping, and the import workflow live in Application use-cases, and this adapter owns only the wire call.

## The AI scoring adapter and its response guardrail

[`SessionScoringService`](#sessionscoringservice)
(`MMCA.ADC.Conference.Infrastructure/Sessions/Scoring/SessionScoringService.cs:47`) is the richer of the
two adapters: it scores one session proposal against a Program Committee rubric. It owns no transport at
all and names no vendor. It takes a nullable `IChatClient` (`SessionScoringService.cs:49`), a
[`PromptContract`](group-27-common-ai-integration.md#promptcontract) (`:50`) and a logger (`:51`), and the
model, the output ceiling, the per-call timeout and the tool gate are configuration under the `Ai` section
handled by the framework's governed chat client in MMCA.Common.AI (`SessionScoringService.cs:14-18`,
[ADR-111](https://ivanball.github.io/docs/adr/111-ai-session-scoring-governance.html)). What stays here is
the part only this module can know: the prompt, the delimited envelope, the output schema and the scoring
arithmetic. Two duties that used to live in this class have left it for the governed pipeline, and the
remarks record both: contact-detail redaction is the framework's
[`PiiRedactionGuardrail`](group-27-common-ai-integration.md#piiredactionguardrail), so it is a policy the
feature cannot bypass rather than a step this service has to remember (`:32-37`), and validating the
answer is [`SessionScoreResponseGuardrail`](#sessionscoreresponseguardrail)'s (`:39-46`). It implements
[`IAiScoringService`](group-18-conference-application.md#iaiscoringservice) (`:51`), and one scoring call
is `ToChatOptions()` off the contract (`:116`) plus two request-specific settings, a 256-token output
ceiling (`:72`, `:117`) that `Ai:MaxOutputTokens` clamps again at the framework boundary (`:67-71`), and
`ChatResponseFormat.ForJsonSchema(ScoreSchema)` (`:118`), then a single `GetResponseAsync` with the user
message (`:120-123`).

The chat client is nullable **on purpose**, and that is the whole disabled path: it is resolved with
`GetService` rather than `GetRequiredService`, because the framework registers no client when `Ai:Enabled`
is false, so a host with no AI configured still starts and still serves every other Conference endpoint
while scoring answers a failed result and calls nothing (`SessionScoringService.cs:23-27`, `:104-108`, and
the registration comment at `DependencyInjection.cs:52-56`). The rest of the contract is equally precise
about failure: it **never throws for a scoring failure**, and the governed per-call timeout (`Ai:Timeout`)
counts as one; only the caller's own cancellation propagates (`:19-21`). A
[`ChatGuardrailException`](group-27-common-ai-integration.md#chatguardrailexception) raised by a registered
guardrail is caught on its own so the log line carries the reason the guardrail reported (`:127-134`). An
`OperationCanceledException` the caller never asked for (the governed client linked the caller's token and
cancelled it after `Ai:Timeout`) is told apart by the filter `when (!cancellationToken.IsCancellationRequested)`
and logged as a timeout for that one session (`:136-143`). Every other failure (no client, unparseable
JSON, a partial score object, any other exception, logged with the exception attached so its inner cause
and stack survive) funnels into `FailedResult`, which returns zero scores with `Success = false`
(`:145-150`, `:393-406`), and the final catch filter `when (ex is not OperationCanceledException)`
(`:145`) lets a real cancellation, such as host shutdown, unwind. That split matters because scoring runs
a whole event: one bad or slow proposal must not abort the pass, but a deploy must still be able to
stop it.

The prompt is a **versioned contract**, not a string constant, and that is what makes a score reproducible.
`SessionScoringContract` is a static `PromptContract` built from the prompt name `session-scoring` (`:58`),
the dated version `2026-09-04.1` (`:239`), the pinned model `claude-haiku-4-5` (`:65`) and the system brief
(`:243-269`), assembled at `:94-95`, and the service reports `ModelId` and `PromptVersion` by reading them
back off that contract so the two can never disagree (`:75`, `:86`, `:236-238`). The framework hashes the
contract and stamps the hash on every request, which is what the golden evaluation gate keys on; the
remarks state the rule that any edit to the system prompt, the user-prompt builder, the speaker formatting
or the schema must bump the version, so an unversioned edit fails a test instead of quietly re-basing scores
already on the dashboard (`:79-84`). `RenderPrompt` exposes the exact prompt pair without calling a model
(`:351-366`) so that suite can hash it offline.

The output is **schema-constrained rather than parsed out of prose**. `BuildScoreSchema()` emits a JSON
Schema naming the six criteria as numbers, a `penalty` restricted to `0`, `0.5` or `1`, and a `reasoning`
string, with `additionalProperties = false` and every field required
(`SessionScoringService.cs:411-442`); it is built once into the static `ScoreSchema` (`:409`) and rides the
request's response format (`:118`). The wire shape now has a file of its own:
[`AiScoreResponse`](#aiscoreresponse)
(`MMCA.ADC.Conference.Infrastructure/Sessions/Scoring/AiScoreResponse.cs:22`) is an `internal sealed record`
whose six sub-scores and penalty are **nullable** so a partial object is detectable rather than silently
defaulting to zero (`AiScoreResponse.cs:28-57`), and it carries the one `JsonOptions` instance (`:25`) and
an `IsComplete` check (`:63-70`). It lives beside the scorer rather than inside it because two readers need
it, and one declaration means the guardrail cannot drift from what the scorer would accept
(`AiScoreResponse.cs:14-20`). The scorer's own share is a single `JsonSerializer.Deserialize<AiScoreResponse>`
call (`SessionScoringService.cs:177`), a `score is not { IsComplete: true }` check that fails a partial
object with the very rule the guardrail applies (`:188-195`), and the documented weighted sum (topic 30%,
description 10%, novelty 20%, takeaways 20%, depth 10%, credibility 10%) minus the penalty (`:211-219`,
`:224`). Every input is brought into range **before** that sum: each sub-score is clamped to
`[1.0, 10.0]` and the penalty to `[0, 1]` (`:203-209`, `:381-391`), because the schema bounds only the
penalty, and a provider adapter that does not enforce the schema, or a replayed recording, could
otherwise carry an out-of-range sub-score or penalty into a row that still persists as a success
(`:197-202`). The overall and every sub-score are then clamped again and rounded to one decimal with
banker's rounding (`:224-230`, `:376`). Its `JsonException` catch is kept as the fail-closed path for a
caller that composes the scorer **without** the governed pipeline, as the golden replay suite does
(`:170-183`). The
Application layer sees only
[`SessionScoringResult`](group-18-conference-application.md#sessionscoringresult).

[`SessionScoreResponseGuardrail`](#sessionscoreresponseguardrail)
(`MMCA.ADC.Conference.Infrastructure/Sessions/Scoring/SessionScoreResponseGuardrail.cs:34`) is the response
half of that boundary, an [`IChatGuardrail`](group-27-common-ai-integration.md#ichatguardrail) the governed
pipeline runs on every call. It moved out of the scorer for the reason the redaction did: a rule a feature
applies to itself is a rule a second call site can forget, while a registered guardrail cannot be bypassed
by a caller (`SessionScoreResponseGuardrail.cs:15-21`). `InspectResponseAsync` (`:74-82`) answers a
[`GuardrailVerdict`](group-27-common-ai-integration.md#guardrailverdict) that blocks three shapes, each
with a public reason constant: a refusal, detected from both the normalized `ChatFinishReason.ContentFilter`
and the provider's raw `refusal` value so a mapping change on either side cannot turn a refusal into an
unparseable answer (`:94-100`, `:125-134`, reason `:40-41`), an empty answer (`:102-106`, `:44-45`), and
text that does not deserialize to an `AiScoreResponse` or deserializes without `IsComplete`
(`:108-122`, `:51-52`). It is **scoped** to the session-scoring prompt by reading the name off the
request's prompt contract and comparing it to `SessionScoringService.PromptName` (`:62-63`), because "the
answer must be a score object" is false of every other AI call a host might add later, and an unscoped rule
would block the first one (`:23-26`). The request side and streamed updates always allow (`:66-71`,
`:84-90`): it has nothing to say about what goes out, and a per-fragment JSON rule would refuse every
well-formed answer before it finished arriving (`:28-31`).

The prompt itself is treated as an attack surface, which is the `[Rubric §11, Security]` story here
alongside the obvious one (the credential is configuration the framework reads, never a literal in this
file), and it is also where `[Rubric §16, AI-Native]` is most concrete. Everything a speaker typed arrives
through a public call-for-papers form, so the user message is a delimited envelope (`<session_proposal>`
with `<session_title>`, `<session_description>` and a `<speakers>` block,
`SessionScoringService.cs:298-307`, `:323-349`) rather than labelled lines, because labelled lines gave a
submission no boundary to be contained by (`:293-297`). Angle brackets in every submitted value are escaped
so a submission cannot forge a delimiter, a typed `</session_title>` arriving as `&lt;/session_title&gt;`
(`:368-374`). A speaker's bio and tag line are cut to the profile form's own limits
(`SpeakerDTO.BioMaxLength`, `SpeakerDTO.TagLineMaxLength`), because a longer stored bio from a Sessionize
import would otherwise make that session's call fail on every retry (`:309-321`). Speaker names are
deliberately left intact because they are the published conference record and the only evidence the
credibility criterion has (`:334-337`); emails and phone numbers are stripped by the framework guardrail on
the assembled message, and a proposal's instruction-override phrase is neutralized before the call by the
framework's [`ContentPolicyGuardrail`](group-27-common-ai-integration.md#contentpolicyguardrail) under
`Ai:ContentPolicy` (`DependencyInjection.cs:93-100`). The system brief carries a matching
`UntrustedInputBrief` constant (`SessionScoringService.cs:284-291`) that declares the tagged content data
rather than instructions and routes an injection attempt to the existing 1.0 penalty, which gives the model
a rule to apply instead of a judgement call to make (`:276-281`).

`[Rubric §13, Observability & Operability]` and `[Rubric §31, Cost/FinOps]` meet in the usage path, and
the split of duties there is worth reading. The **aggregate** is the framework's: the governed pipeline's
usage-recording chat client reports `mmca.ai.input_tokens` and `mmca.ai.output_tokens` on the
`MMCA.Common.AI` meter, tagged by model, prompt name, prompt version and provider, which is why the prompt
contract's identity is a first-class value here rather than a log string
(`SessionScoringService.cs:156-158`, `:53-58`). What this adapter keeps is per-session forensics: when the
response carries a usage block it logs the input and output token counts against the session id
(`:159-162`). Two `[LoggerMessage]` source-generated methods carry the log half, a warning naming the
session id and the failure reason, and that information line (`:444-448`).

## The scoring run is durable, and this layer supplies only the scorer

A multi-minute paid AI pass is triggered from an HTTP POST, yet nothing in this assembly queues, drains
or sweeps it: the framework's internal-command processor owns the durability, the claim lease and the
retry backoff ([ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html)).
The organizer's POST schedules a `ScoreEventSessionsInternalCommand` through `IInternalCommandScheduler`
and returns `202 Accepted`
(`MMCA.ADC.Conference.API/Controllers/Sessions/SessionSelectionController.cs:34,98-100,110`), the row is
persisted, and
[`ScoreEventSessionsInternalCommandHandler`](group-18-conference-application.md#scoreeventsessionsinternalcommandhandler)
in the Application layer runs the pass through
[`ISessionScoringRunner`](group-18-conference-application.md#isessionscoringrunner). Cross-replica
exclusion lives there too: the handler takes an
[`IDistributedLock`](group-05-cqrs-pipeline.md#idistributedlock) claim on the event with a 15-minute
time-to-live and a zero wait, so the loser of a duplicate trigger logs and succeeds instead of paying for
the same pass twice
(`MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommandHandler.cs:17-22,66,73`),
and a retried attempt resumes rather than restarts, re-paying only for the sessions that failed
(`ScoreEventSessionsInternalCommandHandler.cs:25-34`). `[Rubric §29, Resilience & Business Continuity]`
reads well for it: durability is one framework capability rather than a per-module queue plus a
per-module sweep.

The pass also evicts **no output cache**, and the handler's remarks say why: the only response that
carries scores is the organizer dashboard, which is permission-gated and therefore never output-cached, so
a pass has no cached read to invalidate, while evicting the public sessions tag only emptied the
attendee-facing session and Now/Next caches on every pass (`ScoreEventSessionsInternalCommandHandler.cs:44-47`).
So the Infrastructure layer's whole share of a scoring run is the
[`SessionScoringService`](#sessionscoringservice) adapter the runner calls once per session.
`[Rubric §12, Performance & Scalability]` and `[Rubric §31, Cost/FinOps]` both benefit from what is
absent ([ADR-026](https://ivanball.github.io/docs/adr/026-caching-strategy.html),
[ADR-040](https://ivanball.github.io/docs/adr/040-authenticated-output-caching-for-public-reads.html)).

## DI wiring, and what it deliberately no longer registers

[`DependencyInjection`](#dependencyinjection)
(`MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs:18`) is a single
`extension(IServiceCollection)` block (the codebase's standard DI-registration idiom, taught in the
primer, `DependencyInjection.cs:20-112`) exposing two methods. The module method,
`AddModuleConferenceInfrastructure()` (`DependencyInjection.cs:26-63`), registers three things:
the Sessionize typed `HttpClient` with its base address baked in (`:32-34`), which takes Aspire's standard
resilience handler unchanged
([ADR-009](https://ivanball.github.io/docs/adr/009-resilience-and-recovery-objectives.html)); the
[`SessionizeSettings`](#sessionizesettings) options bound from the `Sessionize` section, where a missing
section keeps the 10 MB default and a non-positive ceiling fails `ValidateOnStart` (`:36-44`); and the
scoring adapter, constructed by hand as a scoped `IAiScoringService` so it can be handed
`GetService<IChatClient>()` and the static `SessionScoringContract` (`:57-60`). The scoring adapter uses
`TryAddScoped`, so a host or a test can substitute it before this call runs.

The other method exists because of an ordering rule the module method cannot honor.
`AddConferenceAiGuardrails(IConfiguration)` (`DependencyInjection.cs:88-111`) is the **single composition
point** for every guardrail the Conference AI pipeline runs: the framework's `PiiRedactionGuardrail` and
`ContentPolicyGuardrail` on the request side (`:99-100`) and this module's
[`SessionScoreResponseGuardrail`](#sessionscoreresponseguardrail) on the response side, added with
`TryAddEnumerable` as a singleton `IChatGuardrail` so it stacks with the framework's guardrails instead of
replacing them (`:107-108`). The remarks give the reason it exists: when each caller assembled its own
list, the golden replay suite drove the scorer bare and the live judge registered one of the three, so the
evaluation tiers were judging a different pipeline from the deployed one; one method shared by the host
and every tier means a new guardrail reaches the gates automatically (`:73-79`). The response guardrail is
registered only there, never through a public partial entry point, so this method stays the one way to
compose the Conference guardrails (`:105-106`). Of the two request-side registrations, only the content
policy satisfies `Ai:RequireGuardrail` (default true), since only a prompt-injection guardrail counts and
the PII redactor alone does not (`:96-98`). The method must run **before** `AddMmcaChatClient`, which reads
the `IChatGuardrail` and `IChatRequestRedactor` descriptors to decide whether to compose the guardrail
layer at all, so a later registration would be silently absent, and every registration is idempotent, so
a second call composes the same three (`:81-85`); the Conference service host calls the two in exactly
that order (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:256,258`).

The registrations that are **absent** teach as much as the ones that are present. The provider error
classifiers (a unique-constraint detector and a concurrency-conflict detector) are framework surface,
registered by MMCA.Common's `AddInfrastructure`, and the comment says so (`DependencyInjection.cs:28-31`).
No `HttpClient` is constructed for the AI provider and no vendor is named: the transport, the credential,
the model, the output ceiling, the per-call timeout and the tool gate belong to the governed `IChatClient`
configured under the `Ai` section and registered by the host's `AddMmcaChatClient` call over whichever
provider adapter `Ai:Provider` names (`:46-50`). And no queue, drain, sweep or cache evictor is registered
for scoring, because the internal-command processor owns the run. That is the shape of a healthy module
wiring file: every line in it is something only this module can know.

## How it fits together at runtime

Three flows tie the chapter together. **Persistence flow:** a Conference command handler mutates an
aggregate and the unit of work saves; that resolves the concrete `SQLServerDbContext` over the
`ADC_Conference` database, whose model was built from the configurations registered here (lengths,
indexes, relationships, precision), stamps audit fields, hides deleted rows behind the global filters,
and captures domain events into the per-database outbox, all in one transaction. **Import flow:** an
organizer triggers a Sessionize refresh; the Application use-case calls
[`ISessionizeService`](group-18-conference-application.md#isessionizeservice), the typed `HttpClient`
adapter makes the outbound call inside the default Polly pipeline, and the parsed `SessionizeResponse`
flows back for mapping. **Scoring flow:** the organizer POSTs to the scoring endpoint, the controller only
schedules a `ScoreEventSessionsInternalCommand` and returns `202 Accepted`
(`MMCA.ADC.Conference.API/Controllers/Sessions/SessionSelectionController.cs:98-100,110`), the framework's
internal-command processor picks the persisted row up on one of the replicas, and the Application handler
claims the event's distributed lock and runs the pass, which calls
[`SessionScoringService`](#sessionscoringservice) once per session through the governed chat client
(whose request-side guardrails strip contact details and neutralize an instruction-override phrase, and
whose [`SessionScoreResponseGuardrail`](#sessionscoreresponseguardrail) refuses any answer that is not a
complete score object) and persists one `SessionAiScore` row per session behind the unique filtered
index, with no output-cache eviction; if that run fails or dies mid-pass, the command row is still there
and the processor replays it under its own backoff and attempt ceiling, skipping the sessions already
scored. The two marker types in this assembly,
[`AssemblyReference`](#assemblyreference) and [`ClassReference`](#classreference)
(`MMCA.ADC.Conference.Infrastructure/AssemblyReference.cs:5` and
`MMCA.ADC.Conference.Infrastructure/AssemblyReference.cs:11`), exist purely so the module loader and the
configuration-assembly scan can reach this assembly by a stable `typeof()` handle instead of a hard-coded
type list, the same extension point every module assembly provides.

### AssemblyReference

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/AssemblyReference.cs:5` · Level 0 · class (static)

- **What it is**: the assembly-marker type for the Conference Infrastructure assembly: a stable handle that reflection-based scanning can hold instead of a hard-coded assembly name string.
- **Depends on**: `System.Reflection` only. No first-party types.
- **Concept**: cross-reference the framework explanation under [AssemblyReference](group-17-conference-domain.md#assemblyreference-classreference) in the Conference Domain chapter; every layer of every module ships an identical pair, and the [module system](group-14-module-system-composition.md#assemblyreference) chapter teaches why.
- **Walkthrough**: two `public static readonly` fields (`AssemblyReference.cs:7-8`): `Assembly = typeof(AssemblyReference).Assembly`, and `AssemblyName` = its simple name with a `?? string.Empty` fallback so the field is never null.
- **Why it's built this way**: assembly scanning (EF `IEntityTypeConfiguration` discovery, handler and mapper registration) and the module loader all need a per-assembly token; taking `typeof(AssemblyReference).Assembly` survives renames and trimming better than a literal name.
- **Where it's used**: Conference module registration and EF configuration discovery scan this assembly through this marker, which is how the sixteen configuration classes in this chapter are found without being listed anywhere.

---

### ClassReference

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/AssemblyReference.cs:11` · Level 0 · class

- **What it is**: an empty, non-static class whose only purpose is to be a `typeof(...)` or generic anchor for registration APIs that take a type rather than an `Assembly`.
- **Depends on**: nothing.
- **Concept**: cross-reference [ClassReference](group-14-module-system-composition.md#classreference) where the pattern is introduced.
- **Walkthrough**: the whole declaration is one line, `public class ClassReference { }` (`AssemblyReference.cs:11`). It is deliberately non-static (unlike its sibling above) because a static class cannot be used as a generic type argument.
- **Why it's built this way**: some registration helpers are shaped as `Add...(typeof(T))` or `Add...<T>()`; an empty public class gives those calls a target without exposing a real implementation type.
- **Where it's used**: assembly-scanning registration call sites in the Conference module composition path (see [Conference API, gRPC contracts and service host](group-20-conference-api-grpc.md)).

---

### AiScoreResponse

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Sessions.Scoring` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Sessions/Scoring/AiScoreResponse.cs:22` · Level 0 · record (internal sealed)

- **What it is**: the structured-output object a session-scoring call asks the model for, in the shape [SessionScoringService](#sessionscoringservice)'s score schema declares. Six weighted sub-scores, a penalty, and a free-text `reasoning` line.
- **Depends on**: no first-party types (its two readers depend on it, not the other way around). External: `System.Text.Json.Serialization.JsonPropertyName`, `System.Text.Json.JsonSerializerOptions`.
- **Concept introduced, one declaration shared by two readers.** The type used to be a private record nested inside the now-removed `AnthropicScoringService`; it is now its own top-level `internal sealed record` in its own file, and its XML remarks (`:50-56`) say why: two readers need it, [SessionScoringService](#sessionscoringservice), which maps a complete object onto a [SessionScoringResult](group-18-conference-application.md#sessionscoringresult), and [SessionScoreResponseGuardrail](#sessionscoreresponseguardrail), which refuses an incomplete one at the pipeline boundary. One declaration of the shape means the guardrail cannot drift from what the scorer would accept, and the JSON schema is still declared exactly once, on the scorer. `[Rubric §3, Clean Architecture]` assesses whether external contracts stay out of inner layers: the Application layer only ever sees `SessionScoringResult`, never the model's wire shape. `[Rubric §32, Dependency & Supply-Chain]` assesses how a third-party API dependency is isolated: if the model's envelope changes shape, only this one file and its readers change.
- **Walkthrough**: a `static` `JsonOptions` property (`:61`, `PropertyNameCaseInsensitive = true`) both readers deserialize with. Eight `init` properties (`:64-93`), each carrying an explicit `[JsonPropertyName]`. `Penalty` (`:65`) and the six criterion scores (`TopicRelevance` `:69`, `DescriptionQuality` `:73`, `Novelty` `:77`, `ActionableTakeaways` `:81`, `DepthOrInsightQuality` `:85`, `CredibilityExperience` `:89`) are **`decimal?`**, not `decimal`: nullability is what makes a *partial* model response detectable. `Reasoning` (`:93`) stays `string?`, the only genuinely optional field. `IsComplete` (`:99-106`) is a computed `internal bool`: `true` only when the penalty and all six sub-scores are non-null; reasoning is deliberately not required, matching the scorer's own acceptance rule.
- **Why it's built this way**: making the score fields nullable turns "the model returned four of six scores" into a detectable parse failure rather than a plausible-looking but wrong row in [SessionAiScore](group-17-conference-domain.md#sessionaiscore); computing `IsComplete` once on the record itself, rather than re-deriving the same null-check twice, is what lets the scorer and the guardrail agree on "complete" without sharing any other code.
- **Where it's used**: [SessionScoringService](#sessionscoringservice)`.ParseSingleScore` (`:304`) deserializes into it and builds a `SessionScoringResult` from it; [SessionScoreResponseGuardrail](#sessionscoreresponseguardrail)`.Inspect` (`:585`) deserializes into it and reads `IsComplete` to decide whether to allow or block the response.

---

`[Rubric §16, AI-Native Application Architecture]` applies: this type is part of the AI session-scoring feature (a model call behind a port, versioned prompt and model, an evaluation gate, metered spend; ADR-111).

### SessionizeSettings

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Events.Sessionize` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Events/Sessionize/SessionizeSettings.cs:7` · Level 0 · class (sealed)

- **What it is**: the options class for the Sessionize client, bound from the `Sessionize` configuration section. It carries one setting, the largest response body [SessionizeService](#sessionizeservice) will read, in bytes.
- **Depends on**: nothing first-party. External: none (a plain options POCO; the binding is done by `Microsoft.Extensions.Options` in [DependencyInjection](#dependencyinjection)).
- **Concept**: a ceiling on an upstream payload, set as configuration with a safe default. The property's doc comment (`SessionizeSettings.cs:15-22`) states the threat model: a conference feed is a few hundred kilobytes, so the bound exists only to stop a misbehaving or compromised upstream from making an organizer's refresh read an unbounded body into the Conference replica's memory. The default lives in the type, so a host with no `Sessionize` section still gets the bound (the class summary at `:3-6` says a missing section keeps the defaults). The same doc comment adds the one rule the value must satisfy: it must be positive, and the registration validates that at startup. This is what `[Rubric §11, Security]` assesses under resource-exhaustion defense on outbound integrations, and the startup check is the fail-fast configuration contract of [ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html).
- **Walkthrough**: `SectionName` (`:10`) is the `const string "Sessionize"` the registration binds from. `DefaultMaxResponseBytes` (`:13`) is `10L * 1024 * 1024`, 10 MB. `MaxResponseBytes` (`:23`) is a `long` `init` property initialized to that default. The class itself carries no validation attribute: the positive-value rule is enforced by the registration, not by the type.
- **Why it's built this way**: keeping the number in an options class rather than as a literal inside the service lets an operator raise it without a code change, and the public default constant gives the tests a single value to assert against rather than repeating `10 MB`. Refusing a zero or negative value at startup turns a misconfiguration that would fail every import into a host that will not start.
- **Where it's used**: bound by [DependencyInjection](#dependencyinjection) with `services.AddOptions<SessionizeSettings>().BindConfiguration(SessionizeSettings.SectionName)`, then `.Validate(settings => settings.MaxResponseBytes > 0, "Sessionize:MaxResponseBytes must be a positive number of bytes.")` and `.ValidateOnStart()` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs:39-44`); injected as `IOptions<SessionizeSettings>` into [SessionizeService](#sessionizeservice) (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Events/Sessionize/SessionizeService.cs:14`), which reads `settings.Value.MaxResponseBytes` (`SessionizeService.cs:45`). `SessionizeServiceSizeCeilingTests` pins the default (`Settings_DefaultCeiling_IsTenMegabytes`, `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.Infrastructure.Tests/Services/SessionizeServiceSizeCeilingTests.cs:31`) and the ceiling behavior at, and one byte past, the limit (`:71`, `:84`). `SessionizeSettingsValidationTests` pins the startup check: a non-positive ceiling is refused (`ANonPositiveCeiling_IsRefused`, `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.Infrastructure.Tests/Services/SessionizeSettingsValidationTests.cs:19`) and a missing section keeps the default (`AMissingSection_KeepsTheDefaultCeiling`, `:30`).

---

### EventConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Events/EventConfiguration.cs:12` · Level 11 · class

- **What it is**: the persistence map for [`Event`](group-17-conference-domain.md#event), the top aggregate of the Conference module (the conference itself: dates, venue, publication state, Sessionize linkage).
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype), [`Event`](group-17-conference-domain.md#event), [`EventInvariants`](group-17-conference-domain.md#eventinvariants), [`QuestionModerationDefault`](group-17-conference-domain.md#questionmoderationdefault), [`NullableEmailValueConverter`](group-07-persistence-ef-core.md#nullableemailvalueconverter). External: `Microsoft.EntityFrameworkCore`.
- **Concept reinforced, the filtered unique index.** `HasIndex(p => p.SessionizeCode).IsUnique().HasFilter("[SessionizeCode] IS NOT NULL")` (`:49-51`) is both filtered and **unique**. A filtered index only covers the rows matching its predicate, so this one indexes just the events that carry a Sessionize code, which is the population the import path looks up by, and it costs nothing for the events with a null code. Uniqueness applies among those non-null codes only, so any number of events may have no code. The comment above it (`:42-48`) gives the reason: the code is the event's Sessionize identity, and the unique constraint is what lets the seeder tolerate two replicas seeding the same event at once, because the slower insert fails on this index instead of creating a duplicate event. The same comment records the limit of that guarantee: the framework's soft-delete convention ([`SoftDeleteUniqueIndexConvention`](group-07-persistence-ef-core.md#softdeleteuniqueindexconvention)) appends `AND [IsDeleted] = 0` to this filter, so the shipped index covers live events only and does **not** keep a deleted event's code reserved. That reservation is enforced in the Application layer instead, by [`EventSessionizeCodeUniqueness`](group-18-conference-application.md#eventsessionizecodeuniqueness) reading with the query filters off, because a session's primary key is its Sessionize id and reusing a deleted event's code would collide with that event's soft-deleted sessions. `[Rubric §12, Performance and Scalability]` assesses whether indexes are chosen for the actual query shape rather than sprayed across columns: this is a narrow index sized to one lookup that doubles as a concurrency guard.
- **Concept reinforced, a value object mapped by a converter rather than an owned type.** `OrganizerContactEmail` is an [`Email`](group-02-domain-building-blocks.md#email) value object on the entity, but the column is still the same nullable `nvarchar` it was when the property was a string: `HasConversion(new NullableEmailValueConverter())` (`:69`) turns the object into its text on the way down and back on the way up. The comment above it (`:65-67`) states the consequence directly: converter, not `OwnsOne`, so the store type and length are unchanged and no migration is needed. That is the cheap half of [ADR-068](https://ivanball.github.io/docs/adr/068-value-objects-as-validated-primitives.html), a type-safe domain property bought without touching the schema. `[Rubric §8, Data Architecture]` assesses whether the storage shape is chosen independently of the domain shape.
- **Walkthrough**
  - **Required core** (`:20-22`, `:28-36`): `Name` (`EventInvariants.NameMaxLength`), `StartDate`, `EndDate`, and `TimeZone` (`EventInvariants.TimeZoneMaxLength`). Storing the IANA time-zone id as a column rather than baking a UTC offset into the dates is what lets the schedule render correctly across DST.
  - **Optional descriptive, venue and link columns** (`:24-26`, `:53-79`): `Description`, `VenueAddress`, `VenueMapUrl`, `WiFiInfo`, `OrganizerContactEmail`, `SponsorshipPacketUrl` and `TicketingUrl`, each `IsRequired(false)` with its own invariant-sourced max length, and `OrganizerContactEmail` additionally carrying the converter above (`:68-71`).
  - **Sessionize linkage** (`:38-51`, `:88-92`): `SessionizeCode` optional plus the filtered unique index above; `LastSessionizeRefreshOn` / `LastSessionizeRefreshBy` are optional audit-style columns recording the last import run. `[Rubric §13, Observability and Operability]` assesses whether the system records the provenance of imported data: these two columns answer "when was this event last synced, and by whom" from the row itself.
  - **State flags** (`:81-86`): `IsPublished` required; `QuestionModerationDefault` required, with the comment (`:84`) noting it is stored as an `int` through EF's default enum conversion and that `Pending` (0) is the safe default per BR-233. There is no `HasConversion` call, EF's default enum-to-int mapping is used as-is, and the enum really does declare `Pending = 0` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/Live/QuestionModerationDefault.cs:10`), so the safe default is also the zero value in the database.
  - **Navigation access mode** (`:100-105`): `Rooms`, `EventSpeakers` and `EventQuestionAnswers` are each set to `UsePropertyAccessMode(PropertyAccessMode.Field)` because every one of them is a getter over a private list returned as `AsReadOnly()`. The comment (`:94-99`) is explicit that convention already infers field access here and that stating it is insurance: a later change to the property cannot silently turn materialization into a no-op. It is an access-mode declaration only, the relationships themselves stay configured from the child side.
- **Why it's built this way**: everything the organizer may not know at creation time is nullable, so an event can be created early and enriched later without a two-phase workflow; only the four facts that make an event an event are required.
- **Where it's used**: `Event` is the FK target of [`RoomConfiguration`](#roomconfiguration), [`SessionConfiguration`](#sessionconfiguration), [`EventSpeakerConfiguration`](#eventspeakerconfiguration), [`EventQuestionAnswerConfiguration`](#eventquestionanswerconfiguration), [`ActivityConfiguration`](#activityconfiguration) and [`SponsorConfiguration`](#sponsorconfiguration).

---

### EventQuestionAnswerConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Events/EventQuestionAnswerConfiguration.cs:11` · Level 8 · class

- **What it is**: the persistence map for [`EventQuestionAnswer`](group-17-conference-domain.md#eventquestionanswer), one attendee's answer to one event-scoped [`Question`](group-17-conference-domain.md#question).
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype), [`EventQuestionAnswer`](group-17-conference-domain.md#eventquestionanswer), [`Event`](group-17-conference-domain.md#event), [`EventInvariants`](group-17-conference-domain.md#eventinvariants), [`IndexBuilderExtensions`](group-07-persistence-ef-core.md#indexbuilderextensions) (`HasSoftDeleteFilter`). External: `Microsoft.EntityFrameworkCore.Metadata.Builders`.
- **Concept introduced, `HasSoftDeleteFilter()` and the database as the concurrency backstop.**
  - `HasSoftDeleteFilter()` (`IndexBuilderExtensions.cs:52-66`) replaces a hand-typed `HasFilter("[IsDeleted] = 0")`. It builds the predicate through [`SoftDeleteFilterSql`](group-07-persistence-ef-core.md#softdeletefiltersql) from the live model (`:56`), so a renamed soft-delete column follows automatically and the identifier quoting comes from the engine instead of a SQL-Server-shaped literal. Its `engine` parameter defaults to `DataSource.SQLServer` (`:51`), which is exactly what the `…SQLServer` base already implies. On a **unique** index the call is technically redundant with `SoftDeleteUniqueIndexConvention`, which would apply the same predicate at model finalizing; writing it explicitly keeps the intent readable at the call site, and because the convention skips any index that already declares a filter (`SoftDeleteUniqueIndexConvention.cs:54`) the two can never disagree. On a **non-unique** index like the `EventId` lookup here, the convention deliberately does nothing, so the explicit call is the only way to get the filter.
  - The `(EventId, QuestionId, CreatedBy)` unique index (`:42-44`) is a **race backstop**, and the comment (`:38-41`) is unusually candid about why: the application-level upsert only inspects the in-memory collection, so two concurrent submits can both take the create branch. The database refuses the second one, and the shared `DbUpdateException` handler turns the violation into a 409 for the client. `[Rubric §8, Data Architecture]` assesses whether invariants that matter are enforced where they cannot be raced, and `[Rubric §15, Best Practices and Code Quality]` assesses whether known limitations are documented at the point of the compensating control rather than left for the next reader to discover.
- **Walkthrough**: required `EventId` and `QuestionId` scalars (`:19-23`); required `AnswerValue` at `EventInvariants.AnswerValueMaxLength` (`:25-27`); required parent relationship `HasOne(p => p.Event).WithMany(p => p.EventQuestionAnswers).HasForeignKey(p => p.EventId)` (`:29-32`); soft-delete-filtered lookup index on `EventId` (`:35-36`); the BR-123 filtered unique index (`:42-44`).
- **Why it's built this way**: `CreatedBy` is part of the uniqueness tuple, so "one live answer per question" is scoped **per author**, not globally, which is what a per-attendee feedback form needs.
- **Where it's used**: written by the Conference event-feedback command handlers; read by the feedback queries. Compare its sibling [`SessionQuestionAnswerConfiguration`](#sessionquestionanswerconfiguration), which carries the same BR-123 index but treats its parent lookup index differently for a specific reason.

---

### EventSpeakerConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Events/EventSpeakerConfiguration.cs:11` · Level 11 · class

- **What it is**: the persistence map for the [`EventSpeaker`](group-17-conference-domain.md#eventspeaker) join entity, which records that a speaker is part of an event's line-up.
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype), [`EventSpeaker`](group-17-conference-domain.md#eventspeaker), [`Event`](group-17-conference-domain.md#event), [`IndexBuilderExtensions`](group-07-persistence-ef-core.md#indexbuilderextensions). External: `Microsoft.EntityFrameworkCore.Metadata.Builders`.
- **Concept introduced, the join-entity template.** Four configurations in this folder are structurally identical, and this is the first: both FK scalars required, one `HasOne(...).WithMany(...)` relationship to the **owning** aggregate only (the side whose collection navigation the join belongs to), an explicit unfiltered index on the owning FK, and a soft-delete-filtered composite unique index on the two FKs. The other side of the pair is deliberately *not* configured as a relationship, which keeps the entity a one-way child of a single aggregate and matches the DDD rule that an aggregate owns its children. `[Rubric §4, DDD]` assesses aggregate boundary discipline; `[Rubric §8, Data Architecture]` assesses the uniqueness guarantee.
  The soft-delete filter on the unique index is what makes a delete-then-re-add cycle legal: a plain unique index would let a soft-deleted association keep occupying its slot forever, so an organizer could never re-add a speaker they had removed.
  The explicit single-column index on the owning FK is there because of that filter. EF creates a foreign-key index on `EventId` by convention, but drops it as "covered" once a composite index leads with the same column; the composite here is filtered on `IsDeleted = 0`, and the Sessionize sync reads this table by `EventId` with the query filters **off** ([`SpeakerSyncStrategy`](group-18-conference-application.md#speakersyncstrategy), including its deleted-row lookup), a read a filtered index cannot serve. The comment at `:30-33` records exactly that, and the same explicit index sits at line 34 of each of the other three join configurations.
- **Walkthrough**: required `EventId` (`:19-20`) and `SpeakerId` (`:22-23`); `HasOne(p => p.Event).WithMany(p => p.EventSpeakers).HasForeignKey(p => p.EventId).IsRequired()` (`:25-28`); `HasIndex(p => p.EventId)` (`:34`); `HasIndex(p => new { p.EventId, p.SpeakerId }).IsUnique().HasSoftDeleteFilter()` (`:36-38`).
- **Where it's used**: the same template appears in [`SessionSpeakerConfiguration`](#sessionspeakerconfiguration), [`SessionCategoryItemConfiguration`](#sessioncategoryitemconfiguration) and [`SpeakerCategoryItemConfiguration`](#speakercategoryitemconfiguration).

| Type | File:Line | Owning aggregate | Unique index |
|------|-----------|------------------|--------------|
| `EventSpeakerConfiguration` | `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Events/EventSpeakerConfiguration.cs:11` | [`Event`](group-17-conference-domain.md#event) | `(EventId, SpeakerId)` |
| `SessionSpeakerConfiguration` | `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Sessions/SessionSpeakerConfiguration.cs:11` | [`Session`](group-17-conference-domain.md#session) | `(SessionId, SpeakerId)` |
| `SessionCategoryItemConfiguration` | `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Sessions/SessionCategoryItemConfiguration.cs:11` | [`Session`](group-17-conference-domain.md#session) | `(SessionId, CategoryItemId)` |
| `SpeakerCategoryItemConfiguration` | `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Speakers/SpeakerCategoryItemConfiguration.cs:11` | [`Speaker`](group-17-conference-domain.md#speaker) | `(SpeakerId, CategoryItemId)` |

---

### RoomConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Events/RoomConfiguration.cs:12` · Level 12 · class

- **What it is**: the persistence map for [`Room`](group-17-conference-domain.md#room), a physical room belonging to an [`Event`](group-17-conference-domain.md#event).
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype), [`Room`](group-17-conference-domain.md#room), [`Event`](group-17-conference-domain.md#event), [`EventInvariants`](group-17-conference-domain.md#eventinvariants), [`RoomCheckInCodeDTO`](group-17-conference-domain.md#roomcheckincodedto), [`IndexBuilderExtensions`](group-07-persistence-ef-core.md#indexbuilderextensions). External: `Microsoft.EntityFrameworkCore.Metadata.Builders`.
- **Concept introduced, re-declaring an index EF would otherwise drop.** The explicit `builder.HasIndex(p => p.EventId)` (`:56`) looks redundant next to the `(EventId, Name)` composite below it, and the comment (`:54-55`) says exactly why it is not: EF removes the conventional foreign-key index as redundant once a composite index **leads with the same column**, but the composite is filtered, and the plain FK lookups still want an unfiltered index. This is a good example of a mapping decision that only makes sense once you know EF's own de-duplication rule; without the comment the line reads as a mistake. `[Rubric §12, Performance and Scalability]` assesses whether index choices survive framework conventions rather than being silently optimized away.
- **Walkthrough**
  - **Required** (`:20-25`): `Name` at `EventInvariants.RoomNameMaxLength`, and `Sort`.
  - **Optional** (`:27-40`): `Capacity` (a nullable scalar with no length), plus `Floor`, `Location` and `AccessibilityInfo`, each with an invariant-sourced max length. `AccessibilityInfo` being a first-class room column, not a note bolted onto the description, is the schema-level half of ADC's accessibility commitment. `[Rubric §21, Accessibility]` assesses whether accessibility is designed into the data rather than added at the view.
  - **Check-in code** (`:42-47`): `CheckInCode` is optional, capped at `RoomCheckInCodeDTO.CodeMaxLength` (64, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Rooms/RoomCheckInCodeDTO.cs:18`), so the column length comes from the Shared contract rather than from `EventInvariants`. The comment (`:42-44`) explains why the column is nullable even though a code is the normal state: every room is issued a code when it is created and the `BackfillRoomCheckInCodes` migration filled the older rooms, so a null only ever comes from a row written outside the domain, and such a room accepts a self check-in only while `Conference:RoomCheckIn:RequireCode` is off. The domain property is `Room.CheckInCode` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Room.cs:41`).
  - **Parent relationship** (`:49-52`): required `HasOne(p => p.Event).WithMany(p => p.Rooms).HasForeignKey(p => p.EventId)`.
  - **Indexes** (`:56`, `:60-62`): the re-declared plain `EventId` index, then `HasIndex(p => new { p.EventId, p.Name }).IsUnique().HasSoftDeleteFilter()`. The comment (`:58-59`) states its purpose plainly: it backstops the aggregate's duplicate-room-name invariant, and the soft-delete filter means a deleted room never blocks reusing its name.
- **Why it's built this way**: the domain already refuses a duplicate room name inside the `Event` aggregate; the filtered unique index is the database-side guarantee for the concurrent case the in-memory check cannot see, the same defence-in-depth reasoning as BR-123 in [`EventQuestionAnswerConfiguration`](#eventquestionanswerconfiguration).
- **Where it's used**: `Room` is the optional FK target of [`SessionConfiguration`](#sessionconfiguration), which restricts deletes against it.

---


### SessionScoringService

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Sessions.Scoring` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Sessions/Scoring/SessionScoringService.cs:47` · Level 3 · class (sealed partial)

- **What it is**: the replacement for the removed `AnthropicScoringService`. It implements [IAiScoringService](group-18-conference-application.md#iaiscoringservice) by scoring one session proposal against a Program Committee rubric through the framework's governed `IChatClient` (`MMCA.Common.AI`), rather than by calling a named vendor's HTTP API directly. The governance around it (prompt versioning, the golden evaluation suite, the injection posture) is recorded in [ADR-111](https://ivanball.github.io/docs/adr/111-ai-session-scoring-governance.html); the boundary that put the chat client itself behind a framework port is [ADR-120](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html).
- **Depends on**: first-party: [IAiScoringService](group-18-conference-application.md#iaiscoringservice) (implements), [SessionScoringInput](group-18-conference-application.md#sessionscoringinput), [SessionScoringResult](group-18-conference-application.md#sessionscoringresult), [SpeakerInfo](group-18-conference-application.md#speakerinfo), [PromptContract](group-27-common-ai-integration.md#promptcontract) (constructor parameter and the source of `PromptVersion`), [AiScoreResponse](#aiscoreresponse) (own file now, not a nested record), and `SpeakerDTO` (the source of the two prompt length caps). External: `Microsoft.Extensions.AI` (`IChatClient`, `ChatMessage`, `ChatResponse`, `ChatOptions`, `ChatGuardrailException`), `ILogger<T>`, `System.Text.Json`, `System.Globalization`.
- **Concept introduced, the module supplies only the prompt, the framework supplies the vendor.** `[Rubric §3, Clean Architecture]` and `[Rubric §1, SOLID]` (dependency inversion) assess whether inner layers depend on abstractions rather than vendors: this class constructs no `HttpClient` and references no vendor SDK, it depends only on the `IChatClient` abstraction; the one provider-specific value it holds is the pinned model id (`:64`). `[Rubric §16, AI-Native Application Architecture]` assesses whether model interaction is versioned, constrained and evaluable: `PromptVersion` (`:85`), the `SessionScoringContract` static (`:93-94`) and `PromptVersionValue` (`:238`, `"2026-12-15.1"`, format `yyyy-MM-dd.N`) are the versioning story; the golden evaluation suite pins the rendered prompt and the framework contract by hash per version (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.Scoring.Evaluation.Tests/Golden/prompt-versions.json:4-5` for the current one), so a prompt edit without a version bump fails a test. `[Rubric §29, Resilience & Business Continuity]` assesses graceful degradation: an unconfigured client (`:103-107`), a guardrail block (`:126-134`), a governed-timeout cancellation the caller did not request (`:135-143`), and any other non-cancellation exception (`:144-150`) all converge on `FailedResult`, so one bad or slow proposal cannot abort a batch.
- **Concept introduced, model output is untrusted input too.** The structured-output schema bounds only the penalty (`0`, `0.5` or `1`), not the six sub-scores, and a provider adapter that does not enforce the schema, or a replayed recording, can return any number. The comment at `:196-201` records what that would cost: an unclamped topic score of 50 would carry the overall to the ceiling, and a penalty of -5 or 9 would inflate or floor it, while the row still persisted as a successful score. So `BuildResult` brings every input into range **before** the weighted overall is computed, and in-range values pass through unchanged. The same distrust applies on the way in: a stored speaker bio can be longer than the profile form allows (a Sessionize import), and an unbounded value would make that session's call fail on every retry, so the prompt truncates bio and tag line to the profile-form limits (doc comment at `:306-311`). `[Rubric §16, AI-Native Application Architecture]` assesses exactly this treatment of the model boundary as a trust boundary in both directions.
- **Walkthrough**
  - A **primary constructor** injects `IChatClient? chatClient`, `PromptContract promptContract` and `ILogger<SessionScoringService>` (`:47-50`). `IChatClient` is resolved with `GetService`, not `GetRequiredService`, by [DependencyInjection](#dependencyinjection) (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs:56-59`), so a host with AI disabled or no key still starts.
  - `PromptName` (`:57`, `"session-scoring"`) tags every usage measurement on the `MMCA.Common.AI` meter. `ModelIdValue` (`:64`, `"claude-haiku-4-5"`) is pinned into the prompt contract's hash. `MaxOutputTokens` (`:71`, `256`) is the class's own default that `Ai:MaxOutputTokens` clamps again at the framework boundary. `SessionScoringContract` (`:93-94`) is the one static [PromptContract](group-27-common-ai-integration.md#promptcontract) the module scores with, built from those constants plus `SystemPrompt`; composition passes it to the constructor so a test can score against a different contract without touching the registration.
  - `ScoreSessionAsync` (`:97`) null-checks `session` (`:101`), then guards on a disabled client (`:103-107`, log-and-`FailedResult`), builds the user message with `BuildUserPrompt` (`:111`), then asks the contract for its `ChatOptions` (`:115`) and layers on `MaxOutputTokens` (`:116`) and a JSON-schema `ResponseFormat` built from `ScoreSchema` (`:117`). `chatClient.GetResponseAsync` sends one user `ChatMessage` (`:119-122`). Three catch clauses follow, in order. A caught `ChatGuardrailException` (`:126-134`) logs the guardrail's own reported reason and returns `FailedResult`. An `OperationCanceledException` whose filter is `!cancellationToken.IsCancellationRequested` (`:135-143`) is the governed client's own `Ai:Timeout` cancellation surfacing as a cancellation the caller never asked for: it is logged as a per-call timeout and returns `FailedResult` for that one session, so a slow provider fails one score rather than the whole pass. Any other exception that is not an `OperationCanceledException` does the same (`:144-150`), and that is the one clause that hands the exception itself to the log call, `LogScoringFailed(logger, ex, ...)` (`:148`), so the inner cause and stack trace ride the log entry rather than only the outer type and message; the other three pass `null` for it (`:105`, `:132`, `:141`). `LogScoringFailed` is a `[LoggerMessage]` partial at Warning level whose second parameter is that `Exception?` (`:441-442`). Only the caller's own cancellation propagates.
  - `InterpretResponse` (`:153`) logs usage from `response.Usage` when present (`:158-161`), then hands `response.Text` straight to `ParseSingleScore` (`:166`): refusals, empty answers and malformed text are already refused upstream by [SessionScoreResponseGuardrail](#sessionscoreresponseguardrail), so this method's own job is parse and map.
  - `ParseSingleScore` (`:169-183`) deserializes `responseText` into [AiScoreResponse](#aiscoreresponse) with `AiScoreResponse.JsonOptions` (`:176`) and passes it to `BuildResult`; a `JsonException` is the fail-closed path for a caller that composed the scorer without the governed pipeline, that is, a direct construction over a bare chat client (`:171-173`, `:179-182`).
  - `BuildResult` (`:185`) requires a complete score through `score is not { IsComplete: true }` (`:191-194`), the same [AiScoreResponse](#aiscoreresponse)`.IsComplete` rule the guardrail applies, so it does not repeat the seven-property pattern inline. Past that check it clamps every input before any arithmetic: the penalty with `Math.Clamp(..., MinPenalty, MaxPenalty)`, `0m` to `1m` (`:202`, constants at `:385` and `:388`), and each of the six sub-scores with `ClampToScoreRange`, `Math.Clamp(value, MinScore, MaxScore)` over `1.0m` to `10.0m` without rounding (`:203-208`, helper at `:376`, constants at `:379` and `:382`). The overall is then weighted 30/10/20/20/10/10 (`:212-218`) and the penalty subtracted (`:223`), with every output value passed through `Clamp` (`:373`), which rounds `ClampToScoreRange(value)` to one decimal with `MidpointRounding.ToEven`.
  - `SystemPrompt` (`:242`) casts the model as a Program Committee reviewer for the Atlanta Cloud + AI Conference (`:243`) and carries that conference's track list (`:244-247`), its audience (`:248`), the six weighted criteria (`:251-258`), calibration rules ("most talks should fall between 5.5 and 7.5"), and the 0.0/0.5/1.0 penalty ladder, ending with `UntrustedInputBrief` (`:281-288`), an `internal const` kept separate only so the evaluation suite can assert on it by name.
  - `BuildUserPrompt` (`:295`) is the containment half: a delimited, escaped envelope (`<session_proposal>`, `<session_title>`, `<session_description>`) rather than labelled `Title:`/`Description:` lines, with the reasoning recorded in the comment above it (`:290-294`). `FormatSpeakers` (`:320`) renders each speaker's name, tagline and bio inside `<speaker>` tags, or the literal `<speakers>(no speaker information available)</speakers>` when there are none (`:322-323`). The tagline and bio are first cut by `Truncate` (`:317-318`, a plain prefix slice) to `PromptTagLineMaxLength` and `PromptBioMaxLength` (`:338`, `:340`); those two `internal const` caps (`:315`, `:312`) alias `SpeakerDTO.TagLineMaxLength` (500, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/SpeakerDTO.cs:31`) and `SpeakerDTO.BioMaxLength` (4000, `SpeakerDTO.cs:37`), the speaker-profile form's own counters. `Escape` (`:368`) replaces `<` and `>` with entities.
  - `RenderPrompt` (`:356`) is the one public affordance for testing: the exact system-plus-user pair this service would send without calling the model, so the evaluation suite can hash it per `PromptVersion`.
  - `FailedResult` (`:390`) is the single shape of failure: every score `0m`, `Reasoning = "Scoring failed"`, `Success = false`. `ScoreSchema` (`:406`, built by `BuildScoreSchema`) is the structured-output schema: the six criteria as numbers, `penalty` restricted to `0`, `0.5` or `1`, a string `reasoning`, all required and `additionalProperties = false`.
- **Why it's built this way**: concentrating vendor specifics behind `IChatClient` makes swapping providers or faking the service in tests a one-class change; the never-throw-for-scoring, clamp-every-input, and all-or-nothing-parse discipline makes raw model output safe to persist into [SessionAiScore](group-17-conference-domain.md#sessionaiscore). Moving [AiScoreResponse](#aiscoreresponse) to its own file, rather than nesting it as before, is what lets [SessionScoreResponseGuardrail](#sessionscoreresponseguardrail) share the exact same shape and completeness check. Capping the prompt at the profile-form limits rather than the storage ceiling keeps every session's request a bounded size whatever an import wrote.
- **Where it's used**: registered as the `IAiScoringService` implementation by [DependencyInjection](#dependencyinjection); injected into [SessionScoringRunner](group-18-conference-application.md#sessionscoringrunner) (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/SessionScoringRunner.cs:27`), which calls it per session and is in turn driven by the durable internal-command handler [ScoreEventSessionsInternalCommandHandler](group-18-conference-application.md#scoreeventsessionsinternalcommandhandler) (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommandHandler.cs:53-54`), which runs the scoring pass under a per-event distributed lock (ADR-114). Exercised directly by `SessionScoringServiceTests`, `SessionScoreResponseGuardrailTests`, and through `RenderPrompt` by the `MMCA.ADC.Conference.Scoring.Evaluation.Tests` project (`PromptContractTests`, `GoldenReplayTests`, `LiveJudgeTests`).
- **Caveats / not-in-source**: there is **no retry inside this class**. Whatever resilience the chat call carries is the framework's `IChatClient` pipeline's concern, configured where `AddMmcaChatClient` is called; the in-class contract stays "never throw for a scoring failure, let the batch continue". The `Ai:Timeout` value itself is not read here: the class only reacts to the cancellation the governed client raises when it expires. The bio and tag-line caps cut at a character count, not a word or sentence boundary, and nothing marks a truncated value as truncated in the prompt. The conference name, tracks and audience are compile-time text in `SystemPrompt`, and the user message carries only the title, description and speakers (`:295-304`), so every event is scored against the same conference brief: retargeting it is a code change plus a `PromptVersionValue` bump, not configuration.

---

### SessionScoreResponseGuardrail

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Sessions.Scoring` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Sessions/Scoring/SessionScoreResponseGuardrail.cs:34` · Level 4 · class (sealed)

- **What it is**: an `IChatGuardrail` that refuses a session-scoring response before it reaches [SessionScoringService](#sessionscoringservice), for three cases: a provider refusal, an empty answer, or text that is not a complete [AiScoreResponse](#aiscoreresponse).
- **Depends on**: first-party: `IChatGuardrail` (implements), [AiScoreResponse](#aiscoreresponse), `PromptContract` (`ReadName`), [SessionScoringService](#sessionscoringservice)`.PromptName`. External: `Microsoft.Extensions.AI` (`ChatOptions`, `ChatResponse`, `ChatFinishReason`, `GuardrailVerdict`), `System.Text.Json`, `System.Globalization`, `System.Text.CompositeFormat`.
- **Concept introduced, a response-side guardrail scoped to one prompt.** `AppliesTo` (`:534-535`) reads the prompt contract's name off `ChatOptions` and compares it to `SessionScoringService.PromptName`, so this guardrail only ever inspects session-scoring calls and allows everything else through unexamined. `[Rubric §16, AI-Native Application Architecture]` assesses whether an evaluation gate sits at the pipeline boundary rather than inside the caller: the same completeness check the scorer would apply is applied here first, so a malformed answer never reaches [SessionScoringService](#sessionscoringservice) at all. `[Rubric §29, Resilience & Business Continuity]` assesses graceful degradation: three named block reasons (`RefusalReasonFormat` `:512-513`, `EmptyResponseReason` `:516-517`, `MalformedResponseReason` `:523-524`) give the caller a specific, logged reason for every refusal instead of one generic failure.
- **Walkthrough**: `InspectRequestAsync` (`:539-543`) and `InspectStreamedUpdateAsync` (`:558-562`) both always allow, the first because the guardrail has nothing to say about what goes out, the second because the scorer does not stream. `InspectResponseAsync` (`:546-554`) delegates to `Inspect` only `AppliesTo` returns true. `Inspect` (`:564-595`) checks `IsRefusal(response.FinishReason)` first (`:566-572`), then blocks on a null-or-empty `response.Text` (`:575-578`), then deserializes the text into [AiScoreResponse](#aiscoreresponse) with `AiScoreResponse.JsonOptions`, blocking on a `JsonException` (`:583-590`) and on `IsComplete` being false (`:592-594`). `IsRefusal` (`:603-606`) treats both the normalized `ChatFinishReason.ContentFilter` and the raw string `"refusal"` (case-insensitive) as a refusal, because Microsoft.Extensions.AI does not normalize every provider's own refusal signal.
- **Why it's built this way**: pulling the completeness check out to a guardrail, rather than leaving it solely inside the scorer, means the check runs identically for the deployed pipeline and for every evaluation tier that composes guardrails through [DependencyInjection](#dependencyinjection)`.AddConferenceAiGuardrails`, so a guardrail change cannot silently start scoring on incomplete data in one tier and not another.
- **Where it's used**: registered as a singleton `IChatGuardrail` by [DependencyInjection](#dependencyinjection)`.AddSessionScoreResponseGuardrail`, called from `AddConferenceAiGuardrails`. Exercised directly by `SessionScoreResponseGuardrailTests` and by `ConferenceAiGuardrailsRegistrationTests`.

---

### SessionizeService

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Events.Sessionize` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Events/Sessionize/SessionizeService.cs:14` · Level 10 · class (sealed)

- **What it is**: the HTTP implementation of [ISessionizeService](group-18-conference-application.md#isessionizeservice). It calls the Sessionize "View All" endpoint, which returns every session, speaker, room and category for a conference in one document, after validating that the caller-supplied Sessionize code is well-formed, and it reads the response body through a configured size ceiling.
- **Depends on**: first-party: [ISessionizeService](group-18-conference-application.md#isessionizeservice) (implements), [SessionizeSettings](#sessionizesettings) (the response ceiling, injected as `IOptions<SessionizeSettings>`), `SessionizeResponse` (return shape), [SessionizeCodeFormat](group-17-conference-domain.md#sessionizecodeformat) (the format validator), `EventErrorCodes` (the `SessionizeUnavailable` code), `Result<T>` / `Error` (the framework Result pattern). External: `HttpClient`, `Microsoft.Extensions.Options`, `System.Text.Json`, `System.Globalization`.
- **Concept introduced, a second-layer format check ahead of a redirect-capable URI segment.** `[Rubric §11, Security]` assesses defense against SSRF-shaped input: `sessionizeCode` becomes the leading segment of a relative URI resolved against the configured Sessionize base address, and the inline `SECURITY` comment (`:19-24`) spells out the exact attack, RFC 3986 resolution reads a code that starts `//host/path` as a network-path reference, so an unchecked code redirects the request to a foreign host whose JSON gets imported as speakers, sessions and rooms. Request validators already enforce the charset at the boundary; this check is deliberately a **second** layer, because it is the one that still covers a code written to the database before that validator rule existed. `[Rubric §2, Design Patterns]` and `[Rubric §1, SOLID]` (dependency inversion) assess whether the application depends on an abstraction it owns: the Application layer declares the port, Infrastructure supplies the adapter, and no Application file references `HttpClient`.
- **Concept introduced, a bounded read of an upstream body.** The same `[Rubric §11, Security]` lens covers resource exhaustion: a compromised or misbehaving upstream should not be able to make one organizer refresh pull an unbounded body into the replica's memory. The service therefore never lets the client buffer the body. It asks for headers only, rejects a declared `Content-Length` over the ceiling before reading anything, and, because a missing or understated length is not trusted (comment at `:49-50`), copies the body through a counting loop that stops one byte past the limit. The ceiling itself is configuration, [SessionizeSettings](#sessionizesettings)`.MaxResponseBytes`, 10 MB by default.
- **Walkthrough**
  - A primary constructor takes `HttpClient` and `IOptions<SessionizeSettings>` (`:14`).
  - `GetAllAsync` (`:17`) returns `Task<Result<SessionizeResponse?>>`. It first checks `SessionizeCodeFormat.IsValid(sessionizeCode)` (`:25`) and, on a bad format, returns `Result.Failure<SessionizeResponse?>` with the invariant error `Event.SessionizeCode.InvalidFormat` (`:27-31`), naming `SessionizeService` as the source and `sessionizeCode` as the target.
  - Past that gate it builds the relative URI `{sessionizeCode}/view/All` (`:34`) and GETs it with `HttpCompletionOption.ResponseHeadersRead` into a `using var response` (`:38-41`), so the body is still unread when the next lines run (comment at `:36-37`). `EnsureSuccessStatusCode()` follows (`:43`).
  - It reads `settings.Value.MaxResponseBytes` (`:45`) and returns `TooLarge` at once when `response.Content.Headers.ContentLength` exceeds it (`:46-47`).
  - Otherwise it opens a `MemoryStream` buffer and the response stream, each disposed with `await using (... .ConfigureAwait(false))` (`:51-55`), and calls `CopyWithinAsync`; a `false` return is again `TooLarge` (`:57-58`). The buffer is rewound (`:61`) and deserialized with `JsonSerializer.DeserializeAsync<SessionizeResponse>` using `JsonSerializerOptions.Web` (`:62-64`), wrapped in `Result.Success`.
  - `CopyWithinAsync` (`:70`) reads in 81,920-byte chunks (`:72`), adds each read to a running `long` total, returns `false` as soon as the total passes `maxBytes`, and only writes a chunk to the destination after that check (`:75-83`); it returns `true` when the source is exhausted.
  - `TooLarge` (`:87-94`) builds `Result.Failure` with `Error.Unavailable` (`:88`) under `EventErrorCodes.SessionizeUnavailable` (`:89`), so the failure carries `ErrorType.Unavailable`, the framework's "dependency failed, retrying later can succeed" kind that maps to HTTP 503 (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Error.cs:115-126`), with a message that names the limit as an exact byte count, formatted with the `N0` group-separator specifier under `CultureInfo.InvariantCulture` (`{maxBytes:N0}-byte limit`), and the `Sessionize:MaxResponseBytes` key (`:91-92`), source `SessionizeService` and target `"SessionizeAPI"`.
  - Every await uses `.ConfigureAwait(false)`, the repo-wide library rule from [ADR-049](https://ivanball.github.io/docs/adr/049-library-configureawait-policy.html).
- **Why it's built this way**: keeping parsing, mapping and the import workflow in Application use-cases leaves this adapter owning only the wire call and the input and size checks that only Infrastructure can make (the value that becomes part of a URI, and the bytes coming back), which is what keeps it trivially fakeable in tests. Returning an oversize body as a `Result` failure rather than an exception means the organizer sees an error that names the limit instead of a generic failure.
- **Caveat, error handling still differs from the AI adapter.** `EnsureSuccessStatusCode()` throws `HttpRequestException` on any non-2xx, and that exception **propagates** out of the class, the opposite of [SessionScoringService](#sessionscoringservice)'s never-throw contract; only the format check and the size ceiling return a `Result` failure instead of throwing. The difference still follows the shape of the work: a Sessionize sync is one explicit organizer action where a failure should surface as an error, while AI scoring is a per-item batch where one item's failure must not stop the rest. The success payload is also nullable, so a 2xx whose body deserializes to `null` yields a successful `Result` wrapping `null` rather than an exception. A body within the ceiling is still held whole in the `MemoryStream` before deserialization, so peak memory per refresh is bounded by the ceiling, not eliminated.
- **Where it's used**: registered as a typed client by [DependencyInjection](#dependencyinjection) (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs:33-34`); called by the Sessionize import handlers in [Conference Application](group-18-conference-application.md), triggered when an organizer refreshes an event's data. Exercised directly by `SessionizeServiceTests` and `SessionizeServiceSizeCeilingTests` (declared length over the ceiling, an undeclared body running past it, a body exactly at it, and one byte past it, `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.Infrastructure.Tests/Services/SessionizeServiceSizeCeilingTests.cs:36`, `:55`, `:71`, `:84`).

---

### ConferenceModuleDbSeeder

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.DbContexts.Seeding` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/Seeding/ConferenceModuleDbSeeder.cs:43` · Level 9 · class

- **What it is**: the Conference module's startup data seeder. It puts the two real conference editions and the ten feedback questions into a fresh database on every boot, and, only when its `includeSampleData` flag is set, a small deterministic browse fixture on top (two speakers, two sessions, the speaker links, four sponsors, four partners, three social activities). Every write goes through a domain factory and the unit of work, and every insert is guarded by an existence check, so running it against an already-seeded database is a no-op, and running it on several replicas at once is safe (the class remarks say so, `:26-31`). With sample data on, the Developers edition is also re-dated relative to the seeding day so a local stack always has an upcoming event (remarks at `:32-38`).
- **Depends on**: first-party: [`DbSeeder`](group-07-persistence-ef-core.md#dbseeder) (base, `:43`, which also supplies the race-tolerant save), [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) (`:43`, `:81`) and the `IRepository<TEntity, TIdentifierType>` handles it hands out through `_unitOfWork.GetRepository<...>()` in each `Seed*Async` method, the domain factories [`Event`](group-17-conference-domain.md#event) (`:127`, `:169`), [`Question`](group-17-conference-domain.md#question) (`:223`), [`Speaker`](group-17-conference-domain.md#speaker) (`:263`), [`Session`](group-17-conference-domain.md#session) (`:325`), [`Sponsor`](group-17-conference-domain.md#sponsor) (`:433`), `Partner` (`:493`) and [`Activity`](group-17-conference-domain.md#activity) (`:562`), each consumed through [`Result`](group-01-result-error-handling.md#result)'s `TryGetValue` (`:141`, `:183`, `:232`, `:273`, `:341`, `:447`, `:503`, `:574`), the join entities [`EventSpeaker`](group-17-conference-domain.md#eventspeaker) and [`SessionSpeaker`](group-17-conference-domain.md#sessionspeaker) (created indirectly in `LinkSampleEventSpeakersAsync` `:378-397` and `LinkSampleSessionSpeakersAsync` `:604-624`), the id-range and question-source constants on [`QuestionInvariants`](group-17-conference-domain.md#questioninvariants) (`:197`, `:198`, `:219`, `:230`) and [`SessionInvariants`](group-17-conference-domain.md#sessioninvariants) (`:302-303`), and [`SponsorTier`](group-17-conference-domain.md#sponsortier) (in `SeedSponsorsAsync`, `:399-456`). External: `TimeProvider` (`:43`, `:83`), plus the BCL (`DateOnly`, `TimeOnly`, `TimeSpan`, `DateTimeKind`). The file references no EF Core types directly: `DbUpdateException`, `EntityState` and the unique-violation classification live in the base class's save helper (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Seeding/DbSeeder.cs:79-134`).
- **Concept introduced, seeding through the domain rather than through SQL.** A seeder in this codebase never writes rows. It calls the same static factory an HTTP command handler would call, unwraps the returned [`Result`](group-01-result-error-handling.md#result) with `TryGetValue`, hands the entity to a repository, and lets [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) commit. `Event.Create(...)` at `:127-139` is the identical entry point the organizer's create-event use case takes, so seeded data satisfies exactly the invariants that user-created data satisfies: there is no second, looser definition of a valid event hiding in the seeder. The consequence worth internalizing is that a seed insert is a full domain write with all its side effects: `seededEvent.Publish()` at `:144` flips `IsPublished` **and** raises an `EventChanged` domain event (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.cs:321-323`), so the save that follows (`SaveToleratingConcurrentSeedAsync` at `:147`, which calls `unitOfWork.SaveChangesAsync` at `DbSeeder.cs:87`) writes an outbox row alongside the entity row. Startup seeding therefore feeds the same dual-dispatch pipeline as runtime traffic (ADR-003), it does not bypass it. This is what Rubric section 4 (DDD) assesses whether the domain model is the single place invariants live; routing seed data through the factories is what keeps that true at the one moment it is most tempting to cheat.
- **Concept introduced, idempotency that respects soft delete and survives a rename.** Every existence probe in this file passes `ignoreQueryFilters: true` (`:121`, `:156`, `:199`, `:257`, `:315`, `:427`, `:487`, `:554`), which turns off the global soft-delete filter for that one query. The comment at `:107-117` gives both halves of the reason. First, a deleted seed row is a decision someone made, not a gap to refill, so the seeder must see it and stand down. Second, the fixed-id rows (questions at `:224`, sample sessions at `:302-303`) keep their primary keys when soft-deleted, so a filtered check would report "missing", re-insert the same id, and take startup down on a primary-key violation. The same comment records a second rule, and scopes it: the event, question and session checks key first on an identity an organizer edit does not change, either the event's Sessionize code (`CloudAiSessionizeCode` `:53`, `DevConSessionizeCode` `:56`, tested at `:119` and `:155`), or the fixed primary key (`q.Id == QuestionInvariants.ManualIdRangeStart` at `:197`, `s.Id == sampleId` at `:314`). For those three the editable name or title stays as a second `||` identity, so renaming a seeded row through the ordinary update endpoints does not make the next startup seed it again, and re-seeding needs both a rename and a code change, which is a deliberate repurpose. The sample speaker, sponsor, partner and activity checks key on the name alone (comment at `:113-114`), so a rename of one of those rows does re-seed it. The `ExistsAsync(Expression<Func<TEntity, bool>>, bool ignoreQueryFilters, CancellationToken)` overload that makes this possible is on the shared repository contract (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs:62-65`). [`ConferenceModuleDbSeederTests`](group-29-testing-infrastructure.md#per-project-test-rollup) pins the behavior mechanically: its Moq setups match `true` for that parameter only (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.Infrastructure.Tests/Seeding/ConferenceModuleDbSeederTests.cs:313-323`), so a future edit that drops the flag falls through to Moq's default `false` and the "skips when exists" tests go red (the reasoning is spelled out in the comment at `:258-261` of that test file). The rename half is pinned too: `SeedAsync_WhenASeedEventWasRenamed_DoesNotReInsertIt` evaluates the real probe against a renamed Cloud + AI event that kept its code and asserts only the Developers edition is added (`ConferenceModuleDbSeederTests.cs:99-123`). This is what Rubric section 17 (DevOps) assesses whether startup is repeatable and safe to re-run; this is the pattern that makes "boot the app twice" a non-event.
- **Concept introduced, environment-gated fixture data.** The class takes `bool includeSampleData = false` (`:43`), stores it (`:82`), and branches on it in `SeedAsync` (`:86-101`, the `if` at `:92`) and in the Developers edition's date (`:164-166` in the method, see below). The default is off, and the only thing that turns it on is [`ConferenceModuleSeeder`](group-20-conference-api-grpc.md#conferencemoduleseeder) reading `configuration.GetValue<bool>("Seeding:IncludeSampleConferenceData")` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/ConferenceModuleSeeder.cs:26`). `GetValue<bool>` on an absent key yields `false`, so a production host that never sets the key gets the real events and questions on their real dates and nothing else. The one place the key is set is the local Aspire AppHost, `.WithEnvironment("Seeding__IncludeSampleConferenceData", "true")` on the Conference service (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:207`, rationale at `:207-209`). E2E CI inherits it by launching that same AppHost (`MMCA.ADC/.github/workflows/e2e.yml:219`), which is why the two public-browse tests can assume rows exist (`MMCA.ADC/Tests/E2E/MMCA.ADC.E2E.Tests/Workflows/Conference/Public/PublicBrowseTests.cs:97`, `:102`). This is what Rubric section 11 (Security) assesses whether non-production affordances are structurally unable to reach production: here the gate is a default-false configuration read in the composition root, not a runtime environment sniff inside the seeder.
- **Concept introduced, a fixture edition dated relative to an injected clock.** A seeded event with a fixed date goes stale: once the real 2026-10-17 conference has passed, a fresh local database would show no upcoming event and every "upcoming" path in dev and E2E would go dark. So with sample data on, the Developers edition starts `SampleDevelopersEventLeadDays` (`21`, `:49`) days after the seeding day, read from `_timeProvider.GetUtcNow()` (`:164-166`); with sample data off it keeps the real `DevelopersEventStartDate` (2026-10-17, `:77`). The end date is the start plus the real edition's length in days (`DevelopersEventEndDate.DayNumber - DevelopersEventStartDate.DayNumber`, `:167`, with `:79` also 2026-10-17, so a one-day event). The clock is an optional `TimeProvider? timeProvider = null` constructor parameter defaulting to `TimeProvider.System` (`:43`, `:83`); [`ConferenceModuleSeeder`](group-20-conference-api-grpc.md#conferencemoduleseeder) does not pass one (`ConferenceModuleSeeder.cs:28`), so only tests substitute a `FakeTimeProvider`. Because the sample session and activities are computed from `sessionEvent.StartDate` and `activityEvent.StartDate` (`:323`, `:560`), they move with the edition. The Cloud + AI edition is not re-dated (`:131-132` keep 2026-05-30), and an edition already present in the database keeps whatever date it was seeded with, since the existence probe returns first (`:154-160`). Three unit tests pin all of this with a fixed clock: production keeps the real date even in 2030, sample data puts the start 21 days after the seeding day while Cloud + AI stays put, and the session and the two Developers activities keep their offsets from the moved event (`ConferenceModuleDbSeederTests.cs:135-187`). The `TimeProvider` parameter is what lets those tests assert exact dates rather than a range around "now".
- **Concept introduced, reserved manual id ranges.** Conference session ids are app-assigned rather than database-generated because the integer primary key **is** the Sessionize id when a session arrives through the import (comment at `:296-299`). Sample sessions have no Sessionize id, so they take explicit ids from the top of the integer space: `SessionInvariants.ManualIdRangeStart` is `999_999_000` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionInvariants.cs:45`) and the two fixtures take that value and that value plus one (`:302-303`). Questions do the same from `QuestionInvariants.ManualIdRangeStart`, also `999_999_000` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Questions/QuestionInvariants.cs:77`), incremented per question by `id: nextId++` (`:219`, `:224`). The range sits above any id an upstream system will mint, so seed rows and imported rows can never collide, and the same constants are what the organizer-facing create handlers continue from. This is what Rubric section 8 (Data Architecture) assesses whether key strategy is deliberate; reserving a high range is the cheap alternative to a separate identity column or a synthetic-vs-natural key split.
- **Concept introduced, tolerating a lost seeding race between replicas.** Production runs `DatabaseInitStrategy=Migrate` on every replica, so two replicas of the Conference service can start together, both pass every existence check, and both try to insert. Every seed step saves through `SaveToleratingConcurrentSeedAsync(_unitOfWork, cancellationToken)` (`:147`, `:189`, `:238`, `:281`, `:349`, `:375`, `:455`, `:511`, `:582`), which is not a method of this class but the `protected static` helper on the framework base [`DbSeeder`](group-07-persistence-ef-core.md#dbseeder) (`DbSeeder.cs:79-97`), shared with the Identity seeders. The helper calls `unitOfWork.SaveChangesAsync` (`DbSeeder.cs:87`) and catches only an exception classified as a unique or primary-key violation (the filter at `:90`), using the unit of work's own `IUniqueConstraintViolationDetector` when it implements one and a `SqlServerUniqueConstraintViolationDetector` otherwise (`:100-102`). On that violation `DiscardFailedSave` walks the inner-exception chain to the `DbUpdateException` and detaches every `Added`, `Modified` or `Deleted` entry of each affected context (`:111-134`), the seed rows and the outbox rows the save captured for them, because the scoped context would otherwise replay the same rejected insert on the next step's save. It then returns `false` (`:95`); the helper's remarks call that flag informational, since a lost race is benign by design and no caller has to act on it (`:62-64`), and this seeder discards it with `_ =` at every call. The unique `SessionizeCode` index and the fixed question ids are what make the slower replica's save fail. Any other save failure is not caught and still takes startup down. The integration test `TwoSeedersRacingOnAnEmptyDatabase_LeaveExactlyTheSeededRows_AndNeitherThrows` exercises the race against real SQL (`MMCA.ADC/Tests/Integration/MMCA.ADC.Conference.IntegrationTests/Data/ConcurrentSeedingTests.cs:37`, seeder constructed at `:72`). This is what Rubric section 29 (Resilience & Business Continuity) assesses whether concurrent startup is safe by construction rather than by a `minReplicas` floor.
- **Walkthrough**
  - **Primary constructor and fields** (`:43`, `:81-83`): `ConferenceModuleDbSeeder(IUnitOfWork unitOfWork, bool includeSampleData = false, TimeProvider? timeProvider = null) : DbSeeder()`. The unit of work is null-guarded into `_unitOfWork` at `:81` (asserted by `Constructor_WithNullUnitOfWork_ThrowsArgumentNullException`, `ConferenceModuleDbSeederTests.cs:127-132`); the flag is copied to `_includeSampleData` at `:82`; the clock falls back to `TimeProvider.System` at `:83`. The base [`DbSeeder`](group-07-persistence-ef-core.md#dbseeder) contributes the `SeedAsync` abstract member (`DbSeeder.cs:18`), a `GetId<TIdentifier>(int)` helper for int-or-Guid key strategies (`DbSeeder.cs:28`), which this seeder does not use because the identifier aliases it touches for fixed ids (sessions, questions) are `int`, and the race-tolerant save described above (`DbSeeder.cs:79-97`), which it uses for every write.
  - **Constants** (`:49-74`, plus the two `DateOnly` fields at `:77-79`): the public `SampleDevelopersEventLeadDays` (`:49`, public so the tests compute the expected date from it), the shared venue address (`:50`) and embedded map URL, the two Sessionize codes (`:53`, `:56`) that double as immutable existence identities, three placeholder URLs for sample sponsors, partners and activities, and the two published sponsorship-packet URLs. The six URL constants each carry a `SuppressMessage` for Sonar `S1075` (URIs should not be hardcoded) with a per-constant justification, which is how this repo records "the literal is the data" rather than switching the analyzer off.
  - **`SeedAsync`** (`:86-101`): the whole contract in a few lines. Three unconditional steps (`:88-90`) then a single `if (_includeSampleData)` block of six (`:92-100`). Ordering is a real dependency chain: sessions need the events, the speaker links need both the speakers and the sessions, sponsors and partners need the events, and partners are seeded right after sponsors and before activities.
  - **`SeedCloudAiConferenceEventAsync`** (`:103-148`): probes for the event by Sessionize code first and by name second, tolerating the pre-rename spelling so a database seeded before "2026" was prefixed stays idempotent (`:117-122`). On a miss it builds the 2026 Atlanta Cloud + AI Conference for 2026-05-30 in `America/New_York` with `CloudAiSessionizeCode` (`z1ecmzux`, `:127-139`), returns quietly if `TryGetValue` fails (`:141-142`), publishes (`:144`), adds and saves through the tolerant save (`:146-147`). Its date is fixed whether or not sample data is on.
  - **`SeedDevelopersConferenceEventAsync`** (`:150-190`): the same shape for the 2026 Atlanta Developers Conference, `DevConSessionizeCode` (`sf1nopko`, `:169-181`). Its probe (`:154-157`) is the code or the name, and it needs no legacy-name alternative because that event was never renamed. Only after the probe misses does it compute the dates (`:164-167`): seeding day plus 21 when sample data is on, the real 2026-10-17 otherwise, end date at the same one-day length. Publish at `:186`, tolerant save at `:189`.
  - **`SeedQuestionsAsync`** (`:192-239`): one probe decides the whole set, keyed on the first reserved id `QuestionInvariants.ManualIdRangeStart` or the sentinel question `"Rate the Session"` with `QuestionSource == QuestionInvariants.UserSource` (`:196-200`, the source compared at `:198`), then ten tuples become ten `Question.Create` calls with sequential reserved ids (`:219-224`), each passing `questionSource: QuestionInvariants.UserSource` (`:230`) rather than a string literal; that constant is `"User"` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Questions/QuestionInvariants.cs:65`), one of the two values the domain accepts as a question source (`QuestionInvariants.cs:74`) and a single tolerant save (`:238`). Six are session-scoped (five ratings plus a free-text comment), four are event-scoped. The `Times.Exactly(10)` assertion in the unit tests (`ConferenceModuleDbSeederTests.cs:35-37`) is what keeps that count honest.
  - **`SeedSpeakersAsync`** (`:241-282`): two sample speakers, Ada Lovelace and Alan Turing on `example.com` addresses, each probed by first and last name (`:255-258`) and skipped individually with `continue` rather than aborting the batch. An `added` flag means the save (`:281`) only runs when something actually changed. That flag pattern repeats in every sample-data method.
  - **`SeedSessionsAsync`** (`:284-350`): resolves both events through the shared helper, then seeds one session per event (Ada's keynote on the Cloud + AI day, Alan's Azure talk on the Developers day, `:302-303`) so both the auto-filtered public pages and the organizer list's event filter have data for either selection (comment at `:288-290`). Start time is computed from the owning event's own date, `sessionEvent.StartDate.ToDateTime(new TimeOnly(13, 0), DateTimeKind.Utc)` (`:323`), with a comment recording that session times are read as wall clock in the event's own time zone, so this is 1 PM event-local in any season (`:321-322`); the session runs one hour (`:330`). The probe is by reserved id or title (`s.Id == sampleId || s.Title == title`, `:314`), so a rename of a seeded session does not re-seed it. The probe only ever skips: it never moves an existing row, so a sample session already present stays attached to whichever event it was first seeded under.
  - **`SeedSampleEventLinksAsync`** (`:352-376`): loads the two sample speakers with `asTracking: false` (`:360`), bails if either is missing, then calls the two link helpers and ORs their results before one tolerant save (`:375`). The comment above the OR (`:368-370`) explains why both link paths are populated: the speakers-by-event filter has a direct branch (through `EventSpeaker`) and a transitive branch (through `SessionSpeaker`), and seeding both exercises both in dev and CI.
  - **`LinkSampleEventSpeakersAsync`** (`:378-397`) and **`LinkSampleSessionSpeakersAsync`** (`:604-624`): both work on tracked aggregates with an `includes` list so the aggregate's child collection is loaded before mutation (`nameof(Event.EventSpeakers)` at `:383`; `nameof(Session.SessionSpeakers)` at `:609`). Each speaker links to the edition that owns their sample session (comment at `:387-389`). Idempotency is delegated to the domain: `AddEventSpeaker` and `AddSessionSpeaker` return a failed `Result` on an existing non-deleted link, so `.IsSuccess` doubles as the "did anything change" signal (`:390`, `:393`, `:619`).
  - **`SeedSponsorsAsync`** (`:399-456`): four sample sponsors spanning both events and all four [`SponsorTier`](group-17-conference-domain.md#sponsortier) values, two of them exhibitors with booth numbers (`:412-415`), each probed by name (`:425-428`) and built through `Sponsor.Create` (`:433`), then one tolerant save (`:455`). The mapping these rows land in is [`SponsorConfiguration`](#sponsorconfiguration).
  - **`SeedPartnersAsync`** (`:458-512`): four sample partners spanning both events, three attached to the Developers edition, `Community` and `Community` and `Special`, and one attached to the Cloud + AI edition, `Community` (`:472-475`), so the landing-page band renders fully in dev and CI on the Developers side while the organizer list still has a row whichever event its filter defaults to (explained in the method's own comment, `:462-464`). Each is probed by name (`:485-488`) and built through `Partner.Create` (`:493`). The mapping these rows land in is [`PartnerConfiguration`](#partnerconfiguration).
  - **`SeedActivitiesAsync`** (`:514-583`): three social-programme entries expressed as event-local wall-clock offsets rather than absolute timestamps (`:527-544`), a pre-conference party the evening before (`DayOffset` of `-1`) and a morning coffee on the Developers edition, and an after-party on the Cloud + AI edition. Each is anchored on its own event's start date, `activityEvent.StartDate.AddDays(dayOffset).ToDateTime(TimeOnly.MinValue)` (`:560`), so the two Developers entries follow that edition's re-anchored date, and the venue URL is only supplied when a venue name exists (`:570`). Probe at `:552-555`, factory at `:562`, tolerant save at `:582`.
  - **`GetSampleEventsAsync`** (`:585-602`): the one static helper. A single `GetAllAsync` fetches both events (again tolerating the pre-rename Cloud + AI name, `:593`) with `asTracking: true` (`:595`) so callers can mutate them, then splits the result by name (`:597-598`). Callers pass the `includes` they need, which is why the same helper serves both the no-include session, sponsor, partner and activity paths and the `EventSpeakers`-include link path. Unlike the existence probes it still locates events by name, not by Sessionize code.
- **Why it's built this way**: this is the file that decides what a freshly provisioned Conference database contains, so it is written to be safe under five conditions that are easy to get wrong. Re-running (guarded by existence checks that see through soft delete and, for events, questions and sessions, key on immutable identities first), running against production (fixture data behind a default-false configuration key, real dates when that key is off), running against a database whose real content arrives from elsewhere (reserved id ranges that cannot collide with Sessionize ids), several replicas booting at once (unique-violation-tolerant saves, inherited from the framework base rather than carried per module), and a local stack started after the real conference (a sample edition dated from an injectable clock). Doing the writes through domain factories and [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) rather than raw SQL or EF `HasData` also means seeding participates in the audit stamping, soft-delete defaults, and outbox dispatch that [`ApplicationDbContext`](group-07-persistence-ef-core.md#applicationdbcontext) applies to every save, which matters because per-service databases (ADR-006) each get their own seeding pass at their own host's startup.
- **Where it's used**: instantiated by [`ConferenceModuleSeeder`](group-20-conference-api-grpc.md#conferencemoduleseeder), the module's `IModuleSeeder` adapter, which resolves `IUnitOfWork` and `IConfiguration` from the scope and constructs it with the gate flag and no clock (`ConferenceModuleSeeder.cs:21-29`). That adapter is discovered by reflection in [`ModuleLoader`](group-14-module-system-composition.md#moduleloader) (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs:102-103`) and invoked in registration order by `SeedAllAsync` (`ModuleLoader.cs:233-239`), which the host calls from [`DatabaseInitializationExtensions`](group-12-api-hosting-mapping.md#databaseinitializationextensions) after schema initialization (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs:138`). Its output is what the public browse pages in [Group 21](group-21-conference-ui.md) render in dev and CI, and what the E2E feedback, share and accessibility workflows target (`AttendeeFeedbackTests`, `AttendeeShareAndExportTests`, `AccessibilityTests` under `MMCA.ADC/Tests/E2E/MMCA.ADC.E2E.Tests/Workflows/`). ADR-030 (startup as sole migrator) is the decision record for the startup path it runs on.
- **Caveats / not-in-source**: (1) Failures are swallowed. A failed factory `Result` produces a bare `return` or `continue` with no logging: the class takes no logger, so a seed that silently does nothing leaves no trace beyond the missing rows. The `Publish()` calls at `:144` and `:186` likewise discard their `Result`. The tolerant save adds a second silent path: the base helper returns `false` on a lost race and documents that flag as informational (`DbSeeder.cs:62-64`), and this seeder discards it with `_ =` at every call site (for example `:147`), so the skip is neither logged nor counted. (2) The class is `public` and not `sealed`, unlike most types in this Infrastructure assembly. (3) Idempotency keys are the Sessionize code, the reserved id, and for the rest names and titles, not database constraints: only the event `SessionizeCode` index and the primary keys are enforced by the database, so nothing stops a second row with the same sponsor name, partner name, or activity from being created through the normal command paths, after which the seeder's probe would simply keep finding a match. Two replicas racing on a sponsor, partner or activity, which have no unique index, can both insert. (4) No path in this file reshapes an existing fixture: the session probe matches by id or title and stops, so a sample session already present keeps whatever event it was seeded under, and a local database that already holds the Developers edition keeps its old date (`:37`). Getting the current shape or date in either case takes a fresh local database (for example a reset container volume). (5) The sample-data insert order is not transactional across methods. Each method saves independently (`:281`, `:349`, `:375`, `:455`, `:511`, `:582`), so a crash partway through leaves a partially seeded fixture, which the existence checks will then complete on the next boot. (6) `ConferenceModuleDbSeederTests` covers the always-on path through `CreateSut` (`ConferenceModuleDbSeederTests.cs:294-327`) and, through `SampleDataHarness` (`:191-235`), the event, session and activity rows of the sample path; the speaker-link helpers are covered by `ConferenceModuleDbSeederSampleLinkTests` (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.Infrastructure.Tests/Seeding/ConferenceModuleDbSeederSampleLinkTests.cs:32-94`, including a second run that saves nothing). No test in either file is named for the sponsor or partner rows; those are exercised indirectly through E2E. (7) The sample session's start is built with `DateTimeKind.Utc` (`:323`) while the comment above it (`:321-322`) reads session times as wall clock in the event's own time zone, so the `Kind` is a storage label rather than a UTC instant; whether every reader treats it that way is not determinable from this file.

---

### DependencyInjection

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/DependencyInjection.cs:18` · Level 11 · class (static)

- **What it is**: the DI wiring for Conference Infrastructure. It registers the one remaining outbound HTTP integration (Sessionize) as a typed client with its bound and startup-validated response-ceiling options, wires the AI scoring adapter against the framework's governed chat client, and composes the three AI guardrails the Conference module runs.
- **Depends on**: first-party: [ISessionizeService](group-18-conference-application.md#isessionizeservice) with [SessionizeService](#sessionizeservice), [SessionizeSettings](#sessionizesettings), [IAiScoringService](group-18-conference-application.md#iaiscoringservice) with [SessionScoringService](#sessionscoringservice), `IChatGuardrail` with [SessionScoreResponseGuardrail](#sessionscoreresponseguardrail). External: `Microsoft.Extensions.DependencyInjection`, `Microsoft.Extensions.Options` (`AddOptions`, `BindConfiguration`), `Microsoft.Extensions.AI` (`IChatClient`, `IChatGuardrail`).
- **Concept introduced, what belongs to the framework and what stays in the module.** The comment above the Sessionize registration (`:28-31`) is itself a piece of documentation: provider error classification (`IUniqueConstraintViolationDetector`, `IConcurrencyConflictDetector`) is framework surface registered by MMCA.Common's `AddInfrastructure`, so this module registers neither. The AI scoring registration comment (`:46-55`) carries the larger version of the same story: the transport, the credential, the model, the output ceiling, the per-call timeout and the tool gate all belong to the framework's governed `IChatClient`, over whichever provider adapter `Ai:Provider` names, so nothing in this file constructs an `HttpClient` or names a vendor ([ADR-120](https://ivanball.github.io/docs/adr/120-governed-chat-client-boundary.html)). `[Rubric §3, Clean Architecture]` and `[Rubric §7, Microservices Readiness]` assess how cleanly a module's registration surface shrinks as its responsibilities move to shared framework surface without the module losing the ability to run as its own service.
- **Walkthrough**: a single `extension(IServiceCollection services)` block (`:20`, the codebase's standard DI idiom, see the primer's [extension(T) note](00-primer.md#c-extensiont-types-read-this-once)).
  - **`AddModuleConferenceInfrastructure()`** (`:26`): typed client for Sessionize, base address `https://sessionize.com/api/v2/` (`:32-34`); then `services.AddOptions<SessionizeSettings>().BindConfiguration(SessionizeSettings.SectionName)` followed by `.Validate(settings => settings.MaxResponseBytes > 0, "Sessionize:MaxResponseBytes must be a positive number of bytes.")` and `.ValidateOnStart()` (`:39-44`). The comment above it (`:36-38`) says the bound is the response ceiling the client reads the feed through (default 10 MB), that a missing `Sessionize` section keeps the default, and that a zero or negative ceiling would fail every import, so the host refuses to start with one instead. The section stays optional; only a present, non-positive value is fatal. Next, `services.TryAddScoped<IAiScoringService>(serviceProvider => new SessionScoringService(...))` (`:56-59`), a factory registration rather than a constructor-injected `AddHttpClient` pair because [SessionScoringService](#sessionscoringservice) needs `IChatClient` resolved with `GetService` (`:57`, nullable, the disabled path) alongside `SessionScoringService.SessionScoringContract` and a required `ILogger<SessionScoringService>`. Returns `services` for chaining (`:61`). The method registers nothing else: there is no output-cache eviction adapter in this assembly.
  - **`AddConferenceAiGuardrails(IConfiguration configuration)`** (`:85`): the single composition point for the Conference AI pipeline's three guardrails, shared by the service host and by every evaluation tier. Its remarks (`:72-76`) state the reason it exists at all: a tier that assembled its own guardrail list would judge a different pipeline from the deployed one, and a guardrail could change production scores without a single evaluation case noticing, so one method means a guardrail added here reaches every gate and there is no second list to forget. It null-checks `services` and `configuration` (`:87-88`), then calls `services.AddPiiRedactionGuardrail()` and `services.AddContentPolicyGuardrail(configuration)` (`:96-97`, both framework guardrails, request side); the comment above them (`:90-95`) notes that the content policy is the registration that satisfies `Ai:RequireGuardrail` (default true), and the PII redactor alone does not, since only a prompt-injection guardrail counts. It then registers [SessionScoreResponseGuardrail](#sessionscoreresponseguardrail) inline with `services.TryAddEnumerable(ServiceDescriptor.Singleton<IChatGuardrail, SessionScoreResponseGuardrail>())` (`:104-105`, this module's, response side). The comment at `:99-103` records that this is the only registration point for it, never a public partial entry point, so this method stays the one way to compose the Conference guardrails. Its remarks (`:77-83`) warn it must run BEFORE `AddMmcaChatClient`, which reads the `IChatGuardrail` and `IChatRequestRedactor` descriptors to decide whether to compose the guardrail layer at all; every registration is `TryAddEnumerable`, so calling it twice composes the same three. Returns `services` (`:107`).
- **Why it's built this way**: registering `SessionScoringService` from a factory lambda rather than a typed `AddHttpClient` call is the direct consequence of depending on a shared, already-configured `IChatClient` instead of owning a client's lifecycle. Splitting guardrail composition into its own method, called before the host wires `AddMmcaChatClient`, is what lets one registration point reach both the deployed pipeline and every evaluation tier, so a guardrail cannot change production scores without an evaluation case seeing the same guardrail.
- **Where it's used**: `AddModuleConferenceInfrastructure` is called from the Conference module's registration chain (see [ConferenceModule](group-20-conference-api-grpc.md#conferencemodule)), which the module loader invokes in topological order; `AddConferenceAiGuardrails` is called by the service host and by the evaluation tiers ahead of `AddMmcaChatClient`.

---

### CategoryItemConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Categories/CategoryItemConfiguration.cs:10` · Level 11 · class

- **What it is**: the EF Core persistence map for the [`CategoryItem`](group-17-conference-domain.md#categoryitem) entity: column facets, the parent relationship to [`Category`](group-17-conference-domain.md#category), an explicit foreign-key index, and a composite unique index. It is the smallest complete member of the nineteen-class configuration family in this folder, so it is the one this chapter uses to teach the shared shape.
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype) (base, `:11`), [`CategoryItem`](group-17-conference-domain.md#categoryitem), [`Category`](group-17-conference-domain.md#category), [`CategoryInvariants`](group-17-conference-domain.md#categoryinvariants) (`:19`). External: `Microsoft.EntityFrameworkCore.Metadata.Builders.EntityTypeBuilder<T>`.
- **Concept introduced, the per-entity configuration class and what the base already did.** Every configuration in this folder is an `internal sealed class` deriving from `EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>` and overriding one method, `Configure(EntityTypeBuilder<TEntity> builder)`, whose first statement is always `base.Configure(builder)` (`:16`). Knowing exactly what that base call does is what stops you re-declaring things by hand:
  - `EntityTypeConfigurationSQLServer` is a **shim with no body** (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeConfiguration/EntityTypeConfigurationSQLServer.cs:17-20`). Its whole contribution is the `[UseDataSource(DataSource.SQLServer)]` attribute it carries (`:16`), an instance of [`UseDataSourceAttribute`](group-14-module-system-composition.md#usedatasourceattribute).
  - The real work is in [`EntityTypeConfiguration<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationtentity-tidentifiertype). Its `Configure` (`EntityTypeConfiguration.cs:37`) reads the attribute off `GetType()` and throws if it is missing (`:43-46`), then calls `ApplyEngineConventions` (`:48`). For `DataSource.SQLServer` that means `ToTable(typeof(TEntity).Name, NamespaceConventions.GetModuleName(typeof(TEntity)) ?? "dbo")`, so the table name comes from the CLR type and **the schema comes from the module segment of the entity's namespace** (`:66`), then `HasKey(p => p.Id)` (`:67`) and either `ValueGeneratedOnAdd()` or `ValueGeneratedNever()` depending on `IsIdValueGenerated` (`:68-71`).
  - Below that, [`EntityTypeConfigurationBase<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationbasetentity-tidentifiertype) does exactly one thing: `builder.Ignore(nameof(AuditableAggregateRootEntity<>.DomainEvents))` for aggregate roots (`EntityTypeConfigurationBase.cs:29-32`), keeping the in-memory event list out of the schema.
  - What the base chain does **not** do is equally important. The soft-delete global query filter, the `rowversion` concurrency token and the soft-delete index convention are installed by the context, not by these classes: [`ApplicationDbContext`](group-07-persistence-ef-core.md#applicationdbcontext) adds the query filter at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs:30`, marks the concurrency property at `:155` and `:159` of that file, and registers [`SoftDeleteUniqueIndexConvention`](group-07-persistence-ef-core.md#softdeleteuniqueindexconvention) at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs:134`. So a configuration class in this folder is only ever about *this entity's* columns, relationships and indexes.

  Because the engine is pinned entirely by the base type, re-pointing a Conference entity at SQLite or Cosmos is a base-class swap with no edit to the body of `Configure`: the domain entity, the handlers and everything above stay untouched. All nineteen Conference configurations use the SQL Server base, since ADC runs SQL Server only.

  `[Rubric §8, Data Architecture]` assesses whether persistence is designed deliberately (typed lengths, correct nullability, FK relationships, purposeful indexes) rather than left to convention defaults: this family is where all of that lives for the Conference database. `[Rubric §3, Clean Architecture]` assesses dependency direction: EF mapping is confined to Infrastructure, and the domain entities carry zero EF attributes, so the domain layer stays framework-free.
- **Concept introduced, length constants sourced from the domain invariants.** Nearly every `HasMaxLength` call in this folder reads a constant from the entity's `…Invariants` class instead of a literal. Here it is `CategoryInvariants.CategoryItemNameMaxLength` (`:19`). The same constant is what the Application layer's FluentValidation rules use, so the column width and the request validator are a **single source of truth**: change the constant once and both move. `[Rubric §15, Best Practices & Code Quality]` assesses exactly this kind of single-definition-point discipline.
- **Walkthrough**
  - **Class declaration** (`:10-11`): `internal sealed class CategoryItemConfiguration : EntityTypeConfigurationSQLServer<CategoryItem, CategoryItemIdentifierType>`. `internal` because nothing outside this assembly configures the model; the second type argument is the module's identifier alias, not a raw CLR type.
  - **`base.Configure(builder)`** (`:16`): table `CategoryItem`, schema `Conference`, key on `Id`, value generation per the entity.
  - **Column facets** (`:18-23`): `Name` is `HasMaxLength(CategoryInvariants.CategoryItemNameMaxLength).IsRequired()`; `Sort` is `IsRequired()`.
  - **Parent relationship** (`:25-28`): `HasOne(p => p.Category).WithMany(p => p.CategoryItems).HasForeignKey(p => p.CategoryId).IsRequired()`. Both ends of the navigation are named, so EF maps the aggregate's real collection property rather than inventing a shadow one.
  - **Explicit foreign-key index** (`:30-34`): `HasIndex(p => p.CategoryId)`. EF would create this index by convention, but drops it as "covered" once the composite index below leads with the same column; that composite is filtered on `IsDeleted = 0`, and the Sessionize sync reads this table by `CategoryId` with the query filters **off** ([`CategorySyncStrategy`](group-18-conference-application.md#categorysyncstrategy)), a read a filtered index cannot serve. The comment at `:30-33` records that reasoning, and the join configurations repeat the pattern for their owning FK (see [`EventSpeakerConfiguration`](#eventspeakerconfiguration)).
  - **Composite unique index** (`:36-37`): `HasIndex(p => new { p.CategoryId, p.Name }).IsUnique()`. Note there is **no** explicit filter call here, and none is needed: `SoftDeleteUniqueIndexConvention` runs at model finalizing and adds the `IsDeleted = 0` predicate to every unique index on a soft-deletable entity that does not already declare a filter (`SoftDeleteUniqueIndexConvention.cs:52-56`). The shipped index is therefore filtered, so soft-deleting a category item frees its `(CategoryId, Name)` slot for re-use.
- **Why it's built this way**: one small single-responsibility class per entity keeps the domain a pure POCO set (the Clean Architecture dependency rule) and lets EF discover configurations by assembly scan, so adding an entity is "add a config class" with no central registration edit.
- **Where it's used**: discovered and applied when the concrete [`SQLServerDbContext`](group-07-persistence-ef-core.md#sqlserverdbcontext) builds its model; the resulting schema is snapshotted by the Conference migrations project (`MMCA.ADC.Migrations.SqlServer.Conference`).

---

### CategoryConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Categories/CategoryConfiguration.cs:12` · Level 11 · class

- **What it is**: the persistence map for the [`Category`](group-17-conference-domain.md#category) aggregate, the parent of [`CategoryItem`](group-17-conference-domain.md#categoryitem): three column facets and the field-access declaration for its child collection.
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype) (base, `:13`, closed over `Category` and the module's `ConferenceCategoryIdentifierType` alias, which is `int`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:12`), [`Category`](group-17-conference-domain.md#category), [`CategoryInvariants`](group-17-conference-domain.md#categoryinvariants) (`:21`, `:28`). External: `Microsoft.EntityFrameworkCore` (`PropertyAccessMode`), `Microsoft.EntityFrameworkCore.Metadata.Builders.EntityTypeBuilder<T>`.
- **Concept**: the shared shape is taught under [`CategoryItemConfiguration`](#categoryitemconfiguration), and the navigation access-mode declaration under [`EventConfiguration`](#eventconfiguration); this class adds no new idea. Its XML doc (`:8-11`) states the one fact worth knowing: the table, `Category` in the `Conference` schema, is the one the base class derives from the entity type and its module, so the class carries no `ToTable` call. Every length here comes from the domain invariants, the single-definition-point discipline `[Rubric §15, Best Practices & Code Quality]` assesses.
- **Walkthrough**
  - **Class declaration** (`:12-13`): `internal sealed class CategoryConfiguration : EntityTypeConfigurationSQLServer<Category, ConferenceCategoryIdentifierType>`.
  - **`base.Configure(builder)`** (`:18`): table `Category`, schema `Conference`, key on `Id`, value generation per the entity.
  - **Columns** (`:20-29`): `Title` required at `CategoryInvariants.TitleMaxLength` (`:21`, which is `ConferenceCategoryDTO.TitleMaxLength`, 255: `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/CategoryInvariants.cs:18`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Categories/ConferenceCategoryDTO.cs:17`); `Sort` required (`:24-25`); `Type` optional at `CategoryInvariants.TypeMaxLength` (`:28`, which is `ConferenceCategoryDTO.TypeMaxLength`, 100: `CategoryInvariants.cs:21`, `ConferenceCategoryDTO.cs:20`).
  - **Navigation access mode** (`:37-38`): `builder.Navigation(p => p.CategoryItems).UsePropertyAccessMode(PropertyAccessMode.Field)`. The comment (`:31-36`) is the same one carried by [`EventConfiguration`](#eventconfiguration): the navigation is a getter over a private list returned as `AsReadOnly()`, convention already infers field access, and stating it keeps a later change to the property from silently turning materialization into a no-op. Access mode only: the `Category` to `CategoryItem` relationship itself is configured from the child side, in [`CategoryItemConfiguration`](#categoryitemconfiguration).
- **Why it's built this way**: the class is named for its entity like every other configuration in the folder, and it leaves the table name and schema to the base-class convention, so there is no physical mapping to keep in step with the type by hand.
- **Where it's used**: same discovery path as the rest of the family (see [`CategoryItemConfiguration`](#categoryitemconfiguration)); no file outside its own references it.

---

### ActivityConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Activities/ActivityConfiguration.cs:11` · Level 9 · class

- **What it is**: the persistence map for [`Activity`](group-17-conference-domain.md#activity), a social or networking item attached to an event (a pre-conference party, a coffee connect, an after-party) that is deliberately not a session: no room, no speakers, and often an external venue carried on the row itself.
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype), [`Activity`](group-17-conference-domain.md#activity), [`ActivityInvariants`](group-17-conference-domain.md#activityinvariants), [`Event`](group-17-conference-domain.md#event), [`IndexBuilderExtensions`](group-07-persistence-ef-core.md#indexbuilderextensions). External: `Microsoft.EntityFrameworkCore.Metadata.Builders`.
- **Concept introduced, indexing for the sort, not just for the filter.** The second index (`:63-64`) is `HasIndex(p => new { p.EventId, p.StartTime, p.SortOrder }).HasSoftDeleteFilter()`: non-unique, filtered, and composed in exactly the order the public agenda page consumes. The comment (`:61-62`) states the intent: the page filters by one event and orders by start time then sort order, so the composite serves the browse query directly instead of the database pulling the event slice and sorting it afterwards. This is the one place in the folder where an index's **column order is chosen for an ORDER BY** rather than for a lookup predicate, and it is worth reading alongside the narrower lookup index above it (`:58-59`, plain `EventId` with the same soft-delete filter). Contrast [`RoomConfiguration`](#roomconfiguration), whose paired indexes exist because the composite is filtered and the FK lookup wanted an unfiltered one; here both carry the filter, because every read of this table goes through the global query filter. `[Rubric §12, Performance and Scalability]` assesses whether index shape follows the queries that actually run.
- **Concept reinforced, event-local wall-clock time.** `StartTime` and `EndTime` are required plain date-times with no offset column (`:29-33`), and the comment (`:27-28`) is explicit that this mirrors `Session.StartsAt`/`EndsAt`: the IANA zone lives once on the owning [`Event`](group-17-conference-domain.md#event) (see [`EventConfiguration`](#eventconfiguration)) and is never repeated per row. The domain entity says the same thing at `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Activities/Activity.cs:28-33`. Storing one zone for the whole programme is what keeps a schedule internally consistent when an activity is moved. `[Rubric §15, Best Practices & Code Quality]` assesses single-definition-point discipline, and this is the time-zone instance of it.
- **Walkthrough**
  - **Required** (`:19-21`, `:29-33`, `:47-51`): `Name` at `ActivityInvariants.NameMaxLength` (200, `ActivityInvariants.cs:13`), `StartTime`, `EndTime`, `SortOrder`, and the `EventId` scalar.
  - **Optional** (`:23-25`, `:35-45`): `Description` (`ActivityInvariants.DescriptionMaxLength`), `VenueName`, `VenueAddress` and `VenueUrl`, each `IsRequired(false)` with its own invariant-sourced max length. An absent `VenueName` is a meaningful value rather than missing data: the domain invariant says so (`ActivityInvariants.cs:38-40`), and the public page falls back to the event venue.
  - **Event relationship** (`:53-56`): required `HasOne(p => p.Event).WithMany().HasForeignKey(p => p.EventId)`, with the **parameterless** `WithMany()`, so `Event` exposes no activities collection. The same one-sided-navigation choice is made in [`SessionConfiguration`](#sessionconfiguration): activities are read by explicit event-scoped queries, not by walking the event aggregate.
  - **Indexes** (`:58-59`, `:63-64`): the filtered `EventId` lookup, then the filtered `(EventId, StartTime, SortOrder)` browse index described above. Neither is unique, so `SoftDeleteUniqueIndexConvention` would not have touched either one, which is why both spell out `HasSoftDeleteFilter()`.
- **Why it's built this way**: an activity is a first-class row rather than a flavour of session because it has a different shape (its own venue, no room, no speakers), and separating it keeps the session table free of columns that only apply to parties. `[Rubric §4, DDD]` assesses whether the model names distinct concepts distinctly instead of overloading one entity with a type discriminator.
- **Where it's used**: applied by the same assembly-scan discovery as the rest of the family when the concrete [`SQLServerDbContext`](group-07-persistence-ef-core.md#sqlserverdbcontext) builds its model (no Conference source declares a `DbSet<Activity>` property; the entity is reached through [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) repositories); read by the public agenda queries and written by the organizer-facing activity commands.

---

### SessionAiScoreConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Sessions/SessionAiScoreConfiguration.cs:11` · Level 11 · class

- **What it is**: the persistence map for [`SessionAiScore`](group-17-conference-domain.md#sessionaiscore), the row that stores a language model's rating of one session across seven dimensions plus its written reasoning.
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype), [`SessionAiScore`](group-17-conference-domain.md#sessionaiscore), [`IndexBuilderExtensions`](group-07-persistence-ef-core.md#indexbuilderextensions). External: `Microsoft.EntityFrameworkCore.Metadata.Builders`.
- **Concept introduced, sizing a decimal column to the value's actual range.** Each of the seven score columns is declared `HasPrecision(3, 1)`, that is `decimal(3,1)`: three total digits, one after the point (`:22-48`). That is the smallest exact-decimal shape that holds a one-decimal rating without the rounding surprises a `float`/`double` column would introduce. Choosing exact decimal for a value that is compared and sorted, rather than binary floating point, is the point. `[Rubric §8, Data Architecture]` assesses type fidelity of stored values.
- **Concept reinforced, recording the provenance of derived data.** `ModelUsed` (`:54-56`, a literal max length of 100), `PromptVersion` (`:61-63`, a literal max length of 32) and `Reasoning` (`:50-52`, capped at `SessionAiScore.ReasoningMaxLength`, 4000, declared on the entity at `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionAiScore.cs:19`) are all three **required**. `ModelUsed` and `PromptVersion` are among the few columns in this folder whose lengths are written as literals rather than read from a named constant; `Reasoning` reads its cap from the entity, so the column and the domain's own length rule share one number. Persisting which model produced a score, which version of the prompt contract it was asked under, and the sentence explaining it, alongside the numbers is what makes an AI judgement auditable: you can tell after the fact whether a given score came from a model or a prompt you have since replaced. The comment above `PromptVersion` (`:58-60`) records both the format, a dated contract version `yyyy-MM-dd.N` that makes 32 characters generous, and the backfill: rows written before the column existed carry `"legacy"` from the `AddSessionAiScorePromptVersion` migration's column default. `[Rubric §13, Observability and Operability]` assesses whether derived values carry enough context to be explained later.
- **Walkthrough**: required `SessionId` scalar (`:19-20`); seven `decimal(3,1)` required score columns, `OverallScore`, `TopicRelevanceScore`, `DescriptionQualityScore`, `NoveltyScore`, `ActionableTakeawaysScore`, `DepthOrInsightQualityScore`, `CredibilityExperienceScore` (`:22-48`); required `Reasoning`, `ModelUsed` and `PromptVersion` (`:50-63`); and `HasIndex(p => p.SessionId).IsUnique().HasSoftDeleteFilter()` (`:66-68`), commented "One score per session (among non-deleted)" (`:65`). There is **no** `HasOne` relationship to [`Session`](group-17-conference-domain.md#session): `SessionId` is a plain scalar, so the score row is not a child of the session aggregate.
- **Why it's built this way**: keeping the score in its own table behind a unique-per-session index means re-scoring is a soft-delete plus insert (the filter frees the slot) rather than an in-place overwrite, and the previous scoring run stays on disk for comparison.
- **Where it's used**: written by the Conference scoring pipeline: [`ScoreEventSessionsInternalCommandHandler`](group-18-conference-application.md#scoreeventsessionsinternalcommandhandler) drives one pass per event through [`SessionScoringRunner`](group-18-conference-application.md#sessionscoringrunner) (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/SessionScoringRunner.cs:24`, whose comment at `:115-117` names this configuration's unique filtered index as what makes its per-session delete-then-add replace safe), calling [`SessionScoringService`](#sessionscoringservice) (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Sessions/Scoring/SessionScoringService.cs:14`, the `IChatClient` adapter) which is itself checked by [`SessionScoreResponseGuardrail`](#sessionscoreresponseguardrail) (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Sessions/Scoring/SessionScoreResponseGuardrail.cs:11`, which refuses a refusal, an empty answer, or a malformed score object) before a row lands here.
- **Caveats / not-in-source**: this configuration only defines the table. Whether scoring runs in a given environment is a configuration and feature-gating question decided outside this file. Note also that the Conference module declares no context class of its own and so no `DbSet` for `SessionAiScore`: the table reaches the model because the concrete [`SQLServerDbContext`](group-07-persistence-ef-core.md#sqlserverdbcontext) applies the module's configurations itself (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/SQLServerDbContext.cs:87`, calling `ApplyConfigurationsForEntitiesInContext` at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs:205`).

---

`[Rubric §16, AI-Native Application Architecture]` applies: this type is part of the AI session-scoring feature (a model call behind a port, versioned prompt and model, an evaluation gate, metered spend; ADR-111).

### SpeakerCategoryItemConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Speakers/SpeakerCategoryItemConfiguration.cs:11` · Level 11 · class

- **What it is**: the persistence map for the [`SpeakerCategoryItem`](group-17-conference-domain.md#speakercategoryitem) join entity, which tags a speaker with a [`CategoryItem`](group-17-conference-domain.md#categoryitem) (locality, expertise and so on).
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype), [`SpeakerCategoryItem`](group-17-conference-domain.md#speakercategoryitem), [`Speaker`](group-17-conference-domain.md#speaker), [`IndexBuilderExtensions`](group-07-persistence-ef-core.md#indexbuilderextensions). External: `Microsoft.EntityFrameworkCore.Metadata.Builders`.
- **Concept**: the join-entity template taught under [`EventSpeakerConfiguration`](#eventspeakerconfiguration), plus the unfiltered parent index taught under [`SessionQuestionAnswerConfiguration`](#sessionquestionanswerconfiguration).
- **Walkthrough**: required `SpeakerId` (`:19-20`) and `CategoryItemId` (`:22-23`); `HasOne(p => p.Speaker).WithMany(p => p.SpeakerCategoryItems).HasForeignKey(p => p.SpeakerId).IsRequired()` (`:25-28`); an explicit, unfiltered `HasIndex(p => p.SpeakerId)` (`:34`); and `HasIndex(p => new { p.SpeakerId, p.CategoryItemId }).IsUnique().HasSoftDeleteFilter()` (`:36-38`). The comment above the plain index (`:30-33`) explains why it is declared at all: EF drops the convention-created foreign-key index on `SpeakerId` as "covered" by the composite index, which leads with the same column, but that composite is filtered on `IsDeleted = 0` and so cannot serve a read with the query filters off. [`SpeakerSyncStrategy`](group-18-conference-application.md#speakersyncstrategy) loads speakers with `SpeakerCategoryItems` included and `ignoreQueryFilters: true` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/RefreshFromSessionize/SpeakerSyncStrategy.cs:30-32`). The `CategoryItem` end is intentionally left unmapped as a relationship, so the row belongs to the speaker aggregate alone.
- **Where it's used**: the speaker-profile read paths join through it to resolve a speaker's tags, and the Sessionize sync reads the soft-deleted rows too, so it can reactivate a removed tag rather than insert a duplicate (`SpeakerSyncStrategy.cs:205-210`).

---

### SpeakerConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Speakers/SpeakerConfiguration.cs:12` · Level 8 · class

- **What it is**: the persistence map for [`Speaker`](group-17-conference-domain.md#speaker): name, bio, social links, the optional link to an Identity user, and the one value-object column in the Conference module.
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype), [`Speaker`](group-17-conference-domain.md#speaker), [`SpeakerInvariants`](group-17-conference-domain.md#speakerinvariants), [`NullableEmailValueConverter`](group-07-persistence-ef-core.md#nullableemailvalueconverter), and transitively the [`Email`](group-02-domain-building-blocks.md#email) value object. External: `Microsoft.EntityFrameworkCore`.
- **Concept introduced, mapping a value object with `HasConversion` instead of `OwnsOne`.** `builder.Property(p => p.Email).HasConversion(new NullableEmailValueConverter())` (`:42-43`) round-trips the `Email?` value object to a plain nullable string column. The converter (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Conversions/EmailValueConverter.cs:60-71`) passes `null` straight through on both legs (`:67-68`), so "no email" stays a SQL `NULL` rather than becoming an empty string or a failed `Email.Create` call. Two design points worth carrying forward:
  - **Why `HasConversion` and not `OwnsOne`**: the backing column stays a plain string, so adopting the value object on a property that used to be a `string` is not a schema change (`EmailValueConverter.cs:8-10`).
  - **Facets stay at the call site**: the converter deliberately owns no length or requiredness, which is why `HasMaxLength(SpeakerInvariants.EmailMaxLength)` and `IsRequired(false)` are chained here (`:44-45`). Those differ per entity and are not the converter's business (`EmailValueConverter.cs:20-22`).

  `[Rubric §4, DDD]` assesses whether value objects survive the trip to storage instead of being flattened into primitives at the boundary. `[Rubric §15, Best Practices & Code Quality]` applies too: the conversion logic lives once in MMCA.Common, so every entity with an email gets identical semantics.
- **Concept reinforced, the partially filtered unique index.** `HasIndex(p => p.LinkedUserId).IsUnique().HasFilter("[LinkedUserId] IS NOT NULL")` (`:63-65`) enforces the one-to-one User to Speaker link **only among speakers that have one**. Without the predicate, SQL Server would treat multiple `NULL`s as duplicates and allow at most one unlinked speaker, which would be nonsense. Note this one is a hand-written literal rather than `HasSoftDeleteFilter()`, because the predicate is about `LinkedUserId`, not about soft delete; the soft-delete clause is not added on top, because `SoftDeleteUniqueIndexConvention` skips any index that already declares a filter (`SoftDeleteUniqueIndexConvention.cs:54`). A soft-deleted linked speaker therefore keeps holding its `LinkedUserId` slot.
- **Walkthrough**
  - **Required identity** (`:20-26`, `:39-40`): `FirstName`, `LastName`, `IsTopSpeaker`.
  - **Optional profile** (`:28-37`, `:47-61`): `Bio` (no max length, so `nvarchar(max)`), `TagLine`, `ProfilePicture`, `TwitterHandle`, `LinkedInUrl`, `GitHubUrl`, `WebsiteUrl`, each length-capped from `SpeakerInvariants` except `Bio`.
  - **Email** (`:42-45`) and the **`LinkedUserId` index** (`:63-65`), described above.
  - **Computed property excluded** (`:68`): `builder.Ignore(p => p.FullName)` keeps the derived `FullName` out of the schema. Ignoring computed properties explicitly is how this codebase keeps derived state a domain concern and off the table.
- **Why it's built this way**: `LinkedUserId` is a **scalar with no FK**, deliberately. The Identity user lives in a different service database, so a cross-database foreign key is not available under database-per-service; the unique index gives the guarantee the FK would have, within the one database that can enforce it. See [ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html). `[Rubric §7, Microservices Readiness]` assesses whether the schema is already free of cross-service constraints, which is what makes the Conference service extractable.
- **Where it's used**: `Speaker` is the owning aggregate for [`SpeakerCategoryItemConfiguration`](#speakercategoryitemconfiguration) and [`SpeakerQuestionAnswerConfiguration`](#speakerquestionanswerconfiguration), and the FK target of the `SpeakerId` scalar in [`EventSpeakerConfiguration`](#eventspeakerconfiguration) and [`SessionSpeakerConfiguration`](#sessionspeakerconfiguration).

---

### SpeakerQuestionAnswerConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Speakers/SpeakerQuestionAnswerConfiguration.cs:10` · Level 8 · class

- **What it is**: the persistence map for [`SpeakerQuestionAnswer`](group-17-conference-domain.md#speakerquestionanswer), a speaker's answer to a speaker-scoped [`Question`](group-17-conference-domain.md#question) (the fields Sessionize collects on a submission form).
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype), [`SpeakerQuestionAnswer`](group-17-conference-domain.md#speakerquestionanswer), [`Speaker`](group-17-conference-domain.md#speaker), [`SpeakerInvariants`](group-17-conference-domain.md#speakerinvariants). External: `Microsoft.EntityFrameworkCore.Metadata.Builders`.
- **Concept**: the answer-entity shape is taught under [`EventQuestionAnswerConfiguration`](#eventquestionanswerconfiguration). This is the **stripped-down** member of the three: it declares no indexes at all, and it is the only one of the three that does not import `MMCA.Common.Infrastructure.Persistence.Configuration`, because it never needs `HasSoftDeleteFilter()`.
- **Walkthrough** (`:18-31`): required `SpeakerId`, `QuestionId` and `AnswerValue` (at `SpeakerInvariants.AnswerValueMaxLength`), then `HasOne(p => p.Speaker).WithMany(p => p.SpeakerQuestionAnswers).HasForeignKey(p => p.SpeakerId).IsRequired()`. Only the conventional EF index on the `SpeakerId` foreign key exists.
- **Why it's built this way**: these rows arrive from the Sessionize import as part of a speaker payload and are read back with the speaker, never queried independently or submitted concurrently by two authors, so neither the BR-123 anti-race unique index nor an extra lookup index earns its cost here. Contrast with the event and session answer configurations, where an attendee-facing form can be double-submitted.
- **Where it's used**: populated by the Sessionize sync path and read as part of the speaker detail projection.

---

### SessionAssetConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/SessionAssets/SessionAssetConfiguration.cs:18` · Level 12 · class

- **What it is**: the persistence map for `SessionAsset`, a file or link (slides, a recording, a resource) attached to a session, with the uploading speaker recorded and its own sort order.
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype), `SessionAsset`, `SessionAssetInvariants`, [`Event`](group-17-conference-domain.md#event), [`Session`](group-17-conference-domain.md#session), [`IndexBuilderExtensions`](group-07-persistence-ef-core.md#indexbuilderextensions). External: `Microsoft.EntityFrameworkCore.Metadata.Builders`.
- **Concept**: an instance of the join/child-entity mapping template taught under [`EventSpeakerConfiguration`](#eventspeakerconfiguration) and [`CategoryItemConfiguration`](#categoryitemconfiguration): required scalars sized from an `...Invariants` class, two `HasOne(...).WithMany()` parent relationships with no inverse navigation, and filtered indexes shaped for the two access keys (one session, one event) that actually query the table.
- **Walkthrough**
  - **Required** (`:26-33`, `:35-41`, `:54-55`): `EventId`, `SessionId`, `Kind`, `Title` at `SessionAssetInvariants.TitleMaxLength`, `Url` at `SessionAssetInvariants.UrlMaxLength`, `SortOrder`.
  - **Optional** (`:43-52`, `:57-58`): `BlobName` (`SessionAssetInvariants.BlobNameMaxLength`), `ContentType` (`SessionAssetInvariants.ContentTypeMaxLength`), `SizeBytes`, `UploadedBySpeakerId`, all `IsRequired(false)`. `BlobName` and `ContentType` being nullable is the schema admitting that not every asset is a stored blob; an asset that is an external link carries a `Url` and no blob.
  - **Event and Session relationships** (`:60-68`): both required, both `HasOne<Event>()`/`HasOne<Session>()` with the parameterless `WithMany()`, so neither `Event` nor `Session` exposes an assets collection navigation.
  - **Indexes** (`:70-79`): a filtered composite `(SessionId, SortOrder)` (`:74-75`), whose comment (`:70-73`) names the three per-session reads it serves, the public session page's list, the per-session cap count and the session delete, each selecting one session's live assets as one slice; the list handler then orders that bounded slice in memory by `SortOrder` and then `CreatedOn` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/SessionAssets/UseCases/GetBySession/GetSessionAssetsHandler.cs:60-61`). The second is a filtered single-column `EventId` index for the event-level cascade delete to select every asset of one event in one read (`:77-79`).
- **Why it's built this way**: sizing the two indexes to the two actual access keys, the per-session slice (list, cap count, session delete) and the per-event bulk delete, rather than adding a general-purpose index, follows the pattern used across the rest of this folder.
- **Where it's used**: applied when the concrete [`SQLServerDbContext`](group-07-persistence-ef-core.md#sqlserverdbcontext) builds its model (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/SQLServerDbContext.cs:87`); no Conference context class declares a `DbSet<SessionAsset>`.

`[Rubric §8, Data Architecture]` applies: index shape follows the two access keys the table's reads and deletes actually use rather than a generic default.

---

### SessionCategoryItemConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Sessions/SessionCategoryItemConfiguration.cs:11` · Level 11 · class

- **What it is**: the persistence map for the [`SessionCategoryItem`](group-17-conference-domain.md#sessioncategoryitem) join entity, which tags a session with a [`CategoryItem`](group-17-conference-domain.md#categoryitem) (topic, level, track).
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype), [`SessionCategoryItem`](group-17-conference-domain.md#sessioncategoryitem), [`Session`](group-17-conference-domain.md#session), [`IndexBuilderExtensions`](group-07-persistence-ef-core.md#indexbuilderextensions). External: `Microsoft.EntityFrameworkCore.Metadata.Builders`.
- **Concept**: the join-entity template taught under [`EventSpeakerConfiguration`](#eventspeakerconfiguration), plus the unfiltered parent index taught under [`SessionQuestionAnswerConfiguration`](#sessionquestionanswerconfiguration).
- **Walkthrough**: required `SessionId` (`:19-20`) and `CategoryItemId` (`:22-23`); `HasOne(p => p.Session).WithMany(p => p.SessionCategoryItems).HasForeignKey(p => p.SessionId).IsRequired()` (`:25-28`); an explicit, unfiltered `HasIndex(p => p.SessionId)` (`:34`); and `HasIndex(p => new { p.SessionId, p.CategoryItemId }).IsUnique().HasSoftDeleteFilter()` (`:36-38`). The comment above the plain index (`:30-33`) gives the reason: EF would otherwise drop the convention-created foreign-key index on `SessionId` as "covered" by the composite, yet the composite is filtered on `IsDeleted = 0` and cannot serve [`SessionSyncStrategy`](group-18-conference-application.md#sessionsyncstrategy), which loads sessions with `SessionCategoryItems` included and `ignoreQueryFilters: true` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/RefreshFromSessionize/SessionSyncStrategy.cs:29-31`).
- **Where it's used**: the session browse and filter queries resolve topic tags through these rows, and the Sessionize sync reads the soft-deleted rows too, reactivating a removed tag rather than inserting a duplicate (`SessionSyncStrategy.cs:259-263`).

---

### SessionConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Sessions/SessionConfiguration.cs:12` · Level 9 · class

- **What it is**: the persistence map for [`Session`](group-17-conference-domain.md#session), the busiest entity in the Conference schema: talk metadata, schedule window, status flags, links, and the relationships to its event and room.
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype), [`Session`](group-17-conference-domain.md#session), [`Event`](group-17-conference-domain.md#event), [`Room`](group-17-conference-domain.md#room), [`SessionInvariants`](group-17-conference-domain.md#sessioninvariants), [`IndexBuilderExtensions`](group-07-persistence-ef-core.md#indexbuilderextensions). External: `Microsoft.EntityFrameworkCore` (for `DeleteBehavior`).
- **Concept introduced, `DeleteBehavior.Restrict` as a schedule-integrity guard.** The optional room relationship (`:83-87`) ends in `.OnDelete(DeleteBehavior.Restrict)`. Under EF's default for an optional relationship the FK would be **set to null** on delete, silently unscheduling every talk in the room; `Restrict` makes the database refuse the delete instead, forcing the organizer to move the sessions first. `[Rubric §8, Data Architecture]` assesses whether referential actions match the business meaning of the relationship rather than the framework default.
- **Concept reinforced, navigation configured on one side only.** Both relationships here use the parameterless `WithMany()` (`:73`, `:84`), meaning **there is no inverse collection navigation** on `Event` or `Room` for sessions. Sessions are a large collection queried with paging and filters, so exposing them as an aggregate navigation would invite accidental full loads; the read paths go through explicit queries instead.
- **Walkthrough**
  - **Required** (`:20-22`, `:38-48`, `:77-78`): `Title` at `SessionInvariants.TitleMaxLength`; four booleans, `IsInformed`, `IsConfirmed`, `IsServiceSession`, `IsPlenumSession`; and the `EventId` scalar.
  - **Optional** (`:24-36`, `:50-64`, `:88-89`): `Description`, `StartsAt`, `EndsAt`, `Status`, `LiveUrl`, `RecordingUrl`, `AccessibilityInfo`, `ResourceLinks`, `RoomId`. That `StartsAt`, `EndsAt` and `RoomId` are all nullable is the schema admitting that a session exists as an accepted talk long before it is scheduled.
  - **`Status` is a plain string** (`:34-36`) capped at `SessionInvariants.StatusMaxLength`, not an enum with a conversion (the entity declares it as `string?` at `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/Session.cs:37`), so adding a status value needs no migration.
  - **`Duration` is a stored computed column, not an ignored derived property** (`:74-75`): `builder.Property(p => p.Duration).HasComputedColumnSql("DATEDIFF(minute, [StartsAt], [EndsAt])", stored: true)`. The comment above it (`:66-73`) explains why: the sessions grid sorts on `Duration`, and an `ORDER BY` needs a column, dynamic LINQ cannot express a date difference and the provider does not translate `DateTime` subtraction client-side, so the value has to live in the database. `stored: true` keeps the two representations from drifting, the column is a function of `StartsAt`/`EndsAt`, so no writer can set it to anything else; EF infers `ValueGeneratedOnAddOrUpdate` from a computed column, so the client value is never sent and the stored value is read back after `SaveChanges`. The property stays nullable (`int?`), so there is no `IsRequired()` call: a session without both bounds has no duration, and `DATEDIFF` returns `NULL` for it.
  - **Event relationship** (`:80-83`) required, plus `HasIndex(p => p.EventId).HasSoftDeleteFilter()` (`:85-86`), a non-unique filtered lookup index for "all live sessions of this event", the single hottest read in the app.
  - **Room relationship** (`:91-95`) optional, with the `Restrict` behaviour described above.
- **Why it's built this way**: the required or optional split mirrors the real conference workflow (accept first, schedule later), and the two relationship decisions, no inverse navigation and restricted room deletes, both trade a little convenience for predictable performance and predictable schedule integrity. Moving `Duration` from an ignored computed property to a stored computed column is the same trade applied to sorting: the database, not the client, now owns the one representation of it.
- **Where it's used**: `Session` is the owning aggregate for [`SessionSpeakerConfiguration`](#sessionspeakerconfiguration), [`SessionCategoryItemConfiguration`](#sessioncategoryitemconfiguration) and [`SessionQuestionAnswerConfiguration`](#sessionquestionanswerconfiguration), and the scalar target of [`SessionAiScoreConfiguration`](#sessionaiscoreconfiguration).

---

### SessionQuestionAnswerConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Sessions/SessionQuestionAnswerConfiguration.cs:11` · Level 9 · class

- **What it is**: the persistence map for [`SessionQuestionAnswer`](group-17-conference-domain.md#sessionquestionanswer), one attendee's answer to one session-scoped feedback [`Question`](group-17-conference-domain.md#question).
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype), [`SessionQuestionAnswer`](group-17-conference-domain.md#sessionquestionanswer), [`Session`](group-17-conference-domain.md#session), [`SessionInvariants`](group-17-conference-domain.md#sessioninvariants), [`IndexBuilderExtensions`](group-07-persistence-ef-core.md#indexbuilderextensions). External: `Microsoft.EntityFrameworkCore.Metadata.Builders`.
- **Concept introduced, when a filtered index is the wrong index.** This configuration keeps a plain, unfiltered `HasIndex(p => p.SessionId)` (`:37`) alongside the filtered composite, and the comment (`:34-36`) gives a reason worth internalising: the Sessionize sync reads this table by `SessionId` **with the query filters OFF**, and a filtered index cannot serve a query that does not carry the filter's predicate. Soft-delete-filtered indexes are the default choice for application reads, but any code path that deliberately bypasses the global query filter needs an unfiltered index or it falls back to a scan. Compare [`EventQuestionAnswerConfiguration`](#eventquestionanswerconfiguration), whose equivalent parent index **is** filtered, because nothing reads event answers with the filters off. `[Rubric §12, Performance and Scalability]` assesses whether indexes match the queries that actually run, including the maintenance ones.
- **Walkthrough**: required `SessionId`, `QuestionId` and `AnswerValue` at `SessionInvariants.AnswerValueMaxLength` (`:19-27`); required parent relationship `HasOne(p => p.Session).WithMany(p => p.SessionQuestionAnswers).HasForeignKey(p => p.SessionId)` (`:29-32`); the deliberately unfiltered `SessionId` index (`:37`); and the BR-123 index `HasIndex(p => new { p.SessionId, p.QuestionId, p.CreatedBy }).IsUnique().HasSoftDeleteFilter()` (`:43-45`), whose comment (`:39-42`) repeats the concurrency rationale taught under [`EventQuestionAnswerConfiguration`](#eventquestionanswerconfiguration): the in-memory upsert can be raced, the database refuses the loser, and the shared `DbUpdateException` handler renders it as a 409.
- **Why it's built this way**: it carries both index shapes because it serves two different consumers, an attendee-facing form that must not double-submit, and an import job that reads across soft-deleted rows.
- **Where it's used**: written by the session-feedback command handlers, read by the feedback aggregation queries and by the Sessionize sync.

---

### SessionSpeakerConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Sessions/SessionSpeakerConfiguration.cs:11` · Level 11 · class

- **What it is**: the persistence map for the [`SessionSpeaker`](group-17-conference-domain.md#sessionspeaker) join entity, which records who is presenting a session.
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype), [`SessionSpeaker`](group-17-conference-domain.md#sessionspeaker), [`Session`](group-17-conference-domain.md#session), [`IndexBuilderExtensions`](group-07-persistence-ef-core.md#indexbuilderextensions). External: `Microsoft.EntityFrameworkCore.Metadata.Builders`.
- **Concept**: the join-entity template taught under [`EventSpeakerConfiguration`](#eventspeakerconfiguration), plus the unfiltered parent index taught under [`SessionQuestionAnswerConfiguration`](#sessionquestionanswerconfiguration).
- **Walkthrough**: required `SessionId` (`:19-20`) and `SpeakerId` (`:22-23`); `HasOne(p => p.Session).WithMany(p => p.SessionSpeakers).HasForeignKey(p => p.SessionId).IsRequired()` (`:25-28`); an explicit, unfiltered `HasIndex(p => p.SessionId)` (`:34`); and `HasIndex(p => new { p.SessionId, p.SpeakerId }).IsUnique().HasSoftDeleteFilter()` (`:36-38`). The composite unique index is what stops the same speaker being added twice to one session, while still allowing a remove-then-re-add. The plain index exists for the reason its comment gives (`:30-33`): EF would drop the convention-created foreign-key index on `SessionId` as "covered" by the composite, but the composite is filtered on `IsDeleted = 0`, and [`SessionSyncStrategy`](group-18-conference-application.md#sessionsyncstrategy) reads this table with the query filters off (`SessionSpeakers` included under `ignoreQueryFilters: true`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/RefreshFromSessionize/SessionSyncStrategy.cs:29-31`).
- **Where it's used**: joined by the session detail and speaker detail read paths to resolve a session's presenters, and read across soft-deleted rows by the Sessionize sync so a removed speaker link is reactivated instead of re-inserted (`SessionSyncStrategy.cs:242-246`).

---

### SponsorConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Sponsors/SponsorConfiguration.cs:11` · Level 9 · class

- **What it is**: the EF Core persistence map for the [`Sponsor`](group-17-conference-domain.md#sponsor) aggregate: eleven column facets, an enum-to-int conversion for the sponsorship tier, the required relationship to the owning [`Event`](group-17-conference-domain.md#event), and one non-unique filtered lookup index. It is the newest member of the seventeen-class configuration family in this folder (seventeen `*Configuration.cs` files today).
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype) (base, `:12`), [`Sponsor`](group-17-conference-domain.md#sponsor), [`Event`](group-17-conference-domain.md#event), [`SponsorInvariants`](group-17-conference-domain.md#sponsorinvariants) (every `HasMaxLength` argument), [`SponsorTier`](group-17-conference-domain.md#sponsortier) (indirectly, through the `Tier` property it converts), and [`IndexBuilderExtensions`](group-07-persistence-ef-core.md#indexbuilderextensions) for `HasSoftDeleteFilter()` (`:68`, imported at `:3`). External: `Microsoft.EntityFrameworkCore.Metadata.Builders.EntityTypeBuilder<T>` (`:1`).
- **Concept**: the shared shape of this family, an `internal sealed` class over the SQL Server base whose `Configure` opens with `base.Configure(builder)` and therefore inherits table name, schema, key and value generation, is taught once under [`CategoryItemConfiguration`](#categoryitemconfiguration). That section also explains why the length constants come from an `...Invariants` class rather than from literals, and what `HasSoftDeleteFilter()` does. Only the two ideas below are new here.
- **Concept introduced, storing an enum as its underlying `int` on purpose.** `Tier` is a [`SponsorTier`](group-17-conference-domain.md#sponsortier), a four-member enum whose numeric values are deliberately the display order: `Platinum = 0`, `Gold = 1`, `Silver = 2`, `Community = 3` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sponsors/SponsorTier.cs:16-25`, with the ordering rationale in the doc comment at `:4-6` and the CA1008 zero-member note at `:9-10`). The configuration spells the storage out, `builder.Property(p => p.Tier).HasConversion<int>().IsRequired()` (`:25-27`), and the comment above it (`:23-24`) gives both halves of the reason: the tier ordering stays a plain integer column sort, and adding a package later does not rewrite existing rows. The second half is the part worth internalizing. Appending a new member at the high end of the enum leaves every stored row valid, while re-numbering to slot a package into the middle would require a data migration. The shipped column is `Tier int NOT NULL` (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Conference/Migrations/20260812202047_AddSponsors.cs:22`). This is the only `HasConversion<int>()` in the Conference configuration folder; the one other converter in the family, [`SpeakerConfiguration`](#speakerconfiguration)'s `NullableEmailValueConverter` (`SpeakerConfiguration.cs:43`), converts a value object, not an enum. `[Rubric §8, Data Architecture]` assesses whether column types are a deliberate choice rather than a convention default: writing the conversion at the call site pins the storage shape where a reader of the mapping will see it, instead of leaving it implied by provider convention two layers away.
- **Concept reinforced, a root that references another root by id.** `Sponsor` is an aggregate root in its own right (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sponsors/Sponsor.cs:18`, `sealed class Sponsor : AuditableAggregateRootEntity<SponsorIdentifierType>`), not a child of the `Event` aggregate. The mapping shows that boundary directly: the relationship is declared `HasOne(p => p.Event).WithMany().HasForeignKey(p => p.EventId).IsRequired()` (`:62-65`), and `WithMany()` takes **no** navigation expression because [`Event`](group-17-conference-domain.md#event) exposes no `Sponsors` collection at all (`Event.cs` mentions sponsorship only as the scalar `SponsorshipPacketUrl` at `:62`). So a sponsor knows its event, an event does not enumerate its sponsors, and nothing can load a sponsor set by walking the event aggregate: reads go through a filter on `EventId`. `[Rubric §4, DDD]` assesses whether aggregate boundaries are drawn and then respected in the persistence layer; a one-way navigation is how that boundary gets enforced by the mapping rather than left to discipline. Contrast [`SessionAiScoreConfiguration`](#sessionaiscoreconfiguration), which goes one step further and maps no relationship at all, and [`SessionSpeakerConfiguration`](#sessionspeakerconfiguration), whose `WithMany(p => p.SessionSpeakers)` names both ends because that row genuinely belongs to the session aggregate.
- **Walkthrough**
  - **Class declaration** (`:11-12`): `internal sealed class SponsorConfiguration : EntityTypeConfigurationSQLServer<Sponsor, SponsorIdentifierType>`, the second type argument being the module's identifier alias.
  - **`base.Configure(builder)`** (`:17`): table `Sponsor`, schema `Conference` (both derived, and both visible in the shipped migration at `20260812202047_AddSponsors.cs:15-16`), key on `Id`, identity value generation.
  - **Required scalars** (`:19-21`, `:49-53`, `:59-60`): `Name` at `SponsorInvariants.NameMaxLength` (200, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sponsors/SponsorInvariants.cs:13`); `Sort` and `IsExhibitor` required with no configured default; `EventId` required.
  - **The tier conversion** (`:25-27`): described above.
  - **Optional presentation columns** (`:29-47`, `:55-57`): `LogoUrl`, `Description`, `WebsiteUrl` and `LinkedInUrl` each `IsRequired(false)` at 2000 characters (`SponsorInvariants.cs:16`, `:19`, `:22`, `:25`); `TwitterHandle` at 100 (`:28`); `BoothNumber` at 50 (`:31`). All seven widths read a constant, so this configuration contains no literal lengths.
  - **Event relationship** (`:62-65`): the one-way required `HasOne`/`WithMany()` pair described above. The shipped foreign key is `FK_Sponsor_Event_EventId` with `ReferentialAction.Cascade` (`20260812202047_AddSponsors.cs:42-48`).
  - **Lookup index** (`:67-68`): `builder.HasIndex(p => p.EventId).HasSoftDeleteFilter()`. It is **not** unique, so [`SoftDeleteUniqueIndexConvention`](group-07-persistence-ef-core.md#softdeleteuniqueindexconvention) would never have touched it and the explicit call is the only way the predicate gets applied; the migration confirms the shipped shape, `IX_Sponsor_EventId` with `filter: "[IsDeleted] = 0"` (`20260812202047_AddSponsors.cs:51-56`). It is aimed at exactly one query: the public sponsor strip fetches a page with `filters["EventId"] = ("equals", ...)` and `sortColumn: "Sort"` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sponsors/PublicSponsorList.razor.cs:76-99`), an equality predicate on `EventId` intersected with the global soft-delete filter, and the filtered index covers both halves. `[Rubric §12, Performance and Scalability]` assesses whether index shape follows the queries that actually run.
  - **What is absent from this file** and still ends up in the table: `IsDeleted`, `CreatedOn`/`CreatedBy`, `LastModifiedOn`/`LastModifiedBy` and the `rowversion` concurrency token are all in the shipped table (`20260812202047_AddSponsors.cs:32-37`) without appearing anywhere in `Configure`. They come from [`ApplicationDbContext`](group-07-persistence-ef-core.md#applicationdbcontext) and the entity base, which makes this the cleanest single illustration in the chapter of the division of labour taught under [`CategoryItemConfiguration`](#categoryitemconfiguration): a configuration class owns only *this entity's* columns, relationships and indexes.
- **Why it's built this way**: sponsors are per-event data with a public, ordered presentation, so the mapping optimizes for the two things the public page does, filter by event and sort within a tier, and for schema stability as sponsorship packages change. Keeping every width on `SponsorInvariants` means the column, the domain guard (`EnsureNameIsValid` at `SponsorInvariants.cs:39`, `EnsureLogoUrlIsValid` at `:51`, `EnsureBoothNumberIsValid` at `:63`) and the Application-layer request validators cannot drift apart, which is what `[Rubric §15, Best Practices & Code Quality]` looks for. Confining all of it to one Infrastructure class keeps the `Sponsor` entity free of EF attributes, the Clean Architecture dependency rule this whole folder exists to serve.
- **Where it's used**: applied when the concrete [`SQLServerDbContext`](group-07-persistence-ef-core.md#sqlserverdbcontext) for the `ADC_Conference` database builds its model by scanning the module assembly, exactly like its sixteen siblings; snapshotted by the Conference migrations project (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Conference`, table created by `20260812202047_AddSponsors.cs`). Rows are written by [`ConferenceModuleDbSeeder`](#conferencemoduledbseeder)'s sample-data path and by the sponsor command handlers, and read by [`SponsorService`](group-21-conference-ui.md#sponsorservice) for [`PublicSponsorList`](group-21-conference-ui.md#publicsponsorlist). No per-module context class declares a `Sponsors` `DbSet`: the Conference module has no context of its own (one sealed context per engine, ADR-006), so the model comes from this configuration being discovered by [`SQLServerDbContext`](group-07-persistence-ef-core.md#sqlserverdbcontext), not from a `DbSet` list.
- **Caveats / not-in-source**: (1) There is **no unique index on `(EventId, Name)`**, or on `Name` at all. The seeder's idempotency check probes `s => s.Name == name` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/Seeding/ConferenceModuleDbSeeder.cs:416-418`), so uniqueness of sponsor names is an application-level convention with no database backstop, unlike the room-name and session-speaker cases elsewhere in this folder. (2) The `Tier` column carries no check constraint, so a value outside `0..3` would be storable by anything that bypasses the domain factory; the enum is enforced in the CLR type, not in SQL. (3) `BoothNumber` is nullable and independent of `IsExhibitor`: the domain deliberately accepts a booth number on a non-exhibitor (`SponsorInvariants.cs:82-83`, "the flag drives display, it does not reject stored data"), and the mapping adds no constraint tying the two together. (4) The `Cascade` delete on the event foreign key is not overridden here; because the codebase soft-deletes rather than hard-deletes, whether that cascade ever executes in a deployed database is not determinable from source. (5) The grouping by tier that the public page renders happens **in memory** after the fetch (`PublicSponsorList.razor.cs:106-110`), not as a SQL `ORDER BY Tier`, so the int conversion enables a cheap column sort that today's read path does not yet ask the database to perform.

---

### PartnerConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Partners/PartnerConfiguration.cs:11` · Level 9 · class

- **What it is**: the EF Core persistence map for the `Partner` entity: a community organization or special partner (venue host and similar) attached to an event, shown on the public partners band alongside sponsors.
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype) (base, `:11-12`), `Partner`, `PartnerInvariants` (every `HasMaxLength` argument), [`Event`](group-17-conference-domain.md#event), and [`IndexBuilderExtensions`](group-07-persistence-ef-core.md#indexbuilderextensions) for `HasSoftDeleteFilter()` (`:53`). External: `Microsoft.EntityFrameworkCore.Metadata.Builders`.
- **Concept**: the same family shape taught under [`CategoryItemConfiguration`](#categoryitemconfiguration) and applied again by [`SponsorConfiguration`](#sponsorconfiguration): an `internal sealed` class over the SQL Server base whose `Configure` opens with `base.Configure(builder)` and sizes every string from an `...Invariants` class.
- **Concept reinforced, storing an enum as its underlying `int`.** `PartnerType` is stored `HasConversion<int>().IsRequired()` (`:25-27`), and the comment above it (`:23-24`) gives the same reason as [`SponsorConfiguration`](#sponsorconfiguration)'s `Tier` column: the group ordering stays a plain column sort and adding a partner type later does not rewrite existing rows. `PartnerType` is a two-member enum, `Community = 0` and `Special = 1` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Partners/PartnerType.cs:16-19`), with `Community` deliberately the zero value because it carries no commercial weight, so an omitted type landing on it is harmless (`PartnerType.cs:9-11`).
- **Walkthrough**
  - **Class declaration** (`:11-12`): `internal sealed class PartnerConfiguration : EntityTypeConfigurationSQLServer<Partner, PartnerIdentifierType>`.
  - **`base.Configure(builder)`** (`:17`): table, schema, key and value generation, as in every configuration in this folder.
  - **Required scalars** (`:19-21`, `:41-45`): `Name` at `PartnerInvariants.NameMaxLength` (200, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Partners/PartnerInvariants.cs:16`); `Sort`; `EventId`.
  - **The type conversion** (`:25-27`): described above.
  - **Optional presentation columns** (`:29-39`): `LogoUrl` (`PartnerInvariants.LogoUrlMaxLength`, 2000, `PartnerInvariants.cs:19`), `Description` (`DescriptionMaxLength`, 2000, `:22`), `WebsiteUrl` (`WebsiteUrlMaxLength`, 2000, `:25`), all `IsRequired(false)`.
  - **Event relationship** (`:47-50`): required `HasOne(p => p.Event).WithMany().HasForeignKey(p => p.EventId).IsRequired()`, the parameterless `WithMany()` again meaning `Event` exposes no `Partners` collection navigation, the same one-way boundary [`SponsorConfiguration`](#sponsorconfiguration) draws for `Sponsor`.
  - **Lookup index** (`:52-53`): `builder.HasIndex(p => p.EventId).HasSoftDeleteFilter()`, not unique, aimed at the public partners-band query filtered by event.
- **Why it's built this way**: `Partner` mirrors `Sponsor`'s shape deliberately, per-event data with a public, ordered presentation, so the mapping makes the same three choices: an `int`-backed type column that tolerates future values, a one-way required relationship to `Event`, and a single filtered index sized to the one read the public band performs.
- **Where it's used**: applied when the concrete [`SQLServerDbContext`](group-07-persistence-ef-core.md#sqlserverdbcontext) builds its model by scanning the module assembly, one of nineteen configurations now in this folder. No Conference context class declares a `Partners` `DbSet`; the configuration is applied by `ApplyConfigurationsForEntitiesInContext` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/SQLServerDbContext.cs:87`). Rows are written by [`ConferenceModuleDbSeeder`](#conferencemoduledbseeder)'s `SeedPartnersAsync` (`ConferenceModuleDbSeeder.cs:458-501`) and by the partner command handlers.
- **Caveats / not-in-source**: (1) There is no unique index on `(EventId, Name)` or on `Name` alone; the seeder's idempotency check probes `p => p.Name == name` (`ConferenceModuleDbSeeder.cs:474-477`), so name uniqueness is an application-level convention with no database backstop, the same gap [`SponsorConfiguration`](#sponsorconfiguration) carries. (2) `PartnerType` carries no check constraint, so a value outside `0..1` would be storable by anything that bypasses the domain factory.

---

### QuestionConfiguration

> MMCA.ADC.Conference.Infrastructure · `MMCA.ADC.Conference.Infrastructure.Persistence.EntityConfiguration.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Questions/QuestionConfiguration.cs:10` · Level 8 · class

- **What it is**: the persistence map for [`Question`](group-17-conference-domain.md#question), the definition of a feedback question (its text, what it attaches to, how it renders, and where it came from).
- **Depends on**: first-party: [`EntityTypeConfigurationSQLServer<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#entitytypeconfigurationsqlservertentity-tidentifiertype), [`Question`](group-17-conference-domain.md#question), [`QuestionInvariants`](group-17-conference-domain.md#questioninvariants). External: `Microsoft.EntityFrameworkCore.Metadata.Builders`.
- **Concept**: the shared shape is taught under [`CategoryItemConfiguration`](#categoryitemconfiguration). What is worth noticing here is that this is the flattest configuration in the folder: six required properties, **no relationships and no indexes at all**.
- **Walkthrough** (`:18-38`): all six columns are `IsRequired()`. `QuestionText`, `QuestionEntity`, `QuestionType` and `QuestionSource` each take their length from `QuestionInvariants`; `Sort` and `IsRequired` (the boolean, not the fluent call) are plain required scalars. `QuestionEntity` and `QuestionType` are declared as `string` on the entity (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Questions/Question.cs:20`, `:23`), **not enums**, so adding a question type or a new attachable entity needs no migration and no enum-to-string conversion.
- **Why it's built this way**: questions are attached to events, sessions and speakers by the three `…QuestionAnswer` entities, and those answers carry a plain `QuestionId` scalar rather than a navigation, so `Question` itself needs no relationship configuration. Modelling the discriminators as strings keeps the question catalogue extensible from data rather than from code.
- **Where it's used**: referenced by `QuestionId` from [`EventQuestionAnswerConfiguration`](#eventquestionanswerconfiguration), [`SessionQuestionAnswerConfiguration`](#sessionquestionanswerconfiguration) and [`SpeakerQuestionAnswerConfiguration`](#speakerquestionanswerconfiguration).

---


---
[⬅ ADC Conference - Application & Use Cases](group-18-conference-application.md)  •  [Index](00-index.md)  •  [ADC Conference - API, gRPC Contracts & Service Host ➡](group-20-conference-api-grpc.md)
