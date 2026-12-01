# 21. ADC Conference - UI

**What this chapter covers.** This is the **consumer half** of the "write-once UI, render everywhere" story ([primer §2](00-primer.md#2-architectural-styles-this-codebase-commits-to)): the Blazor pages, page-local collaborators, and per-entity HTTP services that turn the Conference REST surface ([G20](group-20-conference-api-grpc.md)) into the screens an organizer, a speaker, a sponsor, or an anonymous attendee actually touches. Everything here lives in the per-module Razor Class Library `MMCA.ADC.Conference.UI` (under `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/`, the path every `File:line` citation below is relative to), which, like every consumer UI, assembles the reusable primitives taught in [G15 (Common UI Framework)](group-15-common-ui-framework.md) into concrete pages. There is very little new *infrastructure* here: the value is in seeing how a fourteen-area feature surface (events, sessions, speakers, conference categories and their items, questions, rooms, sponsors, partners, activities, session materials, feedback moderation, public browsing, session selection, and the conference landing page) is *composed* from the framework's list-page base, typed HTTP service base, validation bridge, device-capability abstractions, and module system. The headline lens is `[Rubric §18, UI Architecture & Component Design]`, which assesses component reuse, separation of presentation from data access, and a coherent composition model. Because the same Razor components compile into the Blazor Server, WebAssembly, and .NET MAUI hybrid heads, this one library renders the conference across web, Android, iOS, macOS, and Windows with no per-platform reimplementation. `[Rubric §22, Responsive & Cross-Browser/Device]`.

Folders follow the workspace's feature-by-folder rule with a technical root: pages live under `Pages/<Aggregate>/` (`Pages/Events/`, `Pages/Sessions/`, `Pages/Partners/`, with the anonymous family nested one level deeper as `Pages/Public/<Aggregate>/`) and services under `Services/<Aggregate>/`, so a citation's folder names the feature area it belongs to.

## The layering inside the UI: a page never touches HttpClient

Each page is a `.razor` + `.razor.cs` code-behind pair that depends on a *UI service interface*, never on `HttpClient` and never on the API's internals. The ten CRUD-shaped entities (events, sessions, speakers, conference categories, category items, questions, rooms, sponsors, partners, activities) each get a service deriving from Common's [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype) and exposing the [`IEntityService<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype) contract: [`EventService`](#eventservice), [`SessionService`](#sessionservice), [`SpeakerService`](#speakerservice), [`ConferenceCategoryService`](#conferencecategoryservice), [`CategoryItemService`](#categoryitemservice), [`QuestionService`](#questionservice), [`RoomService`](#roomservice), [`SponsorService`](#sponsorservice), [`PartnerService`](#partnerservice), and [`ActivityService`](#activityservice) (`Services/Events/EventService.cs:33`, `Services/Sessions/SessionService.cs:10`, `Services/Speakers/SpeakerService.cs:18`, `Services/Categories/ConferenceCategoryService.cs:10`, `Services/Categories/CategoryItemService.cs:10`, `Services/Questions/QuestionService.cs:10`, `Services/Rooms/RoomService.cs:13`, `Services/Sponsors/SponsorService.cs:10`, `Services/Partners/PartnerService.cs:10`, `Services/Activities/ActivityService.cs:10`). They inherit `GetAllAsync`/`GetPagedAsync`/`GetByIdAsync`/`AddAsync`/`UpdateAsync`/`DeleteAsync` and only *add* the handful of bespoke verbs the conference needs. Seven add nothing at all: `ActivityService`, `SponsorService`, `PartnerService`, `SessionService`, `QuestionService`, `CategoryItemService`, and `ConferenceCategoryService` are fourteen-line files whose entire job is to bind an endpoint name to a DTO and an identifier alias (`Services/Partners/PartnerService.cs:11` to `:12` is the whole of one), and their interfaces ([`IActivityUIService`](#iactivityuiservice) at `Services/Activities/IActivityUIService.cs:9`, [`ISponsorUIService`](#isponsoruiservice) at `Services/Sponsors/ISponsorUIService.cs:9`, [`IPartnerUIService`](#ipartneruiservice) at `Services/Partners/IPartnerUIService.cs:9`, and siblings) are equally empty extensions of the generic contract.

Three services show where extension goes. `EventService` layers `PublishAsync`, `UnpublishAsync`, `RefreshFromSessionizeAsync`, and `RefreshFromSessionizeWithCodeAsync` onto the inherited CRUD (`Services/Events/EventService.cs:59`, `:72`, `:85`, `:106`). The first two are POSTs to `[Idempotent]` endpoints, so each sends an `Idempotency-Key` minted once per call (the argument is evaluated before the retry pipeline runs, so every attempt states the same key and a retry after a lost response replays the stored answer), and each carries the loaded row version as an `If-Match` header built by [`ConcurrencyETag`](group-08-auth.md#concurrencyetag) (`Services/Events/EventService.cs:69` to `:70`, `:82` to `:83`, rationale at `:21` to `:24`), so a publish races against a concurrent edit at the API rather than in the browser. The Sessionize refresh deliberately sends *no* key, so one click is exactly one POST: the server never stores a failed answer for replay and stamps its refresh throttle before calling Sessionize, so a keyed retry after a 502 would run the handler again, hit that throttle, and replace the real failure with "throttled" (`:27` to `:30`, keyless call at `:89` to `:94`). The fourth is a small orchestration worth reading: an edited Sessionize code has to be persisted *before* the import runs (the import reads the code off the stored event), and the import rewrites the event's children and refresh stamp, so the method persists, imports, reloads, and hands back both halves as one [`SessionizeRefreshOutcome`](#sessionizerefreshoutcome) (`Services/Events/EventService.cs:106` to `:136`, persist at `:114` to `:121`, reload at `:131`, record at `Services/Events/SessionizeRefreshOutcome.cs:13`). That is the recurring shape: one call, one [`Result`](group-01-result-error-handling.md#result), one failure branch for the page. `RoomService` *overrides* `AddAsync` to reshape the POST body, because the API's `AddRoomRequest` contract names the key `RoomId` while the DTO calls it `Id`, and it sends a default id as `null` so the handler allocates one rather than reading an explicit 0 as a client-chosen id (`Services/Rooms/RoomService.cs:17` to `:43`, null id at `:29` to `:31`). The override keeps the base's `Idempotency-Key`, because the endpoint is `[Idempotent]` and the server allocates the id: without a key the create is never retried after a lost response, and a manual retry lands a second room (`:21` to `:23`, key at `:42`). It adds a two-argument `DeleteAsync` that passes the owning event on the query string (`:45`), and the two room check-in code verbs, a read and a keyed rotate that names the event the same way (`:51`, `:56`, key at `:63`). `SpeakerService` adds `LinkUserAsync`/`UnlinkUserAsync` for binding a speaker record to an identity account (`Services/Speakers/SpeakerService.cs:43`, `:54`). Both `EventService` and `SpeakerService` also override the inherited `AddAsync`/`UpdateAsync`/`DeleteAsync`, and only to drop this scope's memoized lookup once a write succeeds (`Services/Events/EventService.cs:42`, `:48`, `:54`, helper at `:138`; `Services/Speakers/SpeakerService.cs:26`, `:32`, `:38`, helper at `:63`): the organizers who write bypass the server's output cache, so the client memo was the only staleness they could see (`Services/Events/EventService.cs:16` to `:19`). Publish and unpublish invalidate the event lookup the same way, and a Sessionize refresh drops the speaker lookup as well, because the import rewrites speakers (`Services/Events/EventService.cs:63`, `:76`, `:99` to `:100`).

Nothing in this layer throws for a server answer. Every call funnels through the framework's [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor) and [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader), so a transport fault and a `ProblemDetails` body both arrive as a failed `Result` with a typed error the page can branch on (`Services/Speakers/SpeakerLookupService.cs:92` and `:101`, `Services/Sessions/Selection/SessionSelectionService.cs:21` and `:31`, `Services/Feedback/OrganizerFeedbackService.cs:28` and `:61`). `[Rubric §3, Clean Architecture]` and `[Rubric §9, API & Contract Design]`: the page binds to a DTO contract ([`EventDTO`](group-17-conference-domain.md#eventdto), [`SessionDTO`](group-17-conference-domain.md#sessiondto), [`SpeakerDTO`](group-17-conference-domain.md#speakerdto), [`SponsorDTO`](group-17-conference-domain.md#sponsordto), [`ActivityDTO`](group-17-conference-domain.md#activitydto)) plus an interface, and the wire envelope is the uniform [`PagedCollectionResult<T>`](group-01-result-error-handling.md#pagedcollectionresultt) / [`CollectionResult<T>`](group-01-result-error-handling.md#collectionresultt) the API returns for every entity.

## The list pages: two bases, one recipe

Twelve list screens hang off [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto), which supplies server-side paging against `MudDataGrid<T>`, cancellation lifecycle, loading and load-failed state, filter and sort extraction from MudBlazor's `GridState<T>`, toast error surfacing, saved page/rows-per-page/scroll restoration, and viewport-driven mobile rendering that swaps the grid for a [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem). Six derive from it directly, because their rows are not scoped to a conference event: [`EventList`](#eventlist), [`SessionList`](#sessionlist), [`QuestionList`](#questionlist), [`ConferenceCategoryList`](#conferencecategorylist), [`PublicEventList`](#publiceventlist), and [`PublicSessionList`](#publicsessionlist) (`Pages/Events/EventList.razor.cs:16`, `Pages/Sessions/SessionList.razor.cs:21`, `Pages/Questions/QuestionList.razor.cs:11`, `Pages/Categories/ConferenceCategoryList.razor.cs:11`, `Pages/Public/Events/PublicEventList.razor.cs:29`, `Pages/Public/Sessions/PublicSessionList.razor.cs:25`). A concrete page reduces to overriding `Title`, `GridRef`, `SaveFilters`/`RestoreFilters`, and a `LoadServerData` delegate that calls its service's `GetPagedAsync`, with delete-and-confirm delegated to the shared [`ListPageActions`](group-15-common-ui-framework.md#listpageactions) helper.

The other six list pages scope their rows to one conference event, and *that* repetition earned its own ADC-local base: [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) (`Pages/Common/EventFilteredListPageBase.cs:25`), used by [`RoomList`](#roomlist), [`SpeakerList`](#speakerlist), [`SponsorList`](#sponsorlist), [`PartnerList`](#partnerlist), [`ActivityList`](#activitylist), and [`PublicSpeakerList`](#publicspeakerlist) (`Pages/Rooms/RoomList.razor.cs:12`, `Pages/Speakers/SpeakerList.razor.cs:18`, `Pages/Sponsors/SponsorList.razor.cs:18`, `Pages/Partners/PartnerList.razor.cs:18`, `Pages/Activities/ActivityList.razor.cs:19`, `Pages/Public/Speakers/PublicSpeakerList.razor.cs:33`). It injects [`IEventLookupService`](#ieventlookupservice) and a `TimeProvider` (`Pages/Common/EventFilteredListPageBase.cs:27`, `:28`), starts the event load before the first `await` of `OnInitializedAsync` and exposes it as `EventsLoadTask` (`:58`, armed at `:144` through `BeginEventsLoad` at `:152`) because the grid's first `ServerData` call can race ahead of initialization, and closes that race in one place: it overrides Common's `OnBeforeFetchAsync` hook so every fetch the base runs, each grid loader and each mobile page fetcher, awaits `WaitForEventsAsync` before its filter callback reads the selected event (`:213`, `:204`), which leaves a derived page only `ApplyEventFilter` to add the selection to its outgoing filter set (`:216`). The load itself, `LoadEventsAndResolveDefaultAsync`, is callable again on retry, so re-running it heals a transient lookup failure (`:158`, note at `:155` to `:156`). It *seals* `SaveFilters`/`RestoreFilters` and hands pages `SavePageFilters`/`RestorePageFilters` instead (`:106`, `:118`, `:94`, `:97`), so the `eventId` half of the saved state is written once, with the explicit `"all"` sentinel that distinguishes a deliberate clear from no saved state at all (`:113`, read back at `:127`). Default resolution is one method: a restored id that still exists wins, a dangling one falls back to the live-or-next event computed by [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector) against the clock read through the injected `TimeProvider`, and a page whose scope is *locked* is always pinned to that computed default (`:181` to `:201`, clock at `:199`, opt-out property `EventFilterIsUserControlled` at `:65`, overridden by `PublicSpeakerList` to "only privileged readers choose" at `Pages/Public/Speakers/PublicSpeakerList.razor.cs:53`). Three details are worth internalizing. The event picker renders only once the component is interactive and there is more than one event to choose (`Pages/Common/EventFilteredListPageBase.cs:80`): an SSR prerender would paint a fully formed picker into static HTML whose clicks are silently swallowed until the interactive runtime attaches, which under InteractiveAuto's WebAssembly leg is a whole runtime boot later. A failed lookup is remembered rather than swallowed, together with its errors, so a page that must fail closed can branch instead of falling through to an unscoped query, and can answer its fetch with that failure so the grid words the mapped HTTP text rather than a generic load error (`:43`, `:50`, recorded at `:174` to `:175`). And the prerender does not wait out an outage: the lookup runs through [`PrerenderLookupBudget`](#prerenderlookupbudget) (`:165`, class at `Pages/Common/PrerenderLookupBudget.cs:14`), which bounds it only while the component is not yet interactive. Unbounded, the read is limited only by the API client's 90-second `HttpClient.Timeout` and the shared read retry, so during a Conference outage a first visit could wait a minute or more for the server to answer the page (`PrerenderLookupBudget.cs:6` to `:13`). The budget is five seconds on the injected clock (`:17`, `:49`); the lookup is also wrapped in `WaitAsync`, because a lookup that shares an in-flight memoized fetch may not observe the token itself (`:52` to `:53`); and an expiry answers a failure carrying the client timeout's own error code (`HttpResultExecutor.TimeoutErrorCode`), so the grid words it like any other timeout while the interactive render looks the events up again (`:25` to `:29`, caught at `:55` to `:57`). The public session list's event catalog runs its events read through the same budget (`Pages/Public/Sessions/PublicSessionEventCatalog.cs:75`). `[Rubric §19, State Management & Data Flow]` and `[Rubric §23, Front-End Performance & Rendering]`.

Whether that event filter needs any translation at all depends on the entity. `PartnerList` is the simplest case in the family: `EventId` is a real Partner column, so the filter goes straight through the generic filter pipeline with no virtual-key resolution, and the page reduces to a title, a grid reference, a search box saved through `SavePageFilters`/`RestorePageFilters`, and a localized type column (`Pages/Partners/PartnerList.razor.cs:19`, rationale at `:14` to `:17`, filters at `:39` to `:43`, type label at `:37`). [`ActivityList`](#activitylist) is the same shape (`Pages/Activities/ActivityList.razor.cs:20`). The speaker lists are the hard case: a speaker's event association travels through join tables, so their event filter is a *virtual* key resolved server-side (`Pages/Public/Speakers/PublicSpeakerList.razor.cs:18` to `:19`).

Two public lists deliberately opt out of the grid entirely. [`PublicSponsorList`](#publicsponsorlist) and [`PublicActivityList`](#publicactivitylist) are plain `ComponentBase` pages (`Pages/Public/Sponsors/PublicSponsorList.razor.cs:21`, `Pages/Public/Activities/PublicActivityList.razor.cs:22`), because a sponsor roster and a social programme are bounded (both cap the fetch at 200 rows, `Pages/Public/Sponsors/PublicSponsorList.razor.cs:24`, `Pages/Public/Activities/PublicActivityList.razor.cs:25`) and render as tier-grouped logo cards and a chronological programme rather than a sortable table, so each fetches one page and orders it in memory (`Pages/Public/Sponsors/PublicSponsorList.razor.cs:106` to `:116`, `Pages/Public/Activities/PublicActivityList.razor.cs:112` to `:114`). `PublicSpeakerList` splits the difference: it keeps the base class's page-based mobile fetch path but *appends* each page to an accumulating list and hangs Common's `InfiniteScrollSentinel` below its card grid, twelve cards per chunk so a full chunk fills whole rows (`Pages/Public/Speakers/PublicSpeakerList.razor.cs:24`, `:35`).

## Detail pages, form models, and one declaration of the rules

The organizer detail pages have no ADC-local base: all nine inherit Common's [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DetailPageBase.cs:28`) from markup, and it owns what every one of them would otherwise repeat verbatim: the page-scoped `CancellationTokenSource` with its dispose pattern (`DetailPageBase.cs:30`, `:52`), a `LatestLoadGuard` for route-driven reloads (documented at `:9` to `:11`), and the inline edit-mode lifecycle, `IsEditing`/`IsDirty` plus the `BeginEdit`/`EndEdit` transitions that keep the dirty flag from being left set behind a closed editor (`:46`, `:49`, `:68`, `:75`). The nine are [`EventDetail`](#eventdetail), [`SessionDetail`](#sessiondetail), [`SpeakerDetail`](#speakerdetail), [`ConferenceCategoryDetail`](#conferencecategorydetail), [`RoomDetail`](#roomdetail), [`QuestionDetail`](#questiondetail), [`SponsorDetail`](#sponsordetail), [`PartnerDetail`](#partnerdetail), and [`ActivityDetail`](#activitydetail) (`@inherits` at `Pages/Events/EventDetail.razor:12`, `Pages/Sessions/SessionDetail.razor:12`, `Pages/Speakers/SpeakerDetail.razor:12`, `Pages/Categories/ConferenceCategoryDetail.razor:3`, `Pages/Rooms/RoomDetail.razor:7`, `Pages/Questions/QuestionDetail.razor:7`, `Pages/Sponsors/SponsorDetail.razor:8`, `Pages/Partners/PartnerDetail.razor:7`, `Pages/Activities/ActivityDetail.razor:7`), and the dirty flag feeds Common's `UnsavedChangesGuard` directly. `[Rubric §24, Forms, Validation & UX Safety]`.

Six of those pages share one more ADC-local collaborator for the moment after a write: [`CommittedWriteReload`](#committedwritereload) (`Pages/Common/CommittedWriteReload.cs:16`), held as a `_writeReload` field by [`EventDetail`](#eventdetail), [`ConferenceCategoryDetail`](#conferencecategorydetail), [`QuestionDetail`](#questiondetail), [`SponsorDetail`](#sponsordetail), [`PartnerDetail`](#partnerdetail), and [`ActivityDetail`](#activitydetail) (`Pages/Events/EventDetail.razor.cs:79`, `Pages/Categories/ConferenceCategoryDetail.razor.cs:55`, `Pages/Questions/QuestionDetail.razor.cs:64`, `Pages/Sponsors/SponsorDetail.razor.cs:66`, `Pages/Partners/PartnerDetail.razor.cs:66`, `Pages/Activities/ActivityDetail.razor.cs:74`). It covers a write the server committed whose follow-up reload then fails (a timeout, an open circuit, a transient 5xx): the write is done, so the page leaves edit mode and says it saved, but it still holds the record and row version from before the write (`Pages/Common/CommittedWriteReload.cs:9` to `:15`). `TryAdopt` takes the reload's `Result`, adopting the refreshed record on success and otherwise marking the page stale and raising the page's localized "saved, but not refreshed" warning instead of reporting the write as failed (`:31`, stale at `:39` to `:40`, called with `Snackbar.SavedRefreshFailed` at `Pages/Sponsors/SponsorDetail.razor.cs:169`). `EnsureCurrentAsync` runs before the next edit or write: a page that is not stale gets its held record back unchanged, while a stale page re-reads the record so the form shows, and the write posts, what the server holds, rather than a row version the API refuses with 409 or 412 until a manual page reload; a failed re-read is reported through the page's toast and localizer and the page stays stale (`:55`, re-read at `:67`, failure at `:74`, called at `Pages/Sponsors/SponsorDetail.razor.cs:126`). `EventDetail` adopts through it on two write paths, the second with a caller-supplied stale message (`Pages/Events/EventDetail.razor.cs:207`, `:266`). `[Rubric §29, Resilience]`.

Editable fields are not loose page state. Each entity declares an abstract **form model** carrying its DataAnnotations, and the create page and the detail page's inline editor each bind a sealed subclass of it: [`EventFormModel`](#eventformmodel) with [`EventCreateModel`](#eventcreatemodel) and [`EventEditModel`](#eventeditmodel) (`Pages/Events/EventFormModel.cs:27`, `Pages/Events/EventCreateModel.cs:11`, `Pages/Events/EventEditModel.cs:11`), and the same triad for sessions, speakers, rooms, questions, sponsors, partners, activities, and conference categories ([`SessionFormModel`](#sessionformmodel) `Pages/Sessions/SessionFormModel.cs:24`, [`SpeakerFormModel`](#speakerformmodel) `Pages/Speakers/SpeakerFormModel.cs:25`, [`RoomFormModel`](#roomformmodel) `Pages/Rooms/RoomFormModel.cs:24`, [`QuestionFormModel`](#questionformmodel) `Pages/Questions/QuestionFormModel.cs:24`, [`SponsorFormModel`](#sponsorformmodel) `Pages/Sponsors/SponsorFormModel.cs:25`, [`PartnerFormModel`](#partnerformmodel) `Pages/Partners/PartnerFormModel.cs:18` with [`PartnerCreateModel`](#partnercreatemodel) `Pages/Partners/PartnerCreateModel.cs:10` and [`PartnerEditModel`](#partnereditmodel) `Pages/Partners/PartnerEditModel.cs:10`, [`ActivityFormModel`](#activityformmodel) `Pages/Activities/ActivityFormModel.cs:26`, [`ConferenceCategoryFormModel`](#conferencecategoryformmodel) `Pages/Categories/ConferenceCategoryFormModel.cs:24`). The rules live once: the MudForm fields bridge to the annotations through Common's [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) rather than repeating `Required`/`RequiredError` per field, the length caps come from the DTO's own constants, and every `ErrorMessage` is a resource key resolved by the localizing [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator) ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)). `PartnerFormModel` is the compact worked example: its four text rules take their caps from `PartnerDTO.NameMaxLength`, `DescriptionMaxLength`, `LogoUrlMaxLength`, and `WebsiteUrlMaxLength` (`Pages/Partners/PartnerFormModel.cs:28`, `:32`, `:37`, `:42`), the missing-value key is a single `const` shared by the model's `[Required]` and the field's `RequiredError` affordance so the two can never drift (`:24`, `:27`), the two URL fields carry Common's `AbsoluteUrl` rule (`:36`, `:41`), and the one enum field defaults to `PartnerType.Community` on the stated rationale that, unlike a sponsorship tier, a partner type carries no commercial weight (`:45` to `:49`). The subclasses own only the direction of travel: `EventCreateModel.ToNew()` builds the posted DTO and always as an unpublished draft, because publishing is a separate gesture on the detail page (`Pages/Events/EventCreateModel.cs:25` to `:42`), while `EventEditModel.LoadFrom(source)` copies the loaded event into the editor in one call and `ToUpdated(source)` writes the edited values over the identity, row version, and published state that were loaded (`Pages/Events/EventEditModel.cs:18`, `:48`). Because both pages bind the same `EventFormFields.razor` component to an instance of the same base, a value the create page accepts is a value the detail page accepts. `[Rubric §1, SOLID]` and `[Rubric §15, Best Practices & Code Quality]`. The one model with no create page to mirror follows the same discipline anyway: [`ConferenceCategoryItemEditModel`](#conferencecategoryitemeditmodel) declares the inline item form's rules against `CategoryItemDTO`'s own length constant (`Pages/Categories/ConferenceCategoryItemEditModel.cs:19` to `:31`).

Two of the event form's fields cannot be checked by a length cap, and each gets a **client rule that mirrors the server's** so the form gives the verdict the API would rather than sending the user on a round trip to be refused. [`IanaTimeZoneAttribute`](#ianatimezoneattribute) resolves the typed identifier with the non-throwing `TimeZoneInfo.TryFindSystemTimeZoneById` (`Pages/Events/IanaTimeZoneAttribute.cs:30`, check at `:48`), which .NET answers from the same IANA set on the Blazor Server host, the WebAssembly head, and the MAUI heads (`:23` to `:27`); a typo such as `America/New York` used to pass every client rule, and the time zone is the one field on that form where the refusal is not obvious from the value (`:6` to `:10`). [`SessionizeCodeAttribute`](#sessionizecodeattribute) calls the *shared* `SessionizeCodeFormat.IsValid` from the module's Shared project rather than restating the charset (`Pages/Events/SessionizeCodeAttribute.cs:23`, call at `:41`), because that charset is a security control and not a cosmetic one: the import resolves a relative URI from the stored code, so a value carrying a slash or a colon could redirect the import to a foreign host, and a client copy that drifted from the server's would be worse than no client rule at all (`:10` to `:16`). Both rules pass on null, empty, and whitespace, leaving presence to `[Required]` so a blank required field shows one message instead of two (`IanaTimeZoneAttribute.cs:43` to `:46`, `SessionizeCodeAttribute.cs:36` to `:39`), and both emit `ErrorMessage` unchanged rather than formatting it, which is exactly what lets a model declare a resource key there and have the localizing validator resolve it (`IanaTimeZoneAttribute.cs:15` to `:21`). `[Rubric §24, Forms, Validation & UX Safety]`.

## Container and presentational split, and page-local collaborators

The behaviour-heavy screens do not keep everything in one code-behind: the page stays the *container* (data fetching, filter and paging state, service calls) and hands rendering to *presentational* children that receive parameters and raise callbacks. `PublicSessionList` is the fullest example, splitting into [`PublicSessionListFilterBar`](#publicsessionlistfilterbar) (privileged event picker or locked chip, debounced title search, room picker, All Sessions / My Schedule toggle, share action, `Pages/Public/Sessions/PublicSessionListFilterBar.razor.cs:16`) and [`PublicSessionListView`](#publicsessionlistview) (the mobile card list, the desktop grid, and the inline bookmark stars, `Pages/Public/Sessions/PublicSessionListView.razor.cs:24`), which exposes `Grid` and `ReloadAsync` back to the page so the base class's grid plumbing keeps working unchanged. The same split shows up on the category detail page via [`ConferenceCategoryItemsPanel`](#conferencecategoryitemspanel), which owns the item table and its inline add/edit rows and hands the reloaded aggregate back through `CategoryChanged` (`Pages/Categories/ConferenceCategoryItemsPanel.razor.cs:23`, `:33`), on the speaker detail page via [`SpeakerCategoryItemsPanel`](#speakercategoryitemspanel) (`Pages/Speakers/SpeakerCategoryItemsPanel.razor.cs:18`), and on the selection dashboard via [`SessionSelectionSpeakerOverlap`](#sessionselectionspeakeroverlap) and [`SessionSelectionAiScores`](#sessionselectionaiscores) (`Pages/Sessions/Selection/SessionSelectionSpeakerOverlap.razor.cs:11`, `Pages/Sessions/Selection/SessionSelectionAiScores.razor.cs:12`).

A second, quieter move keeps the code-behinds small: pure logic is lifted out into **page-local collaborators**, plain classes beside the page rather than registered services, each explicitly extracted to keep the component within the `[Rubric §18]` line budget. [`SessionSelectionDisplay`](#sessionselectiondisplay) holds the score colors and filter predicates the dashboard and its two children share (`Pages/Sessions/Selection/SessionSelectionDisplay.cs:13`, score color at `:20`); [`SessionStatusDisplay`](#sessionstatusdisplay) is the one status-to-color map for session status chips, shared by the organizer session list and the selection dashboard's children so a status reads the same color on every page (`Pages/Sessions/SessionStatusDisplay.cs:11`, map at `:13`, read at `Pages/Sessions/SessionList.razor:87`, `Pages/Sessions/Selection/SessionSelectionAiScores.razor:79`, `Pages/Sessions/Selection/SessionSelectionSpeakerOverlap.razor:68`); [`SessionSelectionFilters`](#sessionselectionfilters) holds the five bound filter values and the option lists derived from the loaded board (`Pages/Sessions/Selection/SessionSelectionFilters.cs:13`, projection in [`SessionSelectionFilterOptions`](#sessionselectionfilteroptions) at `Pages/Sessions/Selection/SessionSelectionFilterOptions.cs:12`); [`PublicSessionListFilterState`](#publicsessionlistfilterstate) translates that page's filters to and from the persisted string map (`Pages/Public/PublicSessionListFilterState.cs:12`), and four more classes beside that page hold its event catalog, its bookmark state, its event-scope retry, and its overlapping grid loads (the public rendering section below walks them); [`PublicScheduleRoomOptions`](#publicscheduleroomoptions) builds the room picker out of events the page already loaded, so narrowing by room costs no extra fetch, and re-validates the active room against the newly scoped list rather than leaving a filter that matches nothing (`Pages/Public/PublicScheduleRoomOptions.cs:13`); [`SessionLookups`](#sessionlookups) caches the session detail page's dictionaries per page instance, re-fetching rooms when the session's event changes (`Pages/Sessions/SessionLookups.cs:32`); [`SpeakerUserSearch`](#speakerusersearch) fans three parallel [`IUserUIService`](group-24-identity-module.md#iuseruiservice) lookups out and unions them, because `GetPagedAsync` ANDs its filters server-side and one call with all three set would return the empty intersection (`Pages/Speakers/SpeakerUserSearch.cs:12`, `:47` to `:51`); [`FeedbackQuestionLoader`](#feedbackquestionloader) pages until `TotalItems` is reached so a feedback report cannot silently truncate, with 100 rows per request and a 20-page runaway guard (`Pages/Feedback/FeedbackQuestionLoader.cs:17`, `:20`, `:26`); and [`ADCHomeContent`](#adchomecontent) holds the landing page's editorial data (`Pages/Home/ADCHomeContent.cs:15`). All of them are testable without rendering anything. `[Rubric §28, Front-End Testing]` and `[Rubric §14, Testability]`.

## Child-and-join entities: a thin POST/DELETE base

Sessions, speakers, and events own *join* relationships (a speaker added to a session, a category item to a speaker) that the generic CRUD base cannot model, because the write carries a *parent* id. These get four near-identical services ([`EventSpeakerService`](#eventspeakerservice), [`SessionSpeakerService`](#sessionspeakerservice), [`SessionCategoryItemService`](#sessioncategoryitemservice), [`SpeakerCategoryItemService`](#speakercategoryitemservice)) over the shared [`ChildEntityServiceBase`](group-15-common-ui-framework.md#childentityservicebase), which was hoisted out of this module into `MMCA.Common.UI` so every consumer module can reuse it (the note is left in place at `Services/Common/ChildEntityServices.cs:89`). Each Conference join service reduces to supplying its endpoint and adding typed `AddAsync`/`DeleteAsync` wrappers over the base's two verbs (`Services/Common/ChildEntityServices.cs:22`, `:35`, `:48`, `:61`), and their four interfaces live together in one file (`Services/Common/IChildEntityUIService.cs:14`, `:26`, `:38`, `:50`). Note the hard-won detail, now enforced by a helper rather than by discipline: the add payload always names the parent explicitly (`new { EventId = eventId, SpeakerId = speakerId }`, `Services/Common/ChildEntityServices.cs:26`), and every removal appends its owning aggregate's id through [`ChildEntityDeletePath`](#childentitydeletepath) (`Services/Common/ChildEntityServices.cs:76`, called at `:29`, `:42`, `:55`, `:68`). The join controllers remove a row by loading the parent aggregate and asking it to drop the child, so a DELETE without the parent binds it to `default`, finds nothing, and answers 404 while the UI reports a generic failure (`Services/Common/ChildEntityServices.cs:14` to `:21`).

## Display-enrichment lookups: the GetAll-vs-GetById populator gap, worked around in the UI

Because the API's list endpoints do not always populate every cross-entity navigation, several pages need a cheap id-to-name map to render speaker names beside a session or an event name beside a room, a sponsor, a partner, or an activity. Three lookup services fill that role, [`SpeakerLookupService`](#speakerlookupservice), [`EventLookupService`](#eventlookupservice), and [`CategoryItemLookupService`](#categoryitemlookupservice) (behind [`ISpeakerLookupService`](#ispeakerlookupservice), [`IEventLookupService`](#ieventlookupservice), and [`ICategoryItemLookupService`](#icategoryitemlookupservice)). Each reads its whole entity set through Common's [`PagedReadAll`](group-15-common-ui-framework.md#pagedreadall), which pages the `/paged` endpoint in stable id order with children and foreign keys suppressed until the server's reported total is reached, because a single read truncates silently at the API's 500-row page-size clamp (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/PagedReadAll.cs:18`, page size at `:22`, URL at `:43`, rationale at `:13` to `:17`); each page is a GET through [`IdempotentReadRetry`](group-15-common-ui-framework.md#idempotentreadretry), and the rows fold into a `Dictionary` of lightweight projection records, [`SpeakerInfo`](#speakerinfo), [`EventInfo`](#eventinfo), [`CategoryItemInfo`](#categoryiteminfo) (`Services/Speakers/SpeakerLookupService.cs:29`, read at `:91` to `:105`, fold at `:119` to `:129`; `Services/Events/EventLookupService.cs:33`; `Services/Categories/CategoryItemLookupService.cs:12`; records at `Services/Speakers/ISpeakerLookupService.cs:9`, `Services/Events/IEventLookupService.cs:14`, `Services/Categories/ICategoryItemLookupService.cs:9`). `EventLookupService` and `SpeakerLookupService` both memoize their read per scope for five minutes, matched to the server-side output-cache TTL, and cache the *task* rather than the result, so the overlapping loads `EventFilteredListPageBase` starts share one in-flight fetch and an attendee moving between the public session list and a session page pays one speaker read rather than one per navigation; no lock guards the cache because a scope's component callbacks run on one logical thread (`Services/Events/EventLookupService.cs:14` to `:24`, TTL at `:43`, `TimeProvider` injected at `:33`, reuse check at `:78`; `Services/Speakers/SpeakerLookupService.cs:14` to `:26`, TTL at `:39`). The speaker memo is per scope rather than per process because its payload is role-dependent (BR-239: a privileged caller sees speakers the public projection hides), so it must never be shared across users (`Services/Speakers/SpeakerLookupService.cs:22` to `:24`). Only a successful fetch is stamped with an expiry, so a faulted, canceled, or failed read is retried on the next call rather than cached; each interface exposes an `Invalidate` that the write services call, and a generation counter keeps a fetch superseded by an invalidation from stamping the expiry of its replacement (`Services/Events/IEventLookupService.cs:35`, `Services/Speakers/ISpeakerLookupService.cs:26`, `Services/Events/EventLookupService.cs:59`, `:117`). `EventInfo` is the one projection that grew a feature-specific field: `SponsorshipPacketUrl` is an *optional* trailing parameter defaulting to `null` precisely so the many call sites that need only identity and dates stayed unchanged, and only the public sponsor page reads it (`Services/Events/IEventLookupService.cs:10` to `:21`, read at `Pages/Public/Sponsors/PublicSponsorList.razor.cs:88`). The organizer detail pages use the same map for a plain display concern: `PartnerDetail` shows the owning event's name and falls back to the raw id when the lookup is unavailable, rather than failing the page over a label (`Pages/Partners/PartnerDetail.razor.cs:25`, `:39` to `:42`). This is a deliberate client-side join over the [navigation-populator](group-11-navigation-populators.md) ([ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html)) gap between the API's list and by-id read shapes.

One page needed three of these together, and got a composite rather than three nullable caches and three failure branches: [`SpeakerDetailLookupService`](#speakerdetaillookupservice) gathers the category items, their owning category titles, and the question texts into a single [`SpeakerDetailLookups`](#speakerdetaillookups) record answered as one `Result`, short-circuiting on the first failure (`Services/Speakers/SpeakerDetailLookupService.cs:13`, record at `Services/Speakers/ISpeakerDetailLookupService.cs:14`, interface at `:25`). The same "one call, one failure branch" instinct produced `SessionizeRefreshOutcome` above and [`SessionLookups`](#sessionlookups) beside the session detail page.

## Three feature areas that go beyond CRUD

First, the **speaker self-service dashboard**. [`SpeakerDashboard`](#speakerdashboard) sits behind a plain `[Authorize]` attribute and is gated on the `speaker_id` JWT claim, showing the linked speaker's sessions, per-session bookmark counts, and feedback (`Pages/Speakers/SpeakerDashboard.razor.cs:23`). The sessions are narrowed to the current or next event, resolved through [`IEventLookupService`](#ieventlookupservice) and `CurrentEventSelector`, falling back to all of the speaker's sessions when no event resolves (`Pages/Speakers/SpeakerDashboard.razor.cs:17` to `:18`, `:130` to `:136`, resolver at `:175`). It leans on [`SpeakerDashboardService`](#speakerdashboardservice) (behind [`ISpeakerDashboardUIService`](#ispeakerdashboarduiservice) at `Services/Speakers/ISpeakerDashboardUIService.cs:10`), whose session read pushes the speaker filter server-side onto the virtual `SpeakerId` key, caps the page at 100 rows, and appends a per-call cache-bust parameter so this one read is a guaranteed miss against the shared sessions output cache and a just-made assignment shows immediately, while public list reads keep their cache (`Services/Speakers/SpeakerDashboardService.cs:14`, `:19`, `:35`, `:38`). Its bookmark counts come back from one batched endpoint rather than one hop per session (`Services/Speakers/SpeakerDashboardService.cs:54`), and it derives from Common's [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase) so its calls carry the bearer token and run through the shared retry policy. `[Rubric §12, Performance & Scalability]`.

Second, **organizer feedback moderation** (BR-53). [`OrganizerEventFeedback`](#organizereventfeedback) and [`OrganizerSessionFeedback`](#organizersessionfeedback) let organizers review and delete answers through [`OrganizerEventFeedbackService`](#organizereventfeedbackservice) and [`OrganizerSessionFeedbackService`](#organizersessionfeedbackservice) (`Pages/Feedback/OrganizerEventFeedback.razor.cs:17`, `Pages/Feedback/OrganizerSessionFeedback.razor.cs:17`, services at `Services/Feedback/OrganizerFeedbackService.cs:15`, `:70`, behind [`IOrganizerEventFeedbackUIService`](#iorganizereventfeedbackuiservice) and [`IOrganizerSessionFeedbackUIService`](#iorganizersessionfeedbackuiservice) at `Services/Feedback/IOrganizerFeedbackUIService.cs:11`, `:27`). The read is the unscoped organizer view, paged through `PagedReadAll` until the reported total, so the report never aggregates a truncated answer set (`Services/Feedback/OrganizerFeedbackService.cs:25` to `:27`), and each delete passes the parent id explicitly on the query string to satisfy the controller's binding (`Services/Feedback/OrganizerFeedbackService.cs:52`, `:107`). `[Rubric §11, Security]`: the scoping is server-side and the pages carry `[Authorize(Roles = "Organizer")]`, not a client-side hide.

Third, **QR self-service**. [`SpeakerQr`](#speakerqr) renders a full-screen code a speaker can hold up at the podium, and **the code itself needs no backend call**: the speaker comes from the `speaker_id` claim and the payload is built locally, so the code renders on the prerender pass as readily as on the interactive one (`Pages/Speakers/SpeakerQr.razor.cs:24`, rationale at `:15` to `:17`, claim read at `:56`). The one read is the name printed beside the code, so whoever scans can see whose profile they are about to open: the linked speaker's full name through [`ISpeakerUIService`](#ispeakeruiservice), whose self-read carve-out serves a speaker their own profile even while it is not public, with the account name standing in when that read fails (`:17` to `:19`, fallback at `:54`, read at `:66`). The payload is always the absolute public URL from Common's [`IPublicLinkBuilder`](group-15-common-ui-framework.md#ipubliclinkbuilder) (`Pages/Speakers/SpeakerQr.razor.cs:26`, `:62`), never the WebView-internal origin, or a code scanned off the MAUI head would open for nobody else. The framework's `QrCodeButton` puts the same capability on five organizer and public print surfaces: public event detail (`Pages/Public/Events/PublicEventDetail.razor:31`), public session detail (`Pages/Public/Sessions/PublicSessionDetail.razor:51`), public speaker detail (`Pages/Public/Speakers/PublicSpeakerDetail.razor:47`), room detail (`Pages/Rooms/RoomDetail.razor:64`), and sponsor detail (`Pages/Sponsors/SponsorDetail.razor:73`).

## Session materials, a resource deliberately not shaped as CRUD

Speakers publish the decks, handouts, and links that go with their own sessions, and anyone downloads them from the public session page (ADR-123, speaker session assets). This is the one area here that does **not** get an `IEntityService<,>`. [`ISessionAssetUIService`](#isessionassetuiservice) declares exactly the five operations the API offers, `GetBySessionAsync`, `AddLinkAsync`, `UploadFileAsync`, `UpdateAsync`, and `DeleteAsync` (`Services/SessionAssets/ISessionAssetUIService.cs:32`, `:41`, `:55`, `:72`, `:82`), with the rationale recorded on the interface itself (`:11` to `:16`): the endpoint has no paged list, no lookup, and no by-id read (an asset is only ever fetched as part of its session's list), and its two creates are different verbs on different routes. Declaring only what exists keeps a page from reaching for a CRUD method with no endpoint behind it. The two write bodies sit beside the service as [`SessionAssetLinkRequest`](#sessionassetlinkrequest) and [`SessionAssetUpdateRequest`](#sessionassetupdaterequest) (`Services/SessionAssets/SessionAssetRequests.cs:14`, `:35`) rather than being reused from the Application layer, because the UI RCL references the module's Shared project only (`SessionAssetRequests.cs:7` to `:13`); neither carries the caller's identity, which the API stamps from the token, so a request body can never claim to be a speaker it is not. `[Rubric §9, API & Contract Design]`.

[`SessionAssetService`](#sessionassetservice) derives from Common's [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase) (`Services/SessionAssets/SessionAssetService.cs:26`) and is the clearest worked example in this library of **per-verb transport policy**. Adding a link appends a row, so that POST carries an `Idempotency-Key` and keeps the shared retry policy (`:61`, `:74`). The file POST carries the key but has no retry at all: a picked file's stream is single-shot (neither a browser file input nor a native picker rewinds), so a second attempt would post an exhausted body, while a repeated key replays the stored response instead of re-uploading 50 MB over venue wifi (`:86` to `:91`, `:108`, `:135`). The upload streams straight from the browser file into the multipart body with the cap stated to `OpenReadStream`, because Blazor's 512 KB default would otherwise truncate every real deck (`:112`, note at `:110` to `:111`), and the four part names match the controller's `IFormFile` parameter and its `[FromForm]` arguments exactly (`:128` to `:133`). The update is conditional (the ADR-035 rule): the edited row version travels as `If-Match` through [`ConcurrencyETag`](group-08-auth.md#concurrencyetag), and a DTO carrying no token sends no header, so the API refuses with 428 rather than overwriting another editor's change (`:154` to `:156`, header applied at `:209` to `:212`). Both the key and the precondition are default headers on a client built once per logical operation, so every retry attempt states the same pair (`:200`, reasoning at `:193` to `:199`). `[Rubric §29, Resilience]`.

Three components consume that service. [`SessionAssetsPanel`](#sessionassetspanel) is the management half (`Pages/SessionAssets/SessionAssetsPanel.razor.cs:31`), a component rather than a page, so the organizer session detail page and a speaker's own dashboard host it by saying only *which* session and *whether* the viewer may manage it (parameters at `:36`, `:42`). `CanManage` decides only what the panel offers: the right itself is re-checked by the API on every write (a privileged role, or a speaker whose `speaker_id` claim is on the session), so a viewer who reaches a hidden control still gets `SessionAsset.Forbidden` (`:20` to `:22`). `[Rubric §11, Security]`. The panel enforces the two limits client-side as courtesy rather than as the rule: the per-session cap closes the add controls and short-circuits both writes (`:69`, `:110`, `:144`, the constant `SessionAssetLimits.MaxAssetsPerSession = 10` at `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/SessionAssets/SessionAssetLimits.cs:27`), and the size check runs before the post so a speaker does not wait out a whole 50 MB upload on venue wifi to be told no (`:151`, cap at `SessionAssetLimits.cs:11`). Every refusal is worded from the API's machine-readable error *code* through a resource-key table, so `SessionAsset.UnsupportedFormat`, `SessionAsset.LimitReached`, and `SessionAsset.StorageNotConfigured` each read in the selected language instead of echoing the server's English sentence ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)); `Http.413` is the one transport status in that table, because Kestrel refuses an over-cap body before the friendly check ever runs (`:252`, entry at `:279`). And every write funnels through one `MutateAsync` shape: run it, report the refusal or the success, run the caller's own reset, reload the list (`:214`, value-returning adapter at `:245`).

[`SessionAssetComposer`](#sessionassetcomposer) is the "add a material" half, split out of that panel so the panel keeps the list, the writes, and the status region while the composer owns only the draft the speaker is typing (`Pages/SessionAssets/SessionAssetComposer.razor.cs:24`, rationale at `:6` to `:9`). It performs no write of its own: a well-formed link is raised on `OnAddLink` with its address already normalized, a refused address is raised on `OnInvalidLinkAddress` so the panel words the refusal in its own single `aria-live` region rather than growing a second one, and a picked file is raised untouched on `OnFileSelected` before any size or format check (`:33` to `:40`, remarks at `:12` to `:17`). The draft is cleared by the *panel* through `ClearDraft` rather than optimistically here, because only the panel knows whether the write actually succeeded and an `EventCallback` cannot report an outcome back to its raiser (`:52` to `:57`, remarks at `:18` to `:22`, called at `SessionAssetsPanel.razor.cs:128` with the reference held at `:67`). One small detail earns its comment: the file input's id is per-instance rather than fixed, because a page can render one panel per session and a duplicated id would point the label at the wrong picker (`:42` to `:44`). `[Rubric §18, UI Architecture & Component Design]`.

[`SessionAssetsDownloadList`](#sessionassetsdownloadlist) is the public read-only half, embedded in the public session page (`Pages/SessionAssets/SessionAssetsDownloadList.razor.cs:18`, hosted at `Pages/Public/Sessions/PublicSessionDetail.razor:121`). It is anonymous because the list endpoint is, and a reader who cannot see the session gets an empty list rather than a refusal. A load failure here is deliberately silent: the materials are supplementary to the session page, so the section simply does not render rather than raising an alert for something the reader never asked for (`:13` to `:17`, `:48`). Both components reload only when the session id actually changes (`:36` to `:43`, panel at `SessionAssetsPanel.razor.cs:71` to `:78`), and both swallow `OperationCanceledException` from disposal or the InteractiveAuto render-mode transition (`SessionAssetsDownloadList.razor.cs:50`). The presentation decisions they would otherwise duplicate live once in [`SessionAssetDisplay`](#sessionassetdisplay) (`Pages/SessionAssets/SessionAssetDisplay.cs:13`): the icon that names an asset by kind and by format so a reader can tell a deck from an archive before clicking (`:27`), and a byte count split into an amount plus the resource *key* naming its unit, which the caller composes through its own localizer so a Spanish reader reads "1,4 MB" (`:56`). The extension is read off the stored blob name first, because a blob URL can carry a signature query string and taking the extension from that would yield the query rather than the format (`SessionAssetDisplay.cs:79` to `:86`). `[Rubric §18, UI Architecture & Component Design]` and `[Rubric §27, Internationalization & Localization]`.

## Session-selection decision support, the asynchronous edge

The most behaviour-rich page is the organizer-only [`SessionSelectionDashboard`](#sessionselectiondashboard) (`Pages/Sessions/Selection/SessionSelectionDashboard.razor.cs:16`), which renders category distribution, speaker overlap, locality breakdown, and AI content-similarity scoring over an event's session pool via [`SessionSelectionService`](#sessionselectionservice) (`Services/Sessions/Selection/SessionSelectionService.cs:14`, behind [`ISessionSelectionUIService`](#isessionselectionuiservice)). Every load is stamped with a monotonic **generation** rather than an event id, so switching away from an event and back still discards the first response even though both carry the same id: the generation is snapshotted before the fetch, re-checked before the board is replaced or an error banner is painted, and re-checked again before the spinner is cleared. Filter options are recomputed from the returned [`SessionSelectionDashboardDTO`](group-17-conference-domain.md#sessionselectiondashboarddto) itself. `[Rubric §19, State Management & Data Flow]`.

Scoring is the asynchronous edge. `ScoreSessionsAsync` POSTs to the scoring endpoint with **no retry pipeline**, because starting a run is not idempotent and a retried POST could queue a second run behind the first (`Services/Sessions/Selection/SessionSelectionService.cs:46` to `:48`). Because AI scoring of every eligible session can take minutes, the API does not run the pass inline: [`SessionSelectionController`](group-20-conference-api-grpc.md#sessionselectioncontroller) schedules a [`ScoreEventSessionsInternalCommand`](group-18-conference-application.md#scoreeventsessionsinternalcommand) through the durable [`IInternalCommandScheduler`](group-14-module-system-composition.md#iinternalcommandscheduler) and answers `202 Accepted` with no body once it is queued (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionSelectionController.cs:149` to `:144`, command at `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommand.cs:36`), so the service reads the status *before* the body reader (which treats a body-less 2xx as a failure) and maps it to a sentinel [`ScoreEventSessionsResultDTO`](group-17-conference-domain.md#scoreeventsessionsresultdto) with `SessionsScored = -1` (`Services/Sessions/Selection/SessionSelectionService.cs:54` to `:57`). The page turns that sentinel, and only that sentinel, into a fire-and-forget polling session, leaving its scoring flag set for the poll loop to clear while every other branch clears it inline.

The loop itself is factored into three pieces, which is the part worth studying. [`ScorePollSession`](#scorepollsession) runs the polling (`Pages/Sessions/Selection/ScorePollSession.cs:36`, `RunAsync` at `:51`), re-reading the cadence through the host on every tick so a bUnit test can shrink it (`:69`) and abandoning the session the moment the page's generation moves (`:70`, `:76`). [`ScorePollHost`](#scorepollhost) is the record of callbacks through which that loop raises its UI side effects, so no rendering decision lives in the loop and none of the loop lives on the component (`Pages/Sessions/Selection/ScorePollSession.cs:19`). And [`ScorePollTracker`](#scorepolltracker) is the pure state machine that turns each observation into a [`ScorePollSignal`](#scorepollsignal): keep polling, apply-and-continue, all sessions scored, counts stable long enough, or no scores at all within the zero-progress budget (`Pages/Sessions/Selection/ScorePollTracker.cs:33`, signal enum at `:8`). Its budgets are explicit constants, each with its sizing reason beside it: 225 polls for a 30-minute cap at the 8-second cadence (`:36`), 5 consecutive fetch failures (`:43`), 15 zero-progress polls, which must outlast the internal-command poll that picks the run up (60 seconds in production) plus the first scoring call (`:51`, reason at `:45` to `:50`), and 6 stable polls before completion, long enough to outlast one 30-second scoring call and its save so a single slow call mid-pass does not read as the end of the run (`:58`, reason at `:53` to `:57`). Progress counts only scores *this* run wrote: the session receives each already-scored session's `ScoredOn` as a baseline when the run starts and counts against it on every tick (`Pages/Sessions/Selection/ScorePollSession.cs:48`, `:99`). Because the service answers a server error with a failed `Result` rather than an exception, the consecutive-failure budget is fed from the result branch, or a persistently failing endpoint would poll silently to the cap without ever reporting (`Pages/Sessions/Selection/ScorePollSession.cs:86`, success read at `:93`). `[Rubric §6, CQRS & Event-Driven]` and `[Rubric §29, Resilience]`.

## Public versus authenticated rendering, and the offline-first path

A recurring `[Rubric §11, Security]` pattern: the same conference entity is exposed through *two* page families. No page under `Pages/Public/` carries an `@attribute [Authorize]` at all, and those reads are output-cached at the API; the organizer family gates on the `Organizer` role in markup (`Pages/Events/EventList.razor:2`). `PublicSessionList` shows the nuance well. It is read-only for anonymous users (BR-43), but an authenticated user gets inline bookmark stars and a My Schedule toggle wired through the *optional* [`ISessionBookmarkUIService`](group-22-engagement-module.md#isessionbookmarkuiservice); because Blazor's `[Inject]` has no optional mode (an unregistered service throws at render), the page declares that dependency as a nullable property and resolves it via `IServiceProvider.GetService`, so it stays null when the Engagement module is disabled (`Pages/Public/Sessions/PublicSessionList.razor.cs:35` to `:37`, resolved at `:156`). `[Rubric §7, Microservices Readiness]`. Who counts as privileged is one shared call: [`PublicReadAudience`](#publicreadaudience) awaits the cascaded authentication state and tests it against the privileged-reader list [`ConferenceReadAudience`](group-17-conference-domain.md#conferencereadaudience), degrading a faulted state to the public (least-privileged) audience while letting a cancellation propagate, so an unreadable auth state never breaks a public page (`Pages/Public/PublicReadAudience.cs:10`, `IsPrivilegedReaderAsync` at `:18`, role test at `:28`, fault filter at `:31`), and the public session, speaker, and event pages all ask it rather than repeating the check (`Pages/Public/Sessions/PublicSessionEventCatalog.cs:63` on the session list's behalf, `Pages/Public/Speakers/PublicSpeakerList.razor.cs:121`, `Pages/Public/Events/PublicEventList.razor.cs:72`, `Pages/Public/Events/PublicEventDetail.razor.cs:67`). Non-privileged readers are always locked to the computed current or next event via [`CurrentEventDefaults`](group-17-conference-domain.md#currenteventdefaults), so a shared privileged URL cannot pin an attendee to a different or unpublished event (`Pages/Public/Sessions/PublicSessionEventCatalog.cs:146` to `:161`); when the events fetch failed and no scope resolved, a public reader's session query fails closed instead of running unscoped (`PublicSessionEventCatalog.cs:72`, `:96`, refused at `Pages/Public/Sessions/PublicSessionList.razor.cs:325` to `:328`, `:360`), and only a privileged reader's resolved event choice is persisted at all (`PublicSessionList.razor.cs:124`, `Pages/Public/PublicSessionListFilterState.cs:12`).

`PublicSessionList` itself stays a container by handing its state to four page-local collaborators beside it, each kept out of the page for the code-behind size convention (`Pages/Public/Sessions/PublicSessionList.razor.cs:43` to `:50`). [`PublicSessionEventCatalog`](#publicsessioneventcatalog) loads the reader's audience, the events with their rooms, and the speaker lookup, resolves the default event, rescopes the room picker, and adds the title, event, and room filters to every query, while the page keeps only the toasts (`Pages/Public/Sessions/PublicSessionEventCatalog.cs:17`, load at `:57`, filters at `:122`, toasts at `PublicSessionList.razor.cs:208` to `:223`). [`PublicSessionBookmarkState`](#publicsessionbookmarkstate) owns who the reader is and which sessions they starred; it starts eagerly from initialization because the grid's first `ServerData` call can race ahead of it, and a failed bookmark read in My Schedule mode is re-issued once and then surfaced as an error rather than as an empty schedule (`Pages/Public/Sessions/PublicSessionBookmarkState.cs:14`, `StartLoad` at `:38`, `EnsureAsync` at `:51`, started at `PublicSessionList.razor.cs:176` to `:177`). [`PublicSessionEventScope`](#publicsessioneventscope) holds the events lookup the grid loads wait on: each load re-issues a failed lookup at most once, loads that waited on the same failed lookup share one retry, and its `Pending` flag holds the load-failed state (and its Retry button) back while a lookup may still succeed (`Pages/Public/Sessions/PublicSessionEventScope.cs:14`, `Pending` at `:23`, `EnsureAsync` at `:36`, read at `PublicSessionList.razor.cs:227` to `:233`). And [`NewestLoadTracker<T>`](#newestloadtrackert) answers overlapping grid loads with the *newest* load's result, because MudDataGrid applies whichever `ServerData` call completes last rather than the newest one, and a load superseded while it waited on the event scope would otherwise paint its own empty page (`Pages/Public/Sessions/NewestLoadTracker.cs:14`, rationale at `:7` to `:12`, `Track` at `:24`, wired at `PublicSessionList.razor.cs:279` to `:280`). The page also refuses to show a signed-out reader the full programme under a "My Schedule" title: on the interactive pass the `?mine=true` deep link sends them to sign in first, and a restored My Schedule state is cleared once the reader is known to be anonymous (`PublicSessionList.razor.cs:159` to `:171`, redirect at `:198` to `:202`, cleared at `:146` to `:152`, called at `:140` and `:188` to `:189`); while that redirect is in flight the grid fetch answers an empty page rather than querying (`:308` to `:311`). The same shortcut can also arrive on a list that is already open: the page rewrites its URL without `mine` after its first load, so a later tap turns the value from unset to true with no fresh initialization. A fifth small collaborator, [`MyScheduleArrival`](#myschedulearrival), tells that case apart by remembering the last value and whether a first parameter set has been seen, so it reports an arrival only for a later `mine=true` and leaves the fresh load to `OnInitializedAsync` (`Pages/Public/Sessions/MyScheduleArrival.cs:9`, `Arrived` at `:17`, test at `:19`, rationale at `:3` to `:8`). The page holds one instance and asks it from `OnParametersSetAsync`, sending a signed-out reader to sign in exactly as a fresh load would, while a signed-in reader is already switched by the filter restore (`PublicSessionList.razor.cs:59`, `:105` to `:112`, remarks at `:103` to `:104`). `[Rubric §19, State Management & Data Flow]` and `[Rubric §18, UI Architecture & Component Design]`.

The single *write* on the public session detail page is extracted into its own component rather than growing the page: [`SessionBookmarkButton`](#sessionbookmarkbutton) is the add-to / remove-from My Schedule toggle for one session, given only a session id and resolving everything else itself, so the page holds no bookmark state at all (`Pages/Public/Sessions/SessionBookmarkButton.razor.cs:27`, parameter at `:38`, hosted at `Pages/Public/Sessions/PublicSessionDetail.razor:157`). It repeats the optional-dependency move verbatim, resolving the Engagement-owned service through `IServiceProvider.GetService` and no-opping on every action when it is absent, so a deployment without Engagement renders exactly the same inert button it always did (`:29`, `:33`, resolved at `:56`, no-op guards at `:75` and `:109`, reasoning at `:18` to `:25`). It also skips its read during SSR prerender for the same reason the hosting pages skip theirs: under InteractiveAuto the interactive instance re-runs `OnParametersSetAsync`, so every visit would fetch the reader's bookmarks twice, and the prerender pass renders the unset star (`:59` to `:64`). `[Rubric §23, Front-End Performance & Rendering]`.

The public event page carries the one piece of third-party embedding in this library, and it is classified rather than trusted. [`VenueMapLinks`](#venuemaplinks) decides whether a stored venue map URL is a Google Maps *embed* link, which Google serves only inside an iframe and which answers "The Google Maps Embed API must be used in an iframe" when opened as a top-level page (`Pages/Public/Events/VenueMapLinks.cs:10`, doc note at `:3` to `:9`). The test is deliberately narrow: https only, one of three Google hosts, and either a `/maps/embed` path or a `/maps` path carrying `output=embed` (`:16`, `:23` to `:41`); anything else keeps opening as an ordinary external link (`Pages/Public/Events/PublicEventDetail.razor:73`, `:93`, external link at `:104`). The host allow-list is not cosmetic: the page CSP's `frame-src` has to permit exactly those origins, a coupling recorded next to the array (`VenueMapLinks.cs:14` to `:15`). The companion `BuildSearchUrl` escapes the venue street address into a regular (non-embed) Maps search link, and answers `null` when there is no address to search for, so the affordance is absent rather than dead (`:48` to `:51`, used at `PublicEventDetail.razor:86`). [`PublicEventDetail`](#publiceventdetail) is `Pages/Public/Events/PublicEventDetail.razor.cs:18`. `[Rubric §11, Security]`.

The offline-first behaviour that used to sit in the page now lives behind an interface. [`IPublicSessionScheduleService`](#ipublicsessionscheduleservice) / [`PublicSessionScheduleService`](#publicsessionscheduleservice) run the live paged query and compose it with the framework's [`OfflineFirstPageSnapshot<TItem>`](group-15-common-ui-framework.md#offlinefirstpagesnapshottitem), keeping the last successful *first* page in the device-local cache so a dead venue network still shows a programme ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) Wave 3, `Services/Public/IPublicSessionScheduleService.cs:34`, `Services/Public/PublicSessionScheduleService.cs:20`). The live path is never altered: the snapshot is consulted only when a fetch fails, a failure with nothing cached travels on to the grid's own handling unchanged, and the page owns only the "showing cached data" banner it raises through a callback (`Pages/Public/Sessions/PublicSessionList.razor.cs:337`, `:366` to `:377`). The request is built once, so the fallback judges exactly the request a live fetch would send and never answers a My Schedule or narrowed request with the cached programme (`:315` to `:323`). The one other door to the snapshot is a page whose query cannot run at all (a failed bookmark read, or an unresolved public scope): offline, the cached programme answers before either gate fails the page, since a dead venue network fails both reads alike, while online the snapshot never answers (`:325` to `:328`, `:340` to `:361`). One page request is one [`SessionSchedulePageRequest`](#sessionschedulepagerequest) (`Services/Public/IPublicSessionScheduleService.cs:20`), and My Schedule rides it as a set of bookmarked ids that scope the query server-side with an `Id IN (...)` filter rather than over-fetching and filtering in memory; an empty schedule short-circuits before the service is reached, so it can never overwrite the cached programme with nothing (`Pages/Public/Sessions/PublicSessionList.razor.cs:330` to `:335`, live fetch at `:337`).

The rest of the device-capability layer ([G26](group-26-device-capability-layer.md)) shows up as injected interfaces that no-op on the web heads: the star toggle fires [`IHapticFeedbackService`](group-26-device-capability-layer.md#ihapticfeedbackservice) (`Pages/Public/Sessions/PublicSessionListView.razor.cs:27`, and again on the extracted toggle at `Pages/Public/Sessions/SessionBookmarkButton.razor.cs:31`), the filter bar shares a schedule screenshot through [`IScreenshotService`](group-26-device-capability-layer.md#iscreenshotservice) and [`IShareService`](group-26-device-capability-layer.md#ishareservice) (`Pages/Public/Sessions/PublicSessionListFilterBar.razor.cs:16`), the public activity page opens directions through [`IMapNavigationService`](group-26-device-capability-layer.md#imapnavigationservice) (`Pages/Public/Activities/PublicActivityList.razor.cs:31`), and `/conference/sessions?mine=true` is a deep link the MAUI head's home-screen quick action targets, which beats the saved page state when present, and is honoured on a list that is already open through `MyScheduleArrival` (`Pages/Public/Sessions/PublicSessionList.razor.cs:70` to `:71`, applied at `:159`, restore override at `:135` to `:138`, later arrival at `:108`). `[Rubric §29, Resilience]` and `[Rubric §22, Responsive & Cross-Browser/Device]`.

## Sponsors, partners, and activities, three feature areas in miniature

The sponsor surface is a compact tour of every pattern above. Organizers manage the roster through [`SponsorList`](#sponsorlist) / [`SponsorCreate`](#sponsorcreate) / [`SponsorDetail`](#sponsordetail): the list is an `EventFilteredListPageBase<SponsorDTO>` that inherits the default-event resolution and persistence wholesale (`Pages/Sponsors/SponsorList.razor.cs:19`), and the detail page edits every field *except* the owning event, on the stated rationale that moving a sponsorship between events is a create plus a delete (`Pages/Sponsors/SponsorDetail.razor.cs:16` to `:18`). Attendees see the same data twice. `PublicSponsorList` resolves the featured event, filters the roster to it, and groups by [`SponsorTier`](group-17-conference-domain.md#sponsortier) ascending (package order) then by `Sort` and name, so the render order is deterministic rather than insertion-dependent (`Pages/Public/Sponsors/PublicSponsorList.razor.cs:106` to `:116`); the featured event is chosen among *published* events only, because the events read is unscoped for privileged callers and could otherwise feature a draft (`:79` to `:80`), and when the event publishes no packet URL the sponsorship call to action is hidden entirely rather than offering a dead link (`Pages/Public/Sponsors/PublicSponsorList.razor.cs:88`). [`ADCHome`](#adchome) renders the same roster as a logo strip under the same tier-then-sort-then-name rule, reading it through the typed [`ISponsorUIService`](#isponsoruiservice) with a server-side filter to the featured event, so a second published edition's sponsors cannot bleed onto the landing page (`Pages/Home/ADCHome.razor.cs:239`, paged read at `:248`, filter built at `:322` to `:326`, grouping at `:263` to `:267`), and any failure leaves the strip empty and the call to action standing. The read passes an explicit 200-row roster cap because the paged endpoints default to 10 rows (`Pages/Home/ADCHome.razor.cs:42`, rationale at `:38` to `:41`).

**Partners** are the sponsor shape run a second time, and they are the cheapest available proof that the composition actually is open for extension. The organizer trio is [`PartnerList`](#partnerlist) / [`PartnerCreate`](#partnercreate) / [`PartnerDetail`](#partnerdetail) (`Pages/Partners/PartnerList.razor.cs:19`, `Pages/Partners/PartnerCreate.razor.cs:19`, `Pages/Partners/PartnerDetail.razor.cs:20`) over [`PartnerService`](#partnerservice) behind [`IPartnerUIService`](#ipartneruiservice), an empty extension of the generic CRUD contract (`Services/Partners/PartnerService.cs:10`, `Services/Partners/IPartnerUIService.cs:9`). Where sponsors carry a commercial tier, partners carry a `PartnerType`, and the two pages differ from their sponsor counterparts only in that one field and its localized label (`Pages/Partners/PartnerList.razor.cs:37`, `Pages/Partners/PartnerDetail.razor.cs:36`). The create page makes the owning event a required field, precisely because the detail page refuses to move a partner afterwards, and pre-selects the current or next event through `CurrentEventSelector` so the common case is one click (`Pages/Partners/PartnerCreate.razor.cs:14` to `:18`, default at `:63` to `:68`, `Pages/Partners/PartnerDetail.razor.cs:16` to `:18`). On the attendee side, `ADCHome` renders an announced-partners band grouped by type with Community first and each group ordered by `Sort` then name, read through the typed `IPartnerUIService` with the same server-side event filter, and any failure hides the whole band (`Pages/Home/ADCHome.razor.cs:95`, loaded at `:152`, fetched at `:294`, grouped at `:308` to `:312`, remarks at `:280` to `:284`). The whole area cost one nav entry, one route triple, and no edit at all to the module's service registration, for the reason the last section gives.

The activities area (the social programme: pre-conference party, coffee connect, after-party, closing ceremony) repeats the shape with two twists. [`ActivityCreate`](#activitycreate), [`ActivityDetail`](#activitydetail), and [`ActivityList`](#activitylist) are the organizer trio, with the create page defaulting the owning event to the current or next one through `CurrentEventSelector` (`Pages/Activities/ActivityCreate.razor.cs:20`, `Pages/Activities/ActivityDetail.razor.cs:21`, `Pages/Activities/ActivityList.razor.cs:20`). Because `EventId` is a real Activity column, the list's event filter needs no virtual-key resolution and goes straight through the base class's `ApplyEventFilter`, unlike the speaker list, whose event filter travels as a virtual key resolved server-side through the join tables (`Pages/Public/Speakers/PublicSpeakerList.razor.cs:18` to `:19`). `PublicActivityList` renders the same programme chronologically for attendees, ordering by start time, then sort order, then name, so ties are deterministic (`Pages/Public/Activities/PublicActivityList.razor.cs:112` to `:114`), and offers the directions affordance for an activity that carries its own off-site venue (`:31`).

## The landing page

`ADCHome` is the conference front door, shared by the web and MAUI heads; both keep their own copy of the editorial assets under `wwwroot/images`, so the default serves both and neither overrides the `ImageBasePath` parameter (`Pages/Home/ADCHome.razor.cs:19` to `:20`, `:64` to `:66`, parameter at `:69`). It reads the events list through the typed [`IEventUIService`](#ieventuiservice), the same contract the organizer pages use, and features the live-or-next published event via `CurrentEventSelector`, while a failed read leaves the fallback defaults in place; drafts are filtered out client-side, because the endpoint scopes only non-privileged callers to published events and an organizer's read would otherwise feature an unpublished edition (`Pages/Home/ADCHome.razor.cs:52`, read at `:204`, selection at `:206` to `:215`). With the sponsor and partner reads going through their typed services as well, the page declares no wire shapes of its own: its dependencies are the three injected UI services plus the `TimeProvider` every clock read goes through (`Pages/Home/ADCHome.razor.cs:51` to `:61`). Three rendering decisions are worth internalizing. First, during SSR prerender it skips the backend fetches and the timer entirely and renders the static fallback, because an untimed server-side call to a cold backend would block the prerender and therefore the post-login navigation (`Pages/Home/ADCHome.razor.cs:143`, loads at `:150` to `:152`). Second, the per-second countdown ticking lives in a child component behind a render fence, so this page arms only a single one-shot timer for the Live-to-Ended flip (`Pages/Home/ADCHome.razor.cs:154` to `:156`, `:171`, timer at `:185`), classifying the moment into the [`EventPhase`](#eventphase) enum Upcoming/Live/Ended from the event's own time zone and going through `CurrentEventSelector.ToUtc` so the spring-forward gap at a midnight boundary cannot throw out of the render path (`Pages/Home/ADCHome.razor.cs:328` to `:349`, enum at `:99`). Third, the fallback date is a named constant with an explicit warning that it must track the published event date, since a stale value makes the hero date and the countdown visibly jump once the real event loads (`Pages/Home/ADCHome.razor.cs:49`, warning at `:46` to `:48`). `[Rubric §23, Front-End Performance & Rendering]`. The editorial content it renders (the keynote, the eight-track catalog, and the two pre-conference workshops) is held as static records in `ADCHomeContent`: [`KeynoteSpeakerInfo`](#keynotespeakerinfo), [`ConferenceTrackInfo`](#conferencetrackinfo), and [`PreConferenceWorkshopInfo`](#preconferenceworkshopinfo) (`Pages/Home/ADCHomeContent.cs:87`, `:96`, `:104`, data at `:18`, `:36`, and `:65`); the workshop record carries only proper nouns plus a resource-key stem, so its audience and description lines stay localized (`Pages/Home/ADCHomeContent.cs:100` to `:104`). The separate ticketing page for that workshop day is a fixed product fact rather than an event field, and says so where it sits (`Pages/Home/ADCHome.razor.cs:34`, rationale at `:25` to `:30`).

## Routes, navigation, and localized strings

All paths are centralized in [`ConferenceRoutePaths`](#conferenceroutepaths), a static catalogue of literal routes and id-parameterized builder methods (`EventDetails(id)`, `PublicSessionDetails(id)`, `SponsorDetails(id)`, `PartnerDetails(id)`, `ActivityDetails(id)`, `EventFeedbackOrganizer(id)`, and so on) typed against the module's identifier aliases and, except for the two speaker-detail builders, formatted culture-invariantly, so a route change happens in one file (`ConferenceRoutePaths.cs:8` to `:87`, speaker builders at `:20` and `:52`; the partner triple at `:38` to `:40` is what a new area adds here). Three entries in that file are deliberate duplicates of routes **owned by Engagement.UI**, `SponsorVisitLink`, `RoomCheckInLink`, and `SessionLive` (`ConferenceRoutePaths.cs:65`, `:68`, `:76`), because Conference.UI must not reference Engagement.UI: the organizer print surfaces need the first two to encode into a QR, and the speaker dashboard links each session to its live page so a speaker can prepare draft polls ahead of the session; the reasons are recorded inline at `ConferenceRoutePaths.cs:61` to `:64` and `:73` to `:75`. The room link carries the room's check-in code, escaped, when it has one (proof of presence), while a room with no code keeps the bare link its earlier prints used (`:66` to `:71`). `[Rubric §25, Navigation, Routing & Information Architecture]`. The newest public route, `/conference/ai-assistant` (`ConferenceRoutePaths.cs:55`), is [`PublicAiAssistant`](#publicaiassistant) (`Pages/Public/AiAssistant/PublicAiAssistant.razor.cs:20`, route and `[AllowAnonymous]` at `Pages/Public/AiAssistant/PublicAiAssistant.razor:1` to `:3`), which tells an attendee how to use the schedule from an AI assistant (ADR-138): the Conference MCP server's URL with a copy button, the setup steps for Claude Desktop, Claude Code, and ChatGPT connectors, the server's six read-only tools in plain words, and the privacy line, anonymous because the MCP endpoint itself is anonymous and serves public schedule data only (`PublicAiAssistant.razor.cs:9` to `:14`). The tools are listed as resource keys in the order the server declares them (`:28` to `:36`). The URL is configuration (`Mcp:ServerUrl`), never a literal: the Web head forwards it to the WebAssembly client through `/client-config` and the MAUI head embeds the production value, so each environment shows its own gateway's `/mcp` (`:23`, read at `:66`, remarks at `:15` to `:19`), and the Claude Code command is composed from it with a `<url>` placeholder when it is unset (`:53` to `:54`). The copy goes through the device-capability `IClipboardService` with a token tied to the page's lifetime, so a copy that resumes after the reader navigated away sees a cancelled token rather than a disposed source, and a cancelled copy reports nothing (`:46`, `:56` to `:58`, `:84` to `:102`). User-facing strings are **not** inline English: every page injects an `IStringLocalizer<TPage>` in its markup (`Pages/Events/EventList.razor:6`) and resolves labels and snackbar messages through `L["..."]` over co-located `.resx` resource pairs, including enum labels composed as keys (`Pages/Partners/PartnerList.razor.cs:37`). Where a string is deliberately left untranslated (the conference brand name, a postal address, a ticketing URL, the English-only editorial content) the code carries an explicit `// i18n: allow` marker with a reason (`Pages/Home/ADCHome.razor.cs:35`, `:106`, `:110`, `Pages/Home/ADCHomeContent.cs:10` to `:13`). `[Rubric §27, Internationalization & Localization]` assesses externalized strings and culture-aware formatting; this area embodies it under [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html), which superseded the single-locale [ADR-011](https://ivanball.github.io/docs/adr/011-single-locale-i18n.html) ([primer §6](00-primer.md#6-the-34-category-architecture-evaluation-lens)).

## How it all plugs into the shell

Two registration types wire the area in. [`ConferenceUIModule`](#conferenceuimodule) implements Common's [`IUIModule`](group-15-common-ui-framework.md#iuimodule) (the front-end counterpart of the [`IModule`](group-14-module-system-composition.md#imodule) back-end contract): it declares the module's twenty [`NavItem`](group-15-common-ui-framework.md#navitem) entries, whose labels are resource *keys* (`Nav.Schedule`, `Nav.Events`, and so on) resolved by the shared NavMenu at render time against the co-located `ConferenceUIModule.resx` pair (`ConferenceUIModule.cs:31`, `:51` to `:53`). Those twenty split three ways. Six public entries come in the order an attendee uses them: Schedule, Speakers, Activities, Sponsors, Event Info (named for what it opens, because a non-privileged reader is redirected to the current event's page), and AI Assistant (`ConferenceUIModule.cs:56` to `:67`). Three sit in the signed-in user section: My Schedule, which is the public programme behind the `?mine=true` deep link, plus the two `speaker_id`-claim-gated entries, the dashboard and the speaker's own QR (`:71`, `:74`, `:75`). And eleven are Administration entries: Events, Sessions, Speakers, Session Selection, Sponsors, Partners, Activities, Rooms, Categories, Questions, and Feature Flags (`:79` to `:92`). The management entries gate on a `ConferencePermissions` capability rather than a role, the same capability their pages require through `[HasPagePermission]`, so a ContentEditor sees exactly the catalog entries its grant covers and an Organizer sees them all, with `NavItemGuardContractTests` keeping the two in step (`:26` to `:28`); the Feature Flags entry names the `Organizer` role as well as the `AdministrationPermissions.ManageFeatures` capability its endpoints check (`:92`). The module also describes every Administration group of the ADC menu, Conference Day, Program, Attendees and Access, Partners, Setup, and the framework's Notifications last, with the first two expanded, so the whole organizer layout is declared in one place even for the groups other modules fill (`:97` to `:105`, group keys at `:34` to `:49`, summary at `:12` to `:16`). ADC's own General and My Account entries carry negative orders so they sort ahead of the framework's entries at the default order 0 (`:20` to `:23`). It then exposes its assembly so the host can discover the Razor routes (`ConferenceUIModule.cs:107`).

The companion [`DependencyInjection`](#dependencyinjection) extension `AddConferenceUI()` (a C# `extension(IServiceCollection)` member, [primer §4](00-primer.md#c-extensiont-types-read-this-once)) is the one call a host makes (`MMCA.ADC.Conference.UI/DependencyInjection.cs:19`, extension block at `:21`, method at `:27`). It delegates the prologue to Common's `AddUIModule<ConferenceUIModule>()`, which scans the module assembly for every `IEntityService<,>` implementation as scoped and registers the descriptor as a singleton `IUIModule` (`MMCA.ADC.Conference.UI/DependencyInjection.cs:31`), then explicitly registers what a scan cannot infer: the four child-entity services (`:34` to `:37`), the speaker dashboard (`:40`), the two organizer feedback services (`:43`, `:44`), session selection (`:47`), the session-materials service, which is outside the scan for exactly the reason its interface records (`:52`, note at `:49` to `:51`), the framework's feature-flag administration client over the two flag-owning services' endpoints, in display order, so the shared `FeatureFlagAdmin` component on the Feature Flags page lists them as one table and the Web, WebAssembly, and MAUI clients all get it without a per-head registration (`:58` to `:60`, note at `:54` to `:57`), the offline-first schedule service (`:63`), the three lookup services (`:66` to `:68`), and the composite speaker-detail lookup (`:72`). Last, it `TryAdd`s `TimeProvider.System` as a singleton, because the pages' current-event selection, the home countdown, and the event lookup cache all read the clock through `TimeProvider`, yet no UI head registers one (the heads never call `AddInfrastructure`, where the framework's registration lives) and the Engagement UI's own `TryAdd` is skipped when that module is disabled (`:78`, reasoning at `:74` to `:77`). Public share links are *not* registered here: `IPublicLinkBuilder` comes from the framework's own `AddUIShared`, and the MAUI head overrides that registration afterwards so shared links always point at the web app, as the note closing the method records (`MMCA.ADC.Conference.UI/DependencyInjection.cs:80` to `:83`). Because the scan covers the entity services, the partner area arrived with no edit to this file at all, and because the module contributes its own nav and assembly, the shell folds it in with no edit to the shell either. `[Rubric §1, SOLID]` (Open/Closed) and `[Rubric §18, UI Architecture]`. Read the per-type sections that follow for the mechanics of each page, model, and service; the bUnit and Playwright tests that exercise this library live in the testing chapter ([G28](group-29-testing-infrastructure.md)).

### ConferenceRoutePaths
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI` · `MMCA.ADC.Conference.UI/ConferenceRoutePaths.cs:8` · Level 0 · class (static)

- **What it is**: one static class holding every Conference UI route, as `public static readonly string` constants for fixed paths and small factory methods for id-bearing paths. It covers the organizer management routes, the public attendee routes, the speaker surfaces, the two QR landing links, and the feature-flag administration page, so no `@page` directive or `NavigateTo` call has to hard-code a URL.
- **Depends on**: no first-party types. It uses the module's identifier aliases (`EventIdentifierType`, `SessionIdentifierType`, `SpeakerIdentifierType`, `ConferenceCategoryIdentifierType`, `QuestionIdentifierType`, `RoomIdentifierType`, `SponsorIdentifierType`, `PartnerIdentifierType`, `ActivityIdentifierType`) that the Conference Shared project declares as `global using` (see the primer on identifier-type aliases, and [ADR-048](https://ivanball.github.io/docs/adr/048-primitive-identifier-type-aliases.html)), plus `System.Globalization.CultureInfo` (`:1`).
- **Concept introduced: a centralized navigation vocabulary.** [Rubric §25, Navigation and Information Architecture] assesses whether routes form a coherent, role-aware information architecture instead of scattered magic strings; this class is that story in miniature. The paths split into two deliberate namespaces mirroring the module's two audiences: organizers work under bare prefixes (`/events` `:10`, `/sessions` `:14`, `/speakers` `:18`, `/conferencecategories` `:22`, `/questions` `:26`, `/rooms` `:30`, `/sponsors` `:34`, `/partners` `:38`, `/activities` `:42`) while attendees work under a `/conference/...` prefix (`PublicSessions` `:47`, `PublicEvents` `:48`, `PublicSpeakers` `:51`, `PublicSponsors` `:53`, `PublicActivities` `:54`, `PublicAiAssistant` `:55`). Detail routes are methods rather than constants because they interpolate a typed id: `EventDetails(EventIdentifierType id)` (`:12`) builds `/events/{id}` with `string.Create(CultureInfo.InvariantCulture, ...)` so an integer id can never be formatted with a culture-specific group separator. [Rubric §27, Internationalization] shows up here as the negative case: URLs are the one place culture-aware formatting must be suppressed.
- **Walkthrough**: the file is a flat list grouped by entity, each group contributing a list route, a create route, and a details factory: events (`:10-12`), sessions (`:14-16`), speakers (`:18-20`), conference categories (`:22-24`), questions (`:26-28`), rooms (`:30-32`), sponsors (`:34-36`), partners (`:38-40`), activities (`:42-44`). The public attendee block follows (`:46-55`), and it carries two detail factories of its own, `PublicEventDetails` (`:49`) and `PublicSessionDetails` (`:50`), so an attendee-facing deep link never borrows an organizer route; it ends with `PublicAiAssistant` (`:55`), the page that explains how to reach the public schedule from an AI assistant. Then the speaker surfaces `SpeakerDashboard` and `SpeakerQr` (`:58-59`), the two QR self-service links, the session live link, the organizer feedback factories, the selection dashboard, and the feature-flag page.
  - **The partners routes follow the same shape as every other organizer entity** (`:38-40`): `Partners`, `PartnerCreate`, and `PartnerDetails(PartnerIdentifierType id)`, inserted between sponsors and activities so the entity list stays alphabetically adjacent to its neighbor in both the route file and [ConferenceUIModule](#conferenceuimodule)'s nav list.
  - **The two QR links are deliberate duplicates** (`:65-71`). `SponsorVisitLink` (`:65`) and `RoomCheckInLink` (`:68-71`) build `/engage/sponsors/{id}` and `/engage/rooms/{id}`, but those two pages are owned by Engagement.UI. The comment (`:61-64`) records the reason: Conference.UI must not reference Engagement.UI, yet the organizer print surfaces need the URL to encode into a QR code, and [EngagementRoutePaths](group-22-engagement-module.md#engagementroutepaths) duplicates a Conference session route the same way. Both are consumed by a `QrCodeButton` on the sponsor and room detail pages (`MMCA.ADC.Conference.UI/Pages/Sponsors/SponsorDetail.razor:73`, `MMCA.ADC.Conference.UI/Pages/Rooms/RoomDetail.razor:64`).
  - **The room link optionally carries a proof-of-presence code** (`:68-71`, comment `:66-67`). `RoomCheckInLink(RoomIdentifierType id, string? checkInCode = null)` appends `?code=` with the value passed through `Uri.EscapeDataString` when the room has a check-in code, and returns the bare `/engage/rooms/{id}` link when it does not, so a room with no code yet keeps the link its earlier prints used. The room detail page passes the room's code (`RoomDetail.razor:64`).
  - **The session live link is a third deliberate duplicate** (`:76`, comment `:73-75`). `SessionLive(SessionIdentifierType id)` builds `/conference/sessions/{id}/live`, a page owned by Engagement.UI (`EngagementRoutePaths.SessionLive`). The comment records that the speaker dashboard links each session to it so a speaker can prepare draft polls ahead of the session, while attendees keep entering it from Happening Now.
  - **Feedback routes nest under their parent entity**: `EventFeedbackOrganizer` gives `/events/{id}/feedback` and `SessionFeedbackOrganizer` gives `/sessions/{id}/feedback` (`:79-80`), so the URL itself expresses the ownership hierarchy. `SessionSelectionDashboard` follows (`:83`), and `FeatureFlags` (`/feature-flags`, `:86`) closes the file: the one organizer page that lists every service's flags in one table, per its comment (`:85`) and [ADR-031](https://ivanball.github.io/docs/adr/031-feature-flag-management.html).
  - Two factories differ from the rest: `SpeakerDetails` (`:20`) and `PublicSpeakerDetails` (`:52`) use plain interpolation rather than `string.Create(CultureInfo.InvariantCulture, ...)`, because `SpeakerIdentifierType` is a `Guid` whose `ToString()` is already culture-invariant.
- **Why it's built this way**: if the admin prefix ever moves (say `/events` becomes `/admin/events`), editing the one constant propagates the change to every navigation call, with no grep-and-replace and no risk of a stale link. Keeping the parameterized routes as methods typed against the identifier aliases means a wrong-entity id is a compile error, not a 404.
- **Where it's used**: every Conference UI Blazor page's `@page` directive and `NavigationManager.NavigateTo` call, the "see all sponsors" link on the landing page (`ADCHome.razor:369`), the `NavItems` collection in [ConferenceUIModule](#conferenceuimodule) (`ConferenceUIModule.cs:53-93`), and even one Engagement page, which links back to `PublicSponsors` (`MMCA.ADC.Engagement.UI/Pages/CheckIns/Sponsors/SponsorVisit.razor:57`).

### IanaTimeZoneAttribute
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Events` · `MMCA.ADC.Conference.UI/Pages/Events/IanaTimeZoneAttribute.cs:30` · Level 0 · sealed class (`ValidationAttribute`)

- **What it is**: a client-side DataAnnotations rule that a string is a valid IANA time zone identifier (for example `America/New_York`), rather than any free-form text. An empty or whitespace value passes (`:43-46`), so it composes with `[Required]` rather than duplicating it.
- **Depends on**: `System.ComponentModel.DataAnnotations` (`ValidationAttribute`, `ValidationResult`, `ValidationContext`) and `System.TimeZoneInfo` (externals only, no first-party types).
- **Concept introduced: validating client-side against the same authority the runtime trusts.** `IsValid` (`:39-55`) does not maintain its own list of legal identifiers; it calls `TimeZoneInfo.TryFindSystemTimeZoneById` (`:48`), the same lookup the .NET runtime itself uses to resolve a zone. That keeps the client rule and the server's actual interpretation of the value in permanent agreement, at the cost of the rule depending on the OS's installed time zone database rather than a fixed, portable list. `[Rubric §24, Forms, Validation and UX Safety]` assesses whether a form rejects only truly illegal input; this does, because "illegal" is defined by the same authority that will later parse the value.
- **Walkthrough**: the constructor (`:33-36`) seeds a default English message. `IsValid` (`:39-55`) guards the null `ValidationContext` with `ArgumentNullException.ThrowIfNull` (`:41`), returns success on anything that is not a non-empty string (`:43-46`), returns success when `TryFindSystemTimeZoneById` finds the zone (`:48-51`), and otherwise builds a `ValidationResult` carrying `ErrorMessage` against the failing member name (`:53-54`).
- **Why it's built this way**: [EventFormModel](#eventformmodel)'s `TimeZone` property already carries `[Required]`; layering this attribute on top rejects a syntactically present but meaningless value (`"Nowhere"`) before the record ever reaches the server, where the same check would otherwise run for the first time.
- **Where it's used**: [EventFormModel](#eventformmodel)`.TimeZone` (`MMCA.ADC.Conference.UI/Pages/Events/EventFormModel.cs:54`), resolved at render time through the page's `IStringLocalizer` per ADR-027.

### SessionizeCodeAttribute
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Events` · `MMCA.ADC.Conference.UI/Pages/Events/SessionizeCodeAttribute.cs:23` · Level 1 · sealed class (`ValidationAttribute`)

- **What it is**: a client-side DataAnnotations rule that an event's optional Sessionize import code contains only letters, digits, underscores, and hyphens. Like [IanaTimeZoneAttribute](#ianatimezoneattribute), an empty or whitespace value passes, so it composes with the field being optional rather than required.
- **Depends on**: `System.ComponentModel.DataAnnotations` (externals), plus the first-party `SessionizeCodeFormat` helper (`:41`) that owns the actual character-class check.
- **Concept introduced: the attribute as a thin DataAnnotations adapter over a plain format check.** The attribute itself holds no regular expression or character-class logic; it delegates to `SessionizeCodeFormat.IsValid(code)` (`:41`) and only translates the answer into a `ValidationResult`. That keeps the format rule reusable outside DataAnnotations (for example from a non-Blazor caller) while still surfacing it as a normal form attribute here. `[Rubric §15, Best Practices and Code Quality]`: the format rule has exactly one implementation, which this attribute wraps rather than duplicates.
- **Walkthrough**: the constructor (`:26-29`) seeds the default message ("may contain only letters, digits, underscores and hyphens"). `IsValid` (`:32-48`) guards the null context (`:34`), passes on anything that is not a non-empty string (`:36-39`), passes when `SessionizeCodeFormat.IsValid` accepts the code (`:41-44`), and otherwise returns a `ValidationResult` against the failing member (`:46-47`).
- **Why it's built this way**: the Sessionize import code is embedded in a URL the server builds when refreshing an event, so rejecting an unsafe character client-side avoids a round trip that the server would reject for the same reason.
- **Where it's used**: [EventFormModel](#eventformmodel)`.SessionizeCode` (`MMCA.ADC.Conference.UI/Pages/Events/EventFormModel.cs:59`).

### ConferenceUIModule
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI` · `MMCA.ADC.Conference.UI/ConferenceUIModule.cs:31` · Level 3 · class (sealed)

- **What it is**: the Conference module's UI descriptor, and the one place the whole ADC organizer menu layout is declared. It contributes the public programme entries (Schedule, Speakers, Activities, Sponsors, Event info, AI assistant), the signed-in My Schedule entry, the claim-gated speaker Dashboard and QR page, and the management entries (Events, Sessions, Speakers, Session Selection, Sponsors, Partners, Activities, Rooms, Categories, Questions, Feature Flags); it describes every Administration group of the menu, including groups other modules fill; and it exposes its assembly so the host can discover the module's routable Blazor components.
- **Depends on**: [IUIModule](group-15-common-ui-framework.md#iuimodule) (the contract it implements), [NavItem](group-15-common-ui-framework.md#navitem), [NavGroup](group-15-common-ui-framework.md#navgroup) and [NavSection](group-15-common-ui-framework.md#navsection) (the nav vocabulary from `MMCA.Common.UI.Common`), [ConferencePermissions](group-17-conference-domain.md#conferencepermissions) (the capability each management entry requires), [AdministrationPermissions](group-08-auth.md#administrationpermissions) (`ManageFeatures`), [RoleNames](group-24-identity-module.md#rolenames) (the `Organizer` role string) and [ClaimNames](group-24-identity-module.md#claimnames) (`SpeakerId`), [ConferenceRoutePaths](#conferenceroutepaths) (the URLs), plus MudBlazor `Icons` and `System.Reflection.Assembly` (externals) and the co-located `ConferenceUIModule.resx` / `ConferenceUIModule.es.resx` pair.
- **Concept introduced: the modular-UI descriptor, the front-end analogue of `IModule`.** [Rubric §18, UI Architecture and Component Design] assesses whether UI is composed from cohesive, self-describing modules rather than a hard-coded master shell; a module declaring its own menu is exactly that, and it is the Open/Closed half of [Rubric §1, SOLID]: enabling a module adds its navigation with no edit to the shell. [Rubric §25, Navigation and Information Architecture] is served because the items are role- and claim-aware and grouped into sections. [Rubric §11, Security] applies with an important caveat: hiding a nav item is UX only. The services still enforce authorization server-side, so the claim, role and permission here are not the security boundary. What the class does guarantee is that each management entry gates on the same `ConferencePermissions` capability its page requires through `[HasPagePermission]` (for example `Pages/Events/EventList.razor:2`), so a ContentEditor sees exactly the catalog entries its grant covers and an Organizer sees them all; the class remarks name `NavItemGuardContractTests` as the test that keeps the two in step. Per [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) the `Title` and `Group` strings are resource *keys*, not literals: `typeof(ConferenceUIModule)` in the `TitleResource` position on every item tells the shared NavMenu to resolve them against the co-located `.resx` at render time, which the file's own comment records (`:51-52`). The record's own documentation adds the failure mode (`MMCA.Common.UI/Common/NavItem.cs:14-18`): a key the resource type does not declare renders as the raw string, so a not-yet-translated entry is legible rather than blank.
- **Walkthrough**: the class opens with five public group-key constants, `GroupConferenceDay`, `GroupProgram`, `GroupAttendeesAccess`, `GroupPartners` and `GroupSetup` (`:34-46`), plus a private `GroupNotifications` (`:49`) that repeats the framework's own key for its Push Notifications entry. The keys are public because the Engagement and Identity UI modules place their entries in these groups (`EngagementUIModule.cs`, `IdentityUIModule.cs`). `NavItems` (`:53-93`) is an `IReadOnlyList<NavItem>` initialized with a collection expression, twenty items in four tiers. Ordering follows the class remarks: ADC's own General and My Account entries carry negative `Order` values so they sort ahead of entries that keep the default 0 (the framework's Notification Inbox, the MAUI head's Device Settings), and inside Administration every entry sits in a group and is ordered within it.
  - **Public** (`:56-67`): six items for everyone, anonymous included, in the order an attendee uses them: `Nav.Schedule` (`PublicSessions`, `Order = -50`), Speakers (-40), Activities (-30), Sponsors (-20), `Nav.EventInfo` (`PublicEvents`, -10, named for what it opens because a non-privileged reader is redirected to the current event's page, comment `:61-62`), and `Nav.AiAssistant` (`PublicAiAssistant`, -5), the last General entry and still ahead of the framework's order-0 entries (comment `:65-66`). They carry no role, permission or `Section`, so they default to `NavSection.General`.
  - **Signed-in user** (`:71`): `Nav.MySchedule` points at `PublicSessions + "?mine=true"`, the public programme filtered to the caller's bookmarks (the same deep link the MAUI quick action opens), with `Section: NavSection.User` and `Order = -80`.
  - **Speaker** (`:74-75`): `Nav.SpeakerDashboard` and `Nav.SpeakerQr`, both carrying `RequiredClaim: ClaimNames.SpeakerId` and `Section: NavSection.User`, so they appear only for a user whose token links them to a speaker record and they render in the user menu rather than the main list.
  - **Administration** (`:79-92`): eleven items with `Section: NavSection.Admin`. The ten management entries each carry `RequiredPermission:` the matching `ConferencePermissions` capability (`EventsManage`, `SessionsManage`, and so on) and a group with an in-group order: Program holds Events, Sessions, Speakers and Session Selection (`:79-82`), Partners holds Sponsors, Partners and Activities (`:83-85`), Setup holds Rooms, Categories and Questions (`:86-88`). Per the comment (`:77-78`) they use their own icons (`EditCalendar`, `ViewAgenda`, `Mic`, `Storefront`, `LocalActivity`), distinct from the public entries of the same name. `Nav.FeatureFlags` (`:92`) closes Setup at order 4: the page is Organizer-gated, so the item carries `RoleNames.Organizer` and also states the capability its endpoints check, `AdministrationPermissions.ManageFeatures` (comment `:90-91`).
  - `NavGroups` (`:97-105`) is the organizer layout as six [NavGroup](group-15-common-ui-framework.md#navgroup) records, each with a key, an icon and an order: Conference Day (1) and Program (2) start expanded because they are the two an organizer opens most, Attendees and Access (3), Partners (4) and Setup (5) start collapsed, and the framework's Notifications group comes last (6), per the comment (`:95-96`).
  - `Assembly` (`:107`) returns `typeof(ConferenceUIModule).Assembly` so the host's Blazor router can discover this library's routable components. "Speakers", "Sponsors" and "Activities" each appear twice in the list, once public and once in Administration, differing in route, icon and gating: the same label serves two audiences with two destinations.
- **Why it's built this way**: mirroring the backend [IModule](group-14-module-system-composition.md#imodule) pattern on the UI side keeps the app extensible. A host that boots without the Conference module simply has no conference nav and no conference routes, with no conditional code anywhere in the shell. The class also leaves `AppBarComponentTypes` and `LayoutComponentTypes` at their interface defaults (`MMCA.Common.UI/Common/Interfaces/IUIModule.cs:31-42`): Conference contributes no app-bar badge and no root overlay.
- **Where it's used**: registered as a singleton `IUIModule` by this module's [DependencyInjection](#dependencyinjection) through `AddUIModule<ConferenceUIModule>()` (`DependencyInjection.cs:31`, implemented at `MMCA.Common.UI/DependencyInjection.cs:499-509`) and aggregated by the shared UI navigation builder in [group 15](group-15-common-ui-framework.md#iuimodule).

### EventFormModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventFormModel.cs:27` · Level 3 · abstract class (form model)

- **What it is**: the editable shape of a conference event, declared once and bound by two different
  screens: the organizer create page and the detail page's inline editor. It is a plain
  DataAnnotations-decorated class with no Blazor, no service, and no MudBlazor reference.
- **Depends on**: [`EventDTO`](group-17-conference-domain.md#eventdto) for every length cap and
  [`QuestionModerationDefault`](group-17-conference-domain.md#questionmoderationdefault) for the
  moderation field (`MMCA.ADC.Conference.Shared.Events`, line 2), plus
  [`AbsoluteUrlAttribute`](group-15-common-ui-framework.md#absoluteurlattribute) from
  `MMCA.Common.UI.Validation` (line 4), [`OptionalEmailAttribute`](group-15-common-ui-framework.md#optionalemailattribute)
  from the same namespace, and the co-located
  [`IanaTimeZoneAttribute`](#ianatimezoneattribute) and [`SessionizeCodeAttribute`](#sessionizecodeattribute).
  Externals: `System.ComponentModel.DataAnnotations` (`Required`, `MaxLength`).
- **Concept introduced, the shared form model as the single declaration of a form's rules.** A Blazor
  form can end up declaring its rules in three places at once: on the DTO, on each `MudTextField`'s
  `Required` / `RequiredError` / `MaxLength` attributes, and again in a hand-written check inside the
  submit handler. This type collapses the first two. Each property carries its own
  `[Required]` / `[MaxLength]` / `[OptionalEmail]` / `[AbsoluteUrl]` (lines 44-94), and two of the
  properties add a format rule of their own:
  [`IanaTimeZoneAttribute`](#ianatimezoneattribute) on `TimeZone` (line 54) and
  [`SessionizeCodeAttribute`](#sessionizecodeattribute) on `SessionizeCode` (line 59). The pages bridge
  MudBlazor to them through
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation)`.For` rather than repeating a rule
  per field. The two `ErrorMessage` resource keys that name a missing value are hoisted to consts,
  `NameRequiredKey` (line 34) and `TimeZoneRequiredKey` (line 41), so the model's rule and the field's
  own `RequiredError` affordance quote the same key instead of two string literals that can drift.
  Every other `ErrorMessage` is a bare resource key too, resolved at render time by the page's
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator)
  wrapped around that page's `IStringLocalizer` (ADR-027,
  `Website/docs-src/adr/027-multi-locale-i18n.md`).
  `[Rubric §24, Forms, Validation & UX Safety]` assesses whether a form can express only legal input and
  says why in place: the caps here are not invented, they are `EventDTO.NameMaxLength` and its siblings
  (lines 45, 49, 55, 60, 70, 75, 79, 84, 89, 94), so the client rejects exactly what the server column
  would reject.
  `[Rubric §15, Best Practices & Code Quality]` assesses whether one change lands in one place: adding a field to the
  event form means one property here plus one control in the shared `EventFormFields` component, and both
  screens get it.
  `[Rubric §27, Internationalization]`: no message is a literal, every one is a key (ADR-011,
  `Website/docs-src/adr/011-single-locale-i18n.md`, revisited by ADR-027).
- **Walkthrough**
  - Two resource-key consts (lines 34, 41) for the required-value messages.
  - Ten annotated text properties (lines 44-95): `Name` and `TimeZone` are required and non-nullable with
    `string.Empty` defaults; the eight optional ones are nullable. `TimeZone` also carries
    `[IanaTimeZone]` (line 54) so a value that is present but not a real zone identifier is rejected
    before it reaches the server, and the optional `SessionizeCode` carries `[SessionizeCode]` (line 59)
    for the same reason. `OrganizerContactEmail` adds `[OptionalEmail]` (line 83), the framework attribute that validates the address only when one is entered, and `VenueMapUrl`,
    `SponsorshipPacketUrl`, and `TicketingUrl` all add `[AbsoluteUrl]` (lines 74, 88, 93), the framework
    attribute that rejects a relative or scheme-less URL.
  - One protected helper, `SessionizeCodeOrNull` (line 67): the code as a request sends it. A cleared
    field (which the text field reports as an empty string) or white space becomes `null`, so any number
    of events can carry no code (the doc comment, lines 63-66, tags it O-09). Both concrete models post
    the code through it rather than through the raw property.
  - Three unannotated properties (lines 98, 101, 104): `StartDate`, `EndDate`, and
    `QuestionModerationDefault`. The class doc (lines 19-24) is explicit that this is deliberate:
    DataAnnotations cannot express a date-range rule or a picker's required affordance, so the pickers
    keep their own required markup and the pages keep the cross-field date check, but the values still
    live on the one model rather than as loose page fields.
- **Why it's built this way**: the create page and the detail editor edit the same thing, so a value one
  accepts must be a value the other accepts. Making the model abstract and letting the two concrete
  models add only their save shape (see [`EventCreateModel`](#eventcreatemodel) and
  [`EventEditModel`](#eventeditmodel)) makes that guarantee structural instead of a convention someone
  has to remember.
- **Where it's used**: [`EventCreateModel`](#eventcreatemodel) and [`EventEditModel`](#eventeditmodel)
  derive from it; [`EventCreate`](#eventcreate) and [`EventDetail`](#eventdetail) bind an instance to the
  shared `EventFormFields` component
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventFormFields.razor`).

### EventCreateModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventCreateModel.cs:11` · Level 4 · sealed class (form model)

- **What it is**: the create-side concrete of [`EventFormModel`](#eventformmodel). It adds exactly two
  things to the shared base: the time zone a new event opens on, and the method that turns the entered
  values into the DTO the create posts.
- **Depends on**: [`EventFormModel`](#eventformmodel) and
  [`EventDTO`](group-17-conference-domain.md#eventdto) (line 1). No services, no Blazor.
- **Concept introduced, the model owns the save shape.** The recurring alternative is a page handler that
  news up a DTO inline from a dozen backing fields. Moving that into `ToNew` means the "what a create
  posts" decision is one readable object initializer instead of a paragraph inside an `async Task`, and
  it is unit-testable without a renderer. `[Rubric §14, Testability]` assesses whether behavior can be
  exercised without its host: this class has no Blazor surface at all.
  `[Rubric §18, UI Architecture & Component Design]`: the code-behind keeps orchestration (validate,
  post, navigate) and delegates shape.
- **Walkthrough**
  - The parameterless constructor (line 14) seeds `TimeZone = "America/New_York"`, the conference's home
    zone, so the common case needs no edit. That is the entire create-specific default.
  - `ToNew()` (lines 25-42) builds an [`EventDTO`](group-17-conference-domain.md#eventdto) with
    **`Id = default`** (line 28), converts the two `DateTime?` pickers with `DateOnly.FromDateTime`
    (lines 31-32), copies nine text fields across as entered, sends the tenth, the Sessionize code,
    through the base's `SessionizeCodeOrNull` (line 34) so a blank field posts no code rather than an
    empty string, and hard-codes `IsPublished = false` (line 41).
    The null-forgiving `StartDate!.Value` is safe because the page runs its date guards first; the
    `<remarks>` (lines 21-24) says exactly that.
  - Note what `ToNew` does **not** carry: `QuestionModerationDefault` is on the base but is not written
    into the created DTO, so a new event takes whatever default the server applies. Only
    [`EventEditModel`](#eventeditmodel) posts it.
- **Why it's built this way**: `Id = default` hands identifier assignment to the server, and the
  unpublished default exists so an organizer can fill in venue details and refresh from Sessionize before
  anything is publicly visible. Publishing is a separate deliberate gesture on
  [`EventDetail`](#eventdetail).
- **Where it's used**: instantiated as the `_model` field of [`EventCreate`](#eventcreate)
  (`.../Pages/Events/EventCreate.razor.cs:37`) and consumed by its `CreateEventAsync`
  (`.../Pages/Events/EventCreate.razor.cs:60-61`).

### EventEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventEditModel.cs:11` · Level 4 · sealed class (form model)

- **What it is**: the edit-side concrete of [`EventFormModel`](#eventformmodel), used by
  [`EventDetail`](#eventdetail)'s inline editor. It is a round trip in two methods: `LoadFrom` fills the
  editor from the loaded event, `ToUpdated` produces the DTO the update posts.
- **Depends on**: [`EventFormModel`](#eventformmodel) and
  [`EventDTO`](group-17-conference-domain.md#eventdto) (line 1).
- **Concept introduced, shadow editing through a model instead of shadow fields.** The live loaded
  `EventDTO` is never mutated: opening the editor copies it into this model, and only a validated save
  produces a new DTO. Because both directions are one method, a newly added property cannot be carried by
  one path and dropped by the other, which is exactly the failure mode a field-by-field transcription in
  the page invites (`LoadFrom` doc, lines 14-15).
  `[Rubric §8, Data Architecture]` assesses whether concurrency is handled deliberately: `ToUpdated`
  re-sends the loaded `RowVersion` (line 55), the client half of the optimistic-concurrency token in
  `Website/docs-src/adr/035-optimistic-concurrency.md`, so a stale edit is rejected rather than silently
  overwriting a concurrent one.
  `[Rubric §11, Security]` assesses whether a client can move state through a path it should not:
  `IsPublished` is copied straight off the source (line 68), never off the form, so the edit form
  structurally cannot publish or unpublish.
- **Walkthrough**
  - `LoadFrom(EventDTO source)` (lines 18-35): `ArgumentNullException.ThrowIfNull` (line 20), then copies
    the ten text fields, converts the two `DateOnly` values back to `DateTime` at `TimeOnly.MinValue`
    for the pickers (lines 24-25), and copies `QuestionModerationDefault` (line 34).
  - `ToUpdated(EventDTO source)` (lines 48-71): builds a new `EventDTO` carrying identity and concurrency
    from the source (`Id` line 54, `RowVersion` line 55, `IsPublished` line 68), the edited text and
    dates from the model, and the edited `QuestionModerationDefault` (line 69). The Sessionize code goes
    out through the base's `SessionizeCodeOrNull` (line 61), so clearing the field removes the code
    instead of posting an empty string; `LoadFrom` copies the stored code back unchanged (line 27).
    Same null-forgiving date access, same `<remarks>` justification (lines 44-47).
  - The class doc (lines 8-9) records the deliberate omission: no published flag on the form, because
    publishing and unpublishing are their own buttons.
- **Why it's built this way**: an update endpoint reads a full DTO, so something must write every
  property; doing it in one place is the only way to keep the read path and the write path in agreement
  as fields are added.
- **Where it's used**: the `_model` field of [`EventDetail`](#eventdetail)
  (`.../Pages/Events/EventDetail.razor.cs:75`), driven by its `StartEditingAsync`
  (`.../Pages/Events/EventDetail.razor.cs:130`, `LoadFrom` at line 139) and `SaveChangesAsync`
  (`.../Pages/Events/EventDetail.razor.cs:167`, `ToUpdated` at line 198).

### EventCreate

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventCreate.razor.cs:13` · Level 6 · class (Blazor code-behind)

- **What it is**: the organizer form that creates a conference event. It binds an
  [`EventCreateModel`](#eventcreatemodel) to the shared `EventFormFields` block, runs a date-range
  pre-check, posts the record unpublished through the framework's create-page base, and redirects to the
  new event's detail page. It is the place where the Conference create-form shape is taught.
- **Depends on**: [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) (`@inherits`,
  `.../Pages/Events/EventCreate.razor:7`) and its
  [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions) (line 67);
  [`IEventUIService`](#ieventuiservice) (line 15),
  [`EventCreateModel`](#eventcreatemodel) (line 37),
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) plus
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator)
  (line 33), and [`ConferenceRoutePaths`](#conferenceroutepaths). The toast service, the form reference,
  and the `IsSaving` / `IsDirty` / `SaveResult` state all come from the base
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs:24-39`).
  Externals: Blazor (`[Inject]`, `NavigationManager`, `OnInitialized`), MudBlazor (`MudForm`,
  `BreadcrumbItem`, `Icons.Material.Filled.Home`), the `UnsavedChangesGuard`, `EventFormFields`, and
  `ErrorSummary` components wired in the template (`.../Pages/Events/EventCreate.razor:11, 27, 42`),
  and the `IStringLocalizer<EventCreate>` the template injects as `L`
  (`.../Pages/Events/EventCreate.razor:6`).
- **Concept introduced, the create form over a shared create-page base.** Every Conference page is a
  `.razor` template plus a `.razor.cs` partial; on a create page the partial holds only what is specific
  to the entity, because [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) owns the
  submit lifecycle every create page repeats. The page contributes four things:
  1. **Model-declared validation**: `OnInitialized` builds one delegate,
     `ModelValidation.For(_model, new DataAnnotationsModelValidator(L))` (line 33), and the template
     hands that single delegate to every field on `EventFormFields`
     (`.../Pages/Events/EventCreate.razor:27`). No `Required` or `MaxLength` is written in markup; the
     rules live on [`EventFormModel`](#eventformmodel) and the `ErrorMessage` keys are resolved through
     `L` (ADR-027).
  2. **A pre-check for the rules DataAnnotations cannot express**: `PreCheckDateRange` (lines 48-56)
     returns a localized message when either date is missing (`Validation.DateRangeRequired`) or the end
     precedes the start (`Validation.EndDateBeforeStart`), and `null` otherwise. Its doc comment
     (lines 43-47) records that it mirrors the server rule (`EventValidationRules`) so the organizer sees
     it without a round trip.
  3. **The save and the success step**: `CreateEventAsync` (lines 60-67) is one call to the base's
     `SubmitAsync`, passing the save delegate `ct => EventService.AddAsync(_model.ToNew(), ct)` (line 61),
     the success callback that toasts `Snackbar.Created` and navigates to
     `ConferenceRoutePaths.EventDetails(created.Id)` (lines 64-65), and
     `new CreateSubmitOptions { Localizer = L, PreCheck = PreCheckDateRange }` (line 67).
  4. **Dirty tracking in markup**: the template passes the base's `MarkDirty` to `EventFormFields` as
     `OnFieldChanged` (`.../Pages/Events/EventCreate.razor:28`) and feeds `IsDirty` to the
     `UnsavedChangesGuard` (`.../Pages/Events/EventCreate.razor:11`).

  The base's `SubmitAsync` (`.../Pages/Common/CreatePageBase.cs:53-110`) is the sequence the page does
  not write: it returns early when there is no form or a save is already running (`:61`), clears
  `SaveResult` (`:67`), validates the form and warns with `ErrorMessages.ValidationError` (`:68-72`),
  toasts the pre-check message and stops when there is one (`:75-80`), then saves with the base's
  `PageToken` (`:85`). On success it clears `SaveResult` and `IsDirty` before invoking the callback
  (`:86-91`), so the guard does not block the page's own redirect. On failure it keeps the result in
  `SaveResult` for the template's `ErrorSummary` and, since `ToastOnFailure` defaults to true
  (`.../Pages/Common/CreateSubmitOptions.cs:20`), notifies through `NotifyOnFailure(Toast, Localizer)`
  (`:94-98`); the page's comment (lines 58-59) gives the reason for the inline copy, the snackbar can
  time out while the reader is still reading the form. `OperationCanceledException` returns `false`
  (`:102-105`) and `IsSaving` is cleared in `finally` (`:106-109`). Cancellation on disposal comes from
  the base's own parent, `CancellablePageBase` (`.../Pages/Common/CreatePageBase.cs:21`), so this page
  declares no `CancellationTokenSource` and no `Dispose`.
  `[Rubric §24, Forms, Validation & UX Safety]` assesses client validation, unsaved-change protection,
  and safe submits: this page validates before posting, tracks dirty state, and guards navigation away.
  `[Rubric §18, UI Architecture & Component Design]`: the code-behind holds the entity-specific parts,
  the base holds the submit lifecycle, the model holds rules and shape, the shared field component holds
  markup.
  `[Rubric §11, Security]`: the route requires the `EventsManage` capability via
  `@attribute [HasPagePermission(ConferencePermissions.EventsManage)]`
  (`.../Pages/Events/EventCreate.razor:2`).
  `[Rubric §27, Internationalization]`: every label, breadcrumb, and toast reads through `L` (for example
  `L["Snackbar.Created"]`, line 64), per ADR-011 and ADR-027.
- **Walkthrough**
  - `OnInitialized` (lines 22-34) builds the three-item breadcrumb trail (Home, the events list, a
    disabled "Create" leaf, lines 25-30) and wires the validation delegate (line 33).
  - `_model` (line 37) is a single `EventCreateModel`, whose constructor already seeded the time zone;
    the page keeps no per-field backing state of its own.
  - `CreateEventAsync` (lines 60-67) hands the whole submit to the base, as described above; the
    navigation uses the id the server returned.
  - `NavigateToList` (line 69) is the cancel path back to `/events`.
  - The template's `ErrorSummary` (`.../Pages/Events/EventCreate.razor:42`) takes both the base's
    `SaveResult` and `Form?.Errors` and collapses duplicates: its own comment (from line 37) notes
    MudBlazor validates a `For`-bound field through the model annotations as well as through the shared
    delegate, so one empty field can report the same rule twice, once localized and once as the bare key.
    Resolving every entry and de-duplicating leaves one wording per broken rule.
- **Why it's built this way**: a new event starts unpublished so an organizer can complete venue details
  and refresh from Sessionize before anything is publicly visible; publishing is a separate deliberate
  action on [`EventDetail`](#eventdetail). Binding the same `EventFormFields` block that the detail
  editor binds is what makes "a value the create page accepts is a value the detail page accepts" true by
  construction rather than by review, and leaving the submit lifecycle to `CreatePageBase` keeps the
  validate, pre-check, save, notify, and cancel steps identical on every create page.
- **Where it's used**: the `/events/create` route (`.../Pages/Events/EventCreate.razor:1`), reached from
  [`EventList`](#eventlist)'s create button; on success it hands off to [`EventDetail`](#eventdetail).
  Tests: `EventCreateTests` under `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Events/`.

### EventList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventList.razor.cs:16` · Level 6 · class (Blazor code-behind)

- **What it is**: the organizer browse page for events: a server-paged, server-sorted grid on desktop, an
  infinite-scroll card list on mobile, with a name search, a delete-with-confirmation action, and
  navigation into create and detail. It is the simplest inheritor of the shared list base and the place
  where the Conference list-page shape is taught.
- **Depends on**: extends
  [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) over
  [`EventDTO`](group-17-conference-domain.md#eventdto) (line 16) and injects
  [`IEventUIService`](#ieventuiservice) (line 21). The template is one
  [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem)
  (`.../Pages/Events/EventList.razor:10-96`), which hosts the grid, the
  [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem), and
  the delete dialog. It also uses
  [`ListPageActions`](group-15-common-ui-framework.md#listpageactions) (line 67),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (line 73), and
  [`ConferenceRoutePaths`](#conferenceroutepaths). The toast service, the `IsMobile` flag, and the
  `ReloadActiveLayoutAsync` and `MobilePageFetcher` helpers come from the base.
- **Concept introduced, the two-layout list page over one shared base and one shell.** A Conference list
  page is short because everything hard lives in
  [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) and the
  layout lives in [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem). The
  derived page supplies five things and nothing else:
  1. **A shell reference**: `_shell` captured via `@ref` (line 24), surfaced to the base through the
     overridden `GridRef` (`_shell?.Grid`, line 25) and `MobileListRef` (`_shell?.MobileList`, line 26),
     which the base needs to restore rows-per-page and to reach the live layout.
  2. **Filter persistence**: `SaveFilters` / `RestoreFilters` (lines 30-34) write and read the page's own
     search string, and the base persists them so filters survive navigation, refresh, and a shared link.
     `[Rubric §25, Navigation & Information Architecture]`.
  3. **One fetch for both layouts**: `FetchEventsAsync` (lines 46-48) is the single call to
     `EventService.GetPagedAsync`, and `ApplyFilters` (lines 53-57) appends `Name contains <search>` when
     the search is not blank. `LoadServerData` (lines 50-51) hands both to the base's
     `LoadServerDataAsync`, which owns cancellation-token resetting, page-index conversion, sort
     extraction, the `IsLoading` and `LoadFailed` flags, and uniform error reporting.
  4. **A mobile fetch from the same parts**: `FetchMobilePage` (lines 60-61) is
     `MobilePageFetcher(FetchEventsAsync, ApplyFilters, "Name")`, so the card list, which pages by "load
     more" instead of a pager and sorts by `Name`, reuses the grid's fetch and filter rather than
     repeating them. `[Rubric §22, Responsive & Cross-Browser]`: the shell renders two genuinely different
     layouts off the base's `IsMobile` flag rather than reflowing one grid
     (`.../Pages/Events/EventList.razor:14`).
  5. **Actions**: `DeleteEventAsync` (lines 66-74) delegates the confirm, delete, toast, and reload
     sequence to
     [`ListPageActions`](group-15-common-ui-framework.md#listpageactions)`.DeleteWithConfirmationAsync`
     against the shell's `DeleteDialog`, and `ReloadActiveLayoutAsync` (lines 36-37) passes the shell's
     mobile list to the base helper of the same name, which refreshes whichever layout is live.
  The failure path is worth noting: when a fetch fails the base sets `LoadFailed`, and the template hands
  it, with `EmptyConfirmed`, to the shell (`.../Pages/Events/EventList.razor:16`), so a failed load is
  reported as a failure rather than as an empty list that reads as "no events".
  `[Rubric §19, State Management & Data Flow]`.
  Data access follows `Website/docs-src/adr/094-client-entity-data-access.md`: the page never touches
  `HttpClient`, only the typed `I*UIService` client, and expresses filters as operator-plus-value pairs
  the server model binder understands.
- **Walkthrough**
  - `EntityName` and `Title` (lines 18-19) come from the injected localizer; `Title` is the abstract
    member the base uses in its error messages.
  - `OnSearchChanged` (lines 39-43) stores the text and returns the active-layout reload task directly
    (no `async`/`await`, since nothing follows the reload), so typing drives a
    server round trip rather than a client-side filter over the current page.
  - `OnMobileCardClick` (line 63) and `NavigateToDetails` (lines 79-80) both route through
    `ConferenceRoutePaths.EventDetails(id)`, and `NavigateToCreate` (lines 76-77) opens
    [`EventCreate`](#eventcreate).
  - The grid declares four sortable `PropertyColumn`s over `Name`, `StartDate`, `EndDate`, and
    `IsPublished` (`.../Pages/Events/EventList.razor:53, 58, 64, 72`), with `Name` carrying
    `InitialDirection="SortDirection.Ascending"` so the first page arrives ordered.
- **Why it's built this way**: many list pages across the workspace share this base and shell, so browse
  behavior, state persistence, layout, and error handling stay identical everywhere and a new list page
  costs a few dozen lines.
- **Where it's used**: the `/events` organizer route (`.../Pages/Events/EventList.razor:1-2`,
  `[HasPagePermission(ConferencePermissions.EventsManage)]`); rows open [`EventDetail`](#eventdetail) and
  the create button opens [`EventCreate`](#eventcreate).

### EventDetail

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventDetail.razor.cs:24` · Level 8 · class (Blazor code-behind)

- **What it is**: the organizer's event console. It loads one event by route id and offers four distinct
  operations on it: inline edit, publish/unpublish, refresh from Sessionize, and delete. It is the
  richest detail page in the Conference UI in terms of *verbs*, and the place where the detail-page shape
  is taught.
- **Depends on**: [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) (`@inherits`,
  `.../Pages/Events/EventDetail.razor:9`), [`IEventUIService`](#ieventuiservice) (line 28) for all four
  operations, [`IToastService`](group-15-common-ui-framework.md#itoastservice) (line 30),
  [`EventEditModel`](#eventeditmodel) (line 75),
  [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard) and
  [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate) through the base's `BeginLoad` /
  `CompleteLoad` / `LoadState`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DetailPageBase.cs:34,41,48,67`);
  [`EventDTO`](group-17-conference-domain.md#eventdto),
  [`RefreshFromSessionizeResultDTO`](group-17-conference-domain.md#refreshfromsessionizeresultdto), and
  [`QuestionModerationDefault`](group-17-conference-domain.md#questionmoderationdefault)
  (`.../Pages/Events/EventDetail.razor:101`);
  [`ConferenceRoutePaths`](#conferenceroutepaths),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (line 177),
  [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions)`.NotifyOnFailure`
  (lines 201, 382),
  [`CommittedWriteReload`](#committedwritereload) (`_writeReload`, line 79), and
  the `UnsavedChangesGuard`, `DetailLoadStateContent`, `EventFormFields`, `ErrorSummary`, and
  `DeleteConfirmation` components, and the framework's `AuditHistoryPanel` (`.../Pages/Events/EventDetail.razor:14, 21, 39, 53, 204`).
- **Concept introduced, load-once-on-parameters over a shared detail base.** Four mechanisms combine here
  and recur in every detail page in this group:
  1. **A shared base owns the boring half.** [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) supplies `PageToken`
     (the page-scoped cancellation token with its dispose pattern) and the edit-mode lifecycle
     (`IsEditing`, `IsDirty`, `BeginEdit`, `EndEdit`), so this file contains no
     `CancellationTokenSource` and no `Dispose` at all. It also owns the load state: `BeginLoad`
     supersedes the load in flight through its [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard)
     and resets `LoadState` to `Loading`, and `CompleteLoad` records `Loaded`, `NotFound`, or `Failed`
     for the current generation only (`.../DetailPageBase.cs:59-95`), so this page declares no
     `IsLoading` flag of its own.
  2. **Route id as the typed alias**: the id arrives as `[Parameter] public EventIdentifierType Id`
     (line 39) and is passed straight to `GetByIdAsync(Id, true, token)` (line 114), with no string
     parsing in the page, so the route constraint (`.../Pages/Events/EventDetail.razor:1`) and the alias
     agree on the primitive (ADR-048, ADR-085).
  3. **Load once per id, newest load wins**: `OnParametersSetAsync` compares against `_loadedId`
     (an `EventIdentifierType?`) and returns a completed task when the id is unchanged (lines 95-105), so
     a re-render does not refetch. When the id does change, it returns `LoadEventAsync()` directly (line
     104), which starts with `BeginLoad()` (line 110), which supersedes any load still in flight, and
     `CompleteLoad` drops a response that is no longer current (line 118).
  4. **Shadow editing through a model**: `StartEditingAsync` re-validates the shown event (see
     `EnsureCurrentEventAsync` below), copies it into
     [`EventEditModel`](#eventeditmodel) and calls `BeginEdit` (lines 130-146); `CancelEditing` is just
     `EndEdit` (line 165). The live `Event` object is never mutated until a validated save succeeds.
     `[Rubric §24, Forms, Validation & UX Safety]`.
  `[Rubric §8, Data Architecture]` assesses a deliberate concurrency strategy: every mutating call
  re-sends the loaded `RowVersion`, on save through [`EventEditModel`](#eventeditmodel)`.ToUpdated` and
  on publish/unpublish explicitly (lines 252-254), which is the client half of the optimistic-concurrency
  token described in `Website/docs-src/adr/035-optimistic-concurrency.md`. A committed write whose
  follow-up reload fails would leave that token stale, so the page owns a
  [`CommittedWriteReload`](#committedwritereload) (`_writeReload`, line 79, tagged M246): the write still
  counts as done, the page warns that it could not refresh, and the next edit, publish, or Sessionize
  refresh re-reads first through `EnsureCurrentEventAsync` (lines 148-163) instead of posting the stale
  row version.
  `[Rubric §6, CQRS & Event-Driven]`: publish and unpublish are not `IsPublished` flag edits, they are
  their own named service operations (`PublishAsync` / `UnpublishAsync`,
  `.../Services/Events/IEventUIService.cs:13, 15`), so each state transition stays a use case the server
  can guard on its own terms.
  `[Rubric §13, Observability & Operability]`: the Sessionize refresh returns a
  [`RefreshFromSessionizeResultDTO`](group-17-conference-domain.md#refreshfromsessionizeresultdto) held
  in `_refreshResult` (line 89) so the organizer sees what the import actually did.
- **Walkthrough**
  - `OnInitialized` (lines 56-68) builds breadcrumbs and wires the validation delegate against `_model`
    (line 67), exactly as [`EventCreate`](#eventcreate) does.
  - `LoadEventAsync` (lines 107-128): `BeginLoad()` yields a token and a generation (line 110), and
    `GetByIdAsync(Id, true, token)` fetches with children (line 114). The page adopts the event and seeds
    `_sessionizeCode` only when `CompleteLoad(generation, result)` reports a current success (lines
    118-122). A not-found or failed load raises no toast: the comment (lines 116-117) states that the page
    body reports it, and the markup renders `DetailLoadStateContent` for every state but `Loaded`, with
    `OnRetry="LoadEventAsync"` for a failure (`.../Pages/Events/EventDetail.razor:19-25`). A superseded
    response changes nothing, and the spinner is the base's `Loading` state rather than a page flag.
  - `SaveChangesAsync` (lines 167-224): validate the form, re-check both dates present and end not before
    start (lines 181-193, the same two guards [`EventCreate`](#eventcreate) runs), post
    `_model.ToUpdated(Event)` (line 198), then **refetch** the record (line 206). The refetch goes through
    `_writeReload.TryAdopt` (line 207): on success the page adopts the server truth, re-seeds
    `_sessionizeCode`, and toasts; on a failed reload the helper warns with
    `Snackbar.SavedRefreshFailed` instead, and `EndEdit` (line 214) runs either way because the update
    already committed (comment, line 205).
  - `PublishAsync` / `UnpublishAsync` (lines 226-228) both delegate to `SetPublishedAsync(bool)`
    (lines 236-285), which picks the failure message up front (line 243), resolves the event through
    `EnsureCurrentEventAsync` (line 247), calls the chosen named
    operation with that event's `RowVersion` (lines 252-254), and refetches (line 264). A reload
    miss does not fail the gesture (doc comment, lines 230-235): `TryAdopt` (line 266) warns with a
    publish- or unpublish-specific stale message (line 265), and the page shows the committed state by
    setting `Event = current with { IsPublished = publish }` (line 274), so the button does not offer the
    toggle again. A failed toggle shows `ActionErrorMessage(toggled, failureMessage)` (line 260): a
    refusal the API stated, such as a stale row version answering 412 with
    `Concurrency.PreconditionFailed`, shows its own localized message (comment, lines 257-259).
  - `ActionErrorMessage(Result, fallback)` (lines 297-305) is the shared rule for a failed user action:
    an `ErrorType.Unexpected` result (a 500, a transport failure, a timeout) shows the generic
    `fallback` rather than raw diagnostic text, anything else shows
    `result.LocalizedErrorMessage(L)` and falls back only when that is null (ADR-027 Decision 9
    carve-out, per its doc comment). [`ErrorType`](group-01-result-error-handling.md#errortype) is the
    classification it tests.
  - `SessionizeCodeError` (lines 287-295) is the Sessionize panel's own format check: null while the
    code is blank or well formed, otherwise the same `Validation.SessionizeCodeFormat` message the Edit
    form shows, since [`SessionizeCodeAttribute`](#sessionizecodeattribute) applies the same
    `SessionizeCodeFormat` rule.
  - `RefreshFromSessionizeAsync` (lines 307-363) first rejects a malformed code before any call, toasting
    `SessionizeCodeError` (lines 316-320), because the persist step would refuse it after a round trip
    with a less specific message. It then resolves the event through `EnsureCurrentEventAsync`
    (line 328) and hands the whole gesture to one service call,
    `RefreshFromSessionizeWithCodeAsync(current, _sessionizeCode, PageToken)` (line 333). The service owns
    persist-then-import-then-reload and returns a single outcome carrying both the summary and the
    refreshed event (lines 350-351), so the page keeps one failure message for the whole gesture.
    The failure branch toasts through `ActionErrorMessage` (line 336) and does one more thing: because
    the code persist and the refresh stamp can both commit before the import fails, moving the row
    version, it refetches the stored event and adopts it when the read succeeds (lines 342-345). The
    comment (lines 338-341) names
    the payoff: the next refresh, save, or publish carries the current `RowVersion` instead of hitting a
    409 until a reload, while the typed `_sessionizeCode` is left as entered so a retry re-persists it.
    This is the same client half of [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)
    described above, applied to a partially committed gesture.
  - `DeleteEventAsync` (lines 365-393): confirm through `_deleteConfirm.ShowAsync(Event.Name)`
    (line 372), which returns a plain `bool` (false when the organizer backs out,
    `MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Forms/DeleteConfirmation.razor:24`),
    so the page returns on `!await` rather than a nullable test, then delete, then navigate back to the list.
  - **Change history** ([ADR-075](https://ivanball.github.io/docs/adr/075-audit-trail.html)): the markup
    hosts the framework's [`AuditHistoryPanel`](group-15-common-ui-framework.md#audithistorypanel)
    (`.../Pages/Events/EventDetail.razor:212`) with `FetchPage="FetchHistoryPageAsync"`.
    `FetchHistoryPageAsync` (lines 42-50) asks
    [`IAuditHistoryUIService`](group-15-common-ui-framework.md#iaudithistoryuiservice)`.GetPageAsync` for
    one page of the event's recorded changes, newest first, as
    [`AuditHistoryEntryDTO`](group-08-auth.md#audithistoryentrydto) rows, passing the Conference
    service's route prefix `AuditHistoryRoutePrefix` (`"Admin/Conference/AuditHistory"`, line 37, served
    through the Gateway), the entity name `"Event"`, and the id formatted with
    `CultureInfo.InvariantCulture`. The service is resolved from the injected `IServiceProvider`
    (line 34) only when the panel actually fetches; the comment (lines 32-33) gives the reason, a host or
    test that never shows the panel needs no audit-history client registered.
- **Why it's built this way**: an event is the root aggregate of the whole conference, so publishing,
  importing, and editing carry separate audit meaning rather than collapsing into one PUT; keeping each
  as its own service call is what lets the server enforce its own rules per transition. Pushing the
  three-step Sessionize gesture into the service (rather than sequencing it in the page) is the same
  instinct applied one level down.
- **Where it's used**: the `/events/{Id:int}` organizer route (`.../Pages/Events/EventDetail.razor:1`, gated by `[HasPagePermission(ConferencePermissions.EventsManage)]` at `:2`),
  reached from [`EventList`](#eventlist) rows and from [`EventCreate`](#eventcreate)'s success redirect.
  Its "view feedback" button opens [`OrganizerEventFeedback`](#organizereventfeedback)
  (`.../Pages/Events/EventDetail.razor:141-142`). Tests: `EventDetailTests`,
  `EventDetailSavedRefreshFailedTests`, `EventDetailSaveTests`, `EventDetailActionErrorTests`,
  `EventDetailHistoryPanelTests`, and `EventDetailStaleLoadTests`
  under `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Events/`.
- **Caveats / not-in-source**: what the Sessionize refresh imports, and how it reconciles existing rows,
  is server-side; this page only shows the returned summary.

### DependencyInjection
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI` · `MMCA.ADC.Conference.UI/DependencyInjection.cs:19` · Level 6 · class (static)

- **What it is**: the Conference UI composition root. Its single `AddConferenceUI()` method is the one call a host makes to register every Conference UI service (the per-entity CRUD services by assembly scan, then the child-entity, dashboard, feedback, selection, session-asset, offline-schedule, and lookup services explicitly) plus the module descriptor, the framework's feature-flag administration client, and a fallback `TimeProvider` for the clock-reading pages.
- **Depends on**: [ConferenceUIModule](#conferenceuimodule) and, through `AddUIModule<T>` (`MMCA.Common.UI/DependencyInjection.cs:499-509`), the framework's own assembly-scanning helper `AddAssignableTypes` and the open generic [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype). Then this module's own service contracts: [IEventSpeakerUIService](#ieventspeakeruiservice), [ISessionSpeakerUIService](#isessionspeakeruiservice), [ISessionCategoryItemUIService](#isessioncategoryitemuiservice), [ISpeakerCategoryItemUIService](#ispeakercategoryitemuiservice), [ISpeakerDashboardUIService](#ispeakerdashboarduiservice), [IOrganizerEventFeedbackUIService](#iorganizereventfeedbackuiservice), [IOrganizerSessionFeedbackUIService](#iorganizersessionfeedbackuiservice), [ISessionSelectionUIService](#isessionselectionuiservice), [ISessionAssetUIService](#isessionassetuiservice), [IPublicSessionScheduleService](#ipublicsessionscheduleservice), [ISpeakerLookupService](#ispeakerlookupservice), [IEventLookupService](#ieventlookupservice), [ICategoryItemLookupService](#icategoryitemlookupservice), and [ISpeakerDetailLookupService](#ispeakerdetaillookupservice). From the framework it also calls `AddFeatureFlagAdministrationUI`, which backs the shared [FeatureFlagAdmin](group-15-common-ui-framework.md#featureflagadmin) component (see [FeatureFlagAdminService](group-15-common-ui-framework.md#featureflagadminservice)).
- **Concept introduced: the `extension(IServiceCollection)` registration block, half convention and half explicit.** [Rubric §3, Clean Architecture] and [Rubric §15, Best Practices & Code Quality] both come down to keeping wiring at the edges; this file is the module's one wiring point. It uses the C# preview extension-type syntax `extension(IServiceCollection services)` (`:21`) to hang `AddConferenceUI` (`:27`) off `IServiceCollection`, the same idiom every module's `DependencyInjection` uses. The convention half is delegated to `AddUIModule<ConferenceUIModule>()` (`:31`), which does two things in one call (`MMCA.Common.UI/DependencyInjection.cs:499-509`): a scan of this assembly through the framework's `AddAssignableTypes` (`:502-506`, no third-party scanning library) registering every `IEntityService<,>` implementation under its implemented interfaces (`ScanRegistration.ImplementedInterfaces`) with `ServiceLifetime.Scoped`, and the singleton registration of the descriptor itself (`:508`); the `<summary>` on `AddConferenceUI` (`:23-26`) calls it "the framework's assembly scan". Registering under the implemented interfaces is what makes a page able to inject the narrow per-entity interface rather than the open generic, and it means adding a new entity service needs no edit here.
- **Walkthrough**: the scan runs first (`:31`), then the method registers by hand exactly the services the scan cannot see, because they do not implement `IEntityService<,>`:
  - four child-entity managers for the join relationships (`:34-37`);
  - the speaker dashboard service (`:40`);
  - the two organizer feedback moderation services, tagged BR-53 in the comment (`:42-44`);
  - the session-selection decision-support service (`:47`);
  - the session-asset service, registered explicitly because the endpoint has no paged list, no lookup, and no by-id read, so the service declares only the five operations the API actually offers, per the comment (`:49-52`);
  - the feature-flag administration client (`:58-60`), given the two flag-owning services' endpoint prefixes in display order, `"Admin/Conference/FeatureFlags"` then `"Admin/Engagement/FeatureFlags"` (both behind `features:manage`), so the shared `FeatureFlagAdmin` component on the Feature flags page lists every flag in one table. Its comment (`:54-57`, [ADR-031](https://ivanball.github.io/docs/adr/031-feature-flag-management.html)) records why it lives here rather than in each head: the Web, WebAssembly and MAUI clients all get it;
  - the offline-first page fetch for the public session schedule, tagged to [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) Wave 3 (`:62-63`);
  - three cross-module lookup services (`:65-68`);
  - the composite lookup for the speaker detail page (`:72`), whose comment states its purpose precisely (`:70-71`): one call and one failure branch over the three lookups that page needs together;
  - and `TryAddSingleton(TimeProvider.System)` (`:78`). The comment above it (`:74-77`) gives the reason: the pages' current-event selection, the home countdown, and the event lookup cache read the clock through `TimeProvider`, no UI head registers one (the heads never call `AddInfrastructure`, where the framework's registration lives), and the Engagement UI's own `TryAdd` is skipped when that module is disabled. `TryAdd` means whichever module registers first wins and the second call is a no-op, so the two UI modules can each guarantee the clock without colliding.

  Every per-service registration is `AddScoped`; the singletons are the descriptor and the `TimeProvider`, both stateless, so one instance per container is correct. The method returns `services` for chaining (`:84`).
- **Why it's built this way**: scanning the uniform bulk and spelling out the one-off collaborators keeps registration short without hiding the non-trivial wiring. The closing comment (`:80-83`) documents what this file deliberately does *not* register: `IPublicLinkBuilder` comes from the framework, where `AddUIShared` `TryAdd`-registers the browser-origin builder (`MMCA.Common.UI/DependencyInjection.cs:243-245`), and the MAUI head overrides it afterwards with `AddCommonMauiPublicLinkBuilder()` (`MMCA.Common.UI.Maui/DependencyInjection.cs:152`, called at `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs:156`) so last-registration-wins points shared links at the configured public web URL. Recording an ordering dependency that lives in another repository, right where a reader would otherwise expect the registration, is the cheap version of [Rubric §34, Architecture Governance and Documentation].
- **Where it's used**: called once during startup by each of the three UI heads: the Blazor Server host (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:92`), the WebAssembly client (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web.Client/Program.cs:58`), and the MAUI host (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs:144`), alongside the other modules' `AddXxxUI()` extensions.

### PublicSessionListFilterState
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/PublicSessionListFilterState.cs:12` · Level 0 · class (internal static)

- **What it is**: the translation layer between [`PublicSessionList`](#publicsessionlist)'s live filter fields and the flat `string`-to-`string` map that [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) persists per page. Two static methods, `Save` and `Restore`, and no state of its own (`PublicSessionListFilterState.cs:12`).
- **Depends on**: only `System.Globalization` (`:1`) and the `RoomIdentifierType` / `EventIdentifierType` aliases. No component base, no injected service, no fetch. The class doc records the placement rule (`:5-10`): it is kept beside the page, like [`PublicScheduleRoomOptions`](#publicscheduleroomoptions), so the code-behind holds only the live filter fields and the handlers that change them.
- **Concept introduced, persisted filter state as a pure, audience-aware codec.** The list-page base can only persist strings, so every page that saves filters needs a codec. Writing it as a static pair rather than as two page methods buys three things worth naming.
  1. **A sentinel that distinguishes "cleared" from "never set".** `Save` writes `"all"` when a privileged reader has explicitly cleared the event filter (`:42`), because an absent key means "no saved state, apply the default" while an empty string would be ambiguous. `Restore` reads that sentinel back as an explicit null plus a resolved flag (`:66-70`). `[Rubric §19, State Management & Data Flow]` (assesses that restored state is distinguishable from absent state).
  2. **Persistence itself is audience-scoped.** `persistEventId` is a caller-supplied flag (`:33`) and the parameter doc states the rule (`:22-26`): only a privileged reader persists an event choice, because everyone else is always locked to the computed current or next event, so persisting it would only leak into shared URLs. The room filter, by contrast, is persisted for every audience, and the `roomId` doc says why in one sentence (`:17-20`): a room only ever narrows within the reader's own event. `[Rubric §26, Front-End Security]` (assesses that a client-persisted preference cannot widen what a reader sees) and `[Rubric §11, Security]`.
  3. **A restore never destroys a value it cannot read.** Every branch in `Restore` is guarded by a `TryGetValue` plus a `TryParse`, and each parameter is passed *in* and returned *out* unchanged when the map has nothing usable (`:57-90`), so a corrupt or partial map degrades to "keep what the page already has" instead of resetting the view. `[Rubric §24, Forms, Validation & UX Safety]`.
- **Walkthrough**
  - `Save` (`:27-44`): writes `search` verbatim (`:35`), the My Schedule toggle as an invariant `bool` string (`:36`), the room id as an invariant number or empty (`:37`), and the event id only when `persistEventId` is true, with the `"all"` sentinel for an explicit clear (`:39-43`).
  - `Restore` (`:57-91`): parses `eventId` first, accepting `"all"` case-insensitively as an explicit clear and any invariant integer as a pick, setting `eventFilterResolved` in both cases so the page knows not to recompute the default (`:64-76`); then `roomId` (`:78-82`), then `mySchedule` compared case-insensitively against `"true"` (`:84-87`); `search` falls back to empty (`:89`). The five values leave as one named tuple (`:57`, returned at `:90`) that the caller destructures straight into its fields.
  - The method doc records the one thing `Restore` deliberately does not do (`:46-49`): a restored room that the resolved event does not offer is dropped afterwards by the page's room-options rescope, not here, because this type never sees the events.
- **Why it's built this way**: the codec is pure and total, so its rules (the sentinel, the audience gate, the keep-on-unparseable behavior) can be exercised without a renderer, and the page keeps a two-line `SaveFilters` / `RestoreFilters` pair instead of forty lines of string handling. `[Rubric §14, Testability]` and `[Rubric §1, SOLID]`.
- **Where it's used**: called only from [`PublicSessionList`](#publicsessionlist)'s sealed base overrides, `SaveFilters` (`PublicSessionList.razor.cs:130-133`, passing `persistEventId: _isPrivileged && _eventFilterResolved`) and `RestoreFilters` (`PublicSessionList.razor.cs:142-145`).

### VenueMapLinks

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Events/VenueMapLinks.cs:10` · Level 0 · internal static class

- **What it is**: a small, stateless helper that decides how a stored venue map URL should render: as an
  embedded iframe, or as a plain outbound search link.
- **Depends on**: nothing first-party. Externals: `System.Uri` and `System.StringComparer`.
- **Concept introduced, an allow-list of embeddable hosts.** `IsGoogleMapsEmbed` (lines 159-177) only
  returns true for an `https` URL whose host is in the fixed `EmbedHosts` array (line 152: `www.google.com`,
  `google.com`, `maps.google.com`) and whose path is either `/maps/embed` or `/maps` with an
  `output=embed` query parameter. The in-code comment (lines 150-151) ties this directly to the page's CSP:
  the `frame-src` directive (`BlazorCsp:FrameSources` in the UI.Web host's `appsettings.json`) has to allow
  exactly these origins, so the allow-list here and the CSP origin list are two places that encode the same
  decision. `[Rubric #26, Front-End Security]` assesses exactly this: an arbitrary stored URL is never
  framed, only a URL from a host both this check and the CSP agree on.
- **Walkthrough**
  - `IsGoogleMapsEmbed` (lines 159-177) parses the URL, rejects anything not `https` or not on
    `EmbedHosts`, then accepts an `/maps/embed` path outright or an `/maps` path whose query string carries
    `output=embed` (case-insensitive on both the pair and its value).
  - `BuildSearchUrl` (lines 184-187) builds a plain (non-embed) Google Maps search URL from a venue address,
    `Uri.EscapeDataString`-encoding the trimmed address, or returns `null` when the address is blank.
- **Why it's built this way**: a Google Maps embed URL only renders correctly inside an iframe (Google
  refuses to open it as a page directly), so the venue detail page needs to know, from the stored URL
  alone, which rendering the value calls for, without ever framing a URL from a host that was not agreed
  on in advance.
- **Where it's used**: [`PublicEventDetail`](#publiceventdetail)'s markup calls `IsGoogleMapsEmbed` to
  decide whether to show the expand/collapse map toggle at all, and `BuildSearchUrl` to render the
  always-available "open in Google Maps" fallback link
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Events/PublicEventDetail.razor:73,86`).

### PublicReadAudience
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/PublicReadAudience.cs:10` · Level 2 · class (internal static)

- **What it is**: the one privileged-reader check the public Conference pages share. A single method, `IsPrivilegedReaderAsync` (`PublicReadAudience.cs:18`), answers whether the reader behind the cascaded authentication state holds one of [`ConferenceReadAudience`](group-17-conference-domain.md#conferencereadaudience)`.PrivilegedRoles` (class doc, `:6-9`).
- **Depends on**: `Microsoft.AspNetCore.Components.Authorization` for `AuthenticationState` (`:1`) and [`ConferenceReadAudience`](group-17-conference-domain.md#conferencereadaudience) from `MMCA.ADC.Conference.Shared.Authorization` (`:2`, read at `:28`). No injected service and no state.
- **Concept introduced, a fail-closed audience read that still honors cancellation.** Four pages branch on "is this reader an Organizer or a ContentEditor"; keeping the read in one method fixes the semantics in one place, and the method doc states them (`:12-17`):
  1. **No cascaded state means the public audience.** A `null` task returns `false` before any await (`:20-23`).
  2. **The state is awaited, never read synchronously** (`:27`), so a token that hydrates asynchronously from the HttpOnly cookie is settled before the role test at `:28` runs. The callers' own comments explain why that ordering matters for them (see [`PublicEventList`](#publiceventlist) and [`PublicEventDetail`](#publiceventdetail)).
  3. **A faulted state degrades to the narrowest audience, a cancellation does not.** The catch filter is `ex is not OperationCanceledException` (`:31`), so an unreadable auth state returns `false` (`:34`) and the public page still renders, while a cancellation propagates to the caller's own teardown handling. The `CA1031` suppression carries its reason inline (`:30`). `[Rubric §26, Front-End Security]` (fail closed to the narrower audience) and `[Rubric §11, Security]`.
- **Walkthrough**: `IsPrivilegedReaderAsync(Task<AuthenticationState>?)` (`:18-36`): null guard (`:20-23`), `await` the task (`:27`), then `PrivilegedRoles.Any(authState.User.IsInRole)` (`:28`); the filtered `catch` (`:31-35`) returns `false`.
- **Why it's built this way**: the audience decision gates what a public page shows (a grid, a breadcrumb, a redirect), so its edge cases (no state, a faulted state, a cancelled state) must answer identically on every page. One `internal static` helper makes that a property of the code rather than of four copies kept in step by hand, and it is unit-testable without a renderer. `[Rubric §14, Testability]`.
- **Where it's used**: [`PublicEventList`](#publiceventlist) (`PublicEventList.razor.cs:71`), [`PublicEventDetail`](#publiceventdetail) (`PublicEventDetail.razor.cs:61`), [`PublicSessionList`](#publicsessionlist) (`PublicSessionList.razor.cs:176`) and [`PublicSpeakerList`](#publicspeakerlist) (`PublicSpeakerList.razor.cs:122`), each assigning `_isPrivileged` from it. `PublicReadAudienceTests` pins the eight behaviors, including both cancellation paths propagating (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Public/PublicReadAudienceTests.cs:79`, `:89`) and a faulted state reading as non-privileged (`:69`).

### PublicEventDetail
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Events/PublicEventDetail.razor.cs:19` · Level 8 · class (Blazor code-behind)

- **What it is**: the read-only public view of one event: venue information, support and organizer contacts, and the conference-day conveniences (copy the Wi-Fi details, open directions, a distance-to-venue hint, a collapsible venue map, a QR code for the page itself). The class summary names exactly that scope, a published event with venue info and the organizer contact (`:15-18`). For a public visitor it is also the landing page of the whole conference, because [`PublicEventList`](#publiceventlist) redirects them here. The page inherits [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) (`PublicEventDetail.razor:5`), so the load guard, the page-lifetime token, the load state and disposal all come from the shared base rather than being declared here.
- **Depends on**: [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) for `BeginLoad`, `CompleteLoad`, `LoadGuard`, `LoadState` and `PageToken` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DetailPageBase.cs:28`, `:38`, `:45`, `:52`, `:59`, `:78`), which wraps a [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard) and reads its token through [`ComponentLifetimeExtensions`](group-15-common-ui-framework.md#componentlifetimeextensions); [`IEventUIService`](#ieventuiservice) (`:21`), [`EventDTO`](group-17-conference-domain.md#eventdto) (`:89`, `:95`), [`IToastService`](group-15-common-ui-framework.md#itoastservice) (`:23`), [`PublicReadAudience`](#publicreadaudience) (`:61`, which reads [`ConferenceReadAudience`](group-17-conference-domain.md#conferencereadaudience) on the page's behalf), [`ConferenceRoutePaths`](#conferenceroutepaths) (`:71`, `:187`, `:189`, `:191`, and in the markup at `PublicEventDetail.razor:31,33`), the `EventIdentifierType` alias for the typed route parameter (`:30`, `:80`, `:93`), [`VenueMapLinks`](#venuemaplinks) (called from the markup, not the code-behind, at `PublicEventDetail.razor:73,86`) to decide the venue-map rendering, and four device-capability abstractions: [`IClipboardService`](group-26-device-capability-layer.md#iclipboardservice), [`IMapNavigationService`](group-26-device-capability-layer.md#imapnavigationservice), [`IGeolocationService`](group-26-device-capability-layer.md#igeolocationservice), [`IGeocodingService`](group-26-device-capability-layer.md#igeocodingservice) (`:24-27`), whose [`GeoPoint`](group-26-device-capability-layer.md#geopoint) results supply the `DistanceKmTo` used at `:250`. It also reads `IConfiguration` for the host-wide support contacts (`:28`, `:58-59`). The markup renders the loading, not-found and failed states through the shared `DetailLoadStateContent` component keyed on [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate) (`PublicEventDetail.razor:13-19`).
- **Concept introduced, the load guard, the prerender hand-off, the audience-shaped breadcrumb trail, and best-effort progressive enhancement.** Four mechanisms are worth extracting.
  1. **Load once per id, and let the newest load win.** The route value arrives already typed as `[Parameter] EventIdentifierType Id` (`:30`, bound by the `{Id:int}` route constraint at `PublicEventDetail.razor:1`), and `OnParametersSetAsync` compares it against the nullable `_loadedId` (`:80`) so a re-render does not refetch (`:97-106`); it is a non-async method that returns `Task.CompletedTask` on the no-change path and otherwise hands back the `LoadEventAsync` task directly. On top of that, each `LoadEventAsync` call opens a fresh generation and cancellation token through the base's `BeginLoad()` (`:111`), which also puts the page back into the loading state (`DetailPageBase.cs:48-51`); both the fetch (`:123`) and the distance hint (`:153`) run under that token. The outcome is recorded through `CompleteLoad(generation, result)` (`:127`), which returns false and changes nothing when a newer load has superseded this one (`DetailPageBase.cs:67-71`), and the distance hint re-checks `LoadGuard.IsCurrent(generation)` after each await (`:238`, `:244`), so a superseded fetch both drops its results and is actually cancelled, not merely ignored. The field comment explains why the generation and not the route id is authoritative (`:77-79`): `_loadedId` is stamped synchronously before the first await, so two rapid route changes would otherwise let the later-completing fetch paint the wrong event. Clearing `Event` on a failed or superseded result is itself guarded by `LoadGuard.IsCurrent` (`:130-133`, `:166-169`), so a stale failure cannot blank the event a newer load already painted. The load also resets `_distanceMiles` to null on entry (`:113-115`): the hint belongs to the previous event, and a venue-less or unsupported event never recomputes it, so without the reset the previous event's distance would stay on screen. `[Rubric #19, State Management & Data Flow]`.
  2. **The prerender's fetch is handed to the interactive pass, once.** `PrerenderedEvent` and `PrerenderedEventId` carry `[PersistentState]` (`:82-93`), so the event the SSR prerender fetched travels to the interactive instance through persistent component state. `LoadEventAsync` first asks `TakePrerenderedEvent()` (`:119-123`), which returns the persisted DTO only when it was fetched for the current route id and clears both properties either way (`:173-183`), so the hand-off answers one load at most and never a different id. Every successful load writes both properties back (`:137-141`), which is what the prerender pass persists at its end. The doc comment notes the DTO is the public event record with no per-reader field (`:82-87`), which is why sharing it across the two passes is safe. See [ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html) for the render-mode strategy this lives inside. `[Rubric #23, Front-End Performance and Rendering]` (no duplicate fetch per page view).
  3. **The breadcrumb trail depends on the audience, and the audience is awaited first.** `OnInitializedAsync` resolves privileged status through [`PublicReadAudience`](#publicreadaudience)`.IsPrivilegedReaderAsync` (`:61`) before building the trail (`:56-75`), then adds the "Events" crumb only for a privileged reader (`:69-72`). The doc comment states both halves of the reasoning (`:48-55`): a public visitor was redirected *to* this page by the event list, so an Events crumb would bounce them straight back here, and the access token hydrates asynchronously from the HttpOnly cookie, so reading roles synchronously would render the wrong trail and correct it on the next render. A faulted auth read is treated as non-privileged by the shared helper, which lets a cancellation propagate instead (`PublicReadAudience.cs:31`). `[Rubric #25, Navigation & Information Architecture]` (assesses that navigation affordances lead somewhere the reader can actually use) and `[Rubric #26, Front-End Security]` (fail closed to the narrower audience).
  4. **Every capability is optional.** `TryComputeDistanceAsync` (`:230-252`) returns early when geolocation or geocoding is unsupported or the venue address is blank (`:232-235`), and again on any null result or superseded generation (`:238`, `:244`), so a denied permission or an offline geocoder simply leaves the hint off. The doc comment states the rule plainly: this must never block the page (`:225-229`). `[Rubric #29, Resilience & Business Continuity]` (assesses degradation when an optional dependency is absent) and `[Rubric #26, Front-End Security]` (a location read is soft and unblocking, never a gate on content). These come from the device-capability layer of [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html).
  A fifth detail is a small but real configuration rule: a per-event `OrganizerContactEmail` wins over the host-wide `Support:Email`, and it is re-evaluated on every load so navigating between events never leaves the previous organizer's address on screen (`:146-151`). `[Rubric #15, Best Practices & Code Quality]`: a conference can publish its own contact without a redeploy. A sixth is how the one-shot device calls get their token: they pass the base's `PageToken` (`:204`, `:218`), which reads the base's source through `LifetimeToken()` (`DetailPageBase.cs:38`) because reading `Token` off a disposed source throws `ObjectDisposedException`; disposal cancels before it disposes, so a handler that resumes after the reader navigated away receives an already-cancelled token and stops through its `OperationCanceledException` path.
- **Walkthrough**
  - `LoadEventAsync` (`:108-171`): begin a fresh generation and token from `BeginLoad()` (`:111`), reset `_distanceMiles` (`:113-115`), then take the prerendered event if one was persisted for this id, or else fetch with children under that token, passing the typed `Id` straight through with no string parse (`GetByIdAsync(Id, true, token)`, `:121-123`). A superseded, not-found or failed result goes through `CompleteLoad` and clears `Event` if this load is still current (`:127-134`); it raises no toast, because the page body states the outcome through `DetailLoadStateContent` with a Retry for a failure (comment `:125-126`; markup `PublicEventDetail.razor:13-19`, whose `OnRetry` re-runs `LoadEventAsync`). On success it persists the event for the prerender hand-off (`:137-141`), sets `Event` and resets `_showMap` to false (`:143-144`, so navigating to a different event never leaves the previous one's map expanded), resolves the support address (`:146-151`), and runs the distance hint, passing both the generation and the same token (`:153`). `OperationCanceledException` is swallowed as expected teardown (`:156-159`); a broad `catch (Exception)` treats a transport fault as a failed load, recording an `Error.Unexpected` failure through `CompleteLoad` and clearing `Event` under the same currency check (`:161-170`). That catch-all sits inside a `CA1031` suppression pair whose justification is stated on the disable line: a last-resort load failure becomes the failed-load body with Retry, never a broken page (`:160`, `:162`).
  - `TakePrerenderedEvent` (`:173-183`): returns `PrerenderedEvent` only when `PrerenderedEventId == Id`, then nulls both properties.
  - `_showMap` (`:45-46`) and `ToggleMap` (`:193`) back a collapse/expand toggle for the venue map: the markup only offers it when `VenueMapLinks.IsGoogleMapsEmbed` recognizes the stored `VenueMapUrl` (`PublicEventDetail.razor:73`), and only actually renders the iframe when `_showMap` is true (`PublicEventDetail.razor:90-100`), so third-party map content does not load until the reader asks for it. `VenueMapLinks.BuildSearchUrl` always renders the plain "open in Google Maps" link beside the toggle as a fallback (`PublicEventDetail.razor:86-89`).
  - `CopyWifiAsync` (`:197-208`): copies `Event.WiFiInfo` through the clipboard abstraction under `PageToken` (`:204`) and reports success or failure with one toast whose severity flips on the result (`:205-207`).
  - `OpenDirectionsAsync` (`:210-223`): native heads launch the platform maps app, browsers open a maps site, again under `PageToken` (`:218`); a false return raises a warning.
  - `TryComputeDistanceAsync` (`:230-252`): takes the load generation and a `CancellationToken` from the caller rather than reading a page token itself, geocodes the venue under that token (`:237`), reads the current-or-last-known position the same way (`:243`), converts kilometres to miles with an explicit named constant (`:249-250`), and calls `StateHasChanged()` (`:251`) because the value arrives after the render that requested it; the markup renders it to one decimal in the viewer's culture (`PublicEventDetail.razor:59-64`).
  - Navigation helpers (`:185-195`) route back to the list (privileged readers only, per the comment at `:185-186`), on to the public schedule, on to the activities page, and to the event feedback form, whose `/feedback/event/{Id}` path is built with `string.Create(CultureInfo.InvariantCulture, ...)` so the numeric id formats the same under any UI culture (`:195`). The page declares no disposal of its own: the base's `Dispose(bool)` releases the load guard (`DetailPageBase.cs:120-129`) and then calls `CancellablePageBase.Dispose(bool)`, which cancels and disposes the page-scoped token source (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CancellablePageBase.cs:41-51`).
- **Why it's built this way**: the public event page is the one an attendee opens while standing in the building, so its extras (Wi-Fi, directions, distance, the venue map) are worth having, none of them is worth failing the page over, and the map specifically stays collapsed by default so the table stays compact and no third-party (Google) content loads until the reader chooses to see it (`PublicEventDetail.razor:75-79` in-code comment). Taking the load guard, token and load state from [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) gives this page the same not-found and failed-with-Retry body as the other detail pages built on that base, rather than a page-specific toast.
- **Where it's used**: the `/conference/events/{Id:int}` route (`PublicEventDetail.razor:1`, `[AllowAnonymous]` at `:4`), reached from [`PublicEventList`](#publiceventlist) either as a grid row (privileged) or as a `replace: true` redirect (everyone else); its markup also renders the `QrCodeButton` for this page's own public link (`PublicEventDetail.razor:31`). A bUnit suite renders it directly (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Public/PublicEventDetailTests.cs`).

### PublicEventList
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Events/PublicEventList.razor.cs:29` · Level 9 · class (Blazor code-behind)

- **What it is**: the `/conference/events` route, where the audience decides whether a list is shown at all. A privileged reader (Organizer or ContentEditor) gets the full grid of published **and** unpublished events; every other visitor is redirected to the current or next event's detail page (class doc, `PublicEventList.razor.cs:12-28`).
- **Depends on**: extends [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) closed over [`EventDTO`](group-17-conference-domain.md#eventdto) (`:29`), whose `ReloadActiveLayoutAsync` and `MobilePageFetcher` it calls (`:120`, `:139`); [`IEventUIService`](#ieventuiservice) and [`IEventLookupService`](#ieventlookupservice) (`:33-34`), an injected `TimeProvider` (`:36`), [`PublicReadAudience`](#publicreadaudience) (`:71`), [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector) (`:90`), [`EventInfo`](#eventinfo) (`:80`), [`ConferenceRoutePaths`](#conferenceroutepaths) (`:102`, `:142`), [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem) (`:45`, rendered at `PublicEventList.razor:23`), and [`Result`](group-01-result-error-handling.md#result) in the shared fetch signature (`:124`, `:138`). Server-side the audience split is enforced by [`PublishedEventSpecification`](group-18-conference-application.md#publishedeventspecification).
- **Concept introduced, the audience gate as a routing decision, and the three-state render.** This page is the sharpest example in the group of a UI decision that has to wait for identity.
  1. **Resolve the audience before deciding anything.** `OnInitializedAsync` awaits [`PublicReadAudience`](#publicreadaudience)`.IsPrivilegedReaderAsync` over the cascading `Task<AuthenticationState>` first (`:71`). The comment (`:68-70`) and the class doc (`:21-25`) both name the failure this prevents: on all three heads (Blazor Server, WebAssembly, MAUI) the access token hydrates asynchronously from the HttpOnly cookie, so a synchronous role read would see an anonymous principal and bounce an organizer off their own list. A faulted read is treated as non-privileged by the shared helper (`PublicReadAudience.cs:31`). `[Rubric §11, Security]` and `[Rubric §26, Front-End Security]` (assess that an authorization-shaped branch reads a settled principal, and fails to the narrower audience).
  2. **Three states, and one of them renders nothing.** `_showGrid` (`:52`) opens the search box and the layout switch for a privileged reader (`:73-77`); `_showEmpty` (`:60`) is set only when nothing is published anywhere, so there is no redirect target and the page has to stay and say so (`:106-108`); and the redirect path deliberately leaves **both** false (`:97-104`), so the page stays blank until the navigation takes effect instead of flashing a list on the way out. The field doc spells this out (`:54-59`). `[Rubric §18, UI Architecture & Component Design]` (assesses that intermediate states are designed rather than incidental).
  3. **`replace: true` on the redirect.** The comment (`:99-101`) records the exact trap it prevents: left in the history stack, Back from the event detail would land here and redirect straight forward again, trapping the visitor on the detail page (`NavigateTo` at `:102`). `[Rubric §25, Navigation & Information Architecture]` (assesses that the Back button keeps working).
  The redirect target is computed with [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector)`.SelectCurrentOrNext`, passing the four accessors explicitly because the lookup returns [`EventInfo`](#eventinfo) rather than [`EventDTO`](group-17-conference-domain.md#eventdto), which the comment calls out (`:86-95`). "Now" comes from the injected `TimeProvider` (`TimeProvider.GetUtcNow().UtcDateTime`, `:95`) rather than the static system clock, so the live-window decision reads a replaceable clock. It is the same live-window math every other landing surface uses, so a visitor always lands on the conference that is actually happening. A failed lookup is non-critical and leaves `events` null (`:79-84`), which falls through to the empty state rather than to a broken redirect.
- **Walkthrough**
  - `GridRef` (`:41`) exposes the captured grid so the base can restore rows-per-page and current page; `RetryLoadAsync` (`:44`) re-runs the fetch from the inline error state the base renders when `LoadFailed` is set (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs:55`). `[Rubric §29, Resilience & Business Continuity]`.
  - `SaveFilters` / `RestoreFilters` (`:111-115`) persist the one search term; `OnSearchChanged` (`:117-121`, a non-async method that returns the reload task) stores it and reloads whichever layout is active through the base's own `ReloadActiveLayoutAsync(_infiniteList)` (`:120`; `MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs:1879`), which on a phone saves the filters before resetting the card list and otherwise reloads `GridRef`.
  - One fetch and one filter callback serve both layouts. `FetchEventsAsync` (`:123-126`, commented "The one fetch both layouts use") forwards to `EventService.GetPagedAsync`, and `ApplyFilters` (`:131-135`) turns the search string into a `Name contains` server filter. `LoadServerData` (`:128-129`) hands both to the base's `LoadServerDataAsync` with `showCancelSnackbar: false`, so a superseded fetch (the reader typed another character) is silent rather than raising a toast. `[Rubric §15, Best Practices & Code Quality]`: the grid and the phone list cannot drift apart on their filter.
  - `FetchMobilePage` (`:138-139`) is the parallel infinite-scroll path, now a property built by the base's `MobilePageFetcher(FetchEventsAsync, ApplyFilters, "Name")` (`DataGridListPageBase.cs:1101`), so it reuses that same fetch and filter and sorts by `Name` ascending; `OnMobileCardClick` (`:141-142`) routes to [`PublicEventDetail`](#publiceventdetail).
- **Why it's built this way**: a public visitor cares about the conference that is running or coming up, not about a roster of past editions, while an organizer curating the catalog needs every row including the unpublished ones. One route serving both is cheaper than two, provided the audience is known before the branch is taken.
- **Where it's used**: the `/conference/events` route (`PublicEventList.razor:1`). Every non-privileged arrival leaves immediately for [`PublicEventDetail`](#publiceventdetail); privileged rows and cards navigate to the same page.
- **Caveats / not-in-source**: the published-only scoping of the underlying reads for non-privileged callers (BR-108, class doc `:26-27`) is enforced in the Conference API through [`PublishedEventSpecification`](group-18-conference-application.md#publishedeventspecification), not on this page.

### ConferenceTrackInfo
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Home` · `MMCA.ADC.Conference.UI/Pages/Home/ADCHomeContent.cs:92` · Level 0 · record (sealed, internal)

- **What it is**: one row of the landing page's track catalogue: a track `Name`, an `Icon` (a MudBlazor icon path constant), and a `Topics` string listing the track's subject areas (`:81`).
- **Depends on**: no first-party types. The `Icon` values are MudBlazor `Icons.Material.Filled.*` constants (external, imported at `:1`).
- **Concept introduced**: this is one of three static-content records held by [ADCHomeContent](#adchomecontent); the two-tier content model is taught under [KeynoteSpeakerInfo](#keynotespeakerinfo) and reused by [PreConferenceWorkshopInfo](#preconferenceworkshopinfo).
- **Walkthrough**: a three-property positional record. The whole catalogue is the `ADCHomeContent.Tracks` property, an `IReadOnlyList<ConferenceTrackInfo>` initialized inline as a collection expression (`:34-52`) with eight entries (`:36`, `:38`, `:40`, `:42`, `:44`, `:46`, `:48`, `:50`), each spanning two lines: the track name and its icon constant on the first, the topics blurb on the second. They run from "Foundations (Beginner & Student)" (`:36-37`) to "Career, Leadership & Community" (`:50-51`), with the two AI tracks, languages, web/mobile/cross-platform, security, and game/XR in between. Every `Icon` is a MudBlazor `Icons.Material.Filled.*` constant picked per track (`School`, `Psychology`, `AutoAwesome`, `Code`, `Devices`, `Security`, `SportsEsports`, `Groups`). Storing the icon as a `string` (rather than a `RenderFragment` or an enum) is what keeps the record a plain data type: the markup passes it straight to `<MudIcon Icon="@track.Icon">` (`ADCHome.razor:241`).
- **Why it's built this way**: the track list changes once per conference cycle and is editorial rather than transactional, so it lives in the assembly instead of behind an API call or a CMS; the remark on [ADCHomeContent](#adchomecontent) names the track catalog alongside the keynote bio as deliberately English-only editorial content, with the localized chrome around it (`:10-14`). The collection is a get-only static property, so it is initialized once per process, not per render.
- **Where it's used**: `ADCHomeContent.Tracks` (`:34`), rendered as the track grid in `ADCHome.razor` (`:233-250`): one `MudItem`/`MudCard` per entry, keyed by `track.Name` (`ADCHome.razor:236`), showing the icon (`:241`), the name (`:243`), and the topics line (`:245`).

### EventPhase
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Home` · `MMCA.ADC.Conference.UI/Pages/Home/ADCHome.razor.cs:94` · Level 0 · enum (private)

- **What it is**: the four-state classification of the featured event relative to now: `Unknown`, `Upcoming`, `Live`, `Ended` (`:94-105`). It is the single switch the landing page's hero renders from. `Unknown` is the first member, so it is also the field's default value, and its doc comment defines it as no featured event known yet (prerender, read pending, or read failed), in which case the hero shows no date and no countdown digits rather than a guessed date that would visibly jump once the real event arrives (`:96-101`).
- **Depends on**: nothing.
- **Concept introduced: deriving a render state from a clock instead of storing it.** [Rubric §19, State Management and Data Flow] assesses whether UI state is derived from a single source of truth or duplicated into flags. There is no `IsLive` boolean anywhere on the page: `UpdateCountdown()` recomputes `_phase` every time it runs, first from whether an event is known at all (`_event is null` gives `Unknown`, `ADCHome.razor.cs:338-342`) and otherwise from the injected `TimeProvider` against the converted UTC window (`:356-362`), and the markup branches on that one field. Recomputing rather than storing means a stale phase is impossible after a timer callback, a parameter change, or the interactive render pass that follows prerender. The `Unknown` state is the same idea applied to missing data: the page states "nothing known" as a phase instead of inventing a fallback date to classify.
- **Walkthrough**: with an event present, the assignment is a switch expression over `now` (`:357-362`): `now < _startUtc` gives `Upcoming`, `now < _endUtc` gives `Live`, anything later gives `Ended`. `ArmPhaseTimerForEventEnd()` reads it as its guard, returning immediately unless the phase is `Live` (`:181-184`), which is what makes the Live-to-Ended timer a single one-shot rather than a recurring tick; `TicketsOnSale()` reads it too, true only for `Upcoming` (`:112`). In the markup the loading branch comes first (`ADCHome.razor:44-47`, a `PageLoadingState` while `_isLoading`), then `Unknown` renders an empty, `aria-hidden` `countdown-placeholder` block of the countdown's height so the hero does not shift (`ADCHome.razor:48-53`), `Upcoming` renders the `HomeCountdown` child (`ADCHome.razor:54-59`), `Live` renders the "event live" chip plus a button to `/happening-now` (`ADCHome.razor:60-74`), and `Ended` renders the post-event chip (`ADCHome.razor:75-85`). The hero's ticketing button sits outside that branch (`ADCHome.razor:93-94`) but is gated on `TicketsOnSale()`, so it shows only in the `Upcoming` phase and only when the event publishes a URL.
- **Why it's built this way**: four named states read far better at the call site than nested date and null comparisons, and keeping the enum private to the component signals it is a view concern, not a domain concept. The domain's own notion of a live window lives server-side and in [CurrentEventSelector](group-17-conference-domain.md#currenteventselector).
- **Where it's used**: the `_phase` field on [ADCHome](#adchome) (`:83`), `TicketsOnSale()` and `ArmPhaseTimerForEventEnd()` in the same file, and its Razor markup only. `ADCHomeEventUnknownTests` pins the `Unknown` rendering: no date while the read is pending, no date and no countdown digits when it fails, the keynote and track cards still rendering, and the date and countdown appearing once the event loads (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Home/ADCHomeEventUnknownTests.cs:45`, `:56`, `:71`, `:84`).

### KeynoteSpeakerInfo
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Home` · `MMCA.ADC.Conference.UI/Pages/Home/ADCHomeContent.cs:83` · Level 0 · record (sealed, internal)

- **What it is**: the keynote block's content: the speaker's `Name`, `Title` (their role), an optional `Badge` (a recognition chip rendered above the title, e.g. "Microsoft MVP"), the `TalkTitle`, an optional `PhotoFileName`, and `BioParagraphs` as an `IReadOnlyList<string>` (`:86-92`).
- **Depends on**: no first-party types. BCL only.
- **Concept introduced: the two-tier content model of a landing page.** The page splits its content into *dynamic* data fetched from the API (dates, venue, name, ticketing link, sponsors, as `EventDTO` and `SponsorDTO` through `IEventUIService` and `ISponsorUIService`, `ADCHome.razor.cs:52-55` and `:80-83`) and *editorial* data compiled into the assembly (keynote, tracks, and workshops, held by [ADCHomeContent](#adchomecontent) as this record and its siblings [ConferenceTrackInfo](#conferencetrackinfo) and [PreConferenceWorkshopInfo](#preconferenceworkshopinfo)). [Rubric §23, Front-End Performance and Rendering] is the payoff: the keynote, the workshop cards, and the track grid render on the first frame with zero network dependency, so a cold or unreachable backend degrades only the countdown, the hero ticketing button, and the sponsor strip, never the page. [Rubric §27, Internationalization] is the deliberate exception: the holder class carries a written remark recording that this English-only editorial content is the same copy the API would serve, while the chrome around it is localized instead (`:10-14`). That convention is how [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) distinguishes "not yet translated" from "intentionally untranslated".
- **Walkthrough**: a six-property positional record. The single instance is the get-only `ADCHomeContent.Keynote` property, initialized inline (`:18-31`): Jared Rhodes, `Title: "Principal Consultant, EPAM Systems"`, `Badge: "Microsoft MVP"`, the talk "More Software, Different Work", `PhotoFileName: "jared-rhodes.webp"` (`:26`), and a three-paragraph abstract (`:28-30`). Splitting the recognition into its own `Badge` property rather than folding it into `Title` (as an earlier draft did, joining "Microsoft MVP" and the role into one string) lets the markup render the badge as a separate chip and omit it entirely for a keynote with none, since `Badge` is nullable. `BioParagraphs` is a list rather than one string so the template can emit each paragraph in its own element instead of relying on whitespace preservation (`ADCHome.razor:203-206`). The record carries only the portrait's *file name*, not a path: the usable `src` is composed from the head-specific `ImageBasePath` parameter through `KeynoteImageSrc`, which returns `$"{ImageBasePath}/speakers/{fileName}"` or `null` when no file name is supplied (`ADCHome.razor.cs:56-57`). That split exists because a head could package its assets elsewhere, and the `null` case is still guarded in the markup so the card renders name and title without a portrait (`ADCHome.razor:179-192`).
- **Why it's built this way**: the keynote changes once per conference cycle, so a database round-trip and an admin screen would be pure overhead. The image choice is the interesting half. The comment above the file name (`:22-25`) records that the shipped asset is a WebP derivative sized to the display resolution, 640px square against a 300px CSS frame so it still has headroom at 2x device pixel ratio, weighing 17 KB against 306 KB for the 2048px source JPEG, and that because both hosts resolve it through `ImageBasePath` the file must ship in *both* wwwroots (the Web client and the MAUI head). The original JPEG stays in the repo as the re-encode source. The markup adds `loading="lazy"` with the reason inline (`ADCHome.razor:182-184`): the keynote sits below the hero, so it is never the largest-contentful-paint element, and `MudImage` splats unmatched attributes onto the rendered `img`, so the hint actually reaches the DOM. Both are [Rubric §23, Front-End Performance and Rendering] in the small.
- **Where it's used**: `ADCHomeContent.Keynote` (`:18`), read by `ADCHome.KeynoteImageSrc` (`ADCHome.razor.cs:56-57`) and rendered in the keynote section of `ADCHome.razor` (`:163-211`): the portrait (`:185-190`), the alt text and name (`:186`, `:193`), the badge chip and the role (`:195`), the talk title (`:202`), and the paragraphs (`:203-206`).

### PreConferenceWorkshopInfo
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Home` · `MMCA.ADC.Conference.UI/Pages/Home/ADCHomeContent.cs:100` · Level 0 · record (sealed, internal)

- **What it is**: one pre-conference workshop card: a resource-key stem `Key`, the workshop `Title`, a `Subtitle`, the `Presenter` name, an `Icon`, and a `DetailsUrl` for the workshop's public detail page (`:103-109`). Two instances make up the whole workshops section.
- **Depends on**: no first-party types. The `Icon` values are MudBlazor `Icons.Material.Filled.*` constants (external).
- **Concept introduced: the half-localized content record.** [Rubric §27, Internationalization] assesses whether user-facing text resolves through resources rather than sitting in code, and this record is the interesting middle case that the other two content records do not show. Instead of choosing "all in code" or "all in resources", it splits by *kind of string*: proper nouns and public-site addresses stay in code (workshop titles, subtitles, presenter names, and the `DetailsUrl`) because translating a talk title, a person's name, or a URL would be wrong, while the prose that describes each workshop lives in the `.resx` pair. The bridge is `Key`, documented on the record itself: the markup composes `Workshops.{Key}.Audience` and `Workshops.{Key}.Description` at render time (`ADCHome.razor:136`, `:139`), and those keys exist in both locales (`MMCA.ADC.Conference.UI/Pages/Home/ADCHome.resx:26-29`, with the Spanish twins in `ADCHome.es.resx`). One consequence worth noticing: adding a workshop means adding four resource entries per locale, and a typo in `Key` fails at runtime as a missing resource rather than at compile time.
- **Walkthrough**: a six-property positional record. The catalogue is the get-only `ADCHomeContent.Workshops` property (`ADCHomeContent.cs:62-76`) with two entries: `"AiReadyDotNet"`, "Build an AI-Ready .NET App with an AI Pair", subtitled "One Day, the Whole SDLC with an AI Pair", presented by Ivan Ball-llovera with the `SmartToy` icon, linking to `https://www.atldevcon.com/workshops/ivan-ball-llovera`; and `"SoftwareFactory"`, "Beyond the Basics: Starting Your Software Factory", subtitled "Automated Multi-Agent Development Pipelines", presented by Tim Rayburn with the `PrecisionManufacturing` icon, linking to `https://www.atldevcon.com/workshops/tim-rayburn`. The doc comment above the property states the split in one sentence. The property and the record's file are wrapped in an `S1075` suppression pair, with the reason inline: the detail addresses are published pages on the public conference site, not environment-dependent paths, so there is nothing to configure. The markup renders the list as a two-column grid (`ADCHome.razor:120-145`), keyed by `workshop.Key` (`:123`), each card showing the icon in a circle (`:128`), the title (`:130`), the localized `Workshops.PresenterLabel` formatted with the presenter name (`:132-134`), the audience line (`:135-137`), and the description (`:138-140`).
- **Why it's built this way**: the workshop day runs before the conference day, and the section is placed between the hero and the keynote so the page reads in the same order as the event, which the markup comment records (`ADCHome.razor:86-88`). Two facts the cards would otherwise repeat, the schedule and the venue, are hoisted into one shared logistics line above the grid (`ADCHome.razor:107-118`), which is why they are resources (`Workshops.Schedule`, `Workshops.Venue`, `ADCHome.resx:21-22`) rather than record fields. Ticketing is the other deliberate asymmetry: the workshop day sells on its own TicketLeap page, so its call to action reads the `PreConferenceTicketingUrl` constant (`ADCHome.razor.cs:29-30`) and always renders (`ADCHome.razor:147-159`), while the hero's conference-day button reads `TicketingUrl` off the featured event and hides itself when absent. `DetailsUrl` is a newer addition than the ticketing constant: it gives each card a link to the presenter's own detail page on the public conference site rather than only naming the presenter inline. [Rubric §26, Front-End Security]: the workshop ticketing button opens with `Target="_blank"` together with `rel="noopener noreferrer"` (`ADCHome.razor:155`).
- **Where it's used**: `ADCHomeContent.Workshops` (`:64`) and the workshops section of `ADCHome.razor` (`:85-161`) only.

### ADCHomeContent
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Home` · `MMCA.ADC.Conference.UI/Pages/Home/ADCHomeContent.cs:15` · Level 1 · class (static, internal)

- **What it is**: the landing page's editorial content, lifted out of the code-behind into its own file: the keynote card, the conference track catalog, and the pre-conference workshop catalog, as three get-only static properties.
- **Depends on**: [KeynoteSpeakerInfo](#keynotespeakerinfo), [ConferenceTrackInfo](#conferencetrackinfo), and [PreConferenceWorkshopInfo](#preconferenceworkshopinfo) (all three declared in this same file, `:84`, `:93`, `:101`), plus MudBlazor's `Icons.Material.Filled.*` constants (`:1`).
- **Concept introduced: separating content from orchestration inside one page.** [Rubric §18, UI Architecture and Component Design] assesses whether a component has one job and whether its structure makes that job legible. The class summary states the intent verbatim (`:5-9`): the content is kept beside the page, like the other page-local data holders, so the code-behind stays orchestration only. That is the practical difference between a 384-line code-behind that reads as a lifecycle (fetch, classify, arm a timer, dispose) and one where three paragraphs of conference copy sit between `OnInitializedAsync` and `Dispose`. [Rubric §15, Best Practices & Code Quality] is the follow-on: editing the track list for next year's conference touches exactly one file that contains no logic, so the review is a content review.
  The other reason this is a distinct type rather than a region: the `internal` accessibility. The three records and the holder are all `internal sealed` / `internal static`, so they are visible to the page and to nothing outside the assembly, but unlike the private inner records of [ADCHome](#adchome) they can live in their own file. [Rubric §27, Internationalization]: the class remark (`:10-14`) is where the deliberate English-only decision for this content is recorded, per [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html).
- **Walkthrough**: three static get-only properties, each initialized once at type initialization.
  - **`Keynote`** (`:18-33`): a single [KeynoteSpeakerInfo](#keynotespeakerinfo), including the comment (`:23-27`) that explains the shipped portrait: a 640px WebP derivative (17 KB) is what `PhotoFileName` names (`:28`), the `jared-rhodes.jpg` beside it is a JPEG fallback copy recompressed to 600px at quality 80 (30 KB against the 306 KB 2048px original), and both files ship byte-identical in both wwwroots.
  - **`Tracks`** (`:36-54`): an `IReadOnlyList<ConferenceTrackInfo>` collection expression with the eight conference tracks.
  - **`Workshops`** (`:62-76`): an `IReadOnlyList<PreConferenceWorkshopInfo>` with the two pre-conference workshops, below the doc comment that spells out which fields are code (titles, subtitles, presenter names, the public detail page addresses) and which resolve from the page resources through the record's `Key` (`:56-61`). The two `DetailsUrl` addresses are plain string literals with no analyzer suppression around them (`:69`, `:75`).
- **Why it's built this way**: exposing the three as `{ get; }` properties rather than public fields means the collections are initialized exactly once per process and shared by every circuit on the server head, which matters because the server head renders this page for every connected user. Returning `IReadOnlyList<T>` rather than an array keeps the markup's `@foreach` honest about the collection being read-only.
- **Where it's used**: [ADCHome](#adchome) only: `KeynoteImageSrc` reads `ADCHomeContent.Keynote.PhotoFileName` (`ADCHome.razor.cs:70-71`), the pre-conference ticketing constant's doc comment points at the `Workshops` catalog (`ADCHome.razor.cs:26`), and the markup reads all three (`ADCHome.razor:149` for the workshop grid, `:232`, `:239`, `:240`, `:245`, `:250`, `:257`, `:258` for the keynote card, `:290` for the track grid).

### PublicScheduleRoomOptions
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/PublicScheduleRoomOptions.cs:13` · Level 3 · class (internal static)

- **What it is**: the pure functions behind the public schedule's Room picker and Room column. Given the events [`PublicSessionList`](#publicsessionlist) has already loaded, `IndexNames` builds the id-to-name map the list renders with, and `Scope` returns the ordered room options for the active event filter plus the room filter that survives that scoping (`PublicScheduleRoomOptions.cs:20`, `:37`).
- **Depends on**: [`RoomDTO`](group-17-conference-domain.md#roomdto) and [`EventDTO`](group-17-conference-domain.md#eventdto) from `MMCA.ADC.Conference.Shared.Events` (`:1`), plus the `RoomIdentifierType` and `EventIdentifierType` aliases. Nothing else: no injected service, no fetch, no component base.
- **Concept introduced, the derived filter option set with a self-healing selection.** Two ideas are worth extracting from a sixty-line file.
  1. **Derive, do not fetch.** The class doc states the rule (`:5-9`): the page already reads `/events?includeChildren=true`, so its rooms are in memory and narrowing the schedule by room costs zero extra round trips. The same doc records the security consequence that comes for free: that events read is published-only for non-privileged audiences server-side, so an unpublished event's rooms can never reach the picker. `[Rubric §23, Front-End Performance & Rendering]` (assesses avoidable network work per interaction) and `[Rubric §26, Front-End Security]` (assesses that a client-derived option set cannot widen what the server already scoped).
  2. **A selection that cannot go stale.** The last block of `Scope` (`:53-55`) re-validates `selectedRoomId` against the freshly scoped list and returns `null` when the room is no longer offered. The comment names both ways that happens (`:51-52`): the reader switched events, or a stale choice was restored from saved page state by [`PublicSessionListFilterState`](#publicsessionlistfilterstate). Without it, an unreachable room id would filter every session out and the reader would see an empty schedule with no visible cause. `[Rubric §19, State Management & Data Flow]` (assesses that derived state is reconciled rather than left to drift) and `[Rubric §24, Forms, Validation & UX Safety]`.
- **Walkthrough**
  - `IndexNames` (`:18-27`): a nested loop over every loaded event's `Rooms`, adding each `Id`-to-`Name` pair with `TryAdd` (`:24`) so a room that two loaded events both reference is indexed once rather than throwing. The map it fills is the page's own `_roomNames` dictionary, added to in place (`:17`), which is what the list's Room column and mobile card line read.
  - `Scope` (`:37-58`): scoping (`:42-44`), where a non-null `eventId` takes that event's `Rooms` (an unknown id yields an empty list through the `?? []` fallback) and a null id, which only a privileged reader viewing every event can produce, takes the union across all loaded events; shaping (`:46-49`), `DistinctBy(r => r.Id)` because the union can repeat a room, then `OrderBy(Sort).ThenBy(Name, StringComparer.OrdinalIgnoreCase)` so the picker order is the organizer's intended order with a deterministic case-insensitive tiebreak; reconciliation (`:53-55`) and the tuple return (`:57`), which the caller destructures straight into its two fields.
- **Why it's built this way**: keeping this out of the page makes it a plain static function over data, directly unit-testable without a renderer, and it keeps the page's own code down to one line (`PublicSessionList.razor.cs:232-233`). `[Rubric §14, Testability]` and `[Rubric §1, SOLID]`.
- **Where it's used**: `IndexNames` is called once per events load (`PublicSessionList.razor.cs:189`); `Scope` is called by that page's `RefreshRoomOptions` (`:151-152`), from the initial load (`:147`) and from every event-filter change (`:216`). The options it returns are passed down to [`PublicSessionListFilterBar`](#publicsessionlistfilterbar)'s `Rooms` parameter and the surviving id to its `SelectedRoomId`.

### ADCHome
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Home` · `MMCA.ADC.Conference.UI/Pages/Home/ADCHome.razor.cs:22` · Level 9 · class (sealed partial component)

- **What it is**: the conference landing page: hero with a live countdown and a ticketing button, pre-conference workshops, keynote, track catalogue, sponsor strip with a sponsorship call to action, a partners band, and venue block. It loads the published events through the UI service layer to find which event to feature, classifies that event as Upcoming/Live/Ended, loads that event's sponsors and partners, and renders the rest from the compiled-in editorial content in [ADCHomeContent](#adchomecontent). It is shared verbatim by the Web and MAUI heads, and its class doc records that both heads serve the static images from their own site root, so neither overrides `ImageBasePath` today (`:9-16`).
- **Depends on**: [IEventUIService](#ieventuiservice) (`:46-47`), [ISponsorUIService](#isponsoruiservice) (`:49-50`), and [IPartnerUIService](#ipartneruiservice) (`:52-53`) for the three reads, an injected `TimeProvider` (`:55-56`) as the page's only clock, [EventDTO](group-17-conference-domain.md#eventdto) for the featured event (`:84`), [SponsorDTO](group-17-conference-domain.md#sponsordto) and [PartnerDTO](group-17-conference-domain.md#partnerdto) for the grouped strips (`:86-87`, `:89-90`), [EventPhase](#eventphase) (a private inner enum, `:94-105`), [ADCHomeContent](#adchomecontent) with its [KeynoteSpeakerInfo](#keynotespeakerinfo), [ConferenceTrackInfo](#conferencetrackinfo), and [PreConferenceWorkshopInfo](#preconferenceworkshopinfo) records, [CurrentEventSelector](group-17-conference-domain.md#currenteventselector) from `MMCA.ADC.Conference.Shared.Events`, [SponsorTier](group-17-conference-domain.md#sponsortier) and [PartnerType](group-17-conference-domain.md#partnertype), and [ConferenceRoutePaths](#conferenceroutepaths) for the "see all sponsors" link (`ADCHome.razor:369`). Externals: `IStringLocalizer<ADCHome>` injected in the markup as `L` (`ADCHome.razor:2`), `System.Threading.Timer`, `TimeZoneInfo`, MudBlazor, the Blazor `RendererInfo` API, and the `LifetimeToken()` extension on `CancellationTokenSource` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/ComponentLifetimeExtensions.cs:26`). It composes one first-party child component, `HomeCountdown` (`ADCHome.razor:58`), which lives in the same folder as a single `.razor` file with no code-behind.
- **Concept introduced: rendering correctly across the prerender and interactive passes.** [Rubric §23, Front-End Performance and Rendering] assesses whether a page avoids wasted renders and blocking work; this component is the chapter's clearest case study, and both of its decisions are recorded in the code comments. See [ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html) for the render-mode strategy these two decisions live inside.
  - **Skip the fetch during prerender.** `OnInitializedAsync` checks `RendererInfo.IsInteractive` and, when false, sets `_isLoading = false`, computes the countdown from defaults, and returns without touching the network (`:150-155`). The comment (`:145-149`) states why: an untimed server-side call to a cold or unreachable backend would block the prerender, and therefore the page load and the post-login `NavigateTo("/")`, indefinitely. The static fallback renders immediately and the interactive pass loads the real event. Prerender is a one-shot static render, so the timer is moot there. [Rubric §29, Resilience and Business Continuity] is the same point from the availability angle.
  - **Fence the per-second re-render.** The ticking digits live in the `HomeCountdown` child, which owns its own timer, so this page arms only a *single one-shot* `Timer` for the Live-to-Ended flip (`:174-193`). The comment records the alternative: a 1-second timer would re-render the entire landing page, the largest static page in the app, for the whole event, per circuit, just to catch one transition. The child goes further still: it ticks once a minute while more than 65 minutes remain and switches to once a second only for the final hour (`MMCA.ADC.Conference.UI/Pages/Home/HomeCountdown.razor:32`, `:52-56`, `:59`, `:70-74`), and it too refuses to start a timer unless `RendererInfo.IsInteractive` (`HomeCountdown.razor:51-52`).

  Four more rubric threads run through it. [Rubric §22, Responsive and Cross-Browser/Device]: one component compiles into the Blazor Server, WebAssembly, and MAUI heads, with the per-head difference reduced to the `ImageBasePath` parameter (`:69`). [Rubric §27, Internationalization]: user-facing chrome resolves through `L[...]`, while the strings that must not be translated carry explicit `// i18n: allow` markers with reasons (the ticketing URL, the brand name, the postal address). [Rubric §20, Design System and Theming]: the page's scoped stylesheet is a single shared copy rendered by both heads, and an architecture fitness test embeds it and fails the build if it re-hardcodes the brand hex instead of using `var(--mmca-primary)` (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Ui/BrandColorTokenTests.cs:12-17`, embedded via `MMCA.ADC.Architecture.Tests.csproj:11-13`). [Rubric §14, Testability]: every read of "now" (featured-event selection `:222`, the end-of-event timer `:185`, the phase switch `:351`) goes through the injected `TimeProvider` rather than `DateTime.UtcNow`, so the event choice and the phase share one clock that a test host can replace.
- **Walkthrough**, in lifecycle order:
  - **Constants and state** (`:24-97`): the `PreConferenceTicketingUrl` constant placed first because SA1203 requires constants before fields, with its doc block and `S1075` suppression (`:24-36`), then `MaxRoster` (`:38-42`), a fixed upper bound of `200` on one event's sponsor or partner roster passed explicitly to the paged reads because the underlying endpoints default to 10 rows per page and a conference announces dozens, not thousands. `EventStartTime` (`:44`) and `FallbackStartDate` (`:46-49`) follow. Then the three injected UI services (`:51-58`), the injected `TimeProvider` (`:60-61`), the `ImageBasePath` parameter (`:63-69`) and the derived `KeynoteImageSrc` (`:75-76`), a `CancellationTokenSource` (`:78`) with a `LifetimeToken` accessor over it (`:80-83`), the one-shot `_phaseTimer`, the computed `_startUtc`/`_endUtc`, `_phase`, the nullable `_event` (`EventDTO?`, `:89`), the grouped `_sponsorTiers` over `SponsorDTO` (`:91-92`) and `_partnerGroups` over `PartnerDTO` (`:94-95`), `_isLoading` (starting `true`), and a `_disposed` guard the timer callback checks (`:97`). `LifetimeToken` exists because reading `Token` off a disposed source throws `ObjectDisposedException`; `Dispose` cancels before it disposes, so a load that resumes after the reader navigated away gets an already-cancelled token and stops through its `OperationCanceledException` path (comment `:80-82`).
  - **`TicketsOnSale()`** (`:106-111`): a method rather than a cached flag, returning true only when `_isLoading` is false and `_phase` is `EventPhase.Upcoming`. The markup reads it on every render to gate both ticketing calls to action, the hero button (`ADCHome.razor:79`, also requiring a published `TicketingUrl`) and the pre-conference workshops button (`ADCHome.razor:179`), so the Upcoming-to-Live flip from the countdown removes both without a reload and neither shows while the featured event is still loading (doc comment `:106-110`, markup comments `ADCHome.razor:72-77`, `:174-178`).
  - **Derived display properties** (`:113-120`): `EventName`, `EventDescription`, `VenueAddress`, and `MapSearchUrl` are each `_event?.X ?? <fallback>`, so the page is fully renderable before and without a successful fetch. `MapSearchUrl` builds a Google Maps search URL with `Uri.EscapeDataString` over the address.
  - **`HeroTitleParts()`** (`:122-139`): splits the event name so the hero can accent the keyword between "Atlanta " and " Conference" (in "2026 Atlanta Developers Conference" it accents "Developers"). It uses `IndexOf`/`LastIndexOf` with `StringComparison.Ordinal` and falls back to rendering the whole name plain when the name does not match the brand shape, which is why an arbitrary event name never renders broken markup; the markup branches on the accent being non-empty (`ADCHome.razor:17`, `:21-28`).
  - **`OnInitializedAsync`** (`:141-164`): creates the CTS, takes the prerender short-circuit described above, otherwise awaits `LoadEventAsync()`, `LoadSponsorsAsync()`, then `LoadPartnersAsync()` in sequence (both the sponsor and partner calls need the featured event id) and arms the phase timer.
  - **`LoadEventAsync`** (`:206-234`): calls `EventService.GetAllAsync(cancellationToken: LifetimeToken)` (`:211`) and, on a successful [Result](group-01-result-error-handling.md#result), picks the event with `CurrentEventSelector.SelectCurrentOrNext(...)` passing three accessor lambdas plus `TimeProvider.GetUtcNow().UtcDateTime` (`:217-222`). The candidates are `events.Where(e => e.IsPublished)` (`:218`): the endpoint scopes only non-privileged callers to published events, while an Organizer or ContentEditor reads it unscoped, so a draft edition has to be filtered out here or the landing page would feature it (comment `:213-216`, tagged OBS-7). The comment is also the reason it is not a `FirstOrDefault`: the endpoint returns events unordered, so a naive first-item pick would pin the oldest seeded event. A failed read (API unavailable) surfaces as an unsuccessful `Result` handled by the `if`, which simply leaves the fallback defaults in place; the only exception caught is `OperationCanceledException`, meaning the component was disposed mid-load (`:225-228`). The `finally` block always clears `_isLoading` and recomputes the countdown (`:229-233`), so no failure path leaves a spinner on screen.
  - **`LoadSponsorsAsync`** (`:236-282`): returns immediately when no event was featured (`:248-251`), then calls `SponsorService.GetPagedAsync` filtered to the featured event, `pageNumber: 1`, `pageSize: MaxRoster`, sorted by `Sort` ascending, under `LifetimeToken` (`:255-261`), and on a successful page reduces `sponsors.Items` to a tier-grouped list: tiers ascending in package order (Platinum first), each tier ordered by `Sort` then `Name` (`:263-276`, comment at `:265-266`). The event scoping happens server-side; the method's remarks record that the endpoint filters to the featured event the way `PublicSponsorList` does, so a second published edition's sponsors never bleed onto this page (`:239-245`). Its one catch arm is `OperationCanceledException` (`:278-281`) and, on any unsuccessful page, `_sponsorTiers` simply stays at its previous value, which is a supported render state rather than an error state.
  - **`LoadPartnersAsync`** (`:284-327`): the same shape as `LoadSponsorsAsync` one method up: returns immediately with no featured event (`:294-297`), otherwise calls `PartnerService.GetPagedAsync` the same way, again under `LifetimeToken` (`:301-307`), and reduces a successful page's `partners.Items` to the type-grouped list, Community first (`:309-321`). Its one catch arm mirrors the sponsor load (`:323-326`) and an unsuccessful page leaves `_partnerGroups` empty, which hides the whole partners band rather than rendering a partial one.
  - **`EventFilter`** (`:329-333`): a small static helper that builds the one-entry `{"EventId": ("equals", eventId)}` filter dictionary both `GetPagedAsync` calls pass, formatting the id with `CultureInfo.InvariantCulture` so the filter value is stable regardless of the host's culture.
  - **`UpdateCountdown`** (`:335-358`): converts the event's local start and end into UTC using `TimeZoneInfo.FindSystemTimeZoneById(timeZoneId)` with `"America/New_York"` as the default (`:341`, `:347`), calling `CurrentEventSelector.ToUtc` rather than `ConvertTimeToUtc` because the midnight end boundary does not exist in zones that transition at 00:00 and a raw conversion would throw out of the render path (comment `:343-346`; `MMCA.ADC.Conference.Shared/Events/CurrentEventSelector.cs:89-94`). `now` is read from `TimeProvider` (`:351`) and `_phase` is then assigned from the switch described under [EventPhase](#eventphase) (`:352-357`).
  - **Phase timing**: `OnCountdownElapsedAsync` (`:167-172`) is the `EventCallback` the `HomeCountdown` child raises at zero (`HomeCountdown.razor:82`), which recomputes the phase, re-arms, and returns the `InvokeAsync(StateHasChanged)` task directly (the method is no longer `async`). `ArmPhaseTimerForEventEnd` (`:178-193`) returns unless the phase is `Live` and the remaining time, measured against `TimeProvider.GetUtcNow()` (`:185`), is positive, then disposes any prior timer and schedules one callback at `untilEnd` with `Timeout.InfiniteTimeSpan` as the period, meaning fire once and never repeat (`:192`). `OnEventEnded` (`:195-204`) checks `_disposed` before re-rendering.
  - **`FormatEventDate`** (`:360-367`): formats the date with a pattern read from a *resource* (`L["Hero.DateFormat"]`) against `CultureInfo.CurrentCulture`, so both the layout and the month names follow the selected language ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)).
  - **`Dispose`** (`:369-376`): sets `_disposed`, cancels and disposes the CTS, and both stops (`Change(-1, -1)`) and disposes the phase timer. Stopping before disposing is what prevents a callback already in flight from touching a torn-down component.
- **Why it's built this way**: the landing page is the app's most-hit surface and the post-login destination, so its correctness budget is dominated by two failure modes that have nothing to do with its content: a slow backend blocking the prerender, and a per-second render loop multiplied by every connected circuit. Both are solved structurally (skip the fetch, fence the tick) rather than by tuning, and every dynamic block has a defined empty state, so the page is never blank. Routing the three reads through [IEventUIService](#ieventuiservice), [ISponsorUIService](#isponsoruiservice), and [IPartnerUIService](#ipartneruiservice) keeps the event-scoping filter server-side and lets the page consume the same [Result](group-01-result-error-handling.md#result)-based service layer every other page in the group uses. The conditional calls to action follow the same discipline: the hero ticketing button and the sponsorship packet block each render only when the featured event publishes the corresponding URL (`ADCHome.razor:79`, `:361`), and hide entirely otherwise rather than offering a dead link, which the markup comments state at both sites. The two ticketing buttons (hero and workshops) are further gated on `TicketsOnSale()`, so the page never sells tickets to an event already under way or over.
- **Where it's used**: resolved as the home component by each head's `ADCHomePageContent`. The Web client points `ComponentType` straight at this shared component (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web.Client/Pages/ADCHomePageContent.cs:13`); the MAUI head points at a thin local wrapper page that renders `<ADCHome />` with no parameters (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Pages/ADCHomePageContent.cs:10`, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/Pages/ADCHome.razor:6`). [Rubric §28, Front-End Testing]: a bUnit suite renders the page directly (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Home/ADCHomeTests.cs`), covering the hero eyebrow and title class, the workshop cards and their links, the ticketing call to action with and without a URL (`:163`, `:220`), and the partners band ordering and empty state (`:256`, `:306`). Two suites hold it to account from outside as well: the brand-token fitness test above and the E2E pseudo-localization sentinel, which probes this page's `Location.OpenInMaps` resource and settles on the always-rendered `.location-section`, precisely because that button is static markup rather than event-load-gated (`MMCA.ADC/Tests/E2E/MMCA.ADC.E2E.Tests/Workflows/PseudoLocalizationTests.cs:35-48`).
- **Caveats / not-in-source**: the page's own countdown window is not identical to the selector's. `UpdateCountdown` starts the event at `EventStartTime = 08:00` local (`:44`, applied at `:339`), while [CurrentEventSelector](group-17-conference-domain.md#currenteventselector) starts its live window at midnight local (`MMCA.ADC.Conference.Shared/Events/CurrentEventSelector.cs:71`). Both end at midnight after the last day (`CurrentEventSelector.cs:70`; `:340` here). So between midnight and 08:00 on day one, the selector already treats the event as live while the hero still shows a countdown. Whether that is intended is not determinable from source. Also note the two hard-coded fallbacks used when no event loads: the date `2026-10-17` (`:46-49`), whose comment warns it must track the published event date or the hero date and countdown visibly jump once the real event arrives, and the venue address (`:117`).

### SessionAssetComposer

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/SessionAssets/SessionAssetComposer.razor.cs:24` · Level 0 · class (Blazor code-behind)

- **What it is**: the input surface for one new session material, add-a-link or pick-a-file, extracted out
  of [`SessionAssetsPanel`](#sessionassetspanel) as its own component. It owns the two link text fields
  and validates and normalizes the typed address before ever raising an event; the panel still owns the
  cap check, the actual write, and every status message.
- **Depends on**: `SessionAssetsPanel` as its only host (line 43, `_fileInputId`), and the Blazor primitives
  `EventCallback<T>` and `InputFileChangeEventArgs`/`IBrowserFile` (lines 35, 38, 41, 80). No first-party
  service or domain type.
- **Concept introduced, a composer that validates before it emits.** Rather than raise a raw string and let
  the host re-validate, `AddLinkAsync` (lines 60-78) checks `CanSubmitLink` (lines 50-51) and normalizes the
  address through `TryNormalizeWebUrl` (lines 100-125) itself, and only ever raises one of two outcomes:
  `OnAddLink` with the trimmed title and the normalized absolute URL, or `OnInvalidLinkAddress` with no
  payload at all, leaving the host to word the refusal. `[Rubric #19, State Management & Data Flow]`
  assesses where UI state is owned: the draft fields (`_newLinkTitle`, `_newLinkUrl`, lines 47-48) live
  entirely in the composer, and `ClearDraft` (lines 54-58) is the only way the host reaches back in, called
  only once a write has actually succeeded (the host's `AddLinkAsync` calls `_composer?.ClearDraft()` after
  `MutateAsync` reports success).
- **Walkthrough**
  - `Disabled` (line 32) is one flag the host sets whenever every control should render inert (at the
    session's material cap or mid-write), rather than the composer re-deriving that from state it does not
    own.
  - `_fileInputId` (line 45) is generated per instance with `Guid.NewGuid():N`, because a page renders one
    composer per session and a fixed id would collide across composers and mis-point the file input's
    label.
  - `AddLinkAsync` (lines 60-78) re-checks `CanSubmitLink`, normalizes through `TryNormalizeWebUrl`, echoes
    the normalized URL back into `_newLinkUrl` (line 75, so the speaker sees the address that will actually
    be stored) before raising `OnAddLink` with the trimmed title and normalized URL.
  - `OnFileSelectedAsync` (lines 80-88) forwards the picked `IBrowserFile` through `OnFileSelected`; it does
    no size or format check itself, that stays the host's job against `SessionAssetLimits`.
  - `TryNormalizeWebUrl` (lines 100-125) accepts a value that already parses as an absolute `http`/`https`
    URL as-is (`Ordinal` scheme comparison, lines 107-108, matching the domain invariant and the
    FluentValidation rule that guard the same value server-side), and otherwise prefixes a scheme-less
    value with `https://` and re-parses (lines 111-122), so a speaker pasting `github.com/me/repo` is
    treated as a web address rather than rejected outright.
- **Why it's built this way**: pulling the add-link fields and their normalization out of the panel keeps
  the panel's `MutateAsync` gateway focused on the write itself, and gives the input surface a
  `ClearDraft` the host can call only when a write actually lands, so a refused write leaves the speaker
  with what they typed instead of silently emptying the fields.
- **Where it's used**: rendered inside [`SessionAssetsPanel`](#sessionassetspanel)'s markup as the add-material
  affordance.
- **Caveats / not-in-source**: `TryNormalizeWebUrl` duplicates the method of the same name and shape that
  used to live on `SessionAssetsPanel` itself (removed by the same change that added this component);
  whether a shared helper was considered instead of the duplication is not determinable from source.

### NewestLoadTracker<T>
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/NewestLoadTracker.cs:14` · Level 0 · class (internal sealed, generic)

- **What it is**: a tiny tracker that makes overlapping asynchronous loads all resolve to the result of the newest one. `Track` records a load as the newest and returns a task that completes with the newest load's result (`NewestLoadTracker.cs:24-28`).
- **Depends on**: nothing beyond `Task<T>`; the only state is `_newest` (`:16`).
- **Concept introduced, newest wins without cancelling.** A grid can issue a second `ServerData` call while the first is still waiting on a prerequisite. Rather than let the superseded call paint its own (possibly empty) page, `NewestResultAsync` (`:30-40`) awaits its own load, then loops while `_newest` is a different task, switching to it and awaiting it, until the task it just finished is the newest. Every caller therefore returns the same final data. The doc (`:18-22`) states the contract: call `Track` before anything yields, so an earlier load resuming afterwards already sees this one as its successor. `[Rubric §19, State Management & Data Flow]`.
- **Walkthrough**
  - `Track(load)` (`:24-28`) assigns `_newest = load` (`:26`) and returns `NewestResultAsync(load)` (`:27`), so the assignment happens synchronously on the caller's turn.
  - `NewestResultAsync` (`:30-40`): the `while (_newest is { } newest && !ReferenceEquals(newest, load))` loop (`:33`) advances `load` and `data` (`:35-36`) until nothing newer exists, then returns `data` (`:39`).
- **Why it's built this way**: cancelling the older load is not an option here because the older load is the grid's own pending request; making it answer with the newer result removes the visible flash of an empty page without touching the grid.
- **Where it's used**: held as `_gridLoads` and applied in `PublicSessionList.LoadServerData` (`PublicSessionList.razor.cs:44`, `:211-212`), where it fixes the U-35 case of a load superseded while waiting on the event scope.

### PublicSessionEventScope
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionEventScope.cs:14` · Level 0 · class (internal sealed)

- **What it is**: the coordinator for the page's events lookup. It remembers the initial lookup task, reports whether a lookup is still pending, and lets overlapping grid loads await it, re-issuing it at most once while the scope is unresolved so the Retry button heals a transient failure (`PublicSessionEventScope.cs:18-22`, `:31-35`).
- **Depends on**: nothing beyond `Task` and delegates supplied by the caller (`scopeUnresolved`, `reissue`, `onReissued`, `:36`); state is `_lookup` and `_resolutionsInFlight` (`:16-17`).
- **Concept introduced, a shared single re-issue.** Several grid loads can wait on the same failed lookup. `EnsureAsync` (`:36-68`) counts itself in `_resolutionsInFlight` (`:38`), awaits the current lookup (`:45`), and if the lookup it waited on has since been replaced by a sibling load's re-issue it joins that new one instead and marks itself as retried (`:47-53`). It only re-issues when it has not retried and the scope is still unresolved (`:55-62`), storing the new task in `_lookup` and calling `onReissued` so the page can re-render its pending state. The result is at most one extra lookup however many loads overlap. `[Rubric §29, Resilience & Business Continuity]`.
- **Walkthrough**
  - `Pending` (`:23`) is true while `_lookup` has not completed or any `EnsureAsync` call is still resolving, because a resolving load may yet re-issue a failed lookup (doc `:19-22`).
  - `Start(lookup)` (`:27`) records the page's initial lookup and returns it for the caller to await.
  - `EnsureAsync` (`:36-68`) decrements `_resolutionsInFlight` in a `finally` (`:65-67`), so `Pending` cannot stick after a fault.
- **Why it's built this way**: the page previously held the lookup task and the retry rule itself; pulling it out gives the retry-race behavior a home that can be exercised without rendering the grid.
- **Where it's used**: held as `_eventScope` by `PublicSessionList` (`PublicSessionList.razor.cs:43`); `Start` is called in `OnInitializedAsync` (`:128`), `Pending` backs `EventsLookupPending` (`:163`), and `EnsureAsync` backs `EnsureEventScopeAsync` (`:178-179`).

### MyScheduleArrival
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/MyScheduleArrival.cs:9` · Level 0 · class (internal sealed)

- **What it is**: a two-field edge detector that recognises the My Schedule deep link (`?mine=true`) arriving as a parameter update on a schedule list that is already open, rather than as a fresh page load (class doc, `MyScheduleArrival.cs:3-8`, tags A-23 and Run 20 D4).
- **Depends on**: nothing; its only state is the last `mine` value seen, `_last` (`:11`), and whether any parameter set has been seen yet, `_seen` (`:12`).
- **Concept introduced, telling a later arrival from the first load.** The list page rewrites its URL without `mine` after its first load, so a home-screen shortcut tapped while the list is open turns the value from unset to true with no fresh initialization; the first parameter set is the fresh load itself, which the page's `OnInitializedAsync` already handles (doc `:4-7`). `Arrived(mine)` (`:17-23`) therefore reports true only when `mine` is true now, was not true last time, and an earlier parameter set has already been seen (`:19`), then records the value and marks the instance as seen (`:20-21`). The first call can never report an arrival, which is what keeps the two paths from both acting on one deep link. `[Rubric §25, Navigation & Information Architecture]`.
- **Walkthrough**
  - `Arrived` (`:17-23`, doc `:14-16`) is the only member: it takes the page's current `mine` query value and returns whether this call is a later arrival of `mine=true` (`:22`). It updates its state on every call, so a repeated `true` (no transition) does not fire twice.
- **Why it's built this way**: Blazor reuses the open page component and only re-supplies query parameters when the URL changes, so the transition has to be detected across `OnParametersSetAsync` calls; holding that rule in a small class keeps the page's lifecycle override to one condition.
- **Where it's used**: held as `_mineArrival` by [`PublicSessionList`](#publicsessionlist) (`PublicSessionList.razor.cs:59`) and called in its `OnParametersSetAsync` (`:108`), where an arrival sends a signed-out reader to sign in exactly as a fresh deep-link load does (remarks `:103-104`).

### SessionAssetDisplay

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/SessionAssets/SessionAssetDisplay.cs:14` · Level 2 · internal static class

- **What it is**: a small, stateless helper shared by the two session-materials components: it picks the
  icon for an asset and formats a byte count for display. Everything on it is a pure function over its
  arguments.
- **Depends on**: `SessionAssetDTO` and `SessionAssetKind`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/SessionAssets/SessionAssetDTO.cs`,
  `.../SessionAssets/SessionAssetKind.cs`), `SessionAssetLimits.MaxFileBytes` (line 17). Externals:
  MudBlazor `Icons.Material.Filled.*` (lines 30-36, 51, 54), `System.Collections.Frozen.FrozenDictionary`
  (line 27), `System.Globalization.CultureInfo` (lines 75, 79).
- **Concept introduced, deriving display facts instead of storing them.** Neither the icon nor the
  formatted size is persisted anywhere; both are computed on demand from the asset's `Kind` and stored
  byte count, so a rendering change (a new icon, a different rounding) touches this one file and nothing
  in the data model.
  `[Rubric §15, Best Practices & Code Quality]` assesses whether a number lives in one place: the upload
  cap shown in the UI hint and the over-size message is `MaxFileMegabytes` (line 17), derived from
  `SessionAssetLimits.MaxFileBytes` by division rather than restated as a literal, so the client hint and
  the server-enforced cap cannot drift apart.
  `[Rubric §27, Internationalization]` assesses whether user-facing text is externalized: `FormatSize`
  returns the numeric amount and a resource key (`"Size.Megabytes"`, `"Size.Kilobytes"`, `"Size.Bytes"`),
  not a formatted sentence, so the caller composes it through its own localizer and a Spanish reader sees
  "1,4 MB" rather than an English-punctuated string (doc, lines 57-60).
- **Walkthrough**
  - `IconsByExtension` (lines 22-37) is a `FrozenDictionary<string, string>` built over
    `StringComparer.OrdinalIgnoreCase`, mapping seven extensions (`.pdf`, `.pptx`, `.docx`, `.xlsx`,
    `.zip`, and `.md` / `.txt` sharing the article icon, lines 30-36) to MudBlazor icons. Its doc comment
    (lines 22-26) gives both choices: the comparison ignores case, so `deck.pptx` and `DECK.PPTX` name the
    same format, and a lookup rather than a switch makes the closed set read as data, so adding a format is
    one entry. Because the comparer owns the casing, no extension is ever upper- or lower-cased.
  - `IconFor(SessionAssetDTO asset)` (lines 45-55) null-guards (line 47), returns the link icon outright
    for `SessionAssetKind.Link` (lines 49-52), and otherwise looks `ExtensionOf(asset)` up in
    `IconsByExtension` through `GetValueOrDefault`, falling back to the generic `InsertDriveFile` icon
    (line 54).
  - `FormatSize(long sizeBytes)` (lines 63-76) picks the largest unit the value clears (megabytes, then
    kilobytes, then bytes, lines 65-75) and rounds through `Round` (lines 78-79), which formats with
    `"0.#"` under `CultureInfo.CurrentCulture` so the decimal separator matches the active locale.
  - `ExtensionOf(SessionAssetDTO asset)` (lines 86-98) reads the extension off the stored blob name
    first, and only falls back to parsing the asset's `Url` when the blob name is blank (lines 90-93). It
    returns `Path.GetExtension(name)` as stored, with its dot and in its original case (doc line 82,
    lines 95-97). The doc comment states why the order matters (lines 81-85): a blob URL can carry a
    signature query string, and taking the extension from the URL first would yield the query string
    rather than the file's actual format.
- **Why it's built this way**: both helpers are pure and side-effect-free, so a component that needs an
  icon or a formatted size calls a static method instead of duplicating the lookup or the rounding logic;
  keeping the file extension check on the blob name first (not the URL) is what keeps the icon correct
  for a signed download link.
- **Where it's used**: `IconFor` renders the material icon on
  [`SessionAssetsPanel`](#sessionassetspanel) and [`SessionAssetsDownloadList`](#sessionassetsdownloadlist);
  `FormatSize` backs `DescribeSize` on both of those components
  (`.../SessionAssets/SessionAssetsPanel.razor.cs:308`,
  `.../SessionAssets/SessionAssetsDownloadList.razor.cs:58`); `MaxFileMegabytes` is quoted in
  [`SessionAssetsPanel`](#sessionassetspanel)'s over-size message (`.../SessionAssetsPanel.razor.cs:153`).
  The icon lookup is pinned by `SessionAssetDisplayIconTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/SessionAssets/SessionAssetDisplayIconTests.cs`).
- **Caveats / not-in-source**: the lookup (lines 30-36) recognizes seven extensions explicitly; any
  other extension, including one the API itself accepts, falls back to the generic file icon. Whether the
  set of icons is meant to track the server's allowed-format list is not determinable from this source.

### PublicSessionListFilterBar
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionListFilterBar.razor.cs:16` · Level 3 · class (Blazor code-behind)

- **What it is**: the presentational filter bar for [`PublicSessionList`](#publicsessionlist): the privileged-reader Filter-by-Event picker (or the locked "Showing" chip for everyone else), the debounced title search box, the Room picker, the All Sessions / My Schedule toggle, and the share-my-schedule action (class doc, `PublicSessionListFilterBar.razor.cs:9-15`).
- **Depends on**: [`EventDTO`](group-17-conference-domain.md#eventdto) and [`RoomDTO`](group-17-conference-domain.md#roomdto) (`:2`); [`IScreenshotService`](group-26-device-capability-layer.md#iscreenshotservice), [`IShareService`](group-26-device-capability-layer.md#ishareservice), and [`IToastService`](group-15-common-ui-framework.md#itoastservice) (`:18-20`). Its `Rooms` option set is produced by [`PublicScheduleRoomOptions`](#publicscheduleroomoptions).
- **Concept introduced, the container/presentational split.** The bar owns **no** filter state. Every value arrives as a `[Parameter]` and every change leaves through a matching `EventCallback`: `IsPrivileged` (`:26`), `Events` (`:29`), `SelectedEventId` / `SelectedEventIdChanged` (`:32`, `:35`), `SearchString` / `SearchStringChanged` (`:38`, `:41`), `Rooms` (`:47`), `SelectedRoomId` / `SelectedRoomIdChanged` (`:50`, `:53`), and `ShowMyScheduleOnly` / `ShowMyScheduleOnlyChanged` (`:56`, `:59`). The page stays the single source of truth and the bar is a pure view over it, with no lifecycle method of its own. `[Rubric §18, UI Architecture & Component Design]` (assesses decomposition and separation of layout from behavior) and `[Rubric §19, State Management & Data Flow]` (assesses where mutable state lives): with nothing to initialize, the bar cannot drift from the data the grid actually fetched.
  Three details reward a close read. The parameter is `IsPrivileged`, not "is organizer", because the privileged read audience is a role set ([`ConferenceReadAudience`](group-17-conference-domain.md#conferencereadaudience)) rather than one role. `Rooms` documents its own empty case (`:43-46`): an empty list hides the Room picker entirely, because an event with no rooms has nothing to narrow by, so a control with no meaningful options is removed rather than shown disabled (`[Rubric §24, Forms, Validation & UX Safety]`). And the localizer injected in the markup is `IStringLocalizer<PublicSessionList>`, not one of its own (`PublicSessionListFilterBar.razor:3`), so the split into three components did not split the page's resource file into three. `[Rubric §27, Internationalization]`.
- **Walkthrough**
  - `GetSelectedEventName()` (`:61-62`): resolves the chip label from the passed-in `Events` list, returning empty when nothing is selected.
  - `ShareScheduleAsync()` (`:64-87`): captures the current view to a file through [`IScreenshotService`](group-26-device-capability-layer.md#iscreenshotservice) and hands it to [`IShareService`](group-26-device-capability-layer.md#ishareservice) as `image/png` (`:68-70`); a null capture or a failed share collapses into one warning toast (`:72`), and the `||` short-circuit means a null path never reaches the share call. The whole body sits in a `try` that swallows `OperationCanceledException` as expected disposal or an InteractiveAuto transition (`:75-78`) and turns any other exception into the same warning toast (`:80-86`): it runs from an `OnClick` callback, where on the native heads an escaped exception is fatal to the host (comment `:83-84`, tag A-08). The broad catch is the one deliberate CA1031 exception in the file, so the suppression is scoped to that single `catch` line by a `#pragma warning disable` / `restore` pair carrying the same justification (`:79`, `:81`) rather than silenced project-wide. This is a native-head capability ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) Wave 3) that degrades quietly on the web. `[Rubric §29, Resilience & Business Continuity]`.
- **Why it's built this way**: pushing all filter state to the page means the same chrome can sit above both the desktop grid and the mobile card list without either layout owning a second copy of the filters.
- **Where it's used**: rendered once by [`PublicSessionList`](#publicsessionlist) (`PublicSessionList.razor:28-38`); its callbacks land on that page's `OnEventFilterChanged`, `OnSearchChanged`, `OnRoomFilterChanged` and `OnMyScheduleToggled` handlers (`PublicSessionList.razor.cs:246-269`).

### PublicSessionBookmarkState
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionBookmarkState.cs:13` · Level 4 · class (internal sealed, primary constructor)

- **What it is**: the reader-and-bookmarks state for [`PublicSessionList`](#publicsessionlist): whether the reader is signed in, their user id, and the dictionary of starred sessions (session id to bookmark id, `PublicSessionBookmarkState.cs:31`). The same dictionary instance is handed to [`PublicSessionListView`](#publicsessionlistview), which patches it in place as stars toggle. Its values are nullable `UserSessionBookmarkIdentifierType?`: a star set by an add queued offline has no server bookmark id yet, so its value is `null` until the next read (doc `:26-30`, [ADR-144](https://ivanball.github.io/docs/adr/144-offline-writes-and-delta-reads.html)).
- **Depends on**: the cascaded `Task<AuthenticationState>?` and the optional [`ISessionBookmarkUIService`](group-22-engagement-module.md#isessionbookmarkuiservice) as primary-constructor parameters (`:13-15`); [`ClaimsPrincipalExtensions`](group-08-auth.md#claimsprincipalextensions)'s `GetUserId` (`:79`); [`Result`](group-01-result-error-handling.md#result) for the kept failure (`:18`).
- **Concept introduced, a load whose failure is kept rather than thrown.** The state is built from the page's already-resolved authentication task and bookmark service, so it has no `[Inject]` surface of its own. `StartLoad` (`:38-42`) runs `LoadAsync` and stores the task, because the page must start it eagerly: the grid's first `ServerData` call can race ahead of initialization (doc `:33-36`). `[Rubric §19, State Management & Data Flow]` (assesses where mutable state lives and how loads are ordered).
- **Walkthrough**
  - `LoadAsync` (`:67-98`) returns immediately when there is no authentication task or no bookmark service (`:69-72`), so a disabled Engagement module leaves the reader anonymous with an empty dictionary. Otherwise it awaits the authentication state, reads the id through `GetUserId` (`:79`, accepting both the `sub` claim and the `NameIdentifier` form the bearer handler maps it to), sets `CurrentUserId` and `IsAuthenticated` (`:81-82`), and loads the bookmarked ids (`:86`). The failure is stored in `_loadFailure` (`:87`) and a success replaces `BookmarkedSessions` (`:88-91`), widening each server-confirmed id to the nullable value type (`:90`) so the read and an offline-queued star share one dictionary shape. `OperationCanceledException` is swallowed as expected disposal or an InteractiveAuto transition (`:94-97`).
  - `EnsureAsync(showMyScheduleOnly)` (`:51-65`) awaits the load task and returns `null` unless My Schedule is active for a signed-in reader whose read failed (`:58-61`). In that case it re-issues the load once (`:63`) and returns the still-held failure (`:64`), so the page shows an error, not an empty schedule (doc `:44-48`). Plain browsing is unaffected: a failed read only leaves the stars unset (comment `:84-85`). `[Rubric §29, Resilience & Business Continuity]`.
- **Why it's built this way**: My Schedule is the one view that cannot be answered without the bookmark read, so the failure has to be kept somewhere the fetch path can see it. Holding it here keeps that rule out of the page.
- **Where it's used**: created per page initialization as `_bookmarks` (`PublicSessionList.razor.cs:176-177`), awaited by `FetchSessionsAsync` through `EnsureAsync` (`:297`), and read for `IsAuthenticated` and `BookmarkedSessions` when building the request (`:307`, `:316`); the page's markup hands `IsAuthenticated`, `CurrentUserId` and the `BookmarkedSessions` instance down to [`PublicSessionListView`](#publicsessionlistview) (`PublicSessionList.razor:57-60`).

### PublicSessionListView
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionListView.razor.cs:24` · Level 4 · class (Blazor code-behind)

- **What it is**: the presentational session-list view for [`PublicSessionList`](#publicsessionlist): the mobile infinite-scroll card list and the desktop server-paged data grid, including the inline bookmark stars and their toggle flow (class doc, `PublicSessionListView.razor.cs:13-23`).
- **Depends on**: [`SessionDTO`](group-17-conference-domain.md#sessiondto), the optional [`ISessionBookmarkUIService`](group-22-engagement-module.md#isessionbookmarkuiservice) (`:77`) and the [`BookmarkWriteOutcome`](group-22-engagement-module.md#bookmarkwriteoutcome) its `SetBookmarkedAsync` returns (`:170`, `:192`, `:205`), [`SpeakerInfo`](#speakerinfo) (`:87`), [`Result`](group-01-result-error-handling.md#result) in the mobile fetch delegate's signature (`:96`), [`ConferenceRoutePaths`](#conferenceroutepaths) (`:228`), [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem) (`:113`, rendered at `PublicSessionListView.razor:15`), [`IToastService`](group-15-common-ui-framework.md#itoastservice) and [`IHapticFeedbackService`](group-26-device-capability-layer.md#ihapticfeedbackservice) (`:26-27`), plus MudBlazor's `MudDataGrid<T>` / `GridState<T>` / `GridData<T>` and `NavigationManager` (`:28`).
- **Concept introduced, the presentational child that patches container-owned state in place.** Like [`PublicSessionListFilterBar`](#publicsessionlistfilterbar), the view owns no fetch or filter state: the page hands down its `ServerData` and `FetchPageResult` delegates (`:93`, `:96`), its paging parameters (`:59-65`), the speaker and room lookups (`:87`, `:90`), its layout-known, loading, failure and empty-confirmed flags (`:37-56`), and the shared `BookmarkedSessions` dictionary (`:84`). The subtlety is that the view **mutates that dictionary in place** when a star is toggled (`AddBookmarkAsync` writes `BookmarkedSessions[sessionId] = outcome.BookmarkId` at `:200`, `RemoveBookmarkAsync` removes at `:177`), so the page's My Schedule fetch, which reads the same dictionary to scope the query, sees the change without a round trip. The dictionary's values are nullable (doc `:79-83`): a star set by an add queued offline maps to a `null` bookmark id until the next read. The class doc names the sibling that uses the same pattern, [`SessionLivePollPanel`](group-23-engagement-live-layer.md#sessionlivepollpanel) (`:18-19`). It also exposes the captured `Grid` (`:107`) and the phone card list as `MobileList` (`:113`) so the page's [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) overrides (`GridRef`, `MobileListRef`) keep restoring rows-per-page and current page and let the base save its filters before the phone list reloads (docs `:102-106`, `:109-112`). `[Rubric §18, UI Architecture & Component Design]` and `[Rubric §19, State Management & Data Flow]`: state has exactly one owner (the page) and one mutation point (this component).
  The class doc also records a deliberate omission (`:21-22`): the list shows no track or category chips, because the detail page is where a session's categories are read and the list stays scannable on time, speakers, and room. `[Rubric §25, Navigation & Information Architecture]`.
- **Walkthrough**
  - `IsLayoutKnown` (`:37`, doc `:33-36`) is the page's own [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto)`.IsLayoutKnown` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs:87`), passed down at `PublicSessionList.razor:50`. It is false until the first viewport notification, while `IsMobile` (`:31`) is only its default, so until then the view renders neither layout: the markup shows a shared viewport-high `list-layout-pending` placeholder with an indeterminate progress bar and fetches nothing (`PublicSessionListView.razor:4-11`, tag X-17). The parameter defaults to `true` (`:37`), so a host that never supplies it renders as before. `[Rubric §23, Front-End Performance & Rendering]`.
  - `Loading`, `LoadFailed` and `EmptyConfirmed` (`:43-56`): three page-owned parameters, all passed down by the page (`PublicSessionList.razor:51-53`). `Loading` is the page's load in flight or the event scope still pending (doc `:39-42`); `LoadFailed` drives the inline error-with-retry empty content (`:45-46`). `EmptyConfirmed` (`:56`) is a parameter rather than a value the view derives: the page passes its [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto)`.EmptyConfirmed` (the newest load completed with no rows) AND its event scope resolved (`PublicSessionList.razor:53`). The doc (`:48-55`) records why it cannot be derived from `Loading`: the loading state ends, and renders, before `MudDataGrid` has received the rows, and the grid paints `NoRecordsContent` in every render where it holds none, so a gate on the flags flashed the empty text before a non-empty page (U-35). Both `ListNoRecordsContent` slots consume it (`PublicSessionListView.razor:191`, `:196`). `[Rubric §24, Forms, Validation & UX Safety]`.
  - `ReloadAsync` (`:119-122`) is private: it resets `MobileList` on a phone and otherwise reloads the grid's server data, for a retry or a removed My Schedule row. Its doc (`:115-118`) states the boundary: no filter changed, so nothing is saved, and a filter change goes through the page instead.
  - `IsBookmarked` (`:124-125`) is a dictionary lookup, so star state costs nothing per row.
  - `CanBookmark` (`:130-134`): a session is bookmarkable only when the user is authenticated, the Engagement-owned service resolved, the session is not a service session, and [`SessionStatuses`](group-17-conference-domain.md#sessionstatuses)`.IsEligible` accepts its status. The comment (`:127-129`) records this as the BR-49 allow-list (unset or `"Accepted"`), the same rule the server-side bookmark validation applies, precisely so the UI never shows a star the server would then reject. `[Rubric §11, Security]` and `[Rubric §24, Forms, Validation & UX Safety]`.
  - `ToggleBookmarkAsync` (`:136-163`): guards re-entry with a **per-session** `HashSet` whose `Add` doubles as the guard test (`:138`, field at `:100`), fires `Haptics.Click()` (`:142`, a no-op off native heads), then removes when the session is a key in the dictionary and adds otherwise (`:146`), so a starred session with a `null` id still toggles to a remove. It catches `OperationCanceledException` as expected teardown or an InteractiveAuto transition (`:155-158`) and clears the guard entry in the `finally` (`:161`). The per-session guard is a fixed defect worth reading: the comment at `:98-99` records that a single global in-flight flag made one slow toggle swallow every other star's click, so the list stopped responding until that request came back.
  - `RemoveBookmarkAsync` (`:165-186`): one `SetBookmarkedAsync(CurrentUserId, sessionId, bookmarked: false, bookmarkId)` call with the possibly-null id (`:170`). The comment (`:167-169`) records that the service treats an already-gone (404) bookmark as removed, and either resolves a missing id or cancels the still-queued add, so only a real miss keeps the star and raises the error toast (`:171-175`). Otherwise it clears the entry (`:177`), toasts through `ToastWritten` (`:178`), and reloads the My Schedule view only when the outcome was not queued (`:182-185`): a removal kept on the device has not reached the server, so a reload would only bring the row back or fail (comment `:180-181`).
  - `AddBookmarkAsync` (`:188-202`): `SetBookmarkedAsync(..., bookmarked: true, knownBookmarkId: null)` (`:192`). A write that was neither confirmed nor queued leaves the star unset, so the page reports a warning rather than a success toast that would contradict its own UI (`:193-197`, comment `:190-191`); otherwise it stores `outcome.BookmarkId`, `null` for a queued add, after which the next tap is still a remove (`:199-200`), and toasts (`:201`).
  - `ToastWritten` (`:205-215`): an info toast for a queued write (`Snackbar.ScheduleQueuedOffline`, "saved on this device", doc `:204`) and the confirmed message as a success toast otherwise. This is the list's side of [ADR-144](https://ivanball.github.io/docs/adr/144-offline-writes-and-delta-reads.html): a star toggled with no network is kept on the device and the reader is told so, rather than shown a failure. `[Rubric §29, Resilience & Business Continuity]`.
  - `GetSpeakerList` (`:217-225`) maps a session's `SessionSpeakers` to display names through the passed-in lookup, skipping ids the lookup does not know; `OnMobileCardClick` (`:227-228`) routes to [`PublicSessionDetail`](#publicsessiondetail) through [`ConferenceRoutePaths`](#conferenceroutepaths).
- **Why it's built this way**: separating the grid and card layouts from the page's fetch-and-filter logic lets one bookmark implementation serve both, while the page remains the owner of every piece of state either layout renders.
- **Where it's used**: rendered by [`PublicSessionList`](#publicsessionlist), which holds it as `_view` (`PublicSessionList.razor.cs:41`, captured at `PublicSessionList.razor:48`), reads `_view?.Grid` and `_view?.MobileList` for its `GridRef` and `MobileListRef` overrides (`PublicSessionList.razor.cs:117-118`), and passes `_view?.MobileList` to the base's `ReloadActiveLayoutAsync` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs:1879`) through its `ReloadViewAsync` helper for every filter change (`PublicSessionList.razor.cs:274`). The bookmark flow is pinned by `PublicSessionListViewBookmarkTests` (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Public/Sessions/PublicSessionListViewBookmarkTests.cs`).

### SessionBookmarkButton

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/SessionBookmarkButton.razor.cs:27` · Level 4 · class (Blazor code-behind)

- **What it is**: the standalone bookmark star for one session, extracted out of
  [`PublicSessionDetail`](#publicsessiondetail) so that page no longer has to inject the
  Engagement-owned bookmark service or carry a reader's authentication state just to draw one toggle.
- **Depends on**: optionally [`ISessionBookmarkUIService`](group-22-engagement-module.md#isessionbookmarkuiservice),
  resolved through `IServiceProvider` (`:29`), and the [`BookmarkWriteOutcome`](group-22-engagement-module.md#bookmarkwriteoutcome)
  its `SetBookmarkedAsync` returns (`:122-123`); [`IToastService`](group-15-common-ui-framework.md#itoastservice)
  and [`IHapticFeedbackService`](group-26-device-capability-layer.md#ihapticfeedbackservice) (`:30-31`);
  the `SessionId` parameter typed as `SessionIdentifierType` (`:38`); `UserIdentifierType` and
  `UserSessionBookmarkIdentifierType?` for its local state (`_currentUserId` and `_bookmarkId`, `:48-50`); and
  [`ClaimsPrincipalExtensions`](group-08-auth.md#claimsprincipalextensions)'s `GetUserId`, read off the
  cascading `AuthenticationStateTask` (`:35`, `:86`).
- **Concept introduced, an optional cross-module service resolved per component instance rather than
  per page.** Like the pages that used to hold this logic, Blazor's `[Inject]` has no optional mode (an
  unregistered service throws at render), so `BookmarkService` is resolved with
  `ServiceProvider.GetService<T>()` in `OnInitialized` (`:53-57`) and every call site null-checks before
  using it. Because the resolution now happens once per rendered star instead of once per hosting page,
  moving it here is what let [`PublicSessionDetail`](#publicsessiondetail) drop its own copy of the same
  pattern entirely. `[Rubric section 7, Microservices Readiness]` (assesses that a module can be
  switched off without breaking its consumers) and `[Rubric section 18, UI Architecture & Component
  Design]` (assesses decomposition: one focused component owns one piece of optional behavior instead
  of every host page repeating it).
- **Walkthrough**
  - `LifetimeToken` (`:45`, comment `:42-44`) is `_cts.LifetimeToken()`: reading `Token` off a disposed source
    throws `ObjectDisposedException`, and because `Dispose` cancels before it disposes, a read or toggle that
    resumes after the reader navigated away gets a cancelled token and ends through its
    `OperationCanceledException` catch. The bookmark read and the toggle write pass it (`:94`, `:123`).
  - `OnParametersSetAsync` (`:59-71`, a non-async override that returns `Task.CompletedTask` on a skip and otherwise `LoadBookmarkStateAsync()`'s task) skips the read during SSR prerender for the reason every other
    interactive page states: under InteractiveAuto the interactive instance re-runs this method, so
    without the guard every visit would fetch the reader's bookmarks twice; the prerender pass renders
    the unset star. It then reloads only when `SessionId` actually changed (`:64`, `:69-70`).
  - `LoadBookmarkStateAsync` (`:73-105`): awaits the cascading authentication state, reads the identifier
    through `GetUserId` (`:86`, accepting both the `sub` claim and the `NameIdentifier` form the bearer
    handler maps it to, and parsing invariantly), then loads the bookmarked ids; a failed read is
    non-critical and leaves the star unset (`:93-99`).
  - `ToggleBookmarkAsync` (`:107-161`): a single `_isTogglingBookmark` re-entry guard (`:109`, set at
    `:115`), a haptic click (`:113`, a no-op off native heads), then one `SetBookmarkedAsync` write
    (`:122-123`) whose direction is the star's own state (`bookmark = !_isBookmarked`, `:121`), passing the
    held `_bookmarkId` only on a remove. The comment (`:118-120`) states why the star decides and the held
    id does not: a star set by an add queued offline has no id until the next read, and its next tap must
    be a remove (the service resolves the id, or cancels the queued add), not a second add. A write that
    was neither confirmed nor queued leaves the star where it was, with a warning toast for an add and an
    error toast for a remove (`:127-139`, comment `:125-126`). Otherwise the star flips, an add keeps
    `outcome.BookmarkId` (`null` while queued, `:141-142`), and a queued write raises the
    `Snackbar.ScheduleQueuedOffline` info toast instead of the added or removed success toast (`:144-151`,
    [ADR-144](https://ivanball.github.io/docs/adr/144-offline-writes-and-delta-reads.html)). The body
    catches `OperationCanceledException` as expected component disposal or an InteractiveAuto transition
    (`:153-156`) and clears the re-entry guard in the `finally` (`:157-160`). `[Rubric section 29,
    Resilience & Business Continuity]`.
  - Disposal (`:163-188`) is the standard cancel-on-disposal pattern over the component's own
    `CancellationTokenSource` (`:40`).
- **Why it's built this way**: a bookmark toggle is genuinely optional (it needs the Engagement module,
  which ADC can run without), and every page that renders a session benefits from the same fail-soft
  behavior, so the toggle is a component with its own lifecycle instead of logic duplicated per host.
- **Where it's used**: rendered by [`PublicSessionDetail`](#publicsessiondetail) for its single session's
  star, and pinned by `SessionBookmarkButtonTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Public/Sessions/SessionBookmarkButtonTests.cs`).
  [`PublicSessionListView`](#publicsessionlistview) keeps its own inline bookmark implementation
  (a per-session `HashSet` re-entry guard over a shared `BookmarkedSessions` dictionary, not this
  component), because a list needs to mutate one shared dictionary in place across many rows rather than
  own independent per-row state; both write through the same `SetBookmarkedAsync`.

### SessionAssetsDownloadList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/SessionAssets/SessionAssetsDownloadList.razor.cs:18` · Level 5 · class (Blazor code-behind, `IDisposable`)

- **What it is**: the read-only, attendee-facing list of a session's slides, links and files. It loads
  once per session and renders nothing organizers-only, no add/rename/delete affordances at all.
- **Depends on**: `ISessionAssetUIService` (line 20 injected field), `SessionIdentifierType` (line 23
  parameter), [`SessionAssetDisplay`](#sessionassetdisplay)`.FormatSize` (line 58), and the `LifetimeToken`
  extension on the `CancellationTokenSource` (line 30). Externals: Blazor
  `[Inject]`/`[Parameter]`, `System.Threading.CancellationTokenSource`.
- **Concept introduced, none new.** This component is the minimal half of the pattern
  [`SessionAssetsPanel`](#sessionassetspanel) teaches in full: load-once-per-session, swallow
  `OperationCanceledException` during disposal, dispose the `_cts` exactly once. Reading the two side by
  side is the point: this one keeps only the load and render path and drops every mutation.
  `[Rubric §19, State Management]` assesses whether fetched state is invalidated deliberately:
  `OnParametersSetAsync` (lines 36-54) returns immediately when `_loadedSessionId == SessionId` (lines
  38-41), the same reload guard the mutable panel uses, so re-rendering the same session never refetches.
- **Walkthrough**
  - `OnParametersSetAsync` (lines 36-54) sets `_loadedSessionId` (line 43), then awaits
    `SessionAssetService.GetBySessionAsync(SessionId, cancellationToken: LifetimeToken)` (line 47), where
    `LifetimeToken` (line 30, comment lines 27-29) is `_cts.LifetimeToken()`: reading `Token` off a disposed
    source throws `ObjectDisposedException`, and because `Dispose` cancels before it disposes, a load that
    resumes after the user navigated away gets an already-cancelled token and stops through its
    `OperationCanceledException` catch (line 50) instead. It leaves
    `bypassCache` at its `false` default so the attendee read is served from the shared output cache
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/SessionAssets/ISessionAssetUIService.cs:25-34`),
    and unwraps the
    [`Result`](group-01-result-error-handling.md#result) with `TryGetValue`, falling back to an empty
    list on failure (line 48) rather than surfacing an error state.
  - `DescribeSize(long sizeBytes)` (lines 56-60) forwards to
    [`SessionAssetDisplay.FormatSize`](#sessionassetdisplay) and resolves the returned unit key through
    the component's own localizer (`L[unitKey, amount].Value`, line 59).
  - The `_disposed`-guarded `Dispose(bool)` / `Dispose` pair (lines 62-84) cancels and disposes `_cts`
    exactly once, identical in shape to every other component in this group.
  - The per-instance `_headingId` (line 31) exists for the same reason as on
    [`SessionAssetsPanel`](#sessionassetspanel): a page can render more than one materials list, and a
    fixed id would break the label/heading association across instances.
- **Why it's built this way**: an attendee never edits a session's materials, so giving them a component
  with no mutation surface at all (rather than the organizer panel with `CanManage="false"`) means there
  is no upload input, no delete button and no edit state to accidentally expose in a public view.
- **Where it's used**: rendered on the public session detail page wherever attendee-visible materials are
  shown, keyed by the session's identifier.
- **Caveats / not-in-source**: a failed load renders an empty list with no visible error (line 48), so
  an attendee cannot distinguish "this session has no materials" from "the materials failed to load".

### SessionAssetsPanel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/SessionAssets/SessionAssetsPanel.razor.cs:31` · Level 5 · class (Blazor code-behind, `IDisposable`)

- **What it is**: the organizer- and speaker-facing manager for a session's materials: add a link, upload
  a file, rename or delete an asset, all behind a shared cap and a shared failure-to-message mapping. A
  `CanManage` parameter toggles it into the same read-only rendering
  [`SessionAssetsDownloadList`](#sessionassetsdownloadlist) provides. Its add-link and pick-a-file inputs
  live in a child [`SessionAssetComposer`](#sessionassetcomposer) (line 67 field `_composer`); this
  panel keeps the cap check, the write itself, and every status message.
- **Depends on**: `ISessionAssetUIService` (line 33 injected field), `SessionIdentifierType` (line 36
  parameter), [`SessionAssetComposer`](#sessionassetcomposer) (line 67), [`SessionAssetDisplay`](#sessionassetdisplay)
  for `MaxFileMegabytes` and `FormatSize`, `SessionAssetLimits.MaxAssetsPerSession` (line 69),
  `SessionAssetLinkRequest` (lines 115-121) and `SessionAssetUpdateRequest` (lines 186-190), the
  `LifetimeToken` extension on `_cts` (line 49 property), and
  [`Result`](group-01-result-error-handling.md#result) (line 214). Externals: Blazor (`[Inject]`,
  `[Parameter]`, `IBrowserFile`), MudBlazor (`Severity`), and a `DeleteConfirmation` component (line 66)
  from `MMCA.Common.UI.Components`.
- **Concept introduced, one mutation gateway for every write.** Add-link, upload-file, rename and delete
  are four different service calls, but they all route through `MutateAsync` (lines 214-238, plus the
  `Task<Result<T>>`-adapting overload at lines 244-245): set busy, run the operation, report the failure
  through `DescribeFailure` or the success through a localized toast state, reload the list, clear busy
  in a `finally`. A caller supplies only the operation delegate, the success resource key, and an
  optional post-success callback (`AddLinkAsync` clears the composer's draft, `SaveTitleAsync` calls
  `CancelEditing`).
  `[Rubric #24, Forms, Validation & UX Safety]` assesses whether a rejection is explained in place:
  `FailureResourceKeys` (lines 264-280) maps every machine-readable error code the four write paths can
  return to a resource key, with the field's own doc comment (lines 247-263) explaining two edge cases
  directly in the source (lines 252-255 and 258-261): `Http.413` is the one transport-level status in the
  table, because Kestrel refuses an over-cap request body before the friendly `SessionAsset.InvalidUpload`
  domain check ever runs, which is the one case the client-side size check (line 151) cannot catch (a body
  inflated past the cap by multipart framing); and a title refusal is listed under two different codes
  because two layers can raise it under different codes: the domain invariant emits
  `SessionAsset.Title.Empty` / `SessionAsset.Title.TooLong` (lines 275-276), while the request validator's
  `SessionAssetTitleRules` answers under `SessionAsset.Title.Required` / `SessionAsset.Title.MaxLength`
  (lines 277-278), and both pairs map to the same two resource keys. `DescribeFailure` (lines 287-298) falls back to one
  generic sentence for any code not in the table (a transport fault, a concurrency refusal, an unexpected
  500) rather than surfacing the server's raw text.
  `[Rubric #27, Internationalization]` assesses whether every user-facing string is externalized: every
  key in `FailureResourceKeys` and every success key passed into `MutateAsync` is a resource lookup
  through `L[...]`, never an inline sentence.
- **Walkthrough**
  - `IsAtCap` (line 69) is the one gating boolean the panel itself computes; the markup passes it into the
    composer as `Disabled` alongside the busy flag.
  - `LifetimeToken` (line 49, comment lines 46-48) is `_cts.LifetimeToken()`: reading `Token` off a disposed
    source throws `ObjectDisposedException`, and because `Dispose` cancels before it disposes, a load or
    handler that resumes after the user navigated away gets a cancelled token and stops through its
    `OperationCanceledException` path. Every service call below (load, add link, upload, rename, delete)
    passes it instead of `_cts.Token`.
  - `OnParametersSetAsync` / `LoadAsync` (lines 71-105; `OnParametersSetAsync` is a non-async override that returns `Task.CompletedTask` when the session id is unchanged and otherwise hands back `LoadAsync()`'s task) mirror
    [`SessionAssetsDownloadList`](#sessionassetsdownloadlist)'s reload guard, but differ in two ways. The
    fetch passes `bypassCache: true` (line 87): the list endpoint is served under a shared output-cache
    policy, so an owner's read could otherwise hit an entry built for an anonymous caller and miss a
    material they just added, and the flag makes the UI service add a unique query parameter that is a
    guaranteed cache miss
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/SessionAssets/ISessionAssetUIService.cs:25-34`).
    And on a failed fetch this version keeps the list empty **and** sets a status message (`SetStatus`,
    line 95), unlike the read-only list's silent fallback.
  - `AddLinkAsync` (lines 107-129) takes the `(Title, Url)` tuple the composer already normalized, re-checks
    only `IsAtCap`, builds a `SessionAssetLinkRequest` with `SortOrder = _assets.Count` (line 120), and
    clears the composer's draft (`_composer?.ClearDraft()`) only once `MutateAsync` reports the write
    succeeded, so a refused write leaves the speaker with what they typed (in-code comment, lines 123-124).
    Like `OnFileSelectedAsync` and `SaveTitleAsync` below, it is a plain `Task`-returning method that returns the
    `MutateAsync` task (or `Task.CompletedTask` on an early exit) rather than awaiting it.
  - `ReportInvalidLinkAddress` (lines 131-137) words the composer's own refusal of a typed address. The
    doc comment explains why the wording stays here rather than moving into the composer: every outcome of
    every action reaches the one aria-live status region below, and the sentence stays beside the matching
    API refusal it mirrors in `FailureResourceKeys`.
  - `OnFileSelectedAsync` (lines 139-162) takes the composer's forwarded `IBrowserFile` directly,
    rejects an over-cap file client-side against
    `SessionAssetLimits.MaxFileBytes` (line 151) before ever posting, with a title defaulted by
    `DefaultTitleFor` (lines 312-324), which strips the extension and falls back to the raw file name only
    if the stripped result is blank, capped at `SessionAssetDTO.TitleMaxLength`.
  - `StartEditing` / `CancelEditing` (lines 164-175) toggle the inline rename state; `SaveTitleAsync`
    (lines 177-196) echoes the asset's own `SortOrder` back unchanged (in-code comment: omitting it would
    silently move the material to the top) and posts through `UpdateAsync` with the asset's `RowVersion`
    for optimistic concurrency.
  - `DeleteAsync` (lines 198-208) confirms through the injected `DeleteConfirmation` component rather than
    a native browser `confirm()` (in-code comment: unstyled, untranslated and unreachable from the MAUI
    head), then deletes through `MutateAsync`.
  - The `_disposed`-guarded dispose pair follows the same shape as every other component in this group.
- **Why it's built this way**: four writes with the same busy/report/reload shape and a shared failure
  vocabulary are cheaper to keep correct as one gateway method than as four hand-written try/catch blocks,
  and centralizing `FailureResourceKeys` is what lets a new server error code be wired to a message in one
  place instead of four. Extracting the add-link fields into [`SessionAssetComposer`](#sessionassetcomposer)
  keeps this gateway focused on the write itself rather than also owning the draft the write is built from.
- **Where it's used**: rendered on the organizer's and the speaker's session detail surfaces, with
  `CanManage` distinguishing an editable view from a read-only preview; `SessionAssetDisplay.IconFor` and
  `FormatSize` supply the icon and size text for every rendered asset.
- **Caveats / not-in-source**: `CanManage="false"` renders the same read-only shape
  [`SessionAssetsDownloadList`](#sessionassetsdownloadlist) provides independently, so the codebase
  carries two components capable of a read-only materials list rather than one component the other wraps.
  Whether that duplication is deliberate is not determinable from this source.

### PublicSessionDetail
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionDetail.razor.cs:25` · Level 9 · class (Blazor code-behind)

- **What it is**: the public read-only view of one session (speakers, categories, room and wayfinding) plus the contextual actions an authenticated attendee gets: the bookmark toggle (rendered through [`SessionBookmarkButton`](#sessionbookmarkbutton)), the feedback link, a listen-aloud button, and the Live entry point when the Engagement module is present and the session is inside its event's live window.
- **Depends on**: its base class [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) (`@inherits` at `PublicSessionDetail.razor:8`), which supplies `BeginLoad`, `CompleteLoad`, the [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard) `LoadGuard`, `LoadState` and `PageToken` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DetailPageBase.cs:38`, `:45`, `:52`, `:59`, `:78`); [`ISessionUIService`](#isessionuiservice), [`ISpeakerLookupService`](#ispeakerlookupservice), [`IRoomUIService`](#iroomuiservice), [`ICategoryItemLookupService`](#icategoryitemlookupservice) (`:27-30`), [`IEventLookupService`](#ieventlookupservice) and an injected BCL `TimeProvider` for the live-window check (`:35-36`); optionally [`ISessionLiveUIService`](group-23-engagement-live-layer.md#isessionliveuiservice) (property `:41`, resolved at `:52`); [`ITextToSpeechService`](group-26-device-capability-layer.md#itexttospeechservice) (`:34`); [`SessionDTO`](group-17-conference-domain.md#sessiondto), [`RoomDTO`](group-17-conference-domain.md#roomdto), [`IToastService`](group-15-common-ui-framework.md#itoastservice) (`:32`), [`Result`](group-01-result-error-handling.md#result) and `Error.Unexpected` (`:174`, `:217`), `CurrentEventSelector.GetLiveWindowUtc` (`:309-312`), [`ConferenceRoutePaths`](#conferenceroutepaths) (`:56`, `:317`), and the typed route parameter `Id` (a `SessionIdentifierType`, `:43`) that the page passes straight to the service. The bookmark toggle itself, including [`ISessionBookmarkUIService`](group-22-engagement-module.md#isessionbookmarkuiservice) and the `ClaimsPrincipalExtensions`-based user lookup this page used to hold, now lives entirely in [`SessionBookmarkButton`](#sessionbookmarkbutton), which the page renders and no longer injects services for.
- **Concept introduced, optional cross-module service resolved through the container.** Blazor's `[Inject]` has no optional mode (an unregistered service throws at render), so the Engagement-owned `ISessionLiveUIService` is resolved with `ServiceProvider.GetService<T>()` in `OnInitialized` and left null when that module is disabled (property `:41`, comment `:38-40`, resolved at `:52`). The markup only renders the Live button when `SessionLive` resolved. `[Rubric section 7, Microservices Readiness]` (assesses that a module can be switched off without breaking its consumers): the Conference page degrades to a plain read-only session view when Engagement is absent, rather than failing to render. `[Rubric section 3, Clean Architecture]`: the dependency is on an interface owned by the other module's UI contract, never on its internals.
  The page combines three mechanisms taught elsewhere. The **prerender hand-off** (`:100-119`): under InteractiveAuto the interactive instance re-runs `OnParametersSetAsync` (a non-async method returning the chosen task directly), so the comment (`:102-106`) records that every visit used to fetch the session, all speakers, all category items, the room and the bookmark state twice, and names the category-item read as the expensive one, a full-table read per view. The SSR pass now runs `PrerenderSessionAsync` (`:107-110`, method `:125-140`), which fetches only the session (on the base's `PageToken`, `:129`) and stores it in two `[PersistentState]` properties, `PrerenderedSession` and `PrerenderedSessionId` (`:73-78`, doc `:66-72`); the lookups stay interactive-only and the prerendered markup is still the loading skeleton (doc `:121-124`). The interactive load then calls `TakePrerenderedSession` (`:146-152`), which returns the persisted DTO only when it was fetched for the current route id and clears both properties either way, so it answers one load at most and never a different id (doc `:142-145`). The per-reader bookmark state is not part of that DTO and is fetched interactively by [`SessionBookmarkButton`](#sessionbookmarkbutton) (doc `:68-70`). `[Rubric section 23, Front-End Performance & Rendering]`. The **load guard** now comes from [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase): `LoadSessionAsync` calls `BeginLoad()` (`:157`) to get back both a token and a generation, so starting a new load also **cancels** the fetch already in flight, and `CompleteLoad(generation, result)` (`:179`) records the outcome into the base's `LoadState` only when the generation is still current, with `LoadGuard.IsCurrent(generation)` re-checked after every later await. The comment on `_loadedId` (`:61-64`) explains why the generation rather than the route id is authoritative. The page owns no `CancellationTokenSource`: the load's token is kept in `_sessionToken` (`:83`, comment `:80-82`, assigned at `:158`), which the next route change and disposal both cancel, and the listen-aloud call runs on it (`:342`). Blazor keeps this routed instance when only the `Id` changes, so a read-aloud tied to a page-lifetime token would have kept reading the previous session (U-25). It also repeats the BR-49 status allow-list as `IsStatusIneligible` (`:95-98`), with the comment pointing at [`SessionStatuses`](group-17-conference-domain.md#sessionstatuses)`.IsEligible` as the same rule the server applies.
- **Walkthrough**
  - `LoadSessionAsync` (`:154-223`): right after `BeginLoad()` it records the load's token as `_sessionToken` (`:158`) and resets the derived per-session state (`_room`, `_roomName`, `_speakerNames`, `_categoryNames`, `_isLiveNow` and `_isSpeaking`, `:164-169`) so a session with no room, or a failed enrichment lookup, never shows the previous session's room, speakers, categories or live state (comment `:160-163`, tags L156 and U-25; starting the load cancelled the previous session's read-aloud, so the button starts as Listen). It then takes the prerendered session or fetches the session with children by the typed `Id` (`:173-175`). A not-found or failed fetch raises no toast: `CompleteLoad` records it into `LoadState`, which the page body states through `DetailLoadStateContent` (`PublicSessionDetail.razor:19`, with Retry for a failure), and `Session` is cleared only when the generation is still current (`:177-187`), so a superseded response changes nothing. On success it runs three resolvers in a single short-circuiting condition (`:192-194`) so any one failing raises one load-failure toast (`:196-199`), each resolver taking the load's own cancellation token, and finally `ResolveLiveWindowAsync` (`:204`). The broad `catch (Exception)` (`:210-222`) records that every resolve step above answers with a `Result`, so nothing here is expected to throw; a fault that does completes the load as a failure with `Error.Unexpected("PublicSessionDetail.LoadFailed", ...)` (`:217`) and clears `Session`, leaving the reader the failed-load body and its Retry rather than a blank card. Its CA1031 suppression is a `#pragma warning disable` / `restore` pair around that one `catch` line with the justification written inline (`:210`, `:212`), so the analyzer stays on for the rest of the file.
  - `ResolveSpeakerNamesAsync` (`:229-241`) and `ResolveCategoryNamesAsync` (`:244-260`) join the session's child collections against the two lookup services, skipping ids the lookup does not know; the category resolver prefixes the owning category title when present, so a chip reads "Level: Intermediate".
  - `ResolveRoomAsync` (`:267-289`): returns success immediately for a session with no room, otherwise fetches the room including wayfinding info (BR-94) and treats a not-found as a tolerable miss that leaves the wayfinding block empty (`:288`), which the markup renders field by field. It does not clear `_room` / `_roomName` on a miss: `LoadSessionAsync` already reset them up front.
  - `ResolveLiveWindowAsync` (`:298-315`): decides whether the session is inside its event's live window. It looks the event up through [`IEventLookupService`](#ieventlookupservice) (`:301`), re-checks the generation, and returns with `_isLiveNow` false when the lookup failed or the event is unknown (`:302-307`). Otherwise `CurrentEventSelector.GetLiveWindowUtc` turns the event's start date, end date and time zone into a UTC range from the first day 00:00 to the day after the last (doc `:291-297`, the same window the server enforces), compared against `TimeProvider.GetUtcNow().UtcDateTime` (`:313-314`). A missing Live button is deliberately not worth a toast. `[Rubric section 29, Resilience & Business Continuity]`.
  - `ToggleListenAsync` (`:324-348`): text to speech over the description, where the same button stops playback; `SpeakAsync` runs on `_sessionToken` (`:342`) and completes when playback finishes, `StopAsync` cancels it, or the page moves to another session or is disposed, and the `finally` clears `_isSpeaking` either way. `[Rubric section 21, Accessibility]` (assesses alternative modalities for content) and [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) Wave 3.
  - Navigation (`:317`, `:319`) returns to the schedule or opens the session feedback form (the route is built with `string.Create(CultureInfo.InvariantCulture, ...)` over the typed `Id`). The page declares no disposal of its own: the comment at `:350-351` records that disposal is [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase)'s (`Dispose(bool)`, `MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DetailPageBase.cs:120`), which disposes `LoadGuard` and so cancels `_sessionToken`, stopping a read-aloud still in progress. The page sits on the same base as [`SponsorDetail`](#sponsordetail).
- **Why it's built this way**: this is the page an attendee opens in a hallway, so the expensive lookups are done once per id, the optional Live capability fails soft, and the bookmark toggle is a self-contained component so the page's own load path no longer has to carry a user's authentication state just to draw one star.
- **Where it's used**: the `/conference/sessions/{Id}` route, reached from [`PublicSessionListView`](#publicsessionlistview) rows and cards and from [`PublicSpeakerDetail`](#publicspeakerdetail); its markup renders [`SessionBookmarkButton`](#sessionbookmarkbutton) for the star (`PublicSessionDetail.razor:157`) and a `QrCodeButton` for its own public link (`PublicSessionDetail.razor:51`).

### PublicSessionEventCatalog
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionEventCatalog.cs:18` · Level 10 · class (internal sealed)

- **What it is**: the page-state holder for everything [`PublicSessionList`](#publicsessionlist) knows about events, rooms and speakers: the loaded events with their rooms, the Room picker options, a room-name index, the speaker lookup, and the event and room filter selection (`PublicSessionEventCatalog.cs:32-53`). It was extracted out of the page, which now holds one instance as `_catalog` (`PublicSessionList.razor.cs:47`).
- **Depends on**: [`IEventUIService`](#ieventuiservice) and [`ISpeakerLookupService`](#ispeakerlookupservice) as `LoadAsync` arguments (`:65-70`), a BCL `TimeProvider` (`:68`), the cascaded `Task<AuthenticationState>` (`:69`), [`PublicReadAudience`](#publicreadaudience) (`:72`), [`PrerenderLookupBudget`](#prerenderlookupbudget) (`:75-78`), [`PublicScheduleRoomOptions`](#publicscheduleroomoptions) (`:92`, `:158`), [`CurrentEventDefaults`](group-17-conference-domain.md#currenteventdefaults) (`:173`), [`SpeakerInfo`](#speakerinfo) (`:44`), `Error` for the kept events failure (`:26`), and [`EventDTO`](group-17-conference-domain.md#eventdto) / [`RoomDTO`](group-17-conference-domain.md#roomdto).
- **Concept introduced, state plus its rules in a plain class.** The catalog takes its collaborators as method arguments rather than injecting them, so the page keeps ownership of the `[Inject]` surface and the catalog stays a plain object whose rules (who is privileged, which event is the default, what a failed fetch means) sit beside the data they govern. `[Rubric §18, UI Architecture & Component Design]` (assesses decomposition of a page into focused units).
- **Walkthrough**
  - `LoadAsync` (`:65-101`) resolves privilege through [`PublicReadAudience`](#publicreadaudience) (`:72`), then reads the events with children through [`PrerenderLookupBudget`](#prerenderlookupbudget)`.RunAsync` (`:75-78`), which receives the `prerendering` flag (`:70`, doc `:63`: the server pre-render bounds the events read) and the clock, and hands the read its token. On success it indexes every event's rooms into `RoomNames` and loads the speaker lookup, still on `CancellationToken.None` (`:87-95`, `:93`). A failed events fetch is remembered in `_eventsLoadFailed` (`:84`) together with its errors in `EventsLoadErrors` (`:85`, reset to empty on success at `:89`), and deliberately skips the speaker lookup, because it only labels sessions of the events that failed to load (comment `:81-83`). It then marks the catalog loaded (`:97`), resolves the default event filter and rescopes the Room picker (`:98-99`), and returns which reads failed as `(EventsFailed, SpeakersFailed)` (`:100`) so the page can toast.
  - `EventsLoadErrors` (`:26`, doc `:22-25`) keeps the most recent failed events read's errors so the page can answer a refused fetch with that failure instead of a generic load error.
  - `ScopeUnresolvedForPublicReader` (`:110`) is `!IsPrivileged && !SelectedEventId.HasValue && _eventsLoadFailed`: true only for a non-privileged reader with no selected event because the fetch failed. A successful fetch that finds no current or next event stays unscoped, and the doc (`:103-109`) records that the view also renders its load-failed state with Retry while this holds and no lookup is in flight (the page's `ShowLoadFailed`), because a pre-rendered empty grid could otherwise read as "No sessions found.". `[Rubric §29, Resilience & Business Continuity]`.
  - `RescopeRestoredSelection` (`:125-131`) rescopes the Room picker after a saved selection was restored over an already-loaded catalog (M245, the base page's late sessionStorage restore). It does nothing until `LoadAsync` has run, tracked by the `_loaded` flag (`:29`, set at `:97`), because `LoadAsync` rescopes itself and an empty catalog would drop the restored room.
  - `SelectEvent` (`:114-118`) switches the event filter and rescopes the Room picker in one call.
  - `ApplyFilters` (`:136-154`) adds `Title contains`, `EventId equals` and `RoomId equals` to the query's filter dictionary. The comment on the room branch (`:148-149`) notes that `Session.RoomId` is a real nullable column, so it rides the generic filter pipeline like `EventId`.
  - `ResolveDefaultEventFilter` (`:160-175`): a privileged reader keeps a restored id only if it still exists in the loaded events (`:166-171`); everyone else is always locked to [`CurrentEventDefaults`](group-17-conference-domain.md#currenteventdefaults)`.SelectCurrentOrNext` evaluated against `timeProvider.GetUtcNow().UtcDateTime` (`:173`), so a shared privileged URL can never pin an attendee to a different or unpublished event (comment `:162-165`). `[Rubric §11, Security]`.
- **Why it's built this way**: the audience rule and the fail-closed rule are the page's security-relevant logic, and a plain class can hold them where the page's unit tests reach them without rendering a grid.
- **Where it's used**: held as `_catalog` by [`PublicSessionList`](#publicsessionlist) (`PublicSessionList.razor.cs:47`), which loads it in `LoadEventsAndResolveDefaultAsync` (`:195-196`), saves and restores its selection through [`PublicSessionListFilterState`](#publicsessionlistfilterstate) (`:106-127`), applies its filters to every fetch (`:368-369`), and answers a fail-closed fetch with its `EventsLoadErrors` (`:346`).

### PublicSessionList
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionList.razor.cs:25` · Level 11 · class (Blazor code-behind)

- **What it is**: the public conference schedule and the most heavily wired page in this unit. It is the container half of a three-part page (this class, [`PublicSessionListFilterBar`](#publicsessionlistfilterbar), [`PublicSessionListView`](#publicsessionlistview)), and it now delegates its state to four small helpers: [`PublicSessionEventCatalog`](#publicsessioneventcatalog) for events, rooms, speakers and the event and room filters, [`PublicSessionBookmarkState`](#publicsessionbookmarkstate) for who the reader is and what they starred, [`PublicSessionEventScope`](#publicsessioneventscope) for the in-flight events lookup, and [`NewestLoadTracker<T>`](#newestloadtrackert) for racing grid loads. The page itself keeps the search string, the My Schedule flag and the server-paged fetch (class doc, `PublicSessionList.razor.cs:16-24`).
- **Depends on**: extends [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) closed over [`SessionDTO`](group-17-conference-domain.md#sessiondto) (`:25`), whose `MobileListRef`, `ReloadActiveLayoutAsync`, `MobilePageFetcher`, `OnRestoredStateAppliedAsync` and `NavigateAway` it uses (`:118`, `:274`, `:398`, `:385`, `:201`); [`IPublicSessionScheduleService`](#ipublicsessionscheduleservice) (`:29`) with its [`SessionSchedulePageRequest`](#sessionschedulepagerequest) (`:317`), [`IEventUIService`](#ieventuiservice) and [`ISpeakerLookupService`](#ispeakerlookupservice) (`:30-31`), an injected BCL `TimeProvider` (`:33`), the optional [`ISessionBookmarkUIService`](group-22-engagement-module.md#isessionbookmarkuiservice) (`:37`); the four helpers above (`:43-50`) and [`MyScheduleArrival`](#myschedulearrival) (`:59`); [`PublicSessionListFilterState`](#publicsessionlistfilterstate) (`:122`, `:133`), [`ConferenceRoutePaths`](#conferenceroutepaths) (`:201`), [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem) (`:118`), and [`Result`](group-01-result-error-handling.md#result) (`:300`). Event, room and speaker types ([`EventDTO`](group-17-conference-domain.md#eventdto), [`RoomDTO`](group-17-conference-domain.md#roomdto), [`SpeakerInfo`](#speakerinfo)), [`PublicReadAudience`](#publicreadaudience), [`PublicScheduleRoomOptions`](#publicscheduleroomoptions) and [`CurrentEventDefaults`](group-17-conference-domain.md#currenteventdefaults) are now used inside [`PublicSessionEventCatalog`](#publicsessioneventcatalog), and [`ClaimsPrincipalExtensions`](group-08-auth.md#claimsprincipalextensions)'s `GetUserId` inside [`PublicSessionBookmarkState`](#publicsessionbookmarkstate).
- **Concept introduced, the container page with racing loads, a dual-branch fetch, and a fail-closed scope.** Everything the sibling list pages do once, this page does twice and then adds a mode switch.
  1. **Two startup tasks, both awaited by the fetch path.** `OnInitializedAsync` (`:154-190`) creates `_bookmarks` and starts its load (`:176-177`), then starts the events load through `_eventScope.Start(...)` (`:181`), both **before** the first `await` that matters. The comments (`:173-175`, `:179-180`) name the failure each guards: the grid's first `ServerData` call can race ahead of initialization (in-app back-navigation has no prerendered data), and the fetch awaits the same bookmark task so My Schedule never fetches as a signed-out reader, while the default (current or next) event must be resolved before the first fetch. `LoadScopedPageAsync` (`:283-294`) awaits `EnsureEventScopeAsync` (`:287`) before entering the base's `LoadServerDataAsync` (`:289`), because `ApplyAdditionalFilters` runs inside it, and `FetchSessionsAsync` (`:300-338`) awaits the bookmark load through `_bookmarks.EnsureAsync` (`:313`). `[Rubric §19, State Management & Data Flow]`.
  2. **Racing grid loads resolve to the newest.** `LoadServerData` (`:279-280`) wraps each load in `_gridLoads.Track(LoadScopedPageAsync(state))`. [`NewestLoadTracker<T>`](#newestloadtrackert) records the load as the newest before anything yields, so a load superseded while it waited on the event scope answers with the newest load's result instead of painting its own empty page (doc `:276-278`, tag U-35). `[Rubric §19, State Management & Data Flow]`.
  3. **Two fetch branches, both truly server-paged.** In My Schedule mode with bookmarks present, the page passes the bookmarked ids as `MyScheduleSessionIds` on the [`SessionSchedulePageRequest`](#sessionschedulepagerequest) (`:323`) and the service turns them into a server-side `Id IN (...)` filter so the server still pages (`MMCA.ADC.Conference.UI/Services/Public/IPublicSessionScheduleService.cs:14-19`). The request is built once (`:317-323`), so the offline fallback judges exactly the request a live fetch would send (comment `:315-316`, tag M208). An empty bookmark set short-circuits to `([], 0)` (`:332-335`) rather than issuing a query that would return the whole catalog, and returns *before* the offline snapshot is written so an empty schedule never overwrites the cached programme (comment `:330-331`). `[Rubric §12, Performance & Scalability]`.
  4. **Audience-scoped filter persistence.** Only privileged readers persist an event choice, expressed as `persistEventId: _catalog.IsPrivileged && _catalog.EventFilterResolved` in the call to [`PublicSessionListFilterState`](#publicsessionlistfilterstate)`.Save` (`:121-124`). The default-event rule itself (everyone else locked to the current or next event) lives in [`PublicSessionEventCatalog`](#publicsessioneventcatalog)`.ResolveDefaultEventFilter`. `[Rubric §11, Security]` and `[Rubric §26, Front-End Security]`.
  5. **Fail closed, with a retry that heals.** When the public scope is unresolved, or the bookmark read failed in My Schedule mode, `FetchSessionsAsync` routes to `AnswerUnqueryablePageAsync` (`:325-328`, `:343-361`). Offline, the cached programme answers first because a dead venue network fails both reads alike (doc `:340-342`, tag A-09; `:348`). Otherwise a bookmark failure is returned as a failed [`Result`](group-01-result-error-handling.md#result) carrying the same errors (`:353-356`), and an unresolved scope returns a failed `Result` carrying the catalog's `EventsLoadErrors` rather than issue an unscoped session query (`:360`). The comment (`:358-359`) records why the lookup's own (never empty) errors answer the fetch: the base's `Result` path words the toast and shows the failed grid state, whose Retry re-resolves the scope first. `EnsureEventScopeAsync` (`:242-243`) delegates to [`PublicSessionEventScope`](#publicsessioneventscope)`.EnsureAsync`, which re-issues a failed events lookup at most once and lets overlapping loads share that one re-issue. `EventsLookupPending` (`:227`) and `ShowLoadFailed` (`:233`) hold the load-failed state back while a lookup is still in flight (doc `:229-232`, tag U-35), and `ScopeFailureShown` (`:236`) does not count an unresolved scope as a failure when the offline snapshot is on screen. `[Rubric §29, Resilience & Business Continuity]` and `[Rubric §11, Security]`.
  6. **A deep link that beats saved state, unless the reader is signed out.** `[SupplyParameterFromQuery(Name = "mine")]` (`:70-71`) carries the MAUI head's home-screen quick action into the My Schedule view, and `OnInitializedAsync` applies it *after* the base has restored saved page state so intent wins, also recording `_mineDeepLinked` (`:158-162`). When the reader is not authenticated, the interactive pass redirects to sign in instead of showing the full programme under a "My Schedule" title (`:164-170`, tag A-23). The check is `IsReaderSignedOutAsync` (`:193-194`), where an unknown auth state counts as signed out. `RedirectToLogin` (`:198-202`) sets `_redirectingToLogin` and navigates to `/login` with a `returnUrl` back to `?mine=true` through the base's `NavigateAway` (`:201`; `MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs:1987`), because the base reload on the same location change must not rewrite the URL after the redirect (doc `:196-197`). `FetchSessionsAsync` returns an empty page while that flag is set (`:308-311`). The same link can also arrive on a list that is already open: the page drops `mine` from its URL after the first load, so a shortcut tap only changes a parameter. `OnParametersSetAsync` (`:105-112`) asks [`MyScheduleArrival`](#myschedulearrival) whether this parameter set is such a later arrival and, for a signed-out reader not already on the way out, calls the same `RedirectToLogin` (`:108-111`, remarks `:103-104`); a signed-in reader is switched by the filter restore instead. `[Rubric §25, Navigation & Information Architecture]` and [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) Wave 2.
  7. **A restored My Schedule is not an intent (L155).** `ClearMyScheduleForAnonymousReader` (`:146-152`) drops `_showMyScheduleOnly` once the reader is known to be anonymous (`_readerKnownAnonymous`, `:54`, set at `:188`). It runs after the initial load (`:189`) and again at the end of `RestoreFilters` (`:130-142`, remark `:127-129`), because the base page's later sessionStorage restore can re-apply a stale flag. The same method also re-applies the `?mine=true` deep link after the restore (`if (Mine == true || _mineDeepLinked)`, `:135`), so the link still beats saved state. `_mineDeepLinked` (`:63`) exists because the first load drops `mine` from the URL before the base's late restore runs (it waits for the layout render, X-17), so the intent is kept on the page instead (comment `:61-62`, M245); toggling My Schedule by hand clears it (`:267`). The method ends by calling `_catalog.RescopeRestoredSelection()` (`:141`) so the Room picker follows a restored event (M245). `[Rubric §25, Navigation & Information Architecture]`.
  8. **The offline snapshot lives in the service, not the page.** The section comment (`:363-365`) states the division: [`IPublicSessionScheduleService`](#ipublicsessionscheduleservice) keeps the last successful first page of the programme so a dead venue network still shows a schedule, and only the banner stays here. The page passes `OnCacheStateChanged` into the fetch (`:337`) and the offline read (`:348`), and that handler flips `ShowingCachedData` (`:366`, set at `:372`), calling `StateHasChanged()` only on the raise, because the clear rides the render the grid does for the fresh rows anyway (`:368-377`). The chip itself is markup (`PublicSessionList.razor:40-46`). `[Rubric §29, Resilience & Business Continuity]` and [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) Wave 3.
  9. **A one-time set-a-password hint after a sign-in link.** `[SupplyParameterFromQuery(Name = "signedInByLink")]` `SignedInByLink` (`:79-80`) is set by the sign-in link landing path (`SignIn:SignInLinkLandingPath`, doc `:73-78`) after a visitor redeems an invitation or a sign-in link. `OnParametersSet` (`:91-100`, remarks `:89-90`) captures it the first time it arrives, guarded by `_passwordHintCaptured` (`:83`), into `_showPasswordHint` (`:86`), because the list page rewrites its URL with its own state on first load and that drops the value from the query. The markup shows an info `MudAlert` with a dismiss button while the flag holds (`PublicSessionList.razor:13-26`; its comment records that an account an invitation created has no password yet, and Forgot password is how it gets one), and `DismissPasswordHint` (`:114`) clears it. `[Rubric §24, Forms, Validation & UX Safety]`.
- **Walkthrough**
  - `SaveFilters` / `RestoreFilters` (`:121-142`) delegate to [`PublicSessionListFilterState`](#publicsessionlistfilterstate), reading and writing the catalog's `SelectedEventId`, `EventFilterResolved` and `SelectedRoomId` rather than page fields. After the restore, `RestoreFilters` forces My Schedule on when the `mine` query parameter is true or the page opened on the deep link (`:135-138`), clears it for an anonymous reader, and rescopes the Room picker through the catalog.
  - `OnRestoredStateAppliedAsync` (`:385-386`) overrides the base's hook (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs:755`) to re-render the page when a restore needs a reload. The remarks (`:383-384`) give the reason: the late sessionStorage restore runs after the layout render (X-17) and on a phone reloads only the card list, so without this re-render the filter bar would not show the restored event and rooms.
  - `LoadEventsAndResolveDefaultAsync` (`:208-223`): one call to `_catalog.LoadAsync`, passing `prerendering: !RendererInfo.IsInteractive` so the pre-render bounds the events read (`:210-211`, doc `:204-207`), then a single toast for whichever read failed, the events error taking precedence over the speakers error (`:212-222`). The events toast is skipped on a public reader's fail-closed path (`ScopeUnresolvedForPublicReader`, `:214`), because there the grid's own `Result` toast already reports that failure. One children-loaded events fetch plus one speaker lookup replace per-row enrichment calls. `[Rubric §23, Front-End Performance & Rendering]`.
  - Filter handlers (`:246-269`) each update one value (the search string, the catalog's selection, or the My Schedule flag, whose handler also clears `_mineDeepLinked` at `:267`) and return `ReloadViewAsync` directly rather than awaiting it. `ReloadViewAsync` (`:274`) calls the base's `ReloadActiveLayoutAsync(_view?.MobileList)` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs:1879`): on a phone the base saves the filters first, because the card list fetches through `FetchMobilePage`, which saves nothing, so the My Schedule state an earlier `?mine=true` link saved would otherwise come back when the reader returns (comment `:271-273`).
  - `ApplyAdditionalFilters` (`:379-380`) forwards to `_catalog.ApplyFilters(filters, _searchString)`; the `Title`, `EventId` and `RoomId` filters are described under [`PublicSessionEventCatalog`](#publicsessioneventcatalog). The room branch is worth reading against [`PublicSpeakerList`](#publicspeakerlist): `Session.RoomId` is a real nullable column, so it rides the generic filter pipeline with no virtual-key interception in the controller, unlike the speaker page's `EventId`.
  - `FetchMobilePage` (`:393-399`) awaits the same `EnsureEventScopeAsync` (`:395`) and then runs the delegate the base's `MobilePageFetcher` builds over `FetchSessionsAsync`, `ApplyAdditionalFilters` and a start-time sort (`nameof(SessionDTO.StartsAt)`, `:398`; `DataGridListPageBase.cs:1101`), matching the desktop grid's initial sort (comment `:397`). The comment above the method (`:388-392`) explains why the scope wait stays here rather than in the base's `OnBeforeFetchAsync`: the grid path already awaits it before entering the base loader (so a superseded load is tracked, U-35), and a second `EnsureEventScopeAsync` in the same load could re-issue a failed lookup a second time. Both layouts share one fetch implementation including its offline path and its fail-closed guard.
  - The optional Engagement service is resolved with `GetService` (`:156`) for the same reason as on [`PublicSessionDetail`](#publicsessiondetail): `[Inject]` has no optional mode (`:35-36`).
- **Why it's built this way**: this is the highest-traffic page of the conference, viewed on bad networks by both anonymous browsers and signed-in attendees managing a personal schedule. That drives every design decision visible here: server-side everything, one enrichment fetch, ordering guarantees around the grid's eager first call, newest-load-wins when loads overlap, an audience-locked event filter that refuses to run unscoped when its scope could not be loaded, a room filter derived from data already in hand, and a cached last-known-good first page owned by the service rather than the page.
- **Where it's used**: the `/conference/sessions` route (`PublicSessionList.razor:1`, matching `ConferenceRoutePaths.PublicSessions` at `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/ConferenceRoutePaths.cs:47`), including the `?mine=true` deep link; it renders [`PublicSessionListFilterBar`](#publicsessionlistfilterbar) (`PublicSessionList.razor:28-38`) and [`PublicSessionListView`](#publicsessionlistview) (`:48-65`) and routes onward to [`PublicSessionDetail`](#publicsessiondetail).

### ScorePollSignal
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/ScorePollTracker.cs:8` · Level 0 · enum (internal)

- **What it is**: the five-valued verdict that [ScorePollTracker](#scorepolltracker) returns for one observation of the AI-scoring poll loop. It says what should happen next: keep waiting, re-render with fresh data, or stop and report an outcome.
- **Depends on**: nothing. It is a bare `internal enum` declared above the tracker in the same file (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/ScorePollTracker.cs:8`), visible to the bUnit test project through the project's `InternalsVisibleTo` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/MMCA.ADC.Conference.UI.csproj:9`).
- **Concept introduced: the decision/effect split.** `[Rubric §18, UI Architecture]` assesses whether components stay thin and free of tangled control flow; naming each outcome as an enum member is how that is achieved here. The decision (what did this poll mean?) is computed by a pure state machine, [ScorePollTracker](#scorepolltracker), and the effects (toast, re-render, stop the loop) are applied in a single `switch` inside [ScorePollSession](#scorepollsession), so neither half has to know the other's internals. `[Rubric §14, Testability]` follows for free: the signal sequence for a synthetic count series can be asserted without rendering anything.
- **Walkthrough**: `Continue` (`ScorePollTracker.cs:11`) means nothing changed this tick, keep polling. `Progressed` (`:12`) means new scores arrived, so apply the fresh board, re-render, and keep polling. `CompletedAll` (`:15`) means every session now has a score, so apply and finish successfully. `CompletedStable` (`:19`) means the count has been unchanged long enough to call scoring done, with the success-versus-partial wording decided from coverage. `GaveUpNoScores` (`:22`) means no score was ever produced inside the zero-progress budget, so fail loudly rather than wait out the full cap.
- **Why it's built this way**: the poll loop has four terminal outcomes that each need a different user-facing message (complete, partial, timed out, never started). An enum makes the exhaustive `switch` in [ScorePollSession](#scorepollsession) readable and keeps that failure vocabulary in one place.
- **Where it's used**: returned by `ScorePollTracker.RegisterFetch` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/ScorePollTracker.cs:96`) and consumed by `ScorePollSession.HandleSignalAsync` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/ScorePollSession.cs:137-167`).

### SessionSelectionDisplay
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/SessionSelectionDisplay.cs:13` · Level 1 · class (static, internal)

- **What it is**: a stateless helper holding the display and filter-matching rules shared by the session-selection dashboard and its two presentational sub-components. It answers four kinds of question with no side effects: what color a score chip should be, whether a locality tier counts as local or is the "Unknown" sentinel, and whether a session passes the active score-tier or status filter. Status chip colors now come from [SessionStatusDisplay](#sessionstatusdisplay).
- **Depends on**: the MudBlazor `Color` enum (external NuGet, imported at `SessionSelectionDisplay.cs:2`) and `SessionStatuses` for the eligibility rule. No other first-party types: it is deliberately dependency-light so both [SessionSelectionSpeakerOverlap](#sessionselectionspeakeroverlap) and [SessionSelectionAiScores](#sessionselectionaiscores) can call the same predicates, and so can the page markup itself.
- **Concept introduced: extracting view logic into testable pure functions.** `[Rubric §18, UI Architecture]` rewards keeping decision logic out of `.razor` markup so it can be unit-tested and reused; `[Rubric §14, Testability]` is the same point from the other side. Every method here is `static` and total (each `switch` has a default arm), so the same input always yields the same color or boolean regardless of component state.
- **Walkthrough**: `UnknownLocalityTier` (`SessionSelectionDisplay.cs:19`, the literal `"Unknown"`) is the tier name the dashboard handler reports for a speaker with no resolvable locality; it is a sentinel rather than data, so `IsUnknownTier` (`:21-22`, an ordinal equality test) lets the page swap in the localized `Chip.Unknown` label instead of showing the raw string. `IsLocalTier` (`:24-27`) folds three locality substrings (`Atlanta`, `Georgia`, `Surrounding`, all matched with `StringComparison.OrdinalIgnoreCase`) into one "is this speaker local" test. `GetScoreColor` (`:29-35`) buckets a `decimal` score into four bands (at or above 8.0 success, 6.0 info, 4.0 warning, otherwise error). `ScoreMatchesFilter` (`:37-48`) turns a filter token (`"9.0"` down to `"3.0"`, plus `"<3.0"`) into a threshold predicate, with an unrecognized token matching everything; `<3.0` is the only strict-less-than case. `MatchesAcceptedFilter` (`:50-51`) now compares against `SessionStatuses.Accepted` instead of a literal, and `SessionMatchesStatus` (`:53-56`) delegates the null-status case to `SessionStatuses.IsEligible` rather than inlining the null-or-Accepted check; every other filter is still a plain case-insensitive equality test.
- **Why it's built this way**: the two sibling sections filter over different DTO shapes but must agree on what "score tier 8.0" or "status Accepted" means; hoisting the rules here guarantees they never drift apart. Routing the status literal and the eligibility rule through `SessionStatuses` keeps this file and [SessionSelectionFilterOptions](#sessionselectionfilteroptions) from drifting on what "Accepted" means. The tier tokens it understands are exactly the values [SessionSelectionFilters](#sessionselectionfilters)`.ScoreTierOptions` offers in the picker.
- **Where it's used**: by [SessionSelectionSpeakerOverlap](#sessionselectionspeakeroverlap) (`SessionMatchesStatus` and `ScoreMatchesFilter`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/SessionSelectionSpeakerOverlap.razor.cs:60` and `:69`), by [SessionSelectionAiScores](#sessionselectionaiscores) (`MatchesAcceptedFilter` and `ScoreMatchesFilter`, `.../SessionSelectionAiScores.razor.cs:48` and `:63`), and directly from markup for chip coloring: `.../SessionSelectionAiScores.razor:72` and `:76`, `.../SessionSelectionSpeakerOverlap.razor:45`, `:61`, `:65`, and the locality tiles on the page itself (`.../SessionSelectionDashboard.razor:194`).

### ScorePollTracker
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/ScorePollTracker.cs:33` · Level 1 · class (sealed, internal)

- **What it is**: the pure state machine behind the dashboard's fire-and-forget AI-scoring poll loop. It counts progress, stability, zero-progress polls, and consecutive failures, and converts each observation into a [ScorePollSignal](#scorepollsignal). It performs no I/O and touches no UI.
- **Depends on**: nothing first-party except the co-located [ScorePollSignal](#scorepollsignal) enum it returns and, for `CountScoredSince`, [SessionAiScoreDTO](group-17-conference-domain.md#sessionaiscoredto); its own state is four `int` fields.
- **Concept introduced: taming a fire-and-forget loop with an explicit budget.** `[Rubric §12, Performance and Scalability]` and `[Rubric §29, Resilience and Business Continuity]` both ask whether long-running work has bounded cost and a defined give-up path, and this class is where those bounds are written down as named constants instead of being scattered through a component. The class doc names the motivation directly (`ScorePollTracker.cs:27-32`): the state machine was extracted from the page code-behind so the component keeps only the UI side effects, which is the `[Rubric §18, UI Architecture]` concern about component size. `[Rubric §14, Testability]` applies because the whole loop policy can be exercised by calling `RegisterFetch` with a synthetic count series, with no timers and no rendering.
- **Walkthrough**: two public constants set the outer limits. `MaxPolls = 225` (`ScorePollTracker.cs:36`, documented as a 30-minute cap at 225 polls times an 8-second interval) and `MaxConsecutiveFailures = 5` (`:41`), whose doc comment explains why failures are tolerated at all: the polling task is fire-and-forget, so an escaping exception would be unobserved and would wedge the Score button until a full reload. Two private constants set the inner heuristics, both widened by a later fix: `ZeroProgressLimit = 15` (`:49`, roughly two minutes with no score written by this run, sized to outlast the 60-second internal-command poll that picks a scoring run up plus its first call, or a healthy run reads as producing nothing) and `StablePollsForCompletion = 6` (`:55`, roughly 48 seconds, sized to outlast one scoring call's 30-second framework timeout plus its save, or a single slow call mid-pass reads as the end of the run). Four fields carry the state (`:57-60`): `_previousCount`, `_stablePolls`, `_zeroProgressPolls`, `_consecutiveFailures`. `ResetFailures` (`:63`) zeroes the failure counter after any successful fetch; `RegisterFailure` (`:69-73`) increments it and returns `true` once the budget is exhausted. `CountScoredSince(scores, baseline)` (`:75`) is a `static` helper added alongside the widened limits: it counts a session as scored-this-run when it is missing from the baseline dictionary or its `ScoredOn` moved, because the scoring runner replaces each session's score in place, so the raw dashboard count cannot tell a re-run's progress from its starting point. `RegisterFetch(currentCount, totalSessions)` (`:82-108`, taking the scored-this-run count rather than the raw dashboard count) is the core: a zero count increments `_zeroProgressPolls` and returns `GaveUpNoScores` at the limit, otherwise `Continue` (`:84-90`); any nonzero count clears the zero-progress counter (`:92`); a count greater than the previous one advances `_previousCount`, resets `_stablePolls`, and returns `CompletedAll` when the count has reached `totalSessions` (guarded by `totalSessions > 0`) or `Progressed` otherwise (`:94-101`); an unchanged count increments `_stablePolls` and returns `CompletedStable` at the (now six-poll) stability window (`:103-110`); anything else returns `Continue` (`:112`).
- **Why it's built this way**: server-side AI scoring is a batch whose duration depends on an external model, so the UI has no completion event to await and must infer completion from the score count. Treating completion as either full coverage or a run of unchanged polls yields an answer even when some sessions fail to score, and the separate zero-progress budget turns the common credential-failure case into a fast, loud error rather than a long silence. Both windows were widened, and `CountScoredSince` was added, once a re-run over an already-scored event was found to read the flat raw count as instant stability and report every session it had not yet reached as failed.
- **Where it's used**: instantiated once per scoring run by [ScorePollSession](#scorepollsession)`.RunAsync` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/ScorePollSession.cs:56`), whose `for` loop bounds itself with `ScorePollTracker.MaxPolls` (`:57`); `CountScoredSince` is called from the same file (`:64`).
- **Caveats / not-in-source**: the latency claim in the `MaxPolls` comment ("enough for ~200+ sessions at typical Haiku latency", `ScorePollTracker.cs:35`) is a code comment, not a measurement recorded in this repo.

### ScorePollHost
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/ScorePollSession.cs:18` · Level 4 · record (sealed, internal)

- **What it is**: the five-callback contract a [ScorePollSession](#scorepollsession) uses to reach back into the page that started it. The polling session owns no rendering: everything it needs from the component (the current load generation, the poll cadence, applying a board, re-rendering, finishing with a message) arrives as a delegate in this record.
- **Depends on**: [SessionSelectionDashboardDTO](group-17-conference-domain.md#sessionselectiondashboarddto) (the payload of `ApplyFreshDashboard`) and [ToastSeverity](group-15-common-ui-framework.md#toastseverity) (the severity of the finish message), plus BCL `Func<>`, `Action<>`, `Task`, and `TimeSpan`. It is a positional `record` with no body.
- **Concept introduced: the callback record as an inverted UI port.** `[Rubric §1, SOLID]` assesses dependency inversion and interface segregation: rather than handing the loop a reference to the whole component (which would let it touch any field and would make it untestable outside a renderer), the component passes exactly the five capabilities the loop needs, each as its own delegate. `[Rubric §19, State Management]` is the reason this shape exists at all: two of the five members are *readers*, not values. `CurrentGeneration` and `PollInterval` are `Func<>` rather than captured snapshots so the loop re-reads the page's live state on every tick, which is what lets an event switch supersede a running session mid-flight and lets a bUnit test shrink the cadence after the loop has already started.
- **Walkthrough**: `CurrentGeneration` (`ScorePollSession.cs:19`) reads the page's `_loadGeneration` counter, the value the loop compares its own generation against to decide it has been superseded. `PollInterval` (`:21`) reads the page's cadence, re-read every tick (`:15`). `ApplyFreshDashboard` (`:22`) is an `Action<SessionSelectionDashboardDTO, int>`: it hands a freshly polled [SessionSelectionDashboardDTO](group-17-conference-domain.md#sessionselectiondashboarddto) to the page together with the number of scores the current run has written so far (`:16`), and the page swaps the board in, stores that count for the progress display, and recomputes the derived state. The count travels separately because a rescore rewrites each session's score in place, so the board's own score list cannot measure the run's progress. `RenderAsync` (`:23`) is the component's `InvokeAsync(StateHasChanged)`, so the re-render is marshalled onto the renderer's synchronization context from whatever thread the loop resumed on. `FinishScoring` (`:24`) ends the scoring session and surfaces the outcome as a toast, taking the message and a [ToastSeverity](group-15-common-ui-framework.md#toastseverity).
- **Why it's built this way**: the doc comment states the rule (`:9-13`): the loop raises side effects, the page performs them, so `StateHasChanged`, the toasts, and the generation counter that supersedes a stale session all stay on the component. Making the port a `record` of delegates instead of an interface keeps the wiring to one expression at the call site and avoids a second implementation existing only for tests.
- **Where it's used**: constructed inline by [SessionSelectionDashboard](#sessionselectiondashboard)`.PollForScoresAsync` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/SessionSelectionDashboard.razor.cs:282-287`) and consumed throughout [ScorePollSession](#scorepollsession).

### SessionSelectionAiScores
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/SessionSelectionAiScores.razor.cs:12` · Level 4 · class (partial component)

- **What it is**: the presentational AI-scores section of the selection dashboard. It renders the "Score Sessions with AI" action with its in-progress state and the per-session score table, narrowed by the parent's active filters. The scoring flow itself stays on the containing page and is triggered upward through an `EventCallback`.
- **Depends on**: [SessionSelectionDashboardDTO](group-17-conference-domain.md#sessionselectiondashboarddto) and its [SessionAiScoreDTO](group-17-conference-domain.md#sessionaiscoredto) rows (imported at `SessionSelectionAiScores.razor.cs:2`), [SessionSelectionDisplay](#sessionselectiondisplay) for the shared predicates, and the Blazor `[Parameter]` and `EventCallback` infrastructure from `Microsoft.AspNetCore.Components` (external, `:1`).
- **Concept introduced: lifting the action up via `EventCallback`.** `[Rubric §19, State Management]` favors child components that raise intent rather than own the operation; here the child never calls a service. The scoring trigger is exposed as `[Parameter] public EventCallback ScoreRequested` (`:24`) alongside an `IsScoring` flag the parent flips (`:15`) and a `ScoredThisRun` count the parent feeds from the polling run (`:22`), so the long-running scoring loop, its cancellation, and its toasts all live in [SessionSelectionDashboard](#sessionselectiondashboard) while this section only shows the button and the progress state. Like its sibling it is otherwise a pure function of its parameters (`:14-29`): the whole `Dashboard` DTO, the scoring flag and count, plus the same five filter strings, each defaulting to empty.
- **Walkthrough**: `ScoredThisRun` (`:22`) carries its reason in its doc comment (`:17-21`): a rescore rewrites each session's score in place, so `Dashboard.AiScores` still holds every previous score while the run is in flight, and only this count measures the run's progress. `ScoredShown` (`:31`) clamps the count to `Dashboard.TotalSessions`, and `ScoringPercent` (`:33-34`) turns it into a percentage, guarding a zero total. The markup's in-progress alert renders both: the "N / total sessions scored" line and a named progress bar whose share also reads as text (`.../SessionSelectionAiScores.razor:20-39`). `HasActiveFilters` (`:36-39`) is a cheap short-circuit over the five filter strings. `FilteredAiScores` (`:41-53`) returns an empty list when the board has no scores yet (`:45-46`), returns `Dashboard.AiScores` untouched when no filter is active (`:48-49`), and otherwise materializes `ApplyAiScoreFilters` into an array with a collection expression (`:51`). `ApplyAiScoreFilters` (`:55-77`) is a straight pipeline of `Where` clauses over the flat score rows: status through a single call to [SessionSelectionDisplay](#sessionselectiondisplay)`.SessionMatchesStatus` (`:59-62`); locality against the row's `SpeakerLocalities` collection (`:64-65`); category against `SessionCategories` (`:67-68`); level as a case-insensitive equality on `SessionLevel` (`:70-71`); and score tier via `ScoreMatchesFilter` on `OverallScore` (`:73-74`). The markup colors each row's status and score chip through [SessionStatusDisplay](#sessionstatusdisplay) and [SessionSelectionDisplay](#sessionselectiondisplay) (`.../SessionSelectionAiScores.razor:78` and `:82`).
- **Why it's built this way**: the score table is a flat DTO list, so its filter pipeline is simpler than the speaker section's nested rebuild; sharing [SessionSelectionDisplay](#sessionselectiondisplay) keeps the two sections' notion of "matches this filter" identical even though their data shapes differ. Keeping the pipeline lazy until one final materialization avoids an intermediate array per filter stage (`[Rubric §23, Front-End Performance]`).
- **Where it's used**: rendered inside [SessionSelectionDashboard](#sessionselectiondashboard)'s markup (`.../SessionSelectionDashboard.razor:241-249`), which binds `ScoredThisRun` to the page's `_scoredThisRun` (`:243`) and its `ScoreRequested` callback to the page's `ScoreSessionsAsync` (`.../SessionSelectionDashboard.razor.cs:164`); covered by `SessionSelectionAiScoresTests` in the Conference UI bUnit tier (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/Selection/SessionSelectionAiScoresTests.cs`, which sets `ScoredThisRun` at `:129`).

`[Rubric §16, AI-Native Application Architecture]` applies: this type is part of the AI session-scoring feature (a model call behind a port, versioned prompt and model, an evaluation gate, metered spend; ADR-111).

### SessionSelectionFilterOptions
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/SessionSelectionFilterOptions.cs:12` · Level 4 · record (sealed, internal)

- **What it is**: the four dropdown option lists the dashboard's filters bind to (statuses, localities, categories, levels), together with the pure projection that derives them from a loaded board. It holds no page state: it is the answer to "given this dashboard, what can the organizer filter by?".
- **Depends on**: [SessionSelectionDashboardDTO](group-17-conference-domain.md#sessionselectiondashboarddto) as the projection input (imported at `SessionSelectionFilterOptions.cs:2`), reading its `SpeakerOverlap.Speakers`, `AiScores`, `SpeakerLocality`, and `CategoryDistribution.Categories` collections. Externally it is LINQ plus `StringComparer.OrdinalIgnoreCase`.
- **Concept introduced: the derived-option projection as a static factory on a record.** `[Rubric §19, State Management]` distinguishes stored state from derived state; option lists are derived, so they are computed by one `static` method from the board and never edited afterwards. `[Rubric §14, Testability]` follows: the whole "what shows up in the pickers" rule set is one pure function of a DTO. The four `IReadOnlyList<string>` members (`:12-15`) are positional record parameters, so instances are immutable by construction.
- **Walkthrough**: a private `static readonly Empty` instance (`:17`) is the null-board answer, so callers never get `null` lists and no allocation happens on the not-yet-loaded path. `From(SessionSelectionDashboardDTO?)` (`:20-54`) returns `Empty` for a null board (`:22-25`), then derives each list. Statuses (`:28-33`) come from the union of every multi-session speaker's sessions and every AI-score row, with `null` normalized to `SessionStatuses.Accepted` (the shared constant, replacing a literal), then de-duplicated and ordered case-insensitively. Localities (`:35-37`) are the `LocalityTier` values from the board's locality breakdown, ordered the same way. The level group is picked out by a `CategoryTitle.Contains("Level")` match (`:39-40`), and its items become the level list (`:42-44`); if no such group exists the list is empty. Categories (`:46-51`) then take every *other* category group's items, so the Level values do not appear twice in two different pickers, de-duplicated and ordered. All four use collection expressions over LINQ, materializing once at the end.
- **Why it's built this way**: the option lists must reflect only what the loaded event actually contains, otherwise the organizer can select a filter that matches nothing. Deriving statuses from both the speaker-overlap sessions and the score rows covers both child sections, and splitting the Level group out of the category options mirrors the two separate pickers in the markup (`.../SessionSelectionDashboard.razor:90-107`).
- **Where it's used**: called only by [SessionSelectionFilters](#sessionselectionfilters)`.ComputeOptions` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/SessionSelectionFilters.cs:74`), which copies the four lists onto the page's filter state.
- **Caveats / not-in-source**: the level group is identified by a title substring match, so it depends on the conference's category naming ("Level"). The category titles themselves come from the Conference data, not from this file.

### ScorePollSession
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/ScorePollSession.cs:35` · Level 5 · class (sealed, internal)

- **What it is**: one fire-and-forget AI-score polling run for the selection dashboard. It drives [ScorePollTracker](#scorepolltracker) (the pure counters) over repeated dashboard fetches and turns each resulting [ScorePollSignal](#scorepollsignal) into the page's UI side effects through a [ScorePollHost](#scorepollhost).
- **Depends on**: [ISessionSelectionUIService](#isessionselectionuiservice) for the fetch, `IStringLocalizer` for the outcome messages, and a [ScorePollHost](#scorepollhost) for the callbacks, all primary-constructor parameters (`ScorePollSession.cs:35-38`). Internally it uses [ScorePollTracker](#scorepolltracker), [ScorePollSignal](#scorepollsignal), [SessionSelectionDashboardDTO](group-17-conference-domain.md#sessionselectiondashboarddto)'s [SessionAiScoreDTO](group-17-conference-domain.md#sessionaiscoredto) rows, and [ToastSeverity](group-15-common-ui-framework.md#toastseverity); externally `Task.Delay`, `CancellationToken`, and the Conference `EventIdentifierType`/`SessionIdentifierType` aliases.
- **Concept introduced: the generation guard against a superseded async loop.** `[Rubric §19, State Management]` asks whether asynchronous work can corrupt state it no longer owns. A polling run belongs to the event that was selected when scoring started; if the organizer switches events, the page bumps a generation counter and this loop, which re-reads that counter through `host.CurrentGeneration()`, exits instead of painting the previous event's board (and its toasts) over the new selection. Note the counter is checked *twice per tick*, once after the delay and once after the fetch (`:70-73` and `:76-79`), because both are await points where the selection can move. `[Rubric §29, Resilience and Business Continuity]` covers the second concept here: because [ISessionSelectionUIService](#isessionselectionuiservice) answers every non-2xx response and transport fault with a failed `Result` rather than an exception (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Sessions/Selection/ISessionSelectionUIService.cs:11-23`), the consecutive-failure budget has to be fed from the *result* path, and the code comment says exactly why (`:81-85`): left on the exception path it would be dead code and a persistently failing endpoint would poll silently to `MaxPolls` without ever reporting.
- **Walkthrough**: `RunAsync(eventId, baseline, generation, cancellationToken)` (`:51-121`) takes a `baseline` (each already-scored session's `ScoredOn` before the run started, documented at `:48`) so progress is measured as scores this run wrote, not the raw dashboard count. It creates a tracker (`:57`) and two locals, `lastFresh` and `lastScoredThisRun` (`:62-63`), remembering the last board a poll fetched: the accepted run cleared the replaced scores from view, so every exit path must put the server's board back (the code cites OBS-14), otherwise the board would read "No AI scores yet." until a reload. It then loops up to `ScorePollTracker.MaxPolls` times (`:65`). Each iteration awaits `host.PollInterval()` under the page's disposal token (`:69`), checks the generation (`:70-73`), fetches the board through `selectionService.GetDashboardAsync` (`:75`), and checks the generation again (`:76-79`). A failed `Result` feeds `tracker.RegisterFailure()`, and when the budget is exhausted the run calls `RestoreLastBoard`, reports `Snackbar.ScoringPollFailed` as an error and returns (`:86-91`); a failure inside budget falls through to `continue` because `TryGetValue` yields nothing (`:93-96`). A successful fetch resets the failure counter (`:98`), computes `scoredThisRun` via `ScorePollTracker.CountScoredSince(fresh.AiScores, baseline)` (`:99`), records it with the board in the two locals (`:100-101`), and passes it (not the raw count) to both `tracker.RegisterFetch` and `HandleSignalAsync`; a `true` return means the run is over and the finish callback has already fired (`:102-105`). `OperationCanceledException` exits quietly, which is component disposal (`:107-111`). Falling out of the loop means the cap was reached, so, unless the run has meanwhile been superseded (`:114-117`), it restores the last board and reports `Snackbar.ScoringTimedOut` as a warning (`:119-120`). `RestoreLastBoard` (`:126-132`) calls `host.ApplyFreshDashboard(lastFresh, scoredThisRun)` only when some poll succeeded. `HandleSignalAsync(fresh, scoredThisRun, signal)` (`:142-172`) is the effects half of the split introduced under [ScorePollSignal](#scorepollsignal): `GaveUpNoScores` now applies the fresh board first (the run wrote nothing new but the server still holds the earlier scores) and then finishes with an error (`:146-150`); `Progressed` calls `host.ApplyFreshDashboard(fresh, scoredThisRun)` and re-renders but keeps going (`:152-155`); `CompletedAll` applies the board with the same count, re-renders, and finishes with a success message carrying `scoredThisRun` (`:157-161`); `CompletedStable` applies the board with the count and defers to `FinishStable(fresh, scoredThisRun)` (`:163-166`); and `Continue` does nothing (`:168-170`). Every apply passes `scoredThisRun` through the [ScorePollHost](#scorepollhost) callback, which is how the page's progress display learns the run's own count rather than inferring it from a score list that still holds the previous run's rows. `FinishStable(fresh, currentCount)` (`:177-190`) compares the caller-computed count against `TotalSessions` and reports either `Snackbar.ScoringPartial` with the missed count as a warning or `Snackbar.ScoringComplete` as a success.
- **Why it's built this way**: the class doc states the placement rule (`:26-32`): the session was extracted from the page code-behind under the rubric §18 line cap, and it stays *beside the page* rather than moving into [ISessionSelectionUIService](#isessionselectionuiservice) because every step it takes is a rendering decision, not a data-access one. Every user-visible string is a resource key resolved through the injected localizer, so the outcome messages follow a language switch like the rest of the page (ADR-027, `Website/docs-src/adr/027-multi-locale-i18n.md`).
- **Where it's used**: constructed and run by [SessionSelectionDashboard](#sessionselectiondashboard)`.PollForScoresAsync`, which passes the caller's baseline snapshot to `RunAsync` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/SessionSelectionDashboard.razor.cs:291`). Its supersede behavior is asserted end to end by `WhenEventChangesMidScoring_ThePollingSessionStopsWithoutTouchingTheNewBoard` (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/Selection/SessionSelectionStaleResponseTests.cs:217`).
- **Caveats / not-in-source**: the resource keys used here (`Snackbar.ScoringPollFailed`, `Snackbar.ScoringNoScores`, `Snackbar.ScoringComplete`, `Snackbar.ScoringPartial`, `Snackbar.ScoringTimedOut`) resolve against the page's localizer, which the caller supplies; their text lives in `SessionSelectionDashboard.resx` and `SessionSelectionDashboard.es.resx`, not in this file.

### SessionSelectionFilters
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/SessionSelectionFilters.cs:13` · Level 5 · class (sealed, internal)

- **What it is**: the dashboard's filter state object. It holds the five selected values the markup two-way binds to (an empty string means "all") plus the four option lists derived from the loaded board, and it exposes the localized score-tier choices.
- **Depends on**: [SessionSelectionFilterOptions](#sessionselectionfilteroptions) for the derivation, [SessionSelectionDashboardDTO](group-17-conference-domain.md#sessionselectiondashboarddto) as the input to `ComputeOptions`, and `IStringLocalizer` (external, `SessionSelectionFilters.cs:1`) for the tier labels.
- **Concept introduced: the bindable state object as a component field.** `[Rubric §19, State Management]` is the whole point: five separate `_filterX` fields on the page would be five things to reset, five things to pass down, and five things to keep in step with their option lists. Collapsing them into one object lets the markup bind `@bind-Value="_filters.Status"` directly (`.../SessionSelectionDashboard.razor:70`) and lets the page reset or recompute everything with one call. `[Rubric §18, UI Architecture]` is the stated motive in the class doc (`:6-12`): extracted from the code-behind under the line cap so the component keeps only its load and scoring orchestration. `[Rubric §27, i18n]` shows in `ScoreTierOptions`, which is a method taking a localizer rather than a stored list, "so the labels follow a language switch" (`:42-45`, ADR-027).
- **Walkthrough**: the five selections are plain `get; set;` string properties defaulting to empty (`:16-28`): `Status`, `Locality`, `Category`, `Level`, `ScoreTier`. The four option lists (`:31-40`) are `IReadOnlyList<string>` with `private set`, so only this class can replace them; they start empty. `ScoreTierOptions(IStringLocalizer)` (`:47-58`) is `static` and returns nine label/value tuples pairing a localized label with the token [SessionSelectionDisplay](#sessionselectiondisplay)`.ScoreMatchesFilter` understands: the empty string for "all", then `"9.0"` down to `"3.0"`, then `"<3.0"` for Poor; the markup enumerates it directly (`.../SessionSelectionDashboard.razor:112`). `Reset()` (`:61-68`) clears all five selections back to "all". `ComputeOptions(SessionSelectionDashboardDTO?)` (`:72-79`) delegates the projection to [SessionSelectionFilterOptions](#sessionselectionfilteroptions)`.From` and copies its four lists across, so a null board yields four empty lists rather than a null reference.
- **Why it's built this way**: separating *selection* (mutable, bound to the UI) from *projection* (pure, derived from data) means a reload can recompute the options without disturbing the selections, and a fresh load can reset both with two calls. The page uses exactly that asymmetry: [SessionSelectionDashboard](#sessionselectiondashboard)`.LoadDashboardAsync` calls `Reset()` then `ComputeOptions(...)` for a new board (`.../SessionSelectionDashboard.razor.cs:133-134`), while `ApplyFreshDashboard` calls only `ComputeOptions(...)` mid-poll (`:240`), so the organizer's active filters survive a polling update.
- **Where it's used**: one instance is a `readonly` field on [SessionSelectionDashboard](#sessionselectiondashboard) (`.../SessionSelectionDashboard.razor.cs:43`), bound by the five `MudSelect` pickers in the page markup (`.../SessionSelectionDashboard.razor:70-115`) and passed down as parameters to [SessionSelectionSpeakerOverlap](#sessionselectionspeakeroverlap) (`:221-225`) and [SessionSelectionAiScores](#sessionselectionaiscores) (`:231-235`).

### SessionSelectionSpeakerOverlap
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/SessionSelectionSpeakerOverlap.razor.cs:11` · Level 7 · class (partial component)

- **What it is**: the presentational "speakers with multiple sessions" section of the selection dashboard. It lists each multi-session speaker with their locality and per-session status and score chips, narrowed to whatever filters the parent dashboard currently has active.
- **Depends on**: [MultiSessionSpeaker](group-17-conference-domain.md#multisessionspeaker) and [SpeakerSessionSummary](group-17-conference-domain.md#speakersessionsummary) (the DTOs it renders, imported at `SessionSelectionSpeakerOverlap.razor.cs:2`), [SessionSelectionDisplay](#sessionselectiondisplay) for the shared predicates, the `SessionIdentifierType` alias, and the Blazor `[Parameter]` infrastructure (external, `:1`).
- **Concept introduced: the presentational (dumb) child component.** `[Rubric §19, State Management]` distinguishes components that own state from components that only render state passed in; this is the second kind. It has no service injections and no mutable fields, only `[Parameter]` inputs (`:13-19`): the `Speakers` list, an `AiScoreLookup` dictionary from session id to score, and the five filter strings, each defaulting to empty. All state flows down from [SessionSelectionDashboard](#sessionselectiondashboard), which makes this component a pure function of its parameters. `[Rubric §18, UI Architecture]` is served by keeping the filtering in the code-behind and the template thin.
- **Walkthrough**: `HasActiveFilters` (`:21-24`) is a cheap short-circuit: when every filter string is empty the component returns `Speakers` exactly as it received it. `FilteredSpeakerOverlap` (`:31-34`) is the computed view the markup binds to; it applies filters when any are set and otherwise passes the list through, and it never re-sorts: its doc comment (`:26-30`) says the rows keep the order the server returned (multi-session speakers first, then by name, produced by [GetSessionSelectionDashboardHandler](group-18-conference-application.md#getsessionselectiondashboardhandler)), because the table caption promises "most submissions first". `ApplySpeakerFilters` (`:36-57`) works in two passes, neither of which changes that order: the locality filter drops whole speakers by comparing `LocalityCategory ?? "Unknown"` against the selection (`:40-44`); then, if any session-level filter is set, a record `with` expression rebuilds each speaker's `Sessions` collection keeping only matching sessions, and speakers left with zero sessions are dropped (`:46-54`). `SessionMatchesFilters` (`:59-63`) ands together the status test (delegated to [SessionSelectionDisplay](#sessionselectiondisplay)`.SessionMatchesStatus`), a category and a level test that both search the session's `CategoryItemNames`, and the score-tier test. `SessionMatchesScoreTier` (`:65-67`) looks the session up in `AiScoreLookup` and hands the score to `SessionSelectionDisplay.ScoreMatchesFilter`; it returns false when the session has no score yet, so an active score-tier filter hides unscored sessions.
- **Why it's built this way**: rebuilding the speaker record with a filtered `Sessions` list (rather than hiding rows in markup) means the "drop empty speakers" rule operates on already-filtered data, so the rendered list and any counts derived from it stay consistent. Leaving the ordering to the server keeps one owner for the "most submissions first" rule instead of a client sort that could contradict the caption. The `with` copy leaves the source DTOs untouched, which matters because the parent keeps rendering from the same board.
- **Where it's used**: rendered inside [SessionSelectionDashboard](#sessionselectiondashboard)'s markup (`.../SessionSelectionDashboard.razor:235-241`), fed the board's speakers, the page's `_aiScoreLookup`, and the five values off [SessionSelectionFilters](#sessionselectionfilters); covered by `SessionSelectionSpeakerOverlapTests` in the Conference UI bUnit tier.

### SessionSelectionDashboard
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/SessionSelectionDashboard.razor.cs:16` · Level 9 · class (partial component)

- **What it is**: the organizer decision-support page for choosing a conference program. It picks an event (defaulting to the current or next one), loads its decision-support DTO (category distribution, speaker overlap, locality breakdown, and AI session scores, per the class summary at `SessionSelectionDashboard.razor.cs:12-15`), owns the filter state the two child sections read, and starts the asynchronous "score all sessions with AI" flow.
- **Depends on**: [ISessionSelectionUIService](#isessionselectionuiservice) (loads the board and starts scoring), [IEventLookupService](#ieventlookupservice) (the event picker source), [IToastService](group-15-common-ui-framework.md#itoastservice), and the BCL `TimeProvider` (the clock behind the default-event pick), all injected as properties (`SessionSelectionDashboard.razor.cs:18-21`); [SessionSelectionDashboardDTO](group-17-conference-domain.md#sessionselectiondashboarddto), [EventInfo](#eventinfo), [CurrentEventSelector](group-17-conference-domain.md#currenteventselector), [ConferenceRoutePaths](#conferenceroutepaths), [ToastSeverity](group-15-common-ui-framework.md#toastseverity), and the co-located [SessionSelectionFilters](#sessionselectionfilters), [ScorePollSession](#scorepollsession), and [ScorePollHost](#scorepollhost). It composes [SessionSelectionSpeakerOverlap](#sessionselectionspeakeroverlap) and [SessionSelectionAiScores](#sessionselectionaiscores) in its markup, and the page is routed and permission-gated in the `.razor` half (`@page "/sessions/selection-dashboard"` with `[HasPagePermission(ConferencePermissions.SessionSelectionManage)]`, `.../SessionSelectionDashboard.razor:1-2`, the attribute from [HasPagePermissionAttribute](group-15-common-ui-framework.md#haspagepermissionattribute) and the `"conference:session-selection:manage"` constant from [ConferencePermissions](group-17-conference-domain.md#conferencepermissions), `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Authorization/ConferencePermissions.cs:30`). A failed load renders the Common `DetailLoadStateContent` in its [DetailLoadState](group-15-common-ui-framework.md#detailloadstate)`.Failed` state with `OnRetry="RetryLoadAsync"` (`.../SessionSelectionDashboard.razor:28-33`).
- **Concept introduced: the smart (container) component that owns state and lifecycle, and the load-generation counter.** This is the counterpart to the two presentational sections above. `[Rubric §19, State Management]` is fully exercised: the component holds the loaded DTO, the selected event id, the filter object, the `_aiScoreLookup`, the scoring flag and the current run's score count, the loading and error flags, and an `_eventsLoaded` flag that decides what Retry re-runs (`:23-57`), and passes what the children need down as parameters. The generation counter `_loadGeneration` (`:49`) is the concept worth learning here: any `await` in a Blazor page is a window in which the user can change the selection, so every asynchronous result must prove it is still wanted before it writes anything. The field's doc comment (`:43-48`) explains why the *generation* and not the event id is authoritative: switching away from an event and back must still discard the first response even though both carry the same id. `[Rubric §18, UI Architecture]` is served by splitting a large page into a container, two presentational children, an extracted filter object, and an extracted polling session. `[Rubric §14, Testability]` shows in `internal TimeSpan PollInterval` (`:264`, eight seconds by default), documented as internal precisely so bUnit tests can shrink the cadence and exercise the loop quickly (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/Selection/SessionSelectionDashboardTests.cs:362`). `[Rubric §27, i18n]` applies throughout: every user-visible string resolves through the injected `IStringLocalizer<SessionSelectionDashboard>` (`.../SessionSelectionDashboard.razor:6`) against the co-located `SessionSelectionDashboard.resx` and its `.es.resx` translation (ADR-027). `[Rubric §11, Security]` applies with the usual caveat that the page-permission attribute is a UX gate; the services behind it enforce authorization independently.
- **Walkthrough**: the component implements `IDisposable` and owns a `CancellationTokenSource` (`:23`) that every service call threads through, but never reads `.Token` off it directly: the private `LifetimeToken` property (`:28`) returns `_cts.LifetimeToken()`, because reading `Token` from a disposed source throws `ObjectDisposedException`, whereas `Dispose` cancels before it disposes, so a load or handler resuming after navigation gets a cancelled token and exits through its `OperationCanceledException` path (comment at `:25-27`; the Common architecture rule `ComponentsReadTheirTokenThroughLifetimeToken` enforces the habit, `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Ui/ArchitectureRules.LifetimeTokens.cs:28`). `Dispose` cancels and disposes it exactly once via the guarded `_disposed` pattern (`:316-338`). `OnInitializedAsync` (`:59-69`) is a non-`async` method returning a `Task`: it builds the three breadcrumbs (`:61-66`) and returns `LoadEventsAsync()` (`:68`). `LoadEventsAsync` (`:78-116`) turns the spinner on and clears any prior error (`:80-81`), loads the events (`:85`; a failed lookup sets the `Error.LoadEventsFailed` message and returns), records `_eventsLoaded = true` (`:92`), and defaults the picker through [CurrentEventSelector](group-17-conference-domain.md#currenteventselector)`.SelectCurrentOrNext` (`:96-101`: live now, else next upcoming, else most recently ended), passing `TimeProvider.GetUtcNow().UtcDateTime` as "now" (`:101`) from the injected clock rather than reading `DateTime.UtcNow` directly; then it loads the board. `OperationCanceledException` is swallowed as disposal and `IsLoading` is cleared in the `finally` (`:108-115`). Splitting the load out of the lifecycle method is what makes Retry possible: `RetryLoadAsync` (`:75`) re-runs `LoadEventsAsync` when the event lookup is what failed, and only `LoadDashboardAsync` once `_eventsLoaded` is set (the flag and its comment at `:36-38`), so a dashboard failure does not refetch the event list. `OnEventSelectedAsync` (`:118-134`) bumps `_loadGeneration` *before* the selection moves (`:123`), so both the load path and the clear path supersede anything in flight. `LoadDashboardAsync` (`:136-183`) is the generation pattern in full: it snapshots the generation and the requested id (`:143-144`), turns the spinner on, fetches with `LifetimeToken` (`:152`), and then returns early if superseded (`:156-157`, with the comment noting that a superseded *failure* must not paint an error banner over a board that loaded fine); on success it stores the board, calls `_filters.Reset()` and `_filters.ComputeOptions(...)`, and rebuilds the score lookup (`:159-165`); and even the `finally` is generation-guarded so a stale response cannot switch off the spinner a newer load just turned on (`:176-182`). `LocalityTierLabel` (`:185-188`) renders a locality tier for the locality tiles: tier names are data shown as stored, except the handler's `"Unknown"` sentinel, which `SessionSelectionDisplay.IsUnknownTier` detects so the page shows the localized `Chip.Unknown` label the speaker table already uses. `RebuildAiScoreLookup` (`:190-193`) projects the score rows into a `SessionId` to `OverallScore` dictionary for the speaker section. `ScoreSessionsAsync` (`:195-261`) sets `_isScoring`, captures the current `generation` and `eventId` before any await (`:205-206`, because the picker stays enabled while the start request is in flight, so the answer is judged against the event selected when scoring began), snapshots a `baseline` dictionary of each visible score's `SessionId` to its `ScoredOn`, and resets `_scoredThisRun` to zero (`:212-213`); the comment there gives both reasons: the scoring runner rewrites each session's score in place, so progress is only measurable as scores whose timestamp moved, and the scores stay on screen until the server accepts the run, so a failed start leaves the board exactly as it was. It then calls the service with `LifetimeToken` (`:217`); if the generation moved while the request was in flight, the run belongs to the old event, so it clears `_isScoring` and returns without wiping the board or polling (`:218-224`). A failed `Result` toasts an error and clears the flag (`:226-233`); the comment there notes that the endpoint only queues the pass and deduplicates a duplicate trigger rather than refusing it, so a failure is a 404 (unknown event, or scoring switched off), another non-2xx answer, or a transport fault; a `SessionsScored == -1` result means the server accepted the work asynchronously, so it toasts "started", only now clears the replaced scores from view with a `with` expression and rebuilds the lookup so the table and the overlap chips empty together, and launches the fire-and-forget `PollForScoresAsync(baseline, eventId, generation)` (`:234-244`); and a synchronous result toasts the scored and failed counts and reloads. The closing comment documents why there is no `finally` here: only the accepted asynchronous path leaves `_isScoring` set, handing ownership of the flag to the polling task (every other branch, the superseded one included, clears it, `:257-260`). `PollForScoresAsync(baseline, eventId, generation)` (`:271-299`) takes the event and generation captured at start, rather than re-reading `_selectedEventId` and `_loadGeneration` when the task begins, and builds a [ScorePollSession](#scorepollsession) with the service, the localizer, and a [ScorePollHost](#scorepollhost) wired to `_loadGeneration`, `PollInterval`, `ApplyFreshDashboard`, `InvokeAsync(StateHasChanged)`, and `FinishScoring` (`:279-287`; the host's generation callback still reads the live `_loadGeneration`), runs `session.RunAsync(eventId, baseline, generation, LifetimeToken)` (`:291`), and clears `_isScoring` in a `finally` so the Score button always comes back whatever path exits the loop. `ApplyFreshDashboard(fresh, scoredThisRun)` (`:301-307`) swaps the board in, stores the run's count in `_scoredThisRun` for the [SessionSelectionAiScores](#sessionselectionaiscores) progress display (bound at `.../SessionSelectionDashboard.razor:246`), and recomputes the options and the lookup, deliberately without resetting the filters. `FinishScoring` (`:309-314`) clears the flag, shows the toast, and requests a re-render.
- **Why it's built this way**: AI scoring is a long, failure-prone batch that depends on an external model with variable latency, so the page cannot block on it and there is no server push channel for this surface. Delegating the loop to [ScorePollSession](#scorepollsession) and the counting policy to [ScorePollTracker](#scorepolltracker) leaves this class holding only lifecycle, state, and UI effects, which is what keeps a page with this much behavior inside the rubric §18 size expectation. Cancelling the token on disposal stops the loop from outliving the page, and the generation counter stops it from outliving its *event*.
- **Where it's used**: the organizer route `/sessions/selection-dashboard`, reachable from the admin navigation registered by [ConferenceUIModule](#conferenceuimodule); covered by `SessionSelectionDashboardTests` and `SessionSelectionStaleResponseTests` in the Conference UI bUnit tier (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/Selection/`).
- **Caveats / not-in-source**: the `-1` sentinel on `SessionsScored` is what distinguishes a deferred scoring start from a synchronous one; its meaning is documented on [ISessionSelectionUIService](#isessionselectionuiservice) (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Sessions/Selection/ISessionSelectionUIService.cs:15-20`: the endpoint answers HTTP 202, which comes back as a success carrying the sentinel) and produced server-side, not by this component. The model used for scoring, its per-session timeout, and its failure modes are not determinable from this file.

### CategoryItemInfo

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Categories/ICategoryItemLookupService.cs:9` · Level 0 · record

- **What it is**: a four-field projection record carrying everything a Conference page needs to render
  one category item: `Id`, `Name`, `CategoryId`, and the parent category's `CategoryTitle`
  (`ICategoryItemLookupService.cs:9-13`). It is the value type of the category-item lookup dictionary,
  not a wire contract and not a domain type.
- **Depends on**: no first-party types. Its two id parameters use the Conference identifier aliases
  `CategoryItemIdentifierType` and `ConferenceCategoryIdentifierType`, both `int` in this module
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:9-10`).
  BCL `string`.
- **Concept introduced, the UI lookup projection.** `[Rubric §18, UI Architecture]` (assesses whether
  the front end keeps its own display-shaped models instead of dragging server contracts through the
  render tree; this record is a UI-owned shape with three display fields and one key).
  `[Rubric §23, Front-End Performance]` (assesses avoiding per-row round-trips: a list page holds
  category item *ids* but must render category item *names*, so the page pre-loads a dictionary of
  these records once and indexes it during render instead of issuing one request per row).
  `[Rubric §19, State Management]` (the dictionary is page-local state loaded once, not an ambient
  store). The same shape repeats for events and speakers, see [EventInfo](#eventinfo) and
  [SpeakerInfo](#speakerinfo).
- **Walkthrough**: a positional record with four members and no body.
  - `Id` (`ICategoryItemLookupService.cs:10`): the dictionary key.
  - `Name` (line 11): the item's display name, for example a track or level value.
  - `CategoryId` (line 12): the owning category, which lets a page group items by category without a
    second fetch.
  - `CategoryTitle` (line 13): the parent category's title, denormalized onto the item. It is filled
    in by [CategoryItemLookupService](#categoryitemlookupservice) from a separate categories request
    and falls back to `string.Empty` when the parent title is not found
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Categories/CategoryItemLookupService.cs:80-81`).
- **Why it's built this way**: the denormalized `CategoryTitle` exists so a page can render the
  combined label without holding a second dictionary. [SessionLookups](#sessionlookups) does exactly
  that: `string.IsNullOrEmpty(item.CategoryTitle) ? item.Name : $"{item.CategoryTitle}: {item.Name}"`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionLookups.cs:180`),
  and [PublicSessionDetail](#publicsessiondetail) uses the same expression
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionDetail.razor.cs:257`).
  The empty-title fallback keeps the label sensible rather than rendering a stray colon.
- **Where it's used**: produced by [CategoryItemLookupService](#categoryitemlookupservice) behind
  [ICategoryItemLookupService](#icategoryitemlookupservice); consumed by
  [SessionLookups](#sessionlookups) (`SessionLookups.cs:34`), which serves
  [SessionDetail](#sessiondetail), by [PublicSessionDetail](#publicsessiondetail)
  (`PublicSessionDetail.razor.cs:30`), and, gathered with two sibling dictionaries, by
  [SpeakerDetailLookups](#speakerdetaillookups).

### ChildEntityDeletePath

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Common/ChildEntityServices.cs:76` · Level 0 · class

- **What it is**: an `internal static` helper with a single generic method that builds the
  `"{childId}?{parent}={parentId}"` suffix the join endpoints' DELETE takes
  (`ChildEntityServices.cs:76-87`). It is the smallest type in this group and the one that decides
  whether a removal works at all.
- **Depends on**: no first-party types. BCL `Convert`, `CultureInfo.InvariantCulture`
  (`ChildEntityServices.cs:1`), `Uri.EscapeDataString`, `string.Concat`.
- **Concept introduced, the parent-scoped child delete.** `[Rubric §9, API & Contract Design]`
  (assesses whether the client speaks the URL shape the server actually implements). The join
  controllers remove a row by loading the OWNING aggregate and asking it to drop the child, so the
  parent id is not decoration: the class doc records that a DELETE sent without it binds the parent id
  to its `default` value, that aggregate is never found, and the API answers 404 while the UI reports a
  generic failure (`ChildEntityServices.cs:14-21`, `:71-75`). `[Rubric §15, Best Practices & Code Quality]`: the
  whole difference between a working removal and a 404 lives in this one place instead of being
  concatenated at four call sites. `[Rubric §26, Front-End Security]` in its smallest form: the parent
  id is percent-encoded before it reaches the query string.
- **Walkthrough**: one method, `For<TChildId, TParentId>(TChildId childId, string parentName, TParentId parentId)`
  (`ChildEntityServices.cs:78`), constrained `where TChildId : notnull` and `where TParentId : notnull`
  (lines 79-80). The body is a single `string.Concat` (lines 81-86) that formats the child id with
  `Convert.ToString(..., CultureInfo.InvariantCulture)` (invariant so an `int` id never picks up a
  culture-specific group separator), appends `"?"`, the caller's parameter name and `"="`, then the
  parent id through the same invariant conversion wrapped in `Uri.EscapeDataString`. Both conversions
  fall back to `string.Empty` on a null result. The generic parameters matter because Conference ids
  are not one type: `SpeakerIdentifierType` is a `System.Guid` while every other alias here is `int`
  (`MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:8-26`).
- **Why it's built this way**: the shared
  [ChildEntityServiceBase](group-15-common-ui-framework.md#childentityservicebase) appends whatever
  string it is given straight onto the endpoint, `var url = $"{endpoint}/{id}"`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/ChildEntityServiceBase.cs:79`), so the
  query has to be baked into the "id" argument. Keeping that formatting in one internal helper rather
  than in the framework base keeps the base generic while making the Conference-specific convention
  explicit.
- **Where it's used**: all four join services in the same file, each supplying its own parent
  parameter name: `EventSpeakerService` with `"eventId"` (`ChildEntityServices.cs:29`),
  `SessionSpeakerService` with `"sessionId"` (line 42), `SessionCategoryItemService` with `"sessionId"`
  (line 55), and `SpeakerCategoryItemService` with `"speakerId"` (line 68).

### ICategoryItemLookupService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Categories/ICategoryItemLookupService.cs:18` · Level 3 · interface

- **What it is**: the contract for the category-item lookup: fetch everything once, hand back a
  dictionary wrapped in a [Result](group-01-result-error-handling.md#result)
  (`ICategoryItemLookupService.cs:18-22`).
- **Depends on**: [CategoryItemInfo](#categoryiteminfo) (the dictionary value), the
  `CategoryItemIdentifierType` alias, and `Result<T>` from `MMCA.Common.Shared.Abstractions`
  (`ICategoryItemLookupService.cs:1`). BCL `Task`, `IReadOnlyDictionary`, `CancellationToken`.
- **Concept introduced, the bulk-then-index lookup contract.** `[Rubric §23, Front-End Performance]`
  (assesses how many round-trips a render costs; one call plus O(1) dictionary reads replaces one
  request per referenced id) and `[Rubric §1, SOLID]` (a single-method interface is the smallest
  dependency a page can take, and it is what the UI tests substitute). Returning
  `IReadOnlyDictionary<,>` rather than a list is the point of the contract: the caller is told, by the
  type, that this is a key-indexed cache to read from, not a collection to search. The `Result<T>`
  envelope is the second half: a failed fetch is a value the page branches on, not an exception, which
  is the workspace-wide Result pattern taught in [00-primer.md](00-primer.md).
- **Walkthrough**: one member,
  `GetAllAsync(CancellationToken cancellationToken = default)` returning
  `Task<Result<IReadOnlyDictionary<CategoryItemIdentifierType, CategoryItemInfo>>>`
  (`ICategoryItemLookupService.cs:20-21`). The cancellation token is optional and defaulted, so page
  code can pass its own component-scoped token.
- **Why it's built this way**: pages depend on this interface, never on the HTTP class, so the two
  requests the implementation actually makes (categories, then a 10000-page-size items read) stay an
  implementation detail (`CategoryItemLookupService.cs:22-42`).
- **Where it's used**: implemented by [CategoryItemLookupService](#categoryitemlookupservice),
  registered scoped at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:68` under the
  "cross-module lookup services" comment, and injected into [SessionLookups](#sessionlookups)
  (`SessionLookups.cs:34`), [PublicSessionDetail](#publicsessiondetail)
  (`PublicSessionDetail.razor.cs:30`), and
  [SpeakerDetailLookupService](#speakerdetaillookupservice) (`SpeakerDetailLookupService.cs:13`).

### IEventSpeakerUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Common/IChildEntityUIService.cs:14` · Level 3 · interface

- **What it is**: the UI contract for managing `EventSpeaker` join rows, that is, attaching a speaker
  to an event and detaching one (`IChildEntityUIService.cs:14-18`). It is the first of four
  structurally identical join contracts declared in this one file.
- **Depends on**: [EventSpeakerDTO](group-17-conference-domain.md#eventspeakerdto) (the created row it
  returns), the `EventIdentifierType`, `SpeakerIdentifierType`, and `EventSpeakerIdentifierType`
  aliases, and `Result` / `Result<T>`. BCL `Task`, `CancellationToken`.
- **Concept introduced, the add/remove-only join contract.** `[Rubric §9, API & Contract Design]`
  (assesses whether a contract exposes the operations the resource actually supports; a join row has
  no fields to edit, so there is no `Update` and no `GetById`, only `Add` and `Delete`).
  `[Rubric §18, UI Architecture]` (a page edits an association through a typed service, not by
  hand-rolling a POST). `[Rubric §1, SOLID]`: four narrow interfaces instead of one generic
  `IJoinService<,>` means each page injects exactly the association it edits, and the implementations
  keep strongly typed parameter names (`eventId`, `speakerId`) rather than two anonymous ids. Note the
  asymmetry that makes these contracts safe. `AddAsync` takes the two *parent* ids, while `DeleteAsync`
  takes the owning aggregate's id **and** the join row's own id, because the API removes a row by
  loading that aggregate and asking it to drop the child; the doc comment states plainly that a call
  without the parent id deletes nothing and answers 404 (`IChildEntityUIService.cs:8-13`). The
  formatting of that pair is [ChildEntityDeletePath](#childentitydeletepath)'s job.
- **Walkthrough**
  - `AddAsync(eventId, speakerId, ct)` (`IChildEntityUIService.cs:16`): returns
    `Task<Result<EventSpeakerDTO>>`, the created row read back from the response body.
  - `DeleteAsync(eventId, id, ct)` (line 17): takes the event id and the `EventSpeakerIdentifierType`
    and returns `Task<Result>`, a non-generic Result, so a 404 arrives as an
    [ErrorType](group-01-result-error-handling.md#errortype)`.NotFound` failure rather than as a bare
    `false` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/ChildEntityServiceBase.cs:66-74`).
- **The family**: all four contracts in this file share that shape and differ only in the ids and the
  DTO.

  | Type | File:Line | Add parameters | Returns / delete key |
  |------|-----------|----------------|----------------------|
  | `IEventSpeakerUIService` | `IChildEntityUIService.cs:14` | `eventId`, `speakerId` | [EventSpeakerDTO](group-17-conference-domain.md#eventspeakerdto) / `eventId` + `EventSpeakerIdentifierType` |
  | `ISessionSpeakerUIService` | `IChildEntityUIService.cs:26` | `sessionId`, `speakerId` | [SessionSpeakerDTO](group-17-conference-domain.md#sessionspeakerdto) / `sessionId` + `SessionSpeakerIdentifierType` |
  | `ISessionCategoryItemUIService` | `IChildEntityUIService.cs:38` | `sessionId`, `categoryItemId` | [SessionCategoryItemDTO](group-17-conference-domain.md#sessioncategoryitemdto) / `sessionId` + `SessionCategoryItemIdentifierType` |
  | `ISpeakerCategoryItemUIService` | `IChildEntityUIService.cs:50` | `speakerId`, `categoryItemId` | [SpeakerCategoryItemDTO](group-17-conference-domain.md#speakercategoryitemdto) / `speakerId` + `SpeakerCategoryItemIdentifierType` |

- **Why it's built this way**: keeping the four as separate interfaces in one file makes the family
  obvious to a reader while still giving DI four distinct binding targets
  (`DependencyInjection.cs:34-37`). The implementations are equally uniform: each derives from the
  shared [ChildEntityServiceBase](group-15-common-ui-framework.md#childentityservicebase) and supplies
  only its resource root (`ChildEntityServices.cs:23,36,49,62`).
- **Where it's used**: implemented by [EventSpeakerService](#eventspeakerservice)
  (`ChildEntityServices.cs:22-23`) and registered scoped at `DependencyInjection.cs:34`.
- **Caveats / not-in-source**: unlike its three siblings, this contract has no page consumer in the
  current source. It is registered and implemented, but no Razor component injects
  `IEventSpeakerUIService` today, so the event-to-speaker association is reachable only through the
  API. The three session and speaker join contracts are all wired into pages.

### ISessionCategoryItemUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Common/IChildEntityUIService.cs:38` · Level 3 · interface

- **What it is**: the join contract for tagging a session with a category item and untagging it
  (`IChildEntityUIService.cs:38-42`).
- **Depends on**: [SessionCategoryItemDTO](group-17-conference-domain.md#sessioncategoryitemdto), the
  `SessionIdentifierType`, `CategoryItemIdentifierType`, and `SessionCategoryItemIdentifierType`
  aliases, and `Result` / `Result<T>`.
- **Concept**: the add/remove-only join contract taught at
  [IEventSpeakerUIService](#ieventspeakeruiservice), including the family table and the
  parent-scoped delete. `[Rubric §9, API & Contract Design]`.
- **Walkthrough**: `AddAsync(sessionId, categoryItemId, ct)` returning
  `Task<Result<SessionCategoryItemDTO>>` (line 40) and `DeleteAsync(sessionId, id, ct)` returning
  `Task<Result>` (line 41).
- **Where it's used**: implemented by [SessionCategoryItemService](#sessioncategoryitemservice)
  (`ChildEntityServices.cs:48-49`), registered at `DependencyInjection.cs:36`, injected into
  [SessionDetail](#sessiondetail) (`SessionDetail.razor.cs:37`), which pairs it with
  [ICategoryItemLookupService](#icategoryitemlookupservice), reached through
  [SessionLookups](#sessionlookups), to offer the untagged items as choices.

### ISessionSpeakerUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Common/IChildEntityUIService.cs:26` · Level 3 · interface

- **What it is**: the join contract for adding a speaker to a session and removing one
  (`IChildEntityUIService.cs:26-30`).
- **Depends on**: [SessionSpeakerDTO](group-17-conference-domain.md#sessionspeakerdto), the
  `SessionIdentifierType`, `SpeakerIdentifierType`, and `SessionSpeakerIdentifierType` aliases, and
  `Result` / `Result<T>`.
- **Concept**: see [IEventSpeakerUIService](#ieventspeakeruiservice) for the shared shape and the
  family table. `[Rubric §18, UI Architecture]`. This is the one member of the family whose two ids in
  `AddAsync` are of different CLR types, an `int` session and a `Guid` speaker, which is why the family
  was written as four typed interfaces rather than one generic pair of ids.
- **Walkthrough**: `AddAsync(sessionId, speakerId, ct)` returning `Task<Result<SessionSpeakerDTO>>`
  (line 28) and `DeleteAsync(sessionId, id, ct)` returning `Task<Result>` (line 29).
- **Where it's used**: implemented by [SessionSpeakerService](#sessionspeakerservice)
  (`ChildEntityServices.cs:35-36`), registered at `DependencyInjection.cs:35`, injected into
  [SessionDetail](#sessiondetail) (`SessionDetail.razor.cs:36`).

### ISpeakerCategoryItemUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Common/IChildEntityUIService.cs:50` · Level 3 · interface

- **What it is**: the join contract for tagging a speaker with a category item, which is how speaker
  attributes such as locality are modeled, and untagging one (`IChildEntityUIService.cs:50-54`).
- **Depends on**: [SpeakerCategoryItemDTO](group-17-conference-domain.md#speakercategoryitemdto), the
  `SpeakerIdentifierType`, `CategoryItemIdentifierType`, and `SpeakerCategoryItemIdentifierType`
  aliases, and `Result` / `Result<T>`.
- **Concept**: see [IEventSpeakerUIService](#ieventspeakeruiservice). `[Rubric §9, API & Contract
  Design]`. Its delete is the one that carries a `Guid` parent id into the query string, which is why
  [ChildEntityDeletePath](#childentitydeletepath) is generic and escapes the parent value
  (`ChildEntityServices.cs:68`).
- **Walkthrough**: `AddAsync(speakerId, categoryItemId, ct)` returning
  `Task<Result<SpeakerCategoryItemDTO>>` (line 52) and `DeleteAsync(speakerId, id, ct)` returning
  `Task<Result>` (line 53).
- **Where it's used**: implemented by [SpeakerCategoryItemService](#speakercategoryitemservice)
  (`ChildEntityServices.cs:61-62`), registered at `DependencyInjection.cs:37`, injected into
  [SpeakerCategoryItemsPanel](#speakercategoryitemspanel)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerCategoryItemsPanel.razor.cs:20`),
  the component [SpeakerDetail](#speakerdetail) hosts.

### CategoryItemLookupService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Categories/CategoryItemLookupService.cs:12` · Level 4 · class (sealed)

- **What it is**: the implementation behind [ICategoryItemLookupService](#icategoryitemlookupservice).
  It reads the categories in one API call and the items in as many paged calls as the item total
  needs, then joins them in memory into a dictionary of [CategoryItemInfo](#categoryiteminfo)
  (`CategoryItemLookupService.cs:12-86`).
- **Depends on**: [CategoryItemInfo](#categoryiteminfo) (what it emits),
  [CategoryItemDTO](group-17-conference-domain.md#categoryitemdto) and
  [ConferenceCategoryDTO](group-17-conference-domain.md#conferencecategorydto) (the wire shapes it
  reads), [CollectionResult<T>](group-01-result-error-handling.md#collectionresultt) and
  [PagedCollectionResult<T>](group-01-result-error-handling.md#pagedcollectionresultt) (the two
  envelopes those endpoints return),
  [HttpResultExecutor](group-15-common-ui-framework.md#httpresultexecutor) and
  [ProblemDetailsResultReader](group-08-auth.md#problemdetailsresultreader) (the two halves of the
  railway conversion), [PagedReadAll](group-15-common-ui-framework.md#pagedreadall) (the page-until-total
  loop and the lookup URL format) and
  [IdempotentReadRetry](group-15-common-ui-framework.md#idempotentreadretry) (the transient-failure
  retry on each GET), and BCL `IHttpClientFactory`. Note what it does **not** take: no token storage
  (`CategoryItemLookupService.cs:12`), so this is an unauthenticated read, unlike the entity services
  that derive from
  [AuthenticatedServiceBase](group-15-common-ui-framework.md#authenticatedservicebase).
- **Concept introduced, the client-side join.** `[Rubric §23, Front-End Performance]` assesses whether
  the front end minimizes round trips for a render, and `[Rubric §8, Data Architecture]` assesses where
  denormalization happens. The category-item endpoint returns a `CategoryId` but not the category's
  title, and the UI wants the pair. Rather than asking the server for a nested projection or fetching
  the parent per item, the client pulls both collections in full and does the join itself, producing
  the denormalized [CategoryItemInfo](#categoryiteminfo). The cost is one round trip for the categories
  plus one per 500 items (`PagedReadAll.PageSize`,
  `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/PagedReadAll.cs:21`), independent of
  how many rows the page renders. The second concept here is the **two-part railway
  conversion** that every lookup in this family uses:
  [ProblemDetailsResultReader](group-08-auth.md#problemdetailsresultreader) converts a *response* into a
  [Result](group-01-result-error-handling.md#result) with the server's original
  [ErrorType](group-01-result-error-handling.md#errortype) intact, while
  [HttpResultExecutor](group-15-common-ui-framework.md#httpresultexecutor) converts the *absence* of a
  response (refused connection, DNS failure, dropped socket, client timeout) into a failure, and
  deliberately lets caller cancellation propagate as an exception rather than reporting a disposed page
  as an error
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/HttpResultExecutor.cs:12-24`). Both halves
  are what let this method be honestly typed as returning a `Result`.
- **Walkthrough**: one public method, `GetAllAsync(ct)` (`CategoryItemLookupService.cs:15-47`), with the
  whole body wrapped in `HttpResultExecutor.ExecuteAsync` (`:17`). The method is not `async`: it returns
  the executor's `Task<Result<...>>` directly (`:15,17`) rather than awaiting and re-wrapping it.
  - Resolves the named `"APIClient"` `HttpClient` from the factory in a `using` (`:20`), so the per-call
    handler lifetime is the factory's concern.
  - GETs `conferencecategories?includeFKs=false&includeChildren=false` through the private
    `GetAsync<T>` helper into a
    [CollectionResult<ConferenceCategoryDTO>](group-01-result-error-handling.md#collectionresultt)
    (`:22-25`). This one is the non-paged envelope: the category list is small and unpaged.
  - Short-circuits on failure, re-wrapping the errors under the dictionary's type parameter (`:27-31`),
    so a failed first call is never silently treated as "no categories".
  - `BuildCategoryTitles` folds the categories into a `Dictionary<ConferenceCategoryIdentifierType,
    string>`, null-guarding the collection (`:33`, `:58-71`).
  - Reads every item through `PagedReadAll.ReadAllAsync` (`:37-42`), handing it a per-page fetch that
    GETs `PagedReadAll.LookupPageUrl("categoryitems", pageNumber)` into a
    [PagedCollectionResult<CategoryItemDTO>](group-01-result-error-handling.md#pagedcollectionresultt)
    (`:38-41`). That URL is the `/paged` endpoint in `Id` ascending order, 500 rows a page, with
    foreign keys and children excluded (`PagedReadAll.cs:48-51`). The source comment states why
    (`:35-36`): the GET-all endpoint ignores `pageSize` and stops silently at the API's maximum page
    size, so only paging to the reported total is unbounded. `ReadAllAsync` stops on an empty page or
    once the accumulated count reaches `TotalItemCount`, and returns the first failing page's errors
    unchanged (`PagedReadAll.cs:66-105`).
  - `Map` projects the accumulated `List<CategoryItemDTO>` through `BuildLookup` (`:44-45`), which
    loops the items, resolves each parent title with `TryGetValue` falling back to `string.Empty`, and
    stores one [CategoryItemInfo](#categoryiteminfo) per id (`:73-85`).
  - The private `GetAsync<T>` (`:49-56`) is the shared read step for both calls: one
    `IdempotentReadRetry.GetAsync` (`:54`), which re-sends the GET on a transient failure through the
    same retry policy [AuthenticatedServiceBase](group-15-common-ui-framework.md#authenticatedservicebase)
    applies (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/IdempotentReadRetry.cs:18-44`),
    then one `ProblemDetailsResultReader.ReadAsync<T>` (`:55`).
- **Why it's built this way**: `includeFKs=false&includeChildren=false` keeps both payloads flat and
  small, which is the whole point of a lookup fetch, no navigation graphs, only the display fields. The
  stable `Id` sort means consecutive pages neither skip nor repeat a row (`PagedReadAll.cs:35-39`). The
  retry exists because this service has no base class: without `IdempotentReadRetry` an anonymous
  lookup would get a single attempt, and a GET is safe to re-send. The `TryGetValue` fallback (`:80`)
  means a missing or newly added category degrades to an unprefixed label instead of throwing
  mid-render.
- **Where it's used**: registered scoped in `AddConferenceUI` against
  [ICategoryItemLookupService](#icategoryitemlookupservice) (`DependencyInjection.cs:68`); injected into
  [SessionDetail](#sessiondetail) (`Pages/Sessions/SessionDetail.razor.cs:31`, passed on at `:58`) and
  [PublicSessionDetail](#publicsessiondetail) (`Pages/Public/Sessions/PublicSessionDetail.razor.cs:27`),
  taken as a constructor argument by [SessionLookups](#sessionlookups)
  (`Pages/Sessions/SessionLookups.cs:35`), and composed by
  [SpeakerDetailLookupService](#speakerdetaillookupservice) as the first of its loads
  (`Services/Speakers/SpeakerDetailLookupService.cs:14,22`). Its page-1 URL is also one of the lookup
  paths [SelfHttpOutputCacheWarmupTask](group-20-conference-api-grpc.md#selfhttpoutputcachewarmuptask)
  replays to warm the server's output cache, which is why the URL format is treated as a byte-for-byte
  contract (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/SelfHttpOutputCacheWarmupTask.cs:40-45`,
  `PagedReadAll.cs:38-39`).
- **Caveats / not-in-source**: the item read is bounded by `PagedReadAll`'s runaway guard of 40 pages
  (`PagedReadAll.cs:33`), so beyond 20,000 category items the lookup would stop without an error. The
  categories call sends no page size at all (`:24`) and is not paged, so it depends on that endpoint
  returning the full set. Nothing memoizes the result inside this class: each `GetAllAsync` call
  re-issues every request, and the scoped registration only means one instance per request or circuit
  scope, not one fetch. Its sibling
  [EventLookupService](#eventlookupservice) does memoize, so the two lookups are not interchangeable on
  that point.

### ICategoryItemUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Categories/ICategoryItemUIService.cs:9` · Level 4 · interface

- **What it is**: the UI-service contract for the `categoryitems` REST resource, an empty marker over
  [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  bound to [CategoryItemDTO](group-17-conference-domain.md#categoryitemdto) and
  `CategoryItemIdentifierType` (`ICategoryItemUIService.cs:9-11`).
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  (imported at `ICategoryItemUIService.cs:2`) and
  [CategoryItemDTO](group-17-conference-domain.md#categoryitemdto) (imported at
  `ICategoryItemUIService.cs:1`).
- **Concept**: identical shape to [IActivityUIService](#iactivityuiservice); see it for the
  marker-interface and assembly-scan rationale. `[Rubric §18, UI Architecture]`.
- **Walkthrough**: no members. The doc comment (`ICategoryItemUIService.cs:6-8`) repeats the "uses
  generic CRUD" formula.
- **Where it's used**: implemented by [CategoryItemService](#categoryitemservice); injected into
  [ConferenceCategoryItemsPanel](#conferencecategoryitemspanel), the editor for the items belonging to a
  category (`Pages/ConferenceCategory/ConferenceCategoryItemsPanel.razor.cs:24`). It is the one CRUD
  marker in this family with a single consumer: category items are only ever managed from inside their
  parent category, never as a top-level list. Read-side enrichment of category items goes through the
  separate [ICategoryItemLookupService](#icategoryitemlookupservice) instead.

### IConferenceCategoryUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Categories/IConferenceCategoryUIService.cs:9` · Level 4 · interface

- **What it is**: the UI-service contract for the `conferencecategories` REST resource, an empty marker
  over [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  bound to [ConferenceCategoryDTO](group-17-conference-domain.md#conferencecategorydto) and
  `ConferenceCategoryIdentifierType` (`IConferenceCategoryUIService.cs:9-11`).
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  and [ConferenceCategoryDTO](group-17-conference-domain.md#conferencecategorydto).
- **Concept**: identical shape to [IActivityUIService](#iactivityuiservice). `[Rubric §18, UI
  Architecture]` and `[Rubric §15, Best Practices & Code Quality]` (a new aggregate resource costs one empty interface
  plus one thin class).
- **Walkthrough**: no members (doc comment `IConferenceCategoryUIService.cs:6-8`).
- **Where it's used**: implemented by [ConferenceCategoryService](#conferencecategoryservice); injected
  into the conference-category list, detail and create pages
  (`Pages/ConferenceCategory/ConferenceCategoryList.razor.cs:16`,
  `Pages/ConferenceCategory/ConferenceCategoryDetail.razor.cs:23`,
  `Pages/ConferenceCategory/ConferenceCategoryCreate.razor.cs:13`) and into
  [ConferenceCategoryItemsPanel](#conferencecategoryitemspanel) (`:23`). It is also one of the three
  services [SpeakerDetailLookupService](#speakerdetaillookupservice) composes, supplying the category
  titles for [SpeakerDetailLookups](#speakerdetaillookups)
  (`Services/SpeakerDetailLookupService.cs:13,26`).

### CategoryItemService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Categories/CategoryItemService.cs:10` · Level 5 · class (sealed)

- **What it is**: the concrete HTTP service for the `categoryitems` resource, structurally identical to
  [`ActivityService`](#activityservice) but bound to
  [`CategoryItemDTO`](group-17-conference-domain.md#categoryitemdto) and `CategoryItemIdentifierType`
  (`CategoryItemService.cs:10-14`). It implements [`ICategoryItemUIService`](#icategoryitemuiservice).
- **Depends on**:
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype),
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice),
  [`CategoryItemDTO`](group-17-conference-domain.md#categoryitemdto); BCL `IHttpClientFactory`.
- **Concept**: identical to [`ActivityService`](#activityservice); see it for the thin-leaf rationale.
  The only differences are the resource root `"categoryitems"` (`CategoryItemService.cs:12`), the DTO
  plus identifier alias, and the interface it satisfies. `[Rubric §15, Best Practices & Code Quality]`.
- **Walkthrough**: no members. The base call passes `"categoryitems"` alongside the factory and token
  storage (`CategoryItemService.cs:10-12`), and the same line declares
  [`ICategoryItemUIService`](#icategoryitemuiservice).
- **Where it's used**: picked up by the same assembly scan as its siblings
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:31`) and resolved
  through [`ICategoryItemUIService`](#icategoryitemuiservice) in
  [`ConferenceCategoryItemsPanel`](#conferencecategoryitemspanel), the category detail page's items
  editor (`Pages/ConferenceCategory/ConferenceCategoryItemsPanel.razor.cs:24`).

### ConferenceCategoryService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Categories/ConferenceCategoryService.cs:10` · Level 5 · class (sealed)

- **What it is**: the concrete HTTP service for the `conferencecategories` resource, structurally
  identical to [`CategoryItemService`](#categoryitemservice) but bound to
  [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto) and
  `ConferenceCategoryIdentifierType` (`ConferenceCategoryService.cs:10-14`). It implements
  [`IConferenceCategoryUIService`](#iconferencecategoryuiservice).
- **Depends on**:
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype),
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice),
  [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto).
- **Concept**: identical to [`ActivityService`](#activityservice); see it for the thin-leaf rationale.
  The only differences are the resource root `"conferencecategories"` (`ConferenceCategoryService.cs:12`),
  the DTO plus identifier alias, and the interface it satisfies. `[Rubric §15, Best Practices & Code Quality]`. Reading
  these three classes back to back is the clearest evidence of what the shared base buys: three
  resources, twelve lines of code, zero duplicated HTTP handling.
- **Walkthrough**: no members; the base call passes `"conferencecategories"` alongside the factory and
  token storage (`ConferenceCategoryService.cs:10-12`).
- **Where it's used**: picked up by the same assembly scan as its siblings
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:31`) and resolved
  through [`IConferenceCategoryUIService`](#iconferencecategoryuiservice) in
  [`ConferenceCategoryList`](#conferencecategorylist)
  (`Pages/ConferenceCategory/ConferenceCategoryList.razor.cs:16`),
  [`ConferenceCategoryDetail`](#conferencecategorydetail)
  (`Pages/ConferenceCategory/ConferenceCategoryDetail.razor.cs:23`),
  [`ConferenceCategoryCreate`](#conferencecategorycreate)
  (`Pages/ConferenceCategory/ConferenceCategoryCreate.razor.cs:13`) and
  [`ConferenceCategoryItemsPanel`](#conferencecategoryitemspanel)
  (`Pages/ConferenceCategory/ConferenceCategoryItemsPanel.razor.cs:23`).

### EventSpeakerService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Common/ChildEntityServices.cs:22` · Level 5 · class (sealed)

- **What it is**: the HTTP service for the **EventSpeaker join entity**: add (POST) or remove (DELETE) a
  speaker on an event (`ChildEntityServices.cs:22-30`). It is the first of four structurally identical
  join-entity services in one file and implements [`IEventSpeakerUIService`](#ieventspeakeruiservice).
- **Depends on**: [`ChildEntityServiceBase`](group-15-common-ui-framework.md#childentityservicebase)
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/ChildEntityServiceBase.cs:20`, hoisted out of
  this file into the shared namespace, as the trailing comment records at `ChildEntityServices.cs:89-90`);
  [`ChildEntityDeletePath`](#childentitydeletepath) for the delete suffix;
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`EventSpeakerDTO`](group-17-conference-domain.md#eventspeakerdto);
  [`Result`](group-01-result-error-handling.md#result); the `EventIdentifierType` /
  `SpeakerIdentifierType` / `EventSpeakerIdentifierType` aliases.
- **Concept introduced, the join-entity UI service.** A **join (association) entity** has no rich
  lifecycle: you create the link or remove it, and there is no detail page and no update. So it does not
  use the full-CRUD
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype);
  it uses the leaner [`ChildEntityServiceBase`](group-15-common-ui-framework.md#childentityservicebase),
  whose whole surface is three protected helpers: `PostAsync<TResponse>`, which posts and reads the
  created DTO back (`ChildEntityServiceBase.cs:44-48`), a valueless `PostAsync` for an endpoint that
  answers 204 (`:60-64`), and `DeleteByIdAsync` (`:74-83`). The two POSTs dispatch through the
  inherited `SendRequestAsync` overloads, minting an `Idempotency-Key` per call (`:48,64`); those build
  their client through `CreateRequestClientAsync`, which calls
  `AuthenticatedServiceBase.CreateAuthenticatedClientAsync()` (`AuthenticatedServiceBase.cs:184,212,234`),
  while `DeleteByIdAsync` calls it directly (`ChildEntityServiceBase.cs:78`), so the join endpoints carry
  the same bearer token as their parent CRUD endpoints. All three wrap the call in
  [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor) and read the response
  through [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader), so a missing join
  row arrives as a typed `ErrorType.NotFound` failure the caller can tell apart from a genuine failure
  (`ChildEntityServiceBase.cs:66-69,75-81`; `AuthenticatedServiceBase.cs:179-186,209-214`). `[Rubric §18, UI Architecture]` (assesses whether pages depend on
  well-factored typed services rather than raw `HttpClient`; the tag editor calls one method per
  direction) and `[Rubric §2, Design Patterns]` (the same base-plus-thin-leaf factoring as the CRUD
  family).
- **Concept introduced, the parent id on every removal.** The file-level remarks
  (`ChildEntityServices.cs:14-21`) are worth reading in full: the join controllers remove a row by
  loading the **parent aggregate** and asking it to drop the child, so the parent id in the query string
  is not decoration. A DELETE sent without it binds the parent id to its `default` value, that aggregate
  is never found, and the API answers 404 while the UI reports a generic failure. That is why every
  `DeleteAsync` in this file takes the owning aggregate's id as well as the join row's own, and why the
  suffix is built in exactly one place, [`ChildEntityDeletePath`](#childentitydeletepath)
  (`ChildEntityServices.cs:76-87`), which concatenates the child id, the parent parameter name and the
  URL-escaped parent id, all formatted with `CultureInfo.InvariantCulture` (`:81-86`).
  `[Rubric §15, Best Practices & Code Quality]` (assesses whether an easily-wrong detail is centralized
  instead of repeated at each call site).
- **Walkthrough** (`ChildEntityServices.cs:22`)
  - The base call supplies the `"eventspeakers"` endpoint (`ChildEntityServices.cs:23`).
  - Both methods are expression-bodied and not `async`: they return the base helper's `Task` directly
    instead of awaiting it (`ChildEntityServices.cs:25-29`).
  - `AddAsync(eventId, speakerId, ct)` (`ChildEntityServices.cs:25-26`): `PostAsync<EventSpeakerDTO>` with
    the anonymous payload `new { EventId, SpeakerId }`, returning
    `Result<`[`EventSpeakerDTO`](group-17-conference-domain.md#eventspeakerdto)`>`.
  - `DeleteAsync(eventId, id, ct)` (`ChildEntityServices.cs:28-29`): `DeleteByIdAsync` over
    `ChildEntityDeletePath.For(id, "eventId", eventId)`, returning a valueless
    [`Result`](group-01-result-error-handling.md#result).
- **Why it's built this way**: modeling each many-to-many link as its own tiny service over a shared
  child base keeps the add/remove surface uniform and each payload strongly typed, without the CRUD
  surface a join row does not need.
- **Where it's used**: registered explicitly at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:34` (join services
  are not `IEntityService<,>` implementations, so the assembly scan does not see them).
- **Caveats / not-in-source**: of the
  [`ChildEntityServiceBase`](group-15-common-ui-framework.md#childentityservicebase) helpers, only the
  two POSTs run inside the Polly `RetryPolicy` (`AuthenticatedServiceBase.cs:185,213`), each attempt
  carrying the same `Idempotency-Key` (`ChildEntityServiceBase.cs:38-42`); `DeleteByIdAsync` calls
  `httpClient.DeleteAsync` directly (`ChildEntityServiceBase.cs:80`), so a transient failure on a link
  removal surfaces immediately rather than being retried.
  Note also that in the current tree no Conference page injects
  [`IEventSpeakerUIService`](#ieventspeakeruiservice): the interface, this implementation and the DI line
  are its only references, so the event-speaker link is registered and callable but has no page consumer
  today.

### SessionCategoryItemService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Common/ChildEntityServices.cs:48` · Level 5 · class (sealed)

- **What it is**: the HTTP service for the **SessionCategoryItem join entity**: add (POST) or remove
  (DELETE) a category-item tag on a session (`ChildEntityServices.cs:48-56`). It implements
  [`ISessionCategoryItemUIService`](#isessioncategoryitemuiservice).
- **Depends on**: [`ChildEntityServiceBase`](group-15-common-ui-framework.md#childentityservicebase);
  [`ChildEntityDeletePath`](#childentitydeletepath);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`SessionCategoryItemDTO`](group-17-conference-domain.md#sessioncategoryitemdto);
  [`Result`](group-01-result-error-handling.md#result); the `SessionIdentifierType` /
  `CategoryItemIdentifierType` / `SessionCategoryItemIdentifierType` aliases.
- **Concept**: cross-reference the join-entity mechanics and the parent-id rule taught at
  [`EventSpeakerService`](#eventspeakerservice). `[Rubric §18, UI Architecture]`.
- **Walkthrough** (`ChildEntityServices.cs:48`)
  - The base call supplies the `"sessioncategoryitems"` endpoint (`ChildEntityServices.cs:49`). Both
    methods return the base helper's `Task` directly, not `async` (`:51-55`).
  - `AddAsync(sessionId, categoryItemId, ct)` (`ChildEntityServices.cs:51-52`):
    `PostAsync<SessionCategoryItemDTO>(new { SessionId, CategoryItemId })`, returning the created
    [`SessionCategoryItemDTO`](group-17-conference-domain.md#sessioncategoryitemdto) in a `Result<T>`.
  - `DeleteAsync(sessionId, id, ct)` (`ChildEntityServices.cs:54-55`): `DeleteByIdAsync` over
    `ChildEntityDeletePath.For(id, "sessionId", sessionId)`, so the owning session id rides along in the
    query string.
- **Why it's built this way**: modeling each many-to-many link as its own tiny service over a shared
  child base keeps the add/remove surface uniform and each payload strongly typed, without the CRUD
  surface a join row does not need.
- **Where it's used**: registered explicitly at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:36`, and injected
  into [`SessionDetail`](#sessiondetail)'s "categories on this session" editor
  (`Pages/Session/SessionDetail.razor.cs:28`).

### SessionSpeakerService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Common/ChildEntityServices.cs:35` · Level 5 · class (sealed)

- **What it is**: the HTTP service for the **SessionSpeaker join entity**: add (POST) or remove (DELETE)
  a speaker on a session (`ChildEntityServices.cs:35-43`). It is the structural twin of
  [`EventSpeakerService`](#eventspeakerservice),
  [`SessionCategoryItemService`](#sessioncategoryitemservice) and
  [`SpeakerCategoryItemService`](#speakercategoryitemservice), differing only in endpoint, payload keys,
  DTO and parent parameter name. It implements [`ISessionSpeakerUIService`](#isessionspeakeruiservice).
- **Depends on**: [`ChildEntityServiceBase`](group-15-common-ui-framework.md#childentityservicebase);
  [`ChildEntityDeletePath`](#childentitydeletepath);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`SessionSpeakerDTO`](group-17-conference-domain.md#sessionspeakerdto);
  [`Result`](group-01-result-error-handling.md#result); the `SessionIdentifierType` /
  `SpeakerIdentifierType` / `SessionSpeakerIdentifierType` aliases.
- **Concept**: cross-reference the join-entity mechanics and the parent-id rule taught at
  [`EventSpeakerService`](#eventspeakerservice). `[Rubric §18, UI Architecture]`.
- **Walkthrough** (`ChildEntityServices.cs:35`)
  - The base call supplies the `"sessionspeakers"` endpoint (`ChildEntityServices.cs:36`). Both methods
    return the base helper's `Task` directly, not `async` (`:38-42`).
  - `AddAsync(sessionId, speakerId, ct)` (`ChildEntityServices.cs:38-39`):
    `PostAsync<SessionSpeakerDTO>(new { SessionId, SpeakerId })`.
  - `DeleteAsync(sessionId, id, ct)` (`ChildEntityServices.cs:41-42`): `DeleteByIdAsync` over
    `ChildEntityDeletePath.For(id, "sessionId", sessionId)`.
- **Why it's built this way**: same rationale as the other join services, a tiny per-link service over
  the shared child base keeps the add/remove surface uniform and strongly typed.
- **Where it's used**: registered explicitly at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:35`, and injected
  into [`SessionDetail`](#sessiondetail)'s "speakers on this session" editor
  (`Pages/Session/SessionDetail.razor.cs:27`). The rows it creates are also what the server joins on when
  [`SpeakerDashboardService`](#speakerdashboardservice) filters sessions by the virtual `SpeakerId` key.

### SpeakerCategoryItemService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Common/ChildEntityServices.cs:61` · Level 5 · class (sealed)

- **What it is**: the HTTP service for the **SpeakerCategoryItem join entity**: add (POST) or remove
  (DELETE) a category-item tag on a speaker, which is the mechanism behind speaker categorization such
  as locality (`ChildEntityServices.cs:61-69`). It is the fourth structurally identical join service in
  the file and implements [`ISpeakerCategoryItemUIService`](#ispeakercategoryitemuiservice).
- **Depends on**: [`ChildEntityServiceBase`](group-15-common-ui-framework.md#childentityservicebase);
  [`ChildEntityDeletePath`](#childentitydeletepath);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`SpeakerCategoryItemDTO`](group-17-conference-domain.md#speakercategoryitemdto);
  [`Result`](group-01-result-error-handling.md#result); the `SpeakerIdentifierType` /
  `CategoryItemIdentifierType` / `SpeakerCategoryItemIdentifierType` aliases.
- **Concept**: cross-reference the join-entity mechanics and the parent-id rule taught at
  [`EventSpeakerService`](#eventspeakerservice). `[Rubric §18, UI Architecture]`.
- **Walkthrough** (`ChildEntityServices.cs:61`)
  - The base call supplies the `"speakercategoryitems"` endpoint (`ChildEntityServices.cs:62`). Both
    methods return the base helper's `Task` directly, not `async` (`:64-68`).
  - `AddAsync(speakerId, categoryItemId, ct)` (`ChildEntityServices.cs:64-65`):
    `PostAsync<SpeakerCategoryItemDTO>(new { SpeakerId, CategoryItemId })`.
  - `DeleteAsync(speakerId, id, ct)` (`ChildEntityServices.cs:67-68`): `DeleteByIdAsync` over
    `ChildEntityDeletePath.For(id, "speakerId", speakerId)`.
- **Why it's built this way**: same shared-child-base rationale as the other three join services. The
  four differ only in the resource name, the two id fields in the payload, and the parent parameter name
  in the delete path, which is exactly the amount of code the base cannot supply.
- **Where it's used**: registered explicitly at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:37`, and injected
  into [`SpeakerCategoryItemsPanel`](#speakercategoryitemspanel), the speaker detail page's category
  editor (`Pages/Speaker/SpeakerCategoryItemsPanel.razor.cs:18`).

### EventInfo

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/IEventLookupService.cs:14` · Level 0 · record

- **What it is**: the event-side lookup projection: identity, name, the date window, the event's time
  zone, its published flag, and an optional sponsorship packet URL (`IEventLookupService.cs:14-21`).
  Beyond name enrichment it is the input to the "which event is the current one" decision that several
  pages make on load.
- **Depends on**: no first-party types. `EventIdentifierType` is `int` in this module
  (`MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:8`); BCL `DateOnly`, `string`, `bool`.
- **Concept**: the same UI lookup projection introduced by [CategoryItemInfo](#categoryiteminfo). What
  is new here is that the projection carries *decision* fields, not only display fields.
  `[Rubric §18, UI Architecture]` and `[Rubric §19, State Management]`: pages feed `StartDate`,
  `EndDate`, and `TimeZone` into the shared
  [CurrentEventSelector](group-17-conference-domain.md#currenteventselector) to pick the current or
  next event, so the "default event filter" rule lives in one shared selector while the record just
  supplies its inputs.
- **Walkthrough**: a positional record with seven members.
  - `Id`, `Name` (`IEventLookupService.cs:15-16`): key plus display name.
  - `StartDate`, `EndDate` (lines 17-18): `DateOnly` bounds of the event.
  - `TimeZone` (line 19): the event's time zone id, passed to the selector so "current" is evaluated
    in the event's own zone rather than the browser's.
  - `IsPublished` (line 20).
  - `SponsorshipPacketUrl` (line 21): `string?` with a default of `null`. The remarks block
    (`IEventLookupService.cs:9-13`) records why: the many call sites that need only identity and dates
    stay unchanged, and only the public sponsor page reads it, to decide whether the sponsorship call
    to action renders at all.
- **Why it's built this way**: adding the optional parameter last with a default kept a wide set of
  construction sites source-compatible while the sponsor feature landed.
  `[Rubric §15, Best Practices & Code Quality]` (assesses whether a shape can grow without a ripple edit).
  [EventLookupService](#eventlookupservice) is the single place that fills every member
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/EventLookupService.cs:131`).
- **Where it's used**: [PublicSponsorList](#publicsponsorlist) resolves the current or next event and
  then reads `SponsorshipPacketUrl` off it (`PublicSponsorList.razor.cs:88`); every page that injects
  [IEventLookupService](#ieventlookupservice) indexes the dictionary of these records to render event
  names, including [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Common/EventFilteredListPageBase.cs:27`),
  which supplies the shared event filter to its derived list pages.

### SessionAssetLinkRequest

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/SessionAssets/SessionAssetRequests.cs:14` · Level 0 · record

- **What it is**: the request DTO for adding one link-type session asset from the UI: the session it
  belongs to, the display title, the URL, and its sort order
  (`SessionAssetRequests.cs:14-27`).
- **Depends on**: no first-party types. `SessionIdentifierType` is `int` in this module
  (`MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:15`); BCL `string`, `int`.
- **Concept**: a plain positional-free `record class` with `init`-only, `required` members for the two
  values that must be supplied (`Title`, `Url`) and defaulted members for the rest
  (`SessionAssetRequests.cs:25-38`). `[Rubric §24, Forms/Validation/UX Safety]`: the `required` modifier
  makes a missing title or URL a compile error at every construction site rather than a runtime
  validation surprise, before the request even reaches
  [SessionAssetLinkRequestValidator](group-18-conference-application.md#sessionassetlinkrequestvalidator)
  on the server.
- **Walkthrough**: four members.
  - `SessionId` (line 17): the owning session, defaults to the type's default (`0`).
  - `Title` (line 20): `required string`, the display title on the public session page.
  - `Url` (line 23): `required string`, the absolute http or https URL the link points at.
  - `SortOrder` (line 26): `int`, the display order within the session's asset list.
- **Why it's built this way**: the panel builds one of these per "add link" gesture and posts it
  through [ISessionAssetUIService](#isessionassetuiservice)`.AddLinkAsync`, which is the client half of
  the same shape the API validates
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/SessionAssets/UseCases/AddLink/SessionAssetLinkRequestValidator.cs`).
- **Where it's used**: constructed by
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/SessionAssets/SessionAssetsPanel.razor.cs`
  and passed to [ISessionAssetUIService.AddLinkAsync](#isessionassetuiservice), implemented by
  [SessionAssetService](#sessionassetservice).

### SessionAssetUpdateRequest

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/SessionAssets/SessionAssetRequests.cs:35` · Level 0 · record

- **What it is**: the request DTO for editing one session asset's title, sort order and (for a link)
  URL (`SessionAssetRequests.cs:35-45`).
- **Depends on**: no first-party types. BCL `string`, `int`.
- **Concept**: the sibling of [SessionAssetLinkRequest](#sessionassetlinkrequest), but `Url` here is
  optional (`string?`) rather than required, because the same update shape covers a FILE asset too, and
  a file's URL cannot be edited from the client, only its title and order
  (`SessionAssetRequests.cs:42-44`).
- **Walkthrough**: three members.
  - `Title` (line 38): `required string`, the new display title.
  - `SortOrder` (line 41): `int`, the new display order.
  - `Url` (line 44): `string?`, the new URL for a LINK asset, or `null` to leave it unchanged. The doc
    comment states the "leave unchanged" meaning explicitly.
- **Why it's built this way**: one request shape serves both asset kinds instead of two near-duplicate
  DTOs, at the cost of `Url` being meaningless for a FILE asset; the panel only ever populates it for a
  link edit.
- **Where it's used**: constructed by
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/SessionAssets/SessionAssetsPanel.razor.cs`
  and passed to [ISessionAssetUIService.UpdateAsync](#isessionassetuiservice), implemented by
  [SessionAssetService](#sessionassetservice).

### SessionSchedulePageRequest

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Public` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Public/IPublicSessionScheduleService.cs:20` · Level 0 · record

- **What it is**: a `sealed record` describing one page request from the public session list: the
  grid's filters, the 1-based page number, the page size, the optional sort column and direction, and
  the optional set of bookmarked session ids that scopes the "My Schedule" view
  (`IPublicSessionScheduleService.cs:20-26`).
- **Depends on**: no first-party types. `SessionIdentifierType` is `int`
  (`MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:15`). BCL `Dictionary<string, (string Operator, string Value)>`
  and `IReadOnlyCollection<T>`.
- **Concept introduced, the parameter object for a grid fetch.** `[Rubric §9, API & Contract Design]`
  (assesses whether a call's inputs are named and typed rather than a positional run of primitives:
  six arguments collapse into one record whose members carry the intent). `[Rubric §18, UI
  Architecture]`: the record is what lets the offline-first fetch live in a service instead of in the
  page, because a page's `ServerData` delegate can hand its whole request over in one object. The
  filter dictionary's tuple value, `(string Operator, string Value)`, is the MMCA.Common filter
  convention the paged query endpoints understand.
- **Walkthrough**: a positional record with six members and no body.
  - `Filters` (`IPublicSessionScheduleService.cs:21`): the grid filters the page already assembled.
  - `Page`, `PageSize` (lines 22-23): the 1-based page and rows per page.
  - `SortColumn`, `SortDirection` (lines 24-25): both `string?`, null when the grid is unsorted.
  - `MyScheduleSessionIds` (line 26): `IReadOnlyCollection<SessionIdentifierType>?`. The param doc
    (lines 14-19) is the load-bearing part: when the "My Schedule" view is active for an authenticated
    user this holds the bookmarked ids so the query is scoped server-side with an `Id IN (...)` filter
    and the server still pages; it is `null` for the normal browse path, and it is never empty,
    because an empty schedule has no query to run and the page answers it without reaching the
    service.
- **Why it's built this way**: [PublicSessionScheduleService](#publicsessionscheduleservice) turns
  `MyScheduleSessionIds` into an extra `"Id"` filter with the `IN` operator before delegating to the
  paged session query (`PublicSessionScheduleService.cs:159-164`), which is why the "never empty"
  invariant is documented on the record rather than defended in the service: an empty `IN` list would
  be a query that cannot match. `[Rubric §12, Performance & Scalability]`: the alternative the doc
  comment rules out, pulling a 500-row page and filtering in memory, also reported a wrong total past
  500 rows (`PublicSessionScheduleService.cs:148-151`).
- **Where it's used**: constructed by [PublicSessionList](#publicsessionlist) inside its unified fetch
  delegate (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionList.razor.cs:396-400`)
  and consumed by [IPublicSessionScheduleService.FetchPageAsync](#ipublicsessionscheduleservice).

### IEventLookupService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/IEventLookupService.cs:26` · Level 3 · interface

- **What it is**: the event counterpart of [ICategoryItemLookupService](#icategoryitemlookupservice):
  one call returning an event-keyed dictionary of [EventInfo](#eventinfo), plus an `Invalidate()`
  hook that drops the memo (`IEventLookupService.cs:26-36`).
- **Depends on**: [EventInfo](#eventinfo), the `EventIdentifierType` alias, and `Result<T>`.
- **Concept**: identical bulk-then-index shape, see
  [ICategoryItemLookupService](#icategoryitemlookupservice). `[Rubric §23, Front-End Performance]`.
  This is the most widely injected of the three lookups because so many Conference surfaces are
  event-scoped, and it is the only one whose implementation memoizes: the remarks on
  [EventLookupService](#eventlookupservice) explain that the cached unit is the `Task`, not the
  result, so concurrent callers in one scope share a single in-flight fetch
  (`EventLookupService.cs:12-32`), with a five-minute TTL matched to the server's "EventsCache"
  output-cache policy (`EventLookupService.cs:36-43`) and an explicit `Invalidate()` for this scope's own
  writes (`EventLookupService.cs:62-68`).
- **Walkthrough**: two members.
  - `GetAllAsync(CancellationToken cancellationToken = default)` returning
    `Task<Result<IReadOnlyDictionary<EventIdentifierType, EventInfo>>>` (`IEventLookupService.cs:28-29`).
  - `void Invalidate()` (`IEventLookupService.cs:36`): drops the memoized lookup so the next
    `GetAllAsync` refetches. The doc comment (`:31-35`) names the callers: the write services after a
    successful create, update, delete, publish, unpublish or Sessionize refresh. The reason is that
    privileged writers bypass the server output cache, so the client memo would otherwise be the only
    staleness they could see.
- **Where it's used**: implemented by [EventLookupService](#eventlookupservice), registered scoped at
  `DependencyInjection.cs:67`, and injected into a wide set of Conference pages, including
  [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto)
  (`EventFilteredListPageBase.cs:27`), [RoomDetail](#roomdetail) (`RoomDetail.razor.cs:21`),
  [RoomCreate](#roomcreate) (`RoomCreate.razor.cs:13`), [SessionCreate](#sessioncreate)
  (`SessionCreate.razor.cs:21`), [SessionDetail](#sessiondetail) (`SessionDetail.razor.cs:33`),
  [ActivityDetail](#activitydetail) (`ActivityDetail.razor.cs:26`),
  [ActivityCreate](#activitycreate) (`ActivityCreate.razor.cs:20`),
  [SpeakerDashboard](#speakerdashboard) (`SpeakerDashboard.razor.cs:30`),
  [SessionSelectionDashboard](#sessionselectiondashboard) (`SessionSelectionDashboard.razor.cs:19`),
  [OrganizerEventFeedback](#organizereventfeedback) (`OrganizerEventFeedback.razor.cs:21`),
  [PublicActivityList](#publicactivitylist) (`PublicActivityList.razor.cs:30`),
  [PublicEventList](#publiceventlist) (`PublicEventList.razor.cs:36`),
  [PublicSponsorList](#publicsponsorlist) (`PublicSponsorList.razor.cs:29`), and the sponsor admin
  pages (`SponsorDetail.razor.cs:25`, `SponsorCreate.razor.cs:19`). It is also consumed from the
  Engagement module's event feedback page, [EventFeedback](group-22-engagement-module.md#eventfeedback)
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/Feedback/EventFeedback.razor.cs:21`),
  which is why `DependencyInjection.cs:65` labels these "cross-module lookup services".

### IPublicSessionScheduleService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Public` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Public/IPublicSessionScheduleService.cs:34` · Level 3 · interface

- **What it is**: the offline-first page fetch for the public session schedule
  (`IPublicSessionScheduleService.cs:34-70`). One method runs the live paged query and keeps the last
  successful FIRST page in the device-local cache, so a dead venue network still shows a programme
  (doc comment, lines 28-33); a second reads that cache alone for a page that cannot run its query.
- **Depends on**: [SessionSchedulePageRequest](#sessionschedulepagerequest),
  [SessionDTO](group-17-conference-domain.md#sessiondto), and `Result<T>`. BCL `Action<bool>`,
  `Task`, `CancellationToken`, and a named tuple return type
  `(IReadOnlyList<SessionDTO> Items, int TotalItems)`.
- **Concept introduced, offline-first read-through with an explicit blast radius.**
  `[Rubric §29, Resilience & Business Continuity]` (assesses whether a surface degrades usefully when
  a dependency is gone; here the conference programme survives a venue network outage).
  `[Rubric §19, State Management]` and `[Rubric §18, UI Architecture]`: the caching decision lives in
  the service while the page keeps only the banner flag, so the component stays a renderer. The doc
  comment is precise about how narrow the fallback is, and that precision is the teaching point: the
  live path is never affected, the snapshot is only consulted when a fetch fails, and only for page 1
  while the device reports itself offline (lines 30-33). This is the ADR-042 device-capability
  abstraction at work (`Website/docs-src/adr/042-device-capability-abstraction.md`): the
  implementation composes
  [`OfflineFirstPageSnapshot<TItem>`](group-15-common-ui-framework.md#offlinefirstpagesnapshottitem)
  over [ILocalCacheStore](group-26-device-capability-layer.md#ilocalcachestore) and
  [IConnectivityStatusService](group-26-device-capability-layer.md#iconnectivitystatusservice)
  (`PublicSessionScheduleService.cs:18-33`), so the same page code runs on a head that has no local
  store at all.
- **Walkthrough**: two members.
  - `TryReadOfflineSnapshotAsync(SessionSchedulePageRequest request, Action<bool> onCacheStateChanged, CancellationToken cancellationToken = default)`
    returning `Task<(IReadOnlyList<SessionDTO> Items, int TotalItems)?>`
    (`IPublicSessionScheduleService.cs:66-69`). It reads the offline snapshot without a live fetch,
    for a page that cannot run its query at all because its event scope or bookmarks could not be read
    (doc comment `:56-65`). It answers only on the fallback's terms: the unfiltered programme, page 1,
    device offline. A My Schedule or narrowed request gets no snapshot, and `null` means the snapshot
    cannot answer. `onCacheStateChanged` is raised with `true` when it does.
  - `FetchPageAsync(SessionSchedulePageRequest request, Action<bool> onCacheStateChanged, CancellationToken cancellationToken = default)`
  returning `Task<Result<(IReadOnlyList<SessionDTO> Items, int TotalItems)>>`
  (`IPublicSessionScheduleService.cs:51-54`).
  - `request` (line 52): the page to fetch, see [SessionSchedulePageRequest](#sessionschedulepagerequest).
  - `onCacheStateChanged` (line 53): a callback, raised with `true` when the snapshot answered, so the
    page shows its "cached schedule" banner and re-renders, and with `false` when a live fetch
    succeeded (documented at lines 45-49). Passing a callback rather than exposing a property keeps the
    service free of any rendering knowledge.
  - The failure contract is spelled out in the method doc (lines 36-43): a successful first page is
    written back to the snapshot, a failed fetch falls back to it, and a failure with nothing cached
    travels on to the caller unchanged, a failed `Result` as a failed result and a throwing cache store
    as a rethrow, so the grid's own handling still applies. The write-back is narrower than "any first
    page": only the unfiltered programme is written or answered from, so a "My Schedule" page or a page
    narrowed by any filter other than the event scope never overwrites the snapshot and is never
    answered with it (lines 38-41). The implementation matches that on every branch
    (`PublicSessionScheduleService.cs:63-95`) and enforces the rule through its private
    `IsProgrammePage` check (`PublicSessionScheduleService.cs:145-146`).
- **Why it's built this way**: extracting the offline behavior behind an interface is what let the page
  keep a single fetch delegate for both the browse and "My Schedule" views. The page comment says it
  directly: only the banner stays in the page, the service decides when it is warranted
  (`PublicSessionList.razor.cs:363-365`).
- **Where it's used**: implemented by [PublicSessionScheduleService](#publicsessionscheduleservice),
  registered scoped at `DependencyInjection.cs:63` under an explicit ADR-042 Wave 3 comment (line 62),
  and injected into [PublicSessionList](#publicsessionlist) (`PublicSessionList.razor.cs:29`), which
  calls its `FetchPageAsync` from the page fetch (`PublicSessionList.razor.cs:337`) and its `TryReadOfflineSnapshotAsync` when a page cannot run its query (`PublicSessionList.razor.cs:348`).

### ISessionAssetUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/SessionAssets/ISessionAssetUIService.cs:17` · Level 3 · interface

- **What it is**: the UI-service contract for a session's materials: list, add a link, upload a file,
  update, and delete (`ISessionAssetUIService.cs:17-85`). Unlike the generic entity-service pattern
  elsewhere in this chapter, this contract is hand-written rather than derived from
  `IEntityService<,>`, because a session asset is not a plain CRUD resource: it has two creation paths
  (link vs. uploaded file) and a conditional update.
- **Depends on**: [SessionAssetDTO](group-17-conference-domain.md#sessionassetdto),
  [SessionAssetLinkRequest](#sessionassetlinkrequest),
  [SessionAssetUpdateRequest](#sessionassetupdaterequest), `Result<T>`; BCL `IBrowserFile`
  (`Microsoft.AspNetCore.Components.Forms`), `byte[]`, `CancellationToken`.
- **Concept**: the conditional update carries the same `If-Match` shape as
  [IEventUIService](#ieventuiservice)'s transitions: `UpdateAsync` takes a required
  `byte[] rowVersion` and refuses the write with 428 Precondition Required when it is empty
  (`ISessionAssetUIService.cs:63-65`), the same ADR-035 optimistic-concurrency contract. The list
  call is deliberately forgiving instead: `GetBySessionAsync` is anonymous, and a session the caller
  cannot see answers with an empty list rather than a failure, because it backs the public session
  page as well as the organizer panel (`ISessionAssetUIService.cs:19-23`). Because that list is served
  under a shared output-cache policy, the owner's management view needs a way past it: the
  `bypassCache` flag (`:25-29`) exists because a lookup can hit an entry built for an anonymous
  caller, so the speaker's or organizer's own read adds a unique query parameter that is a guaranteed
  cache miss. `[Rubric §19, State Management]` (assesses whether cached state can go stale in front of
  the user who just changed it).
- **Walkthrough**: five members.
  - `GetBySessionAsync(sessionId, bypassCache = false, ct)` (`:32-35`):
    `Task<Result<IReadOnlyList<SessionAssetDTO>>>`. The default keeps the cached public read; only the
    owner's management view passes `true`.
  - `AddLinkAsync(request, ct)` (`:41-43`): `Task<Result<SessionAssetDTO>>`, takes a
    [SessionAssetLinkRequest](#sessionassetlinkrequest).
  - `UploadFileAsync(sessionId, title, file, sortOrder, ct)` (`:55-60`):
    `Task<Result<SessionAssetDTO>>`. The doc comment (`:45-54`) frames it as streaming the picked
    file straight into the multipart body rather than buffering the whole deck in the circuit.
  - `UpdateAsync(id, rowVersion, request, ct)` (`:72-76`): `Task<Result<SessionAssetDTO>>`, conditional
    on `rowVersion` as described above.
  - `DeleteAsync(id, ct)` (`:82-84`): `Task<Result>`. The doc comment notes a file asset also
    schedules its blob for removal (`:78`).
- **Why it's built this way**: separating `AddLinkAsync` from `UploadFileAsync` instead of one
  polymorphic "add" call keeps the link path a small JSON POST and the file path a multipart stream,
  which matters because the upload path deliberately skips the shared retry policy (see
  [SessionAssetService](#sessionassetservice)).
- **Where it's used**: implemented by [SessionAssetService](#sessionassetservice), registered in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:52`, and injected
  into [SessionAssetsPanel](#sessionassetspanel) (`SessionAssetsPanel.razor.cs:33`, which lists with
  `bypassCache: true` at line 82) and [SessionAssetsDownloadList](#sessionassetsdownloadlist)
  (`SessionAssetsDownloadList.razor.cs:20`, which keeps the cached read)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/SessionAssets/`).

### SessionizeRefreshOutcome

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/SessionizeRefreshOutcome.cs:13` · Level 3 · record (sealed)

- **What it is**: the two-field payload the event detail page gets back from one Sessionize refresh
  gesture: `Summary`, the per-entity counts and warnings the import reported, and `Event`, the event
  reloaded after the import including its fresh row version
  (`SessionizeRefreshOutcome.cs:11-13`).
- **Depends on**:
  [RefreshFromSessionizeResultDTO](group-17-conference-domain.md#refreshfromsessionizeresultdto) and
  [EventDTO](group-17-conference-domain.md#eventdto), both from `MMCA.ADC.Conference.Shared.Events`
  (`SessionizeRefreshOutcome.cs:1`).
- **Concept introduced, the multi-step gesture packaged as one result.** A Sessionize refresh is three
  server calls (persist an edited code, run the import, reload the event), and the doc comment states
  why the two payloads travel together: so the page reads one
  [Result](group-01-result-error-handling.md#result) and reports one failure, instead of branching on a
  persist, an import, and a reload with the same message three times
  (`SessionizeRefreshOutcome.cs:5-9`). `[Rubric §19, State Management]` assesses whether the UI's copy
  of server state stays consistent after a write: the reloaded event is *part of the success value*, so
  a page that handles the outcome cannot forget to refresh its row version and then fail its next
  conditional update. `[Rubric §9, API & Contract Design]` assesses whether a client contract models the
  operation rather than the transport; this record exists because "refresh" is one user gesture even
  though it is three HTTP calls.
- **Walkthrough**: a positional `sealed record` with two members and no behavior
  (`SessionizeRefreshOutcome.cs:13`). Value equality and `with` come from the record declaration; there
  is no constructor body, no validation, and no mapping code. It is a transport-shaped tuple with names.
- **Why it's built this way**: the import rewrites the event's child data and its refresh stamp, so the
  caller's copy of the event is stale the moment the import succeeds. The service comment says exactly
  that and concludes "hand back the reloaded event rather than a bare summary"
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/EventService.cs:129-130`).
- **Where it's used**: produced by
  [IEventUIService](#ieventuiservice)`.RefreshFromSessionizeWithCodeAsync` (`IEventUIService.cs:29`),
  built by [EventService](#eventservice) (`EventService.cs:134`), and consumed by
  [EventDetail](#eventdetail), which unpacks both members in one branch: `_refreshResult =
  refreshed.Summary`, `Event = refreshed.Event`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventDetail.razor.cs:292-311`).

### EventLookupService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/EventLookupService.cs:33` · Level 4 · class (sealed)

- **What it is**: the implementation behind [IEventLookupService](#ieventlookupservice): a paged read of
  the whole events collection projected into a dictionary of [EventInfo](#eventinfo), **memoized per
  scope** behind a single-flight cache (`EventLookupService.cs:33-136`). It is the most-injected service
  in this chapter, so the caching is not an optimization detail, it is the reason the pattern scales.
- **Depends on**: [EventInfo](#eventinfo), [EventDTO](group-17-conference-domain.md#eventdto),
  [PagedCollectionResult<T>](group-01-result-error-handling.md#pagedcollectionresultt),
  [PagedReadAll](group-15-common-ui-framework.md#pagedreadall),
  [IdempotentReadRetry](group-15-common-ui-framework.md#idempotentreadretry),
  [HttpResultExecutor](group-15-common-ui-framework.md#httpresultexecutor),
  [ProblemDetailsResultReader](group-08-auth.md#problemdetailsresultreader); BCL `IHttpClientFactory`,
  `TimeProvider`, `TimeSpan`, `DateTimeOffset`, `Task.WaitAsync`. The primary constructor takes the
  client factory and a `TimeProvider` and, like its category-item sibling, no token storage
  (`EventLookupService.cs:33`), so this is an unauthenticated read whose clock is injectable.
- **Concept introduced, the scope-lifetime single-flight cache.** Four mechanisms interlock, and the
  first three are documented in the class remarks (`EventLookupService.cs:12-32`).
  - **The cached unit is the `Task`, not the result** (`:46`). Two callers in the same scope that ask
    while a fetch is in flight share that one fetch instead of starting one each. The remarks explain
    why overlap is the normal case rather than the edge case:
    [EventFilteredListPageBase<TDto>](#eventfilteredlistpagebasetdto) starts the load before its first
    await via `BeginEventsLoad` (`Pages/Common/EventFilteredListPageBase.cs:137`, defined at `:145`)
    and a derived page awaits it later.
  - **A TTL stamped only on success** (`:114-120`). `_cachedUntil` starts at `DateTimeOffset.MinValue`
    (`:53`), which is what makes a faulted task, a cancelled one and a failed `Result` all expire
    immediately rather than caching a non-answer; a transient outage heals on the next page instead of
    being remembered for five minutes. `CacheTtl` is five minutes (`:43`), matched to the
    server-side `"EventsCache"` output-cache policy. The doc comment is now more precise than "can never
    be staler": for a reader the origin serves from that cache, the entry is no staler than the origin
    would be, but a privileged reader bypasses the server cache, which is why the memo is also dropped
    on this scope's own writes (`:36-42`).
  - **Explicit invalidation with a generation guard** (`:59-68`, `:93`, `:117`). `Invalidate()` (part of
    [IEventLookupService](#ieventlookupservice)) bumps a private `_generation` counter, nulls `_cached`
    and resets `_cachedUntil` to `MinValue`. An in-flight fetch simply completes unobserved and the next
    read starts a fresh one. `FetchAsync` captures `_generation` on entry (`:93`) and stamps
    `_cachedUntil` only when `result.IsSuccess && generation == _generation` (`:117`), so a fetch that an
    `Invalidate` superseded cannot stamp a TTL onto the fetch that replaced it. [EventService](#eventservice) is the caller
    here (`EventService.cs:138-147`).
  - **No lock** (`:22-25`). The service is registered scoped in both heads
    (`DependencyInjection.cs:67`), and Blazor's renderer dispatches every component callback for one
    scope on a single logical thread, so the read-modify-write at `:73-83` never interleaves with
    itself. This is a case where the *hosting model*, not a synchronization primitive, is the safety
    argument, and the code says so rather than leaving the reader to infer it.
  `[Rubric §23, Front-End Performance]` assesses redundant network work in a session: a user walking
  four grids pays one round trip for the event list instead of four. `[Rubric §19, State Management]`
  assesses freshness policy: bounding the client cache by the origin's own TTL means the two can never
  disagree in the direction that matters. `[Rubric §12, Performance & Scalability]` covers the
  single-flight collapse under concurrency.
- **Walkthrough**
  - `CacheTtl` (`:43`): `static readonly TimeSpan` of five minutes.
  - `_cached` (`:46`): the shared fetch, in flight or completed and still fresh.
  - `_cachedUntil` (`:53`): when `_cached` stops being reusable.
  - `_generation` (`:59`): bumped by `Invalidate()`, read by `FetchAsync` to decide whether it may stamp.
  - `Invalidate()` (`:62-68`): increments `_generation`, nulls `_cached`, resets `_cachedUntil`.
  - `GetAllAsync(ct)` (`:70-89`): snapshots `_cached` into a local (`:73`); starts a new `FetchAsync()`
    when the entry is null, or completed and past its TTL as read from the injected
    `timeProvider.GetUtcNow()` (`:78-83`), resetting `_cachedUntil` first; then returns the shared task
    guarded by the caller's token. The final line is the subtle one: the cached task is created
    **without** a caller token and awaited under one via `entry.WaitAsync(cancellationToken)` (`:88`),
    so a page disposing mid-load abandons only its own await and never cancels the fetch the other
    pages in the scope are sharing (`:85-87`).
  - `FetchAsync()` (`:91-123`): captures the current generation (`:93`), then reads every page through
    [PagedReadAll](group-15-common-ui-framework.md#pagedreadall)`.ReadAllAsync` until the reported
    total (`:95-111`), because the GET-all endpoint ignores `pageSize` and stops silently at the API's
    maximum page size (`:95-96`). Each page is one `HttpResultExecutor.ExecuteAsync` call that GETs
    `PagedReadAll.LookupPageUrl("events", pageNumber)` through
    [IdempotentReadRetry](group-15-common-ui-framework.md#idempotentreadretry)`.GetAsync` (`:102-105`)
    and reads it through [ProblemDetailsResultReader](group-08-auth.md#problemdetailsresultreader)
    (`:107-108`), with `CancellationToken.None` throughout. The combined list is mapped through
    `BuildLookup` (`:112`), and the TTL is stamped from `timeProvider.GetUtcNow()` only when the result
    is a success, the payload is in hand and the generation is unchanged, so the TTL measures the age of
    the data rather than the age of the attempt (`:114-120`).
  - `BuildLookup(events)` (`:125-135`): takes the accumulated `List<EventDTO>` and projects each DTO
    into an [EventInfo](#eventinfo) carrying all seven members including `SponsorshipPacketUrl`
    (`:131`), keyed by `evt.Id`.
- **Why it's built this way**: the projection is the boundary between the transport contract and the
  UI's own model, so a change to [EventDTO](group-17-conference-domain.md#eventdto) that does not affect
  these seven fields never reaches the pages (`[Rubric §15, Best Practices & Code Quality]`). The remarks also record
  a deliberate *non*-consolidation: the sibling read paths
  ([LiveEventService](group-22-engagement-module.md#liveeventservice), `ADCHome`, and the Conference
  service's [SelfHttpOutputCacheWarmupTask](group-20-conference-api-grpc.md#selfhttpoutputcachewarmuptask))
  keep their own URLs and their own caching because they ask narrower questions of the same controller,
  and collapsing them onto this URL family would trade one saved round trip for a wider payload on every
  one of them (`EventLookupService.cs:26-31`).
- **Where it's used**: registered scoped against [IEventLookupService](#ieventlookupservice)
  (`DependencyInjection.cs:67`). It is injected across the Conference UI, including
  [EventFilteredListPageBase<TDto>](#eventfilteredlistpagebasetdto)
  (`Pages/Common/EventFilteredListPageBase.cs:27`, which is what puts it behind every event-filtered
  grid), [SessionDetail](#sessiondetail) (`:29`), [SessionCreate](#sessioncreate) (`:23`),
  [RoomDetail](#roomdetail) (`:21`), [RoomCreate](#roomcreate) (`:16`),
  [ActivityDetail](#activitydetail) (`:25`), [ActivityCreate](#activitycreate) (`:23`),
  [SponsorDetail](#sponsordetail) (`:24`), [SponsorCreate](#sponsorcreate) (`:22`),
  [PartnerDetail](#partnerdetail) (`:24`), [PartnerCreate](#partnercreate) (`:22`),
  [SpeakerDashboard](#speakerdashboard) (`:26`), [SessionSelectionDashboard](#sessionselectiondashboard)
  (`:19`), [OrganizerEventFeedback](#organizereventfeedback) (`:22`),
  [PublicEventList](#publiceventlist) (`:35`), [PublicActivityList](#publicactivitylist) (`:29`),
  [PublicSponsorList](#publicsponsorlist) (`:28`), and [SessionLookups](#sessionlookups)
  (`Pages/Sessions/SessionLookups.cs:33`). It also crosses a module boundary into Engagement's
  [EventFeedback](group-22-engagement-module.md#eventfeedback) page
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/Feedback/EventFeedback.razor.cs:21`).
  Pages that need a default event filter feed its `Values` to
  [CurrentEventSelector](group-17-conference-domain.md#currenteventselector) along with the
  `StartDate` / `EndDate` / `TimeZone` accessors.
- **Caveats / not-in-source**: the read has no fixed row ceiling, since `PagedReadAll` keeps requesting
  pages until the reported total (`EventLookupService.cs:95-111`); the page size it uses is
  `PagedReadAll`'s concern, not visible in this class. The cache is per scope, so a Blazor
  Server circuit and a WebAssembly app instance each hold their own copy. `Invalidate()` only drops
  the copy in the scope that called it: an event edited from another circuit or device is not
  reflected here until the five minutes elapse, and a write through this scope's `EventService`
  clears it immediately.

### IEventUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/IEventUIService.cs:11` · Level 4 · interface

- **What it is**: the UI-service contract for the `events` resource. Unlike the plain CRUD markers, it
  *extends* the generic surface with four event-specific operations: publish, unpublish, a Sessionize
  refresh, and the composed refresh gesture (`IEventUIService.cs:11-32`).
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  bound to [EventDTO](group-17-conference-domain.md#eventdto),
  [RefreshFromSessionizeResultDTO](group-17-conference-domain.md#refreshfromsessionizeresultdto) (the
  import summary), [SessionizeRefreshOutcome](#sessionizerefreshoutcome) (the composed payload), and
  [Result](group-01-result-error-handling.md#result) (`IEventUIService.cs:1-3`). BCL `Task`,
  `CancellationToken`, `byte[]`.
- **Concept introduced, extending the generic UI service with resource-specific verbs.**
  `[Rubric §9, API & Contract Design]` assesses whether non-CRUD state transitions get first-class,
  intention-revealing operations instead of being forced through a generic update. Publish and unpublish
  are lifecycle transitions on an event and refresh triggers an external Sessionize sync, none of which
  is a CRUD `Update`, so they earn their own methods mapped to dedicated WebAPI endpoints (the doc
  comment, `IEventUIService.cs:7-10`, says exactly this). The second concept is in the signatures: both
  transitions take a **required `byte[] rowVersion`** (`IEventUIService.cs:13,15`), the
  optimistic-concurrency token the client echoes back from the
  [EventDTO](group-17-conference-domain.md#eventdto) it acted on. The implementation turns it into an
  `If-Match` header via [ConcurrencyETag](group-08-auth.md#concurrencyetag)`.Format`
  (`Services/EventService.cs:29,41`), so a publish decided against a stale view comes back as a conflict
  rather than applying silently. That makes this contract a `[Rubric §8, Data Architecture]` touch point
  as well: concurrency control reaches all the way up into the UI service signature instead of stopping
  at the database. The rationale is
  [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html), which describes the
  `ETag` on the read and the conditional `If-Match` on the write as one exchange.
- **Walkthrough**: four declared members, all returning
  [Result](group-01-result-error-handling.md#result) values.
  - `PublishAsync(EventIdentifierType id, byte[] rowVersion, CancellationToken)`
    (`IEventUIService.cs:13`), returns `Task<Result>`: success is "the transition applied", with no
    payload.
  - `UnpublishAsync(EventIdentifierType id, byte[] rowVersion, CancellationToken)`
    (`IEventUIService.cs:15`), the mirror transition, same shape.
  - `RefreshFromSessionizeAsync(EventIdentifierType id, CancellationToken)` (`IEventUIService.cs:17`),
    returns `Task<Result<RefreshFromSessionizeResultDTO>>`. It takes no `rowVersion`: a Sessionize pull
    is not a lifecycle transition on the event row.
  - `RefreshFromSessionizeWithCodeAsync(EventDTO current, string? sessionizeCode, CancellationToken)`
    (`IEventUIService.cs:29-32`), returns `Task<Result<SessionizeRefreshOutcome>>`. The doc comment is
    the interesting part (`IEventUIService.cs:19-28`): this member runs the *whole organizer refresh
    gesture*, persisting the Sessionize code when the organizer changed it, calling
    `RefreshFromSessionizeAsync`, then reloading the event so the caller renders the server's new state.
    The three steps share one failure, so the page reports "refresh failed" once instead of repeating
    the branch per call. The `current` parameter is documented as carrying the row version the update is
    conditional on.
- **Why it's built this way**: the extra verbs live on the *interface* so the concrete
  [EventService](#eventservice) is the only place that knows the endpoint URLs, and pages stay
  transport-agnostic. Putting the three-step gesture on the contract (rather than orchestrating it in
  the page) is the same move [ISpeakerDetailLookupService](#ispeakerdetaillookupservice) makes for
  reads: one call, one failure branch, one success value.
- **Where it's used**: implemented by [EventService](#eventservice); injected into
  [EventList](#eventlist) (`Pages/Event/EventList.razor.cs:21`), [EventDetail](#eventdetail)
  (`Pages/Event/EventDetail.razor.cs:23`, which is the only caller of
  `RefreshFromSessionizeWithCodeAsync`, at `:247`), [EventCreate](#eventcreate)
  (`Pages/Event/EventCreate.razor.cs:17`), [SessionList](#sessionlist)
  (`Pages/Session/SessionList.razor.cs:25`), [PublicEventList](#publiceventlist) (`:35`),
  [PublicEventDetail](#publiceventdetail) (`:20`), [PublicSessionList](#publicsessionlist) (`:32`) and
  [PublicSpeakerDetail](#publicspeakerdetail) (`:24`).

### SessionAssetService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/SessionAssets/SessionAssetService.cs:25` · Level 4 · class (sealed)

- **What it is**: the implementation behind [ISessionAssetUIService](#isessionassetuiservice): list,
  add a link, upload a file, conditionally update, and delete, all against the `SessionAssets`
  endpoint (`SessionAssetService.cs:25-215`).
- **Depends on**: [ISessionAssetUIService](#isessionassetuiservice) (implemented interface);
  [AuthenticatedServiceBase](group-15-common-ui-framework.md#authenticatedservicebase) for the
  authenticated client; [HttpResultExecutor](group-15-common-ui-framework.md#httpresultexecutor) and
  [ProblemDetailsResultReader](group-08-auth.md#problemdetailsresultreader) for the request/response
  plumbing; [ConcurrencyETag](group-08-auth.md#concurrencyetag) for the `If-Match` header;
  [SessionAssetLinkRequest](#sessionassetlinkrequest),
  [SessionAssetUpdateRequest](#sessionassetupdaterequest),
  [SessionAssetDTO](group-17-conference-domain.md#sessionassetdto); BCL `IHttpClientFactory`,
  `IBrowserFile`, `MultipartFormDataContent`, `CultureInfo.InvariantCulture`.
- **Concept**: the upload path is the teaching point. `UploadFileAsync` carries no retry policy at all
  (`SessionAssetService.cs:95-142`), unlike every other method here, which runs its request through the
  shared `RetryPolicy`. The doc comment explains why: a picked file's stream is single-shot, neither a
  browser file input nor a native picker rewinds it, so a retried attempt would post an exhausted body.
  The `Idempotency-Key` header covers the case the retry existed for instead, because a repeated key
  replays the stored server response rather than re-uploading tens of megabytes over venue wifi
  (`:86-91`). `[Rubric §29, Resilience & Business Continuity]` assesses whether a retry strategy
  actually fits the operation it wraps; here the right answer is to not retry the transport call and to
  rely on idempotency at the server instead. `[Rubric §24, Forms/Validation/UX Safety]`: the 50 MB cap
  is declared once, in `SessionAssetLimits.MaxFileBytes`, and stated to `OpenReadStream` so Blazor's own
  512 KB default cannot silently truncate a real slide deck (`:110-112`); the suppressed
  Sonar rule S5693 on `UploadFileAsync` (`:92-95`) documents that the length IS limited, just not by
  the pattern the rule looks for.
- **Walkthrough**
  - `Endpoint = "SessionAssets"` (`:29`).
  - `GetBySessionAsync(sessionId, bypassCache, ct)` (`:32-57`): GETs `SessionAssets?sessionId={id}`
    through `HttpResultExecutor.ExecuteAsync`, using the plain authenticated client (no idempotency
    key, no `If-Match`, since it is a read), and reads the array through
    [ProblemDetailsResultReader](group-08-auth.md#problemdetailsresultreader) (`:43-54`). When
    `bypassCache` is `true` the URL gains a `&_={Guid.NewGuid():N}` parameter (`:39-41`), so the
    owner's read is a guaranteed miss against the shared output cache, the same pattern the speaker
    dashboard uses (`:37-38`); the public download list keeps the cached read.
  - `AddLinkAsync(request, ct)` (`:64-83`): POSTs the [SessionAssetLinkRequest](#sessionassetlinkrequest)
    to `SessionAssets/link` through a client built with a fresh `Idempotency-Key` and no `If-Match`
    (`:73`), so a retried add cannot publish the same link twice.
  - `UploadFileAsync(sessionId, title, file, sortOrder, ct)` (`:96-143`): opens the file's stream capped
    at `SessionAssetLimits.MaxFileBytes` (`:112`); builds a `MultipartFormDataContent` with parts named
    `file`, `sessionId`, `title`, `sortOrder` (`:130-133`), matching the controller's `IFormFile`
    parameter and its three `[FromForm]` arguments exactly, since a renamed part fails binding; posts
    directly with `httpClient.PostAsync` rather than through `RetryPolicy` (`:135-136`), for the
    single-shot-stream reason above.
  - `UpdateAsync(id, rowVersion, request, ct)` (`:146-171`): builds the `If-Match` header only when
    `rowVersion` is non-empty (`:156`), so an empty token sends no header and the server answers 428
    rather than the write overwriting another editor's change; PUTs to `SessionAssets/{id}`.
  - `DeleteAsync(id, ct)` (`:174-191`): DELETEs `SessionAssets/{id}` through the plain authenticated
    client.
  - `CreateRequestClientAsync(idempotencyKey, ifMatch)` (`:200-215`): the shared client builder for a
    write. Both headers are set once, as default request headers on a client built once per logical
    operation, so every `RetryPolicy` attempt for that call states the same idempotency key and the
    same precondition: a duplicate arrival dedups at the server, and a write that lost the concurrency
    race keeps failing the same precondition instead of eventually succeeding against a version the
    caller never saw.
- **Why it's built this way**: the interface exists because a session asset is not one CRUD resource,
  it is two creation paths (a cheap link POST and an expensive multipart upload) plus a conditional
  update, and each earns a method shaped for what it actually sends over the wire rather than a single
  generic `Create`/`Update` pair.
- **Where it's used**: registered against [ISessionAssetUIService](#isessionassetuiservice) in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:52`, and injected
  into [SessionAssetsPanel](#sessionassetspanel) (`SessionAssetsPanel.razor.cs:33`, the one caller
  passing `bypassCache: true`, at line 82) and [SessionAssetsDownloadList](#sessionassetsdownloadlist)
  (`SessionAssetsDownloadList.razor.cs:20`)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/SessionAssets/`).

### EventService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/EventService.cs:33` · Level 5 · class (sealed)

- **What it is**: the concrete HTTP service for the `events` resource. Unlike its plain-CRUD siblings it
  is **not** body-less: on top of the inherited CRUD it adds the four event-specific operations that map
  to dedicated WebAPI endpoints, publish, unpublish, Sessionize refresh, and the composed
  refresh-with-code gesture (`EventService.cs:33-148`). It also overrides the inherited
  `AddAsync`, `UpdateAsync` and `DeleteAsync` (`:42-57`) so that every successful write drops the
  scope's memoized event lookup (see the cache-invalidation concept below). It implements
  [`IEventUIService`](#ieventuiservice), which itself extends the generic
  `IEntityService<EventDTO, EventIdentifierType>`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/IEventUIService.cs:11`).
- **Depends on**:
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  for the CRUD surface, the `Endpoint` property (`EntityServiceBase.cs:42`) and the protected
  `SendRequestAsync` dispatch it inherits from `AuthenticatedServiceBase` (`AuthenticatedServiceBase.cs:171,201`);
  [`ConcurrencyETag`](group-08-auth.md#concurrencyetag) to render the row version as a weak entity tag
  (`EventService.cs:70,83`);
  [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase) for the
  inherited `NewIdempotencyKey()`, a fresh compact GUID per call (`AuthenticatedServiceBase.cs:65`),
  used at `EventService.cs:69,82`; [`EventDTO`](group-17-conference-domain.md#eventdto),
  [`RefreshFromSessionizeResultDTO`](group-17-conference-domain.md#refreshfromsessionizeresultdto) and
  [`SessionizeRefreshOutcome`](#sessionizerefreshoutcome);
  [`Result`](group-01-result-error-handling.md#result);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`IEventLookupService`](#ieventlookupservice) and
  [`ISpeakerLookupService`](#ispeakerlookupservice), the two memoized lookups it invalidates
  (primary constructor, `EventService.cs:33-37`); BCL `CultureInfo.InvariantCulture`.
- **Concept introduced, write-through invalidation of the scope memo.** The organizers who write
  bypass the server's output cache, so the client-side memo in
  [`EventLookupService`](#eventlookupservice) would be the only staleness they could see. Every
  successful write therefore calls `eventLookup.Invalidate()` through the private generic helper
  `InvalidateEventsOnSuccess<TResult>(TResult result) where TResult : Result` (`:138-147`), which
  passes the result through untouched and invalidates only when `result.IsSuccess`. It wraps the
  overridden `AddAsync`, `UpdateAsync` and `DeleteAsync` (`:42-57`) and the publish and unpublish
  transitions (`:63,76`). Sessionize refresh is the one call that invalidates two memos: on success it
  drops both the event lookup and the speaker lookup (`:96-101`), because the import rewrites the event
  and its speakers. A failed call invalidates nothing, so a refused write leaves the cache valid.
  `[Rubric §19, State Management]` (assesses whether client state is dropped when the server state it
  mirrors changes).
- **Concept introduced, the conditional state-transition call.** Publish and unpublish are not CRUD:
  they are named transitions the server owns, so they POST to `{Endpoint}/{id}/publish` and
  `{Endpoint}/{id}/unpublish` with **no body at all** (`EventService.cs:64-67,77-80`). What they do carry
  is an `If-Match` header holding the event's current row version, rendered by
  [`ConcurrencyETag`](group-08-auth.md#concurrencyetag)`.Format` as a weak tag such as `W/"AAAAAAAAB9E="`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Http/ConcurrencyETag.cs:41-45`). The tag is weak on
  purpose: a strong tag would promise byte-for-byte equality of the representation, while all this token
  answers is "is this still the same version of the resource", which is exactly what `If-Match` asks
  (`ConcurrencyETag.cs:11-18`). So a publish issued against a stale copy of the event is refused by the
  server rather than silently overwriting a concurrent edit
  ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)).
  `[Rubric §9, API & Contract Design]` (assesses whether state changes are modeled as intent-named
  resources rather than as generic updates) and `[Rubric §8, Data Architecture]` (assesses how
  concurrent writers are arbitrated; here by a version token on the wire, not by a last-writer-wins
  update).
- **Concept introduced, a keyed transition versus an unkeyed import.** Publish and unpublish are POSTs
  to endpoints marked [`[Idempotent]`](group-12-api-hosting-mapping.md#idempotentattribute)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/EventLifecycleController.cs:57-58,87-88`),
  so each call also sends an `Idempotency-Key` minted by `NewIdempotencyKey()` (`EventService.cs:69,82`).
  The argument is evaluated once, before the retry pipeline runs, so every retry of that one call
  carries the same key: without a key the retry policy never resends a POST, and with it a retry after a
  lost response replays the stored answer instead of running the transition twice
  (`EventService.cs:20-25`). The Sessionize refresh deliberately sends **no** key
  (`EventService.cs:89-94`), even though its endpoint is also `[Idempotent]`
  (`EventLifecycleController.cs:123-124`), so one click is exactly one POST. The reason is in the class
  remarks (`EventService.cs:26-31`): the server never stores a failed answer for replay and stamps its
  refresh throttle before calling Sessionize, so a keyed retry after a 502 would run the handler again,
  hit that throttle and replace the real failure with "throttled". An organizer retries a failed refresh
  by clicking again.
- **Concept introduced, composing a multi-call gesture behind one Result.**
  `RefreshFromSessionizeWithCodeAsync` is the second idea worth teaching here. The organizer's "refresh
  from Sessionize" button is really three server calls: persist an edited Sessionize code, run the
  import, reload the event. Doing that in the page would mean three failure branches printing the same
  message. Instead the service runs the sequence and returns **one**
  [`Result`](group-01-result-error-handling.md#result) carrying a
  [`SessionizeRefreshOutcome`](#sessionizerefreshoutcome), so the page reads one value and reports one
  failure (`EventService.cs:106-136`, contract documented at `IEventUIService.cs:19-28`).
  `[Rubric §18, UI Architecture]` (assesses whether orchestration lives in a service rather than in
  component code) and `[Rubric §24, Forms/Validation/UX Safety]` (one failure branch means one message,
  and no half-reported gesture).
- **Walkthrough**
  - `AddAsync(entity, ct)`, `UpdateAsync(entity, ct)`, `DeleteAsync(id, ct)` (`EventService.cs:42-57`):
    `override`s of the base CRUD, each `InvalidateEventsOnSuccess(await base.XAsync(...))`.
  - `PublishAsync(id, rowVersion, ct)` (`EventService.cs:59-70`): a body-less POST to
    `{Endpoint}/{id}/publish` built with `string.Create(CultureInfo.InvariantCulture, ...)` (`:65`),
    dispatched through the base's valueless `SendRequestAsync` with
    `idempotencyKey: NewIdempotencyKey()` (`:69`) and `ifMatch: ConcurrencyETag.Format(rowVersion)`
    (`:70`), the whole call wrapped in `InvalidateEventsOnSuccess` (`:63`). The base attaches both
    headers in `CreateRequestClientAsync` (`AuthenticatedServiceBase.cs:236-254`) and turns the response into a
    [`Result`](group-01-result-error-handling.md#result).
  - `UnpublishAsync(id, rowVersion, ct)` (`EventService.cs:72-83`): the exact mirror against
    `{Endpoint}/{id}/unpublish` (`:78`), same idempotency key and conditional header (`:82-83`), same
    invalidation (`:76`).
  - `RefreshFromSessionizeAsync(id, ct)` (`EventService.cs:85-104`): POSTs `{Endpoint}/{id}/refresh`
    (`:89-94`) through the value-returning `SendRequestAsync<T>` and yields the import summary as a
    `Result<`[`RefreshFromSessionizeResultDTO`](group-17-conference-domain.md#refreshfromsessionizeresultdto)`>`.
    No `If-Match` here: an import is not a conditional edit of the caller's copy. No `Idempotency-Key`
    either, so the call is never retried behind the organizer's back (see the concept above). On
    success it invalidates both the event and the speaker lookup (`:96-101`).
  - `RefreshFromSessionizeWithCodeAsync(current, sessionizeCode, ct)` (`EventService.cs:106-136`): guards a
    null event (`:111`); compares the edited code against the stored one with `StringComparison.Ordinal`
    and, only when they differ, persists it first through the overridden `UpdateAsync` on a `with`-copy
    of the DTO, because the import reads the code off the **stored** event (`:113-116`); short-circuits on
    a failed persist (`:117-120`); runs the import and short-circuits again on failure using
    `TryGetValue` (`:123-127`); then reloads the event through the inherited `GetByIdAsync(id, true, ct)`
    (`:131`), because the import rewrites the event's child data and its refresh stamp, so the caller's
    copy is stale the moment it succeeds (`:129-130`); and finally pairs the summary with the reloaded
    event into a [`SessionizeRefreshOutcome`](#sessionizerefreshoutcome) (`:133-135`). Every branch returns
    the underlying call's own `Errors`, so nothing is re-worded on the way out. Because the persist goes
    through the overridden `UpdateAsync`, the code-change path invalidates the event lookup before the
    import runs.
  - `InvalidateEventsOnSuccess<TResult>(result)` (`EventService.cs:138-147`): the private helper.
- **Why it's built this way**: publish, unpublish and refresh are server-owned transitions with their own
  endpoints and their own authorization, so they are additive methods on the event's interface rather
  than flags smuggled through a PUT. The composed method exists because the reload after an import is not
  optional: returning a bare summary would leave the page holding an event whose row version no longer
  matches, and the next conditional write would fail.
- **Where it's used**: registered by the `AddUIModule<ConferenceUIModule>()` entity-service scan
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:31`), since
  [`IEventUIService`](#ieventuiservice) derives from `IEntityService<,>`. It is injected as
  [`IEventUIService`](#ieventuiservice) into [`EventList`](#eventlist) (`Pages/Events/EventList.razor.cs:21`),
  [`EventDetail`](#eventdetail) (`Pages/Events/EventDetail.razor.cs:28`), [`EventCreate`](#eventcreate)
  (`Pages/Events/EventCreate.razor.cs:15`), [`ADCHome`](#adchome) (`Pages/Home/ADCHome.razor.cs:47`),
  [`PublicEventList`](#publiceventlist) (`Pages/Public/Events/PublicEventList.razor.cs:33`),
  [`PublicEventDetail`](#publiceventdetail) (`Pages/Public/Events/PublicEventDetail.razor.cs:21`),
  [`PublicSpeakerDetail`](#publicspeakerdetail) (`Pages/Public/Speakers/PublicSpeakerDetail.razor.cs:25`),
  [`SessionList`](#sessionlist) (`Pages/Sessions/SessionList.razor.cs:27`) and
  [`PublicSessionList`](#publicsessionlist) (`Pages/Public/Sessions/PublicSessionList.razor.cs:30`). The
  transition methods are called from [`EventDetail`](#eventdetail): publish and unpublish at
  `Pages/Events/EventDetail.razor.cs:253-254`, and the composed refresh at `:333`.

### PublicSessionScheduleService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Public` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Public/PublicSessionScheduleService.cs:19` · Level 5 · class (sealed)

- **What it is**: the offline-first page fetch behind the public session schedule. It runs the live paged
  session query and keeps the last successful **first** page in the device-local cache, so a dead venue
  network still shows a programme (`PublicSessionScheduleService.cs:19-193`). It implements
  [`IPublicSessionScheduleService`](#ipublicsessionscheduleservice).
- **Depends on**: [`ISessionUIService`](#isessionuiservice) as the live query (constructor,
  `PublicSessionScheduleService.cs:20`), so it composes over
  [`SessionService`](#sessionservice) rather than issuing HTTP itself;
  [`ILocalCacheStore`](group-26-device-capability-layer.md#ilocalcachestore) and
  [`IConnectivityStatusService`](group-26-device-capability-layer.md#iconnectivitystatusservice)
  (`:21-22`); [`OfflineFirstPageSnapshot<TItem>`](group-15-common-ui-framework.md#offlinefirstpagesnapshottitem)
  as the snapshot mechanism (`:42`); [`SessionSchedulePageRequest`](#sessionschedulepagerequest) as
  its request record; [`SessionDTO`](group-17-conference-domain.md#sessiondto);
  [`Result`](group-01-result-error-handling.md#result).
- **Concept introduced, offline-first as a composition, not a mode.** The service is a **decorator over
  a query**, not a second data path: the live call always runs first, and the snapshot is consulted only
  when that call did not produce a page. The framework piece it composes,
  [`OfflineFirstPageSnapshot<TItem>`](group-15-common-ui-framework.md#offlinefirstpagesnapshottitem),
  narrows the fallback deliberately: `CanServe` is true only when the device reports itself offline, the
  store is available, and the requested page is page 1
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/OfflineFirstPageSnapshot.cs:44`), and
  `RememberAsync` records only page 1 (`:41-45`). That is what keeps the live path unaffected: there is
  no scenario in which a stale snapshot outranks a live answer.
  [`ILocalCacheStore`](group-26-device-capability-layer.md#ilocalcachestore) persists on the MAUI and
  WebAssembly heads and reports itself unavailable on Blazor Server, where SSR always has the live API
  (`OfflineFirstPageSnapshot.cs:11-12`), so the same code is a no-op on the server head rather than a
  branch. This is the device-capability abstraction of
  [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) applied to a list
  surface. `[Rubric §29, Resilience & Business Continuity]` (assesses whether the app degrades usefully
  when a dependency is gone; a venue with no signal still renders yesterday's first page) and
  `[Rubric §19, State Management]` (the banner callback keeps the user aware of *which* data they are
  looking at).
- **Concept introduced, only the programme is remembered, and only the programme is answered from.**
  Page 1 alone is not a sufficient condition for the write-back or the read. The private
  `IsProgrammePage` check (`PublicSessionScheduleService.cs:145-146`) admits a page only when it is not
  "My Schedule" and carries no filter key other than the event scope (`EventId`, the key
  [`PublicSessionList`](#publicsessionlist) writes). Any other key, such as a title search, a room or a
  grid column filter, marks a narrowed view that must never overwrite the cached programme, nor be
  answered from it, while a different sort on page 1 still counts as the programme (doc comment,
  `:138-145`). The check gates every snapshot read as well as the write: without the read gate, a
  failed "My Schedule" fetch would be answered with the whole programme as its own result
  (comment at `:77-80`). `[Rubric §19, State Management]`.
- **Concept introduced, the snapshot is scoped per page shape and per event.** The programme snapshot is
  no longer one fixed slot. `SnapshotFor(request)` (`PublicSessionScheduleService.cs:41`) builds an
  [`OfflineFirstPageSnapshot<SessionDTO>`](group-15-common-ui-framework.md#offlinefirstpagesnapshottitem)
  per call under the key `ScheduleCacheKey + ".s" + PageSize` (invariant culture), so a page of another
  size never stands in for this one (L214, doc comment `:35-41`). The event scope is deliberately not in
  the key: a public reader whose events lookup failed offline sends no event scope at all and must still
  get the cached programme (A-09). It is checked on read instead by the private static
  `MatchesEventScope` (`:53-55`): a request with no `EventId` filter takes the snapshot as is, while one
  with an `EventId` filter is answered only if every cached session's `EventId` equals the filter value
  (ordinal compare), so a privileged reader who browsed another event online never gets that event's
  sessions offline (doc comment `:45-52`). `[Rubric §19, State Management]`.
- **Concept introduced, scoping "My Schedule" server-side.** The private `QueryAsync` shows the third
  idea. When the "My Schedule" view is active, the request carries the attendee's bookmarked session ids,
  and the service copies the grid's filter dictionary and adds an `Id IN (...)` filter built from those
  ids (`PublicSessionScheduleService.cs:159-164`), then lets the server page the result
  (`:167-170`). The doc comment records what this replaced and why it matters:
  pulling a 500-row page and filtering in memory also reported a wrong total past 500 rows
  (`:149-152`). `[Rubric §12, Performance & Scalability]`.
- **Walkthrough**
  - `ScheduleCacheKey = "conference.publicSessions.page1"` (`PublicSessionScheduleService.cs:29`): the
    device-local cache key prefix, unique to this surface. The comment states the consequence of changing
    it (`:25-29`): every already-cached schedule is orphaned; `SnapshotFor` appends the page-size suffix.
    The uniqueness requirement is the framework's, since a shared key would let one list serve another
    list's rows (`OfflineFirstPageSnapshot.cs:18-22`).
  - `SnapshotFor(request)` (`PublicSessionScheduleService.cs:41`): a private method (it replaces the old
    single `_snapshot` field) that returns a fresh
    [`OfflineFirstPageSnapshot<SessionDTO>`](group-15-common-ui-framework.md#offlinefirstpagesnapshottitem)
    from the store, the connectivity probe and the page-size-scoped key. The snapshot object is cheap to
    rebuild because the persisted state lives in the store, not in the object.
  - `MatchesEventScope(request, cached)` (`PublicSessionScheduleService.cs:52-54`): the read-time event
    check described above.
  - `FetchPageAsync(request, onCacheStateChanged, ct)` (`PublicSessionScheduleService.cs:57-96`), the
    first public method, and it has three exits.
    1. **Live success**: `QueryAsync` returns a page (`:65`), the snapshot records it only when
       `IsProgrammePage(request)` holds (`:68-71`), through `RememberSnapshotAsync(SnapshotFor(request), ...)`
       (`:70`) rather than on the grid's own token, the page's cached-data banner is switched off through
       the `onCacheStateChanged(false)` callback (`:73`), and the live result is returned (`:74`).
    2. **Live failure with a snapshot**: a transport fault arrives as a failed
       [`Result`](group-01-result-error-handling.md#result), not an exception, so the fallback is tried
       on the same terms (`:77-80`), but only when `IsProgrammePage(request)` holds (`:81-83`), so a My
       Schedule or narrowed request is never answered with the programme snapshot; when the snapshot
       answers, the cached page is returned as a success (`:84`); with nothing cached the original
       failure travels on to the grid's own handling.
    3. **Thrown fault with a snapshot**: the
       `catch (Exception) when (IsProgrammePage(request) && SnapshotFor(request).CanServe(request.Page))`
       filter (`:86`) still guards the paths that can throw rather than fail, the local cache store itself
       and a cancelled fetch (`:88`). If the snapshot has nothing, the exception is rethrown (`:90-93`) so
       cancellation and genuine faults are not swallowed.
  - `TryReadOfflineSnapshotAsync(request, onCacheStateChanged, ct)` (`PublicSessionScheduleService.cs:99-109`):
    the second public method. It reads the snapshot without a live fetch, for a page that cannot run
    its query at all (its event scope or bookmarks could not be read). It answers only on the
    fallback's terms: `IsProgrammePage(request) && SnapshotFor(request).CanServe(request.Page)` (`:107`),
    else a completed task holding `null` (`:109`). It guards a null request with
    `ArgumentNullException.ThrowIfNull` (`:105`).
  - `RememberSnapshotAsync(snapshot, fetched, page)` (`PublicSessionScheduleService.cs:120-135`): now a
    `private static` method taking the request's snapshot as its first argument. It writes under its own
    `CancellationTokenSource` bounded by `SnapshotWriteTimeout`, a five-second
    `static readonly TimeSpan` (`:33`), not the grid's token (`:127`). A superseding reload (or the
    pre-render timeout) that cancels the grid's token after the 200 arrived therefore cannot turn that
    success into an empty page; an `OperationCanceledException` is swallowed because the snapshot is
    best-effort (`:131-135`, doc comment `:112-120`).
  - `IsProgrammePage(request)` (`PublicSessionScheduleService.cs:145-146`): a `private static` predicate,
    `request.MyScheduleSessionIds is null && request.Filters.Keys.All(key => key == "EventId")`, the
    gate for every snapshot write and read described above.
  - `QueryAsync(request, ct)` (`PublicSessionScheduleService.cs:155-170`): builds the effective filters
    described above and calls
    [`ISessionUIService`](#isessionuiservice)`.GetPagedAsync` with `includeChildren: true`, since the
    public schedule renders each session's child data (`:167-170`).
  - `ReadSnapshotAsync(request, onCacheStateChanged, ct)` (`PublicSessionScheduleService.cs:178-192`): reads
    the request's snapshot via `SnapshotFor(request).TryReadAsync` (`:184`) and returns `null` when nothing
    is cached or `MatchesEventScope` rejects it (`:185-188`); only when a snapshot actually answers does it
    raise the "showing cached data" banner and return the page (`:190-191`).
- **Why it's built this way**: the offline behavior is a property of *this list surface*, so it lives in
  a service the page injects rather than in the page or in the generic session service. Both the live
  service and the snapshot stay independently testable, and no other consumer of
  [`ISessionUIService`](#isessionuiservice) inherits the caching.
- **Where it's used**: registered explicitly as
  [`IPublicSessionScheduleService`](#ipublicsessionscheduleservice) at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:63`, under the
  comment naming ADR-042 Wave 3 (`:62`), and injected into
  [`PublicSessionList`](#publicsessionlist) (`Pages/Public/Sessions/PublicSessionList.razor.cs:33`),
  whose grid data delegate calls `FetchPageAsync` at `:321`.
- **Caveats / not-in-source**: the snapshot is best-effort. Nothing here expires it, so on a device that
  has been offline for a long time the cached first page can be arbitrarily old; the only signal to the
  user is the banner the `onCacheStateChanged` callback raises. What the store does on a write failure
  is the store's concern, not visible in this class.

### SpeakerInfo

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/ISpeakerLookupService.cs:9` · Level 0 · record

- **What it is**: the speaker-side lookup projection, three fields wide: `Id`, `FullName`, and a
  nullable `ProfilePicture` (`ISpeakerLookupService.cs:9-12`). It is what pages index when they hold a
  speaker id and must render a name or an avatar.
- **Depends on**: no first-party types. `SpeakerIdentifierType` is `System.Guid` in this module
  (`MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:24`), unlike the other Conference aliases,
  which are `int`, because speakers carry Sessionize-assigned GUIDs (BR-61, noted at
  `MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:4`).
- **Concept**: the UI lookup projection introduced by [CategoryItemInfo](#categoryiteminfo); see there
  for the mechanism and the reason a page pre-loads a dictionary. `[Rubric §18, UI Architecture]`.
  `ProfilePicture` is nullable because not every speaker has an image, so the render path must have a
  fallback branch.
- **Walkthrough**: a positional record with three members and no body (`ISpeakerLookupService.cs:9-12`);
  it is filled member for member from the speaker DTO in
  [SpeakerLookupService](#speakerlookupservice)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/SpeakerLookupService.cs:125-126`).
- **Where it's used**: returned as the dictionary value of
  [ISpeakerLookupService.GetAllAsync](#ispeakerlookupservice)
  (`ISpeakerLookupService.cs:19-20`), which the session and speaker surfaces inject to enrich speaker
  ids.
- **Caveats / not-in-source**: the name is reused. A separate, unrelated `SpeakerInfo` record exists in
  the Conference application layer for AI session scoring, documented as
  [SpeakerInfo](group-18-conference-application.md#speakerinfo). They share only a name; the
  namespaces keep them apart.

### SpeakerDetailLookups

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/ISpeakerDetailLookupService.cs:14` · Level 1 · record

- **What it is**: the three display lookups the speaker detail page needs before it can render a
  speaker, gathered into one record: the category items assigned to the speaker, the titles of the
  categories those items belong to, and the text of the questions the speaker answered
  (`ISpeakerDetailLookupService.cs:14-17`).
- **Depends on**: [CategoryItemInfo](#categoryiteminfo) as the value type of its first dictionary, plus
  the `CategoryItemIdentifierType`, `ConferenceCategoryIdentifierType`, and `QuestionIdentifierType`
  aliases. BCL `IReadOnlyDictionary`.
- **Concept introduced, the composite lookup bundle.** `[Rubric §19, State Management]` (assesses how
  many independent pieces of loaded state a component has to track and invalidate). The interface's
  doc comment states the problem it removes: the page used to issue the three loads itself and carry
  three nullable caches with a failure branch each, so this gathers them into one call answering with
  one `Result<T>`, leaving the page a single point of failure to report and a single cache to check
  (`ISpeakerDetailLookupService.cs:19-24`). `[Rubric §1, SOLID]`: the bundle is what makes the
  single-method composite interface possible at all, since a method can only return one value.
- **Walkthrough**: a positional record with three dictionary members and no body.
  - `CategoryItems` (`ISpeakerDetailLookupService.cs:15`):
    `IReadOnlyDictionary<CategoryItemIdentifierType, CategoryItemInfo>`, for the assigned-items panel.
  - `CategoryTitles` (line 15):
    `IReadOnlyDictionary<ConferenceCategoryIdentifierType, string>`, for grouping those items.
  - `QuestionTexts` (line 16): `IReadOnlyDictionary<QuestionIdentifierType, string>`, for the answers
    section.
- **Why it's built this way**: the three sources keep their own services because other pages share
  them; [SpeakerDetailLookupService](#speakerdetaillookupservice) only composes them, short-circuiting
  on the first failure (`SpeakerDetailLookupService.cs:21-38`) so the caller reports one error instead
  of branching three times. Note the composition is sequential, not parallel: each `await` completes
  before the next begins.
- **Where it's used**: [SpeakerDetail](#speakerdetail) holds exactly one nullable field of this type
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerDetail.razor.cs:75`),
  loads it once when it is still null (`SpeakerDetail.razor.cs:119-127`), and reads `QuestionTexts`
  when rendering an answer, falling back to the raw id when a question is missing
  (`SpeakerDetail.razor.cs:180`). `CategoryTitles` is handed down to
  [SpeakerCategoryItemsPanel](#speakercategoryitemspanel) as a parameter
  (`SpeakerCategoryItemsPanel.razor.cs:30`, read at `:36-37`).

### ActivityFormModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Activities/ActivityFormModel.cs:26` · Level 2 · class (abstract)

- **What it is**: the editable activity fields, declared once, for both the create page and the detail page's inline editor. It carries the DataAnnotations rules for the text fields, the four half-picked schedule values, and the computed properties that recombine them.
- **Depends on**: `System.ComponentModel.DataAnnotations` (`:1`) and [`ActivityDTO`](group-17-conference-domain.md#activitydto) (`:2`), which owns the length constants the rules quote. Its rules are executed through [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator). `VenueUrl` also carries [`AbsoluteUrlAttribute`](group-15-common-ui-framework.md#absoluteurlattribute) (`:80`).
- **Concept introduced, one form model behind two forms.** This is the shape every Conference create/edit pair in this unit now uses, and it is worth reading once here.
  1. **Rules declared once, not per control.** Each property carries its own `[Required]` / `[MaxLength]` with the length taken from the DTO constant (`:35-53`), and the pages bridge MudBlazor's per-field validation to those attributes with a single delegate built by `ModelValidation.For(...)` rather than repeating `Required="true"` and `RequiredError="..."` on every `MudTextField` (class doc, `:7-13`). Because both pages bind the same `ActivityFormFields` component to an instance of this type, a name the create page accepts is a name the detail page accepts. `[Rubric §24, Forms, Validation & UX Safety]` (assesses whether validation is expressed once and consistently) and `[Rubric §15, Best Practices & Code Quality]`: adding a field is one property here plus one control in the shared field block.
  2. **Error messages are resource keys, not sentences.** `ErrorMessage = "Error.NameMaxLength"` (`:36`) is a key that the page's localizing validator resolves at render time, which is what lets DataAnnotations participate in the localization strategy of [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html). `[Rubric §27, Internationalization]`. The `NameRequiredKey` constant (`:32`) exists so the model rule and the field's own `RequiredError` affordance quote one key instead of two copies of a literal.
  3. **The rule DataAnnotations cannot express stays out.** The start/end window is four separate properties (`:56-65`) because two `DateTime` values are picked as four controls; no attribute can state "end after start", so the model exposes the raw parts plus the derived answers and leaves the check to the page, which owns the wording of the three schedule messages (class doc, `:18-23`). `[Rubric §1, SOLID]`: the model states what it can state and does not pretend to own the rest.
- **Walkthrough**
  - Text fields (`:35-53`): `Name` (required, `ActivityDTO.NameMaxLength`), `Description`, `VenueName`, `VenueAddress`, `VenueUrl`, each capped from the DTO constant; `VenueUrl` also runs the shared `[AbsoluteUrl(ErrorMessage = "Error.AbsoluteUrl")]` rule (`:80`), rejecting a relative or scheme-less link before it is stored.
  - Schedule parts (`:56-65`): `StartDate` / `StartTime` and `EndDate` / `EndTime`, nullable so "not picked yet" is representable.
  - `SortOrder` (`:68`): the tie-break between activities starting at the same instant.
  - Derived (`:71-86`): `HasStart` and `HasEnd` report whether both halves are present; `StartsAt` and `EndsAt` collapse a date plus a `TimeSpan` into one `DateTime` and are documented as valid only once the matching `Has*` is true (`:76-79`, `:82-85`).
- **Why it's built this way**: the create form and the edit form of the same aggregate diverging is a classic and invisible defect (a field that is required on one and optional on the other). Making the shared base the only declaration site removes the possibility rather than testing for it.
- **Where it's used**: subclassed by [`ActivityCreateModel`](#activitycreatemodel) and [`ActivityEditModel`](#activityeditmodel); bound by [`ActivityCreate`](#activitycreate) (`ActivityCreate.razor.cs:78`) and [`ActivityDetail`](#activitydetail) (`ActivityDetail.razor.cs:71`) through the shared `ActivityFormFields` component.

---

### ISpeakerDetailLookupService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/ISpeakerDetailLookupService.cs:25` · Level 3 · interface

- **What it is**: a one-method composite lookup contract for the speaker detail page. One call gathers
  the three display lookups that page needs before it can render a speaker: the category items assigned
  to the speaker, the titles of the categories those items belong to, and the text of the questions the
  speaker answered (`ISpeakerDetailLookupService.cs:25-30`). The file also declares the payload record
  [SpeakerDetailLookups](#speakerdetaillookups) (`ISpeakerDetailLookupService.cs:14-17`).
- **Depends on**: [SpeakerDetailLookups](#speakerdetaillookups) (the gathered shape),
  [CategoryItemInfo](#categoryiteminfo) (carried inside it), the `CategoryItemIdentifierType` /
  `ConferenceCategoryIdentifierType` / `QuestionIdentifierType` aliases, and
  [Result](group-01-result-error-handling.md#result) from `MMCA.Common.Shared.Abstractions`
  (`ISpeakerDetailLookupService.cs:2`).
- **Concept introduced, the composite lookup that collapses a page's failure branches.** The three
  underlying lookups already exist as separate services, each shared with other pages. What this
  contract adds is *aggregation of the outcome*: the doc comment records the shape it replaced, a page
  that issued the three loads itself, carried three nullable caches, and repeated a failure branch for
  each (`ISpeakerDetailLookupService.cs:19-24`). Gathering them behind one
  `Task<Result<SpeakerDetailLookups>>` gives the page a single point of failure to report and a single
  cache field to check. `[Rubric §18, UI Architecture]` assesses whether page code-behind stays a
  rendering concern rather than an orchestration one; here the orchestration moved down into a service
  and the page keeps one `if`. `[Rubric §15, Best Practices & Code Quality]` assesses the cost of adding a fourth
  lookup later: it becomes one more member on the record plus one more step in the implementation, and
  no new branch on the page. The railway convention itself is taught at
  [Result](group-01-result-error-handling.md#result), and the UI-side branching helpers live on
  [ResultUiExtensions](group-15-common-ui-framework.md#resultuiextensions).
- **Walkthrough**: one member.
  - `GetAllAsync(CancellationToken cancellationToken = default)` (`ISpeakerDetailLookupService.cs:30`):
    returns `Task<Result<SpeakerDetailLookups>>`. The contract states the failure rule explicitly, a
    failure in any one of the three loads fails the whole call (`ISpeakerDetailLookupService.cs:27`),
    and names the token's meaning, cancelled when the calling page is disposed
    (`ISpeakerDetailLookupService.cs:28`).
- **Why it's built this way**: the three sources stay independent services because other pages consume
  them individually; only the *composition* is speaker-detail-specific, so only the composition gets a
  new type. The implementation short-circuits on the first failure, which is what makes "one error to
  report" true rather than aspirational
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/SpeakerDetailLookupService.cs:21-34`).
- **Where it's used**: implemented by [SpeakerDetailLookupService](#speakerdetaillookupservice),
  registered scoped in the Conference UI composition root under a comment that repeats the rationale
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:70-72`), and
  injected into exactly one page, [SpeakerDetail](#speakerdetail)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerDetail.razor.cs:29`).

### ISpeakerLookupService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/ISpeakerLookupService.cs:17` · Level 3 · interface

- **What it is**: the speaker display-enrichment contract. One call returns a speaker-keyed dictionary
  of [SpeakerInfo](#speakerinfo) so a grid or detail page can turn the speaker ids on a session into
  names and avatars without a request per row (`ISpeakerLookupService.cs:17-27`). The same file declares
  the [SpeakerInfo](#speakerinfo) record it emits (`ISpeakerLookupService.cs:9-12`).
- **Depends on**: [SpeakerInfo](#speakerinfo), the `SpeakerIdentifierType` alias, and
  [Result](group-01-result-error-handling.md#result) (`ISpeakerLookupService.cs:1`).
- **Concept**: the bulk-then-index lookup, the same shape as
  [ICategoryItemLookupService](#icategoryitemlookupservice) and
  [IEventLookupService](#ieventlookupservice): fetch one flat collection once, project it into a
  dictionary keyed by id, and let every consuming row do an O(1) `TryGetValue` instead of a fetch.
  `[Rubric §23, Front-End Performance]` assesses whether the front end avoids per-row network work; this
  contract is the shape that makes that possible. `[Rubric §18, UI Architecture]` assesses whether pages
  talk to typed services rather than raw HTTP; the page sees one method and no URL.
- **Walkthrough**: two members.
  - `GetAllAsync(CancellationToken cancellationToken = default)` returning
    `Task<Result<IReadOnlyDictionary<SpeakerIdentifierType, SpeakerInfo>>>`
    (`ISpeakerLookupService.cs:19-20`). The `Result` wrapper is what distinguishes this from a naive
    dictionary-returning helper: a transport fault or a failed response arrives as a failure the page can
    render, never as an empty dictionary that would look like "this event has no speakers".
  - `void Invalidate()` (`ISpeakerLookupService.cs:26`): drops the implementation's memoized lookup so the
    next `GetAllAsync` refetches. Its doc comment names the callers: the write services, after a
    successful create, update, delete or Sessionize refresh (`ISpeakerLookupService.cs:22-25`). That
    makes the contract stateful: a consumer may now see a cached answer, and a writer has a way to evict
    it.
- **Why it's built this way**: the enrichment payload is deliberately narrower than
  [SpeakerDTO](group-17-conference-domain.md#speakerdto), just id, full name and profile picture
  (`ISpeakerLookupService.cs:9-12`), so a change to the transport DTO that does not touch those three
  fields never reaches the consuming pages.
- **Where it's used**: implemented by [SpeakerLookupService](#speakerlookupservice) and registered
  scoped
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:66`). Injected into [SessionDetail](#sessiondetail)
  (`Pages/Session/SessionDetail.razor.cs:25`), [SessionList](#sessionlist)
  (`Pages/Session/SessionList.razor.cs:26`), [PublicSessionList](#publicsessionlist)
  (`Pages/Public/PublicSessionList.razor.cs:33`), [PublicSessionDetail](#publicsessiondetail)
  (`Pages/Public/PublicSessionDetail.razor.cs:25`), and taken as a constructor argument by the
  [SessionLookups](#sessionlookups) helper that the session pages share
  (`Pages/Session/SessionLookups.cs:31`).

### ISpeakerDashboardUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/ISpeakerDashboardUIService.cs:10` · Level 3 · interface

- **What it is**: a bespoke, non-CRUD UI-service contract for a speaker's personalized dashboard: the
  sessions the speaker presents, per-session bookmark counts (single and batched), and per-session
  feedback (`ISpeakerDashboardUIService.cs:10-45`). It does not extend
  [`IEntityService<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype);
  it is its own read-only interface over the Conference contracts and `Result<T>`
  (`ISpeakerDashboardUIService.cs:1-3`).
- **Depends on**: [SessionDTO](group-17-conference-domain.md#sessiondto) and
  [SessionFeedbackDTO](group-17-conference-domain.md#sessionfeedbackdto), the `SpeakerIdentifierType`
  alias (a `Guid` in this module,
  `MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:24`) and `SessionIdentifierType`.
- **Concept introduced, a cache-bypassing personalized read.** `[Rubric §23, Front-End Performance]`
  and `[Rubric §19, State Management]` (assess how the front end balances shared caching against
  read-your-writes freshness for a personalized view). The doc comment on `GetSpeakerSessionsAsync`
  (`ISpeakerDashboardUIService.cs:12-17`) is explicit and load-bearing: this read is fetched fresh,
  bypassing the shared sessions output cache, so a just-made speaker assignment is reflected
  immediately. Without the bypass, a read-populate-after-evict race on the output cache could leave a
  freshly assigned speaker seeing "no sessions". The contract, not just the implementation, is where
  that decision is written down; the implementation honors it with a unique `_=` cache-bust query
  parameter that makes this one read a guaranteed miss while public list reads keep their cache
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/SpeakerDashboardService.cs:31-38`).
- **Walkthrough**: four read methods, all `SpeakerIdentifierType`-scoped.
  - `GetSpeakerSessionsAsync(speakerId, ct)` (`ISpeakerDashboardUIService.cs:18-20`): returns
    `Task<Result<IReadOnlyList<SessionDTO>>>`, the speaker's sessions, uncached. The implementation
    filters server-side on the virtual `SpeakerId` key with a page size capped at 100 and no child
    collections (`SpeakerDashboardService.cs:18,38`).
  - `GetSessionBookmarkCountAsync(speakerId, sessionId, ct)` (`ISpeakerDashboardUIService.cs:22-25`):
    returns `Task<Result<int>>`, the bookmark count for one of the speaker's sessions.
  - `GetSessionBookmarkCountsAsync(speakerId, sessionIds, ct)` (`ISpeakerDashboardUIService.cs:32-35`):
    returns `Task<Result<IReadOnlyDictionary<SessionIdentifierType, int>>>`, every requested session's
    active bookmark count in a single request. The doc comment (lines 27-31) records that it replaces
    the dashboard's per-session fan-out, that only sessions assigned to the speaker come back, and that
    sessions with no bookmarks map to 0. That is the `[Rubric §12, Performance & Scalability]` point in
    one signature: an N+1 of HTTP calls collapsed into one.
  - `GetSessionFeedbackAsync(speakerId, sessionId, ct)` (`ISpeakerDashboardUIService.cs:41-44`):
    returns `Task<Result<SessionFeedbackDTO>>`. Its doc comment (lines 37-40) states the modelling
    decision: "no feedback captured yet" arrives as an
    [ErrorType](group-01-result-error-handling.md#errortype)`.NotFound` failure, not as a success
    carrying null, so the page tells that legitimate domain state apart from a real load failure
    (`SpeakerDashboardService.cs:68-71`).
- **Why it's built this way**: keeping these on a dedicated interface, rather than folding them into
  [ISessionUIService](#isessionuiservice), isolates the cache-bypass semantics to the personalized
  surface and keeps the generic session CRUD cache-friendly. It also keeps the speaker-scoped
  authorization story simple: every method takes the speaker id explicitly, so the server has the
  subject it needs to check ownership on every call `[Rubric §11, Security]`.
- **Where it's used**: implemented by [SpeakerDashboardService](#speakerdashboardservice)
  (`SpeakerDashboardService.cs:14-16`) and registered explicitly at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:40` (an
  explicit `AddScoped` because it is not an `IEntityService<,>` and the assembly scan would not find
  it); injected into [SpeakerDashboard](#speakerdashboard)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerDashboard.razor.cs:29`),
  which calls three of the four methods (`SpeakerDashboard.razor.cs:139`, `:136`, `:269`).
- **Caveats / not-in-source**: `GetSessionBookmarkCountAsync`, the single-session count, has no page
  consumer today; the dashboard uses the batched form. It remains on the contract, is implemented
  (`SpeakerDashboardService.cs:45`), and is covered by unit tests
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Services/SpeakerDashboardServiceTests.cs:121,135`).

### ActivityCreateModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Activities/ActivityCreateModel.cs:11` · Level 3 · class (sealed)

- **What it is**: the create page's binding target. It adds nothing to [`ActivityFormModel`](#activityformmodel) except the mapping onto the DTO that gets posted.
- **Depends on**: [`ActivityFormModel`](#activityformmodel) (`:11`), [`ActivityDTO`](group-17-conference-domain.md#activitydto) and the `EventIdentifierType` alias (`:1,19`).
- **Concept introduced**: none new. It is the create half of the shared-form-model pattern [`ActivityFormModel`](#activityformmodel) teaches.
- **Walkthrough**: `ToNew(EventIdentifierType eventId)` (`:19-32`) is the only member. It sends `Id = default` (`:22`) and lets the server mint the key, sets `StartTime` / `EndTime` from the base's combined `StartsAt` / `EndsAt` (`:25-26`), and stamps the owning event from the argument (`:31`). `[Rubric §8, Data Architecture]` (assesses a deliberate identity strategy): compare [`SpeakerCreateModel`](#speakercreatemodel), which mints its own `Guid` client-side because a speaker's key is a GUID rather than a server-assigned int.
- **Why it's built this way**: the owning event is a create-time-only decision (the class doc says so at `:5-9`), so it is a parameter of the mapping rather than a property on the shared base that the edit form would also have to bind.
- **Where it's used**: [`ActivityCreate`](#activitycreate) holds one instance (`ActivityCreate.razor.cs:78`) and calls `ToNew` on the save path (`ActivityCreate.razor.cs:151`).

---

### ActivityEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Activities/ActivityEditModel.cs:12` · Level 3 · class (sealed)

- **What it is**: the detail page's inline-editor binding target: the same shared fields plus the two mappings an edit needs, load-from-record and build-the-update.
- **Depends on**: [`ActivityFormModel`](#activityformmodel) (`:12`) and [`ActivityDTO`](group-17-conference-domain.md#activitydto) (`:1`).
- **Concept introduced, the edit buffer as a typed object.** The older shape of these pages kept a row of loose `_edit*` fields on the code-behind; folding them into a model class means the buffer has a name, the copy-in and copy-out are two methods rather than twenty assignments, and the same DataAnnotations that guard the create form guard the editor. The loaded `ActivityDTO` is never mutated: cancelling an edit simply abandons this object. `[Rubric §19, State Management & Data Flow]` (assesses where mutable state lives and how long it lives).
  `ToUpdated` also carries the concurrency token forward: `RowVersion = activity.RowVersion` (`:45`) is the client half of the optimistic-concurrency contract in [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html), so a stale editor loses the write instead of silently overwriting a newer one. `[Rubric §8, Data Architecture]`.
- **Walkthrough**
  - `LoadFrom(ActivityDTO)` (`:16-34`): null-guards, then copies the ten editable values off the loaded record, splitting the two instants back into the four picker halves (`:22-25`).
  - `ToUpdated(ActivityDTO)` (`:38-56`): rebuilds the DTO from the edited values over three preserved fields, `Id` (`:44`), `RowVersion` (`:45`) and `EventId` (`:54`). Preserving the event id here, rather than binding it, is what enforces the class doc's rule (`:6-10`) that moving an activity between events is a create plus a delete.
- **Why it's built this way**: an unmapped field is the failure mode of a hand-rolled edit form; keeping copy-in and copy-out adjacent in one small file makes the two halves reviewable against each other.
- **Where it's used**: [`ActivityDetail`](#activitydetail) holds one instance (`ActivityDetail.razor.cs:71`), seeds it in `StartEditing` (`ActivityDetail.razor.cs:130`) and posts `ToUpdated` from `SaveChangesAsync` (`ActivityDetail.razor.cs:201`).

---

### ISpeakerUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/ISpeakerUIService.cs:10` · Level 4 · interface

- **What it is**: the UI-service contract for the `speakers` resource, extending generic CRUD with two
  user-linking operations (`ISpeakerUIService.cs:10-15`).
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  bound to [SpeakerDTO](group-17-conference-domain.md#speakerdto),
  [Result](group-01-result-error-handling.md#result) (`ISpeakerUIService.cs:2`), and the
  `SpeakerIdentifierType` / `UserIdentifierType` aliases (the second crosses into Identity's vocabulary
  as a scalar, never as a project reference).
- **Concept**: `[Rubric §9, API & Contract Design]`, state-transition verbs over generic update, the
  same rationale as [IEventUIService](#ieventuiservice). Linking a speaker to a user account is a
  distinct operation, not a field edit, so it gets `LinkUserAsync` / `UnlinkUserAsync`.
  `[Rubric §7, Microservices Readiness]` assesses whether cross-module consistency travels over
  decoupled edges: the UI issues one call against Conference, and the Identity side of the association
  is reconciled asynchronously by the `SpeakerLinkedToUser` / `SpeakerUnlinkedFromUser` integration
  events, so this contract deliberately says nothing about Identity.
  `[Rubric §18, UI Architecture]`.
- **Walkthrough**: two added members, both returning [Result](group-01-result-error-handling.md#result).
  - `LinkUserAsync(SpeakerIdentifierType speakerId, UserIdentifierType userId, CancellationToken)`
    (`ISpeakerUIService.cs:12`).
  - `UnlinkUserAsync(SpeakerIdentifierType speakerId, CancellationToken)` (`ISpeakerUIService.cs:14`);
    unlink needs only the speaker id, because the association is single-valued from the speaker's side.
- **Why it's built this way**: a valueless `Result` is the right return shape for a confirm-only call.
  There is no payload worth deserializing, but the failure still has to carry the server's
  [ErrorType](group-01-result-error-handling.md#errortype) so the page can tell "already linked" from
  "not permitted".
- **Where it's used**: implemented by [SpeakerService](#speakerservice); injected into
  [SpeakerList](#speakerlist) (`Pages/Speaker/SpeakerList.razor.cs:23`),
  [SpeakerDetail](#speakerdetail)'s link-to-user control (`Pages/Speaker/SpeakerDetail.razor.cs:27`),
  [SpeakerCreate](#speakercreate) (`Pages/Speaker/SpeakerCreate.razor.cs:17`),
  [SpeakerDashboard](#speakerdashboard) (`Pages/Speaker/SpeakerDashboard.razor.cs:23`) and the public
  speaker pages ([PublicSpeakerList](#publicspeakerlist) `:42`,
  [PublicSpeakerDetail](#publicspeakerdetail) `:22`).

### SpeakerDashboardService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/SpeakerDashboardService.cs:14` · Level 4 · class (sealed)

- **What it is**: the bespoke authenticated HTTP service behind the speaker's own dashboard. It exposes
  four speaker-scoped reads: the sessions this speaker presents, how many attendees bookmarked one of
  those sessions (single and batched variants), and the aggregated feedback for a session. It extends
  [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase) directly rather
  than the CRUD base, and implements [`ISpeakerDashboardUIService`](#ispeakerdashboarduiservice)
  (`SpeakerDashboardService.cs:14-16`).
- **Depends on**: [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase)
  for `CreateAuthenticatedClientAsync()` and the shared static Polly `RetryPolicy`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs:37,69`);
  [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor) and
  [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader);
  [`PagedCollectionResult<T>`](group-01-result-error-handling.md#pagedcollectionresultt);
  [`SessionDTO`](group-17-conference-domain.md#sessiondto) and
  [`SessionFeedbackDTO`](group-17-conference-domain.md#sessionfeedbackdto);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice); the
  `SpeakerIdentifierType` / `SessionIdentifierType` aliases; BCL `IHttpClientFactory`,
  `CultureInfo.InvariantCulture`, `Guid`.
- **Concept introduced, the server-filtered, cache-bypassing dashboard read.** These are computed,
  actor-scoped reads, not an entity surface, so the class drops to the thinner authenticated base and
  hand-builds each request. Two mechanisms inside `GetSpeakerSessionsAsync` are load-bearing, and the
  inline comment block (`SpeakerDashboardService.cs:25-34`) explains both.
  - **Filter on the server, not in memory.** The URL sends `filters[SpeakerId].operator=equals` and
    `filters[SpeakerId].value={speakerId}` (`SpeakerDashboardService.cs:38`), a *virtual* filter key.
    `Session` has no `SpeakerId` column, so
    [`SessionsController`](group-20-conference-api-grpc.md#sessionscontroller) removes the key from the
    filter dictionary, parses it with `TryParse` under the invariant culture, and resolves it through the
    SessionSpeaker join before ANDing the result with the public-session specification
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionsController.cs:124-133`,
    documented at `:90-94`). The request also asks for `includeFKs=false&includeChildren=false` and caps
    the page at `MaxSpeakerSessions = 100` (`SpeakerDashboardService.cs:19,38`). The comment records what
    this replaced: fetching the whole catalog with every child collection and filtering client-side.
    `[Rubric §12, Performance & Scalability]` (assesses whether work happens where the data is; the
    predicate and the paging both run in the database) and `[Rubric §23, Front-End Performance]`
    (assesses payload size on the wire; the dashboard renders no child collections, so it asks for none).
  - **A deliberate cache bust.** A unique `_={Guid:N}` query parameter
    (`SpeakerDashboardService.cs:35,38`) makes this one read a guaranteed miss against the shared output
    cache. The reason is a read-populate-after-evict race: a read that began before a session assignment
    can populate the cache *after* the assignment's eviction fired, so the cached list lags a change the
    speaker just made and must see. Public and anonymous list reads keep their caching
    (`SpeakerDashboardService.cs:31-34`). `[Rubric §19, State Management]` (assesses how the UI keeps
    what it shows consistent with the server, and at what cost).
  The bookmark counts are produced server-side from the **Engagement** service across the gRPC boundary
  ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html)); the UI sees only this one
  typed contract, which is what lets Engagement move without touching this file.
  `[Rubric §7, Microservices Readiness]`.
- **Walkthrough**
  - `MaxSpeakerSessions = 100` (`SpeakerDashboardService.cs:19`): an upper bound, on the stated reasoning
    that a conference speaker presents a handful of sessions (`:18`).
  - `GetSpeakerSessionsAsync(speakerId, ct)` (`SpeakerDashboardService.cs:21-43`) mints the cache bust
    (`:35`), builds the paged URL with `string.Create(CultureInfo.InvariantCulture, ...)` sorted
    `StartsAt asc` (`:36-38`), dispatches through the private `SendGetRequestAsync<T>` into a
    [`PagedCollectionResult<SessionDTO>`](group-01-result-error-handling.md#pagedcollectionresultt)
    because the paged endpoint answers with an envelope rather than a bare array (`:40-41`), then `Map`s
    the envelope to the item list, substituting an empty list for a null `Items` (`:42`). `Map` runs only
    on success and a failure passes through untouched, which is what makes the one-line projection safe.
  - `GetSessionBookmarkCountAsync(speakerId, sessionId, ct)` (`SpeakerDashboardService.cs:45-52`) GETs
    `speakers/{speakerId}/sessions/{sessionId}/bookmarks/count` (`:50`) and returns the deserialized
    count as a `Result<int>`.
  - `GetSessionBookmarkCountsAsync(speakerId, sessionIds, ct)` (`SpeakerDashboardService.cs:54-66`) is
    the batched variant. It short-circuits an empty id list into a successful empty dictionary with no
    round trip (`:59-60`), joins one repeated `sessionIds=` parameter per id (`:62-63`), and maps the
    concrete `Dictionary` up to the read-only interface the caller declares (`:64-65`). One request for a
    whole grid instead of one per row.
  - `GetSessionFeedbackAsync(speakerId, sessionId, ct)` (`SpeakerDashboardService.cs:73-80`) GETs
    `speakers/{speakerId}/sessions/{sessionId}/feedback` (`:78`). "No feedback captured yet" is a
    legitimate domain state and arrives as an `ErrorType.NotFound` **failure**, which the caller tells
    apart from a real load failure with `IsNotFound()`, as the doc comment states (`:68-72`). The typed
    error is the branch; there is no sentinel value to interpret.
  - `SendGetRequestAsync<T>(url, ct)` (`SpeakerDashboardService.cs:92-104`) is the central GET dispatch.
    [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor)`.ExecuteAsync` wraps the
    body (`:95`), the client carries the bearer token (`:98`), the GET runs through the Polly
    `RetryPolicy` (`:99-101`), and
    [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader) turns the response into a
    `Result<T>` (`:102`).
  - Every URL is built with `string.Create(CultureInfo.InvariantCulture, ...)` and every call leads with
    `speakerId`, so the server scopes the read to the calling speaker rather than trusting a filter.
    `[Rubric §11, Security]` (assesses whether authorization scope is enforced by the resource shape
    rather than by client-side filtering).
- **Why it's built this way**: aggregate dashboard reads fit neither the entity-CRUD nor the lookup
  shape, so they get their own narrow service. The cache bust trades one extra origin fetch for
  correctness on the one surface where staleness is unacceptable, while the anonymous public list keeps
  its output cache.
- **Where it's used**: registered explicitly as [`ISpeakerDashboardUIService`](#ispeakerdashboarduiservice)
  at `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:40`, and injected
  into [`SpeakerDashboard`](#speakerdashboard), the speaker's "My Sessions" page
  (`Pages/Speaker/SpeakerDashboard.razor.cs:24`).
- **Caveats / not-in-source**: the retry-plus-reader dispatch in `SendGetRequestAsync` is a deliberate
  private copy of the `EntityServiceBase.SendRequestAsync` semantics rather than inherited behavior, as
  the doc comment says (`SpeakerDashboardService.cs:82-88`), so the two must be kept in step by hand. The
  100-session page cap (`:19,38`) is an upper bound, not a paging mechanism: a speaker with more sessions
  would silently see only the first 100.

### SpeakerLookupService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/SpeakerLookupService.cs:29` · Level 4 · class (sealed)

- **What it is**: a read service that fetches every speaker and builds a speaker-keyed lookup
  dictionary (`SpeakerIdentifierType` to [`SpeakerInfo`](#speakerinfo)), so pages holding raw speaker ids
  can render display names and profile pictures (`SpeakerLookupService.cs:29-131`). It memoizes that
  lookup per DI scope for five minutes (`SpeakerLookupService.cs:39`). It implements
  [`ISpeakerLookupService`](#ispeakerlookupservice).
- **Depends on**: [`SpeakerInfo`](#speakerinfo), the three-field projection it emits
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/ISpeakerLookupService.cs:9-12`);
  [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) as the wire shape;
  [`PagedCollectionResult<T>`](group-01-result-error-handling.md#pagedcollectionresultt);
  [`PagedReadAll`](group-15-common-ui-framework.md#pagedreadall) for the page loop and the page URL;
  [`IdempotentReadRetry`](group-15-common-ui-framework.md#idempotentreadretry) for the GET;
  [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor) and
  [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader); BCL `IHttpClientFactory`.
  BCL `TimeProvider` supplies the clock for the memo's expiry (`SpeakerLookupService.cs:29`,
  `:73`, `:113`).
  Note what is **absent**: the primary constructor takes only `IHttpClientFactory` and `TimeProvider`
  (`SpeakerLookupService.cs:29`), with no
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice) and no
  [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase) base. This is an
  unauthenticated public read. It still gets that base's Polly retry, but by composition:
  `IdempotentReadRetry.Policy` is the same `AuthenticatedServiceBase.SharedRetryPolicy` object
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/IdempotentReadRetry.cs:24`).
- **Concept introduced, the client-side denormalizing lookup.** Session and event pages hold speaker
  *ids* but must show speaker *names*. Rather than issue one fetch per referenced speaker, this service
  pulls the whole speaker set in a short run of 500-row pages and hands back an in-memory dictionary the
  page indexes locally; the doc comment states exactly that use (`SpeakerLookupService.cs:8-11`).
  The second idea is the **per-scope single-flight memo**, the same shape as
  [`EventLookupService`](#eventlookupservice) (remarks, `SpeakerLookupService.cs:12-28`). The cached unit
  is the `Task`, not the result (`_cached`, `:42`), so concurrent callers in one scope share one in-flight
  fetch, and a successful fetch is reused until `_cachedUntil` (`:49`). The public session list and detail
  pages both read the full speaker list, so without the memo an attendee moving between them on
  conference day paid one identical read per navigation, each counted against the gateway's per-client-IP
  window that a whole venue Wi-Fi shares (remarks, `:14-19`). It is per scope rather than per process
  because the payload is role-dependent (BR-239: a privileged caller sees speakers the public projection
  hides), so it must never be shared across users (`:22-26`).
  `[Rubric §23, Front-End Performance]` (assesses whether a view avoids N per-item round trips; one paged
  sweep serves a whole grid). `[Rubric §9, API & Contract Design]` shows up in the URL
  `PagedReadAll.LookupPageUrl` builds: `speakers/paged?...&pageSize=500&sortColumn=Id&sortDirection=asc&includeFKs=false&includeChildren=false`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/PagedReadAll.cs:48-51`). The stable id
  order keeps consecutive pages from skipping or repeating a row, and the two `include` flags ask for the
  flat rows only, so the bulk read stays cheap on both ends. The dictionary is keyed by the identifier
  alias rather than a bare primitive, which is what makes a wrong-id lookup a compile error
  ([ADR-048](https://ivanball.github.io/docs/adr/048-primitive-identifier-type-aliases.html)).
- **Walkthrough**
  - `GetAllAsync(ct)` (`SpeakerLookupService.cs:66-83`) is now a memo front, not the fetch itself. It
    reads `_cached` (`:69`); when that is null, or the task is completed and the clock has reached
    `_cachedUntil`, it zeroes `_cachedUntil`, starts `FetchAsync()` and stores the new task
    (`:73-78`). Anything in flight is reused (single-flight), and a faulted, canceled or failed-`Result`
    task expires at once because `_cachedUntil` is only stamped on success. The shared fetch runs
    WITHOUT the caller's token; a cancelable caller token is applied with `entry.WaitAsync(token)`
    instead (`:80-82`), so a page disposing mid-load abandons only its own await and never cancels the
    fetch other callers share.
  - `Invalidate()` (`:58-64`) bumps `_generation`, nulls `_cached` and resets `_cachedUntil`. An
    in-flight fetch completes unobserved. `FetchAsync` captures the generation on entry (`:87`) and
    stamps `_cachedUntil = now + CacheTtl` only when the `Result` succeeded and the generation is still
    current (`:111-114`), so a fetch a write superseded cannot stamp the entry that replaced it.
    `CacheTtl` is five minutes (`:39`), matched to the server's "SpeakersCache" output-cache policy
    (`:32-38`); a privileged reader bypasses that server cache, which is why the write services call
    `Invalidate`.
  - `FetchAsync()` (`:85-117`) is the former `GetAllAsync` body. The inline comment (`:89-90`)
    names why it pages: the GET-all endpoint ignores `pageSize` and stops silently at the API's maximum
    page size. It hands [`PagedReadAll`](group-15-common-ui-framework.md#pagedreadall)`.ReadAllAsync` a
    per-page delegate (`:91-105`), every token argument now `CancellationToken.None`. Each page runs inside
    [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor)`.ExecuteAsync` (`:92`), so
    a dead network becomes a transport failure rather than a thrown exception. The delegate resolves the
    named `"APIClient"` client from the factory (`:95`), GETs `LookupPageUrl("speakers", pageNumber)`
    through [`IdempotentReadRetry`](group-15-common-ui-framework.md#idempotentreadretry)`.GetAsync`
    (`:96-99`), which re-sends on a transient failure up to three times with exponential backoff
    (`IdempotentReadRetry.cs:10-12`), and reads the response into a
    `Result<PagedCollectionResult<SpeakerDTO>>` through
    [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader) (`:101-102`).
    `ReadAllAsync` loops pages from 1, stopping on an empty page or once the accumulated count reaches
    the reported `TotalItemCount`, and returns the first failing page's errors unchanged
    (`PagedReadAll.cs:66-96`). The method then `Map`s the accumulated `List<SpeakerDTO>` through
    `BuildLookup` (`SpeakerLookupService.cs:106`). Mapping rather than unwrapping is the point: the
    projection runs only on success, and an API-described failure travels out with its
    [`ErrorType`](group-01-result-error-handling.md#errortype) intact.
  - `BuildLookup(speakers)` (`SpeakerLookupService.cs:119-130`) is a private static taking the flattened
    `List<SpeakerDTO>`; the null-`Items` guard now lives in `ReadAllAsync` (`PagedReadAll.cs:84`). It
    fills a `Dictionary<SpeakerIdentifierType, SpeakerInfo>` with `Id`, `FullName` and `ProfilePicture`
    per speaker (`SpeakerLookupService.cs:122-127`) and returns it as an `IReadOnlyDictionary` (`:129`).
    Being `static` is not decoration: it proves the projection touches no instance state, so it reads in
    isolation.
- **Why it's built this way**: one paged sweep plus a local index is far cheaper than per-id lookups when
  a page renders many speaker references, and the projection to [`SpeakerInfo`](#speakerinfo) keeps only
  the three display fields the UI needs rather than the full
  [`SpeakerDTO`](group-17-conference-domain.md#speakerdto), so what a page holds in memory stays small.
  Paging to the reported total, instead of asking for one oversized page, is the only route that does not
  truncate silently at the API's page-size clamp (`PagedReadAll.cs:11-16`).
- **Where it's used**: registered as [`ISpeakerLookupService`](#ispeakerlookupservice) among the
  "cross-module lookup services"
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:66`), and injected
  into [`SessionList`](#sessionlist) (`Pages/Sessions/SessionList.razor.cs:29`),
  [`SessionDetail`](#sessiondetail) (`Pages/Sessions/SessionDetail.razor.cs:30`, passed on to
  [`SessionLookups`](#sessionlookups) at `:58`, whose constructor takes it at
  `Pages/Sessions/SessionLookups.cs:34`),
  [`PublicSessionList`](#publicsessionlist) (`Pages/Public/Sessions/PublicSessionList.razor.cs:35`) and
  [`PublicSessionDetail`](#publicsessiondetail) (`Pages/Public/Sessions/PublicSessionDetail.razor.cs:25`).
  The Conference service's
  [`SelfHttpOutputCacheWarmupTask`](group-20-conference-api-grpc.md#selfhttpoutputcachewarmuptask) replays
  this service's first page URL as a literal
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/SelfHttpOutputCacheWarmupTask.cs:56`), so the
  output cache is warm for it.
- **Caveats / not-in-source**: `ReadAllAsync` stops after 40 pages of 500 (20,000 rows) whatever the
  server reports (`PagedReadAll.cs:21`, `:29-33`), and then fails with `TruncatedCode`
  (`PagedReadAll.Truncated`, `:27`) rather than returning a partial list (`:98-104`), so a speaker set past
  that surfaces as a failed lookup, not a silently short one. The warm-up literal must match `LookupPageUrl` byte for
  byte (`PagedReadAll.cs:38-39`); a change to the URL format silently turns the warm-up into a miss.
  The memo is unsynchronized by design (remarks, `SpeakerLookupService.cs:24-26`): it relies on Blazor
  dispatching a scope's callbacks on one logical thread, so the class must stay Scoped. A write made
  outside this scope (another organizer, or a Sessionize refresh the caller did not trigger) is not seen
  until the five-minute TTL lapses, because `Invalidate` is only called by this scope's own write
  services. This class sends no token itself, so what the payload contains depends on the named
  `"APIClient"` configuration and the server's role-dependent projection (BR-239), not on anything here.

### SpeakerDetailLookupService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/SpeakerDetailLookupService.cs:12` · Level 5 · class (sealed)

- **What it is**: a composite read service that gathers the three display lookups the speaker detail
  page needs (the category items a speaker can be tagged with, the titles of the categories those
  items belong to, and the text of the questions a speaker answered) behind one call, answering with a
  single [`Result`](group-01-result-error-handling.md#result) that carries either all three or the
  first failure (`SpeakerDetailLookupService.cs:12-39`). It implements
  [`ISpeakerDetailLookupService`](#ispeakerdetaillookupservice) and its success value is the
  [`SpeakerDetailLookups`](#speakerdetaillookups) record.
- **Depends on**: three services injected through the primary constructor
  (`SpeakerDetailLookupService.cs:12-16`):
  [`ICategoryItemLookupService`](#icategoryitemlookupservice) (implemented by
  [`CategoryItemLookupService`](#categoryitemlookupservice)),
  [`IConferenceCategoryUIService`](#iconferencecategoryuiservice) and
  [`IQuestionUIService`](#iquestionuiservice), the last two being plain
  [`IEntityService<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  CRUD contracts (`IConferenceCategoryUIService.cs:9-11`, `IQuestionUIService.cs:9-11`). Also
  [`Result`](group-01-result-error-handling.md#result) and its `Map`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Result.cs:285-289`), the `TryGetValue`
  extension from [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions)
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/ResultUiExtensions.cs:103`),
  [`CategoryItemInfo`](#categoryiteminfo),
  [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto) and
  [`QuestionDTO`](group-17-conference-domain.md#questiondto).
- **Concept introduced, the composite lookup service**. Most Conference pages load their reference data
  one service at a time, and every extra load costs the page a nullable cache field, a call site and a
  failure branch. A composite lookup collapses that into one interface, one call, one value object and
  one failure branch. The load-bearing detail is that it **composes, it does not replace**: each
  underlying lookup keeps its own service because other pages use them independently, and this class
  holds no state and no cache of its own (`SpeakerDetailLookupService.cs:12-17` declares nothing but
  the three injected dependencies). `[Rubric §1, SOLID]` (assesses whether a type has one reason to
  change): the page's job is rendering, and the gathering of its reference data now lives in one
  substitutable class, so a fourth lookup is a change here rather than a fourth branch in the page.
  `[Rubric §18, UI Architecture]` (assesses how presentation is layered above data access): the page
  depends on one narrow interface instead of three. `[Rubric §2, Design Patterns]` (assesses whether a
  recognized pattern is applied where it earns its keep): this is a facade over three collaborators,
  deliberately thin enough that it adds no behavior beyond ordering and failure short-circuiting.
- **Walkthrough** (`SpeakerDetailLookupService.cs:19-39`, one method)
  - `GetAllAsync(cancellationToken)` starts with the category items:
    `categoryItemLookupService.GetAllAsync(cancellationToken)` (`:20`), then unwraps with the
    `TryGetValue` UI extension (`:21`). On failure it re-wraps the errors into a failure of the
    composite type, `Result.Failure<SpeakerDetailLookups>(itemsResult.Errors)` (`:23`), so the error
    list travels intact and nothing is invented at this layer.
  - The category load repeats the shape: `categoryService.GetAllAsync(cancellationToken:
    cancellationToken)` (`:26`), unwrap (`:27`), propagate errors (`:29`). The named argument is
    required because the contract's first two parameters are the `includeFKs` and `includeChildren`
    flags (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Interfaces/IEntityService.cs:25-28`),
    so this call takes both defaults and asks only for the flat rows.
  - The question load is last, so it needs no early return: `questionsResult.Map(...)` (`:32`, `:34`)
    either projects the success value or passes the errors through unchanged (`Result.cs:285-289`).
  - The projection builds the [`SpeakerDetailLookups`](#speakerdetaillookups) record (`:34-37`). The
    category-item dictionary arrives already keyed from
    [`ICategoryItemLookupService`](#icategoryitemlookupservice) (`ICategoryItemLookupService.cs:20-21`),
    while the other two are lists indexed here: `categories.ToDictionary(c => c.Id, c => c.Title)`
    (`:36`) and `questions.ToDictionary(q => q.Id, q => q.QuestionText)` (`:37`). Both projections keep
    only the single display string the page renders, so the DTOs do not travel further into the UI.
- **Why it's built this way**: the three loads are a set, not three independent concerns, because the
  page cannot render its category panel or its answers section until all three are present. Making
  them one call means one place decides the order and one place decides what a partial failure means,
  and here that decision is strict: a failure in any one of them fails the whole call
  (`ISpeakerDetailLookupService.cs:27-30`). Returning
  [`Result`](group-01-result-error-handling.md#result) rather than throwing follows the framework-wide
  error contract ([ADR-013](https://ivanball.github.io/docs/adr/013-result-pattern.html)).
- **Where it's used**: registered explicitly rather than by the entity-service scan, because it
  implements no `IEntityService<,>`:
  `services.AddScoped<ISpeakerDetailLookupService, SpeakerDetailLookupService>()`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:72`). Its one
  consumer is [`SpeakerDetail`](#speakerdetail), which injects it
  (`Pages/Speaker/SpeakerDetail.razor.cs:29`), holds the value in a single nullable field for the life
  of the page (`SpeakerDetail.razor.cs:81`), calls it once inside the guarded load
  (`SpeakerDetail.razor.cs:129-141`), renders `QuestionTexts` through `GetQuestionText`
  (`SpeakerDetail.razor.cs:198-199`) and hands `CategoryItems` plus `CategoryTitles` to
  [`SpeakerCategoryItemsPanel`](#speakercategoryitemspanel)
  (`Pages/Speaker/SpeakerDetail.razor:169-172`). The interface is also what
  [`SpeakerDetailTests`](group-29-testing-infrastructure.md#per-project-test-rollup) mocks
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Speakers/SpeakerDetailTests.cs:36`),
  which is the practical payoff of the facade: one `Mock<ISpeakerDetailLookupService>` stands in for
  three collaborators. `[Rubric §14, Testability]` (assesses whether collaborators can be substituted
  at a narrow boundary).
- **Caveats / not-in-source**: the three loads are **sequential** awaits (`:20`, `:26`, `:32`), not a
  `Task.WhenAll`, so the page pays the sum of the three round trips rather than the longest of them.
  `[Rubric §23, Front-End Performance]` (assesses how much latency the first render waits on). The
  short-circuit is ordered, so a category-item failure means the other two calls are never made and
  the page reports one cause even when several are broken. `ToDictionary` (`:36-37`) throws on
  duplicate keys and nothing here guards that; uniqueness comes from the server, since both keys are
  entity primary keys. Nothing in this class caches: the "cached for the life of the page" behavior is
  the page's own null check on its field (`SpeakerDetail.razor.cs:129`), not something this service
  does.

### SpeakerService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/SpeakerService.cs:18` · Level 5 · class (sealed)

- **What it is**: the concrete HTTP service for the `speakers` WebAPI resource. It inherits the whole
  CRUD surface from
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype),
  overrides the three write verbs (`AddAsync`, `UpdateAsync`, `DeleteAsync`) to evict the scope's
  memoized speaker lookup after a success, and adds the two operations specific to speakers: linking a
  user account to a speaker record and unlinking it again (`SpeakerService.cs:18-73`). It implements
  [`ISpeakerUIService`](#ispeakeruiservice).
- **Depends on**:
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  and, through it, [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase);
  the base's `Endpoint` property
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/EntityServiceBase.cs:42`) and the valueless
  `SendRequestAsync` overload it inherits from
  [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase)
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs:201-217`);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`SpeakerDTO`](group-17-conference-domain.md#speakerdto);
  [`LinkUserRequest`](group-17-conference-domain.md#linkuserrequest);
  [`ISpeakerLookupService`](#ispeakerlookupservice), whose `Invalidate()` it calls
  (`SpeakerService.cs:21`, `:69`);
  [`ISpeakerUIService`](#ispeakeruiservice); [`Result`](group-01-result-error-handling.md#result); the
  `SpeakerIdentifierType` and `UserIdentifierType` aliases; BCL `IHttpClientFactory` and
  `System.Net.Http.Json` (`SpeakerService.cs:1-5`).
- **Concept**: the thin-leaf CRUD service is taught at [`ActivityService`](#activityservice); this is
  that shape plus a two-method extension, and the extension is the standard recipe for adding a
  non-CRUD verb to an entity service. Build the relative URI from the inherited `Endpoint` so the
  resource name still lives in exactly one place, and dispatch through the base's protected
  `SendRequestAsync` instead of an `HttpClient` of your own, which is what buys the call the
  authenticated client, the Polly retry pipeline and the
  [`Result`](group-01-result-error-handling.md#result) conversion through
  [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader)
  (`AuthenticatedServiceBase.cs:201-217`). `[Rubric §9, API & Contract Design]` (assesses whether the client
  speaks the server's contract exactly rather than an assumed one): link is a `PUT` to `{id}/link`
  carrying a [`LinkUserRequest`](group-17-conference-domain.md#linkuserrequest) body and unlink is a
  `DELETE` to the same path, which is precisely what the controller declares
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Speakers/SpeakerLinksController.cs:43`,
  `:59`). `[Rubric §2, Design Patterns]` (assesses use of template-method style bases): the subclass
  supplies only what varies, the resource name and the two extra verbs.
- **Walkthrough**
  - The primary constructor takes `IHttpClientFactory`,
    [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice) and
    [`ISpeakerLookupService`](#ispeakerlookupservice); the first two are forwarded with the resource
    name to the base:
    `EntityServiceBase<SpeakerDTO, SpeakerIdentifierType>("speakers", httpClientFactory, tokenStorageService)`
    (`SpeakerService.cs:18-23`). The lookup service is held only for eviction. The base takes exactly
    those three arguments and holds no client-side read cache
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/EntityServiceBase.cs:35-38`), so
    every read here goes to the API.
  - `AddAsync`, `UpdateAsync` and `DeleteAsync` (`SpeakerService.cs:26-29`, `:33-36`, `:39-42`) are
    expression-bodied overrides that await the base call and pass its result through the private generic
    `InvalidateOnSuccess<TResult>` (`:64-73`), constrained to `Result`. On `IsSuccess` it calls
    `speakerLookup.Invalidate()` (`:67-70`); a failure leaves the memo alone. The class remarks say why
    it matters: organizers who write bypass the server's output cache, so the client memo was the only
    thing that would keep a new speaker out of the pickers and render a deleted one as present.
    Link and unlink do not change the lookup's rows, so they do not evict.
  - `LinkUserAsync(speakerId, userId, cancellationToken)` (`SpeakerService.cs:43-52`): calls the
    valueless `SendRequestAsync` with a lambda that `PutAsJsonAsync`es a
    `new LinkUserRequest { UserId = userId }` to
    `new Uri($"{Endpoint}/{speakerId}/link", UriKind.Relative)` (`:49-52`). The URI is relative because
    the base resolves the named API client, and its configured base address, inside
    `CreateAuthenticatedClientAsync`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs:73-75`), which
    is also where the bearer token is attached (`AuthenticatedServiceBase.cs:79-83`). The interpolated
    `speakerId` is culture-safe because `SpeakerIdentifierType` aliases `System.Guid`
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:24`,
    [ADR-048](https://ivanball.github.io/docs/adr/048-primitive-identifier-type-aliases.html)).
  - `UnlinkUserAsync(speakerId, cancellationToken)` (`SpeakerService.cs:54-61`): the same dispatch with
    `DeleteAsync` against the identical path and no body (`:59-61`). Both methods return the
    [`Result`](group-01-result-error-handling.md#result) the base produced, success for any 2xx and
    otherwise the errors the ProblemDetails response described (`AuthenticatedServiceBase.cs:200-217`); the
    server answers `NoContent` on both success paths (`SpeakerLinksController.cs:57`, `:73`).
  - Neither call passes an `idempotencyKey` or an `ifMatch`, both optional parameters of that overload
    (`AuthenticatedServiceBase.cs:201-205`). That matches the contract the base documents: a key is for
    non-idempotent writes (creates, and updates so a replayed attempt is answered from the stored
    outcome) and is left null for naturally idempotent writes, and link and unlink are a `PUT` and a
    `DELETE` whose repetition lands on the same state (`AuthenticatedServiceBase.cs:155-160`,
    [ADR-017](https://ivanball.github.io/docs/adr/017-request-idempotency.html)).
- **Why it's built this way**: linking a user to a speaker is a relationship operation, not a field
  edit, so it is its own endpoint rather than a `PUT` of the whole
  [`SpeakerDTO`](group-17-conference-domain.md#speakerdto), and the client mirrors that. Keeping the
  two methods on the subclass, and on [`ISpeakerUIService`](#ispeakeruiservice) which extends the
  generic contract (`ISpeakerUIService.cs:10-15`), means pages doing plain CRUD never see them while
  the organizer page that needs them gets them without a cast.
- **Where it's used**: registered by the assembly scan inside `AddUIModule<ConferenceUIModule>()`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:31`, which scans
  the module assembly for `IEntityService<,>` implementations at
  `MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs:502-506`), so no explicit
  `AddScoped` line exists for it. Injected as [`ISpeakerUIService`](#ispeakeruiservice) into
  [`SpeakerList`](#speakerlist) (`Pages/Speaker/SpeakerList.razor.cs:23`),
  [`SpeakerDetail`](#speakerdetail) (`Pages/Speaker/SpeakerDetail.razor.cs:27`),
  [`SpeakerCreate`](#speakercreate) (`Pages/Speaker/SpeakerCreate.razor.cs:17`),
  [`SpeakerDashboard`](#speakerdashboard) (`Pages/Speaker/SpeakerDashboard.razor.cs:23`),
  [`PublicSpeakerList`](#publicspeakerlist) (`Pages/Public/PublicSpeakerList.razor.cs:42`) and
  [`PublicSpeakerDetail`](#publicspeakerdetail) (`Pages/Public/PublicSpeakerDetail.razor.cs:22`). The
  two link verbs have exactly one caller each, both on [`SpeakerDetail`](#speakerdetail)
  (`SpeakerDetail.razor.cs:302` and `:327`).
- **Caveats / not-in-source**: the only client-side state this service evicts is the speaker lookup
  memo, through its own private generic `InvalidateOnSuccess` (`SpeakerService.cs:63`); the base
  keeps no read cache to evict (`EntityServiceBase.cs:35-38`), so the two link verbs here evict
  nothing on the client. The server-side output cache is evicted by the controller itself on both
  paths (`SpeakerLinksController.cs:56`, `:72`,
  [ADR-040](https://ivanball.github.io/docs/adr/040-authenticated-output-caching-for-public-reads.html)).
  Authorization for both endpoints is enforced server side with
  `[HasPermission(ConferencePermissions.SpeakersManage)]` (`SpeakerLinksController.cs:42`, `:60`,
  [ADR-020](https://ivanball.github.io/docs/adr/020-permission-based-authorization.html)): the client
  sends the bearer token and reports whatever the server decides.

### ActivityDetail

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Activities/ActivityDetail.razor.cs:21` · Level 6 · class (Blazor code-behind)

- **What it is**: the organizer's activity record page. It loads one activity by route id, inline-edits every field except the owning event, and deletes with confirmation (class doc, `:14-18`).
- **Depends on**: [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) (`ActivityDetail.razor:7`), which supplies `PageToken`, `IsEditing`/`IsDirty` and the `BeginEdit`/`EndEdit` transitions plus disposal of its own `CancellationTokenSource`. Also [`IActivityUIService`](#iactivityuiservice) (`:25`), [`IEventLookupService`](#ieventlookupservice) returning [`EventInfo`](#eventinfo) (`:26,66`), [`IToastService`](group-15-common-ui-framework.md#itoastservice) (`:28`), [`ActivityEditModel`](#activityeditmodel) (`:71`), [`ActivityDTO`](group-17-conference-domain.md#activitydto) (`:67`), [`CommittedWriteReload`](#committedwritereload) (`:74`), [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) with [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator) (`:62`), [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (`:197,203`), and [`ConferenceRoutePaths`](#conferenceroutepaths) (`:57,275`), plus the shared `DeleteConfirmation` component (`:78`). Through the base it also uses the load-state pair `BeginLoad()` / `CompleteLoad(generation, result)` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DetailPageBase.cs:48,67`), which drive the protected [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate) property `LoadState` (`DetailPageBase.cs:41`) over a [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard) exposed as `LoadGuard` (`DetailPageBase.cs:34`). Externals: `System.Globalization`, MudBlazor's `MudForm`, and the `IStringLocalizer<ActivityDetail>` from the template.
- **Concept introduced, culture-formatted display and the field that is deliberately not editable.** The detail-page mechanics are the ones [`SpeakerDetail`](#speakerdetail) teaches (load-once guard on `_loadedId`, `:84-93`; edit buffer; confirm-then-delete). This page extends [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) (`ActivityDetail.razor:7`) for the load state, the edit-lifecycle plumbing and the `CancellationTokenSource`; it declares no `IsLoading`, `_cts` or `_isEditing` field of its own, and `StartEditingAsync` and `CancelEditing`/`SaveChangesAsync` call the base's `BeginEdit()` / `EndEdit()` (`:144,155,232`) instead of setting flags directly. Four things are specific here.
  1. **Two computed display properties.** `EventName` (`:37-40`) resolves the activity's `EventId` against the lookup and falls back to the invariant-culture id, so the read-only event line never renders blank. `TimeRange` (`:43-49`) formats the window as one localized sentence by passing the start (`"f"`, full date and time) and the end (`"t"`, short time) rendered in `CultureInfo.CurrentCulture` into the `Text.TimeRange` resource; the joining wording lives in the `.resx`, not in the code, so a locale can reorder or reword the range. `[Rubric §27, Internationalization]` (assesses whether user-visible text and formats follow the request culture, [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)).
  2. **The immutable field on an editable record.** [`ActivityEditModel`](#activityeditmodel) has no event property and re-sends `EventId` from the loaded record, so this form cannot even express a move between events, which is the rule the class doc states (`:15-17`). `[Rubric §24, Forms, Validation & UX Safety]`.
  3. **A stale-response guard on the load, with the outcome stated by the page body.** `LoadAsync` opens with `var (token, generation) = BeginLoad()` (`:98`), which supersedes any load already in flight, puts the base's `LoadState` back to `Loading`, and hands back that load's own token and generation number (`DetailPageBase.cs:48-53`). The fetch result then goes through `CompleteLoad(generation, result)` (`:106`): a superseded generation returns `false` and leaves the page state alone, so a slow response for a previous route id cannot overwrite the record a newer navigation loaded; a current failure sets `LoadState` to `NotFound` or `Failed` (`DetailPageBase.cs:71-83`). The page raises no toast for either: the comment (`:104-105`) records that the body (`DetailLoadStateContent`, with Retry for a failure) states a not-found or failed load. `[Rubric §29, Resilience & Business Continuity]`.
  4. **A committed write whose reload fails.** The page holds a [`CommittedWriteReload`](#committedwritereload) (`:73-74`, tagged M246 in the source). After `UpdateAsync` succeeds the update is committed, so the edit ends even if the re-fetch fails: a failed reload no longer returns early with the form still open. Entering edit mode also goes through the helper (see `StartEditingAsync` below), so a record left stale by a failed reload is re-read before the next edit begins. `[Rubric §19, State Management]`.
  The window check reappears here as `ValidateSchedule` (`:163-185`) with the same three localized keys as [`ActivityCreate`](#activitycreate), so the create and edit paths validate a window identically. They are two copies of the same small method rather than one shared helper, which is the maintenance cost of keeping each page self-contained. `[Rubric §15, Best Practices & Code Quality]`.
- **Walkthrough**
  - `OnInitialized` (`:51-63`): breadcrumbs plus the validation delegate.
  - `OnParametersSetAsync` (`:84-93`, a non-`async` method that returns `Task.CompletedTask` or the `LoadAsync` task directly) then `LoadAsync` (`:95-125`): begin the guarded load (`:98`), fetch with children through the guard's `token` (`:102`), and return unless `CompleteLoad` reports a current success and the value unwraps (`:106-109`), which covers a superseded, not-found or failed load without a toast. It then adopts the activity (`:111`) and hydrates the event lookup once, again through `token` (`:115-119`), with the comment noting that a failed lookup is reported through `NotifyOnFailure` and stops the load exactly as it did when the same failure arrived as an exception (`:113-114`). An `OperationCanceledException` is swallowed (`:121-124`); there is no `finally`, since the base owns the load state.
  - `StartEditingAsync` (`:127-150`): asynchronous. It captures the shown record, then asks `_writeReload.EnsureCurrentAsync` (`:136`) to re-read it through `GetByIdAsync(shown.Id, true, PageToken)` when a prior reload failed, and returns without entering edit mode if no current record comes back. Otherwise it adopts the current record, seeds the edit model from it, clears `_scheduleError` and calls the base's `BeginEdit()` (`:144`). An `OperationCanceledException` is swallowed as the expected disposal case (`:146-149`).
  - `CancelEditing` (`:152-156`): clears `_scheduleError` and calls the base's `EndEdit()` (`:155`) so neither a stale cross-field error nor the unsaved-changes guard can fire after a cancel.
  - `SaveChangesAsync` (`:187-242`): validate the form, run `ValidateSchedule`, post `_model.ToUpdated(Activity)` (`:210`), then re-fetch (`:218`). Save and re-fetch run on the base's `PageToken`, not on the load guard. The reload has two handled outcomes and a silent third. `IsNotFound()` sets `Activity` to null and toasts success (`:219-225`, with the comment recording that this matches the previous null answer). A value is adopted through `_writeReload.TryAdopt(reloaded, Toast, L["Snackbar.SavedRefreshFailed"], out var refreshed)` (`:226`), which refreshes the page and toasts success (`:228-229`). When `TryAdopt` declines, it has already reported the failure with the saved-but-refresh-failed message, and the page keeps the old record. In every case `EndEdit()` runs (`:232`), because the update committed (M246 comment, `:217`).
  - `DeleteActivityAsync` (`:244-273`): confirm through `_deleteConfirm.ShowAsync(Activity.Name)` (`:251`), which answers a plain `bool` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Forms/DeleteConfirmation.razor:24`), return when it is `false` (`:252`), delete, toast, and navigate back to the list.
  - No disposal code remains on the page itself: `DetailPageBase` owns the `CancellationTokenSource` and its guarded `Dispose(bool)` pair, so `ActivityDetail` no longer declares `IDisposable`.
- **Why it's built this way**: an activity is a per-event programme item, so its name, window, order and venue are freely editable while its owning event is not. The re-fetch after save keeps the concurrency token current for the next edit, and handling the reload's not-found branch means a record deleted by someone else mid-edit resolves to the same not-found body the page shows on a bad id: the template maps a loaded state with a null `Activity` to `DetailLoadState.NotFound` (`ActivityDetail.razor:17-20`).
- **Where it's used**: the `/activities/{Id:int}` route gated by `[HasPagePermission(ConferencePermissions.ActivitiesManage)]` (`ActivityDetail.razor:1-2`; see [`HasPagePermissionAttribute`](group-15-common-ui-framework.md#haspagepermissionattribute) and [`ConferencePermissions`](group-17-conference-domain.md#conferencepermissions)), reached from [`ActivityList`](#activitylist) rows and from [`ActivityCreate`](#activitycreate)'s success redirect. It edits the aggregate the [`Activity`](group-17-conference-domain.md#activity) entity models.

---

### ActivityCreate

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Activities/ActivityCreate.razor.cs:17` · Level 9 · class (Blazor code-behind)

- **What it is**: the organizer and content-editor form that schedules an activity, meaning the non-session items on a programme (registration, breaks, receptions, after-parties). It collects the name, the owning event, the start and end of the window as separate date and time pickers, the display order, and an optional off-site venue (class doc, `:11-16`).
- **Depends on**: [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) (`ActivityCreate.razor:8`), which supplies `Toast`, `Form`, `IsSaving`, `IsDirty`, `SaveResult`, `MarkDirty` and `SubmitAsync` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs:24-39,53`) and, through [`CancellablePageBase`](group-15-common-ui-framework.md#cancellablepagebase), the disposal-safe `PageToken` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CancellablePageBase.cs:27`). Also [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions) (`:220`), [`IActivityUIService`](#iactivityuiservice) (`:19`), [`IEventLookupService`](#ieventlookupservice) returning [`EventInfo`](#eventinfo) (`:20,75`), [`ActivityCreateModel`](#activitycreatemodel) (`:78`), [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector) (`:59`), [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) with [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator) (`:39`), [`ConferenceRoutePaths`](#conferenceroutepaths) (`:34,218,222`), and [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (`:205,208`). Externals: `NavigationManager` (`:21`), `TimeProvider` (`:22`), MudBlazor's `MudForm` (bound as `@ref="Form"`) and `BreadcrumbItem`, and the `IStringLocalizer<ActivityCreate>` from the template (`ActivityCreate.razor:7`).
- **Concept introduced, the cross-field rule that lives outside the form.** Every other rule on this page is declared on [`ActivityFormModel`](#activityformmodel) and executed by MudBlazor through the shared `_validate` delegate. The schedule window cannot be: no DataAnnotation states "end after start" across four controls. `ValidateSchedule` (`:173-195`) therefore checks the model's own `HasStart` / `HasEnd` / `StartsAt` / `EndsAt` and puts its message in `_scheduleError` (`:177,183,189`) instead of the form's error list, and the markup renders that string in its own `MudAlert` above the shared error summary (`ActivityCreate.razor:32-35`, summary at `:43`). A cross-field failure therefore reads like every other validation error to the organizer even though `MudForm` knows nothing about it. `[Rubric §24, Forms, Validation & UX Safety]` (assesses whether a form can express only legal input and explains a rejection in place): the check runs as the base's pre-check, after the form validates and before anything is posted (`PreCheckCreate`, `:201-209`; `CreatePageBase.cs:75-80`), and the snackbar quotes the specific message rather than a generic one (`:208`, toasted at `CreatePageBase.cs:78`).
  The second idea is the **two-stage smart default**, which removes the two most common clicks without hiding either field.
  1. The event picker is seeded with [`CurrentEventSelector.SelectCurrentOrNext`](group-17-conference-domain.md#currenteventselector) evaluated over each event's start date, end date and IANA time zone against `TimeProvider.GetUtcNow().UtcDateTime` (`:57-64`), rather than the weaker "auto-select when exactly one exists" rule. The clock is the injected `TimeProvider` (`:22`), not the static `DateTime.UtcNow`, so "current or next" is a dependency a test can control. The event stage uses `??=` (`:57`), so an event already set is kept, and the choice is remembered in `_defaultEventId` (`:65`, field `:88`).
  2. `ApplyEventDateDefaults` (`:147-166`) then seeds **both** date pickers with the selected event's first day (`:154-163`), and re-runs on every event change through `OnEventSelected` (`:131-135`). It remembers the day it last seeded in `_seededDay` (`:141`, set at `:165`), and overwrites a picker only when it is empty or still holds that seeded day (`:155`, `:160`). So an untouched date follows the next event the organizer picks, while a date the organizer chose is kept (doc, `:143-146`). `[Rubric §24, Forms, Validation & UX Safety]`.
  The event lookup is explicitly non-critical (comment, `:48-49`): a failed load leaves the picker empty and the required-event check in `PreCheckCreate` (`:203-206`) guides the user, rather than blocking the page. `[Rubric §29, Resilience & Business Continuity]`.
  The third idea is the **seeded form is not a dirty form**. The defaults above land after the first render and echo back through the pickers' change notifications, so a naive "any change marks dirty" rule would prompt about unsaved changes on a form the user never touched (doc, `:90-95`). The field block raises `OnFieldChanged` (`ActivityFormFields.razor:116,139`; wired at `ActivityCreate.razor:27`) into `OnFormFieldChanged` (`:96-102`), which calls the base's `MarkDirty` only when `IsAsSeeded` (`:108-115`) is false: the event still equals `_defaultEventId`, every text field is empty (`AreTextFieldsEmpty`, `:117-122`), both dates are empty or the seeded day (`IsSeededOrEmpty`, `:124`), both times are unset and the sort order is `0`. Cancel on an untouched form therefore leaves without the `UnsavedChangesGuard` prompt (`ActivityCreate.razor:12`). `[Rubric §24, Forms, Validation & UX Safety]`.
  The fourth idea is the **shared create pipeline**. `CreateActivityAsync` (`:213-220`) is one call to the base's `SubmitAsync`, passing the save (`ActivityService.AddAsync(_model.ToNew(_eventId!.Value), ct)`, `:214`), the success step (toast and navigate, `:217-218`) and `new CreateSubmitOptions { Localizer = L, PreCheck = PreCheckCreate }` (`:220`). The base owns everything the page used to repeat: it ignores a submit with no form or one already saving (`CreatePageBase.cs:61-64`), clears `SaveResult` and validates (`:67-73`), runs the pre-check (`:75-80`), saves on `PageToken` (`:85`), on success clears `SaveResult` and `IsDirty` before calling the success step (`:86-91`), on failure keeps the result for the template's `ErrorSummary` (`ActivityCreate.razor:43`) and toasts it through `NotifyOnFailure` with the page's localizer (`CreatePageBase.cs:94-98`), swallows `OperationCanceledException` (`:102-105`), and always clears `IsSaving` (`:106-109`). The page holds no `CancellationTokenSource` and no dispose code of its own: `CancellablePageBase` cancels and disposes its source exactly once and returns an already-cancelled token after dispose (`CancellablePageBase.cs:16-27`). See [ADR-146](https://ivanball.github.io/docs/adr/146-ui-page-bases-and-list-shell.html). `[Rubric §15, Best Practices & Code Quality]`, `[Rubric §29, Resilience & Business Continuity]`.
- **Walkthrough**
  - `OnInitialized` (`:28-40`): three breadcrumbs, then the validation delegate over `_model` (`:39`).
  - `OnInitializedAsync` (`:42-73`): loads the events through `PageToken` (`:50`), resolves and records the default event (`:57-65`), applies the date defaults (`:67`), and swallows `OperationCanceledException` as the expected disposal or InteractiveAuto transition outcome (`:69-72`, [ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html)).
  - `PreCheckCreate` (`:201-209`): a missing event answers with `ErrorMessages.ValidationError` (`:205`); otherwise `ValidateSchedule` decides, and its specific message is returned on failure (`:208`).
  - `CreateActivityAsync` (`:213-220`): the `SubmitAsync` call above; on success it toasts `Snackbar.Created` and routes to `ConferenceRoutePaths.ActivityDetails(created.Id)` (`:217-218`) using the key the server assigned.
  - `NavigateToList` (`:222`): the Cancel button's target (`ActivityCreate.razor:52`).
- **Why it's built this way**: an activity belongs to exactly one event and its schedule is a window rather than a point, so the form's job is to make the window easy to enter and impossible to invert. Defaulting the event and both dates from the selected conference removes the routine clicks, comparing against those defaults keeps them from counting as edits, and keeping the window check in the page's pre-check lets one message name the actual problem (a missing part versus an inverted window) instead of a generic "invalid form".
- **Where it's used**: the `/activities/create` route gated by `[HasPagePermission(ConferencePermissions.ActivitiesManage)]` (`ActivityCreate.razor:1-2`; permission constant at `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Authorization/ConferencePermissions.cs:39`, see [`HasPagePermissionAttribute`](group-15-common-ui-framework.md#haspagepermissionattribute) and [`ConferencePermissions`](group-17-conference-domain.md#conferencepermissions)), reached from [`ActivityList`](#activitylist)'s create button; on success it hands off to [`ActivityDetail`](#activitydetail).
- **Caveats / not-in-source**: `StartsAt` and `EndsAt` compose local `DateTime` values from the pickers with no time-zone conversion, even though the event's `TimeZone` is available on [`EventInfo`](#eventinfo) and is used for the default-event choice. How the posted `StartTime` and `EndTime` are interpreted downstream is decided by the command handler, not by this page.

---

### ActivityList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Activities/ActivityList.razor.cs:19` · Level 10 · class (Blazor code-behind)

- **What it is**: the organizer and content-editor browse page for activities: a server-paged `MudDataGrid` with a name search, start-time, venue and display-order columns, an event filter, a mobile card layout, and delete-with-confirmation (class doc, `:13-18`).
- **Depends on**: extends [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) closed over [`ActivityDTO`](group-17-conference-domain.md#activitydto) (`:19`), which itself extends [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) and supplies `Toast`, `IsMobile`, `LoadServerDataAsync`, `MobilePageFetcher`, `ReloadActiveLayoutAsync`, the event lookup and the persisted event filter. It injects [`IActivityUIService`](#iactivityuiservice) (`:24`) and renders inside a [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem) (`_shell`, `:27`; markup at `ActivityList.razor:10`), which owns the grid, the [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem), the delete dialog and the inline retry. It also uses [`ListPageActions`](group-15-common-ui-framework.md#listpageactions) (`:78`), [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (`:84`), [`ConferenceRoutePaths`](#conferenceroutepaths) (`:87-88`), and [`Result<T>`](group-01-result-error-handling.md#result) as the fetch's return type (`:55,71`).
- **Concept introduced, the event-filtered list page as a thin override set.** Once the base class owns the event lookup, the persisted `eventId` filter and the current-or-next default, and the shell owns the layouts, a list page is reduced to a handful of small overrides, and this page is the clearest place to read them.
  - `SavePageFilters` / `RestorePageFilters` (`:36-40`) persist only the page's **own** filter, the search string; the event choice is the base's business.
  - `ReloadForEventFilterAsync` (`:45`) tells the base how to refresh this page, which here means "reload whichever layout is on screen" through the base's `ReloadActiveLayoutAsync(_shell?.MobileList)` (`:42-43`; `MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs:1879`).
  - `ApplyFilters` (`:62-67`) adds the search term as a `contains` filter on `Name` and then calls the base's `ApplyEventFilter` (`:66`), which adds `EventId` equals when a scope is selected (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Common/EventFilteredListPageBase.cs:216-220`). For activities that key needs no special handling: `EventId` is a real Activity column, so it travels straight through the generic filter pipeline (class doc, `:15-16`). Contrast [`SpeakerList`](#speakerlist).
  - `GridRef` and `MobileListRef` (`:28-29`) hand the base the shell's `Grid` and `MobileList` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Lists/ListPageShell.razor.cs:153,156`), each null while the other layout is rendered.
  `[Rubric §15, Best Practices & Code Quality]` (assesses whether shared behavior is factored rather than repeated) and `[Rubric §1, SOLID]`: the base defines the algorithm, the page supplies the varying steps ([ADR-146](https://ivanball.github.io/docs/adr/146-ui-page-bases-and-list-shell.html)).
  The **startup race** is now solved entirely in the base: every fetch the base runs, grid or mobile, awaits `OnBeforeFetchAsync` first (`DataGridListPageBase.cs:1077,1121`), which `EventFilteredListPageBase` overrides to wait for the event load (`EventFilteredListPageBase.cs:213`), because the grid's first `ServerData` call can run ahead of initialization and `ApplyFilters` reads the selected event (in-code comment, `:53-54`). The page no longer awaits anything itself.
  Both layouts share **one fetch**, `FetchActivitiesAsync` (`:55-57`): the grid passes it to `LoadServerDataAsync` (`:59-60`) and the phone list gets it wrapped by `MobilePageFetcher` (`:71-72`). What is specific to activities is the **mobile sort**: `FetchMobilePage` pins `"StartTime"` with the default ascending direction (`:72`; `DataGridListPageBase.cs:1101-1117`) because, as the comment says, the programme reads chronologically (`:70`), while the desktop grid lets the organizer re-sort any sortable column. The two layouts share filters and a data contract but not ordering. `[Rubric §22, Responsive & Cross-Browser]`: one DTO feeds the desktop grid and the mobile infinite-scroll list, switched on the base's `IsMobile`. `[Rubric §12, Performance & Scalability]`: paging, searching, sorting and filtering all happen server-side.
- **Walkthrough**
  - `FormatStartTime` (`:34`): the grid's start-time cell rendered in the viewer's culture (`"g"`, short date plus short time). `[Rubric §27, Internationalization]`.
  - `OnSearchChanged` (`:47-51`): store the term, reload the active layout.
  - `LoadServerData` (`:59-60`): hand the base the shared fetch and `ApplyFilters`.
  - `FetchMobilePage` (`:71-72`): the same fetch and filters through `MobilePageFetcher`, with the chronological sort pinned.
  - `OnMobileCardClick` (`:74`): a card opens the activity's detail page.
  - `DeleteActivityAsync` (`:77-85`): delegates the whole confirm, delete, toast and reload sequence to [`ListPageActions`](group-15-common-ui-framework.md#listpageactions), passing the shell's `DeleteDialog` (`:79`), the activity name, the delete call, the success message and the reload.
  - `NavigateToCreate` / `NavigateToDetails` (`:87-88`): route constants, never literals. `[Rubric §25, Navigation & Information Architecture]`.
  - The inline error state's retry is the shell's own `RetryAsync` (`ListPageShell.razor.cs:171`), so the page declares none.
- **Why it's built this way**: an organizer works one conference at a time, so scoping to an event is the default rather than an option, and the base class makes that scoping identical on every list page in the module; the shell keeps the layout markup identical too.
- **Where it's used**: the `/activities` route gated by `[HasPagePermission(ConferencePermissions.ActivitiesManage)]` (`ActivityList.razor:1-2`), linking on to [`ActivityCreate`](#activitycreate) and [`ActivityDetail`](#activitydetail).

---

### ConferenceCategoryItemEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Categories/ConferenceCategoryItemEditModel.cs:19` · Level 2 · class (sealed form model)

- **What it is**: the one-field form model behind the inline "add category item" form that
  [`ConferenceCategoryItemsPanel`](#conferencecategoryitemspanel) hosts. It carries a single `Name`
  property and the rules that property must satisfy.
- **Depends on**: [`CategoryItemDTO`](group-17-conference-domain.md#categoryitemdto) for the length cap
  (`.../Pages/ConferenceCategory/ConferenceCategoryItemEditModel.cs:2,30`); `System.ComponentModel.DataAnnotations`.
  It is consumed through [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator).
- **Concept introduced, the page form model as the single declaration of a form's rules.** Every editable
  surface in this unit follows the same three-part arrangement, and this is the smallest instance of it,
  so it is the clearest place to read the mechanism.
  1. **The rules live on a plain C# model, as DataAnnotations.** `[Required(ErrorMessage = NameRequiredKey)]`
     and `[MaxLength(CategoryItemDTO.NameMaxLength, ErrorMessage = "Validation.NameMaxLength")]` sit on the
     `Name` property (lines 29-31). The cap is not a literal: it reads `CategoryItemDTO.NameMaxLength`,
     which is `500` and is declared once on the DTO
     (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Categories/CategoryItemDTO.cs:16`),
     so the client cap and the contract cap cannot drift.
  2. **The markup bridges to those rules instead of restating them.** The panel builds one delegate with
     `ModelValidation.For(_model, new DataAnnotationsModelValidator(L))`
     (`.../Pages/ConferenceCategory/ConferenceCategoryItemsPanel.razor.cs:57`) and hands it to the field's
     `Validation` parameter (`.../Pages/ConferenceCategory/ConferenceCategoryItemsPanel.razor:30`).
     MudBlazor invokes that delegate with `(model, member path)` and the model's own annotations decide the
     outcome (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Validation/ModelValidation.cs:43-49`), so one
     delegate serves every field on the form and no rule is written twice.
  3. **Every `ErrorMessage` is a resource key, not a sentence.** `NameRequiredKey` is the constant
     `"Validation.NameRequired"` (line 26), and the localizing validator resolves the key at render time
     ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)). The constant exists so the
     model's `[Required]` rule and the field's `RequiredError` affordance quote the *same* key rather than
     two copies of one string literal (lines 21-25).
  `[Rubric §24, Forms, Validation & UX Safety]` (assesses whether a form's rules are declared once and
  enforced before submit): the annotation is the only declaration, and the field renders its asterisk and
  message from it. `[Rubric §15, Best Practices & Code Quality]` (assesses whether a change has one landing site):
  raising the item-name cap is a one-line DTO edit that the model, the input's `MaxLength`, and the
  character counter all inherit. `[Rubric §27, Internationalization]`: the message is a key, so the wording
  is a resource concern rather than a code concern.
- **Walkthrough**
  - `NameRequiredKey` (line 26): the shared resource key described above.
  - `Name` (line 31): `string` initialized to `string.Empty`, so a fresh model binds cleanly to a text
    field, carrying the required and max-length rules (lines 29-30).
- **Why it's built this way**: there is no standalone item-creation page to mirror, so unlike its siblings
  this model has no abstract base and no `ToNew` (the doc comment says so explicitly, lines 6-18). The
  panel builds the [`CategoryItemDTO`](group-17-conference-domain.md#categoryitemdto) itself. The sort
  order is a plain numeric field with nothing to validate, so it stays on the panel rather than joining
  the model.
- **Where it's used**: held as the private `_model` of
  [`ConferenceCategoryItemsPanel`](#conferencecategoryitemspanel)
  (`.../Pages/ConferenceCategory/ConferenceCategoryItemsPanel.razor.cs:36`), reset on every "add item"
  click (line 62) and read when the new item is posted (line 87).

### PartnerFormModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Partners/PartnerFormModel.cs:18` · Level 2 · class (abstract base form model)

- **What it is**: the editable partner fields shared by the create page and the detail page's inline
  editor: name, description, logo URL, website URL, partner type, and display order.
- **Depends on**: [`PartnerDTO`](group-17-conference-domain.md#partnerdto) for the four length caps
  (lines 35,39,44,49) and [`AbsoluteUrlAttribute`](group-15-common-ui-framework.md#absoluteurlattribute)
  for the two URL fields (lines 43,48). `PartnerType` (its default of `PartnerType.Community`, line 56).
  Its subclasses are [`PartnerCreateModel`](#partnercreatemodel) and
  [`PartnerEditModel`](#partnereditmodel).
- **Concept introduced**: none new. This is the partner-side instance of the shared-base form model
  taught on [`ConferenceCategoryFormModel`](#conferencecategoryformmodel) and
  [`QuestionFormModel`](#questionformmodel): the create and edit pages bind one type so neither form can
  add a rule the other lacks. `[Rubric §24, Forms, Validation & UX Safety]` and
  `[Rubric §15, Best Practices & Code Quality]` apply for the same reasons.
- **Walkthrough**
  - `NameRequiredKey` (line 31): the resource key `"Error.NameRequired"`, quoted by `Name`'s
    `[Required]` (line 34) and, per the doc comment (lines 27-30), by the field's `RequiredError`.
  - `Name` (line 36): required, capped at `PartnerDTO.NameMaxLength`.
  - `Description` (line 40): optional, capped at `PartnerDTO.DescriptionMaxLength`.
  - `LogoUrl` (line 45) and `WebsiteUrl` (line 50): optional, each validated by
    `[AbsoluteUrl(ErrorMessage = "Error.AbsoluteUrl")]` plus its own `PartnerDTO` length cap. Unlike
    `Name` and `Description`, these two fields carry a format rule as well as a length rule.
  - `PartnerType` (line 56): defaults to `PartnerType.Community`, the doc comment explaining that this
    is deliberately harmless because, unlike a sponsorship tier, a partner type carries no commercial
    weight (lines 52-55).
  - `Sort` (line 59): plain `int`, display order within the partner type.
- **Why it's built this way**: the same anti-drift argument as
  [`ConferenceCategoryFormModel`](#conferencecategoryformmodel): one field block, bound by both
  consuming pages, cannot fall out of sync with itself.
- **Where it's used**: base of [`PartnerCreateModel`](#partnercreatemodel) and
  [`PartnerEditModel`](#partnereditmodel); bound by [`PartnerCreate`](#partnercreate) and
  [`PartnerDetail`](#partnerdetail) through their respective model fields.

### PublicAiAssistant

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.AiAssistant` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/AiAssistant/PublicAiAssistant.razor.cs:20` · Level 2 · class (Blazor code-behind)

- **What it is**: the public "use the schedule in your AI assistant" page (ADR-138, doc comment lines
  9-14). It shows the Conference MCP server's URL with a copy button, the setup steps for Claude Desktop,
  Claude Code and ChatGPT connectors, the server's six read-only tools in plain words, and a privacy line.
  It is anonymous because the MCP endpoint itself is anonymous and serves public schedule data only.
- **Depends on**: `IConfiguration` (line 49) for the URL,
  [`IClipboardService`](group-26-device-capability-layer.md#iclipboardservice) (line 51) for the copy,
  [`IToastService`](group-15-common-ui-framework.md#itoastservice) (line 53) and
  [`ToastSeverity`](group-15-common-ui-framework.md#toastseverity) (line 101) for the outcome. Externals:
  Blazor (`ComponentBase`, `[Inject]`, `OnInitialized`), `IDisposable`, MudBlazor cards and buttons, and the
  `IStringLocalizer<PublicAiAssistant>` the template injects as `L`
  (`.../Pages/Public/AiAssistant/PublicAiAssistant.razor:4`).
- **Concept introduced, a discovery page driven by configuration.** The page owns no data; it explains how
  to point an external AI assistant at an endpoint whose address differs per environment.
  1. **The URL is configuration, never a literal.** `ServerUrlKey` is the constant `"Mcp:ServerUrl"`
     (line 28), read once in `OnInitialized` (line 71). The remarks (lines 15-19) record where the value
     comes from on each head: the Web head reads its own settings and forwards the value to the
     WebAssembly client through `/client-config`, and the MAUI head embeds the production value, so each
     environment shows its own gateway's `/mcp`. A missing value degrades rather than breaks: the card
     renders `ServerUrl.Unavailable` (`.../PublicAiAssistant.razor:20-23`), `CopyUrlAsync` returns early
     (lines 91-94), and `ClaudeCodeCommand` (lines 58-59) falls back to a `<url>` placeholder inside
     `claude mcp add --transport http adc ...`, the command rendered at
     `.../PublicAiAssistant.razor:54`.
  2. **The tool list is resource keys, not text.** `ToolKeys` (lines 33-41) holds the six keys
     (`Tools.ListEvents` through `Tools.NowNext`) in the order the MCP server declares its tools, and the
     markup renders each through `L` (`.../PublicAiAssistant.razor:69-74`).
     `[Rubric §27, Internationalization]`: every heading, step, tool description and toast reads through
     `L`.
  3. **The copy is cancelled when the page goes away.** A private `CancellationTokenSource` (line 43) is
     read through `LifetimeToken` (`_cts.LifetimeToken()`, line 63), whose comment (lines 61-62) records
     why: reading `Token` off a disposed source throws, and `Dispose(bool)` (lines 73-87) cancels before
     it disposes. `CopyUrlAsync` (lines 89-107) passes that token to `SetTextAsync` (line 98), shows
     `Snackbar.Copied` as a success or `Snackbar.CopyFailed` as a warning from the returned flag
     (lines 99-101), and ignores `OperationCanceledException` (lines 103-106). The page derives from
     `ComponentBase` directly (line 20), so it carries this pattern itself rather than inheriting it.
     `[Rubric §23, Front-End Performance & Rendering]`.
  `[Rubric §11, Security]`: the route carries `@attribute [AllowAnonymous]`
  (`.../PublicAiAssistant.razor:3`), and the type is named in the anonymous allowlist checked by
  `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Api/AnonymousEndpointTests.cs:134`, so making
  another page anonymous is a reviewed change rather than a silent one.
- **Walkthrough**
  - `Title` (line 55): the localized page title.
  - `OnInitialized` (line 71): the only lifecycle override; it reads `ServerUrlKey` into `_serverUrl`
    (line 45).
  - Markup: four cards (URL and copy button, setup steps per assistant, the tools, the privacy line;
    `.../PublicAiAssistant.razor:12-88`), each card heading rendered as an `h2` and each assistant's
    heading as an `h3` (lines 16,45,49), the copy button with its own `aria-label` (line 31), and
    `data-testid` hooks on the URL, copy button, command, tool list and privacy text
    (lines 28,32,54,69,86) for `PublicAiAssistantTests`.
- **Why it's built this way**: the MCP server's address is a deployment fact, so the page reads it from
  configuration on every head instead of carrying one gateway's address into every environment; and the
  tool list lives in resources so the page can describe the server in each supported culture without code
  changes.
- **Where it's used**: the `/conference/ai-assistant` route (`.../PublicAiAssistant.razor:1`), named as
  [`ConferenceRoutePaths`](#conferenceroutepaths)`.PublicAiAssistant`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/ConferenceRoutePaths.cs:55`) and reached
  from the `Nav.AiAssistant` menu entry that [`ConferenceUIModule`](#conferenceuimodule) registers
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/ConferenceUIModule.cs:67`). Covered by
  `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Public/PublicAiAssistantTests.cs`.

### ConferenceCategoryFormModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Categories/ConferenceCategoryFormModel.cs:24` · Level 3 · class (abstract base form model)

- **What it is**: the editable conference-category fields shared by the create page and the detail page's
  inline editor: the title with its rules, the display order, and the optional type discriminator.
- **Depends on**: [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto) for the
  title cap (lines 2,35). Its subclasses are
  [`ConferenceCategoryCreateModel`](#conferencecategorycreatemodel) and
  [`ConferenceCategoryEditModel`](#conferencecategoryeditmodel).
- **Concept introduced**: none new. This is the category-side twin of
  [`QuestionFormModel`](#questionformmodel); read that section for the shared-base rationale, and
  [`ConferenceCategoryItemEditModel`](#conferencecategoryitemeditmodel) for the annotations-to-MudBlazor
  bridge. `[Rubric §24, Forms, Validation & UX Safety]` and `[Rubric §15, Best Practices & Code Quality]` apply for the
  same reasons.
- **Walkthrough**
  - `CategoryTitleRequiredKey` (line 31): the resource key `"Validation.TitleRequired"`, quoted by the
    model's `[Required]` (line 34) and by the field's `RequiredError`
    (`.../Pages/ConferenceCategory/ConferenceCategoryFormFields.razor:18`).
  - `CategoryTitle` (line 36): required and capped at `ConferenceCategoryDTO.TitleMaxLength`, which is
    `255` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Categories/ConferenceCategoryDTO.cs:17`).
    The name is deliberate and the doc comment says why (line 33): a property named `Title` on a page
    class would read as the page title, and the pages already expose a localized `Title`.
  - `Sort` (line 39) and `Type` (line 42): plain properties with no annotation. `Type` is nullable and
    optional (for example `"session"` or `"speaker"`); its input caps itself at
    `ConferenceCategoryDTO.TypeMaxLength` in markup
    (`.../Pages/ConferenceCategory/ConferenceCategoryFormFields.razor:23`) rather than through an
    annotation.
- **Why it's built this way**: the same anti-drift argument as [`QuestionFormModel`](#questionformmodel).
  The shared `ConferenceCategoryFormFields` component takes this type as its `Model`
  (`.../Pages/ConferenceCategory/ConferenceCategoryFormFields.razor:28`), so both consuming pages render
  the identical field block and neither can add a rule the other lacks.
- **Where it's used**: base of [`ConferenceCategoryCreateModel`](#conferencecategorycreatemodel) and
  [`ConferenceCategoryEditModel`](#conferencecategoryeditmodel); bound by
  [`ConferenceCategoryCreate`](#conferencecategorycreate)
  (`.../Pages/ConferenceCategory/ConferenceCategoryCreate.razor:23`) and
  [`ConferenceCategoryDetail`](#conferencecategorydetail)
  (`.../Pages/ConferenceCategory/ConferenceCategoryDetail.razor:34`).

### PartnerCreateModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Partners/PartnerCreateModel.cs:10` · Level 3 · class (sealed form model)

- **What it is**: the form model for the partner-creation page. It adds nothing to
  [`PartnerFormModel`](#partnerformmodel) except the shape of the post.
- **Depends on**: [`PartnerFormModel`](#partnerformmodel) (base) and
  [`PartnerDTO`](group-17-conference-domain.md#partnerdto); `EventIdentifierType` (the module's
  identifier-type alias).
- **Concept introduced**: none new. `ToNew` is the mapping-on-the-model idea introduced on
  [`QuestionCreateModel`](#questioncreatemodel).
- **Walkthrough**
  - `ToNew(EventIdentifierType eventId)` (lines 18-29) builds a
    [`PartnerDTO`](group-17-conference-domain.md#partnerdto) with `Id = default` (line 21) plus the five
    entered values, stamped with the caller-supplied `eventId`. Unlike
    [`ConferenceCategoryCreateModel.ToNew`](#conferencecategorycreatemodel), the owning event is not on
    the model itself: it is chosen on the create page and passed in, because the page holds the event
    picker's selected value, not the form.
- **Why it's built this way**: keeping the create model empty apart from `ToNew` mirrors
  [`ConferenceCategoryCreateModel`](#conferencecategorycreatemodel): every field a reader could look for
  is on the shared base.
- **Where it's used**: the `_model` field of [`PartnerCreate`](#partnercreate), read at the post.

### PartnerEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Partners/PartnerEditModel.cs:10` · Level 3 · class (sealed form model)

- **What it is**: the edit buffer for the inline partner editor on the detail page: it loads from the
  fetched partner and projects back onto an updated DTO.
- **Depends on**: [`PartnerFormModel`](#partnerformmodel) (base) and
  [`PartnerDTO`](group-17-conference-domain.md#partnerdto).
- **Concept introduced**: none new. The load-into-buffer and `RowVersion` round-trip mechanics are
  taught on [`QuestionEditModel`](#questioneditmodel). `[Rubric §8, Data Architecture]`: `ToUpdated`
  carries `RowVersion = partner.RowVersion` (line 37 of the source), so the partner edit participates in
  optimistic concurrency ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)),
  the same as the category edit and unlike the category's item edits.
- **Walkthrough**
  - `LoadFrom(PartnerDTO partner)` (lines 14-24): null-guards, then copies `Name`, `PartnerType`, `Sort`,
    `Description`, `LogoUrl`, and `WebsiteUrl` onto the form fields.
  - `ToUpdated(PartnerDTO partner)` (lines 32-48): null-guards, then rebuilds the DTO with the loaded
    `Id`, `RowVersion`, and `EventId` alongside the edited name, type, logo, description, website, and
    sort.
- **Why it's built this way**: the shared-base split lets the edit form reuse every validation rule the
  create form declares, and `ToUpdated` is the one place identity, concurrency token, and the owning
  event are carried forward from the loaded record rather than re-entered.
- **Where it's used**: the `_model` field of [`PartnerDetail`](#partnerdetail), loaded at `StartEditing`
  and read at the save.

### ConferenceCategoryCreateModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Categories/ConferenceCategoryCreateModel.cs:10` · Level 4 · class (sealed form model)

- **What it is**: the form model for the category-creation page. It adds nothing to
  [`ConferenceCategoryFormModel`](#conferencecategoryformmodel) except the shape of the post.
- **Depends on**: [`ConferenceCategoryFormModel`](#conferencecategoryformmodel) (base) and
  [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto).
- **Concept introduced**: none new. `ToNew` is the mapping-on-the-model idea introduced on
  [`QuestionCreateModel`](#questioncreatemodel).
- **Walkthrough**
  - `ToNew()` (lines 17-24) builds a [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto)
    with `Id = default` (line 20) plus the three entered values. Note the contrast with
    [`QuestionCreateModel.ToNew`](#questioncreatemodel), which takes an id: a category leaves identity
    assignment entirely to the server, and the page navigates on the id read back from the response.
    `[Rubric §8, Data Architecture]` (assesses a deliberate identity strategy): the two entities in this
    unit make opposite choices, and each is visible right here in the mapping method.
- **Why it's built this way**: keeping the create model empty apart from `ToNew` is the point. Every field
  a reader could look for is on the shared base, which is the same base the detail page's editor binds, so
  the two forms cannot drift apart (doc comment, lines 5-9).
- **Where it's used**: the `_model` field of [`ConferenceCategoryCreate`](#conferencecategorycreate)
  (`.../Pages/ConferenceCategory/ConferenceCategoryCreate.razor.cs:39`), read at the post (line 67).

### ConferenceCategoryEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Categories/ConferenceCategoryEditModel.cs:11` · Level 4 · class (sealed form model)

- **What it is**: the edit buffer for the inline category editor on the detail page: it loads from the
  fetched category and projects back onto an updated DTO.
- **Depends on**: [`ConferenceCategoryFormModel`](#conferencecategoryformmodel) (base) and
  [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto).
- **Concept introduced**: none new. The load-into-buffer and `RowVersion` round-trip mechanics are taught
  on [`QuestionEditModel`](#questioneditmodel). `[Rubric §8, Data Architecture]`: `ToUpdated` carries
  `RowVersion = category.RowVersion` (line 37), so the category edit participates in optimistic
  concurrency ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)). Worth
  contrasting with the item edits in [`ConferenceCategoryItemsPanel`](#conferencecategoryitemspanel),
  which carry no token.
- **Walkthrough**
  - `LoadFrom(ConferenceCategoryDTO category)` (lines 15-22): null-guards, then copies `Title` into
    `CategoryTitle`, plus `Sort` and `Type`.
  - `ToUpdated(ConferenceCategoryDTO category)` (lines 30-42): null-guards, then rebuilds the DTO with the
    loaded `Id` and `RowVersion` and the edited title, sort, and type.
- **Why it's built this way**: the class doc records the deliberate omission (lines 5-10): the category
  items are absent from this model because they are edited in their own panel, not in this form. That is
  what lets the page's save path be a single `UpdateAsync` with no child reconciliation.
- **Where it's used**: the `_model` field of [`ConferenceCategoryDetail`](#conferencecategorydetail)
  (`.../Pages/ConferenceCategory/ConferenceCategoryDetail.razor.cs:53`), loaded at `StartEditing`
  (line 108) and read at the save (line 129).

### ConferenceCategoryCreate

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Categories/ConferenceCategoryCreate.razor.cs:9` · Level 5 · class (Blazor code-behind)

- **What it is**: the organizer's category-creation form. It renders the shared field block over a
  [`ConferenceCategoryCreateModel`](#conferencecategorycreatemodel), posts one
  [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto) through the UI service,
  and redirects to the detail page for the record it just made.
- **Depends on**: extends [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase)
  (`.../Pages/Categories/ConferenceCategoryCreate.razor:8`), which itself extends
  [`CancellablePageBase`](group-15-common-ui-framework.md#cancellablepagebase);
  [`IConferenceCategoryUIService`](#iconferencecategoryuiservice) (line 11),
  [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions) (line 48),
  [`ConferenceRoutePaths`](#conferenceroutepaths) (lines 24,46,50),
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator)
  (line 29). The toast service, the `Form`, `IsSaving`, `IsDirty`, `SaveResult` and `MarkDirty` all come
  from the base. Externals: Blazor (`[Inject]`, `NavigationManager`, `OnInitialized`), MudBlazor
  (`MudForm`, `BreadcrumbItem`, `Icons.Material.Filled.Home`), the shared `UnsavedChangesGuard` and
  `ErrorSummary` components from `MMCA.Common.UI`, and the `IStringLocalizer<ConferenceCategoryCreate>`
  the template injects as `L`.
- **Concept introduced, the create-page shape and its three safety rails.** This is the smallest create
  form in the group, which makes it the clearest place to read the shape the others repeat. The page
  declares only its fields, its save call and its success step; the three rails live once in
  `CreatePageBase.SubmitAsync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs:53-110`), which
  `CreateCategoryAsync` calls (lines 41-48).
  1. **Validate before you mutate.** `SubmitAsync` ignores a submit while one is in flight
     (`CreatePageBase.cs:61`), clears `SaveResult` (`CreatePageBase.cs:67`), validates the form and
     returns with a warning toast when it is invalid (`CreatePageBase.cs:68-73`), all before the service
     call. The server validates again; this pass keeps a round trip off the wire and puts the message next
     to the field. Errors are then collapsed and localized once by the shared `ErrorSummary`
     (`.../Pages/Categories/ConferenceCategoryCreate.razor:36`), whose comment (lines 30-35) records why
     de-duplication is needed: MudBlazor runs a field's annotations through `For` as well as through the
     shared delegate, so one empty field can report the same rule twice. `[Rubric §24, Forms, Validation &
     UX Safety]`. A failed save is kept on `SaveResult` (`CreatePageBase.cs:94`) for that summary and
     toasted through `NotifyOnFailure` with the page's localizer (`CreatePageBase.cs:95-98`, the
     localizer passed as `new CreateSubmitOptions { Localizer = L }` at line 48), so the wording survives
     a snackbar timing out while the user is still reading the form (the comment at lines 39-40).
  2. **Dirty tracking that cannot block its own redirect.** Every field change raises the base's
     `MarkDirty()` (wired through the field block's `OnFieldChanged`,
     `.../Pages/Categories/ConferenceCategoryCreate.razor:26`) and the markup mounts
     `<UnsavedChangesGuard IsDirty="IsDirty" IsDirtyAccessor="() => IsDirty" />`
     (`.../Pages/Categories/ConferenceCategoryCreate.razor:12`). The accessor is the load-bearing half:
     the guard prefers the live accessor over the parameter snapshot, because clearing the flag and
     calling `NavigateTo` without an intervening render would otherwise still prompt. On success the base
     clears `IsDirty` (`CreatePageBase.cs:89`) **before** it runs the page's success step
     (`CreatePageBase.cs:90`), which is where the navigation happens.
  3. **Cancel on disposal.** The save delegate receives the base's `PageToken`
     (`CreatePageBase.cs:85`), defined on `CancellablePageBase` as `_cts.LifetimeToken()`
     (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CancellablePageBase.cs:27`) rather than
     `_cts.Token`, because reading `Token` off a disposed source throws `ObjectDisposedException`; a save
     that resumes after disposal gets a cancelled token instead. `SubmitAsync` treats
     `OperationCanceledException` as a quiet `false` (`CreatePageBase.cs:102-105`), the expected teardown
     or InteractiveAuto render-mode transition outcome
     ([ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html)).
     `[Rubric §23, Front-End Performance & Rendering]`: an abandoned form does not keep a response alive
     for a component that no longer exists.
  `[Rubric §11, Security]` (assesses authorization at the boundary the user actually reaches): the route
  carries `@attribute [HasPagePermission(ConferencePermissions.CategoriesManage)]`
  (`.../Pages/Categories/ConferenceCategoryCreate.razor:2`), a permission check rather than a role name
  (see [`ConferencePermissions`](group-17-conference-domain.md#conferencepermissions)).
  `[Rubric §27, Internationalization]`: every label, breadcrumb, and toast reads through `L`.
- **Walkthrough**
  - `OnInitialized` (lines 18-30) builds the Home / Categories / Create breadcrumb trail (lines 21-26) and
    then builds the validation delegate once (line 29), so the bridge is created per page instance rather
    than per render.
  - The page's own form state is two fields: the `_model` (line 33) and the `_validate` delegate
    (line 37). The captured `MudForm` is the base's `Form`, bound with `@ref="Form"`
    (`.../Pages/Categories/ConferenceCategoryCreate.razor:24`).
  - `CreateCategoryAsync` (lines 41-48) is one `SubmitAsync` call: the save posts `_model.ToNew()` with
    the token the base supplies (line 42), and the success step toasts `Snackbar.Created` (line 45) and
    redirects to `ConferenceRoutePaths.ConferenceCategoryDetails(created.Id)` using the id the server
    returned (line 46). The base's `finally` always clears `IsSaving` (`CreatePageBase.cs:106-109`), so a
    failed save leaves the create and cancel buttons enabled (both bound to `Disabled="IsSaving"`,
    `.../Pages/Categories/ConferenceCategoryCreate.razor:41,43`) rather than a stuck spinner.
  - `NavigateToList` (line 50) is the cancel action, routed through
    [`ConferenceRoutePaths`](#conferenceroutepaths) rather than a literal.
    `[Rubric §25, Navigation & Information Architecture]`: every route in the module is a named constant in
    one file.
- **Why it's built this way**: one create shape repeated per entity keeps the organizer's mental model
  constant (fill, validate, save, land on the new record) while each page varies only in the fields it
  collects. With the fields declared once on
  [`ConferenceCategoryFormModel`](#conferencecategoryformmodel) and the submit rails declared once on
  [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase), the page is left with its route,
  its model, its save call and its success step.
- **Where it's used**: the `/conferencecategories/create` route
  (`.../Pages/Categories/ConferenceCategoryCreate.razor:1-2`), reached from
  [`ConferenceCategoryList`](#conferencecategorylist)'s create button; on success it hands off to
  [`ConferenceCategoryDetail`](#conferencecategorydetail).

### ConferenceCategoryDetail

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Categories/ConferenceCategoryDetail.razor.cs:19` · Level 5 · class (Blazor code-behind)

- **What it is**: the container half of the organizer's category console. It loads one
  [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto) with its children by
  route id, runs the inline category editor and the delete flow, and hosts the item panel that owns the
  child-entity CRUD.
- **Depends on**: [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) (via `@inherits`,
  `.../Pages/Categories/ConferenceCategoryDetail.razor:3`) for `BeginLoad`, `CompleteLoad`, `LoadState`,
  `PageToken`, `BeginEdit` and `EndEdit`,
  [`IConferenceCategoryUIService`](#iconferencecategoryuiservice) (line 23),
  [`IToastService`](group-15-common-ui-framework.md#itoastservice) (line 25),
  [`ConferenceCategoryEditModel`](#conferencecategoryeditmodel) (line 52),
  [`CommittedWriteReload`](#committedwritereload) (line 55),
  [`ConferenceCategoryItemsPanel`](#conferencecategoryitemspanel)
  (`.../Pages/Categories/ConferenceCategoryDetail.razor:74`),
  [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions) for `NotifyOnFailure`
  (lines 141,183),
  [`ConferenceRoutePaths`](#conferenceroutepaths) (lines 39,200), and
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (line 131). Externals: MudBlazor
  `MudForm`, plus the `UnsavedChangesGuard`, `DetailLoadStateContent`, `ErrorSummary`, and
  `DeleteConfirmation` components from `MMCA.Common.UI`
  (`.../Pages/Categories/ConferenceCategoryDetail.razor:13,20,45,83`).
- **Concept introduced, the container/presentational split of a parent-with-children editor.** The class
  doc states the division (lines 14-18): this page owns the loaded aggregate, the inline category editor,
  and the delete flow; the item CRUD lives in the presentational
  [`ConferenceCategoryItemsPanel`](#conferencecategoryitemspanel), which reloads the aggregate itself and
  hands the refreshed copy back through a callback that this page adopts in one line
  (`OnCategoryReloaded`, line 198). The page therefore has exactly one mutation entry point for child data
  and no child-collection logic at all. `[Rubric §18, UI Architecture & Component Design]` (assesses
  decomposition) and `[Rubric §19, State Management & Data Flow]` (assesses single ownership of state): the
  category has one owner (this page) and one place it can be replaced.
  Four further mechanisms are worth reading.
  - **Load once on parameters.** The route `Id` is a typed `ConferenceCategoryIdentifierType` parameter
    (line 27), so there is no string parse; `OnParametersSetAsync` compares it against `_loadedId`
    (lines 66-69) and returns the `LoadAsync` task directly (line 72), so a re-render does not refetch.
  - **The load state belongs to the base, not the page.** `LoadAsync` opens with `BeginLoad()` (line 78)
    and hands the fetch result to `CompleteLoad(generation, result)` (line 86), which records `Loaded`,
    `NotFound`, or `Failed` on the base's `LoadState` and drops a superseded response
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DetailPageBase.cs:67`). The page adopts
    the category only when that call answers `true`. A not-found or failed load raises no toast: the
    comment at lines 84-85 states that the page body (`DetailLoadStateContent`,
    `.../Pages/Categories/ConferenceCategoryDetail.razor:20`) states it, with Retry for a failure.
    `[Rubric §29, Resilience & Business Continuity]`: not-found and failed are distinct rendered states.
  - **Refetch, do not patch.** A successful update is followed by a fresh `GetByIdAsync` (line 146) and the
    page renders the server's answer. That costs one extra read and removes an entire class of drift
    between what was saved and what is shown.
  - **A committed save ends the edit even when the reload fails (M246).** The page holds a
    [`CommittedWriteReload`](#committedwritereload) (line 55). `TryAdopt` (line 147) adopts the refreshed
    record and toasts success only when the reload worked; otherwise it reports the
    `Snackbar.SavedRefreshFailed` message, and `EndEdit()` (line 153) runs either way, because the update
    already committed. The stale page is then repaired lazily: `StartEditingAsync` (lines 97-119) calls
    `EnsureCurrentAsync` (line 106) to re-read before the next edit begins.
  `[Rubric §8, Data Architecture]`: the save posts `_model.ToUpdated(Category)`, which round-trips the
  `RowVersion` ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)).
  `[Rubric §11, Security]`: organizer-only route
  (`.../Pages/Categories/ConferenceCategoryDetail.razor:2`).
- **Walkthrough**
  - `OnInitialized` (lines 33-45): breadcrumbs (lines 36-41) and the validation delegate (line 44).
  - `OnParametersSetAsync` (lines 64-73): the `_loadedId` guard (lines 66-69), then `return LoadAsync()`
    (line 72).
  - `LoadAsync` (lines 75-95): `BeginLoad()` (line 78) supersedes any load already in flight and puts the
    base back in `Loading`; `GetByIdAsync(Id, true, token)` (line 82) fetches with children on the guard's
    token; `CompleteLoad(generation, result) && result.TryGetValue(out var category)` (line 86) adopts the
    category; `OperationCanceledException` is swallowed (lines 91-94). There is no `finally` and no page
    `IsLoading` flag: the spinner is the base's `LoadState`, which only the current generation can move,
    and the page itself never declares a `CancellationTokenSource`.
  - `StartEditingAsync` (lines 97-119): re-reads the category through
    `_writeReload.EnsureCurrentAsync` (line 106) and returns without editing if that yields nothing, then
    adopts the current record (line 111), copies it into the edit model (line 112) and calls the
    base's `BeginEdit()` (line 113), which sets `IsEditing` and clears `IsDirty` in one place. A cancelled
    token is swallowed (lines 115-118).
  - `SaveChangesAsync` (lines 121-163): validate the form (lines 128-133), `UpdateAsync(_model.ToUpdated(Category))`
    (line 138), report a failure through `NotifyOnFailure` (line 141), refetch (line 146), adopt the
    refreshed record through `TryAdopt` (lines 147-151), toast, and call `EndEdit()` (line 153) so the dirty flag
    can never be left set behind a closed editor.
  - `DeleteCategoryAsync` (lines 165-194): confirm through the shared `DeleteConfirmation` dialog seeded
    with the category title (line 172), whose `ShowAsync` answers a plain `Task<bool>`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Forms/DeleteConfirmation.razor:24`), so a
    cancel returns on `if (!confirmed)` (line 173); delete (line 180), then navigate back to the list
    (line 188).
  - `OnCategoryReloaded` (line 198) and `NavigateToList` (line 200) are one-liners.
- **Why it's built this way**: a category is only meaningful together with its items (a topic list, a
  session-level list, a locality list), so editing them on two routes would be worse than one composite
  page. Splitting the panel out keeps that composite page readable: the container is now roughly the size
  of any other detail page, and the child-entity concerns are in a component that can be read on its own.
- **Where it's used**: the `/conferencecategories/{Id:int}` route
  (`.../Pages/Categories/ConferenceCategoryDetail.razor:1-2`), reached from
  [`ConferenceCategoryList`](#conferencecategorylist) rows and
  [`ConferenceCategoryCreate`](#conferencecategorycreate)'s redirect. The items authored here are what
  [`ICategoryItemLookupService`](#icategoryitemlookupservice) resolves for the session and speaker pages.

### ConferenceCategoryList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Categories/ConferenceCategoryList.razor.cs:11` · Level 5 · class (Blazor code-behind)

- **What it is**: the organizer's category browse page: a server-paged grid with a single title search box,
  delete-with-confirmation, and a mobile card layout. It is a thin binding over the shared list-page base
  and the shared list shell.
- **Depends on**: extends
  [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) closed over
  [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto) (line 11, declared in
  markup at `.../Pages/Categories/ConferenceCategoryList.razor:5`);
  [`IConferenceCategoryUIService`](#iconferencecategoryuiservice) (line 16),
  [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem) (line 19, mounted at
  `.../Pages/Categories/ConferenceCategoryList.razor:10-70`), which renders the grid, the
  [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem) and
  the shared `DeleteConfirmation`;
  [`ListPageActions`](group-15-common-ui-framework.md#listpageactions) (line 63),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (line 69),
  [`ConferenceRoutePaths`](#conferenceroutepaths) (lines 59,72), and
  [`Result`](group-01-result-error-handling.md#result) (line 41).
- **Concept introduced, the list page as a set of overrides.** The base owns the machinery: the abstract
  `Title`, the grid and mobile-list reference plumbing, the `IsMobile` switch, the mobile paging, the
  filter save/restore contract, the inline `LoadFailed` state, the `OnBeforeFetchAsync` hook,
  `LoadServerDataAsync`, `MobilePageFetcher` and `ReloadActiveLayoutAsync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs`). The shell owns
  the markup both layouts share, including the inline failure content and its Retry button. This page
  supplies the following and nothing else.
  - The captured shell (line 19) and, through it, the `GridRef` and `MobileListRef` overrides
    (lines 20-21), which is how the base restores rows-per-page and the current page after a
    back-navigation and knows which layout is live.
  - `SaveFilters` / `RestoreFilters` for the one search term (lines 25-29).
    `[Rubric §25, Navigation & Information Architecture]`: a reader who opens a record and comes back finds
    the same view, not a reset grid.
  - One fetch, `FetchCategoriesAsync` (lines 41-43), used by both layouts, and one filter builder,
    `ApplyFilters` (lines 48-52), which turns the search string into a server-side `Title contains`
    filter (line 51). `LoadServerData` hands both to the base's `LoadServerDataAsync` (lines 45-46);
    `FetchMobilePage` is the base's `MobilePageFetcher(FetchCategoriesAsync, ApplyFilters, "Title")`
    (lines 55-56), which defaults the card list to `Title` ascending
    (`DataGridListPageBase.cs:1101-1117`).
    `[Rubric §12, Performance & Scalability]` and `[Rubric §23, Front-End Performance & Rendering]`: search,
    sort, and paging all execute where the data is, so the client never materializes a whole table.
    `[Rubric §22, Responsive & Cross-Browser]` (assesses a genuine mobile layout rather than a shrunk
    grid): the same service call backs both branches, selected by the base's `IsMobile`.
  Two details separate this page from its siblings. The shared fetch passes `includeChildren: true`
  (line 43), because both layouts render the child item count from the loaded collection
  (`.../Pages/Categories/ConferenceCategoryList.razor:26,59`); this is the one list page in the module
  that pays for children. And deletion is not reimplemented:
  `ListPageActions.DeleteWithConfirmationAsync` (lines 62-70) takes the shell's `DeleteDialog`, the label
  to show, the delete call, the toast service, the localized success text, an error formatter, and the
  reload callback.
  `[Rubric §1, SOLID]` and `[Rubric §15, Best Practices & Code Quality]`: confirm, delete, toast, reload has one
  implementation for every list page in the app.
  `[Rubric §29, Resilience & Business Continuity]`: a failed load offers the shell's Retry instead of a
  dead grid.
- **Walkthrough**: `ReloadActiveLayoutAsync` (lines 31-32) passes the shell's mobile list to the base's
  `ReloadActiveLayoutAsync(MobileInfiniteScrollList<TDto>?)` (`DataGridListPageBase.cs:1879`), which
  reloads whichever of the two layouts is live; it is the single reload entry point shared by search
  changes and post-delete refreshes. `OnSearchChanged` (lines 34-38) stores the term and returns that
  reload task directly rather than awaiting it; `OnMobileCardClick` (lines 58-59) and `NavigateToCreate`
  (line 72) route through [`ConferenceRoutePaths`](#conferenceroutepaths). The grid's columns are
  `PropertyColumn`s over `Title`, `Sort`, `Type` and `CategoryItemCount`
  (`.../Pages/Categories/ConferenceCategoryList.razor:37,42,48,56`), all sortable, the last sorting on a
  count mapped server-side (comment at line 53), with the actions in a non-sortable `TemplateColumn`
  (line 62).
- **Why it's built this way**: several near-identical organizer browse surfaces are exactly the case a base
  class is for. Because each page is only its overrides, a change to paging, scroll restoration, the
  failure state, or the mobile switch lands in one place and every list inherits it.
- **Where it's used**: the `/conferencecategories` organizer route
  (`.../Pages/Categories/ConferenceCategoryList.razor:1-2`, gated by
  `HasPagePermission(ConferencePermissions.CategoriesManage)`). Rows and cards navigate to
  [`ConferenceCategoryDetail`](#conferencecategorydetail); the create button opens
  [`ConferenceCategoryCreate`](#conferencecategorycreate).

### ConferenceCategoryItemsPanel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Categories/ConferenceCategoryItemsPanel.razor.cs:23` · Level 6 · class (Blazor component code-behind)

- **What it is**: the category-item half of the category detail page: the item-count header, the inline add
  form, and the item table with its inline edit row and delete action. It performs the child-entity
  mutations itself and hands the reloaded parent category back to the page.
- **Depends on**: [`ICategoryItemUIService`](#icategoryitemuiservice) (line 26) for the mutations and
  [`IConferenceCategoryUIService`](#iconferencecategoryuiservice) (line 25) for the reload;
  [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto) and
  [`CategoryItemDTO`](group-17-conference-domain.md#categoryitemdto); the `CategoryItemIdentifierType`
  alias (line 61); [`ConferenceCategoryItemEditModel`](#conferencecategoryitemeditmodel) (line 46) with
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator)
  (line 71); [`CommittedWriteReload`](#committedwritereload) (line 50);
  [`IToastService`](group-15-common-ui-framework.md#itoastservice) (line 27); and
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (line 94). The localized
  `EntityName` noun (line 38, resource key `CategoryItem.EntityName`) is declared for the delete
  confirmation (ADR-027). Externals: MudBlazor
  `MudForm`, the shared `ErrorSummary` and `DeleteConfirmation` components
  (`.../Pages/Categories/ConferenceCategoryItemsPanel.razor:53,107`).
- **Concept introduced, the presentational child that owns its own writes.** This is a different split
  from the filter-bar style of presentational component. The panel takes the category as a `[Parameter]`
  (line 30) and never mutates it; instead, every committed mutation re-reads the aggregate through
  `ReloadCategoryAsync` (lines 242-249) and raises the refreshed copy on the
  `CategoryChanged` callback (line 247), which the page adopts. State therefore still has exactly one
  owner ([`ConferenceCategoryDetail`](#conferencecategorydetail)) while the write logic lives next to the
  markup that triggers it. `[Rubric §18, UI Architecture & Component Design]` and
  `[Rubric §19, State Management & Data Flow]`.
  Three details reward a close read.
  - **A committed item write is reported even when the reload fails (M252).** The panel holds its own
    [`CommittedWriteReload`](#committedwritereload) (line 50). After a successful add, update, or delete it
    toasts success and closes the editor first, then calls `ReloadCategoryAsync` (lines 120-122, 193-195,
    230-231), whose `TryAdopt` (line 245) either hands the refreshed category to the page or reports
    `Snackbar.SavedRefreshFailed` and marks the panel stale. Every later item edit or write starts with
    `EnsureCurrentCategoryAsync` (lines 254-268): when nothing is stale it answers the shown `Category`
    (line 258); otherwise it re-reads through `EnsureCurrentAsync` (line 261), hands the result to the page
    (line 266), and answers `null` on a failed re-read so the write does not run. `StartEditingItemAsync`
    opens the row on the re-read category's copy of the item and does not open an item the re-read no
    longer contains (lines 141-145), so an update posts what the server holds.
    `[Rubric §29, Resilience & Business Continuity]`.
  - **The panel injects the page's localizer.** Its template declares
    `@inject IStringLocalizer<ConferenceCategoryDetail> L`
    (`.../Pages/Categories/ConferenceCategoryItemsPanel.razor:4`), so every string keeps the exact
    wording it had before the split and no second resource file appears.
    `[Rubric §27, Internationalization]`.
  - **The two editors are mutually exclusive by construction.** `StartAddingItem` closes any open row edit
    (line 79) and `StartEditingItemAsync` closes the add form (line 150), so the panel can never show two open
    editors at once. `[Rubric §24, Forms, Validation & UX Safety]`.
  `[Rubric §21, Accessibility]`: every icon-only action carries an `aria-label` read from the localizer
  (`.../Pages/Categories/ConferenceCategoryItemsPanel.razor:79,81,92,94`).
  `[Rubric §8, Data Architecture]`: neither the item add nor the item update carries a `RowVersion`
  (lines 106,181), so a category item is a last-writer-wins edit while the category itself is not. That is a
  real asymmetry, not an oversight in the reading: `CategoryItemDTO` declares no concurrency token.
- **Walkthrough**
  - `OnInitialized` (lines 66-72) builds the validation delegate over the panel's own
    [`ConferenceCategoryItemEditModel`](#conferencecategoryitemeditmodel) (line 71).
  - Add: `StartAddingItem` (lines 74-80) clears the model and the sort field and opens the form;
    `AddItemAsync` (lines 84-132) validates its own `MudForm` (lines 91-96), runs
    `EnsureCurrentCategoryAsync` (line 101), builds a
    [`CategoryItemDTO`](group-17-conference-domain.md#categoryitemdto) stamped with the parent
    `CategoryId` (line 106), posts (line 107), and on a failed add shows the API's own localized message
    unless the error is `Unexpected`, in which case it falls back to the fixed `Snackbar.ItemSaveFailed`
    text (lines 108-117, the O-07 carve-out to ADR-027 Decision 9). On success it toasts (line 120),
    closes the form (line 121), and reloads (line 122).
  - Edit: `StartEditingItemAsync` (lines 134-156) seeds the row-edit fields from the re-read copy of the
    clicked item (lines 147-150), and
    `UpdateItemAsync` (lines 160-205) is the one path that does **not** use a `MudForm`: it hand-checks
    `string.IsNullOrWhiteSpace(_editItemName)` and warns with the same resource key the model declares
    (lines 167-171), because the row editor is inline in the table rather than a form. After
    `EnsureCurrentCategoryAsync` (line 176) it posts (line 182); a failed update
    surfaces the API's own message the same way `AddItemAsync` does (lines 183-190, BR-138 rename
    conflict), and a committed one toasts, closes the row, and reloads (lines 193-195).
  - Delete: `DeleteItemAsync` (lines 207-237) confirms through the `DeleteConfirmation` dialog seeded with
    the item name (line 209) and returns on `if (!confirmed)` (line 210) when the organizer backs out,
    runs `EnsureCurrentCategoryAsync` (line 217), deletes (line 222), reports
    `Snackbar.ItemDeleteFailed` only for a failed delete (lines 223-227), then toasts and reloads
    (lines 230-231).
  - `ReloadCategoryAsync` (lines 242-249): re-reads the category with children (line 244) and raises
    `CategoryChanged` only when `TryAdopt` succeeds; the comment at lines 239-241 states that a failed
    reload is not a failed write.
  - `EnsureCurrentCategoryAsync` (lines 254-268): the stale-repair step described above; the comment at
    lines 251-253 states its contract.
  - Disposal (lines 270-296): the panel owns its own `CancellationTokenSource` (line 35) and implements the
    standard `Dispose(bool)` pattern, because it is a component rather than a page and so does not inherit
    [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase)'s `LoadGuard`. Every service call
    (add, update, delete, and the category reload) takes the `LifetimeToken` property (`_cts.LifetimeToken()`)
    instead of `_cts.Token`, so a call resuming after disposal sees a cancelled token rather than an
    `ObjectDisposedException`.
- **Why it's built this way**: the item CRUD is the bulk of what a category console does, and keeping it in
  the page made that page the largest in the module. Extracting it as a presentational panel that reloads
  the aggregate itself preserves the previous behavior exactly (the doc comment says so, lines 13-20) while
  leaving the page with one aggregate, one editor, and one callback.
- **Where it's used**: rendered once by [`ConferenceCategoryDetail`](#conferencecategorydetail) as
  `<ConferenceCategoryItemsPanel Category="Category" CategoryChanged="OnCategoryReloaded" />`
  (`.../Pages/Categories/ConferenceCategoryDetail.razor:74`).

### PartnerCreate

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Partners/PartnerCreate.razor.cs:16` · Level 9 · class (Blazor code-behind)

- **What it is**: the partner-creation form (the doc comment names Organizer and ContentEditor). It picks
  the owning event, renders the shared field block over a [`PartnerCreateModel`](#partnercreatemodel),
  posts one [`PartnerDTO`](group-17-conference-domain.md#partnerdto) through the UI service, and
  redirects to the detail page for the record it just made.
- **Depends on**: extends [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase)
  (`.../Pages/Partners/PartnerCreate.razor:8`); [`IPartnerUIService`](#ipartneruiservice) (line 18) for
  the post, [`IEventLookupService`](#ieventlookupservice) (line 19) for the event picker, the injected
  `TimeProvider` (line 21) as the clock for the event default,
  [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector) for the default event
  (lines 56-63), [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions)
  (lines 89-93), [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (line 92),
  [`ConferenceRoutePaths`](#conferenceroutepaths) (lines 33,87,95),
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator)
  (line 38). Externals: Blazor (`[Inject]`, `NavigationManager`, `OnInitialized`/`OnInitializedAsync`),
  MudBlazor (`MudForm`, `BreadcrumbItem`, `Icons.Material.Filled.Home`), .NET `TimeProvider`.
- **Concept introduced**: none new. This is the same create-page shape taught on
  [`ConferenceCategoryCreate`](#conferencecategorycreate), with the rails inherited from
  `CreatePageBase.SubmitAsync`: validate before mutate, a failed save kept on `SaveResult` for the
  `ErrorSummary` (`.../Pages/Partners/PartnerCreate.razor:36`) and toasted with the page's localizer,
  `IsDirty` cleared before the success step navigates, and the save run on the base's `PageToken`
  ([ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html) for the
  cancellation outcome). One addition over that shape: an event picker.
  - **The event defaults, it does not require a click.** `OnInitializedAsync` loads the event lookup on
    `PageToken` (line 49) and then, if no event id is already chosen, calls
    `CurrentEventSelector.SelectCurrentOrNext(_events.Values, e => e.StartDate, e => e.EndDate, e =>
    e.TimeZone, TimeProvider.GetUtcNow().UtcDateTime)?.Id` (lines 56-63). "Now" comes from the injected
    `TimeProvider` (line 21) rather than the static clock, so a test can pin which event counts as current
    or next. A failed lookup is treated as non-critical: it leaves the picker empty and the required-field
    error guides the user (comment, lines 47-48).
  - **The save guards on the event, not only the form.** `CreatePartnerAsync` passes
    `PreCheck = () => _eventId is null ? ErrorMessages.ValidationError : null` (line 92), which
    `SubmitAsync` runs after form validation and before the service call, warning and returning on a
    non-null message
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs:75-80`). A partner
    therefore cannot be created without an owning event even though the event is not one of
    `PartnerFormModel`'s own fields, and the missing event answers with the same generic warning an
    invalid form does (comment, lines 79-81).
  `[Rubric §24, Forms, Validation & UX Safety]` and `[Rubric §29, Resilience & Business Continuity]`: an
  event-lookup failure degrades to a guided empty picker rather than an unhandled error.
  `[Rubric §11, Security]`: the route is gated by
  `HasPagePermission(ConferencePermissions.PartnersManage)` (`.../Pages/Partners/PartnerCreate.razor:2`).
  `[Rubric §27, Internationalization]`: every label, breadcrumb, and toast reads through `L`.
- **Walkthrough**
  - `OnInitialized` (lines 27-39) builds the Home / Partners / Create breadcrumb trail (lines 30-35)
    and builds the validation delegate (line 38).
  - `OnInitializedAsync` (lines 41-69): loads `_events` from
    [`IEventLookupService`](#ieventlookupservice) (line 49), then defaults `_eventId` through
    `CurrentEventSelector` against `TimeProvider.GetUtcNow().UtcDateTime` (lines 56-63), with
    `OperationCanceledException` swallowed (lines 65-68).
  - Form state: `_events` (line 71), the `_model` (line 72), `_eventId` (line 73), and `_validate`
    (line 77). The `MudForm`, `IsSaving`, `IsDirty` and `SaveResult` belong to the base.
  - `CreatePartnerAsync` (lines 82-93): one `SubmitAsync` call that posts
    `_model.ToNew(_eventId!.Value)` with the base's token (line 83), and on success toasts
    `Snackbar.Created` (line 86) and redirects to `ConferenceRoutePaths.PartnerDetails(created.Id)`
    (line 87); the options carry the localizer and the event pre-check (lines 89-93).
  - `NavigateToList` (line 95) routes through [`ConferenceRoutePaths`](#conferenceroutepaths).
- **Why it's built this way**: one create shape repeated per entity, with the event picker as the one
  genuinely new piece a partner (and a sponsor) needs that a category or a question does not, because
  both are scoped to a single event rather than global to the conference. The pre-check hook lets that
  extra guard ride the shared submit pipeline instead of reopening it.
- **Where it's used**: the `/partners/create` route (`.../Pages/Partners/PartnerCreate.razor:1`), reached
  from [`PartnerList`](#partnerlist)'s create button (`NavigateToCreate`); on success it hands off to
  [`PartnerDetail`](#partnerdetail). Covered by
  `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Partners/PartnerCreateTests.cs`.

### PartnerDetail

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Partners/PartnerDetail.razor.cs:20` · Level 9 · class (Blazor code-behind)

- **What it is**: the organizer's partner console: it loads one
  [`PartnerDTO`](group-17-conference-domain.md#partnerdto) by route id, runs the inline editor and the
  delete flow, and resolves the owning event's display name for the read view.
- **Depends on**: [`IPartnerUIService`](#ipartneruiservice) (line 24) for load/save/delete,
  [`IEventLookupService`](#ieventlookupservice) (line 25) for the event name,
  [`IToastService`](group-15-common-ui-framework.md#itoastservice) (line 27),
  [`PartnerEditModel`](#partnereditmodel) (line 63),
  [`CommittedWriteReload`](#committedwritereload) (line 66), and
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (line 153). Externals: MudBlazor
  `MudForm`, plus the shared `DetailLoadStateContent` and `DeleteConfirmation` components
  (`.../Pages/Partners/PartnerDetail.razor:19,105`).
- **Concept introduced**: none new. This is the same load/edit/save/delete container shape taught on
  [`ConferenceCategoryDetail`](#conferencecategorydetail): load-once on parameters
  (`OnParametersSetAsync` comparing `Id` to `_loadedId`, lines 74-83, returning the `LoadAsync`
  task directly), the load state recorded by the base's `CompleteLoad` so not-found and failed render
  through `DetailLoadStateContent` with no toast (line 96), refetch rather than patch after a save (a fresh
  `GetByIdAsync` at line 168, adopted through `TryAdopt` at line 169), and validate-before-mutate on
  `SaveChangesAsync` (lines 150-155). The M246 committed-write contract is the same as on that page: the
  update has committed, so `EndEdit()` (line 175) runs even when the reload fails, and
  `StartEditingAsync` re-reads through `EnsureCurrentAsync` (line 126) before the next edit. One addition:
  the event name is resolved for display rather than edited.
  - **The event name is a computed property over the loaded lookup, not a field.** `EventName` (lines
    39-42) reads the partner's `EventId` out of `_events` when the lookup succeeded, and falls back to
    the raw id formatted with `InvariantCulture` otherwise, so the page degrades gracefully rather than
    blanking the row. `[Rubric §29, Resilience & Business Continuity]`.
  - **A failed event lookup stops the load, not the render.** Inside `LoadAsync`, once the partner is
    fetched and adopted (line 101), a failed event lookup is reported through `NotifyOnFailure` and
    returns (lines 105-109, the comment at lines 103-104 records that the partner itself is already
    loaded). It runs only once per page instance (`_events is null` guard, line 105) since the
    lookup does not change per partner.
  `[Rubric §8, Data Architecture]`: `SaveChangesAsync` posts `_model.ToUpdated(Partner)`, round-tripping
  the `RowVersion` ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)).
- **Walkthrough**
  - `OnInitialized` (lines 44-56): breadcrumbs and the validation delegate.
  - `OnParametersSetAsync` (lines 74-83) and `LoadAsync` (lines 85-115): `BeginLoad()` (line 88)
    supersedes any load in flight, `GetByIdAsync(Id, true, token)` (line 92) fetches the partner,
    `!CompleteLoad(generation, partnerResult) || !partnerResult.TryGetValue(out var partner)` returns early
    for a superseded, not-found, or failed load (lines 96-99), the partner is adopted (line 101), then the
    event-lookup guard runs on the same token (lines 105-109) and `OperationCanceledException` is
    swallowed (lines 111-114). There is no `finally` and no page `IsLoading` flag: the base's `LoadState`
    carries the spinner.
  - `StartEditingAsync` (lines 117-139): re-reads the partner through `_writeReload.EnsureCurrentAsync`
    (line 126), returns without editing if that yields nothing, otherwise adopts the current record,
    loads the edit model from it (line 132) and calls `BeginEdit()` (line 133). `CancelEditing` (line 141)
    is `EndEdit()`.
  - `SaveChangesAsync` (lines 143-185): validate, `UpdateAsync(_model.ToUpdated(Partner))` (line 160),
    report a failure (line 163), refetch (line 168), adopt the refreshed record and toast only when `TryAdopt`
    succeeds (lines 169-173), and `EndEdit()` (line 175).
  - `DeletePartnerAsync` (lines 187-216): confirm through `DeleteConfirmation` seeded with the partner
    name (line 194), return on `if (!confirmed)` (line 195) when cancelled, delete (line 202), toast, and
    navigate back to the list.
  - `TypeLabel(PartnerType type)` (line 36) and `NavigateToList` (line 218) are one-liners.
- **Why it's built this way**: the same container shape as every other detail page in the module, with
  the one variation the entity requires: a read-only lookup of the owning event's name rather than a
  second editable field, because the owning event is fixed at creation.
- **Where it's used**: reached from [`PartnerList`](#partnerlist) rows and
  [`PartnerCreate`](#partnercreate)'s redirect.

### PartnerList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Partners/PartnerList.razor.cs:18` · Level 10 · class (Blazor code-behind)

- **What it is**: the organizer's partner browse page: a server-paged grid and mobile card list, scoped
  to one event, with a name search box and delete-with-confirmation.
- **Depends on**: extends
  [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) closed over
  [`PartnerDTO`](group-17-conference-domain.md#partnerdto) (line 18);
  [`IPartnerUIService`](#ipartneruiservice) (line 23),
  [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem) (line 26, mounted at
  `.../Pages/Partners/PartnerList.razor:10-70`) for the grid, the mobile card list and the
  `DeleteConfirmation`, [`ListPageActions`](group-15-common-ui-framework.md#listpageactions) (line 76),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (line 82), and
  [`ConferenceRoutePaths`](#conferenceroutepaths) (lines 85,86).
- **Concept introduced**: none new. This is the event-scoped variant of the list-page-as-overrides shape
  taught on [`ConferenceCategoryList`](#conferencecategorylist), built over
  [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) rather than the plain data-grid
  base: the extra base contributes the event picker state and `ApplyEventFilter`, and it overrides the
  data-grid base's `OnBeforeFetchAsync` hook to wait for the event load
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Common/EventFilteredListPageBase.cs:213`).
  - **Every fetch waits for the event filter first, without the page saying so.** The page has one fetch,
    `FetchPartnersAsync` (lines 54-56), handed to `LoadServerDataAsync` (lines 58-59) and to
    `MobilePageFetcher(FetchPartnersAsync, ApplyFilters, "Name")` (lines 69-70). Both base paths await
    `OnBeforeFetchAsync` before they build the filters, so the default event filter is resolved by the
    time `ApplyFilters` reads it; the comment above the fetch says so (lines 52-53).
  - **The reload path also answers to the event filter, not only the search box.**
    `ReloadForEventFilterAsync` (line 44) overrides the base's hook by delegating to the same
    `ReloadActiveLayoutAsync` that `OnSearchChanged` uses (lines 41-50), so changing the selected event
    (the picker at `.../Pages/Partners/PartnerList.razor:25`) reloads whichever layout (grid or mobile
    list) is on screen exactly the way a changed search term does.
  `[Rubric §12, Performance & Scalability]` and `[Rubric §23, Front-End Performance & Rendering]`: search,
  event filter, sort, and paging all execute server-side.
- **Walkthrough**
  - `EntityName` (line 20) and `Title` (line 21): localized labels; `TypeLabel` (line 33) localizes a
    `PartnerType`.
  - The captured shell (line 26) with the `GridRef` and `MobileListRef` overrides (lines 27-28): the same
    grid-reference plumbing as every other list page; the shell supplies the inline-error Retry.
  - `SavePageFilters` / `RestorePageFilters` (lines 35-39): the one search term.
  - `ReloadActiveLayoutAsync` (lines 41-42) passes the shell's mobile list to the base's reload;
    `OnSearchChanged` (lines 46-50) stores the term and returns that reload task directly rather than
    awaiting it.
  - `FetchPartnersAsync` (lines 54-56), `LoadServerData` (lines 58-59) and `FetchMobilePage`
    (lines 69-70): the paired server and mobile fetch paths over the one service call, both delegating
    field-level filtering to `ApplyFilters` (lines 61-66), which adds a `Name` contains filter when the
    search box is non-empty and then calls `ApplyEventFilter`.
  - `OnMobileCardClick` (line 72), `DeletePartnerAsync(PartnerDTO)` (lines 75-83, routed through
    [`ListPageActions.DeleteWithConfirmationAsync`](group-15-common-ui-framework.md#listpageactions) with
    the shell's `DeleteDialog`), `NavigateToCreate` (line 85), and `NavigateToDetails` (line 86).
- **Why it's built this way**: a partner belongs to exactly one event, so browsing it without an event
  filter would either show every event's partners at once or force a manual filter on every visit; the
  shared base makes the filter the default instead, and its fetch hook means no page can forget to wait
  for it.
- **Where it's used**: the `/partners` route (`.../Pages/Partners/PartnerList.razor:1-2`, gated by
  `HasPagePermission(ConferencePermissions.PartnersManage)`). Rows and cards navigate to
  [`PartnerDetail`](#partnerdetail); the create button opens [`PartnerCreate`](#partnercreate).

### QuestionFormModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Questions/QuestionFormModel.cs:24` · Level 2 · class (abstract base form model)

- **What it is**: the editable question fields that the create page and the detail page's inline editor
  have in common: the question text with its rules, the display order, and the required flag. It is
  abstract, and the two concrete models derive from it.
- **Depends on**: [`QuestionDTO`](group-17-conference-domain.md#questiondto) for the text cap (lines 2,35);
  `System.ComponentModel.DataAnnotations`. Its subclasses are
  [`QuestionCreateModel`](#questioncreatemodel) and [`QuestionEditModel`](#questioneditmodel).
- **Concept introduced, one shared model as the anti-drift device between a create form and an edit
  form.** The form-model mechanism itself is introduced on
  [`ConferenceCategoryItemEditModel`](#conferencecategoryitemeditmodel); what this type adds is the
  abstract base. Two pages edit a question: `/questions/create` and the inline editor on
  `/questions/{Id}`. Both bind the *same* `QuestionFormFields` component
  (`.../Pages/Question/QuestionCreate.razor:23`, `.../Pages/Question/QuestionDetail.razor:31`), and that
  component's `Model` parameter is typed as `QuestionFormModel`
  (`.../Pages/Question/QuestionFormFields.razor:42`). The consequence is structural rather than
  conventional: a question text the create page accepts is a question text the detail page accepts,
  because there is exactly one `[MaxLength]` and one `[Required]` in the codebase for that field, and
  neither page can add a rule the other lacks.
  `[Rubric §24, Forms, Validation & UX Safety]`: a create form and an edit form that disagree on a rule is
  a classic source of "it saved yesterday and will not save today"; the shared base removes the
  possibility. `[Rubric §1, SOLID]` (assesses whether shared behavior is factored to one owner): the base
  holds what is common, the subclasses hold only what differs (what a post looks like).
  `[Rubric §15, Best Practices & Code Quality]`: `QuestionDTO.QuestionTextMaxLength` is `1000`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Questions/QuestionDTO.cs:17`) and is
  referenced, never copied.
- **Walkthrough**
  - `QuestionTextRequiredKey` (line 31): the resource key `"Validation.QuestionTextRequired"`, quoted both
    by the model's `[Required]` (line 34) and by the field's `RequiredError`
    (`.../Pages/Question/QuestionFormFields.razor:17`).
  - `QuestionText` (line 36): required, capped at `QuestionDTO.QuestionTextMaxLength` (line 35), rendered
    as a two-line text field whose `Counter` reads the same constant
    (`.../Pages/Question/QuestionFormFields.razor:18-19`).
  - `Sort` (line 39) and `IsRequired` (line 42): plain properties. The doc comment records why they live
    here at all (lines 18-22): DataAnnotations cannot express either rule, but keeping them on the model
    lets one object carry the whole form instead of a parallel set of loose page fields.
- **Why it's built this way**: the alternative (each page owning its own fields plus its own copy of the
  rules) is how the Conference pages were written before the shared field block existed, and it makes every
  rule change a two-file edit with no compiler help. Abstract rather than concrete because there is no
  scenario that binds "just the shared part": every use is a create or an edit.
- **Where it's used**: as the base of [`QuestionCreateModel`](#questioncreatemodel) and
  [`QuestionEditModel`](#questioneditmodel), and as the declared parameter type of the shared
  `QuestionFormFields` component (`.../Pages/Question/QuestionFormFields.razor:42`).

### RoomFormModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Rooms/RoomFormModel.cs:24` · Level 2 · abstract class

- **What it is**: the editable half of a room, expressed once as a plain C# class with DataAnnotations
  on it. It is `abstract` (line 24) because nobody binds it directly: the create page binds
  [`RoomCreateModel`](#roomcreatemodel) and the detail page's inline editor binds
  [`RoomEditModel`](#roomeditmodel), and both inherit exactly these six properties. One declaration of
  the rules means a name the create form accepts is a name the edit form accepts (class doc, lines
  6-13).
- **Depends on**: [`RoomDTO`](group-17-conference-domain.md#roomdto) for the length caps (lines 35, 45,
  49, 53) and nothing else first-party. Externals: `System.ComponentModel.DataAnnotations`
  (`RequiredAttribute`, `MaxLengthAttribute`, line 1). It is consumed by
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator),
  named in the class doc at lines 9-10 and 16.
- **Concept introduced, the shared form model.** A Blazor page could hold a loose field per input and
  a `RequiredError` string per control. This codebase does the opposite: the fields live on one model,
  the rules live on that model as attributes, and the MudBlazor controls carry only `For` plus a
  single shared `Validation` delegate (see
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Rooms/RoomFormFields.razor:14-16`).
  The delegate is built once per page by
  [`ModelValidation.For`](group-15-common-ui-framework.md#modelvalidation) over a
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator)
  (`.../Pages/Room/RoomCreate.razor.cs:46`, `.../Pages/Room/RoomDetail.razor.cs:42`), so a rule is
  declared exactly once and evaluated by both forms. Even the required affordance is derived rather
  than restated: the field asks `ModelValidation.IsRequired(Model, nameof(RoomFormModel.Name))`
  (`.../Pages/Room/RoomFormFields.razor:16`) instead of hard-coding `Required="true"`.
  `[Rubric §24, Forms, Validation & UX Safety]` assesses whether a form can express only legal input
  and explains a rejection in place; here the model is the only rule declaration, so create and edit
  cannot diverge on what "legal" means.
  `[Rubric §27, Internationalization]` assesses whether user-facing text is externalized: every
  `ErrorMessage` on this model is a **resource key**, not a sentence (lines 31, 35, 45, 49, 53), and
  the page's localizing validator resolves it (class doc, lines 15-17; see
  [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)).
  `[Rubric §15, Best Practices & Code Quality]` assesses whether a number lives in one place: the caps are not
  literals here, they are `RoomDTO.NameMaxLength` (255), `RoomDTO.FloorMaxLength` (100),
  `RoomDTO.LocationMaxLength` (255) and `RoomDTO.AccessibilityInfoMaxLength` (500), declared at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Rooms/RoomDTO.cs:16,19,22,25`, the
  lowest layer the domain invariants, the EF configuration and this UI can all reach (`RoomDTO.cs:7-11`).
- **Walkthrough**
  - `NameRequiredKey = "Validation.NameRequired"` (line 31) is a `const` rather than a literal so that
    the model's `[Required]` rule and any field-level `RequiredError` affordance quote the same key
    instead of two copies drifting apart (doc, lines 26-30).
  - `Name` (line 36) is the only mandatory field: `[Required(ErrorMessage = NameRequiredKey)]` plus
    `[MaxLength(RoomDTO.NameMaxLength, ...)]` (lines 34-35), defaulted to `string.Empty` so an unbound
    model still validates rather than null-references.
  - `Sort` (line 39) and `Capacity` (line 42) are plain properties with no attributes. The class doc
    is explicit about why (lines 18-22): DataAnnotations cannot express what they need, but keeping
    them on the model lets one object carry the whole form instead of a parallel set of loose page
    fields. `Capacity` is `int?`, so "unknown capacity" and "zero seats" stay distinguishable.
  - `Floor` (line 46), `Location` (line 50) and `AccessibilityInfo` (line 54) are nullable strings
    carrying only a `[MaxLength]` each, each with its own resource key.
- **Why it's built this way**: a room has one hard rule (it needs a name) and five soft ones (nothing
  may exceed the column width). Encoding that as attributes on a shared base is the cheapest way to
  make the create page and the inline editor provably agree, and it keeps the caps traceable to the
  single constant the persistence layer also uses, so widening a column is one edit, not four.
- **Where it's used**: subclassed by [`RoomCreateModel`](#roomcreatemodel) and
  [`RoomEditModel`](#roomeditmodel); bound as the `Model` parameter of the shared `RoomFormFields`
  component (`.../Pages/Room/RoomFormFields.razor:50`), which both [`RoomCreate`](#roomcreate) and
  [`RoomDetail`](#roomdetail) render.
- **Caveats / not-in-source**: nothing on this model constrains `Sort` or `Capacity` to be
  non-negative. Whether the server rejects a negative capacity is decided by the domain invariants and
  the command validator, not here.

### QuestionCreateModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Questions/QuestionCreateModel.cs:11` · Level 3 · class (sealed form model)

- **What it is**: the form model for the organizer question-creation page. It adds the two fields that are
  chosen once at creation and never edited afterwards (the target entity and the input type) and knows how
  to turn itself into the [`QuestionDTO`](group-17-conference-domain.md#questiondto) the create posts.
- **Depends on**: [`QuestionFormModel`](#questionformmodel) (base),
  [`QuestionDTO`](group-17-conference-domain.md#questiondto), and the `QuestionIdentifierType` alias
  ([ADR-048](https://ivanball.github.io/docs/adr/048-primitive-identifier-type-aliases.html)).
- **Concept introduced, the model owns the shape of the post.** The page validates and calls the service;
  it does not build the DTO field by field. `ToNew` (lines 24-33) is the one place that maps form state
  onto the wire contract, which keeps the page's save handler down to "validate, map, post, navigate".
  `[Rubric §18, UI Architecture & Component Design]` (assesses whether logic sits outside the component
  where it can be reasoned about alone): mapping is a pure function of the model, testable without a
  renderer. `[Rubric §9, API & Contract Design]` (assesses how the client fills the contract): the create
  post is a full `QuestionDTO`, not a partial patch.
- **Walkthrough**
  - `QuestionEntity` (line 14) defaults to `"Session"` and `QuestionType` (line 17) defaults to
    `"Rating"`, the common combination, so the organizer's most frequent case needs no interaction. Both
    render as `MudSelect` pickers only on the create leg, gated by the field block's `ShowTargetPickers`
    switch (`.../Pages/Question/QuestionFormFields.razor:21-35`).
  - `ToNew(QuestionIdentifierType id)` (lines 24-33) projects the model plus a caller-supplied id onto a
    `QuestionDTO`. Taking the id as a parameter rather than minting one keeps the model free of the
    identifier policy that [`QuestionCreate`](#questioncreate) applies.
- **Why it's built this way**: an entity/type pair chosen at creation determines how every answer to the
  question will be captured, so it belongs to the create form only; putting it on the create model rather
  than the shared base is what makes [`QuestionEditModel`](#questioneditmodel) structurally unable to
  change it.
- **Where it's used**: the `_model` field of [`QuestionCreate`](#questioncreate)
  (`.../Pages/Question/QuestionCreate.razor.cs:39`), read at the post
  (`.../Pages/Question/QuestionCreate.razor.cs:68`).

### QuestionEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Questions/QuestionEditModel.cs:12` · Level 3 · class (sealed form model)

- **What it is**: the form model for the inline editor on the question detail page. It loads itself from
  the question that was fetched and projects itself back onto an updated
  [`QuestionDTO`](group-17-conference-domain.md#questiondto).
- **Depends on**: [`QuestionFormModel`](#questionformmodel) (base) and
  [`QuestionDTO`](group-17-conference-domain.md#questiondto).
- **Concept introduced, the edit buffer plus the concurrency round trip.** Two mechanisms are worth
  reading closely.
  1. **The loaded record is never mutated.** `LoadFrom` (lines 16-23) copies the three editable values off
     the fetched DTO into the model, and the page renders from the DTO throughout. Cancelling an edit
     therefore needs no undo: the model is simply abandoned, and what is on screen is still exactly what
     the server last returned. `[Rubric §19, State Management & Data Flow]` (assesses where mutable state
     lives and how long it lives): the edit buffer is a separate object with a scope of one editing
     session.
  2. **`ToUpdated` round-trips what it must not change.** The new DTO (lines 34-44) carries the edited
     `QuestionText`, `Sort`, and `IsRequired` over the loaded record's `Id`, `RowVersion`,
     `QuestionEntity`, and `QuestionType`. `RowVersion` is the client half of the optimistic-concurrency
     contract in [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html): a stale
     editor loses the write instead of silently overwriting a newer one. `QuestionEntity` and
     `QuestionType` are re-sent unchanged because the update contract is a full replacement, not a patch.
     `[Rubric §8, Data Architecture]` (assesses how concurrent writes are reconciled and how immutable
     fields are protected).
  Both methods open with `ArgumentNullException.ThrowIfNull` (lines 18,33), so a null argument fails at
  the call rather than as a `NullReferenceException` several lines later. `[Rubric §15, Best Practices &
  Code Quality]`.
- **Walkthrough**
  - `LoadFrom(QuestionDTO question)` (lines 16-23): copies `QuestionText`, `Sort`, `IsRequired`.
  - `ToUpdated(QuestionDTO question)` (lines 31-45): builds the replacement DTO as described above.
- **Why it's built this way**: the class doc records the reasoning for the omission (lines 5-11).
  Retargeting a question or changing how it is answered would invalidate the answers already collected, so
  both fields are displayed but never edited; leaving them off the model makes that a compile-time fact
  rather than a markup discipline.
- **Where it's used**: the `_model` field of [`QuestionDetail`](#questiondetail)
  (`.../Pages/Question/QuestionDetail.razor.cs:49`), loaded at `StartEditing` (line 105) and read at the
  save (line 133).

### RoomCreateModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Rooms/RoomCreateModel.cs:11` · Level 3 · sealed class

- **What it is**: the create-page binding target. It adds no fields to [`RoomFormModel`](#roomformmodel)
  (line 12), only the one method that turns the entered values into the
  [`RoomDTO`](group-17-conference-domain.md#roomdto) the page posts.
- **Depends on**: [`RoomFormModel`](#roomformmodel) (base),
  [`RoomDTO`](group-17-conference-domain.md#roomdto) from `MMCA.ADC.Conference.Shared.Rooms`
  (line 1), and the solution-wide `EventIdentifierType` alias. No externals.
- **Concept introduced, the server-allocated key for an app-assigned identity.** Room identity is
  **app-assigned**, not database-generated, because the `int` primary key *is* the Sessionize room id
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Room.cs:13`, class at `:13`),
  which is how an imported room keeps a stable identity across refreshes. An organizer-created room has
  no Sessionize id, so someone has to pick one, and that someone is the server, not this page. `ToNew`
  posts `Id = default` (line 22, with the in-code note at line 21), exactly like
  [`SponsorCreateModel`](#sponsorcreatemodel) (`.../Pages/Sponsors/SponsorCreateModel.cs:22`).
  [`RoomService`](#roomservice)`.AddAsync` then sends a default id as `null` in the request's `RoomId`
  field, because an explicit `0` would otherwise read as a client-chosen id
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Rooms/RoomService.cs:29-31`).
  The controller passes `request.RoomId` into
  [`AddRoomCommand`](group-18-conference-application.md#addroomcommand)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/RoomsController.cs:224`),
  and [`AddRoomHandler`](group-18-conference-application.md#addroomhandler), on `command.RoomId is null`,
  takes the highest id already in the reserved range
  `EventInvariants.RoomManualIdRangeStart` to `RoomManualIdRangeEnd` (999_999_000 to 999_999_999,
  [`EventInvariants`](group-17-conference-domain.md#eventinvariants) at
  `.../MMCA.ADC.Conference.Domain/Events/EventInvariants.cs:66,69`) plus one, or the range start when it
  is empty, failing with `Room.ManualIdRangeExhausted` past the end
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/AddRoom/AddRoomHandler.cs:125-144`).
  [`RoomSyncStrategy`](group-18-conference-application.md#roomsyncstrategy) skips any Sessionize room
  whose id falls in that range (`.../Events/UseCases/RefreshFromSessionize/RoomSyncStrategy.cs:95-97`),
  so organizer rooms and imported rooms cannot collide.
  `[Rubric §8, Data Architecture]` assesses how identity is allocated and whether it stays stable:
  this is a deliberate trade of database-generated keys for import-stable ones, with allocation of the
  non-imported keys kept in one place on the server.
- **Walkthrough**
  - `ToNew(EventIdentifierType eventId)` (lines 18-30) is an expression-bodied factory returning a
    fresh [`RoomDTO`](group-17-conference-domain.md#roomdto). `Id` is left at `default` (line 22) and
    every editable property is copied straight off the base (lines 23, 25-29).
  - `EventId = eventId` (line 24) comes in as a parameter rather than living on the model: the owning
    event is picked on the page and never changed afterwards, so it is not a form field (class doc,
    lines 5-10).
- **Why it's built this way**: keeping the create-only concern (build the posted DTO, stamp the owning
  event) on the create model and every shared field on the base is what lets
  [`RoomEditModel`](#roomeditmodel) reuse the rules without inheriting a `ToNew` it must not call.
  Leaving the key to the handler means the reserved-range rule lives only in the application layer.
- **Where it's used**: instantiated once as `_model` on [`RoomCreate`](#roomcreate)
  (`.../Pages/Rooms/RoomCreate.razor.cs:26`) and consumed in `CreateRoomAsync`
  (`.../Pages/Rooms/RoomCreate.razor.cs:95`). Covered by
  `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Rooms/RoomCreateModelTests.cs`.
- **Caveats / not-in-source**: the next id is computed as max-plus-one from a read of the reserved range
  (`AddRoomHandler.cs:128-138`), so two organizer creates racing each other could compute the same id;
  how that surfaces (a key violation on save, a retry) is not determinable from this section's source.

### RoomEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Rooms/RoomEditModel.cs:11` · Level 3 · sealed class

- **What it is**: the binding target for the inline editor on [`RoomDetail`](#roomdetail). Like its
  create sibling it adds no fields to [`RoomFormModel`](#roomformmodel) (line 11), only the two methods
  that move values between the loaded room and the form.
- **Depends on**: [`RoomFormModel`](#roomformmodel) (base) and
  [`RoomDTO`](group-17-conference-domain.md#roomdto) (line 1). No externals beyond
  `ArgumentNullException`.
- **Concept introduced, load-then-project as the edit contract.** A create model needs one direction
  (form to DTO); an edit model needs both, and the pair is deliberately asymmetric about which fields
  survive. `LoadFrom` copies only editable values in; `ToUpdated` puts the edited values back over the
  identity and the owning event **taken from the originally loaded DTO**, never from the form. That is
  what makes "the event is displayed but never edited here" (class doc, lines 8-9) structurally true
  rather than a UI convention: there is no path by which a form field could change `EventId`.
  `[Rubric §24, Forms, Validation & UX Safety]` assesses whether a form can express only legal input:
  moving a room between events is defined as a create plus a delete (doc, lines 8-9), so the edit model
  simply cannot express the illegal operation.
- **Walkthrough**
  - `LoadFrom(RoomDTO room)` (lines 15-25) null-guards with `ArgumentNullException.ThrowIfNull`
    (line 17), then assigns the six editable properties (lines 19-24). It does not touch `Id` or
    `EventId`, because the model has no such properties.
  - `ToUpdated(RoomDTO room)` (lines 33-48) null-guards again (line 35) and returns a new
    [`RoomDTO`](group-17-conference-domain.md#roomdto) whose `Id` (line 39) and `EventId` (line 41)
    come from the passed-in loaded room while everything else comes from the form (lines 40, 42-46).
  - Note what is absent: no `RowVersion`. [`RoomDTO`](group-17-conference-domain.md#roomdto) does not
    implement `IConcurrencyAware` and declares no such property
    (`.../MMCA.ADC.Conference.Shared/Events/RoomDTO.cs:13-49`), unlike
    [`SponsorDTO`](group-17-conference-domain.md#sponsordto)
    (`.../MMCA.ADC.Conference.Shared/Sponsors/SponsorDTO.cs:15,42`).
    [`SponsorEditModel`](#sponsoreditmodel) carries the token; this one has nothing to carry.
- **Why it's built this way**: the DTO is a `record class` with `init`-only members
  (`RoomDTO.cs:13,28`), so "edit" cannot mean mutating the loaded object. Projecting a new DTO from the
  form over the loaded identity is the shape immutability forces, and it makes the set of fields an
  edit is allowed to change readable at a glance.
- **Where it's used**: instantiated once as `_model` on [`RoomDetail`](#roomdetail)
  (`.../Pages/Room/RoomDetail.razor.cs:51`); `LoadFrom` runs in `StartEditing`
  (`.../Pages/Room/RoomDetail.razor.cs:119`) and `ToUpdated` in `SaveChangesAsync`
  (`.../Pages/Room/RoomDetail.razor.cs:147`).

### QuestionCreate

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Questions/QuestionCreate.razor.cs:9` · Level 6 · class (Blazor code-behind)

- **What it is**: the organizer form that defines a feedback question: its text, the entity it attaches to
  (`Event` or `Session`), its input type (`Rating`, `Text`, or `Email`), its sort order, and whether an
  answer is required.
- **Depends on**: extends [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) (declared in
  markup at `.../Pages/Questions/QuestionCreate.razor:8`), which supplies the injected `IToastService`
  `Toast`, the `Form` reference, `IsSaving`, `IsDirty`, `SaveResult`, `MarkDirty` and `SubmitAsync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs:21-56`);
  [`IQuestionUIService`](#iquestionuiservice) (line 11),
  [`QuestionCreateModel`](#questioncreatemodel) (line 33),
  [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions) (line 53),
  [`ConferenceRoutePaths`](#conferenceroutepaths) (lines 24, 51, 55),
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator)
  (line 29). Externals: MudBlazor (`BreadcrumbItem`, `Icons`),
  `System.Security.Cryptography.RandomNumberGenerator` (line 45), the `UnsavedChangesGuard` and
  `ErrorSummary` components (`.../Pages/Questions/QuestionCreate.razor:12,38`), and the
  `IStringLocalizer<QuestionCreate>` injected as `L` (`.../Pages/Questions/QuestionCreate.razor:7`).
- **Concept introduced, the client-minted identifier in a reserved range.**
  [`QuestionDTO`](group-17-conference-domain.md#questiondto)`.Id` is a non-nullable alias over `int`, so the
  form has to put something there. This page fabricates a value with
  `RandomNumberGenerator.GetInt32(999_999_000, 999_999_999)` (line 45), which is the user-created question
  band recorded on the domain side as `QuestionInvariants.ManualIdRangeStart` and `ManualIdRangeEnd`
  ([`QuestionInvariants`](group-17-conference-domain.md#questioninvariants),
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Questions/QuestionInvariants.cs:49,52`),
  the range that sits above every Sessionize-assigned id. The server does not trust the value either way:
  [`CreateQuestionHandler`](group-18-conference-application.md#createquestionhandler) allocates the next
  free id in that range and overwrites the request, with "Caller-provided IDs are ignored" written on the
  line (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Questions/UseCases/Create/CreateQuestionHandler.cs:72-87`).
  The page is written to tolerate that: it navigates using `created.Id` read back from the response
  (line 51), not the value it sent, and the in-code comment (lines 39-41) notes the id is drawn only
  once the form validated, inside the save. Compare
  [`ConferenceCategoryCreate`](#conferencecategorycreate), which posts `Id = default` instead.
  `[Rubric §8, Data Architecture]` (assesses who owns identifier assignment): identity is server-owned
  inside a reserved range, because the same table also holds rows imported from Sessionize under
  externally assigned ids.
  `[Rubric §24, Forms, Validation & UX Safety]`: the validate-then-submit, dirty-guard, and
  cancel-on-disposal rails are not written on this page at all; they live once in
  [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase), and `CreateQuestionAsync`
  (lines 42-53) is a single `SubmitAsync` call. The base ignores a submit while the form is unbound or a
  save is in flight, clears `SaveResult`, validates and toasts `ErrorMessages.ValidationError` on an
  invalid form (`.../Pages/Common/CreatePageBase.cs:61-73`), runs the optional pre-check (lines 75-80),
  sets `IsSaving` and calls the page's save delegate with the inherited `PageToken` (lines 82-85). On
  success it clears `SaveResult` and `IsDirty` before it runs the page's success step (lines 86-91), so
  the `UnsavedChangesGuard` does not fire on the page's own redirect. On failure it keeps the result in
  `SaveResult`, which the page binds to its `ErrorSummary` alongside the form's own validation messages
  (`.../Pages/Questions/QuestionCreate.razor:38`), and also raises `NotifyOnFailure` with the options'
  localizer (`.../Pages/Common/CreatePageBase.cs:94-98`), so the wording survives a snackbar that times
  out while the organizer is still reading the form. An `OperationCanceledException` (the page token is
  cancelled when the component is disposed) ends the submit with `false` (lines 102-105), and `IsSaving`
  is cleared in the `finally` (lines 106-109).
- **Walkthrough**
  - `OnInitialized` (lines 18-30): the Home / Questions / Create breadcrumb trail (lines 21-26), then the
    validation delegate (line 29, with the ADR-027 comment at line 28).
  - The page's own form state is the `_model` (line 33) and the `_validate` delegate (line 37); the form
    reference, the dirty and saving flags and the last failed
    [`Result`](group-01-result-error-handling.md#result) are inherited from
    [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase). The defaults for target entity
    and type live on the model, not the page (see [`QuestionCreateModel`](#questioncreatemodel)).
  - `CreateQuestionAsync` (lines 42-53) returns `Task<bool>`. Its save delegate mints the id (line 45) and
    posts `_model.ToNew(id)` with the token the base hands it (line 46); its success step toasts
    `Snackbar.Created` (line 50) and redirects to `ConferenceRoutePaths.QuestionDetails(created.Id)`
    (line 51); its options set `Localizer = L` (line 53).
  - `NavigateToList` (line 55) is the cancel path back to `/questions`.
- **Why it's built this way**: questions are the schema behind every feedback screen in both the Conference
  and Engagement modules, so they are organizer-authored data rather than configuration. The reserved id
  band is what lets hand-authored questions and imported ones share a table without collisions.
- **Where it's used**: the `/questions/create` organizer route, gated by
  `HasPagePermission(ConferencePermissions.QuestionsManage)`
  (`.../Pages/Questions/QuestionCreate.razor:1-2`), reached from [`QuestionList`](#questionlist)'s create
  button; on success it hands off to [`QuestionDetail`](#questiondetail). It is also the one page in this
  unit with a bUnit component test class,
  [`QuestionCreateTests`](group-29-testing-infrastructure.md#per-project-test-rollup)
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Questions/QuestionCreateTests.cs:19`),
  which asserts that a blank submit shows the model's own required message without MudBlazor's duplicate,
  that the required field keeps its `aria-required` affordance, that an overlong text shows the model's
  max-length message and does not post, and that a valid submit calls `AddAsync` with the defaults and
  navigates to the detail page. `[Rubric §28, Front-End Testing]`.

### QuestionList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Questions/QuestionList.razor.cs:11` · Level 6 · class (Blazor code-behind)

- **What it is**: the organizer browse page for feedback questions. Structurally the twin of
  [`ConferenceCategoryList`](#conferencecategorylist): same base class, same two layouts, same delete flow,
  with the search bound to the question text.
- **Depends on**: extends
  [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) over
  [`QuestionDTO`](group-17-conference-domain.md#questiondto) (line 11, declared in markup at
  `.../Pages/Questions/QuestionList.razor:5`); [`IQuestionUIService`](#iquestionuiservice) (line 31);
  [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem) (line 34, mounted at
  `.../Pages/Questions/QuestionList.razor:10`), which owns the grid, the mobile list and the delete
  dialog that the page reads back through `GridRef` and `MobileListRef` (lines 35-36) and
  `_shell!.DeleteDialog!` (line 79);
  [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem)
  (line 36), [`ListPageActions`](group-15-common-ui-framework.md#listpageactions) (line 78),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (line 84),
  [`ConferenceRoutePaths`](#conferenceroutepaths) (lines 74, 87), and
  [`Result`](group-01-result-error-handling.md#result) (line 56).
- **Concept introduced**: none new. See [`ConferenceCategoryList`](#conferencecategorylist) for the
  base-class contract (the grid reference override, filter persistence, the fetch delegates, the
  inline retry, and the shared delete action).
- **Walkthrough** (only the differences from [`ConferenceCategoryList`](#conferencecategorylist)):
  - One fetch, `FetchQuestionsAsync` (lines 55-58), serves both layouts. `LoadServerData` hands it to the
    base's `LoadServerDataAsync` together with `ApplyFilters` (lines 60-61), and `FetchMobilePage`
    (lines 70-71) is built by the base's `MobilePageFetcher` from the same fetch and the same filters,
    sorting by `QuestionText`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs:1101`).
    `ApplyFilters` (lines 63-67) adds `QuestionText contains <search>` when a search string is present.
  - The fetch passes no `includeChildren`: a question has no children to count, so the list stays a
    plain paged read (line 58). `[Rubric §12, Performance & Scalability]`.
  - `ReloadActiveLayoutAsync` (lines 46-47) forwards the shell's mobile list to the base overload
    (`.../Pages/Common/DataGridListPageBase.cs:1746`), which reloads whichever layout is mounted.
  - `OptionLabel` (lines 21-30, documented at lines 16-20) is the one addition over the category twin: it
    maps a stored question entity, type or source string to a localized label through the
    `Option.{raw}` resource keys the question form also uses (ADR-027), returning an empty string for
    null or empty input and falling back to the raw value when `ResourceNotFound` is set, so a missing
    resource never surfaces the key.
  - `DeleteQuestionAsync` (lines 77-85) passes the shell's delete dialog (line 79) and
    `question.QuestionText` as the confirmation label (line 80), so the dialog names the question being
    removed rather than showing a bare id. `[Rubric §24, Forms, Validation & UX Safety]`.
- **Why it's built this way**: questions are low-volume reference data, so the page needs browse, search,
  and delete but no filters or enrichment; keeping it on the same base means it inherits URL-persisted
  paging, sorting, and the inline retry state for free.
- **Where it's used**: the `/questions` organizer route, gated by
  `HasPagePermission(ConferencePermissions.QuestionsManage)`
  (`.../Pages/Questions/QuestionList.razor:1-2`); the create button opens
  [`QuestionCreate`](#questioncreate) (line 87) and rows open [`QuestionDetail`](#questiondetail)
  (line 74).

### RoomCreate

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Rooms/RoomCreate.razor.cs:10` · Level 6 · class (Blazor code-behind)

- **What it is**: the organizer form that adds a room to an event's venue. It collects the name, the
  owning event, the display order, an optional capacity, floor, location and accessibility note, then
  posts one [`RoomDTO`](group-17-conference-domain.md#roomdto) and routes to the new room's detail
  page. The route is `/rooms/create`, gated by `HasPagePermission(ConferencePermissions.RoomsManage)`
  (`.../Pages/Rooms/RoomCreate.razor:1-2`).
- **Depends on**: extends [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) (declared in
  markup at `.../Pages/Rooms/RoomCreate.razor:7`), which supplies `Toast`, `Form`, `IsSaving`,
  `IsDirty`, `SaveResult`, `MarkDirty` and `SubmitAsync`, and through
  [`CancellablePageBase`](group-15-common-ui-framework.md#cancellablepagebase) the `PageToken`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs:21-56`);
  [`IRoomUIService`](#iroomuiservice) (line 12),
  [`IEventLookupService`](#ieventlookupservice) returning [`EventInfo`](#eventinfo) (lines 13, 25),
  [`ConferenceRoutePaths`](#conferenceroutepaths) (lines 36, 82, 93),
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator)
  (line 41), [`RoomCreateModel`](#roomcreatemodel) (line 20), and
  [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions) (lines 84-88).
  Externals: Blazor (`[Inject]`, `NavigationManager`), MudBlazor (`BreadcrumbItem`, `Icons`), and the
  `IStringLocalizer<RoomCreate>` injected by the template (`.../Pages/Rooms/RoomCreate.razor:6`).
  The markup also uses `UnsavedChangesGuard` and `ErrorSummary` from `MMCA.Common.UI.Components`
  (`.../Pages/Rooms/RoomCreate.razor:11`, `:34`) and the ADC-local `RoomFormFields`
  (`.../Pages/Rooms/RoomCreate.razor:23-26`).
- **Concept introduced, the shared field block plus the shared validation delegate.** The form model
  taught the "declare the rules once" half; this page shows the other half at work. The page owns no
  markup for the fields at all: it renders `RoomFormFields` inside a `MudForm`
  (`.../Pages/Rooms/RoomCreate.razor:22-27`), passes the model, the delegate and the localizer, and
  that same component is rendered by [`RoomDetail`](#roomdetail)'s editor
  (`.../Pages/Rooms/RoomDetail.razor:32-35`). The delegate itself is one field on the page,
  `Func<object, string, IEnumerable<string>> _validate` (line 29), built at line 41 from the model and
  a localizing validator. MudBlazor calls it with `(model, memberPath)` and the model's own
  DataAnnotations decide the outcome, which the in-code comment states directly (lines 27-28).
  `[Rubric §18, UI Architecture]` assesses whether presentation is decomposed so that a change lands in
  one place: the create page and the edit page share the fields, the rules and the localizer wiring,
  and differ only in whether the event picker is offered.
  `[Rubric §24, Forms, Validation & UX Safety]` also applies, and the mechanics now come from
  [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) rather than the page. The base
  validates before it posts and reports with a localized toast rather than a silent no-op
  (`.../Pages/Common/CreatePageBase.cs:68-73`). `IsDirty`, set by `MarkDirty` bound to the field
  block's `OnFieldChanged` (`.../Pages/Rooms/RoomCreate.razor:24`), drives `UnsavedChangesGuard`
  (`.../Pages/Rooms/RoomCreate.razor:11`) so navigating away mid-edit prompts; the base clears it
  **before** it runs the page's success step (`.../Pages/Common/CreatePageBase.cs:88-90`), which is what
  stops the guard from firing on the page's own redirect. A failed save is kept in `SaveResult`, bound
  to the page's `ErrorSummary` alongside the form's own validation messages
  (`.../Pages/Rooms/RoomCreate.razor:34`), and still raises the snackbar through `NotifyOnFailure`
  (`.../Pages/Common/CreatePageBase.cs:94-98`), so the wording survives a snackbar that times out while
  the organizer is still reading the form.
- **Walkthrough**
  - `OnInitializedAsync` (lines 31-60) builds the three breadcrumbs (Home, Rooms, Create, with the last
    `disabled: true` so it renders as the current page, lines 33-38), then builds the validation
    delegate (line 41, with the ADR-027 comment at line 40).
  - It then loads the event lookup through the inherited `PageToken` (line 45). A failed lookup is
    **fatal to initialization** here: it toasts `Snackbar.LoadEventsFailed` and returns (lines 47-48).
    Contrast [`SponsorCreate`](#sponsorcreate), which treats the same failure as non-critical.
  - The default-event rule is the simple one: `if (_eventLookup.Count == 1)` pick that event
    (lines 51-54), assigning the nullable `_eventId`. There is no current-or-next resolution on this page, unlike
    [`SponsorCreate`](#sponsorcreate) (`.../Pages/Sponsor/SponsorCreate.razor.cs:58-65`).
  - The picker is only rendered when there is a real choice: `ShowEventPicker` is bound to
    `_eventLookup is not null && _eventLookup.Count > 1` (`.../Pages/Rooms/RoomCreate.razor:25`), so a
    single-event deployment never shows a one-option dropdown.
  - `_eventId` is a nullable `EventIdentifierType?` (line 23, with the in-code comment at lines 21-22):
    it stays `null` until an event is picked or the only one is preselected, so a failed lookup or an
    untouched picker cannot post the default id 0.
  - `CreateRoomAsync` (lines 68-89) returns `Task<bool>`; the in-code comment (lines 62-67) states its
    order. When no event is chosen, the form is bound and no save is in flight, it validates the form
    itself so the field errors show inline, toasts `EventRequiredMessage` (the localized
    `Validation.EventRequired`, line 91) and returns `false` (lines 70-75): the missing event is reported
    ahead of the form's own validity, because the required picker makes the form invalid too. Otherwise
    it hands off to `SubmitAsync` (lines 77-88): the save delegate posts `_model.ToNew(_eventId!.Value)`
    through [`IRoomUIService`](#iroomuiservice)`.AddAsync` with the token the base passes (line 78), the
    success step toasts `Snackbar.Created` and navigates to
    `ConferenceRoutePaths.RoomDetails(created.Id)` (lines 81-82), and the options carry `Localizer = L`
    plus a `PreCheck` that returns `EventRequiredMessage` when `_eventId` is null (lines 84-88). The base
    runs that pre-check after its own validation await (`.../Pages/Common/CreatePageBase.cs:75-80`), so it
    guards the `_eventId!.Value` read against a value that changed during the await.
  - `OperationCanceledException` is swallowed in `OnInitializedAsync` (lines 56-59) and inside
    `SubmitAsync` (`.../Pages/Common/CreatePageBase.cs:102-105`) as expected during disposal or an
    `InteractiveAuto` render-mode transition (see
    [ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html)).
    `IsSaving` is cleared in the base's `finally` (`.../Pages/Common/CreatePageBase.cs:106-109`), which
    re-enables the submit button after a failure.
  - `NavigateToList` (line 93) is the cancel path. The page declares no `Dispose` of its own: the
    lifetime token and its cancellation belong to
    [`CancellablePageBase`](group-15-common-ui-framework.md#cancellablepagebase).
- **Why it's built this way**: a room is a small entity with one required field, so the page carries no
  cross-field rules and no staged workflow. The two pieces of discipline every create page in this group
  needs, a cancellation token tied to component lifetime and a dirty flag that is cleared only on a
  successful save, come from the shared base instead of being re-implemented on the page.
- **Where it's used**: reached from [`RoomList`](#roomlist)'s create button
  (`.../Pages/Rooms/RoomList.razor.cs:77`); on success it hands off to [`RoomDetail`](#roomdetail).
- **Caveats / not-in-source**: the client-minted room id discussed on
  [`RoomCreateModel`](#roomcreatemodel) is produced inside `ToNew`, so this page never sees or
  validates it.

### QuestionDetail

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Questions/QuestionDetail.razor.cs:14` · Level 8 · class (Blazor code-behind)

- **What it is**: the organizer's view, edit, and delete page for a single feedback question. It is the
  smallest detail page in the group: three editable fields, no lookups, and no child entities.
- **Depends on**: [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) (base class, `.../Pages/Questions/QuestionDetail.razor:7`),
  [`IQuestionUIService`](#iquestionuiservice) (line 18),
  [`QuestionEditModel`](#questioneditmodel) (line 61),
  [`IToastService`](group-15-common-ui-framework.md#itoastservice) (line 20),
  [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions) for `NotifyOnFailure`
  (lines 151,193),
  [`CommittedWriteReload`](#committedwritereload) (field at line 64),
  [`ConferenceRoutePaths`](#conferenceroutepaths) (lines 49,206),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (line 141), and
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) (line 54). Externals: MudBlazor
  `MudForm`, plus the `DetailLoadStateContent`, `ErrorSummary`, `UnsavedChangesGuard`, and
  `DeleteConfirmation` components (`.../Pages/Questions/QuestionDetail.razor:19,42,12,81`).
- **Concept introduced**: none new. Typed route-id binding, load-once-on-parameters, the edit buffer, the
  `RowVersion` round trip, and refetch-after-save are all covered on
  [`ConferenceCategoryDetail`](#conferencecategorydetail) and
  [`QuestionEditModel`](#questioneditmodel). The page-scoped `CancellationTokenSource`
  (`PageToken`), the load state machine (`LoadState`, `BeginLoad`, `CompleteLoad`), the `IsEditing` /
  `IsDirty` pair, and `BeginEdit` / `EndEdit` are inherited from
  [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase)
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DetailPageBase.cs:38,52,59,78,98,101,120,127`)
  rather than declared here, so the code-behind carries none of that plumbing itself.
  `[Rubric Section 8, Data Architecture]`: the immutable-after-create fields (`QuestionEntity`, `QuestionType`)
  are round-tripped by [`QuestionEditModel.ToUpdated`](#questioneditmodel) rather than omitted, so the
  update contract stays a full replacement.
  `[Rubric Section 11, Security]`: organizer-only route (`.../Pages/Questions/QuestionDetail.razor:2`).
- **Walkthrough**
  - `OptionLabel` (lines 31-40) localizes a stored question entity, type or source through the
    `Option.{raw}` resource keys shared with the question form (ADR-027): empty input yields an empty
    string, and a value with no resource falls back to the raw value rather than the missing key.
  - `OnInitialized` (lines 43-55): the Home / Questions / Details breadcrumb trail, then the validation
    delegate (line 54).
  - The route id is already typed: `[Parameter] public QuestionIdentifierType Id` (line 22) and
    `_loadedId` is a `QuestionIdentifierType?`, so the page does no string parsing.
  - `OnParametersSetAsync` (lines 72-81) is synchronous: the `_loadedId` guard returns
    `Task.CompletedTask` (lines 74-77), otherwise it records the id and returns `LoadAsync()` (line 80).
  - `LoadAsync` (lines 83-103) is a separate method so the markup's Retry can call it again
    (`.../Pages/Questions/QuestionDetail.razor:22`). It calls the inherited `BeginLoad()` (line 86),
    which supersedes any load already in flight, resets `LoadState` to `Loading`, and returns a
    `(token, generation)` pair (`.../Pages/Common/DetailPageBase.cs:59-64`). `GetByIdAsync(Id, ...)`
    runs with that `token` instead of `PageToken` (line 90), and the page adopts the question only when
    `CompleteLoad(generation, result)` returns true and the value unwraps (line 94). `CompleteLoad`
    ignores a superseded generation and otherwise sets `LoadState` to `Loaded`, `NotFound`, or `Failed`
    (`.../Pages/Common/DetailPageBase.cs:78-95`). A not-found or failed load raises no toast: the
    template's `DetailLoadStateContent` states it, with Retry for a failure
    (`.../Pages/Questions/QuestionDetail.razor:17-23`).
  - `StartEditingAsync` (lines 105-127) is asynchronous. It asks
    [`CommittedWriteReload`](#committedwritereload)`.EnsureCurrentAsync` (line 114) to re-read the question
    when an earlier committed save's reload failed, and returns without opening the editor if that yields
    nothing. Otherwise it adopts the current record into `Question`, loads the edit model from it (line 120)
    and opens the editor with the inherited `BeginEdit` (line 121); `OperationCanceledException` is
    swallowed (lines 123-126). `CancelEditing` (line 129) is a one-line forward to the inherited `EndEdit`.
  - `SaveChangesAsync` (lines 131-173): validate (lines 138-143), `UpdateAsync(_model.ToUpdated(Question))`
    (line 148), then refetch (line 156). The update has already committed at that point, so
    `_writeReload.TryAdopt` (line 157) adopts the refreshed record and toasts `Snackbar.Updated` on success
    (lines 159-160), or toasts `Snackbar.SavedRefreshFailed` when the reload fails; either way the editor
    closes with `EndEdit` (line 163), so a failed reload does not strand the organizer in edit mode.
  - `DeleteQuestionAsync` (lines 175-204): confirm with the question text as the label (line 182) and
    return when it is declined (`!confirmed`, lines 183-186; `DeleteConfirmation.ShowAsync` yields a plain
    `bool`, `MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Forms/DeleteConfirmation.razor:24`),
    delete (line 190), and navigate back to the list (line 198).
- **Why it's built this way**: a question's entity and type determine how every existing answer was
  captured, so changing them after answers exist would invalidate stored data; restricting the edit surface
  to text, order, and required-ness is the simplest way to keep answers interpretable.
- **Where it's used**: the `/questions/{Id}` organizer route (`.../Pages/Questions/QuestionDetail.razor:1-2`),
  reached from [`QuestionList`](#questionlist) rows and from [`QuestionCreate`](#questioncreate)'s success
  redirect.

### RoomDetail

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Rooms/RoomDetail.razor.cs:16` · Level 8 · class (Blazor code-behind)

- **What it is**: the organizer's single-room page at `/rooms/{Id:int}`
  (`.../Pages/Rooms/RoomDetail.razor:1`, `HasPagePermission(ConferencePermissions.RoomsManage)` at
  `:2`). It loads one room, renders it read-only, flips into an inline editor bound to
  [`RoomEditModel`](#roomeditmodel), deletes behind a confirmation dialog, and manages the room's door
  check-in code: its QR code, whether the server requires it, and a confirmed rotation.
- **Depends on**: [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) (base class, `.../Pages/Rooms/RoomDetail.razor:7`),
  [`IRoomUIService`](#iroomuiservice) (line 20),
  [`IEventLookupService`](#ieventlookupservice) (line 21),
  [`IToastService`](group-15-common-ui-framework.md#itoastservice) (line 23),
  [`IAppDialogService`](group-15-common-ui-framework.md#iappdialogservice) (line 24) for the rotation
  confirmation, [`RoomEditModel`](#roomeditmodel) (line 65), [`RoomDTO`](group-17-conference-domain.md#roomdto)
  (line 47), [`RoomCheckInCodeDTO`](group-17-conference-domain.md#roomcheckincodedto) (returned by
  `GetCheckInCodeAsync` and `RotateCheckInCodeAsync`, `.../Services/Rooms/IRoomUIService.cs:16,19`),
  [`CommittedWriteReload`](#committedwritereload) (field at line 68),
  [`ConferenceRoutePaths`](#conferenceroutepaths) (lines 38, 303 and
  `.../Pages/Rooms/RoomDetail.razor:64`),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (line 196),
  [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions) for `NotifyOnFailure`
  (lines 113, 131, 206, 248, 283), and
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) (line 43). Externals: Blazor
  (`[Parameter]`, `NavigationManager`), MudBlazor (`MudForm`, `MudSimpleTable`, `BreadcrumbItem`),
  `System.Globalization.CultureInfo` (line 161). The markup composes `DetailLoadStateContent`,
  `ErrorSummary`, `UnsavedChangesGuard`, `QrCodeButton` and `DeleteConfirmation` from
  `MMCA.Common.UI.Components` (`.../Pages/Rooms/RoomDetail.razor:19,42,12,64,125`).
- **Concept introduced, the load-state detail page and the typed route parameter.** The template is a
  single `if / else if / else` chain: anything short of a loaded room, then the editor, then the
  read-only card (`.../Pages/Rooms/RoomDetail.razor:17,24,52`). The first branch hands the inherited
  `LoadState` ([`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate)) to
  `DetailLoadStateContent`, which renders loading, not-found, or failed-with-Retry
  (`.../Pages/Rooms/RoomDetail.razor:19-22`), so a missing room and an unreachable one never share the
  same body. That chain is why the page never renders a half-populated card.
  The other mechanic on this page is how the route id is handled. `Id` is declared
  `[Parameter] public RoomIdentifierType Id` (line 26), the module's identifier alias, so the code-behind
  passes it straight to `GetByIdAsync(Id, ...)` (line 95) with no string parsing in between.
  [`SponsorDetail`](#sponsordetail) binds its id the same way, with a constrained `{Id:int}` route and an
  `int` parameter (`.../Pages/Sponsor/SponsorDetail.razor:1`,
  `.../Pages/Sponsor/SponsorDetail.razor.cs:27`).
  The reload guard is worth internalizing: `OnParametersSetAsync` returns immediately when
  `Id == _loadedId` (lines 79-82), where `_loadedId` is a `RoomIdentifierType?`. Blazor calls `OnParametersSetAsync` on every parameter set, not only
  on navigation, so without this guard an unrelated re-render would refetch the room.
  `[Rubric Section 19, State Management]` assesses whether component state is fetched once and
  invalidated deliberately: `_loadedId` is the invalidation key, and `_events` is fetched only when
  still null (line 112), so switching rooms does not refetch the event lookup.
  The check-in code is a second piece of state read beside the room rather than with it: the room reads
  are anonymous and never carry the code (the in-code comment at lines 106-107), so `LoadAsync` calls
  `ReadCheckInCodeAsync` (line 108) on the same guarded token. That method (lines 128-141) keeps "no code
  issued" apart from "could not read": a successful read sets `CheckInCode` (null when none was issued),
  `CheckInCodeRequired`, and clears `CheckInCodeReadFailed` (lines 131-136); a failed one toasts through
  `NotifyOnFailure`, nulls the code and sets `CheckInCodeReadFailed` (lines 139-140). The template renders
  the `QrCodeButton` only when the read did not fail (`.../Pages/Rooms/RoomDetail.razor:62-64`) and
  otherwise shows an error with a retry button (`.../Pages/Rooms/RoomDetail.razor:93-100`), so a print
  can never silently lose the code (the property's doc comment, lines 56-60).
  `[Rubric Section 24, Forms, Validation & UX Safety]` shows up in the edit lifecycle:
  `StartEditingAsync` seeds the model and opens the editor with the inherited `BeginEdit`
  (lines 163-182), `CancelEditing` is a one-line forward to the inherited `EndEdit` (line 184), and a
  committed save re-reads the room from the server before leaving edit mode (lines 211-218) rather than
  trusting the local projection.
- **Walkthrough**
  - `OnInitialized` (lines 32-44) builds the breadcrumbs synchronously and constructs the shared
    validation delegate (line 43), the same one-line wiring [`RoomCreate`](#roomcreate) uses.
  - `OnParametersSetAsync` (lines 77-86) is synchronous: past the guard it sets `_loadedId` and returns
    `LoadAsync()` (line 85). `LoadAsync` (lines 88-122) is its own method because the template's Retry
    calls it again (`.../Pages/Rooms/RoomDetail.razor:22`).
  - `LoadAsync` calls the inherited `BeginLoad()` (line 91), which supersedes any load already in
    flight through [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard), resets
    `LoadState` to `Loading`, and returns a `(token, generation)` pair
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DetailPageBase.cs:48-53`). It fetches
    the typed `Id` through [`IRoomUIService`](#iroomuiservice)`.GetByIdAsync` with that `token` rather
    than `PageToken` (line 95), then returns unless `CompleteLoad(generation, result)` is true and the
    room unwraps (lines 99-102). `CompleteLoad` drops a superseded generation and otherwise sets
    `LoadState` to `Loaded`, `NotFound` (when the
    [`Result`](group-01-result-error-handling.md#result) is not-found), or `Failed`
    (`.../Pages/Common/DetailPageBase.cs:78-95`). A not-found or failed room load raises no toast; the
    page body states it.
  - With the room adopted (line 104), the load reads the check-in code (line 108), then loads the event
    lookup once, lazily (lines 112-116), also on the guarded `token` (line 112). The in-code comment
    (lines 110-111) notes that a failed lookup is reported through `NotifyOnFailure` (line 113) and stops
    the load, with the room itself already adopted.
  - `RetryCheckInCodeAsync` (lines 143-158) re-reads the code with `PageToken` (line 152), swallowing
    `OperationCanceledException`; it is bound to the retry button
    (`.../Pages/Rooms/RoomDetail.razor:99`).
  - `GetEventName` (lines 160-161) resolves an event's display name from the lookup, falling back to
    the raw id under `CultureInfo.InvariantCulture`. The template only renders the event row when there
    is more than one event to distinguish (`.../Pages/Rooms/RoomDetail.razor:75`).
  - `StartEditingAsync` (lines 163-182) asks
    [`CommittedWriteReload`](#committedwritereload)`.EnsureCurrentAsync` (lines 167-168) to re-read the
    room when an earlier committed save's reload failed, and returns without opening the editor if that
    yields nothing. Otherwise it adopts the current record into `Room` (line 174), loads the edit model
    from it (line 175) and opens the editor with `BeginEdit` (line 176); `OperationCanceledException`
    is swallowed (lines 178-181). `CancelEditing` (line 184) forwards to `EndEdit`.
  - `SaveChangesAsync` (lines 186-228) validates the form (lines 193-198), posts
    `_model.ToUpdated(Room)` through `UpdateAsync` (line 203), then re-fetches the room (line 211).
    The update has already committed, so `_writeReload.TryAdopt` (line 212) either swaps `Room` for the
    refreshed instance and toasts `Snackbar.Updated` (lines 214-215), or toasts
    `Snackbar.SavedRefreshFailed`; either way the editor closes with `EndEdit` (line 218).
    `IsSaving` is cleared in the `finally` (lines 224-227).
  - `DeleteRoomAsync` (lines 230-259) awaits `_deleteConfirm.ShowAsync(Room.Name)` (line 237) and
    returns on a declined confirmation (`!confirmed`, lines 238-241; `ShowAsync` yields a plain `bool`,
    `MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Forms/DeleteConfirmation.razor:24`), then calls
    [`IRoomUIService`](#iroomuiservice)`.DeleteAsync(Room.Id, Room.EventId, PageToken)` (line 245),
    toasts and navigates back to the list.
  - `RotateCheckInCodeAsync` (lines 261-301) returns when there is no room or a rotation is already in
    flight (lines 263-266), then asks for confirmation through `IAppDialogService.ConfirmAsync` with
    `destructive: true` (lines 268-273), because the service issues a new code and the previous printed
    QR stops working (`.../Services/Rooms/IRoomUIService.cs:18`). It sets `IsRotating` (line 279), which
    disables the rotate button (`.../Pages/Rooms/RoomDetail.razor:114`), posts
    `RotateCheckInCodeAsync(Room.Id, Room.EventId, PageToken)` (line 282), and on success adopts the new
    code and required flag, clears the read-failed flag and toasts `CheckInCode.Rotated` (lines 288-291).
    `IsRotating` is cleared in the `finally` (lines 297-300).
- **Why it's built this way**: an inline editor on the same page as the read-only record keeps the
  organizer's context (they are looking at the room they are changing) and lets one component,
  `RoomFormFields`, serve both create and edit. Re-fetching after a successful update is the honest
  choice: the server may have normalized values, and the page then shows what was actually stored.
  Because the update has already committed when that re-fetch runs, a failed reload ends the edit
  anyway and leaves `CommittedWriteReload` to re-read before the next edit opens.
- **Where it's used**: it is the navigation target of [`RoomCreate`](#roomcreate) on success
  (`.../Pages/Rooms/RoomCreate.razor.cs:82`) and of every row link and mobile card on
  [`RoomList`](#roomlist) (`.../Pages/Rooms/RoomList.razor.cs:64`,
  `.../Pages/Rooms/RoomList.razor:64,74,81,96,102`). Its `QrCodeButton` points at
  `ConferenceRoutePaths.RoomCheckInLink(Room.Id, CheckInCode)` (`.../Pages/Rooms/RoomDetail.razor:64`),
  which resolves to the Engagement-owned `/engage/rooms/{id}` landing page, with `?code=` appended when
  a code has been issued (`.../MMCA.ADC.Conference.UI/ConferenceRoutePaths.cs:68-71`), so the printed
  code takes an attendee to self check-in rather than to this management screen.
- **Caveats / not-in-source**: the delete call binds the ADC-specific overload
  `DeleteAsync(RoomIdentifierType roomId, EventIdentifierType eventId, CancellationToken)`
  (`.../Services/Rooms/IRoomUIService.cs:13`), not the base `IEntityService.DeleteAsync(id, ...)`. That
  overload issues `DELETE rooms/{roomId}?eventId={eventId}` (`.../Services/Rooms/RoomService.cs:45-48`),
  which the API's delete route needs: it declares `[FromQuery] EventIdentifierType eventId` and builds
  `new RemoveRoomCommand(eventId, id)` from it
  (`.../MMCA.ADC.Conference.API/Controllers/Events/RoomsController.cs:267-274`). [`RoomList`](#roomlist)
  calls the same overload (`.../Pages/Rooms/RoomList.razor.cs:71`), so both delete paths carry the
  owning event. The base `DeleteAsync(id, cancellationToken)` is still reachable on the same service, and
  a call shaped `DeleteAsync(Room.Id, PageToken)` would bind it and send no `eventId`; nothing but review
  and the page tests keeps the two-argument form out.

### RoomList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Rooms/RoomList.razor.cs:12` · Level 10 · class (Blazor code-behind)

- **What it is**: the organizer's room index at `/rooms` (`.../Pages/Rooms/RoomList.razor:4-5`, gated by
  `HasPagePermission(ConferencePermissions.RoomsManage)`): a server-paged, sortable, filterable grid on
  desktop and an infinite-scroll card list on mobile, both inside one `ListPageShell`, with a name
  search and an event filter.
- **Depends on**: [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) as its base
  (line 12, declared in markup at `.../Pages/Rooms/RoomList.razor:6`),
  [`IRoomUIService`](#iroomuiservice) (line 17),
  [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem) (line 20, mounted at
  `.../Pages/Rooms/RoomList.razor:11`),
  [`ListPageActions`](group-15-common-ui-framework.md#listpageactions) (line 68),
  [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem)
  (line 22), [`ConferenceRoutePaths`](#conferenceroutepaths) (lines 64, 77),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (line 74),
  [`Result`](group-01-result-error-handling.md#result) (line 45) and
  [`RoomDTO`](group-17-conference-domain.md#roomdto). Externals: MudBlazor (`MudDataGrid`,
  `GridState`, `GridData`), Blazor `NavigationManager`.
- **Concept introduced**: none new at the page level. The event-scoped list machinery lives in
  [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto)
  (`.../Pages/Common/EventFilteredListPageBase.cs:25`), which sits on
  [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto). This page is
  worth reading as the **minimal** derivation: it overrides only the three hooks the base declares
  abstract or virtual for page-specific state, and inherits everything else.
  `[Rubric §1, SOLID]` assesses whether a base class exposes the right extension points: the three
  overrides here (`SavePageFilters`, `RestorePageFilters`, `ReloadForEventFilterAsync`, lines 26, 29,
  35) plus `GridRef` and `MobileListRef` (lines 21-22) and `Title` (line 15) are the entire contract,
  and everything else the page needs (the event lookup, the persisted `eventId` filter, the
  current-or-next default) comes for free.
  `[Rubric §22, Responsive and Cross-Browser]` assesses whether the layout adapts rather than shrinks:
  the shell is handed `IsMobile` (`.../Pages/Rooms/RoomList.razor:15`) and switches between the card
  template (`:37-53`) and the grid columns (`:61-112`), and within the grid three columns carry
  `HeaderClass="hide-below-desktop" CellClass="hide-below-desktop"` (`:79,94,100`), so capacity, floor
  and location drop out on narrow viewports instead of forcing a horizontal scroll.
  `[Rubric §23, Front-End Performance]` assesses payload and round-trip discipline: paging, sorting and
  filtering are all server-side (`ServerData="LoadServerData"`, `.../Pages/Rooms/RoomList.razor:16`).
- **Walkthrough**
  - `SavePageFilters` / `RestorePageFilters` (lines 26-30) persist exactly one page-specific value, the
    search string, under the key `search`. The event filter is persisted by the base.
  - `ReloadActiveLayoutAsync` (lines 32-33) forwards the shell's mobile list to the base overload
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs:1879`), which
    reloads whichever of the mobile list or the grid is actually mounted.
    `ReloadForEventFilterAsync` (line 35) is the abstract hook
    (`.../Pages/Common/EventFilteredListPageBase.cs:91`) the base calls when the event picker changes
    (`.../Pages/Common/EventFilteredListPageBase.cs:227`), and it simply forwards.
  - One fetch, `FetchRoomsAsync` (lines 45-47), serves both layouts; `LoadServerData` (lines 49-50)
    hands it to the base's `LoadServerDataAsync` with `ApplyFilters`. The in-code comment (lines 43-44)
    states the ordering rule: the base waits for the event load before `ApplyFilters` reads the selected
    event. That wait is `EventFilteredListPageBase`'s override of `OnBeforeFetchAsync`, which returns
    `WaitForEventsAsync()` (`.../Pages/Common/EventFilteredListPageBase.cs:204,213`), the hook the base's
    fetch paths await before building filters (`.../Pages/Common/DataGridListPageBase.cs:944,988`).
  - `ApplyFilters` (lines 52-57) contributes the page-specific `Name` `contains` filter when a search
    string is present (lines 54-55), then calls the base's `ApplyEventFilter` (line 56), which adds
    `EventId` `equals` when an event is selected
    (`.../Pages/Common/EventFilteredListPageBase.cs:216`).
  - `FetchMobilePage` (lines 60-61) is the mobile equivalent, built by the base's `MobilePageFetcher`
    (`.../Pages/Common/DataGridListPageBase.cs:968`) from the same fetch and the same `ApplyFilters`,
    sorted by `Name`. Both layouts therefore query with identical semantics.
  - `DeleteRoomAsync` (lines 67-75) hands the whole confirm-delete-toast-reload sequence to
    [`ListPageActions`](group-15-common-ui-framework.md#listpageactions)`.DeleteWithConfirmationAsync`
    (`.../MMCA.Common.UI/Pages/Common/ListPageActions.cs:56`), passing the shell's delete dialog
    (`_shell!.DeleteDialog!`, line 69), the row's name, the delete call, the toast service, the success
    message, a failure-message factory and the reload callback. Note the delete call here is the
    **ADC-specific** overload `RoomService.DeleteAsync(room.Id, room.EventId)` (line 71,
    `.../Services/Rooms/IRoomUIService.cs:13`), which appends `?eventId=` to the request
    (`.../Services/Rooms/RoomService.cs:45-48`).
  - The inline retry for a failed fetch belongs to the shell, which is handed the base's `LoadFailed`
    (`.../Pages/Rooms/RoomList.razor:17`); the page declares no retry method of its own.
  - `NavigateToCreate` (line 77) and `OnMobileCardClick` (lines 63-64) are the two navigation edges.
  - The event column and the mobile card's event line are both conditional on
    `Events is not null && Events.Count > 1` (`.../Pages/Rooms/RoomList.razor:40,67`), so a
    single-event deployment shows no redundant column.
- **Why it's built this way**: rooms are a small, flat list that organizers scan rather than search
  deeply, so the page spends its budget on making the same data legible on a phone at the venue (the
  card layout) and on a laptop (the grid), from one set of filters.
- **Where it's used**: it is the `/rooms` route reached from the Rooms breadcrumb on both
  [`RoomCreate`](#roomcreate) and [`RoomDetail`](#roomdetail), and it navigates on to both of them.
- **Caveats / not-in-source**: the mobile card shows the capacity line only when `item.Capacity > 0`
  (`.../Pages/Rooms/RoomList.razor:44`), so a room recorded with a capacity of zero is displayed
  identically to one with no capacity recorded at all, even though
  [`RoomDTO`](group-17-conference-domain.md#roomdto)`.Capacity` is nullable and can distinguish them
  (`.../MMCA.ADC.Conference.Shared/Events/RoomDTO.cs:37`).

### SponsorFormModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sponsors/SponsorFormModel.cs:26` · Level 2 · abstract class

- **What it is**: the sponsor equivalent of [`RoomFormModel`](#roomformmodel): one abstract class
  (line 25) holding the ten editable sponsor fields and the DataAnnotations that govern them, shared
  by [`SponsorCreateModel`](#sponsorcreatemodel) and [`SponsorEditModel`](#sponsoreditmodel).
- **Depends on**: [`SponsorDTO`](group-17-conference-domain.md#sponsordto) for every length cap and
  [`SponsorTier`](group-17-conference-domain.md#sponsortier) for the package enum (line 2), plus
  [`AbsoluteUrlAttribute`](group-15-common-ui-framework.md#absoluteurlattribute) from
  `MMCA.Common.UI.Validation` (line 3). Externals: `System.ComponentModel.DataAnnotations` (line 1).
- **Concept introduced, the nullable enum as "not chosen yet".** The shared-form-model pattern itself
  was taught on [`RoomFormModel`](#roomformmodel); what is new here is `Tier`. It is declared
  `SponsorTier?` and `[Required]` (lines 74-75), and the doc comment states the reason plainly (lines
  69-73): `SponsorTier.Platinum` is the enum's zero value, so a non-nullable `SponsorTier Tier` would
  make "the organizer has not picked a package yet" indistinguishable from "the top package", and an
  unmade choice would be silently sold as Platinum. Making the property nullable moves that ambiguity
  into the type system, and `[Required]` turns it into a validation error the organizer sees.
  `[Rubric §24, Forms, Validation & UX Safety]` assesses whether a form can express only legal input:
  a default-valued enum is exactly the class of bug this rules out, and it is a **commercial** field,
  so the failure mode is a wrong invoice rather than a cosmetic one.
  The second new idea is URL validation. Three fields (`LogoUrl` line 46, `WebsiteUrl` line 51,
  `LinkedInUrl` line 56) each carry `[AbsoluteUrl(ErrorMessage = "Error.AbsoluteUrl")]` on top of
  their `[MaxLength]`, from
  [`AbsoluteUrlAttribute`](group-15-common-ui-framework.md#absoluteurlattribute)
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Validation/AbsoluteUrlAttribute.cs:26`).
  `[Rubric §26, Front-End Security]` assesses whether untrusted input reaches a rendering or
  navigation surface unchecked: `LogoUrl` is rendered as an image source and `WebsiteUrl` and
  `LinkedInUrl` as outbound links on [`SponsorDetail`](#sponsordetail)
  (`.../Pages/Sponsor/SponsorDetail.razor:59`, `:119`, `:123`), so requiring an absolute URL at entry
  is the first line of defence, and the links themselves carry `rel="noopener noreferrer"`
  (`.../Pages/Sponsor/SponsorDetail.razor:119,123`).
  `[Rubric §27, Internationalization]` applies exactly as on the room model: every `ErrorMessage` is a
  resource key resolved by the page's localizer (doc, lines 16-17,
  [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)). Note the key prefix
  differs from the room model's: sponsors use `Error.*` (lines 32, 36, 40) where rooms use
  `Validation.*`.
- **Walkthrough**
  - `NameRequiredKey = "Error.NameRequired"` (line 32) and `TierRequiredKey = "Error.TierRequired"`
    (line 67) are the two required-message keys, named as constants for the same reason as on the room
    model (doc, lines 27-31).
  - `Name` (line 37) is `[Required]` plus `[MaxLength(SponsorDTO.NameMaxLength)]`, 200 characters
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sponsors/SponsorDTO.cs:18`).
  - `Description` (line 41) is capped at `SponsorDTO.DescriptionMaxLength`, 2000 (`SponsorDTO.cs:24`).
  - `LogoUrl` (line 46), `WebsiteUrl` (line 51) and `LinkedInUrl` (line 56) each pair `[AbsoluteUrl]`
    with a 2000-character cap (`SponsorDTO.cs:21,27,30`).
  - `TwitterHandle` (line 60) is a handle, not a URL, so it gets a `[MaxLength]` of 100
    (`SponsorDTO.cs:33`) and deliberately no `[AbsoluteUrl]`.
  - `BoothNumber` (line 64) is capped at 50 (`SponsorDTO.cs:36`).
  - `Tier` (line 75), `Sort` (line 78) and `IsExhibitor` (line 81) close the model out. `Sort` and
    `IsExhibitor` are the attribute-free properties the class doc calls out (lines 19-23).
- **Why it's built this way**: sponsors are the one Conference entity where a wrong field costs money,
  so the model spends its complexity budget on the two fields that can be wrong silently (the tier's
  zero value and a malformed branding URL) and stays plain everywhere else.
- **Where it's used**: subclassed by [`SponsorCreateModel`](#sponsorcreatemodel) and
  [`SponsorEditModel`](#sponsoreditmodel); bound as the `Model` parameter of `SponsorFormFields`
  (`.../Pages/Sponsor/SponsorFormFields.razor:103`), rendered by [`SponsorCreate`](#sponsorcreate) and
  [`SponsorDetail`](#sponsordetail).
- **Caveats / not-in-source**: `TwitterHandle` has no format rule at all, so a full URL pasted into it
  passes validation. What the detail page does with it is render it as text through a localized
  template (`.../Pages/Sponsor/SponsorDetail.razor:127`), not as a link.

### SponsorCreateModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sponsors/SponsorCreateModel.cs:11` · Level 3 · sealed class

- **What it is**: the create-page binding target for sponsors. It adds one method to
  [`SponsorFormModel`](#sponsorformmodel) (line 11) and no fields.
- **Depends on**: [`SponsorFormModel`](#sponsorformmodel) (base),
  [`SponsorDTO`](group-17-conference-domain.md#sponsordto) and the `EventIdentifierType` alias (line 1).
- **Concept introduced**: none new. This is the create half of the load-then-project pair taught on
  [`RoomCreateModel`](#roomcreatemodel), with the server-minted-key variant rather than the
  client-minted one.
- **Walkthrough**
  - `ToNew(EventIdentifierType eventId)` (lines 19-36) returns a fresh
    [`SponsorDTO`](group-17-conference-domain.md#sponsordto).
  - `Id = default` (line 22): unlike rooms, sponsor ids are server-allocated, so the page posts a
    placeholder and reads the real key back off the response
    (`.../Pages/Sponsor/SponsorCreate.razor.cs:113` navigates to `created.Id`).
  - `Tier = Tier!.Value` (line 26) is the one null-forgiving operator on the model, and the in-code
    comment above it states the justification: the form's `[Required]` rule gates the submit, so a
    validated model always carries a tier (line 25, rule at `.../Pages/Sponsor/SponsorFormModel.cs:74`).
  - `EventId = eventId` (line 33) arrives as a parameter for the same reason as on rooms: the owning
    event is chosen on the page and fixed thereafter (doc, lines 14-15).
- **Why it's built this way**: the tier opens unset on purpose (class doc, lines 8-9), because it is a
  paid package and inheriting the enum's zero value would sell Platinum by accident. The nullable
  property is the mechanism; this factory is where the nullability is discharged, once, at the point
  the form has already been validated.
- **Where it's used**: instantiated as `_model` on [`SponsorCreate`](#sponsorcreate)
  (`.../Pages/Sponsor/SponsorCreate.razor.cs:76`), consumed in `CreateSponsorAsync`
  (`.../Pages/Sponsor/SponsorCreate.razor.cs:104`).
- **Caveats / not-in-source**: the `!` on line 26 is only as safe as the caller's validation.
  `CreateSponsorAsync` does check both `_form.IsValid` and `_eventId is null` before calling
  (`.../Pages/Sponsor/SponsorCreate.razor.cs:95`), but nothing on this type enforces that contract.

### SponsorEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sponsors/SponsorEditModel.cs:12` · Level 3 · sealed class

- **What it is**: the binding target for the inline editor on [`SponsorDetail`](#sponsordetail), adding
  `LoadFrom` and `ToUpdated` to [`SponsorFormModel`](#sponsorformmodel) (line 12).
- **Depends on**: [`SponsorFormModel`](#sponsorformmodel) (base) and
  [`SponsorDTO`](group-17-conference-domain.md#sponsordto) (line 1).
- **Concept introduced, carrying the concurrency token through the round trip.** The load-then-project
  shape itself was taught on [`RoomEditModel`](#roomeditmodel). The difference here is line 45:
  `RowVersion = sponsor.RowVersion`. [`SponsorDTO`](group-17-conference-domain.md#sponsordto)
  implements `IConcurrencyAware` and carries a `byte[] RowVersion`
  (`.../MMCA.ADC.Conference.Shared/Sponsors/SponsorDTO.cs:15,42`), so the token the page loaded must
  survive back to the server for optimistic-concurrency checking to mean anything. Notice that
  `RowVersion` is **not** a property on [`SponsorFormModel`](#sponsorformmodel): it is never bound to a
  control and never editable, it is simply threaded from the loaded DTO through the projection.
  `[Rubric §8, Data Architecture]` assesses concurrency control: an edit form that dropped the token
  would turn every save into a last-writer-wins overwrite, silently. Keeping the token off the form
  model and on the projection is what makes dropping it impossible by construction.
- **Walkthrough**
  - `LoadFrom(SponsorDTO sponsor)` (lines 16-30) null-guards (line 18) and copies the ten editable
    values, including `Tier = sponsor.Tier` (line 21), which widens the non-nullable DTO enum into the
    model's nullable one.
  - `ToUpdated(SponsorDTO sponsor)` (lines 38-60) null-guards (line 40) and projects a new DTO: `Id`
    (line 44), `RowVersion` (line 45) and `EventId` (line 56) from the loaded sponsor, everything else
    from the form (lines 46-55, 57-58).
  - `Tier = Tier!.Value` (line 49) discharges the nullability exactly as the create model does, with
    the same comment naming the `[Required]` rule that guarantees it (line 48).
- **Why it's built this way**: the owning event is absent from the editable set for the same reason as
  on rooms (moving a sponsorship between events is a create plus a delete, doc lines 8-10), and the
  three carried-through values (identity, token, event) are exactly the three a UI must not be able to
  change.
- **Where it's used**: instantiated as `_model` on [`SponsorDetail`](#sponsordetail)
  (`.../Pages/Sponsor/SponsorDetail.razor.cs:64`); `LoadFrom` in `StartEditing`
  (`.../Pages/Sponsor/SponsorDetail.razor.cs:132`), `ToUpdated` in `SaveChangesAsync`
  (`.../Pages/Sponsor/SponsorDetail.razor.cs:160`).

### CommittedWriteReload

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Common/CommittedWriteReload.cs:16` · Level 3 · internal sealed class (page collaborator)

- **What it is**: a tiny internal state holder that a detail page owns one of, to answer one question:
  "my write committed on the server but the reload that should have refreshed the page failed, so is what
  I am showing now older than the server's copy?" Its only state is `IsStale` (line 19, private setter).
- **Depends on**: [`Result`](group-01-result-error-handling.md#result) (the reload outcome, read with
  `TryGetValue`, lines 33 and 68), [`IToastService`](group-15-common-ui-framework.md#itoastservice) for the
  warning (line 40), and `IStringLocalizer` plus
  [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions)`.NotifyOnFailure` for a failed
  re-read (line 74). Externals: `[MaybeNullWhen(false)]` on the `out TDto refreshed` parameter (line 31),
  so a caller that gets `true` back may read the record without a null check, whatever `TDto`'s
  nullability.
- **Concept introduced, a committed write is not a failed write.** A save that posts an update and then
  re-fetches has two outcomes that look like one: the update failed, or the update succeeded and only the
  follow-up read failed. Reporting the second as a failure tells the organizer to retry a save that already
  landed, and re-posting the stale `RowVersion` would then be rejected by optimistic concurrency.
  `[Rubric §24, Forms, Validation and UX Safety]` assesses whether the UI tells the truth about what was
  saved: this class makes the page report the commit, mark itself stale, and refresh before the next edit.
  - **`TryAdopt<TDto>`** (lines 31-42): takes the reload's `Result<TDto>`. On success it clears `IsStale`
    and hands back the refreshed record through the `out` parameter. On failure it sets `IsStale`, toasts
    the caller's "saved, but not refreshed" warning (line 40) and returns `false`, so the page ends its
    edit without claiming the reload worked.
  - **`EnsureCurrentAsync<TDto>`** (lines 55-76, `where TDto : class`): called before the next edit or
    write. A fresh page gets its current record back unchanged (lines 62-65). A stale page runs the
    caller's `reread` delegate; success clears `IsStale` and returns the new record (lines 68-72), failure
    reports through `NotifyOnFailure`, leaves the page stale and returns `null` (lines 74-75), which the
    caller treats as "do not open the editor".
- **Why it's built this way**: the guard is a plain object rather than a base-class feature, so each detail
  page composes it with `private readonly CommittedWriteReload _writeReload = new()` and the policy lives
  once instead of being re-derived per page (`[Rubric §15, Best Practices and Code Quality]`).
- **Where it's used**: ten Conference detail pages hold one: [`SponsorDetail`](#sponsordetail)
  (`.../Pages/Sponsors/SponsorDetail.razor.cs:66`, `TryAdopt` at `:169`, `EnsureCurrentAsync` at `:126`)
  and [`SessionDetail`](#sessiondetail) (`.../Pages/Sessions/SessionDetail.razor.cs:73`, `TryAdopt` at
  `:217`, `EnsureCurrentAsync` at `:174`), plus [`ActivityDetail`](#activitydetail),
  [`ConferenceCategoryDetail`](#conferencecategorydetail), [`EventDetail`](#eventdetail),
  [`PartnerDetail`](#partnerdetail), [`QuestionDetail`](#questiondetail), [`RoomDetail`](#roomdetail),
  [`SpeakerDashboard`](#speakerdashboard) and [`SpeakerDetail`](#speakerdetail) (one use site each under
  `MMCA.ADC.Conference.UI/Pages/`). The category-items child panel,
  [`ConferenceCategoryItemsPanel`](#conferencecategoryitemspanel), references it twice
  (`.../Pages/Categories/ConferenceCategoryItemsPanel.razor.cs`).

### PrerenderLookupBudget

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Common/PrerenderLookupBudget.cs:14` · Level 4 · internal static class (page helper)

- **What it is**: the time budget an events lookup gets during the server pre-render. The class doc
  (lines 6-13) states the problem it solves: the lookups are otherwise bounded only by the API client's
  90-second `HttpClient.Timeout` (the Blazor web host takes the resilience handler off `APIClient`) and the
  shared read retry, so during a Conference outage a first visit could wait a minute or more for the server
  to answer the page. The pre-render gives up after `Budget` and renders its failed state; the interactive
  render looks the events up again.
- **Depends on**: [`Result`](group-01-result-error-handling.md#result) and `Error.Unexpected` (lines 25-29),
  and [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor) for its
  `TimeoutErrorCode` constant (line 27, declared as `"Http.Timeout"` at
  `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/HttpResultExecutor.cs:41`). Externals: the BCL
  `TimeProvider` (the clock the budget's `CancellationTokenSource` runs on, line 49) and `Task.WaitAsync`
  (line 53).
- **Concept introduced, a pre-render that answers fast instead of waiting out a transport timeout.** A
  server pre-render blocks the first byte of the page on every lookup it awaits, so a slow dependency turns
  into a blank browser tab, not a spinner. This helper bounds only that pass: the interactive render, which
  can show a loading state, keeps the full client timeout and retry. `[Rubric §29, Resilience]` assesses
  whether a dependency outage degrades the experience rather than stalling it: here the outage becomes a
  rendered failure state within five seconds. The timeout is also worded like any other: `TimedOut<T>`
  reuses the HTTP client's own timeout code and text (lines 25-29, doc at lines 19-24), so the grid's
  error mapping treats a budget expiry and a real client timeout the same way. [ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html)
  is the render-mode policy that makes a pre-render pass exist in the first place.
- **Walkthrough**
  - `Budget` (line 17): `TimeSpan.FromSeconds(5)`, a `static readonly` field, so every pre-render lookup in
    the module shares one number.
  - `TimedOut<T>()` (lines 25-29): returns `Result.Failure<T>` carrying `Error.Unexpected` with
    `HttpResultExecutor.TimeoutErrorCode`, the text "The request timed out before the server responded."
    and `nameof(PrerenderLookupBudget)` as the source.
  - `RunAsync<T>(bounded, timeProvider, lookup)` (lines 40-59): null-guards `lookup` (line 42). When
    `bounded` is false it runs the lookup with `CancellationToken.None` and returns its result unchanged
    (lines 44-47). Otherwise it creates a `CancellationTokenSource(Budget, timeProvider)` (line 49), passes
    its token to the lookup, and also applies `WaitAsync(budget.Token)` to the returned task (line 53),
    because a lookup that shares an in-flight fetch may not observe the token itself (comment, line 52). An
    `OperationCanceledException` is caught only when the budget's own source fired (`when
    (budget.IsCancellationRequested)`, line 55), so a cancellation from anywhere else still propagates, and
    the caught case answers `TimedOut<T>()` (line 57).
- **Why it's built this way**: the budget runs on an injected `TimeProvider` rather than a bare
  `TimeSpan` overload, so a test can advance a fake clock past five seconds instead of sleeping. Passing
  `bounded` as a parameter (rather than reading the render mode inside) keeps the helper a pure function
  of its inputs and lets each caller decide what "pre-render" means for it.
- **Where it's used**: two callers.
  [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) passes `!RendererInfo.IsInteractive`
  and `EventLookupService.GetAllAsync`
  (`.../Pages/Common/EventFilteredListPageBase.cs:165`), and
  [`PublicSessionEventCatalog`](#publicsessioneventcatalog) passes its own `prerendering` flag and an
  `eventService.GetAllAsync(includeChildren: true, ...)` lambda
  (`.../Pages/Public/Sessions/PublicSessionEventCatalog.cs:75-78`). Both record the returned `Errors` so a
  page that fails closed can surface the timeout wording.
- **Caveats / not-in-source**: the class is `internal`, so it is not available outside
  `MMCA.ADC.Conference.UI`; whether any other module's pre-render needs the same bound is not determined
  here.

### SponsorCreate

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sponsors/SponsorCreate.razor.cs:16` · Level 9 · class (Blazor code-behind)

- **What it is**: the form that records a sold sponsorship at `/sponsors/create`
  (`.../Pages/Sponsors/SponsorCreate.razor:1-2`, gated by
  `HasPagePermission(ConferencePermissions.SponsorsManage)`; the class doc names the Organizer and
  ContentEditor roles, line 12). It collects the sponsor name, tier, owning event, branding links and the
  optional expo booth details, and the class doc is explicit that the event picker is required because
  sponsorships are sold per event and the owning event cannot be changed afterwards (lines 11-15).
- **Depends on**: [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) (the `@inherits` base,
  `.../Pages/Sponsors/SponsorCreate.razor:8`: supplies `Toast`, `Form`, `IsSaving`, `IsDirty`,
  `SaveResult`, `MarkDirty`, the page-scoped `PageToken` and `SubmitAsync`),
  [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions) (line 89),
  [`ISponsorUIService`](#isponsoruiservice) (line 18),
  [`IEventLookupService`](#ieventlookupservice) with [`EventInfo`](#eventinfo) (lines 19, 71), an injected
  BCL `TimeProvider` (line 21), [`SponsorCreateModel`](#sponsorcreatemodel) (line 72),
  [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector) (line 58),
  [`ConferenceRoutePaths`](#conferenceroutepaths) (lines 33, 87, 95),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (line 92), and
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) with
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator)
  (line 38). Externals: Blazor, MudBlazor (`MudForm`, `BreadcrumbItem`), and the
  `IStringLocalizer<SponsorCreate>` from the template (`.../Pages/Sponsors/SponsorCreate.razor:7`).
- **Concept introduced, the split initialization and the smart event default.** This page uses **both**
  lifecycle hooks deliberately. `OnInitialized` (lines 27-39) does the synchronous work (breadcrumbs,
  validation delegate) so the first render already has them, and `OnInitializedAsync` (lines 41-69)
  does the network work. The pattern matters because the async hook runs after the first render and the
  page must not be blank or unvalidatable in between.
  The default-event rule is the richer of the two idioms in this group. Rather than auto-selecting only
  when exactly one event exists (which is what [`RoomCreate`](#roomcreate) does at
  `.../Pages/Rooms/RoomCreate.razor.cs:51-53`), it calls
  [`CurrentEventSelector.SelectCurrentOrNext`](group-17-conference-domain.md#currenteventselector) over
  each event's start date, end date and IANA time zone against the injected
  `TimeProvider.GetUtcNow().UtcDateTime` (lines 56-63), so the picker opens on the conference the
  organizer is most likely selling against, and a test can pin "now" instead of depending on the wall
  clock. The `??=` (line 56) means a value the organizer already picked is never overwritten, and the
  picker stays open for the rest (`ShowEventPicker="true"`, `.../Pages/Sponsors/SponsorCreate.razor:30`).
  The failure policy also differs from [`RoomCreate`](#roomcreate): a failed lookup here is
  **non-critical** and silently leaves the picker empty, because the required-field error then guides
  the user (in-code comment, lines 47-48).
  `[Rubric §24, Forms, Validation & UX Safety]` assesses whether a form makes the common case cheap
  without hiding a field: the default is a pre-selection, not a lock, and the submit still checks the
  event through the `PreCheck` option (line 92), which answers a cleared picker with the same
  `ErrorMessages.ValidationError` warning an invalid form gets, so a cleared picker cannot post.
  `[Rubric §19, State Management]` assesses ownership of transient state: the page declares none of the
  submit state itself. The saving flag, the dirty flag and the last failed save result all live in
  [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase)
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs:30-39`): the template binds
  `MarkDirty` to the `OnFieldChanged` callback of `SponsorFormFields` (`.../Pages/Sponsors/SponsorCreate.razor:27`),
  reads `IsDirty` in its `UnsavedChangesGuard` (`:12`), and feeds `SaveResult` to the `ErrorSummary`
  (`:38`) so a failed save renders inline alongside the form's own validation messages, because a
  snackbar can time out while the organizer is still reading the form (comment, lines 79-81).
- **Walkthrough**
  - `OnInitialized` (lines 27-39): breadcrumbs Home, Sponsors, Create with the last `disabled: true`
    (lines 30-35), then the validation delegate (line 38, ADR-027 comment at line 37).
  - `OnInitializedAsync` (lines 41-69): awaits `base.OnInitializedAsync()` (line 43), loads the event
    lookup with the base's `PageToken` (line 49), then resolves the default (lines 56-63).
    `OperationCanceledException` is swallowed (lines 65-68).
  - `CreateSponsorAsync` (lines 82-93) is one expression: a call to the base's `SubmitAsync` with three
    arguments. The save delegate posts `_model.ToNew(_eventId!.Value)` through `AddAsync` with the token
    the base hands it (line 83); the success step toasts `Snackbar.Created` and routes to
    `ConferenceRoutePaths.SponsorDetails(created.Id)` (lines 84-88); the options pass the page localizer
    and the event `PreCheck` (lines 89-93). The base does the rest
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs:53-110`): it ignores a
    submit while one is in flight, clears `SaveResult`, validates the form, runs the pre-check, sets
    `IsSaving`, clears `IsDirty` before calling the success step, stores a failed
    [`Result`](group-01-result-error-handling.md#result) in `SaveResult` and toasts it through
    `NotifyOnFailure` with the page localizer, and clears `IsSaving` in a `finally`.
  - `NavigateToList` (line 95) closes the page out. There is no dispose pair on the page: cancellation on
    navigation-away comes from the base's `PageToken`.
  - The template passes two extra localized strings into the shared field block, `LinksHeading` and
    `TwitterPlaceholder` (`.../Pages/Sponsors/SponsorCreate.razor:28-29`), which is how one
    `SponsorFormFields` component (`.../Pages/Sponsors/SponsorFormFields.razor:120,123`) serves both
    this page and the detail editor without either owning the copy. The Create button binds
    `CreateSponsorAsync` and is disabled while `IsSaving` (`.../Pages/Sponsors/SponsorCreate.razor:42-43`).
- **Why it's built this way**: a sponsorship is sold against one event and the tier is a paid package,
  so the page's whole design goal is to make the event obvious and the tier explicit. Defaulting the
  event removes the most common click; leaving the tier unset (see
  [`SponsorFormModel`](#sponsorformmodel)) forces the one choice that must not be inherited. With the
  submit pipeline in the shared base, the page holds only what is sponsor-specific.
- **Where it's used**: reached from [`SponsorList`](#sponsorlist)'s create button
  (`.../Pages/Sponsors/SponsorList.razor.cs:85`); on success it hands off to
  [`SponsorDetail`](#sponsordetail). Its UI tests are `SponsorCreateTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sponsors/SponsorCreateTests.cs`).

### SponsorDetail

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sponsors/SponsorDetail.razor.cs:20` · Level 9 · class (Blazor code-behind)

- **What it is**: the organizer's sponsor record page at `/sponsors/{Id:int}`
  (`.../Pages/Sponsors/SponsorDetail.razor:1-2`, Organizer-only). It loads one sponsor, renders it as a
  branded card, inline-edits every field except the owning event, deletes behind a confirmation, and
  exposes the booth-visit QR code. The class doc states the event exclusion and its reason (lines
  13-17).
- **Depends on**: [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) (the `@inherits` base,
  `.../Pages/Sponsors/SponsorDetail.razor:8`: supplies `PageToken`, `BeginLoad`/`CompleteLoad` and
  `LoadState`, `IsEditing`/`IsDirty` and the `BeginEdit`/`EndEdit` transitions),
  [`ISponsorUIService`](#isponsoruiservice) (line 24),
  [`IEventLookupService`](#ieventlookupservice) (line 25),
  [`IToastService`](group-15-common-ui-framework.md#itoastservice) (line 27),
  [`SponsorEditModel`](#sponsoreditmodel) (line 63),
  [`SponsorDTO`](group-17-conference-domain.md#sponsordto) (line 60),
  [`SponsorTier`](group-17-conference-domain.md#sponsortier) (line 36),
  [`ConferenceRoutePaths`](#conferenceroutepaths) (lines 50, 218 and
  `.../Pages/Sponsors/SponsorDetail.razor:73`),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (`ValidationError`, line 153),
  [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions) (lines 106, 163, 205),
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) (line 55),
  [`CommittedWriteReload`](#committedwritereload) (line 66), and the `DetailLoadStateContent` component
  (`.../Pages/Sponsors/SponsorDetail.razor:18-24`). Externals: Blazor,
  MudBlazor (`MudForm`, `MudAvatar`, `MudImage`, `MudSimpleTable`, `MudDivider`, `MudLink`),
  `System.Globalization.CultureInfo` (line 42).
- **Concept introduced, localized enum rendering by convention.** `TierLabel(SponsorTier tier)` (line
  36) is a one-liner: `L[$"Tier.{tier}"].Value`. The enum member's name is interpolated into a resource
  key, so adding a tier means adding a resource entry, not a `switch`. The same helper appears on
  [`SponsorList`](#sponsorlist) (`.../Pages/Sponsors/SponsorList.razor.cs:37`).
  `[Rubric §27, Internationalization]` assesses whether every user-visible string is externalized: this
  is the pattern that keeps enums from leaking English identifiers into the UI.
  The second idea, contrasted against [`RoomDetail`](#roomdetail), is the **typed route parameter**.
  `[Parameter] public int Id` (line 29) plus the `{Id:int}` route constraint
  (`.../Pages/Sponsors/SponsorDetail.razor:1`) pushes the conversion into the router, so the page has no
  parse step and a non-numeric URL never reaches this component. The same `_loadedId` reload guard
  applies (lines 74-83), just typed `int?` (line 58).
  The page declares no `IDisposable`, `CancellationTokenSource`, load-state or edit-mode fields of its
  own: it extends [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase), which owns the
  page-scoped `PageToken` the save, reload and delete calls take (lines 160, 168, 202), and the
  `IsEditing`/`IsDirty` pair the unsaved-changes guard reads. `StartEditingAsync` opens the editor through
  `BeginEdit()` (line 133), and both `CancelEditing` (line 141) and the end of `SaveChangesAsync` (line
  175) close it through `EndEdit()`, so the dirty flag can never be left set behind a closed editor.
  `LoadAsync`, though, does not take `PageToken`: it starts a load generation with the base's
  `BeginLoad()` (line 88, `MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DetailPageBase.cs:48`),
  passes that token to both fetches (lines 92, 105), and records the outcome with
  `CompleteLoad(generation, sponsorResult)` (line 96, `DetailPageBase.cs:67`), which ignores a superseded
  response and otherwise sets [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate)
  `Loaded`, `NotFound` or `Failed`. It is the same protocol [`SessionDetail`](#sessiondetail) uses.
  `[Rubric section 3, Clean Architecture]` (assesses reuse over per-page duplication of a
  cross-cutting concern): the edit-mode, token and load-state plumbing lives once in the shared base,
  and the load-generation counter once in
  [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard), rather than being repeated per
  detail page.
  `[Rubric §26, Front-End Security]` assesses outbound-link handling: the two sponsor URLs render as
  `MudLink` with `Target="_blank"` and `rel="noopener noreferrer"`
  (`.../Pages/Sponsors/SponsorDetail.razor:122,126`), and the whole links block is only rendered when at
  least one of the three link fields has content (`:113-115`).
  `[Rubric §21, Accessibility]` assesses whether structure and labelling carry meaning to assistive
  technology: the detail table uses `<th scope="row">` for its labels rather than bold `<td>`
  (`.../Pages/Sponsors/SponsorDetail.razor:88,92,96`), the logo image gets `Alt="@Sponsor.Name"` (`:62`),
  and both header icon buttons carry `aria-label` (`:75-76`).
- **Walkthrough**
  - `EntityName` (line 22) and `Title` (line 31) are localizer lookups; `EventName` (lines 39-42)
    resolves the owning event's display name from the lookup and falls back to the invariant-formatted
    id.
  - `OnInitialized` (lines 44-56) builds the breadcrumbs and the validation delegate (line 55).
  - `OnParametersSetAsync` (lines 74-83) is a thin reload guard delegating to `LoadAsync`; it is a
    non-async method that returns `Task.CompletedTask` or `LoadAsync()` directly (lines 78, 82).
  - `LoadAsync` (lines 85-115) begins a load generation (line 88) and fetches with
    `GetByIdAsync(Id, true, token)` (line 92), using the generation's token rather than a page-owned
    `CancellationTokenSource`. Note the second argument: `includeChildren: true`, which
    [`RoomDetail`](#roomdetail) does not request (`.../Pages/Rooms/RoomDetail.razor.cs:79` passes the token
    by name and leaves the flag defaulted). A not-found, failed or superseded
    [`Result`](group-01-result-error-handling.md#result) makes `CompleteLoad` return `false` and the method
    returns without a toast (lines 94-99): the template renders `DetailLoadStateContent` for every state
    but `Loaded`, with `OnRetry="LoadAsync"` (`.../Pages/Sponsors/SponsorDetail.razor:18-24`). On success
    it adopts the sponsor (line 101), then loads the event lookup once, lazily, with the same token,
    reporting a failure through `NotifyOnFailure` and stopping (lines 103-109). There is no `finally` and
    no page-local spinner flag: the base's `LoadState` drives the loading body.
  - `StartEditingAsync` (lines 117-139) first asks [`CommittedWriteReload`](#committedwritereload)`.EnsureCurrentAsync`
    for the record to edit (line 126): unchanged when the page is fresh, a re-read when an earlier save
    committed but its reload failed. When the re-read fails the method returns without opening the editor.
    Otherwise it swaps `Sponsor` for the current record (line 131), seeds [`SponsorEditModel`](#sponsoreditmodel)
    from it (line 132) and opens the editor through [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase)'s `BeginEdit()` (line 133), with an
    `OperationCanceledException` catch for disposal and render-mode transitions (lines 135-138);
    `CancelEditing` (line 141) closes it again through `EndEdit()` without touching `Sponsor`.
  - `SaveChangesAsync` (lines 143-185) validates (lines 150-155), posts `_model.ToUpdated(Sponsor)`
    (line 160), then re-fetches with `includeChildren: true` (line 168) and hands the outcome to
    `_writeReload.TryAdopt` (line 169). On success it swaps `Sponsor` for the refreshed instance and
    toasts `Snackbar.Updated` (lines 171-172); on a failed reload the page is marked stale and the
    `Snackbar.SavedRefreshFailed` warning shows instead. Either way the edit ends through `EndEdit()`
    (line 175), because the update already committed (comment, line 167). Because
    [`SponsorEditModel`](#sponsoreditmodel) carries `RowVersion` through the projection, this is the
    round trip that keeps optimistic concurrency meaningful, and the stale-page re-read in
    `StartEditingAsync` is what stops the next save posting the old `RowVersion`.
  - `DeleteSponsorAsync` (lines 187-216) confirms through `_deleteConfirm.ShowAsync(Sponsor.Name)`
    (line 194), which returns a plain `bool`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Forms/DeleteConfirmation.razor:24`), so the
    guard is a bare `if (!confirmed)` (line 195), and backing out with Escape comes back `false` (`DeleteConfirmation.razor:6`). It then
    deletes (line 202), toasts and returns to the list.
  - The read-only card renders the logo as a `MudAvatar` when present (`:60-63`), the name and localized
    tier (`:65-66`), then a compact table of event, sort and exhibitor status, where the exhibitor row
    picks between three localized strings depending on whether the sponsor exhibits and whether a booth
    number is known (`:98-107`).
- **Why it's built this way**: the sponsor record is the one Conference screen an organizer shows to a
  paying customer, so it renders branding (logo, name, tier) before administrative fields, and it hides
  empty sections entirely rather than showing blank rows.
- **Where it's used**: the navigation target of [`SponsorCreate`](#sponsorcreate)
  (`.../Pages/Sponsors/SponsorCreate.razor.cs:134`) and of [`SponsorList`](#sponsorlist)
  (`.../Pages/Sponsors/SponsorList.razor.cs:100`), both through `ConferenceRoutePaths.SponsorDetails`. Its
  `QrCodeButton` points at `ConferenceRoutePaths.SponsorVisitLink(Sponsor.Id)`
  (`.../Pages/Sponsors/SponsorDetail.razor:73`), which resolves to the Engagement-owned
  `/engage/sponsors/{id}` landing page (`.../MMCA.ADC.Conference.UI/ConferenceRoutePaths.cs:64`), so the
  printed booth code takes an attendee to the visit flow, not to this management screen. Its UI tests
  are `SponsorDetailTests`, `SponsorDetailDeleteTests` and `SponsorDetailSavedRefreshFailedTests`
  under `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sponsors/`.
- **Caveats / not-in-source**: what `includeChildren: true` actually pulls back for a sponsor is decided
  by the API's read model, not by this page.

### EventFilteredListPageBase<TDto>
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Common` · `MMCA.ADC.Conference.UI/Pages/Common/EventFilteredListPageBase.cs:25` · Level 9 · class (abstract, generic)

- **What it is**: the base class for every Conference list page whose rows are scoped to a single conference event. It adds three things on top of the framework's grid base: the event lookup, a persisted `eventId` filter, and the default (current or next) event resolution. A derived page supplies only what differs: how it saves and restores its own filters, and what it reloads when the scope changes.
- **Depends on**: [DataGridListPageBase<TDto>](group-15-common-ui-framework.md#datagridlistpagebasetdto) (its base, `:25`), [IEventLookupService](#ieventlookupservice) and its [EventInfo](#eventinfo) record (injected at `:27`, `:31`), [PrerenderLookupBudget](#prerenderlookupbudget) (`:165`), [CurrentEventSelector](group-17-conference-domain.md#currenteventselector) (`:3`, `:194`), the framework `Error` type from `MMCA.Common.Shared.Abstractions` (`:5`, `:50`), and the `EventIdentifierType` alias. Externals: `Microsoft.AspNetCore.Components` for `[Inject]` and `RendererInfo`, `System.Globalization.CultureInfo` (`:1`), and an injected `TimeProvider` (`:28`) that is the clock for both the default-event computation (`:199`) and the pre-render lookup budget (`:165`).
- **Concept introduced: layering an application-vocabulary base on a framework base.** [Rubric §3, Clean Architecture] assesses whether abstractions sit at the layer that owns their vocabulary. The class remark makes the call in one sentence (`:16-18`): "conference event" is domain vocabulary, not framework vocabulary, so this does not belong in MMCA.Common alongside the grid plumbing it builds on. The result is a two-layer inheritance chain where each layer owns exactly the concepts of its own repository, which is the same reasoning that keeps [DetailPageBase](group-15-common-ui-framework.md#detailpagebase) ADC-local for a different reason (nothing to share) and this one ADC-local for this reason (nothing shareable *should* be shared).
  The second idea is **prerender-truthful interactivity**, and it is worth reading in full because it is a non-obvious correctness rule rather than a preference. `CanRenderEventPicker` gates the picker on `RendererInfo.IsInteractive && Events is { Count: > 1 }` (`:80`), and the remark above it explains (`:71-79`): the SSR prerender pass resolves the events server-side and would happily paint a fully formed picker, dropdown and clear button included, into static HTML. Nothing is wired to it until the interactive runtime attaches, which under `InteractiveAuto`'s WebAssembly leg is a whole runtime boot later, and every click landing in that window is swallowed with no feedback, leaving the list silently on the default event the prerender chose. Rendering the picker only once the component is interactive turns "the picker is on screen" into a truthful signal that a choice will be honored, for a reader and for an E2E wait alike. The same pre-render pass also bounds its event lookup through [PrerenderLookupBudget](#prerenderlookupbudget) (`:165`, comment at `:164`), so a Conference outage answers the first visit in seconds rather than after the client timeout. [Rubric §22, Responsive and Cross-Browser/Device] and [Rubric §24, Forms, Validation and UX Safety] both land on the picker gate, and [ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html) is the render-mode policy it implements.
- **Walkthrough**:
  - **Injected state** (`:27-58`): the `IEventLookupService` and the `TimeProvider`, then `Events` (the id-to-`EventInfo` dictionary, `null` when the lookup failed), `SelectedEventId` (`null` meaning "all events"), `EventFilterResolved` (true once the scope is decided, restored or computed), `EventsLoadFailed` (so a page that must fail closed can branch rather than silently querying unscoped), `EventsLoadErrors` (`:50`, the failed lookup's errors, empty otherwise, so such a page can answer its fetch with that failure and let the grid word it with the mapped HTTP text instead of a generic load error), and `EventsLoadTask` (`:58`), the in-flight load. Every setter is `private`, so the base owns all transitions.
  - **`EventFilterIsUserControlled`** (`:65`): `virtual`, default `true`. It answers "does the reader pick the event themselves", which is what makes the choice worth persisting and worth restoring. [PublicSpeakerList](#publicspeakerlist) overrides it with a role check rather than a constant (`MMCA.ADC.Conference.UI/Pages/Public/Speakers/PublicSpeakerList.razor.cs:53`), so the same page is user-controlled for a privileged reader and locked to the computed event for everyone else.
  - **`CanRenderEventPicker` and `EventPickerOptions`** (`:80`, `:87-88`): the gate described above, and the ordered option list derived from it. Iterating `EventPickerOptions` instead of `Events` keeps every page's picker on one ordering (`OrderBy(e => e.StartDate)`) and keeps the markup free of the null handling the gate already did.
  - **The three extension points** (`:91-103`): `ReloadForEventFilterAsync()` is `abstract`, so a page cannot forget to reload; `SavePageFilters` / `RestorePageFilters` are `virtual` no-ops for page-specific values (search text, status dropdowns); `OnEventsLoadingAsync()` is a `virtual` hook for work that must run *before* the events are fetched, such as resolving whether the reader is privileged.
  - **`SaveFilters` / `RestoreFilters`** (`:106-137`): both are `sealed override`, which is the load-bearing detail. The base takes over the framework's two filter hooks, calls the page's hook first, then owns the `eventId` entry itself, so no derived page can accidentally drop the event scope from persisted state. The saved value is either the invariant-formatted id or the literal `"all"`, and the comment states why the literal exists (`:112`): it distinguishes an explicit clear from no saved state, which would apply the default instead. Restore handles the three cases (absent, `"all"`, parseable id) and sets `EventFilterResolved` only in the latter two.
  - **`OnInitializedAsync` and `BeginEventsLoad`** (`:140-152`): initialization is a non-async override that starts the load *before any await* and returns `EventsLoadTask` itself (`:140-146`), so the caller awaits it with no extra state machine. `BeginEventsLoad()` (`:152`) is exposed separately so a derived page can start the event load, run its own non-event work concurrently, and only then await `EventsLoadTask`.
  - **`LoadEventsAndResolveDefaultAsync`** (`:158-179`): the hook, then the lookup run through `PrerenderLookupBudget.RunAsync(!RendererInfo.IsInteractive, TimeProvider, EventLookupService.GetAllAsync)` (`:165`), so it is bounded only during the pre-render, with the `Result` unwrapped by `TryGetValue` (see the primer on the Result pattern), then `ResolveDefaultEventFilter()`. A failure is non-fatal by design (`:162-163`): the picker stays hidden and the default filter stays unset, and the failure is remembered in `EventsLoadFailed` and `EventsLoadErrors` (`:174-175`); a success clears both (`:169-170`). A pre-render budget expiry arrives here as an ordinary failed lookup carrying the timeout error. The method is documented as callable again (`:154-157`), so a retry button heals a transient lookup failure.
  - **`ResolveDefaultEventFilter`** (`:181-201`): the precedence rule, stated in its comment (`:183-184`) and encoded in one condition. A restored id that still exists wins; a dangling one falls back to the computed default; and a page with a locked scope is *always* pinned to the computed current or next event, which is what stops a stale saved id from surviving an override of `EventFilterIsUserControlled`. The computation delegates to `CurrentEventSelector.SelectCurrentOrNext` over `Events.Values` with `TimeProvider.GetUtcNow().UtcDateTime` as "now" (`:194-199`), the same selector the landing page uses, so "which event is current" has one implementation across the module and a test can pin the clock through the injected `TimeProvider`.
  - **`WaitForEventsAsync` and `OnBeforeFetchAsync`** (`:204`, `:213`): `WaitForEventsAsync` returns the load task or `Task.CompletedTask`. The base overrides the framework's `OnBeforeFetchAsync` hook (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs:1077`) to return it, so every fetch the framework base runs (the grid loaders and each `MobilePageFetcher` delegate) waits for the event load before its filter callback reads the selected event (doc, `:206-212`). The grid's first `ServerData` call can race ahead of initialization completing, which is why the task is a field rather than a local, and why a derived page that routes its fetches through the framework base never awaits it by hand.
  - **`ApplyEventFilter`** (`:216-220`): adds `EventId` as an `("equals", value)` pair to the outgoing filter dictionary, and only when an event is selected, so "all events" is the absence of a filter rather than a sentinel.
  - **`OnEventFilterChanged`** (`:223-228`): bound to the picker's `ValueChanged`. It sets the id, marks the scope resolved, and returns the page's `ReloadForEventFilterAsync()` task (a non-async method). A `null` value clears the scope.
  - **`GetEventName` / `SelectedEventName`** (`:231-240`): display helpers that degrade rather than throw, falling back to the raw id and to an empty string respectively when the lookup has nothing.
- **Why it's built this way**: [Rubric §19, State Management and Data Flow] is the through-line. There is one scope variable, one place that decides its default, one place that persists it, one place that reloads on change, and one place that makes every fetch wait for it, and the `sealed override` on the two persistence hooks is what keeps it that way as pages are added. [Rubric §11, Security] shows up in the `EventsLoadFailed` flag: a public reader whose lookup failed must not fall through to an unscoped query, so the flag exists specifically to let such a page fail closed, which [PublicSpeakerList](#publicspeakerlist) does through its `ScopeUnresolvedForPublicReader()` check (`PublicSpeakerList.razor.cs:172`), answering its fetch with `EventsLoadErrors` (`:166`). [Rubric §15, Best Practices & Code Quality]: six list pages share this, and each one's event handling is now three overrides.
- **Where it's used**: six Conference list pages derive from it, each pairing an `@inherits` directive with a partial class: [SponsorList](#sponsorlist) (`MMCA.ADC.Conference.UI/Pages/Sponsors/SponsorList.razor.cs:18`), [PartnerList](#partnerlist) (`Pages/Partners/PartnerList.razor.cs:18`), [SpeakerList](#speakerlist) (`Pages/Speakers/SpeakerList.razor.cs:18`), [RoomList](#roomlist) (`Pages/Rooms/RoomList.razor.cs:12`), [ActivityList](#activitylist) (`Pages/Activities/ActivityList.razor.cs:19`), and [PublicSpeakerList](#publicspeakerlist) (`Pages/Public/Speakers/PublicSpeakerList.razor.cs:33`). None of the five organizer pages calls `WaitForEventsAsync` any more: they share one shape (`SavePageFilters`/`RestorePageFilters`, `ReloadForEventFilterAsync => ReloadActiveLayoutAsync()`, `ApplyEventFilter(filters)` inside their filter callback) and rely on `OnBeforeFetchAsync` for the wait. The public page is the variant that exercises every extension point, overriding `EventFilterIsUserControlled` (`:53`), `OnEventsLoadingAsync` (`:115`), still awaiting `WaitForEventsAsync()` itself (`:139`), and re-calling `LoadEventsAndResolveDefaultAsync()` on retry (`:153`). Its tests are `EventFilteredListPageBaseTests` and `EventFilteredListPagePrerenderTests` under `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Common/`.

### SponsorList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sponsors/SponsorList.razor.cs:18` · Level 10 · class (Blazor code-behind)

- **What it is**: the sponsor index at `/sponsors`
  (`.../Pages/Sponsors/SponsorList.razor:1-2`, gated by
  `HasPagePermission(ConferencePermissions.SponsorsManage)`; the class doc names Organizer and
  ContentEditor). Structurally the twin of [`RoomList`](#roomlist): server-side paging with search, an
  event filter, a mobile card layout, and a tier column. The class doc (lines 12-17) makes the interesting
  point explicitly: unlike the speaker list, `EventId` is a real Sponsor column, so the event filter goes
  straight through the generic filter pipeline with no special handling.
- **Depends on**: [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) (line 18),
  [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem) (line 26, and the
  `@ref="_shell"` markup at `.../Pages/Sponsors/SponsorList.razor:10-17`),
  [`ISponsorUIService`](#isponsoruiservice) (line 23),
  [`ListPageActions`](group-15-common-ui-framework.md#listpageactions) (line 76),
  [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem)
  (line 28), [`SponsorTier`](group-17-conference-domain.md#sponsortier) (line 33),
  [`ConferenceRoutePaths`](#conferenceroutepaths) (lines 85-86),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (line 82),
  [`Result`](group-01-result-error-handling.md#result) (lines 54, 69) and
  [`SponsorDTO`](group-17-conference-domain.md#sponsordto). Externals: MudBlazor (`MudDataGrid`,
  `MudChip`, `GridState`, `GridData`).
- **Concept introduced**: none new. Read this page **against** [`RoomList`](#roomlist): the two share
  the same override set (`SavePageFilters` line 35, `RestorePageFilters` line 38,
  `ReloadForEventFilterAsync` line 44, `GridRef` line 27, `MobileListRef` line 28, `Title` line 21), the
  same single fetch method feeding both layouts, the same `Name` `contains` search filter (line 64), and
  the same [`ListPageActions`](group-15-common-ui-framework.md#listpageactions) delegation for delete
  (lines 75-83). That repetition across the list pages is precisely what
  [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) and
  [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem) exist to keep down: the
  shell owns the grid, the mobile list, the search box, the loading, empty and failed states and the
  delete dialog, so the page holds only references to them through `_shell` (lines 26-28).
  `[Rubric §18, UI Architecture]` assesses whether the same capability is expressed the same way
  everywhere: an engineer who has read one of these list pages can read all of them, and the
  differences that remain (a tier column, an id-typed navigation helper) are exactly the
  entity-specific parts.
  `[Rubric §20, Design System and Theming]` assesses consistent use of the component vocabulary: the
  tier renders as a `MudChip` in the grid (`.../Pages/Sponsors/SponsorList.razor:57`) and as secondary
  body text on the mobile card (`:39`), both fed by the same `TierLabel` helper, so the same value
  reads consistently in two layouts.
- **Walkthrough**
  - `TierLabel(SponsorTier tier)` (line 33) is the same convention-keyed localizer lookup
    [`SponsorDetail`](#sponsordetail) uses (`.../Pages/Sponsors/SponsorDetail.razor.cs:36`).
  - `SavePageFilters` / `RestorePageFilters` (lines 35-39) persist the `search` key only.
  - `ReloadActiveLayoutAsync` (lines 41-42) passes the shell's mobile list to the framework base's
    `ReloadActiveLayoutAsync(mobileList)`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs:1879`), and
    `ReloadForEventFilterAsync` (line 44) and `OnSearchChanged` (lines 46-50) both call it.
  - `FetchSponsorsAsync` (lines 54-56) is the one paged fetch both layouts use, a straight
    `SponsorService.GetPagedAsync` call. The comment (lines 52-53) records the ordering it relies on: the
    base waits for the event load in `OnBeforeFetchAsync` before `ApplyFilters` reads the selected event,
    so the page itself awaits nothing.
  - `LoadServerData` (lines 58-59) hands the grid state, `FetchSponsorsAsync` and `ApplyFilters` to the
    base's `LoadServerDataAsync`.
  - `ApplyFilters` (lines 61-66) adds the `Name` `contains` filter then the inherited
    `ApplyEventFilter` (line 65). This is where the class doc's point lands: because `EventId` is a
    real column on the sponsor read model, the base's generic `EventId` `equals` filter is sufficient
    and the page adds nothing.
  - `FetchMobilePage` (lines 69-70) is a property built by the base's `MobilePageFetcher` from the same
    `FetchSponsorsAsync` and `ApplyFilters`, sorted by `Name`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs:1101`).
  - `DeleteSponsorAsync` (lines 75-83) uses
    [`ListPageActions`](group-15-common-ui-framework.md#listpageactions)`.DeleteWithConfirmationAsync`
    with the shell's `DeleteDialog` (line 77) and the **base** `DeleteAsync(sponsor.Id)` (line 79):
    [`ISponsorUIService`](#isponsoruiservice) declares no extra members
    (`.../Services/Sponsors/ISponsorUIService.cs:9-11`) and [`SponsorService`](#sponsorservice) adds nothing
    to [`EntityServiceBase`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
    (`.../Services/Sponsors/SponsorService.cs:10-12`), so the generic CRUD surface is the whole surface.
  - `NavigateToCreate` (line 85) and `NavigateToDetails` (line 86) are the navigation edges;
    `OnMobileCardClick` (line 72) routes through the latter rather than duplicating the URL build.
  - The template is one `ListPageShell` (`.../Pages/Sponsors/SponsorList.razor:10-83`). Its `Filters` slot
    renders the event picker only behind `CanRenderEventPicker` and iterates `EventPickerOptions`
    (`:23-34`). The grid columns are `Name` (with an initial ascending sort and a `RowLinkCell`), `Tier`
    (sortable, rendered as a chip), `Sort` and `BoothNumber` (both hidden below desktop), plus a delete
    action column (`:49-82`). The load-failed and empty states are shell parameters (`LoadFailed`,
    `EmptyConfirmed`, `EmptyMessage`, `:16`), not page markup.
- **Why it's built this way**: an organizer reading the sponsor list is checking who is confirmed and
  at what level, so tier is the one non-name column that is both sortable and visually distinct, and
  it is the only field promoted onto the mobile card alongside the name.
- **Where it's used**: the `/sponsors` route reached from the Sponsors breadcrumb on
  [`SponsorCreate`](#sponsorcreate) and [`SponsorDetail`](#sponsordetail), and it navigates on to both.
  `EventFilteredListPageBaseTests` and `EventFilteredListPagePrerenderTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Common/`) exercise the base through
  this page.
- **Caveats / not-in-source**: the tier column is `Sortable="true"`
  (`.../Pages/Sponsors/SponsorList.razor:55`), so the server sorts by the underlying enum's numeric
  value. Whether that ordering matches the commercial ranking an organizer expects depends on the
  [`SponsorTier`](group-17-conference-domain.md#sponsortier) member order, which is declared in the
  Conference Shared project, not here.

### SessionFormModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionFormModel.cs:24` · Level 3 · abstract class (form model)

- **What it is**: the session twin of [`EventFormModel`](#eventformmodel). It declares the editable
  session fields once for both the create page and the detail page's inline editor, and it owns the
  logic a session form needs that an event form does not: rejoining a date picker and a time picker into
  a single timestamp, refusing a timestamp entered by halves, and checking that the rejoined end falls
  after the rejoined start.
- **Depends on**: [`SessionDTO`](group-17-conference-domain.md#sessiondto) for every length cap
  (`MMCA.ADC.Conference.Shared.Sessions`, line 2) and the `Room` identifier alias. Externals:
  `System.ComponentModel.DataAnnotations`.
- **Concept introduced**: the shared-form-model idea is [`EventFormModel`](#eventformmodel)'s. Four
  details are specific to sessions:
  1. **The split date/time pair.** MudBlazor has no single date-and-time control, so a session's
     `StartsAt` and `EndsAt` are each bound as two properties: `StartsAtDate` / `StartsAtTime` and
     `EndsAtDate` / `EndsAtTime` (lines 74-83). `Combine` (line 130) is the `protected static` rejoin,
     and it returns `null` unless **both** halves are set, so no midnight is ever invented for a missing
     time. Both derived models call it, so the create page and the editor split and rejoin a timestamp
     identically.
  2. **One schedule verdict, checked before any request.** `ScheduleErrorKey()` (lines 98-111) returns
     the resource key of the refusal the form shows, or `null` when the schedule may be sent. It checks in
     order: a start with only one of its halves returns `StartIncompleteKey` (lines 100-103), an end with
     only one returns `EndIncompleteKey` (lines 105-108), and otherwise it defers to `HasEndAfterStart`
     (line 110). The doc comment (lines 91-96) states why the half-entered case is refused rather than
     silently dropped: a chosen end date is never saved as no end. The two keys' own doc comment
     (lines 39-43) names the concrete way to reach that shape: the time pickers parse 24-hour input only
     and empty themselves on anything else, so a retyped "1:00 PM" leaves a date with no time.
  3. **A client mirror of a server invariant.** `HasEndAfterStart` (lines 119-124) rejoins both
     timestamps through `Combine` and returns `false` only when both are present and the end is not
     strictly after the start, so a zero-duration session is refused too. The doc comment (lines 113-118)
     names the server rule it mirrors, BR-122 (`SessionInvariants.EnsureEndsAtIsAfterStartsAt`), and
     states the same scope: a missing half is not this rule's concern (that is `ScheduleErrorKey`'s
     first two checks). `EndsAtAfterStartsAtKey` (line 37) is the resource key the hosting pages resolve
     for the refusal message, carried with the server's own wording (`Session.Duration.Invalid`, per the
     doc comment at lines 33-36).
  4. **`SessionTitle` rather than `Title`.** The doc comment (lines 49-52) records the reason: every page
     in this group already has its own localized `Title` property, and SonarAnalyzer S4275 fires on the
     collision. The rename is an analyzer-driven naming choice, not a domain one.
  `[Rubric §24, Forms, Validation & UX Safety]`: the caps are `SessionDTO.TitleMaxLength` and its
  siblings (lines 54, 58, 62, 66, 70), so the browser rejects what the column would reject; a
  half-entered timestamp is refused with its own message instead of being posted as no value; and
  `ScheduleErrorKey` lets both pages refuse an incomplete or inverted schedule before the round trip
  the server would refuse anyway.
  `[Rubric §15, Best Practices & Code Quality]` assesses whether the analyzers-as-errors baseline is
  honored rather than suppressed: this is a case where the code changed a name instead of adding a
  `#pragma`.
- **Walkthrough**
  - `SessionTitleRequiredKey` (line 31) is the hoisted resource key, the same technique
    [`EventFormModel`](#eventformmodel) uses; `EndsAtAfterStartsAtKey` (line 37) is its BR-122 sibling,
    and `StartIncompleteKey` (line 44) and `EndIncompleteKey` (line 47) are the two half-entered
    refusals.
  - Five annotated text properties (lines 53-71): `SessionTitle` is required, `Description`, `Status`,
    `AccessibilityInfo`, and `ResourceLinks` are optional.
  - Six unannotated properties (lines 74-89): the four date/time halves, `IsServiceSession` (the
    lunch-or-break flag, line 86), and the nullable `RoomId` (line 89).
  - `ScheduleErrorKey()` (lines 98-111) compares `HasValue` across each pair (lines 100, 105) and
    returns `HasEndAfterStart() ? null : EndsAtAfterStartsAtKey` last (line 110).
  - `HasEndAfterStart()` (lines 119-124) returns `startsAt is null || endsAt is null || endsAt.Value >
    startsAt.Value` over the two rejoined timestamps (line 123).
  - `Combine(DateTime? date, TimeSpan? time)` (lines 130-131) returns `date.Value.Date + time.Value` when
    both are present, otherwise `null`.
- **Why it's built this way**: sessions carry a schedule that no single control captures, and both edit
  surfaces must split, rejoin, and check it the same way or a session saved from one screen and re-opened
  on the other would move (or be accepted on one screen and refused on the other). Putting `Combine` and
  `ScheduleErrorKey` on the base makes that impossible to get wrong per page, and returning a resource
  key rather than a `bool` lets each page show the specific refusal without re-deriving which rule fired.
- **Where it's used**: [`SessionCreateModel`](#sessioncreatemodel) and
  [`SessionEditModel`](#sessioneditmodel) derive from it; [`SessionCreate`](#sessioncreate) and
  [`SessionDetail`](#sessiondetail) bind an instance to the shared `SessionFormFields` component
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionFormFields.razor`),
  call `ScheduleErrorKey` before posting, and resolve the returned key for the inline refusal
  (`.../Pages/Sessions/SessionCreate.razor.cs:160-166`, `.../Pages/Sessions/SessionDetail.razor.cs:221-226`).
  Its tests include
  `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/SessionCreateModelTests.cs`.

### SessionCreateModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionCreateModel.cs:11` · Level 4 · sealed class (form model)

- **What it is**: the create-side concrete of [`SessionFormModel`](#sessionformmodel). One method,
  `ToNew`, turns the entered fields plus the event the organizer filed the session against into the DTO
  the create posts.
- **Depends on**: [`SessionFormModel`](#sessionformmodel) and
  [`SessionDTO`](group-17-conference-domain.md#sessiondto) (line 1), plus the `Event` identifier alias.
  No externals.
- **Concept introduced, server-allocated identifiers in an app-assigned key space.** Like
  [`EventCreateModel`](#eventcreatemodel), this model posts `Id = default` (line 25). The reason it is
  worth naming is that a session's `int` primary key **is** its Sessionize id, so the column is
  app-assigned rather than database-generated, and something has to pick the number. The in-code comment
  (lines 23-24, tagged M162) records that the server does: when `command.Id == default`,
  [`CreateSessionHandler`](group-18-conference-application.md#createsessionhandler) allocates the next id
  inside the reserved manual range (`SessionInvariants.ManualIdRangeStart` to `ManualIdRangeEnd`) and
  fails with `Session.ManualIdRangeExhausted` past its end
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/Create/CreateSessionHandler.cs:79-94`),
  retrying on a unique-constraint collision up to `MaxManualIdAttempts` (3) times
  (`.../CreateSessionHandler.cs:33`, `:60`). The page reads `created.Id` back off the response
  before navigating (`.../Pages/Sessions/SessionCreate.razor.cs:180`).
  `[Rubric §8, Data Architecture]`: identifier assignment is an explicit, documented policy per aggregate
  rather than an implicit database default or a client guess, which is what lets Sessionize-imported and
  organizer-created sessions share one key space without colliding.
- **Walkthrough**
  - `ToNew(EventIdentifierType eventId)` (lines 20-33): `Id = default` (line 25), `Title` from the base's
    `SessionTitle` (line 26), `Description` (line 27), the owning `EventId` from the parameter (line 28),
    the optional `RoomId` (line 29), `StartsAt` and `EndsAt` each through the base's `Combine`
    (lines 30-31), and `IsServiceSession` (line 32).
  - The `Status`, `AccessibilityInfo`, and `ResourceLinks` properties the base declares are not written
    here: they are edit-time fields, so a newly created session carries none of them.
- **Why it's built this way**: sessions live in a key space shared with Sessionize, so the id is chosen
  where the existing ids are visible (the handler's range query) rather than guessed by the client; and a
  timestamp is only sent when both its halves are set, which the page has already guaranteed: an
  organizer who picks a date but no time is refused before `ToNew` runs, through
  [`SessionFormModel`](#sessionformmodel)`.ScheduleErrorKey` (doc comment, lines 14-16), so no midnight
  is ever invented.
- **Where it's used**: the `_model` field of [`SessionCreate`](#sessioncreate)
  (`.../Pages/Sessions/SessionCreate.razor.cs:35`), consumed by its `CreateSessionAsync`
  (`.../Pages/Sessions/SessionCreate.razor.cs:176`). Its tests are
  `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/SessionCreateModelTests.cs`.

### SessionEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionEditModel.cs:16` · Level 4 · sealed class (form model)

- **What it is**: the edit-side concrete of [`SessionFormModel`](#sessionformmodel), used by
  [`SessionDetail`](#sessiondetail)'s inline editor. `LoadFrom` opens the editor and `ToUpdated` closes
  it, replacing what the class doc calls thirteen assignments in the page each way (lines 11-14).
- **Depends on**: [`SessionFormModel`](#sessionformmodel) and
  [`SessionDTO`](group-17-conference-domain.md#sessiondto) (line 1).
- **Concept introduced**: none new. The shadow-editing-through-a-model idea is
  [`EventEditModel`](#eventeditmodel)'s, and the split-timestamp handling is
  [`SessionFormModel`](#sessionformmodel)'s. What is worth naming is the symmetry: `LoadFrom` **splits**
  each timestamp with `?.Date` and `?.TimeOfDay` (lines 29-32) and `ToUpdated` **rejoins** it with
  `Combine` (lines 58-59), so an untouched session round-trips to the same value. `ToUpdated` builds its
  result as `session with { ... }` (line 53), so every field the form does not edit is carried over from
  the loaded record rather than re-listed.
  `[Rubric §8, Data Architecture]`: because of that `with` expression the loaded `RowVersion`, the
  optimistic-concurrency token of ADR-035, is re-sent unchanged, along with the identity and owning event.
- **Walkthrough**
  - `LoadFrom(SessionDTO session)` (lines 23-38): null guard, then eleven copies, including the four
    schedule halves (lines 29-32) and the `RoomId` (line 37).
  - `ToUpdated(SessionDTO session)` (lines 49-65): null guard, then `session with` overriding nine
    members off the model (lines 55-63): `Title`, `Description`, `RoomId`, the two rejoined timestamps,
    `Status`, `IsServiceSession`, `AccessibilityInfo`, and `ResourceLinks`. The doc comment (lines 40-45)
    names what round-trips instead of resetting: the identity, concurrency token, owning event, and the
    fields this form does not show (informed, confirmed, plenum, live and recording links). A timestamp
    is sent only when both its halves are set (lines 58-59); a timestamp whose **both** halves are blank
    sends `null`, which clears the stored value rather than preserving it, while one with a single half
    never reaches this method, because the page refuses it first through
    [`SessionFormModel`](#sessionformmodel)`.ScheduleErrorKey` (doc comment, lines 44-45).
  - The class doc (lines 8-10) records the deliberate omission: the owning event is displayed but never
    edited, because moving a session between events is a create plus a delete.
- **Why it's built this way**: the session form has thirteen editable values and two of them are
  composites, so a hand-written transcription in the page is the most likely place for a dropped field.
  One method each way makes the round trip verifiable by reading two adjacent blocks, and copying from
  the loaded record with `with` means a DTO field the form never shows cannot be reset by omission.
- **Where it's used**: the `_model` field of [`SessionDetail`](#sessiondetail)
  (`.../Pages/Sessions/SessionDetail.razor.cs:92`), driven by its `StartEditingAsync`
  (`LoadFrom`, `.../Pages/Sessions/SessionDetail.razor.cs:179`) and `SaveChangesAsync`
  (`ToUpdated`, `.../Pages/Sessions/SessionDetail.razor.cs:231`). Its tests are
  `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/SessionEditModelTests.cs`.

### SessionLookups

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionLookups.cs:31` · Level 5 · sealed class (page collaborator)

- **What it is**: the display-enrichment layer behind [`SessionDetail`](#sessiondetail). It holds the
  three global lookup dictionaries (events, speakers, category items) plus the room list of the loaded
  session's event, and exposes the naming and "not yet assigned" queries the page renders from.
- **Depends on**: four service clients taken as primary-constructor parameters (lines 32-35),
  [`IEventLookupService`](#ieventlookupservice), [`ISpeakerLookupService`](#ispeakerlookupservice),
  [`ICategoryItemLookupService`](#icategoryitemlookupservice), and
  [`IRoomUIService`](#iroomuiservice); the [`EventInfo`](#eventinfo), [`SpeakerInfo`](#speakerinfo), and
  [`CategoryItemInfo`](#categoryiteminfo) lookup records;
  [`RoomDTO`](group-17-conference-domain.md#roomdto); and
  [`Result`](group-01-result-error-handling.md#result) (line 7). Externals:
  `System.Globalization.CultureInfo`.
- **Concept introduced, the page-owned collaborator with an input-keyed cache.** Two ideas make this
  class worth reading:
  1. **Not a registered service, deliberately.** The `<remarks>` (lines 17-21) says it caches per **page
     instance**, because the underlying lookup services already do their own scope-wide caching; holding
     it here keeps the page's own state down to the session being edited. So it is constructed in the
     page's `OnInitialized` (`.../Pages/Sessions/SessionDetail.razor.cs:79-80`) rather than injected.
     `[Rubric §19, State Management & Data Flow]` assesses where view state lives and how long it lives:
     this puts derived display state at exactly the lifetime that needs it.
  2. **The room cache is keyed by the event it was fetched for.** The three global dictionaries are
     hydrated once each with a null check (lines 66, 75, 84), but rooms are per event, so `_roomNames`
     is paired with `_roomsForEventId` (line 45) and refetched whenever the loaded session belongs to a
     different event. The in-code comment (lines 42-44) records the exact bug the key prevents:
     navigating to a session in another event would otherwise render the previous event's room names and
     offer its rooms in the edit picker.
  A third, quieter rule runs through every accessor: **a name falls back to the identifier when its
  lookup is unloaded** (lines 133, 146-148, 159-162, 171), so a failed lookup load degrades to raw ids
  instead of an empty cell (`<remarks>`, lines 22-25). One accessor distinguishes the two cases:
  `SpeakerName` (lines 144-152) takes a localized `deletedSpeakerLabel`, because a session keeps its link
  to a speaker deleted later (BR-70) while the lookup serves live speakers only, so an id missing from
  a **loaded** lookup is a deleted speaker and shows the label rather than a raw GUID (OBS-1, doc comment
  lines 135-140). Only an unloaded lookup still yields the identifier. `[Rubric §29, Resilience & Business Continuity]` assesses graceful
  degradation: a non-critical enrichment failure costs readability, not the page.
- **Walkthrough**
  - State: three nullable `IReadOnlyDictionary` fields (lines 37-39), the room-name dictionary (line 40),
    and the event key (line 45).
  - `EditableRooms` (line 51) is the room list the edit picker binds, initialized to an empty array so the
    picker renders no options rather than needing a null check per render. `HasMultipleEvents` (line 56)
    is true only when more than one event exists, which is when naming a session's event earns a row in
    the detail table (`.../Pages/Sessions/SessionDetail.razor:81-83`).
  - `LoadGlobalAsync(CancellationToken)` (lines 64-94) loads each of the three dictionaries at most once
    and returns the **first** failure unchanged, so the page reports the real error rather than a generic
    one.
  - `LoadRoomsAsync(EventIdentifierType, CancellationToken)` (lines 103-127) short-circuits when the
    cached list is already for that event (lines 106-109), otherwise fetches up to 500 rooms filtered by
    `EventId equals <id>` (lines 111-117) and assigns `_roomNames`, `EditableRooms`, and
    `_roomsForEventId` together (lines 123-125).
  - Naming: `EventName` (line 132), `SpeakerName(id, deletedSpeakerLabel)` (line 144), `CategoryItemName`
    (line 157), and `RoomName` (line 170). `Describe` (line 176) is the shared qualifier that renders a
    category item as `"Category: Item"` when the category has a title and just the item name otherwise
    (line 180).
  - Picker sources: `SpeakersExcept` (lines 186-195) and `CategoryItemsExcept` (lines 200-209) subtract
    the already-assigned ids through a `HashSet` so the add pickers never offer a duplicate, and return
    an empty sequence while the lookup is unloaded.
- **Why it's built this way**: [`SessionDetail`](#sessiondetail) is the join-heaviest page in the module,
  and without this class its code-behind would carry four dictionaries, a cache key, six naming methods,
  and two set-difference queries on top of load, edit, save, delete, and two join editors. Extracting the
  enrichment leaves the page with orchestration only. The class stays ADC-local rather than moving to
  `MMCA.Common` because it is shaped entirely by Conference's own lookup services.
- **Where it's used**: [`SessionDetail`](#sessiondetail) only
  (`.../Pages/Sessions/SessionDetail.razor.cs:67`, constructed at lines 79-80), and read throughout its
  template (`.../Pages/Sessions/SessionDetail.razor:42, 81-85, 112-116, 151-154`).

### SessionCreate

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionCreate.razor.cs:18` · Level 6 · class (Blazor code-behind)

- **What it is**: the organizer form that creates a session. It collects the shared
  [`SessionCreateModel`](#sessioncreatemodel) fields plus the owning event, posts the new record, and
  redirects to that session's detail page. It is the clearest place to see the one thing that makes
  session editing awkward: a **dependent lookup**, because rooms belong to the chosen event.
- **Depends on**: [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) (`@inherits`,
  `.../Pages/Sessions/SessionCreate.razor:8`;
  `MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs:21`), which supplies the
  injected `Toast` (`CreatePageBase.cs:24`), the bound `Form` (line 27), `IsSaving` (line 30),
  `SaveResult` (line 36), `MarkDirty` (line 39), the `SubmitAsync` pipeline (lines 53-110) and, through
  its `CancellablePageBase` parent, `PageToken` and the `Dispose(bool)` the page overrides;
  [`ISessionUIService`](#isessionuiservice) (line 20),
  [`IEventLookupService`](#ieventlookupservice) returning [`EventInfo`](#eventinfo) (line 21),
  [`IRoomUIService`](#iroomuiservice) for the room dropdown (line 22),
  [`SessionCreateModel`](#sessioncreatemodel) (line 35) and its base
  [`SessionFormModel`](#sessionformmodel)'s `ScheduleErrorKey` for the schedule refusal (line 160),
  [`RoomDTO`](group-17-conference-domain.md#roomdto) (line 43),
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) plus
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator)
  (line 59), [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions) (line 182),
  [`ConferenceRoutePaths`](#conferenceroutepaths), and the
  [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard) (`_roomsLoad`, line 28). The
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) validation toast and the
  [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions)`.NotifyOnFailure` call that
  reports a failed [`Result`](group-01-result-error-handling.md#result) now live in the base
  (`CreatePageBase.cs:71, 97`), not in this file. It uses the `Event`, `Room`, and `Session` identifier
  aliases. Externals: Blazor (`[Inject]`, `NavigationManager`), MudBlazor (`BreadcrumbItem`, `MudAlert`),
  `System.Globalization.CultureInfo`, and the `IStringLocalizer<SessionCreate>` injected by the template
  (`.../Pages/Sessions/SessionCreate.razor:7`).
- **Concept introduced, the dependent lookup.** The create-form shape itself is
  [`EventCreate`](#eventcreate)'s; what is new here is that one field's options depend on another field's
  value. `LoadRoomsAsync` (lines 89-125) fetches rooms filtered by the selected event, and
  `OnEventChangedAsync` (lines 129-145) reloads them and clears the previous choice whenever the event
  changes. The doc comment (lines 84-88) records why this is not cosmetic: BR-130 rejects a room from
  another event server-side, so the dropdown must only ever offer rooms of the chosen event.
  `[Rubric §24, Forms, Validation & UX Safety]`: the client is shaped so it cannot compose a request the
  server will refuse, and the same applies to the owning event and the schedule: `PreCheckSchedule`
  (lines 152-167) refuses a missing event first (O-115, lines 154-158, which also covers the case where
  the picker is hidden), then asks [`SessionFormModel`](#sessionformmodel)`.ScheduleErrorKey` for a
  half-entered start or end or an end not after the start (BR-122, line 160), and the base runs it after
  the form validates and before anything is posted (`CreatePageBase.cs:75-80`).
  `[Rubric §19, State Management & Data Flow]`: `_rooms` is derived state, explicitly invalidated when
  its input changes rather than left to go stale, and `_model.RoomId` is nulled alongside it (line 135)
  with an in-code note that keeping it would have the server reject the save. The fetch is also
  **last-writer-wins**: `LoadRoomsAsync` calls `_roomsLoad.Begin()` (line 97) for a token and a
  generation, before the unset-event branch so clearing the event cancels a fetch in flight, and drops a
  superseded answer after the await (`IsCurrent`, lines 111-114), so a slow earlier event's rooms can
  never overwrite those of the event now selected (in-code comment, lines 25-27).
  A second idea belongs to the model rather than the page: [`SessionCreateModel`](#sessioncreatemodel)
  posts `Id = default` and leaves allocation in the reserved manual-id range to the server, the same
  choice as [`EventCreate`](#eventcreate)'s.
- **Walkthrough**
  - `OnInitializedAsync` (lines 49-82) builds the breadcrumb trail (lines 51-56), wires the validation
    delegate (line 59), loads the event lookup through the base's `PageToken` and toasts
    `Snackbar.LoadLookupsFailed` on failure (lines 63-69), **auto-selects the only event** when the
    lookup has exactly one entry (lines 71-74, the same single-conference convenience as
    [`RoomCreate`](#roomcreate)), then calls `LoadRoomsAsync` (line 76).
  - `LoadRoomsAsync` (lines 89-125): returns at once when the page is disposed (lines 91-94), begins
    the room-load generation (line 97), then with no event chosen clears `_rooms` and returns (lines
    99-103); otherwise it fetches up to 500 rooms filtered by `EventId equals <selected>` (lines
    105-110) with the guard's token. A stale generation returns silently (lines 111-114). On failure it
    toasts and **leaves the previously offered rooms in place** (lines 116-122).
  - `CreateSessionAsync` (lines 172-183) clears `_scheduleError` (line 174, declared at line 40) and
    returns the base's `SubmitAsync` (lines 175-182) with three arguments: the save delegate, which posts
    `_model.ToNew(_eventId)` with the token the base passes in (line 176); the success step, which toasts
    `Snackbar.Created` and navigates to `ConferenceRoutePaths.SessionDetails(created.Id)` (lines 179-180);
    and a [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions) carrying the page
    localizer and `PreCheck = PreCheckSchedule` (line 182). The base does the rest: it ignores a submit
    while the form is unbound or a save is in flight, validates the form and toasts
    `ErrorMessages.ValidationError` on failure, runs the pre-check and toasts its message as a warning,
    sets `IsSaving`, saves with `PageToken`, clears the dirty flag before the success step, keeps a failed
    result in `SaveResult` and reports it through `NotifyOnFailure`, treats `OperationCanceledException`
    as a stopped submit, and always clears `IsSaving` (`CreatePageBase.cs:61-109`).
    `PreCheckSchedule` returns the localized `Validation.EventRequired` text for a missing event without
    touching `_scheduleError` (line 157); for a schedule refusal it stores the localized text of the key
    `ScheduleErrorKey` returned in `_scheduleError` and returns it (lines 165-166), so that refusal is
    both toasted and rendered as an inline `MudAlert` until the next attempt
    (`.../Pages/Sessions/SessionCreate.razor:44-46`). A failed save renders inline too, through
    `<ErrorSummary Result="SaveResult">` (`.../Pages/Sessions/SessionCreate.razor:41`), which survives
    the snackbar timing out while the organizer is still reading the form (in-code comment, lines
    169-171).
  - `Dispose(bool)` (lines 191-200) overrides the base: it disposes `_roomsLoad` once (line 195), then
    calls `base.Dispose(disposing)` (line 199), which cancels the page token (doc comment, line 189).
  - The template shows the event picker only when it is worth showing,
    `ShowEventPicker="@(_eventLookup is not null && _eventLookup.Count > 1)"`
    (`.../Pages/Sessions/SessionCreate.razor:30`), and passes `_rooms` plus
    `RoomPickerBeforeSchedule="true"` so the dependent field is chosen before the schedule
    (`.../Pages/Sessions/SessionCreate.razor:32`).
- **Why it's built this way**: one create-form shape (validate, post, redirect to detail) is reused across
  the Conference entities, and it now lives once in
  [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) so behavior stays uniform; the page
  keeps only its model, its service call, its success step and its one domain pre-check. The split
  date/time editing exists because MudBlazor has no single date-time picker, so
  [`SessionFormModel`](#sessionformmodel) composes two controls, refuses a half-entered pair, recombines
  them defensively, and checks their order; and the event-scoped room reload keeps the client from ever offering a value the server
  will reject.
- **Where it's used**: the `/sessions/create` route (`.../Pages/Sessions/SessionCreate.razor:1`), reached
  from [`SessionList`](#sessionlist)'s create button (`.../Pages/Sessions/SessionList.razor.cs:217`); on
  success it hands off to [`SessionDetail`](#sessiondetail). Its UI tests are
  `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/SessionCreateTests.cs`.

### SessionDetail

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionDetail.razor.cs:28` · Level 6 · class (Blazor code-behind)

- **What it is**: the organizer's full **session editor**: load one session by route id, inline-edit it,
  delete it, and manage its two child collections (speakers and category items), with event, room,
  speaker, and category names resolved through [`SessionLookups`](#sessionlookups), plus the session's
  recorded change history for a viewer allowed to see it. It is the join-heaviest detail page in the
  Conference UI.
- **Depends on**: [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) (`@inherits`,
  `.../Pages/Sessions/SessionDetail.razor:12`), which supplies `BeginLoad`, `CompleteLoad`, `LoadState`,
  `LoadGuard`, `PageToken` and the `BeginEdit`/`EndEdit` pair; seven service clients,
  [`ISessionUIService`](#isessionuiservice), [`IEventLookupService`](#ieventlookupservice),
  [`ISpeakerLookupService`](#ispeakerlookupservice),
  [`ICategoryItemLookupService`](#icategoryitemlookupservice),
  [`ISessionSpeakerUIService`](#isessionspeakeruiservice),
  [`ISessionCategoryItemUIService`](#isessioncategoryitemuiservice), and
  [`IRoomUIService`](#iroomuiservice) (lines 32-38), plus
  [`IToastService`](group-15-common-ui-framework.md#itoastservice) (line 40) and an `IServiceProvider`
  (line 44) from which it resolves
  [`IAuditHistoryUIService`](group-15-common-ui-framework.md#iaudithistoryuiservice) only on demand;
  [`AuditHistoryEntryDTO`](group-08-auth.md#audithistoryentrydto) (line 52) and the
  [`AuditHistoryPanel`](group-15-common-ui-framework.md#audithistorypanel) component
  (`.../Pages/Sessions/SessionDetail.razor:208`);
  [`SessionLookups`](#sessionlookups) (line 67), [`SessionEditModel`](#sessioneditmodel) (line 92) and
  [`CommittedWriteReload`](#committedwritereload) (line 95), with
  [`SessionFormModel`](#sessionformmodel)'s `ScheduleErrorKey` for the schedule refusal (line 221); the
  [`SessionDTO`](group-17-conference-domain.md#sessiondto) shape and the
  [`SpeakerInfo`](#speakerinfo) / [`CategoryItemInfo`](#categoryiteminfo) lookup records;
  [`Result`](group-01-result-error-handling.md#result),
  [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions)`.NotifyOnFailure`,
  [`ConferenceRoutePaths`](#conferenceroutepaths),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (`ValidationError`, line 217), the
  `DetailLoadStateContent` component (`.../Pages/Sessions/SessionDetail.razor:24-27`) and the
  `DeleteConfirmation` component. The route `Id` is already a `SessionIdentifierType` parameter
  (line 49), so the page passes it straight to `GetByIdAsync` (line 127) with no string parse. Uses the
  `Event`/`Room`/`Speaker`/`Session`/`SessionSpeaker`/`SessionCategoryItem`/`CategoryItem` aliases.
- **Concept introduced, the load generation and the join-collection editor.** The route-id parsing,
  load-once-on-parameters, and model-based shadow editing are [`EventDetail`](#eventdetail)'s. Two things
  are new:
  1. **A monotonic load generation, owned by the base page.** `LoadAsync` calls
     [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase)`.BeginLoad()` (line 123,
     `MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DetailPageBase.cs:48`), which begins a
     generation on the shared [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard) and puts
     `LoadState` back to `Loading`. After the session fetch it calls `CompleteLoad(generation,
     sessionResult)` (line 131, `DetailPageBase.cs:67`), which ignores a superseded response and otherwise
     records [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate) `Loaded`, `NotFound` or
     `Failed`; the two later awaits re-check `LoadGuard.IsCurrent(generation)` themselves (lines 146,
     157) and drop their results if a newer load has started. The token from `BeginLoad()`, not
     `PageToken`, is what each of the three calls passes down. `_loadedId` is stamped **synchronously
     before** the load starts (line 116, typed `SessionIdentifierType?` at line 86), so two rapid route
     changes would otherwise let the later-completing fetch paint the wrong session; the generation, not
     `_loadedId`, is what is authoritative here. A failed current load also nulls `Session` (lines
     135-138, comment lines 133-134), because the edit, delete and child-mutation actions are bound to
     `Session` and must not act on the previous session under the new id. A not-found or failed load
     raises no toast (comment lines 129-130): the template renders `DetailLoadStateContent` for every
     state but `Loaded`, with `OnRetry="LoadAsync"` for a failure
     (`.../Pages/Sessions/SessionDetail.razor:24-27`), so a missing record and an unreachable one never
     share the same body.
     `[Rubric §19, State Management & Data Flow]` assesses whether concurrent updates to view state are
     ordered: this is an explicit last-writer-wins protocol rather than an implicit one.
     `[Rubric §12, Performance & Scalability]`: a superseded load's results are discarded rather than painted,
     so nothing stale is rendered.
  2. **Join management as an add/remove/available triple, factored once.** The same three-method pattern
     applies twice, to speakers and to category items, and both funnel through `MutateChildAsync`
     (lines 333-355), which takes the operation, its own failure and success resource keys, and an
     optional picker-clearing callback. Each mutation ends with a full `LoadAsync` (line 349) rather than
     a local patch. Its failure toast depends on the error kind (lines 341-343, doc comment lines
     326-332): an `ErrorType.Unexpected` fault (a 500, transport failure, or timeout) shows that
     operation's fixed failure message rather than raw diagnostic text, while any refusal the API stated
     (O-46, for example "already associated") shows the API's own localized message via
     `LocalizedErrorMessage(L)`, falling back to the fixed key (ADR-027 Decision 9 carve-out).
  `[Rubric §8, Data Architecture]`: the update DTO re-sends the loaded `RowVersion` through
  [`SessionEditModel`](#sessioneditmodel)`.ToUpdated`, the client half of the optimistic-concurrency
  token (ADR-035). A save whose update committed but whose reload failed leaves the page stale through
  [`CommittedWriteReload`](#committedwritereload), and the next edit re-reads before opening the form, so
  the next save does not post the old `RowVersion`.
  `[Rubric §24, Forms, Validation & UX Safety]`: the save refuses a half-entered start or end and an end
  that is not after the start (BR-122) on the client, through the shared
  [`SessionFormModel`](#sessionformmodel)`.ScheduleErrorKey`, before it posts.
  `[Rubric §18, UI Architecture & Component Design]`: the page's remaining size comes from breadth (two
  join collections, four lookups, seven clients, the history panel), not from bespoke mechanics;
  enrichment lives in [`SessionLookups`](#sessionlookups), form shape in
  [`SessionEditModel`](#sessioneditmodel), and the history list in the shared
  [`AuditHistoryPanel`](group-15-common-ui-framework.md#audithistorypanel).
- **Walkthrough**
  - `OnInitialized` (lines 69-84) builds breadcrumbs, constructs [`SessionLookups`](#sessionlookups) from
    the four injected lookup clients (lines 79-80), and wires the validation delegate (line 83).
  - `OnParametersSetAsync` (lines 109-118) loads only when the route `Id` differs from `_loadedId`. It is a
    non-async method that returns `Task.CompletedTask` for the unchanged id and `LoadAsync()` directly
    otherwise (lines 113, 117), since it has no work to do after the await.
  - `LoadAsync` (lines 120-168): `BeginLoad()` for the token and generation (line 123),
    `GetByIdAsync(Id, true, token)` so the join collections arrive with the record (line 127), then
    `CompleteLoad` (line 131); on a failed or superseded load it nulls `Session` only for the current
    generation and returns (lines 131-141). Otherwise it adopts the session (line 143), hydrates the
    global lookups (line 145) and the event's rooms (line 156), each followed by a `LoadGuard.IsCurrent`
    re-check (lines 146, 157), reporting a lookup failure through `NotifyOnFailure` (lines 151, 162).
    There is no `finally` and no page-local spinner flag: the base's `LoadState` drives the loading body.
  - Edit (lines 170-203): `StartEditingAsync` asks `EnsureCurrentSessionAsync` (lines 193-203, doc
    comment lines 188-192) for the record to edit. That helper returns `null` when nothing is shown or
    when [`CommittedWriteReload`](#committedwritereload)`.EnsureCurrentAsync` (line 196) reports a failed
    re-read; otherwise it swaps `Session` for the current record (line 201). `StartEditingAsync` then
    calls `_model.LoadFrom(current)` and `BeginEdit` (lines 179-180), with an
    `OperationCanceledException` catch for disposal and render-mode transitions (lines 182-185).
  - Save (lines 205-255): `SaveChangesAsync` clears `_scheduleError` (line 212, the field is declared at
    line 98), validates the form (lines 214-219), then refuses a schedule the model rejects: when
    `_model.ScheduleErrorKey()` returns a key (a half-entered start or end, or an end not after the
    start) it stores that key's localized text in `_scheduleError`, toasts it as a warning, and returns
    without posting (lines 221-226); the template renders it as an inline `MudAlert`
    (`.../Pages/Sessions/SessionDetail.razor:54-56`). Otherwise it posts `_model.ToUpdated(Session)`
    and stops on a failed update (lines 231-235). It then re-fetches with `includeChildren: true` (line
    238) and hands the outcome to `_writeReload.TryAdopt` (line 239): on success it swaps `Session` for
    the refreshed record and toasts `Snackbar.Updated` (lines 241-242); on a failed reload the page is
    marked stale and the `Snackbar.SavedRefreshFailed` warning shows instead. Either way the edit ends
    through `EndEdit` (line 245), because the update already committed (comment, line 237).
  - Delete (lines 257-283): confirm through `_deleteConfirm.ShowAsync(Session.Title)` (line 264), delete,
    navigate back to the list.
  - Joins: `GetAvailableSpeakers` / `GetAvailableCategoryItems` (lines 285-289) delegate the set
    difference to [`SessionLookups`](#sessionlookups) so a picker never offers an already-assigned entry;
    `AddSessionSpeakerAsync` (lines 291-303) and `AddSessionCategoryItemAsync` (lines 309-320) each
    capture their ids into locals **before** building the delegate, with an in-code note that nullable
    flow analysis does not reach inside a lambda (line 298); both are non-async methods that return the
    `MutateChildAsync` task directly (lines 300, 317) and `Task.CompletedTask` on the guard path; the two
    remove methods (lines 305-307, 322-324) are one-liners over the same `MutateChildAsync`.
  - History: `FetchHistoryPageAsync` (lines 51-60, ADR-075) returns one page of the session's recorded
    changes, newest first, by calling `IAuditHistoryUIService.GetPageAsync` with the Conference
    audit-history route `Admin/Conference/AuditHistory` (`AuditHistoryRoutePrefix`, line 47), the entity
    name `"Session"`, and the route `Id` as an invariant string. The service is resolved from the
    injected `IServiceProvider` inside the fetch rather than injected directly, so a host or test that
    never shows the panel needs no audit-history client registered (comment, lines 42-43). The template
    hands this method to `AuditHistoryPanel` as `FetchPage`, and renders the panel only when the viewer's
    token carries the `AdministrationPermissions.ViewAuditTrail` permission claim, checked on the claim
    and never on a role name (`.../Pages/Sessions/SessionDetail.razor:202-210`).
- **Why it's built this way**: a session is the join-heavy center of the program (speakers, category
  items, room, event, timing), so the organizer edits all of it from one console. Reloading after each
  join mutation keeps the page a single source of truth instead of hand-patching local collections, and
  the load generation is what makes that reload safe when the reader is navigating quickly between
  sessions. The history panel is gated on a permission rather than a role, and its client is resolved
  lazily, so adding it cost the page no new mandatory dependency.
- **Where it's used**: the `/sessions/{Id}` organizer route
  (`.../Pages/Sessions/SessionDetail.razor:1`), reached from [`SessionList`](#sessionlist) rows and from
  [`SessionCreate`](#sessioncreate)'s success redirect; its "view feedback" button, shown to the
  Organizer role only, opens [`OrganizerSessionFeedback`](#organizersessionfeedback) through
  `ConferenceRoutePaths.SessionFeedbackOrganizer` (`.../Pages/Sessions/SessionDetail.razor:188-194`).
  Its UI tests live under `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/`
  (`SessionDetailStaleLoadTests`, `SessionDetailRoomCacheTests`, `SessionDetailScheduleTests`,
  `SessionDetailChipErrorTests`, `SessionDetailCategoryChipTests`, `SessionDetailDeletedSpeakerTests`,
  and `History/SessionDetailHistoryPanelTests`).
- **Caveats / not-in-source**: reads pass `includeChildren: true` so the join collections populate; how
  the server populates children, and how the audit-history endpoint records and pages the entries, are
  outside this page.

### SessionStatusDisplay

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionStatusDisplay.cs:11` · Level 10 · class

- **What it is**: a small static helper that maps a Sessionize status string to a MudBlazor
  [`Color`](#sessionstatusdisplay) and to a localized label for chip rendering. `GetStatusColor` (lines
  13-22) switches on [`SessionStatuses`](group-17-conference-domain.md#sessionstatuses)`.Accepted`,
  `Waitlisted`, `AcceptQueue`, `Nominated`, `DeclineQueue`, and `Declined`, defaulting to `Color.Default`
  for anything else. `GetStatusLabelKey` (lines 31-40) maps the same six statuses to `Status.*` resource
  keys and returns `null` for anything else, and `GetStatusLabel` (lines 50-54) resolves that key through
  an `IStringLocalizer<SessionList>`, returning the status as stored when no key matches.
- **Depends on**: [`SessionStatuses`](group-17-conference-domain.md#sessionstatuses) for the status
  constants, and [`SessionList`](#sessionlist) as the type argument of the localizer in
  `GetStatusLabel` (line 50), which is why the helper sits at the same level as the page.
  Externals: MudBlazor's `Color` enum, `IStringLocalizer<T>`.
- **Concept introduced, one label source for filter and chip.** The labels come from the `SessionList`
  resources so a status chip shows exactly the wording of the page's status filter (doc comments, lines
  25-28 and 43-46); a free-text status outside `SessionStatuses` (Sessionize imports any string) is shown
  as stored rather than hidden. `GetStatusLabel` null-guards the localizer (line 52).
- **Why it's built this way**: keeping the color switch, the label-key switch, and the label lookup in
  one `internal static class` lets [`SessionList`](#sessionlist) and
  [`SessionSelectionDisplay`](#sessionselectiondisplay) share them instead of each page keeping its own
  copy of the same six-case switch.
- **Where it's used**: [`SessionList`](#sessionlist) (`StatusLabel`,
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionList.razor.cs:94`)
  and `SessionSelectionDisplay`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/SessionSelectionDisplay.cs`).

### SessionList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionList.razor.cs:21` · Level 10 · class (Blazor code-behind)

- **What it is**: the organizer browse page for sessions and the richest list in the Conference UI. It
  carries three filters (free-text title search, session status, and event), enriches each row with room
  and speaker names, and color-codes the Sessionize status. It sits at the top of the group's dependency
  order because it transitively pulls in the most lookups and defaults.
- **Depends on**: extends
  [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) over
  [`SessionDTO`](group-17-conference-domain.md#sessiondto) (line 21) and injects
  [`ISessionUIService`](#isessionuiservice), [`IEventUIService`](#ieventuiservice), and
  [`ISpeakerLookupService`](#ispeakerlookupservice) (lines 26-28), plus `TimeProvider` (line 30) as the
  clock for the default-event computation. Its markup is one
  [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem)
  (`.../Pages/Sessions/SessionList.razor:10-165`), held as `_shell` (line 32), which owns the grid, the
  [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem), and
  the delete dialog; the page hands the first two to the base through the `GridRef` and `MobileListRef`
  overrides (lines 33-34). It uses
  [`EventDTO`](group-17-conference-domain.md#eventdto), [`SpeakerInfo`](#speakerinfo),
  [`SessionStatusDisplay`](#sessionstatusdisplay) for the status-to-color mapping and the localized
  status label (`StatusLabel`, line 94),
  [`CurrentEventDefaults`](group-17-conference-domain.md#currenteventdefaults) (the `EventDTO`-typed
  wrapper over [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector)),
  [`ConferenceRoutePaths`](#conferenceroutepaths),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (line 214), and
  [`ListPageActions`](group-15-common-ui-framework.md#listpageactions) (line 208). Uses the
  `Event`/`Room`/`Session`/`Speaker` aliases.
- **Concept introduced, the multi-filter enriched list.** `SessionList` layers three refinements on the
  event-filtered shape [`RoomList`](#roomlist), [`SponsorList`](#sponsorlist), and
  [`SpeakerList`](#speakerlist) share:
  1. **A third filter with a sentinel.** `_searchString`, `_selectedStatus`, and `_selectedEventId`
     persist together (`SaveFilters` lines 45-54, `RestoreFilters` lines 56-74) and are emitted as
     `Title contains`, `Status equals`, and `EventId equals` server filters (`ApplyFilters`,
     lines 194-202). The event filter needs three states, not two, so a saved `"all"` string
     distinguishes an explicit clear from no saved state at all, which is what lets the computed default
     apply only on a first visit (in-code comment, line 51).
  2. **Enrichment from two bulk loads instead of per-row fetches.**
     `LoadEventsAndResolveDefaultAsync` fetches events with `includeChildren: true` (line 100) and folds
     every event's rooms into one `_roomNames` dictionary (`PopulateRoomNames`, lines 124-138), while the
     speaker lookup loaded in `OnInitializedAsync` (line 84) backs `GetSpeakerList` (lines 140-148),
     which maps a row's `SessionSpeakers` to display names and skips ids the lookup does not know. Both
     loads are explicitly **non-critical**: a failed `Result` is simply not unwrapped, and the comments
     (lines 83, 98-99) say the fallback is dash display and an unset default filter, not a broken page.
     The paged fetch itself also passes `includeChildren: true` (line 184) so each row arrives with
     its speaker joins.
  3. **Status color and label, delegated rather than local.** The mapping is
     [`SessionStatusDisplay`](#sessionstatusdisplay)`.GetStatusColor`, called from both the mobile card
     and the grid's status chip (`.../Pages/Sessions/SessionList.razor:72, 147`), so this page and
     [`SessionSelectionDisplay`](#sessionselectiondisplay) share one copy of the switch. The chip text
     goes through `StatusLabel` (line 94, comment lines 92-93, X-01), which calls
     `SessionStatusDisplay.GetStatusLabel(status, L)`, so a chip shows the same localized label as the
     status filter and an unrecognized free-text status is shown as stored.
  The startup race guard is the same one [`RoomList`](#roomlist) uses, with the clearest explanation in
  this file: `_eventsLoadTask` is started **before the first await** (line 81, comment lines 78-80), and
  the page overrides the base's `OnBeforeFetchAsync` hook (line 179;
  `MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs:1077`) to return
  that task, so every fetch the base runs, grid and phone list alike, waits for it before `ApplyFilters`
  reads the default event, because the grid's first `ServerData` call can race ahead of initialization
  completing (doc comment, lines 172-178).
  `[Rubric §18, UI Architecture & Component Design]`: the status filter surfaces the program-committee
  workflow inline instead of hiding it behind a separate screen.
  `[Rubric §23, Front-End Performance & Rendering]`: one children-loaded events fetch plus one speaker
  lookup replace what would otherwise be per-row enrichment calls.
  `[Rubric §25, Navigation & Information Architecture]`: all three filters survive navigation through the
  base class's persistence contract, with the `"all"` sentinel and the computed default.
  `[Rubric §29, Resilience & Business Continuity]`: both enrichment loads degrade rather than fail.
- **Walkthrough**
  - `OnInitializedAsync` (lines 76-90): start the events task, load the speaker lookup (tolerating
    failure), then await the events task.
  - `ResolveDefaultEventFilter` (lines 110-122): keep a restored id that still **exists** in `_events`,
    otherwise fall back to
    `CurrentEventDefaults.SelectCurrentOrNext(_events, TimeProvider.GetUtcNow().UtcDateTime)?.Id`
    (line 120). Reading "now" from the injected `TimeProvider` rather than `DateTime.UtcNow` is what lets
    a test pin the clock and assert which event becomes the default. The comment (lines 112-113) records
    the case this covers: a dangling saved id would otherwise silently show an empty grid.
  - `OnSearchChanged`, `OnStatusChanged`, and `OnEventFilterChanged` (lines 153-170) are non-async methods
    that each update one filter and return the reload of whichever layout is active through the page's
    `ReloadActiveLayoutAsync` (lines 150-151), which passes the shell's mobile list to the base's
    `ReloadActiveLayoutAsync(MobileInfiniteScrollList<TDto>?)` (`DataGridListPageBase.cs:1879`).
  - Both layouts share one fetch, `FetchSessionsAsync` (lines 182-184, comment line 181), which calls
    `GetPagedAsync` with `includeChildren: true`. `LoadServerData` (lines 186-187) hands it and
    `ApplyFilters` to the base's `LoadServerDataAsync` for the grid; `FetchMobilePage` (lines 191-192) is
    a property built by the base's `MobilePageFetcher` (`DataGridListPageBase.cs:1101`) over the same pair,
    with no default sort, so the phone list keeps the API's own order (comment, line 190).
  - `DeleteSessionAsync` (lines 207-215) delegates the confirm, delete, toast, and reload sequence to
    `ListPageActions.DeleteWithConfirmationAsync`, passing the shell's `DeleteDialog` (line 209);
    `NavigateToCreate` and `NavigateToDetails` (lines 217-218) route to [`SessionCreate`](#sessioncreate)
    and [`SessionDetail`](#sessiondetail), and `OnMobileCardClick` (line 204) opens the detail from a card.
  - The grid uses `PropertyColumn`s for the sortable fields (`Title`, `StartsAt`, `EndsAt`, `RoomName`,
    `Status`, `.../Pages/Sessions/SessionList.razor:85, 119, 125, 134, 142`) and `TemplateColumn`s only
    for the speakers and row actions (lines 92, 156). The status column keeps its chip inside a
    `CellTemplate` of a `PropertyColumn` because server-side sorting keys off the property expression
    (in-template comment, `.../Pages/Sessions/SessionList.razor:140-141`).
- **Why it's built this way**: sessions are the central editable entity of the program, so the list has
  to answer "what is in this conference, in what state, presented by whom" at a glance; defaulting to the
  active event and enriching from two bulk loads keeps that view both relevant and cheap. The shell and
  the base's fetch hook leave the page with its filters, its enrichment and its one service call.
- **Where it's used**: the `/sessions` organizer route (`.../Pages/Sessions/SessionList.razor:1-2`,
  `[HasPagePermission(ConferencePermissions.SessionsManage)]`); rows open
  [`SessionDetail`](#sessiondetail) and the create button opens [`SessionCreate`](#sessioncreate). Its UI
  tests are `SessionListEventFilterTests`, `SessionListCurrentEventClockTests` and
  `SessionListStatusChipTests` under `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/`.
- **Caveats / not-in-source**: the page builds speaker names from its own lookup rather than trusting the
  paged payload alone, so it degrades to a dash rather than a wrong name when a speaker id is unknown;
  how the paged endpoint populates `SessionSpeakers` is a server-side concern outside this file.

### IOrganizerEventFeedbackUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Feedback` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Feedback/IOrganizerFeedbackUIService.cs:11` · Level 3 · interface

- **What it is**: the organizer-facing contract for **event** feedback moderation: read every answer
  for an event, and delete one (`IOrganizerFeedbackUIService.cs:11-21`). Its doc comment (lines 7-10)
  ties it to business rule BR-53 and states the distinguishing property: unlike the attendee-facing
  service, this returns answers from all users.
- **Depends on**: [EventQuestionAnswerDTO](group-17-conference-domain.md#eventquestionanswerdto), the
  `EventIdentifierType` and `EventQuestionAnswerIdentifierType` aliases, and `Result` / `Result<T>`.
- **Concept introduced, the audience-scoped read contract.** `[Rubric §11, Security]` (assesses
  whether authorization decisions are made by the server rather than assumed by the client: this
  interface is *named* for the organizer audience, but it carries no role logic of its own; the server
  widens the result set for organizer users, and the client simply asks for the full list).
  `[Rubric §9, API & Contract Design]`: a separate contract for the same underlying resource, keyed by
  audience, keeps the attendee path from accidentally acquiring an "all users" read. The delete is a
  moderation action, which is why an otherwise read-only organizer surface has one write.
- **Walkthrough**: two members, both `EventIdentifierType`-scoped.
  - `GetAllAnswersAsync(eventId, ct)` (`IOrganizerFeedbackUIService.cs:13-15`): returns
    `Task<Result<IReadOnlyList<EventQuestionAnswerDTO>>>`, a flat list rather than a paged envelope, so
    paging is the implementation's problem.
  - `DeleteAnswerAsync(eventId, answerId, ct)` (lines 17-20): returns `Task<Result>`, with the event id
    carried alongside the answer id because the endpoint scopes the delete to its parent, the same
    parent-scoped rule the join services follow.
- **Why it's built this way**: exposing `IReadOnlyList<T>` keeps the Blazor grid simple, and the
  implementation absorbs the transport shape; see
  [OrganizerEventFeedbackService](#organizereventfeedbackservice)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Feedback/OrganizerFeedbackService.cs:15-68`)
  for the paged request it actually issues and the ceiling that comes with it.
- **Where it's used**: implemented by [OrganizerEventFeedbackService](#organizereventfeedbackservice),
  registered scoped at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:42-43` (whose comment
  names BR-53 moderation), and injected into [OrganizerEventFeedback](#organizereventfeedback)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Feedback/OrganizerEventFeedback.razor.cs:19`).

### IOrganizerSessionFeedbackUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Feedback` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Feedback/IOrganizerFeedbackUIService.cs:27` · Level 3 · interface

- **What it is**: the **session** twin of
  [IOrganizerEventFeedbackUIService](#iorganizereventfeedbackuiservice), the same two operations keyed
  on a session instead of an event (`IOrganizerFeedbackUIService.cs:27-37`), with the same BR-53
  all-users note in its doc comment (lines 23-26).
- **Depends on**: [SessionQuestionAnswerDTO](group-17-conference-domain.md#sessionquestionanswerdto),
  the `SessionIdentifierType` and `SessionQuestionAnswerIdentifierType` aliases, and `Result` /
  `Result<T>`.
- **Concept**: see [IOrganizerEventFeedbackUIService](#iorganizereventfeedbackuiservice) for the
  audience-scoped read contract. `[Rubric §9, API & Contract Design]`.

  | Member | File:Line | Differs from the event twin |
  |--------|-----------|-----------------------------|
  | `GetAllAnswersAsync(sessionId, ct)` | `IOrganizerFeedbackUIService.cs:29-31` | scoped by `SessionIdentifierType`; returns `SessionQuestionAnswerDTO` |
  | `DeleteAnswerAsync(sessionId, answerId, ct)` | `IOrganizerFeedbackUIService.cs:33-36` | parent id is the session |

- **Where it's used**: implemented by
  [OrganizerSessionFeedbackService](#organizersessionfeedbackservice)
  (`OrganizerFeedbackService.cs:70-118`), registered scoped at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:44`, and
  injected into [OrganizerSessionFeedback](#organizersessionfeedback)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Feedback/OrganizerSessionFeedback.razor.cs:19`).

### SpeakerFormModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerFormModel.cs:25` · Level 3 · class (abstract)

- **What it is**: the speaker equivalent of [`ActivityFormModel`](#activityformmodel): the eleven editable speaker fields with their rules, shared by the organizer create page and the detail page's inline editor.
- **Depends on**: `System.ComponentModel.DataAnnotations` (`:1`), [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) for every length constant (`:2`), and [`AbsoluteUrlAttribute`](group-15-common-ui-framework.md#absoluteurlattribute) plus [`OptionalEmailAttribute`](group-15-common-ui-framework.md#optionalemailattribute) from `MMCA.Common.UI.Validation` (`:3,62,75,80,85`).
- **Concept introduced, the framework validation attributes alongside the BCL ones.** The shared-model pattern is the one [`ActivityFormModel`](#activityformmodel) already taught; what is new here is the mix of rule sources on one model. `[OptionalEmail]` (`:62`) is the framework's email rule (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Validation/OptionalEmailAttribute.cs:26`): blank values pass, and a non-blank value must match the API's own FluentValidation shape (one `@`, neither first nor last), so the form and the server give the same verdict and a cleared field is not an error. `[MaxLength]` (`:43`, and eight more) quotes a DTO constant, and `[AbsoluteUrl]` (`:75,80,85`) is the framework's own attribute applied to the three social URLs, so "http://..." style input is rejected in the browser with the same mechanism and the same resource-key error style as everything else. `[Rubric §24, Forms, Validation & UX Safety]` and `[Rubric §26, Front-End Security]` (assesses that user-supplied URLs are constrained before they are rendered as links).
  The `Bio` property is the instructive exception (`:52-55`): it carries **no** rule at all, and the doc explains why. The biography is stored unbounded, so the character cap the markup applies is a UI affordance rather than an invariant, and inventing a rule here would make the form stricter than the aggregate. It still lives on the model because both forms bind it. `[Rubric §4, Domain-Driven Design]`: a UI rule is not promoted to an invariant just because it is convenient.
- **Walkthrough**
  - Resource-key constants (`:32,39`): `FirstNameRequiredKey` and `LastNameRequiredKey`, quoted by the model rule and by the field's `RequiredError` affordance alike.
  - Required identity fields (`:42-49`): `FirstName` and `LastName`, each required and capped.
  - Optional profile fields (`:52-72`): `Bio` (unruled), `TagLine`, `Email` (format plus cap), `ProfilePicture`, `TwitterHandle`.
  - Social URLs (`:75-87`): `LinkedInUrl`, `GitHubUrl`, `WebsiteUrl`, each `[AbsoluteUrl]` plus a cap.
- **Why it's built this way**: the same argument as the activity model, with one addition. A speaker record is edited from three different places in this application (the organizer create page, the organizer detail page, and the speaker's own dashboard), so having a single declaration of the rules is what keeps the first two identical; see the caveat on [`SpeakerDashboard`](#speakerdashboard) for the third.
- **Where it's used**: subclassed by [`SpeakerCreateModel`](#speakercreatemodel) and [`SpeakerEditModel`](#speakereditmodel); bound through the shared `SpeakerFormFields` component by [`SpeakerCreate`](#speakercreate) (`SpeakerCreate.razor:24`) and [`SpeakerDetail`](#speakerdetail) (`SpeakerDetail.razor:35`).

---

### OrganizerEventFeedbackService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Feedback` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Feedback/OrganizerFeedbackService.cs:15` · Level 4 · class (sealed)

- **What it is**: an authenticated HTTP service that reads and deletes **event** feedback answers on
  behalf of an organizer, who sees all answers (`OrganizerFeedbackService.cs:15-65`). It implements
  [IOrganizerEventFeedbackUIService](#iorganizereventfeedbackuiservice).
- **Depends on**: [AuthenticatedServiceBase](group-15-common-ui-framework.md#authenticatedservicebase)
  (its base, supplying `CreateAuthenticatedClientAsync()` at
  `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs:73` and the
  shared static Polly `RetryPolicy` at `:41`),
  [ITokenStorageService](group-15-common-ui-framework.md#itokenstorageservice) (the bearer-token
  source), [PagedReadAll](group-15-common-ui-framework.md#pagedreadall) (the read-every-page loop,
  `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/PagedReadAll.cs:18`),
  [HttpResultExecutor](group-15-common-ui-framework.md#httpresultexecutor) and
  [ProblemDetailsResultReader](group-08-auth.md#problemdetailsresultreader) (the railway conversion),
  [PagedCollectionResult<T>](group-01-result-error-handling.md#pagedcollectionresultt) (the paged
  envelope) and [EventQuestionAnswerDTO](group-17-conference-domain.md#eventquestionanswerdto). BCL
  `IHttpClientFactory`, `System.Globalization` (`OrganizerFeedbackService.cs:1-7`).
- **Concept introduced, the authenticated organizer read-service over a token-carrying HttpClient.**
  `[Rubric §18, UI Architecture]` and `[Rubric §11, Security]` assess how UI calls attach auth and
  handle failures. The class derives from
  [AuthenticatedServiceBase](group-15-common-ui-framework.md#authenticatedservicebase) through a primary
  constructor that forwards `IHttpClientFactory` and
  [ITokenStorageService](group-15-common-ui-framework.md#itokenstorageservice) to the base
  (`OrganizerFeedbackService.cs:15-17`); every request goes through `CreateAuthenticatedClientAsync()`
  (`:34,57`), so the JWT is attached centrally rather than per call. The doc comment
  (`OrganizerFeedbackService.cs:11-14`) records the authorization intent: organizers see all answers
  because the server-side specification is null for organizer users, so this client simply requests the
  full answer set and does no filtering of its own. Note the direction of trust: the client is not the
  thing granting the wide view, the server is. The `filters[...]` query grammar it uses (`:32`) is the
  same dynamic-filter contract the Conference REST controllers expose
  ([ADR-034](https://ivanball.github.io/docs/adr/034-generic-entity-query-layer.html)), so the client
  needs no bespoke endpoint for a one-off filter.
- **Walkthrough**
  - `Endpoint` (`OrganizerFeedbackService.cs:19`): the `private const string "eventquestionanswers"`
    resource root.
  - `GetAllAnswersAsync(eventId, ct)` (`:21-45`): hands a per-page delegate to
    [PagedReadAll](group-15-common-ui-framework.md#pagedreadall)`.ReadAllAsync` (`:27`), which calls it
    for pages 1, 2, ... until a page comes back empty or the accumulated count reaches the server's
    reported total, stopping after 40 pages regardless (`PagedReadAll.cs:33,53-88`). The in-code comment
    (`:25-26`) names the reason: a single request would stop silently at the API's page-size clamp and the
    organizer report would aggregate a truncated answer set. Each page builds
    `{Endpoint}/paged?filters[EventId].operator=equals&filters[EventId].value={eventId}&pageNumber={pageNumber}&pageSize={PagedReadAll.PageSize}&sortColumn=Id&sortDirection=asc&includeChildren=false`
    with `string.Create(CultureInfo.InvariantCulture, ...)` (`:31-32`, culture-invariant so the id
    renders stably; `PageSize` is 500 at `PagedReadAll.cs:21`, and the stable `Id` ascending sort keeps
    consecutive pages from skipping or repeating a row); runs the GET inside
    `HttpResultExecutor.ExecuteAsync` (`:28`) with the request itself wrapped in
    `RetryPolicy.ExecuteAsync` (`:35-37`); and reads the response through
    `ProblemDetailsResultReader.ReadAsync<PagedCollectionResult<EventQuestionAnswerDTO>>` (`:38-39`).
    The accumulated list is then `Map`ped to `IReadOnlyList<EventQuestionAnswerDTO>` (`:44`); the first
    failed page short-circuits the loop and its failure comes back unchanged (`PagedReadAll.cs:78-82`).
    The nesting order is the point: the reader turns any *response* into a
    [Result](group-01-result-error-handling.md#result), the executor turns the *absence* of a response
    into one, the retry policy sits inside both, and the paging loop sits outside all three.
  - `DeleteAnswerAsync(eventId, answerId, ct)` (`:47-64`): builds `{Endpoint}/{answerId}?eventId={eventId}`
    (`:52`, the event id is a required query argument, mirroring the parent-scoped delete shape of
    [IRoomUIService](#iroomuiservice)), issues the DELETE through the same executor plus retry pair
    (`:54-60`), and reads the valueless response through `ProblemDetailsResultReader.ReadAsync`
    (`:61`). It returns a bare `Result`: success is "the server accepted the delete", and a domain
    refusal comes back as a typed failure, not an exception. The method is a plain `Task<Result>`
    passthrough, not `async` (`:47`, `:54`): it returns the executor's task directly because nothing runs
    after the await.
- **Why it's built this way**: inheriting the authenticated base means token attachment and the Polly
  retry live in one shared place, and the service owns only the URL shapes and the organizer-sees-all
  read. Delegating the page loop to the shared
  [PagedReadAll](group-15-common-ui-framework.md#pagedreadall) keeps the organizer feedback grid
  simple (it still receives one complete list) without inheriting the silent truncation a single
  oversized request would suffer: per its remarks, the API clamps any requested page size to its own
  maximum (`PagedReadAll.cs:11-17`).
- **Where it's used**: registered explicitly as
  [IOrganizerEventFeedbackUIService](#iorganizereventfeedbackuiservice) under a comment naming BR-53
  moderation
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:42-43`) and injected
  into
  [OrganizerEventFeedback](#organizereventfeedback)
  (`Pages/Feedback/OrganizerEventFeedback.razor.cs:20`). Its structural twin
  [OrganizerSessionFeedbackService](#organizersessionfeedbackservice) shares the same file
  (`OrganizerFeedbackService.cs:70`) and differs only in resource root, filter key and delete scope.
  It is covered by `OrganizerEventFeedbackServiceTests` in the Conference UI test project.
- **Caveats / not-in-source**: the read is bounded by `PagedReadAll`'s runaway guard of 40 pages of
  500 rows, 20,000 answers (`PagedReadAll.cs:21-33`); past that the loop stops. An event with more
  answers than that would still be truncated, and nothing in this class reports it. The server-side
  maximum page size is configured elsewhere (`ApplicationSettings.MaxPageSize`, per the remarks at
  `PagedReadAll.cs:13`), so whether a deployment lowers it below 500 is not determinable from this file.

### OrganizerSessionFeedbackService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Feedback` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Feedback/OrganizerFeedbackService.cs:70` · Level 4 · class (sealed)

- **What it is**: the organizer-side read-and-moderate service for **session** feedback. It fetches every
  answer captured against one session and deletes an individual answer. It is the structural twin of
  [`OrganizerEventFeedbackService`](#organizereventfeedbackservice) in the same file, keyed on `SessionId`
  and the `sessionquestionanswers` resource (`OrganizerFeedbackService.cs:70-120`), and it implements
  [`IOrganizerSessionFeedbackUIService`](#iorganizersessionfeedbackuiservice).
- **Depends on**: [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase)
  as its base (`OrganizerFeedbackService.cs:72`), for `CreateAuthenticatedClientAsync()` and the shared
  static Polly `RetryPolicy`; [`PagedReadAll`](group-15-common-ui-framework.md#pagedreadall) for the
  read-every-page loop; [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor)
  and [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader) for the two halves of
  the Result conversion;
  [`PagedCollectionResult<T>`](group-01-result-error-handling.md#pagedcollectionresultt) as the paged
  envelope; [`SessionQuestionAnswerDTO`](group-17-conference-domain.md#sessionquestionanswerdto) as the
  row shape; [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice) through the
  base; the `SessionIdentifierType` / `SessionQuestionAnswerIdentifierType` aliases; BCL
  `IHttpClientFactory` and `CultureInfo.InvariantCulture`.
- **Concept introduced, the two-half Result conversion in a hand-rolled HTTP service.** This class does
  not extend the CRUD base, so it must do for itself what
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  does for its leaves: turn every possible outcome into a
  [`Result`](group-01-result-error-handling.md#result) instead of an exception. Two collaborators split
  that job, and both are required for the signature to be honest.
  [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader) converts a **response**: it
  reads the API's ProblemDetails body and preserves the server's own
  [`ErrorType`](group-01-result-error-handling.md#errortype), so a refusal from the moderation policy
  arrives as a typed failure the page can render.
  [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor) converts the **absence** of
  one: a refused connection, a DNS failure, a dropped socket, a client-side timeout, each mapped to a
  transport or timeout failure
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/HttpResultExecutor.cs:38,41,127-136`). Caller
  cancellation is deliberately excluded and rethrows (`HttpResultExecutor.cs:69-72`), because a page owns
  its own cancellation (a disposed component, a superseded fetch) and must not have it reported back as
  an error to render. `[Rubric §29, Resilience, Reliability & Business Continuity]` (assesses whether error handling is a
  factored concern rather than per-call-site improvisation; here it is two reusable helpers wrapped
  around each call). `[Rubric §24, Forms/Validation/UX Safety]` (assesses whether the user is shown a
  meaningful, safe message; the reader's typed error is what the feedback page renders instead of a raw
  exception).
- **Sibling family**: the file holds two services with the same shape at different resource roots, which
  is why they share a file.

  | Type | File:Line | Notes (what differs) |
  |------|-----------|----------------------|
  | `OrganizerEventFeedbackService` | `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Feedback/OrganizerFeedbackService.cs:15` | `eventquestionanswers` root (`:19`); filters on `EventId` (`:32`); delete scoped `?eventId=` (`:52`) |
  | `OrganizerSessionFeedbackService` | `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Feedback/OrganizerFeedbackService.cs:70` | `sessionquestionanswers` root (`:74`); filters on `SessionId` (`:87`); delete scoped `?sessionId=` (`:107`) |

- **Walkthrough**
  - `private const string Endpoint = "sessionquestionanswers"` (`OrganizerFeedbackService.cs:74`): the
    resource root, held as a constant rather than passed to a base constructor, because there is no CRUD
    base to pass it to.
  - `GetAllAnswersAsync(sessionId, ct)` (`OrganizerFeedbackService.cs:76-100`) hands a per-page delegate
    to [`PagedReadAll`](group-15-common-ui-framework.md#pagedreadall)`.ReadAllAsync` (`:82`), which
    keeps requesting pages until one is empty or the server's reported total is reached (the comment at
    `:80-81` names the truncation it prevents). Each page builds
    `{Endpoint}/paged?filters[SessionId].operator=equals&filters[SessionId].value={sessionId}&pageNumber={pageNumber}&pageSize={PagedReadAll.PageSize}&sortColumn=Id&sortDirection=asc&includeChildren=false`
    with `string.Create(CultureInfo.InvariantCulture, ...)`, so the id never formats under the user's
    locale (`:86-87`). It runs the call inside
    [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor)`.ExecuteAsync` (`:83`),
    creates the bearer-carrying client (`:89`), issues the GET through the inherited Polly `RetryPolicy`
    (`:90-92`), and reads the response into a `Result<PagedCollectionResult<SessionQuestionAnswerDTO>>`
    (`:93-94`). The loop accumulates each page's items, and the method maps the accumulated list to the
    `IReadOnlyList<SessionQuestionAnswerDTO>` the page wants (`:99`). The filter goes to the server, not
    to memory: the organizer's grid never pulls the whole answer table.
  - `DeleteAnswerAsync(sessionId, answerId, ct)` (`OrganizerFeedbackService.cs:102-119`) builds
    `{Endpoint}/{answerId}?sessionId={sessionId}` (`:107`) and DELETEs it through the same executor,
    client and retry policy (`:109-115`), returning the valueless
    [`Result`](group-01-result-error-handling.md#result) the reader produces (`:116`). The parent
    `sessionId` is not decoration: the API removes a child row by loading the owning aggregate, so a
    delete sent without it addresses nothing. Like its twin it is a plain `Task<Result>` passthrough, not
    `async` (`:102`, `:109`): the executor's task is returned directly.
- **Why it's built this way**: two small parallel classes are cheaper to read than one generic service
  parameterized over "the parent key", and each one's URL shape stays literal and greppable. The class
  extends the authenticated base rather than the CRUD base because moderation is a two-verb surface, not
  an entity surface: there is no add, no update, and no lookup projection.
- **Where it's used**: registered explicitly (it is not an `IEntityService<,>` implementation, so the
  assembly scan does not see it) as
  [`IOrganizerSessionFeedbackUIService`](#iorganizersessionfeedbackuiservice) at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:44`, under the
  comment naming BR-53 moderation
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:42`), and injected
  into
  [`OrganizerSessionFeedback`](#organizersessionfeedback)
  (`Pages/Feedback/OrganizerSessionFeedback.razor.cs:20`).
- **Caveats / not-in-source**: the read is no longer a single capped call, but it is still bounded:
  [`PagedReadAll`](group-15-common-ui-framework.md#pagedreadall) stops after 40 pages of 500 rows
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/PagedReadAll.cs:21-33`), so a session
  with more than 20,000 captured answers would be truncated in the organizer grid, and nothing in this
  class detects that.

### SpeakerUserSearch

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerUserSearch.cs:11` · Level 4 · class (internal static)

- **What it is**: the candidate lookup behind the speaker-to-user link picker on [`SpeakerDetail`](#speakerdetail). Given typed text, it returns up to ten distinct users whose email, first name or last name contains it.
- **Depends on**: the generic [`IEntityService<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype) closed over [`UserListDTO`](group-24-identity-module.md#userlistdto) (`:35`), the standard paged `users` client rather than a bespoke Identity lookup service, and [`Result<T>`](group-01-result-error-handling.md#result) (`:64,73`).
- **Concept introduced, fanning out because the server ANDs.** The remark on `FindAsync` (`:22-30`) states the constraint plainly: the generic paged users endpoint (`GET users/paged`) combines its filter parameters with AND, so one call carrying email, first name and last name would return the empty intersection for any real search term. The method therefore issues three independent calls, each with ONE `contains` filter on `Email`, `FirstName` or `LastName` (`:47-49,64-71`), awaits them together, and unions the answers. `[Rubric §9, API & Contract Design]` (assesses whether a client can express its intent in the contract it is given): this is a client-side workaround for a server contract with no OR, and writing it down beside the code is what keeps the next reader from "simplifying" it back into one broken call.
  The failure policy is the second idea. `ItemsOf` (`:73-74`) turns a failed `Result` into an empty list, so a lookup that fails contributes nothing and the picker offers whatever the other two returned; a cancellation returns an empty list outright (`:59-62`). No snackbar is raised, because an error surfaced inside an autocomplete popover while a user is still typing is noise, not information. `[Rubric §29, Resilience & Business Continuity]` (assesses partial-failure behavior) and `[Rubric §24, Forms, Validation & UX Safety]`.
  Also worth noting is what this file's existence buys: the class doc (`:8-11`, above the type) says it is kept beside the page rather than inside the code-behind so the page holds only its own edit and link state. It has no component base, no injected service of its own, and takes its collaborator as a parameter, which makes it directly unit-testable without a renderer. `[Rubric §14, Testability]`.
- **Walkthrough**
  - `MaxSuggestions = 10` (`:15`, now `internal const` so tests can reach it), applied twice over: as the `pageSize` of each of the three calls (`:68`) and as the final `Take` (`:57`), so neither one lookup nor the union can flood the popover.
  - `FindAsync` (`:35-75`): returns empty for blank input (`:40-43`); starts the three tasks without awaiting each in turn (`:47-49`) via the local `FindByAsync(field)` (`:64-71`, page 1, no sort) and joins them with `Task.WhenAll` (`:51`), so the three round trips overlap; concatenates, then `DistinctBy(u => u.Id)` (`:56`) because a person matching on two fields must appear once.
  - `ItemsOf` (`:73-74`) is a `static` local function, which is the pattern the analyzer baseline pushes toward: no closure over the enclosing method's state.
- **Why it's built this way**: linking a speaker record to a login is a rare organizer action against a large user set, so the search has to be forgiving about which field the organizer remembers while staying one interaction, not three.
- **Where it's used**: called only by [`SpeakerDetail`](#speakerdetail)'s `SearchUsersAsync` (`SpeakerDetail.razor.cs:294-295`), which is bound to the `MudAutocomplete`'s `SearchFunc` (`SpeakerDetail.razor:146-148`).

---

### IActivityUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Activities/IActivityUIService.cs:9` · Level 4 · interface

- **What it is**: the UI-service contract for the `activities` REST resource (the conference's social
  and networking programme). It is an empty marker interface,
  `public interface IActivityUIService : IEntityService<ActivityDTO, ActivityIdentifierType>`
  (`IActivityUIService.cs:9-11`), that adds no members of its own.
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  (the shared CRUD contract, imported from `MMCA.Common.UI.Common.Interfaces` at
  `IActivityUIService.cs:2`) and [ActivityDTO](group-17-conference-domain.md#activitydto) (the
  transported shape, from `MMCA.ADC.Conference.Shared.Activities` at `IActivityUIService.cs:1`).
  `ActivityIdentifierType` is the module id alias.
- **Concept introduced, the per-entity marker UI-service interface.** `[Rubric §18, UI Architecture]`
  assesses whether the front end talks to a typed service abstraction rather than a raw `HttpClient`;
  here every Blazor page injects an *interface*, never the concrete HTTP class. `[Rubric §1, SOLID]`
  assesses interface segregation at the injection point: the marker gives each aggregate its own name to
  depend on even though the shape is entirely inherited. The generic CRUD surface all comes from
  [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype),
  whose seven members (`GetAllAsync`, `GetPagedAsync`, `GetAllForLookupAsync`, `GetByIdAsync`,
  `AddAsync`, `UpdateAsync`, `DeleteAsync`) every one return a
  [Result](group-01-result-error-handling.md#result): the same railway value the server produced, read
  back from its Problem Details response with the original
  [ErrorType](group-01-result-error-handling.md#errortype) intact, so a page branches on an outcome
  instead of catching an exception
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Interfaces/IEntityService.cs:10-16,25-68`).
  There is a second, load-bearing reason for the body-less specialization: registration is done by a
  Scrutor assembly scan, not by hand. `AddUIModule<ConferenceUIModule>()` scans the Conference UI
  assembly for every `IEntityService<,>` implementation and registers it with a scoped lifetime
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:29-31`), so the
  named marker is exactly what a page gets to inject. Every plain-CRUD sibling in this group repeats
  this shape.
- **Walkthrough**: no members. The whole contract is "be an `IEntityService` bound to `ActivityDTO` plus
  `ActivityIdentifierType`, under a name pages can inject". The doc comment
  (`IActivityUIService.cs:6-8`) states plainly that it "uses generic CRUD".
- **Why it's built this way**: a named per-entity interface (rather than injecting the open generic
  directly) keeps the scan's registration unambiguous, and it lets one entity later grow an extra method
  without disturbing the others, which is exactly what [IEventUIService](#ieventuiservice),
  [IRoomUIService](#iroomuiservice) and [ISpeakerUIService](#ispeakeruiservice) did.
- **Where it's used**: implemented by [ActivityService](#activityservice); injected into the organizer
  activity list, detail and create pages (`Pages/Activity/ActivityList.razor.cs:24`,
  `Pages/Activity/ActivityDetail.razor.cs:23`, `Pages/Activity/ActivityCreate.razor.cs:20`) and into the
  anonymous [PublicActivityList](#publicactivitylist)
  (`Pages/Public/PublicActivityList.razor.cs:27`). Note that the *same* contract serves both audiences:
  the client does not scope the data, the server does.

### SpeakerCreateModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerCreateModel.cs:10` · Level 5 · class (sealed)

- **What it is**: the organizer create page's binding target, adding only the mapping onto the [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) it posts.
- **Depends on**: [`SpeakerFormModel`](#speakerformmodel) (`:10`) and [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) (`:1`).
- **Concept introduced**: none new beyond [`SpeakerFormModel`](#speakerformmodel), but one detail is worth contrasting. `ToNew` mints the identity client-side with `Id = Guid.NewGuid()` (`:20`), where [`ActivityCreateModel`](#activitycreatemodel) sends `Id = default` and lets the server assign an int. That is the identifier-alias strategy of [ADR-048](https://ivanball.github.io/docs/adr/048-primitive-identifier-type-aliases.html) showing through: a GUID-keyed aggregate can be named before it is stored, an int-keyed one cannot. `[Rubric §8, Data Architecture]`.
- **Walkthrough**: `ToNew()` (`:17-32`) is the only member. It composes `FullName` from the two entered parts (`:23`), which keeps the denormalized display name in step with the fields the organizer actually typed, and copies the remaining nine optional fields straight across.
- **Why it's built this way**: the create page collects exactly the shared field set and nothing else, so the subclass is a mapping and not a second declaration of the form.
- **Where it's used**: [`SpeakerCreate`](#speakercreate) holds one instance (`SpeakerCreate.razor.cs:37`) and posts `ToNew()` (`SpeakerCreate.razor.cs:46`).

---

### SpeakerEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerEditModel.cs:11` · Level 5 · class (sealed)

- **What it is**: the edit buffer for the inline speaker editor on the organizer detail page: the shared fields plus load-from-record and build-the-update.
- **Depends on**: [`SpeakerFormModel`](#speakerformmodel) (`:11`) and [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) (`:1`).
- **Concept introduced**: the typed edit buffer, as [`ActivityEditModel`](#activityeditmodel) describes it. The speaker variant builds its update as a `with` expression over the loaded record, so it preserves every field it does not edit rather than a hand-picked list.
- **Walkthrough**
  - `LoadFrom(SpeakerDTO)` (`:18-32`): null-guards, then copies the ten editable values off the displayed speaker. The doc frames the value plainly (`:13-16`): opening the editor becomes one call rather than ten assignments on the page.
  - `ToUpdated(SpeakerDTO)` (`:41-58`): returns `speaker with { ... }` (`:45`), overriding only the ten edited values plus the recomposed `FullName` (`:49`). Everything else on the loaded record round-trips untouched, and the doc names what that covers (`:34-38`): the identity, the `RowVersion` concurrency token ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)), the linked user, and fields this form does not show, such as the Top Speaker flag. Linking and unlinking is its own action on the detail page (see [`SpeakerDetail`](#speakerdetail)), so `LinkedUserId` cannot be bound here and cannot be lost. `[Rubric §24, Forms, Validation & UX Safety]`.
- **Why it's built this way**: an edit form that silently drops a field it does not display is the failure this shape removes. A fresh DTO that copies named fields resets any field added later and not listed; the `with` expression inverts the default, so a new field on [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) is preserved unless this model chooses to edit it.
- **Where it's used**: [`SpeakerDetail`](#speakerdetail) holds one instance (`SpeakerDetail.razor.cs:63`), seeds it in `StartEditing` (`SpeakerDetail.razor.cs:202`) and posts `ToUpdated` from `SaveChangesAsync` (`SpeakerDetail.razor.cs:236`).

---

### ActivityService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Activities/ActivityService.cs:10` · Level 5 · class (sealed)

- **What it is**: the concrete HTTP service for the `activities` resource, a body-less class that
  inherits every CRUD method from the shared base and supplies only the endpoint name
  (`ActivityService.cs:10-14`). It implements [`IActivityUIService`](#iactivityuiservice).
- **Depends on**:
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  as its base (from `MMCA.Common.UI.Services`, `ActivityService.cs:2`);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice) (from
  `MMCA.Common.UI.Services.Auth`, `ActivityService.cs:3`);
  [`ActivityDTO`](group-17-conference-domain.md#activitydto); BCL `IHttpClientFactory`.
- **Concept introduced, the four-line concrete UI service (Template Method with a supplied endpoint).**
  The primary constructor forwards `IHttpClientFactory` and
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice) plus the literal
  resource name `"activities"` to
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  closed over [`ActivityDTO`](group-17-conference-domain.md#activitydto) and `ActivityIdentifierType`
  (`ActivityService.cs:10-12`); the class body is empty (`:13-14`). Everything a page calls
  (`GetAllAsync`, `GetPagedAsync`, `GetByIdAsync`, `GetAllForLookupAsync`, `AddAsync`, `UpdateAsync`,
  `DeleteAsync`) lives on the base
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/EntityServiceBase.cs:90,108,154,165,184,210,237`),
  along with the auth, the Polly retry, the read cache, the conditional-write header and the Result
  conversion. Two base behaviors are worth knowing here, because the leaf inherits them for free: a
  create attaches a fresh `Idempotency-Key` held constant across retries
  (`EntityServiceBase.cs:193-198`), and an update sends the DTO's concurrency token as `If-Match`
  (`EntityServiceBase.cs:205`, ADR-035). `[Rubric §2, Design Patterns]` (assesses whether a shared
  algorithm is factored once and specialized by leaves; the base owns the CRUD algorithm and the leaf
  supplies the resource name, a textbook Template Method) and `[Rubric §15, Best Practices & Code Quality]` (assesses
  the cost of one more like-for-like feature; a new plain-CRUD resource costs one tiny class).
- **Walkthrough**: no members. The whole class is the base call carrying the resource root `"activities"`
  and the declaration that it satisfies [`IActivityUIService`](#iactivityuiservice)
  (`ActivityService.cs:11-12`). The doc comment (`:7-9`) says only that it provides standard CRUD.
- **Why it's built this way**: the endpoint name is the only thing that varies for a plain CRUD
  aggregate, so the concrete class carries exactly that and nothing else. `sealed`
  (`ActivityService.cs:10`) closes the leaf: specialization belongs on the interface or in the base, not
  in a subclass of a subclass.
- **Where it's used**: never named in DI by hand. Because it is an `IEntityService<,>` implementation in
  the Conference UI assembly, the assembly scan inside `AddUIModule<ConferenceUIModule>()` registers it
  under its implemented interfaces (`ScanRegistration.ImplementedInterfaces`) with a scoped lifetime
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:31` calling
  `MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs:502-506`), which is what makes
  [`IActivityUIService`](#iactivityuiservice) resolvable in [`ActivityList`](#activitylist)
  (`Pages/Activity/ActivityList.razor.cs:24`), [`ActivityDetail`](#activitydetail)
  (`Pages/Activity/ActivityDetail.razor.cs:23`), [`ActivityCreate`](#activitycreate)
  (`Pages/Activity/ActivityCreate.razor.cs:20`) and [`PublicActivityList`](#publicactivitylist)
  (`Pages/Public/PublicActivityList.razor.cs:27`).

### SpeakerQr

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerQr.razor.cs:24` · Level 6 · class (Blazor code-behind)

- **What it is**: the speaker-facing side of their own QR code. It renders one full-screen code that points at the speaker's PUBLIC profile page, for holding up at the podium or parking on a booth screen (class doc, `SpeakerQr.razor.cs:10-13`).
- **Depends on**: [`IPublicLinkBuilder`](group-15-common-ui-framework.md#ipubliclinkbuilder) (`:26`), [`ISpeakerUIService`](#ispeakeruiservice) (`:27`), [`ClaimNames`](group-24-identity-module.md#claimnames) (`:56`), [`ConferenceRoutePaths`](#conferenceroutepaths)'s `PublicSpeakerDetails(id)` route factory (`:62`, defined at `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/ConferenceRoutePaths.cs:52`). Externals: the cascading `Task<AuthenticationState>` (`:29-30`), MudBlazor's `BreadcrumbItem` and `Icons` (`:32,40`), and the `IStringLocalizer<SpeakerQr>` injected by the template (`SpeakerQr.razor:4`). The code image itself is the shared `QrCodeImage` component from `MMCA.Common.UI`, configured in markup (`SpeakerQr.razor:26-30`).
- **Concept introduced, the payload that needs no fetch and the absolute-URL payload rule.** Two ideas keep this one of the smallest complete pages in the group.
  1. **The payload needs no backend call; only the label does.** The speaker's identity comes from the `speaker_id` JWT claim, read through the shared [`ClaimNames`](group-24-identity-module.md#claimnames)`.SpeakerId` constant (`:56`, defined at `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Authorization/ClaimNames.cs:25`) rather than a string literal, and the payload string is composed locally (`:62`), so the code itself depends on nothing but the cascading auth state. The class doc states the consequence (`:15-17`): the code renders on the SSR prerender pass as readily as on the interactive pass, which avoids the loading-state and double-fetch problem that pages such as [`SpeakerDashboard`](#speakerdashboard) have to solve. The single read is the name beside the code: after the payload is set, `SpeakerService.GetByIdAsync(speakerId, false, CancellationToken.None)` (`:66`) fetches the linked speaker, and a non-blank `FullName` replaces the account name (`:67-70`). The code comment (`:64-65`) gives the reason: the code opens the speaker profile, so the name beside it is that profile's, and the two differ whenever an organizer linked an account to a speaker record. The class doc adds why the read can succeed on a non-public profile: the speaker service's self-read carve-out (`:17-19`). A failed read is not an error path; the account name set earlier (`:54`) simply stays. `[Rubric §23, Front-End Performance & Rendering]` (assesses network work per view): the payload is still the fetch that does not exist, and only the human-readable label costs a call.
  2. **The payload must be an absolute public URL.** `LinkBuilder.BuildAbsolute(...)` (`:62`) is not decoration. A relative path, or the origin the MAUI head's WebView serves from, would encode into a code that resolves for nobody outside that device (class doc, `:20-21`). Building the link through the shared builder is what keeps one page correct on the web head and on the native head at once. `[Rubric §26, Front-End Security]` (assesses that client-composed links point where they claim to) and `[Rubric §22, Responsive & Cross-Browser]` (the same component ships to two very different hosts).
  The name rendered beside the code (`:54,70`, markup at `SpeakerQr.razor:32`) is deliberate too: the in-code comment says a person scanning should be able to see whose profile they are about to open before they open it (`:51-53`). `[Rubric §21, Accessibility]`: the image also carries a localized `AltText` (`SpeakerQr.razor:27`), because a QR code is opaque to a screen reader by construction.
- **Walkthrough**
  - State (`:32-34`): three fields only, the breadcrumb list, the nullable `_payload`, and `_displayName`.
  - `OnInitializedAsync` (`:36-71`): builds the two-crumb trail (`:38-42`), returns early when no auth state is cascaded (`:44-47`), seeds the display name from `state.User.Identity?.Name` (`:54`), then looks for the `ClaimNames.SpeakerId` claim and returns unless it parses as a `Guid` (`:56-60`). Only on that path is `_payload` assigned (`:62`), followed by the profile read that upgrades `_displayName` to the speaker's full name (`:66-70`).
  - The null-payload branch is the page's entire error handling: the markup renders an informational alert instead of a card (`SpeakerQr.razor:11-18`), with an in-markup comment noting that the nav item is claim-gated but a bookmarked or typed URL still lands here without the claim. `[Rubric §24, Forms, Validation & UX Safety]`: an unreachable state gets a sentence, not an empty screen.
  - The code's own rendering parameters are argued in markup (`SpeakerQr.razor:24-25`): `PixelsPerModule="14"` so the code stays readable from a few steps away, and `ErrorCorrection="QrErrorCorrectionLevel.Medium"` so glare on a phone camera does not kill the scan.
- **Why it's built this way**: the public speaker page already carries the same code for whoever is reading it (class doc, `:10-11`); this page exists so the speaker can present that code rather than have to be found first. Deriving everything from the claim means the page cannot show one speaker's code to another.
- **Where it's used**: the `/speaker/qr` route, gated by a bare `[Authorize]` (`SpeakerQr.razor:1-2`), so any signed-in user reaches the page and only the claim decides whether a code appears. It links to the same public route [`PublicSpeakerDetail`](#publicspeakerdetail) serves.

---

### SpeakerCreate

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerCreate.razor.cs:13` · Level 6 · class (Blazor code-behind)

- **What it is**: the speaker-creation form for organizers and content editors (class doc, `SpeakerCreate.razor.cs:9-12`). It binds one [`SpeakerCreateModel`](#speakercreatemodel), validates it, posts one [`SpeakerDTO`](group-17-conference-domain.md#speakerdto), and redirects to the detail page for the record it just made.
- **Depends on**: inherits [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) through the template's `@inherits` (`SpeakerCreate.razor:8`), which supplies `Toast`, `Form`, `IsSaving`, `IsDirty`, `SaveResult`, `MarkDirty()` and `SubmitAsync` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs:21-110`). It injects [`ISpeakerUIService`](#ispeakeruiservice) (`:15`) and uses [`SpeakerCreateModel`](#speakercreatemodel) (`:37`), [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator) (`:33`), [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions) (`:52`), and [`ConferenceRoutePaths`](#conferenceroutepaths) (`:28,50,54`). Externals: `NavigationManager` (`:16`), MudBlazor's `MudForm`, `BreadcrumbItem` and `Icons`, and the `IStringLocalizer<SpeakerCreate>` from the template (`SpeakerCreate.razor:7`). The markup mounts the shared `UnsavedChangesGuard`, `SpeakerFormFields` and `ErrorSummary` components (`SpeakerCreate.razor:12,26,37`).
- **Concept introduced, the model-validated create page.** The create shape itself (validate, post, snackbar, redirect) is taught by the smaller create pages in this group. What this page adds is the bridge between DataAnnotations and MudBlazor; the submit plumbing comes from the shared base class.
  1. **One validation delegate for the whole form.** `OnInitialized` builds `_validate = ModelValidation.For(_model, new DataAnnotationsModelValidator(L))` (`:33`, field at `:41`) and the shared field block hands that single `Func<object, string, IEnumerable<string>>` to every control (`SpeakerCreate.razor:26`). MudBlazor calls it with the model instance and the member path, and the model's own attributes decide the outcome, so no rule is written twice (in-code comment, `:39-40`). The localizer passed into the validator is what turns the resource keys on [`SpeakerFormModel`](#speakerformmodel) into sentences, per [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) (comment, `:32`). `[Rubric §24, Forms, Validation & UX Safety]` and `[Rubric §27, Internationalization]`.
  2. **Validate before you mutate, in the base.** `CreateSpeakerAsync` (`:45-52`) is one expression: it hands `SubmitAsync` the service call `ct => SpeakerService.AddAsync(_model.ToNew(), ct)` (`:46`), the success step (`:47-51`), and `new CreateSubmitOptions { Localizer = L }` (`:52`). The rest is [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase)'s: it ignores a submit with no bound form or one already saving (`CreatePageBase.cs:61-64`), clears `SaveResult`, awaits `Form.ValidateAsync()` and returns with a warning toast on an invalid form before any service call (`CreatePageBase.cs:67-73`), then sets `IsSaving` (`CreatePageBase.cs:82`) and runs the save with the page token (`CreatePageBase.cs:85`). The page binds the form with `@ref="Form"` (`SpeakerCreate.razor:25`). The server validates again; the client pass keeps a round trip off the wire and puts the message beside the field.
  3. **An inline error result alongside the toast.** On failure the base keeps the `Result` in `SaveResult` (`CreatePageBase.cs:94`) and, because `ToastOnFailure` defaults to true (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreateSubmitOptions.cs:20`), calls `result.NotifyOnFailure(Toast, options.Localizer)` (`CreatePageBase.cs:97`) with the page's localizer. The page feeds `SaveResult` to its `ErrorSummary` (`SpeakerCreate.razor:37`), so the message reaches both the snackbar and the inline summary and survives a snackbar timing out while the organizer is still reading the form (in-code comment, `:43-44`).
  4. **A dirty flag that cannot block its own redirect.** Every field change calls the base's `MarkDirty()` (`CreatePageBase.cs:39`, wired at `SpeakerCreate.razor:27`), the guard reads `IsDirty` through an accessor (`SpeakerCreate.razor:12`), and on success the base clears the dirty flag **before** it calls the page's success step (`CreatePageBase.cs:89-90`), so the navigation in that step is never blocked by the guard. `[Rubric §25, Navigation & Information Architecture]`.
  5. **Cancel on disposal, read through a safe token.** The page declares no token source and no `Dispose`: the token comes from `CancellablePageBase`, the base of [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase), whose page-scoped `CancellationTokenSource` is cancelled and then disposed in the `Dispose(bool)` pattern (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CancellablePageBase.cs:16,41-55`). Its `PageToken` (`CancellablePageBase.cs:27`) forwards to the `LifetimeToken()` extension from [`ComponentLifetimeExtensions`](group-15-common-ui-framework.md#componentlifetimeextensions), which returns an already-cancelled token instead of throwing `ObjectDisposedException` once the source is gone, so a save that resumes after the user navigated away stops through the ordinary `OperationCanceledException` path. `SubmitAsync` catches that exception and returns `false` as the expected teardown or InteractiveAuto transition outcome (`CreatePageBase.cs:102-105`, see [ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html)).
- **Walkthrough**
  - `OnInitialized` (`:22-34`): the three-crumb trail (Home, Speakers, Create) with the last crumb disabled (`:25-30`), then the validation delegate (`:33`).
  - `CreateSpeakerAsync` (`:45-52`): delegates to `SubmitAsync`; the page's own success step snackbars `Snackbar.Created` and routes to `ConferenceRoutePaths.SpeakerDetails(created.Id)` (`:49-50`) using the id read back from the response. The base's `finally` always clears `IsSaving` (`CreatePageBase.cs:106-109`), so a failed save leaves an enabled button rather than a stuck spinner (button state at `SpeakerCreate.razor:42-43`).
  - `NavigateToList` (`:54`) is the cancel action, and it goes through the route constants rather than a literal.
- **Why it's built this way**: pushing the rules onto the shared model and the submit pipeline onto the shared base leaves the page holding only what is genuinely page-level: the breadcrumb trail, the service call, the success step, and the navigation.
- **Where it's used**: the `/speakers/create` route, gated by [`HasPagePermissionAttribute`](group-15-common-ui-framework.md#haspagepermissionattribute) with [`ConferencePermissions`](group-17-conference-domain.md#conferencepermissions)`.SpeakersManage` (`SpeakerCreate.razor:1-2`), reached from [`SpeakerList`](#speakerlist)'s create button (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerList.razor.cs:82`) and redirecting to [`SpeakerDetail`](#speakerdetail).

---

### SpeakerCategoryItemsPanel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerCategoryItemsPanel.razor.cs:18` · Level 6 · class (Blazor code-behind)

- **What it is**: the "Additional Info" panel of the organizer speaker detail page. It renders a speaker's category items grouped by category as removable chips, and offers the not-yet-assigned items in an add picker.
- **Depends on**: [`ISpeakerCategoryItemUIService`](#ispeakercategoryitemuiservice) (`:20`), [`IToastService`](group-15-common-ui-framework.md#itoastservice) (`:21`), [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) and [`SpeakerCategoryItemDTO`](group-17-conference-domain.md#speakercategoryitemdto) (`:3,24,49`), [`CategoryItemInfo`](#categoryiteminfo) (`:27,59`), the `LifetimeToken()` extension from [`ComponentLifetimeExtensions`](group-15-common-ui-framework.md#componentlifetimeextensions) (`:40`), and the `CategoryItemIdentifierType`, `ConferenceCategoryIdentifierType` and `SpeakerCategoryItemIdentifierType` aliases.
- **Concept introduced, the container/presentational split with a partial ownership boundary.** The panel is presentational about **data** and self-sufficient about **actions**, and the class doc names the division exactly (`:9-15`).
  - The page owns and reloads the speaker, and owns both lookups; all three arrive as `[Parameter]`s (`:24,27,30`), and the panel never fetches them.
  - The panel calls the child-entity service itself (`:77`, `:98`) and then raises the `Changed` callback (`:33,86,106`), whose handler on the page is `LoadAsync` (`SpeakerDetail.razor:172`). So the mutation is local, but the refresh is the page's, and the page stays the single source of truth for what is on screen. `[Rubric §18, UI Architecture & Component Design]` (assesses decomposition and where responsibility sits) and `[Rubric §19, State Management & Data Flow]`.
  - It owns its own `CancellationTokenSource` (`:35`) and its own `IDisposable` implementation (`:114-136`), because it makes its own calls. A child component that awaits must cancel on its own disposal; inheriting the parent's token would tie its lifetime to the wrong component. Both service calls read the token through a private `LifetimeToken` property (`:40`) rather than `_cts.Token`: the source is cancelled and then disposed, and reading `Token` off a disposed source throws, whereas the `LifetimeToken()` extension (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/ComponentLifetimeExtensions.cs:26`) hands back an already-cancelled token, so a late handler stops through its `OperationCanceledException` path.
  The lookups are passed as `IReadOnlyDictionary` (`:27,30`) rather than lists, so both label helpers are O(1) and both fall back to the raw id when a lookup is missing (`:43-47`), which is the same never-render-blank rule the other detail pages follow. `[Rubric §24, Forms, Validation & UX Safety]`.
- **Walkthrough**
  - `GetCategoryTitle` / `GetCategoryItemName` (`:43-47`): dictionary lookups with an invariant-culture id fallback.
  - `GetCategoryItemsGroupedByCategory` (`:49-57`): returns empty until the lookup arrives, then filters the speaker's items to those the lookup knows and groups them by their category id, which is what produces the per-category chip rows (`SpeakerCategoryItemsPanel.razor:8-20`).
  - `GetAvailableCategoryItems` (`:59-66`): builds a `HashSet` of the already-assigned item ids and offers the complement, so the picker cannot propose a duplicate.
  - `AddCategoryItemAsync` (`:68-92`): no-ops without a selection (`:70-73`), calls `AddAsync(Speaker.Id, id, LifetimeToken)` (`:77`), reports failure through a localized error toast and returns (`:78-82`), otherwise clears the selection, toasts success, and awaits `Changed` (`:84-86`).
  - `RemoveCategoryItemAsync` (`:94-112`): the same shape over `DeleteAsync` with the same `LifetimeToken` (`:98`), bound to each chip's `OnClose` (`SpeakerCategoryItemsPanel.razor:15`).
  - Both handlers swallow `OperationCanceledException` as expected disposal (`:88-91`, `:108-111`).
- **Why it's built this way**: the chip panel was extracted from the detail page so that page holds only its own edit and link state. Keeping the add/remove calls inside the panel while leaving the reload to the parent preserves the pre-split behavior exactly (class doc, `:13-15`) without giving the child a second copy of the speaker.
- **Where it's used**: rendered once by [`SpeakerDetail`](#speakerdetail) (`SpeakerDetail.razor:169-172`), fed `Speaker`, `_lookups?.CategoryItems` and `_lookups?.CategoryTitles`, with `Changed` bound straight to the page's `LoadAsync`. It is not routable and carries no `@page` directive.

---

### SpeakerDetail

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerDetail.razor.cs:23` · Level 6 · class (Blazor code-behind)

- **What it is**: the organizer's speaker console. It loads one speaker with children by route id, inline-edits the profile, shows the answered questions and the speaker's sessions, hosts the category-item panel, links or unlinks a login, and deletes with confirmation.
- **Depends on**: [`ISpeakerUIService`](#ispeakeruiservice), [`ISessionUIService`](#isessionuiservice), [`ISpeakerDetailLookupService`](#ispeakerdetaillookupservice) returning [`SpeakerDetailLookups`](#speakerdetaillookups), and the generic [`IEntityService<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype) closed over [`UserListDTO`](group-24-identity-module.md#userlistdto) as `UserService` (`:27-30`); [`IToastService`](group-15-common-ui-framework.md#itoastservice) (`:32`); [`SpeakerEditModel`](#speakereditmodel) (`:63`), [`CommittedWriteReload`](#committedwritereload) (`:66`), [`SpeakerUserSearch`](#speakerusersearch) (`:294-295`), [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator) (`:54`), [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (`:229`), and [`ConferenceRoutePaths`](#conferenceroutepaths) (`:49`, `:347`). The route `Id` is a typed `[Parameter] SpeakerIdentifierType` (`:34`). It extends [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) (`SpeakerDetail.razor:10`), which supplies `PageToken`, `IsEditing`, `IsDirty`, `MarkDirty`, `BeginEdit`, `EndEdit`, the shared `LoadGuard`, the [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate) `LoadState` with its `BeginLoad` / `CompleteLoad` pair, and the disposal pattern. Externals: MudBlazor's `MudForm`, `MudAutocomplete` and `BreadcrumbItem`, the framework's `DetailLoadStateContent` component the markup renders for every state but `Loaded` (`SpeakerDetail.razor:20-25`), plus the `IStringLocalizer<SpeakerDetail>` from the template.
- **Concept introduced, the load-generation guard and the load state, both carried by the base page.** Every detail page in this group guards against a re-render refetching (`OnParametersSetAsync` compares the typed `Id` against `_loadedId`, `:78-87`). The guard itself lives on [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase): its `LoadGuard` property is a [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard) (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DetailPageBase.cs:34`). `LoadAsync` opens with `var (token, generation) = BeginLoad()` (`:92`), which supersedes the load already in flight through that guard, puts `LoadState` back to `Loading`, and hands back the token to pass into every fetch (`DetailPageBase.cs:48-52`). The speaker fetch's outcome goes through `CompleteLoad(generation, speakerResult)` (`:103`), which changes nothing for a superseded generation and otherwise records `Loaded`, `NotFound` or `Failed` (`DetailPageBase.cs:67-84`); the later awaited steps re-check `LoadGuard.IsCurrent(generation)` before touching page state (`:122`, `:165`). The generation, not the route id, is authoritative because `_loadedId` is stamped synchronously *before* the await, so two rapid route changes would otherwise let a later-completing fetch of the older speaker paint over the newer one. Because the base owns the load state, the page keeps no `IsLoading` flag of its own: the markup reads `LoadState` and renders `DetailLoadStateContent` for a missing or failed speaker, with Retry wired to `LoadAsync` (`SpeakerDetail.razor:20-25`), so a not-found or failed route load raises no toast (comment, `:101-102`). A second guard concerns **stale view state across route ids**: `LoadAsync` empties `_speakerSessions` right after `BeginLoad()` (`:95`), because the list belongs to the previous speaker until this load replaces it, and a failed speaker fetch whose generation is still current sets `Speaker = null` (`:107-110`), because the edit and delete actions are bound to `Speaker` and must not stay live against the previous record under the new id. `[Rubric §19, State Management & Data Flow]` (assesses reconciliation of concurrent updates to view state) and `[Rubric §12, Performance & Scalability]` (the cheap fix is to serialize the loads, which would be slower and still wrong). Keeping the guard and the load state on the base means [`SessionDetail`](#sessiondetail) and the module's other detail pages share the identical mechanism instead of each carrying its own counter and spinner flag.
  Three further mechanisms sit alongside it.
  1. **Server-side filtering instead of client-side filtering.** `LoadSpeakerSessionsAsync` (`:149-177`) sends a `SpeakerId` equals filter (`:151-154`) with `includeChildren: false` (`:162`) and `sortColumn: "StartsAt"` (`:160`), capped at `MaxSpeakerSessions = 100` (`:37`), threading the same load token through as `cancellationToken` (`:163`). The remark records what it replaced (`:141-148`): the page used to pull the entire session catalog with all child collections and filter it in memory on `SessionSpeakers`, purely so it could match. `[Rubric §12, Performance & Scalability]` (assesses whether work happens where the data lives).
  2. **One composite lookup, cached for the page.** The three display lookups arrive in a single `LookupService.GetAllAsync(token)` call (`:121`), and only when `_lookups is null` (`:119-131`), so re-entering `LoadAsync` after a link or unlink does not refetch them. A failed lookup is reported and stops the load (`:127`). `[Rubric §23, Front-End Performance & Rendering]`.
  3. **A committed save whose reload failed.** `SaveChangesAsync` re-reads the speaker after the update succeeds (`:244`), and the comment states the rule (`:243`): the update committed, so the edit ends even when that reload fails. The reload is handed to [`CommittedWriteReload`](#committedwritereload)'s `TryAdopt` (`:245`): on success the page adopts the fresh record, with its new `RowVersion`, and shows `Snackbar.Updated`; on failure the helper marks the page stale and shows the localized `Snackbar.SavedRefreshFailed` warning instead of reporting the save as failed (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Common/CommittedWriteReload.cs:31-42`). `EndEdit()` runs either way (`:251`). The stale mark is consumed by `EnsureCurrentSpeakerAsync` (`:205-215`): before the next edit opens it returns the shown speaker unchanged unless the page is stale, in which case it re-reads it (`:208`, `CommittedWriteReload.cs:55-76`), so the form and the next save carry the row version the server holds rather than one it would refuse as a concurrency conflict. A failed re-read is reported and the editor stays closed. `[Rubric §24, Forms, Validation & UX Safety]` and `[Rubric §29, Resilience & Business Continuity]`.
  Result handling is uniform outside the route load: every failure goes through `NotifyOnFailure(Toast, L)` (`:127,172,239,280`), which is the framework's one-line "report whatever went wrong, localized" path, and link and unlink show their own fixed localized failure messages (`:309`, `:334`).
- **Walkthrough**
  - `OnInitialized` (`:43-55`): breadcrumbs plus the shared validation delegate over `_model` (`:54`).
  - `OnParametersSetAsync` (`:78-87`, a non-async method that returns `LoadAsync()` directly) then `LoadAsync` (`:89-139`): begin the load (`:92`), clear the previous speaker's sessions (`:95`), fetch with children using the typed `Id` as is (`:99`), record the outcome and null `Speaker` on a current failed load (`:103-110`), fetch the lookups once (`:119-131`), then the sessions with the same `Id` (`:133`).
  - Edit cycle: `StartEditingAsync` (`:182-198`) asks `EnsureCurrentSpeakerAsync` for the record to edit (a fresh read only when the page is stale), seeds [`SpeakerEditModel`](#speakereditmodel) from it (`:191`) and calls the base's `BeginEdit()` (`:192`); `CancelEditing` (`:217`) is one call to `EndEdit()`, which clears the dirty flag the unsaved-changes guard reads (`SpeakerDetail.razor:15`). `SaveChangesAsync` (`:219-261`) validates the form (an invalid form shows `ErrorMessages.ValidationError`, `:229`), posts `_model.ToUpdated(Speaker)` (`:236`), then **re-fetches** the speaker (`:244`) through the committed-save handling above, so the page shows the server's version, including the new `RowVersion` for the next edit.
  - `DeleteSpeakerAsync` (`:263-291`): confirms through the shared `DeleteConfirmation` dialog seeded with the speaker's full name (`:270`) and returns unless it answers `true`. `ShowAsync` is a plain `Task<bool>` that is `true` only on confirm and `false` on cancel or dismiss (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Forms/DeleteConfirmation.razor:23-24`), so a dismissed dialog is not a delete.
  - Link and unlink (`:294-345`): `SearchUsersAsync` delegates to [`SpeakerUserSearch`](#speakerusersearch), passing the injected `UserService` (`:294-295`); `OnUserPickedAsync` (`:297-320`) posts `LinkUserAsync` with the picked user's `Id` (`:306`) and reloads (`:314`); `UnlinkUserAsync` (`:322-345`) is the mirror (`:339`). Both reload through `LoadAsync` rather than patching local state, which is exactly why the guard matters: a link followed quickly by an unlink starts two loads.
  - `GetQuestionText` (`:179-180`) resolves an answered question's text from the cached lookups with an id fallback.
- **Why it's built this way**: this page is the widest read surface in the organizer area, so it composes four services rather than growing one. Delegating the chip panel to [`SpeakerCategoryItemsPanel`](#speakercategoryitemspanel), the candidate search to [`SpeakerUserSearch`](#speakerusersearch), the field rules to [`SpeakerFormModel`](#speakerformmodel), the stale-after-save rule to [`CommittedWriteReload`](#committedwritereload), and the edit lifecycle, load guard and load state to [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) is what keeps the code-behind at load, save, delete and link. `[Rubric §15, Best Practices & Code Quality]`.
- **Where it's used**: the `/speakers/{Id:guid}` route, restricted to `RoleNames.Organizer` (`SpeakerDetail.razor:1-2`), reached from [`SpeakerList`](#speakerlist) rows and from [`SpeakerCreate`](#speakercreate)'s success redirect. Session rows link straight to [`SessionDetail`](#sessiondetail) through a `MudLink` built in the markup from `ConferenceRoutePaths.SessionDetails(session.Id)` (`SpeakerDetail.razor:210`); there is no code-behind navigation method for it. It edits the aggregate the [`Speaker`](group-17-conference-domain.md#speaker) entity models.

---

### SpeakerDashboard

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerDashboard.razor.cs:26` · Level 9 · class (Blazor code-behind)

- **What it is**: the signed-in speaker's own console. It shows their profile with an inline editor, the sessions they present at the current or next event, the bookmark count per session, and their per-session feedback on demand (class doc, `:18-25`).
- **Depends on**: [`ISpeakerUIService`](#ispeakeruiservice) (`:28`), [`ISpeakerDashboardUIService`](#ispeakerdashboarduiservice) (`:29`), [`IEventLookupService`](#ieventlookupservice) (`:30`), `AuthenticationStateProvider` (`:31`), [`IToastService`](group-15-common-ui-framework.md#itoastservice) (`:32`), `TimeProvider` (`:33`), [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard) (`:44`), [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate) (`:50`), [`CommittedWriteReload`](#committedwritereload) (`:77`), [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) (`:52`), [`SessionDTO`](group-17-conference-domain.md#sessiondto), [`SessionFeedbackDTO`](group-17-conference-domain.md#sessionfeedbackdto) (`:56-62`), [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector) with [`EventInfo`](#eventinfo) (`:224-238`), the `LifetimeToken()` extension from [`ComponentLifetimeExtensions`](group-15-common-ui-framework.md#componentlifetimeextensions) (`:40`), the framework's `DetailLoadStateContent` component in the markup (`SpeakerDashboard.razor:22-27`), and the `IStringLocalizer<SpeakerDashboard>` from the template.
- **Concept introduced, the claim-scoped self-service page.** Five mechanisms distinguish this from the organizer pages in this unit.
  1. **Identity comes from the token, not the route.** There is no `[Parameter]` id: the speaker is read from the `speaker_id` claim through the shared [`ClaimNames`](group-24-identity-module.md#claimnames)`.SpeakerId` constant (`:119-125`, defined at `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Authorization/ClaimNames.cs:25`), and a missing or unparseable claim sets `_hasSpeakerId = false` with the load state `Loaded` (`:124-125`), which renders one informational alert (`SpeakerDashboard.razor:16-20`). The server enforces the same scope; the claim just decides what this page asks for. `[Rubric §11, Security]` (assesses that a self-service view derives its subject from the authenticated principal, [ADR-004](https://ivanball.github.io/docs/adr/004-authentication-dual-fetch.html)) and `[Rubric §26, Front-End Security]`.
  2. **Skip the loads on the prerender pass.** `OnInitializedAsync` returns `RendererInfo.IsInteractive ? LoadAsync() : Task.CompletedTask` (`:96`), with the comment recording exactly what that saves: the profile, the sessions and the per-session bookmark counts used to run twice per visit, once for SSR prerender and once for the interactive instance (`:93-95`). The prerender pass shows the loading skeleton instead. `[Rubric §23, Front-End Performance & Rendering]` and [ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html).
  3. **One batched count call.** `GetSessionBookmarkCountsAsync(_speakerId, sessionIds, token)` (`:214`) returns every count from one grouped query; the comment records that each count was previously its own cross-service hop, HTTP to Conference to gRPC to Engagement (`:207-209`). The result is best effort: a failure is ignored with no snackbar so the dashboard still renders (`:212-213`), and the counts are applied only when the call succeeded and its load is still current (`:215`). `[Rubric §12, Performance & Scalability]` and `[Rubric §29, Resilience & Business Continuity]`.
  4. **Its own load guard and load state, because it has no route.** The page is not a [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase), so it carries a private `LatestLoadGuard _load` (`:44`), which the comment says supersedes a load still in flight when Retry starts another (`:42-43`), and a `DetailLoadState _loadState` (`:50`) that keeps a missing profile and a profile that could not be fetched as separate body states (`:48-49`). `LoadAsync` (`:103-164`) is both the initial load and the Retry action (doc, `:99-102`): it begins the guard (`:105`), resets the state to `Loading` (`:106`), and returns without touching page state if a newer load has started by the time the authentication state (`:112`, read once per load: the `BL0013` suppression at `:111` records that signing out or switching account navigates away, so the instance never outlives the identity it read) or the profile (`:135`) arrives. A failed profile fetch records `NotFound` or `Failed` (`:142`) and raises no toast; the markup renders `DetailLoadStateContent` for any state but `Loaded`, with Retry wired to `LoadAsync` (`SpeakerDashboard.razor:22-27`). The sessions are a secondary load, `LoadSessionsAsync` (`:170-222`): the profile is already on screen, so a failed session read keeps its `Snackbar.LoadFailed` toast (`:183`, doc `:166-169`), and each of its awaits re-checks the generation (`:176`, `:192`, `:215`). `[Rubric §19, State Management & Data Flow]`.
  5. **Handlers read a safe lifetime token.** The page's `_cts` (`:35`) is cancelled and then disposed (`:388-389`), and reading `Token` off a disposed source throws `ObjectDisposedException`. A private `LifetimeToken` property (`:40`) forwards to the `LifetimeToken()` extension (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/ComponentLifetimeExtensions.cs:26`), which returns an already-cancelled token once the source is cancelled, disposed or null, so a call that resumes after the user navigated away stops through its `OperationCanceledException` path instead of throwing. The user-driven calls pass it: the edit-time re-read (`:247`), the update (`:304`), the post-save reload (`:317`) and feedback (`:354`). The load path passes the guard's token instead (`:134`, `:175`, `:191`, `:214`), and `Dispose` disposes the guard as well (`:387`).
  A smaller mechanism is the **unsaved-changes signal**. A private `IsDirty` property (`:83`) forwards to `HasUnsavedProfileEdits()` (`:271-275`), which is true only while the editor is open and any of the six `_edit*` fields differs from the loaded `Speaker`; `Differs` (`:278-279`) compares ordinally and treats null and empty as equal, so clearing a never-set field is not an edit. The check lives in a method because a property reading `_isEditingProfile` directly trips IDE0032 (comment at `:269-270`). Closing the editor, by save or cancel, clears the flag. `[Rubric §24, Forms, Validation & UX Safety]`.
  The profile editor also follows the **committed-save rule** [`SpeakerDetail`](#speakerdetail) uses. After the update succeeds, `SaveProfileAsync` re-reads the profile (`:317`) and hands the result to [`CommittedWriteReload`](#committedwritereload)'s `TryAdopt` (`:318`): a successful reload is adopted and shows `Snackbar.ProfileUpdated`, a failed one marks the page stale and shows `Snackbar.SavedRefreshFailed`, and the editor closes either way (comment `:316`, `:324`). The next `StartEditingProfileAsync` then opens on a fresh read through `EnsureCurrentAsync` when the page is stale (`:247`, comment `:244-245`), so its fields and the row version the save posts come from what the server holds. `[Rubric §29, Resilience & Business Continuity]`.
  The read scope is worth stating explicitly, because the class doc does (`:22-24`): a speaker is not a privileged reader, so the server returns only publicly visible sessions (accepted-or-unset), which means a submission still under review does not appear here. The empty-state copy names that. `[Rubric §11, Security]`.
  Reads go through [`ISpeakerDashboardUIService`](#ispeakerdashboarduiservice) rather than the shared sessions service on purpose: the comment at `:172-174` records that the dashboard path bypasses the shared sessions output cache, so a just-made speaker assignment shows immediately instead of lagging behind a cached public list.
- **Walkthrough**
  - State (`:44-83`): the load guard and load state, the claim flag and id, the full session list and the event-narrowed one, the current event name, and four collections keyed by session id, `_bookmarkCounts`, `_sessionFeedback`, `_expandedSessions` and `_feedbackLoading`, plus the profile edit fields, the `_writeReload` tracker (`:77`) and the derived `IsDirty` (`:83`).
  - `OnInitializedAsync` (`:85-97`): breadcrumbs, then the interactivity gate. `LoadAsync` (`:103-164`): the guard, the claim read, the profile load, then `LoadSessionsAsync` (`:149`). The outer `catch (Exception)` (`:155-163`) is explained in the justification of its `CA1031` suppression (`:155`): the authentication state provider is the one collaborator that still reports failure by throwing, so it lands here and sets `Failed` (for the current generation only, `:161`), while everything else returns a [`Result`](group-01-result-error-handling.md#result).
  - `LoadSessionsAsync` (`:170-222`): the session load through the dashboard service (`:175`) ordered by `StartsAt` (`:187`), the current-event narrowing (`:191-205`), and the batched counts (`:214-221`).
  - `ResolveCurrentEventAsync` (`:224-238`): takes the load's token, is non-critical by design (comment, `:226`), and returns null on a failed lookup, so the page then shows all of the speaker's sessions rather than none. "Now" is the injected `TimeProvider.GetUtcNow().UtcDateTime` (`:237`), not the static clock.
  - Profile edit (`:240-334`): `StartEditingProfileAsync` copies six fields from the current record into `_edit*` shadow fields (`:253-258`); `CancelEditingProfile` (`:267`) just closes the editor, which also clears `IsDirty`; `SaveProfileAsync` (`:281`) builds the update as `Speaker with { ... }` over the loaded record (`:294-302`), overriding only the six edited fields, so the identity, `RowVersion` and every field the speaker may not edit round-trip unchanged. The comment (`:291-293`) names the case this protects: the Top Speaker flag is preserved, so an organizer who is also the linked speaker does not reset it by saving a bio. It then posts (`:304`). A failed update does not always show the fixed message: the comment (`:307-309`) says a refusal the API stated (an invalid social URL, say) shows the API's own localized message, and only an unexpected fault (a 500, a transport failure, a timeout) falls back to `Snackbar.ProfileUpdateFailed` (`:310-312`), by testing `HasErrorType(ErrorType.Unexpected)` and otherwise `LocalizedErrorMessage(L)` (ADR-027 Decision 9 carve-out). It then re-fetches (`:317`) and leaves edit mode (`:324`). This is the same `with` shape [`SpeakerEditModel`](#speakereditmodel) uses for the organizer editor.
  - `ToggleFeedbackAsync` (`:336-374`): the `HashSet.Add` return value doubles as the toggle (`:338-342`), an already-cached session returns immediately (`:344-347`), and the fetch sets a per-session loading flag with an explicit `StateHasChanged()` (`:349-350`) because the spinner has to appear before the await. A not-found is treated as "no feedback captured yet" and left to the panel's empty state rather than reported (`:359-364`). `[Rubric §23, Front-End Performance & Rendering]`: feedback is fetched per session on first expand, never for the whole list.
- **Why it's built this way**: the dashboard is the one page a speaker sees on conference day, so it favors rendering something useful over rendering everything: a failed count load, a failed event lookup, or missing feedback each degrade to a smaller view rather than an error page, and a failed profile fetch is a retryable page state rather than a dead end.
- **Where it's used**: the `/speaker/dashboard` route with a bare `[Authorize]` (`SpeakerDashboard.razor:1-2`); the claim, not the role, decides what it can show. It reads the same aggregate [`SpeakerDetail`](#speakerdetail) edits.
- **Caveats / not-in-source**: the profile editor here does **not** use [`SpeakerFormModel`](#speakerformmodel). It binds six loose `_edit*` fields (`:67-72`) and its caps come from `SpeakerDTO` constants applied as MudBlazor `MaxLength` / `Counter` affordances in markup (`SpeakerDashboard.razor:44-57`), so it has no DataAnnotations pass and its `MudForm` (`:73`) is never validated in the code-behind. The organizer create and edit forms share their rules; this third editing surface does not.

---

### SpeakerList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerList.razor.cs:18` · Level 10 · class (Blazor code-behind)

- **What it is**: the organizer and content-editor browse page for speakers (class doc, `:12-17`): server-side paging with a full-name search and avatars, an event filter, a mobile card layout, and delete-with-confirmation.
- **Depends on**: extends [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) closed over [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) (`:18`), and injects [`ISpeakerUIService`](#ispeakeruiservice) (`:23`). The markup is one [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem) held in `_shell` (`:26`, `SpeakerList.razor:10-17`), which owns the grid, the [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem) card list and the delete dialog; the page exposes the first two to the base through `GridRef` and `MobileListRef` (`:27-28`). It also uses [`ListPageActions`](group-15-common-ui-framework.md#listpageactions) (`:73`), [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) (`:79`), [`ConferenceRoutePaths`](#conferenceroutepaths) (`:82-83`), and [`Result<T>`](group-01-result-error-handling.md#result) (`:51`, `:66`).
- **Concept introduced, the virtual filter key.** Structurally this is [`ActivityList`](#activitylist): the same overrides over the same base and the same delegation of delete to [`ListPageActions`](group-15-common-ui-framework.md#listpageactions). Neither fetch waits for the event load itself any more: both go through base helpers that await the base's `OnBeforeFetchAsync`, which [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) overrides to `WaitForEventsAsync()` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Common/EventFilteredListPageBase.cs:213`), so `ApplyFilters` always reads a resolved event (comment, `:49-50`). One thing genuinely differs from activities, and it is the interesting part.
  `ApplyEventFilter` (`:62`) adds `filters["EventId"]` exactly as it does for activities, but a `Speaker` has **no** `EventId` column: a speaker relates to an event through the EventSpeaker and SessionSpeaker joins. So `EventId` here is a *virtual* filter key. The paged speakers endpoint intercepts it, removes it from the filter dictionary before the generic filter pipeline ever sees it, and resolves the scope through those joins instead (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Speakers/SpeakersController.cs:129-131,159-166`). The client-side contract is therefore identical for both entities while the server-side resolution is not. `[Rubric §9, API & Contract Design]` (assesses whether a query contract can express a client's intent without leaking the storage shape) and `[Rubric §8, Data Architecture]`: the join stays server-side, where the indexes are, instead of becoming a two-step client fetch.
  The class doc records this in one sentence at the top of the page (`:13-16`), which matters: a reader who assumes `EventId` is a column would look for it on the DTO and find nothing.
- **Walkthrough**
  - `SavePageFilters` / `RestorePageFilters` (`:32-36`): persist and restore the search term only.
  - `ReloadActiveLayoutAsync` (`:38-39`) and `ReloadForEventFilterAsync` (`:41`): one reload path for both layouts, through the base's `ReloadActiveLayoutAsync(_shell?.MobileList)`, which saves the filters and resets the card list on a phone and otherwise reloads the grid (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs:1879-1888`). `OnSearchChanged` (`:43-47`) stores the term and reloads.
  - `FetchSpeakersAsync` (`:51-53`): the one fetch both layouts use, a thin call to `SpeakerService.GetPagedAsync`. `LoadServerData` (`:55-56`) passes it to the base's `LoadServerDataAsync` with `ApplyFilters` (`:58-63`): the search term as a `contains` filter on `FullName` (`:61`), the denormalized display name, then the event filter.
  - `FetchMobilePage` (`:66-67`): built by the base's `MobilePageFetcher(FetchSpeakersAsync, ApplyFilters, "FullName")`, which applies the same filters, awaits `OnBeforeFetchAsync`, and sorts by `FullName` ascending (the default direction, `DataGridListPageBase.cs:1101-1133`), because a speaker roster reads alphabetically where a programme reads chronologically (compare [`ActivityList`](#activitylist)).
  - `DeleteSpeakerAsync` (`:72-80`): confirm through the shell's `DeleteDialog` (`:74`), delete, toast, reload, all through the shared helper, seeded with the speaker's full name.
  - The inline error state's Retry needs no page method: the shell receives `LoadFailed` (`SpeakerList.razor:16`) and, with no `OnRetry` delegate bound, its retry reloads the grid's server data (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Lists/ListPageShell.razor.cs:143-144,171-175`). `NavigateToCreate` / `NavigateToDetails` (`:82-83`) use the route constants.
- **Why it's built this way**: the organizer wants "the speakers at this conference", not "the speakers whose row carries this id". Expressing that as an ordinary filter key keeps the page identical to every other event-filtered list, and the one place that knows it is not an ordinary column is the endpoint that can resolve it cheaply.
- **Where it's used**: the `/speakers` route, gated by [`HasPagePermissionAttribute`](group-15-common-ui-framework.md#haspagepermissionattribute) with [`ConferencePermissions`](group-17-conference-domain.md#conferencepermissions)`.SpeakersManage` (`SpeakerList.razor:1-2`), linking on to [`SpeakerCreate`](#speakercreate) and [`SpeakerDetail`](#speakerdetail). Its public counterpart is `PublicSpeakerList`, which applies the same virtual key with a locked scope.

### IPartnerUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Partners/IPartnerUIService.cs:9` · Level 4 · interface

- **What it is**: the UI-service contract for the `partners` REST resource (a conference's sponsoring
  and exhibiting organizations). It is an empty marker interface,
  `public interface IPartnerUIService : IEntityService<PartnerDTO, PartnerIdentifierType>`
  (`IPartnerUIService.cs:9-11`), that adds no members of its own.
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  (the shared CRUD contract) and `PartnerDTO` (the transported shape, from
  `MMCA.ADC.Conference.Shared.Partners`). `PartnerIdentifierType` is the module id alias.
- **Concept**: the same per-entity marker UI-service interface as
  [IActivityUIService](#iactivityuiservice); see that section for the rubric analysis of interface
  segregation and the Scrutor assembly-scan registration
  `[Rubric §18, UI Architecture]`, `[Rubric §1, SOLID]`.
- **Walkthrough**: no members. The whole contract is "be an `IEntityService` bound to `PartnerDTO` plus
  `PartnerIdentifierType`, under a name pages can inject."
- **Why it's built this way**: a named per-entity interface, rather than injecting the open generic
  directly, keeps the assembly scan's registration unambiguous and gives Partners its own name to depend
  on even though every member is inherited.
- **Where it's used**: implemented by [PartnerService](#partnerservice); injected into
  [PartnerCreate](#partnercreate) (`Pages/Partners/PartnerCreate.razor.cs:20`),
  [PartnerDetail](#partnerdetail) (`Pages/Partners/PartnerDetail.razor.cs:23`), and
  [PartnerList](#partnerlist) (`Pages/Partners/PartnerList.razor.cs:24`). Cited by
  [ADR-094](https://ivanball.github.io/docs/adr/094-client-entity-data-access.html) as an example of the
  generic client-side entity data-access pattern.

### IQuestionUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Questions/IQuestionUIService.cs:9` · Level 4 · interface

- **What it is**: the UI-service contract for the `questions` resource, an empty marker over
  [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  bound to [QuestionDTO](group-17-conference-domain.md#questiondto) (`IQuestionUIService.cs:9-11`).
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  and [QuestionDTO](group-17-conference-domain.md#questiondto).
- **Concept**: the same marker shape as [IActivityUIService](#iactivityuiservice).
  `[Rubric §18, UI Architecture]`.
- **Walkthrough**: no members (doc comment `IQuestionUIService.cs:6-8`).
- **Where it's used**: implemented by [QuestionService](#questionservice); injected into the question
  list, detail and create pages (`Pages/Question/QuestionList.razor.cs:16`,
  `Pages/Question/QuestionDetail.razor.cs:18`, `Pages/Question/QuestionCreate.razor.cs:13`), into both
  organizer feedback pages, which need the question text to label the answers
  (`Pages/Feedback/OrganizerEventFeedback.razor.cs:19`,
  `Pages/Feedback/OrganizerSessionFeedback.razor.cs:19`), taken as an argument by the shared
  [FeedbackQuestionLoader](#feedbackquestionloader) (`Pages/Feedback/FeedbackQuestionLoader.cs:36`), and
  composed as the third load inside [SpeakerDetailLookupService](#speakerdetaillookupservice)
  (`Services/SpeakerDetailLookupService.cs:14,32`).

### IRoomUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Rooms/IRoomUIService.cs:10` · Level 4 · interface

- **What it is**: the UI-service contract for the `rooms` resource. It extends the generic CRUD surface
  with a specialized delete that also carries the owning event id, plus a read and a rotate for the
  room's organizer-only check-in code (`IRoomUIService.cs:10-20`).
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  bound to [RoomDTO](group-17-conference-domain.md#roomdto) and
  [RoomCheckInCodeDTO](group-17-conference-domain.md#roomcheckincodedto), both from the
  `MMCA.ADC.Conference.Shared.Rooms` namespace (`IRoomUIService.cs:1`),
  [Result](group-01-result-error-handling.md#result) (`IRoomUIService.cs:2`), and the
  `RoomIdentifierType` / `EventIdentifierType` aliases.
- **Concept**: `[Rubric §9, API & Contract Design]` assesses whether client contracts carry the
  parameters the server actually requires. A room is scoped to an event, so its delete needs the
  `EventIdentifierType` the WebAPI endpoint expects; the generic `DeleteAsync(id)` would omit it. The
  doc comment (`IRoomUIService.cs:12`) states the added overload "passes the required event ID to the
  API". This is the UI-side counterpart of the parent-scoped delete the join services and the organizer
  feedback services use. The same rule shapes the check-in-code pair: the read takes only the room id,
  while the rotate (a write) also takes the event id (`IRoomUIService.cs:16,19`).
- **Walkthrough**: three added members.
  - `DeleteAsync(RoomIdentifierType roomId, EventIdentifierType eventId, CancellationToken)`
    (`IRoomUIService.cs:13`), returning `Task<Result>`. It supplements, rather than replaces, the
    inherited single-argument delete: both overloads are visible on the interface, so an accidental
    call to the id-only one still compiles, and the server is what rejects it.
  - `GetCheckInCodeAsync(roomId, ct)` (`IRoomUIService.cs:16`), returning
    `Task<Result<RoomCheckInCodeDTO>>`; its doc comment (`:15`) says it is organizer only and that the
    code is null when none has been issued yet.
  - `RotateCheckInCodeAsync(roomId, eventId, ct)` (`IRoomUIService.cs:19`), returning
    `Task<Result<RoomCheckInCodeDTO>>`; its doc comment (`:18`) says it issues a new code and that the
    previously printed QR stops working.
  The pair maps onto the GET and POST `{id}/check-in-code` endpoints of
  [RoomCheckInCodesController](group-20-conference-api-grpc.md#roomcheckincodescontroller)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/RoomCheckInCodesController.cs:37,61`).
- **Where it's used**: implemented by [RoomService](#roomservice); injected into
  [RoomList](#roomlist) (`Pages/Rooms/RoomList.razor.cs:17`), [RoomDetail](#roomdetail)
  (`Pages/Rooms/RoomDetail.razor.cs:20`, which reads the check-in code at `:130` and rotates it at
  `:282`), [RoomCreate](#roomcreate) (`Pages/Rooms/RoomCreate.razor.cs:12`)
  and into the session pages that render the room a session is scheduled in
  ([SessionCreate](#sessioncreate) `Pages/Sessions/SessionCreate.razor.cs:22`,
  [SessionDetail](#sessiondetail) `Pages/Sessions/SessionDetail.razor.cs:38`,
  [PublicSessionDetail](#publicsessiondetail) `Pages/Public/Sessions/PublicSessionDetail.razor.cs:29`),
  plus the shared [SessionLookups](#sessionlookups) helper (`Pages/Sessions/SessionLookups.cs:35`).

### ISessionSelectionUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Sessions/Selection/ISessionSelectionUIService.cs:9` · Level 4 · interface

- **What it is**: the UI-service contract for the organizer's session-selection decision-support
  dashboard: read the dashboard, and start a scoring pass over one event's sessions
  (`ISessionSelectionUIService.cs:9-24`). It is a bespoke (non-CRUD) interface: it does **not** extend
  [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype),
  because decision support is a pair of computed operations, not an entity surface.
- **Depends on**: [SessionSelectionDashboardDTO](group-17-conference-domain.md#sessionselectiondashboarddto)
  (the dashboard payload) and
  [ScoreEventSessionsResultDTO](group-17-conference-domain.md#scoreeventsessionsresultdto) (the scoring
  outcome), both from `MMCA.ADC.Conference.Shared.Sessions.DecisionSupport`
  (`ISessionSelectionUIService.cs:1`); [Result](group-01-result-error-handling.md#result)
  (`ISessionSelectionUIService.cs:2`); the `EventIdentifierType` alias.
- **Concept introduced, the accepted-for-background-processing outcome expressed in one contract.**
  `[Rubric §18, UI Architecture]` assesses whether pages depend on narrow typed contracts instead of raw
  HTTP; the page sees two methods and never a URL. `[Rubric §9, API & Contract Design]` assesses
  interface segregation on the client side; decision support lives on its own contract rather than
  swelling [ISessionUIService](#isessionuiservice). The distinctive part is the documented semantics of
  `ScoreSessionsAsync` (`ISessionSelectionUIService.cs:15-20`): the endpoint only schedules the scoring
  pass and answers HTTP 202, which comes back as a **success carrying the `SessionsScored == -1`
  sentinel**. A duplicate trigger is deduplicated server-side rather than refused, so there is no
  "already running" failure to handle; the failure path is a 404 for an unknown event or for the
  scoring feature switched off. The distinction is written on the contract rather than left in the
  implementation, and it matches the controller, which checks the event before scheduling so an
  unknown id is not told 202 for work that would be refused
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionSelectionController.cs:121-130,146,161`).
  `[Rubric §6, CQRS & Event-Driven]` assesses read/write separation: `GetDashboardAsync` is a pure
  query and `ScoreSessionsAsync` is a command with an asynchronous completion.
- **Walkthrough**: two members, both scoped by `EventIdentifierType`.
  - `GetDashboardAsync(eventId, ct)` (`ISessionSelectionUIService.cs:11-13`): returns
    `Task<Result<SessionSelectionDashboardDTO>>`.
  - `ScoreSessionsAsync(eventId, ct)` (`ISessionSelectionUIService.cs:21-23`): returns
    `Task<Result<ScoreEventSessionsResultDTO>>` with the 202/404 semantics above.
  The two map one to one onto two of the endpoints on
  [SessionSelectionController](group-20-conference-api-grpc.md#sessionselectioncontroller): the
  `GET dashboard/{eventId}` read
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionSelectionController.cs:48`)
  and the `POST score/{eventId}` command (`SessionSelectionController.cs:134`). The controller exposes
  three further analytical GETs (category distribution, speaker overlap, content similarity, `:62,76,90`)
  that this UI contract deliberately does not surface.
- **Why it's built this way**: keeping the analytical surface on its own interface matches its
  lifecycle, an organizer-only screen backed by dedicated controller endpoints, and lets the
  implementation extend
  [AuthenticatedServiceBase](group-15-common-ui-framework.md#authenticatedservicebase) rather than the
  CRUD base. Modelling the 202 as a success value rather than a separate method means the page needs no
  second endpoint and no polling contract on the service: polling is a rendering decision, and it lives
  beside the page.
- **Where it's used**: implemented by [SessionSelectionService](#sessionselectionservice), registered
  explicitly (`DependencyInjection.cs:47`, explicit because it is not an `IEntityService<,>` and the
  assembly scan would not find it), injected into
  [SessionSelectionDashboard](#sessionselectiondashboard)
  (`Pages/Sessions/Selection/SessionSelectionDashboard.razor.cs:18`) and taken as a constructor
  argument by [ScorePollSession](#scorepollsession) (`Pages/Sessions/Selection/ScorePollSession.cs:36`),
  the fire-and-forget polling session whose own doc comment explains that it stays beside the page
  rather than moving onto this contract because every step it takes is a rendering decision
  (`ScorePollSession.cs:30`).

### ISessionUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Sessions/ISessionUIService.cs:9` · Level 4 · interface

- **What it is**: the UI-service contract for the `sessions` resource, an empty marker over
  [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  bound to [SessionDTO](group-17-conference-domain.md#sessiondto) (`ISessionUIService.cs:9-11`).
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  and [SessionDTO](group-17-conference-domain.md#sessiondto).
- **Concept**: the same marker shape as [IActivityUIService](#iactivityuiservice).
  `[Rubric §18, UI Architecture]`. Worth pausing on what this contract does *not* carry: the
  personalized speaker-facing session reads live on a separate contract,
  [ISpeakerDashboardUIService](#ispeakerdashboarduiservice), because they must bypass the shared output
  cache. Keeping them apart is what lets this contract stay cache-friendly.
- **Walkthrough**: no members (doc comment `ISessionUIService.cs:6-8`).
- **Where it's used**: implemented by [SessionService](#sessionservice); injected into the session list,
  detail and create pages (`Pages/Session/SessionList.razor.cs:24`,
  `Pages/Session/SessionDetail.razor.cs:23`, `Pages/Session/SessionCreate.razor.cs:19`), the public
  session and speaker pages ([PublicSessionDetail](#publicsessiondetail) `:24`,
  [PublicSpeakerDetail](#publicspeakerdetail) `:23`), the organizer session-feedback page
  (`Pages/Feedback/OrganizerSessionFeedback.razor.cs:20`) and [SpeakerDetail](#speakerdetail)
  (`Pages/Speaker/SpeakerDetail.razor.cs:28`).

### ISponsorUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Sponsors/ISponsorUIService.cs:9` · Level 4 · interface

- **What it is**: the UI-service contract for the `sponsors` REST resource, an empty marker over
  [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  bound to [SponsorDTO](group-17-conference-domain.md#sponsordto) and `SponsorIdentifierType`
  (`ISponsorUIService.cs:9-11`).
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  and [SponsorDTO](group-17-conference-domain.md#sponsordto) (from `MMCA.ADC.Conference.Shared.Sponsors`,
  `ISponsorUIService.cs:1`).
- **Concept**: the marker shape taught under [IActivityUIService](#iactivityuiservice); the doc comment
  (`ISponsorUIService.cs:6-8`) repeats the "uses generic CRUD" formula verbatim.
  `[Rubric §15, Best Practices & Code Quality]` is the point worth pausing on: the whole sponsor admin surface plus a
  public sponsor page costs exactly one empty interface and one tiny class
  ([SponsorService](#sponsorservice)), because the CRUD algorithm, the auth, the retry and the
  result translation are all inherited. `[Rubric §18, UI Architecture]`.
- **Walkthrough**: no members.
- **Why it's built this way**: sponsor management is plain CRUD from the client's point of view, so the
  contract adds nothing; the named marker exists so the assembly scan inside
  `AddUIModule<ConferenceUIModule>()` can bind a concrete implementation to a name the pages inject
  (`DependencyInjection.cs:31`).
- **Where it's used**: implemented by [SponsorService](#sponsorservice); injected into
  [SponsorList](#sponsorlist) (`Pages/Sponsor/SponsorList.razor.cs:23`),
  [SponsorDetail](#sponsordetail) (`Pages/Sponsor/SponsorDetail.razor.cs:22`),
  [SponsorCreate](#sponsorcreate) (`Pages/Sponsor/SponsorCreate.razor.cs:19`) and the anonymous
  [PublicSponsorList](#publicsponsorlist) (`Pages/Public/PublicSponsorList.razor.cs:26`).

### PartnerService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Partners/PartnerService.cs:10` · Level 5 · class (sealed)

- **What it is**: the concrete HTTP service for the `partners` resource, a body-less class that inherits
  every CRUD method from the shared base and supplies only the endpoint name (`PartnerService.cs:10-14`).
  It implements [IPartnerUIService](#ipartneruiservice).
- **Depends on**:
  [EntityServiceBase<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  as its base, [ITokenStorageService](group-15-common-ui-framework.md#itokenstorageservice), `PartnerDTO`,
  and BCL `IHttpClientFactory`.
- **Concept**: the same four-line concrete UI service as [ActivityService](#activityservice): a primary
  constructor forwards `IHttpClientFactory` and
  [ITokenStorageService](group-15-common-ui-framework.md#itokenstorageservice) plus the literal resource
  name `"partners"` to
  [EntityServiceBase<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  closed over `PartnerDTO` and `PartnerIdentifierType` (`PartnerService.cs:10-14`); the class body is
  empty. See [ActivityService](#activityservice) for the Template Method rubric analysis and the two
  base behaviors (the constant `Idempotency-Key` on create, the `If-Match` concurrency header on update)
  it inherits for free. `[Rubric §2, Design Patterns]`, `[Rubric §15, Best Practices and Code Quality]`.
- **Walkthrough**: no members. The whole class is the base call carrying the resource root `"partners"`
  and the declaration that it satisfies [IPartnerUIService](#ipartneruiservice)
  (`PartnerService.cs:11-13`).
- **Why it's built this way**: the endpoint name is the only thing that varies for a plain CRUD
  aggregate, so the concrete class carries exactly that and nothing else. `sealed` (`PartnerService.cs:10`)
  closes the leaf.
- **Where it's used**: never named in DI by hand. Because it is an `IEntityService<,>` implementation in
  the Conference UI assembly, the same Scrutor scan inside `AddUIModule<ConferenceUIModule>()`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:29-31`) registers it
  `AsImplementedInterfaces()` with a scoped lifetime, which
  is what makes [IPartnerUIService](#ipartneruiservice) resolvable in [PartnerCreate](#partnercreate)
  (`Pages/Partners/PartnerCreate.razor.cs:20`), [PartnerDetail](#partnerdetail)
  (`Pages/Partners/PartnerDetail.razor.cs:23`), and [PartnerList](#partnerlist)
  (`Pages/Partners/PartnerList.razor.cs:24`).

### QuestionService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Questions/QuestionService.cs:10` · Level 5 · class (sealed)

- **What it is**: a body-less concrete CRUD service for the `questions` WebAPI resource. It extends
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  over [`QuestionDTO`](group-17-conference-domain.md#questiondto) and `QuestionIdentifierType`, passes the
  resource name to the base constructor, and implements the equally empty
  [`IQuestionUIService`](#iquestionuiservice), inheriting the entire CRUD implementation with no added
  code (`QuestionService.cs:10-14`).
- **Depends on**:
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`QuestionDTO`](group-17-conference-domain.md#questiondto);
  [`IQuestionUIService`](#iquestionuiservice); BCL `IHttpClientFactory`.
- **Concept**: the thin-leaf CRUD service taught at [`ActivityService`](#activityservice), over a
  different resource. `[Rubric §2, Design Patterns]`, `[Rubric §15, Best Practices & Code Quality]`.
- **Walkthrough**: a primary-constructor class whose base call is the only content
  (`QuestionService.cs:10-12`): `EntityServiceBase<QuestionDTO, QuestionIdentifierType>("questions",
  httpClientFactory, tokenStorageService)`, with an empty body (`:13-14`).
- **Why it's built this way**: questions need nothing beyond CRUD in the UI, so an empty subclass is the
  smallest concrete type that still gives DI a binding for
  [`IQuestionUIService`](#iquestionuiservice) and keeps the resource name in exactly one place.
- **Where it's used**: picked up automatically by the Scrutor scan inside
  `AddUIModule<ConferenceUIModule>()`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:31`), so no explicit
  `AddScoped` line exists for it. Injected as [`IQuestionUIService`](#iquestionuiservice) into
  [`QuestionList`](#questionlist) (`Pages/Question/QuestionList.razor.cs:16`),
  [`QuestionDetail`](#questiondetail) (`Pages/Question/QuestionDetail.razor.cs:18`),
  [`QuestionCreate`](#questioncreate) (`Pages/Question/QuestionCreate.razor.cs:13`),
  [`OrganizerEventFeedback`](#organizereventfeedback)
  (`Pages/Feedback/OrganizerEventFeedback.razor.cs:19`) and
  [`OrganizerSessionFeedback`](#organizersessionfeedback)
  (`Pages/Feedback/OrganizerSessionFeedback.razor.cs:19`), where the question text labels each captured
  answer.

### RoomService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Rooms/RoomService.cs:13` · Level 5 · class (sealed)

- **What it is**: the concrete Room CRUD service. It extends
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  over `"rooms"` but **overrides `AddAsync`** to reshape the create payload, adds the parent-scoped
  `DeleteAsync(roomId, eventId)` declared by [`IRoomUIService`](#iroomuiservice), and implements that
  contract's check-in-code read and rotate (`RoomService.cs:13-64`).
- **Depends on**:
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype),
  its `Endpoint` property (`EntityServiceBase.cs:42`), `SendGetAsync` (`EntityServiceBase.cs:248`) and
  both `SendRequestAsync` overloads (`AuthenticatedServiceBase.cs:171,201`);
  `NewIdempotencyKey()` inherited from
  [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase)
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs:65`);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`RoomDTO`](group-17-conference-domain.md#roomdto) and
  [`RoomCheckInCodeDTO`](group-17-conference-domain.md#roomcheckincodedto) (`RoomService.cs:2`);
  [`IRoomUIService`](#iroomuiservice); [`Result`](group-01-result-error-handling.md#result); the
  `RoomIdentifierType` / `EventIdentifierType` aliases; BCL `CultureInfo.InvariantCulture`
  (`RoomService.cs:1`).
- **Concept**: cross-reference the thin-leaf CRUD pattern at [`ActivityService`](#activityservice) for
  the inherited half. Three things make `RoomService` more than a four-liner.
  1. It **overrides** the base's `virtual AddAsync` (`EntityServiceBase.cs:168`) because the create
     endpoint's contract record `AddRoomRequest` binds a nullable `RoomIdentifierType? RoomId` property,
     not the DTO's `Id`
     (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/RoomsController.cs:31,37`,
     bound at `:218` and read at `:224`). The override therefore posts an anonymous body that remaps the
     DTO id into `RoomId` alongside the remaining room fields (`RoomService.cs:27-39`), sending a default
     id as `null` so the handler allocates one instead of treating an explicit `0` as a client-chosen id
     (`RoomService.cs:29-31`), while still routing through the base `SendRequestAsync` so it keeps the
     Polly retry and the Result conversion. Like the base `AddAsync` (`EntityServiceBase.cs:177-180`), it
     passes `idempotencyKey: NewIdempotencyKey()` (`RoomService.cs:42`); the comment at
     `RoomService.cs:21-23` gives the reason: the endpoint is `[Idempotent]` (`RoomsController.cs:215`)
     and the server allocates the id, so without a key a create is never retried after a lost response
     and a manual retry lands a second room. The override is a plain `Task`-returning method that returns
     the base call's task directly rather than an `async` method that awaits it (`RoomService.cs:17,24`).
     `[Rubric §9, API & Contract Design]` (assesses whether the client honors the server's request
     contract rather than assuming DTO/request symmetry).
  2. It adds a parent-scoped delete, because a room is addressed under its event.
  3. It reaches the room's check-in-code sub-resource, served by
     [`RoomCheckInCodesController`](group-20-conference-api-grpc.md#roomcheckincodescontroller)
     (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/RoomCheckInCodesController.cs:37,61`).
     The rotate endpoint is also `[Idempotent]` (`RoomCheckInCodesController.cs:62`), so the rotate
     call carries a fresh key as well.
- **Walkthrough**
  - `AddAsync(dto, ct)` override (`RoomService.cs:17-43`): guards a null DTO (`:19`), then returns
    `SendRequestAsync<RoomDTO>` posting the anonymous object
    `{ RoomId = dto.Id == default ? (RoomIdentifierType?)null : dto.Id, dto.EventId, dto.Name, dto.Sort, dto.Capacity, dto.Floor, dto.Location, dto.AccessibilityInfo }`
    to `Endpoint` (`:24-40`), with a new idempotency key (`:42`).
  - `DeleteAsync(roomId, eventId, ct)` (`RoomService.cs:45-49`): builds
    `{Endpoint}/{roomId}?eventId={eventId}` with `string.Create(CultureInfo.InvariantCulture, ...)` so
    the ids format culture-stably (`:48`), and dispatches it through the valueless `SendRequestAsync`
    (`:46`), returning the [`Result`](group-01-result-error-handling.md#result) the base produces.
  - `GetCheckInCodeAsync(roomId, ct)` (`RoomService.cs:51-54`): a `SendGetAsync<RoomCheckInCodeDTO>`
    of `{Endpoint}/{roomId}/check-in-code`, built culture-invariantly (`:53`).
  - `RotateCheckInCodeAsync(roomId, eventId, ct)` (`RoomService.cs:56-63`): a body-less
    `PostAsync` (`content: null`, `:60`) to `{Endpoint}/{roomId}/check-in-code?eventId={eventId}`
    (`:59`) through `SendRequestAsync<RoomCheckInCodeDTO>`, with a new idempotency key (`:63`).
- **Why it's built this way**: the create-payload remap keeps the UI honest about the server's
  `AddRoomRequest` shape, the parent-scoped delete and rotate exist because rooms belong to an event and
  those endpoints bind the parent id as a query argument, and every write that the server marks
  `[Idempotent]` carries a key so a retry is replayed instead of re-executed.
- **Where it's used**: registered by the `AddUIModule<ConferenceUIModule>()` entity-service scan
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:31`) and injected as
  [`IRoomUIService`](#iroomuiservice) into [`RoomList`](#roomlist) (`Pages/Rooms/RoomList.razor.cs:17`),
  [`RoomDetail`](#roomdetail) (`Pages/Rooms/RoomDetail.razor.cs:20`, which also reads and rotates the
  check-in code at `:130,282`), [`RoomCreate`](#roomcreate) (`Pages/Rooms/RoomCreate.razor.cs:12`),
  [`SessionCreate`](#sessioncreate) (`Pages/Sessions/SessionCreate.razor.cs:22`),
  [`SessionDetail`](#sessiondetail) (`Pages/Sessions/SessionDetail.razor.cs:38`) and
  [`PublicSessionDetail`](#publicsessiondetail)
  (`Pages/Public/Sessions/PublicSessionDetail.razor.cs:29`) for room wayfinding, and taken as a
  parameter by [`SessionLookups`](#sessionlookups) (`Pages/Sessions/SessionLookups.cs:35`).

### SessionSelectionService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Sessions/Selection/SessionSelectionService.cs:14` · Level 5 · class (sealed)

- **What it is**: the HTTP service behind the organizer's session-selection decision-support dashboard.
  It reads the dashboard projection for an event and starts an AI scoring run over that event's sessions
  (`SessionSelectionService.cs:14-63`). It extends
  [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase) and implements
  [`ISessionSelectionUIService`](#isessionselectionuiservice).
- **Depends on**: [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase);
  [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor) and
  [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader);
  [`SessionSelectionDashboardDTO`](group-17-conference-domain.md#sessionselectiondashboarddto) and
  [`ScoreEventSessionsResultDTO`](group-17-conference-domain.md#scoreeventsessionsresultdto);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice); the
  `EventIdentifierType` alias; BCL `System.Net.HttpStatusCode`, `IHttpClientFactory` and
  `CultureInfo.InvariantCulture`.
- **Concept introduced, retry is a per-verb decision, and 202 is an answer.** This class is the clearest
  place in the group to see that the retry policy is not applied blanket-fashion.
  - `GetDashboardAsync` is a read, so it runs inside the inherited Polly `RetryPolicy`
    (`SessionSelectionService.cs:27-29`): a repeated GET costs nothing but latency.
  - `ScoreSessionsAsync` deliberately does **not**: the inline comment states why
    (`SessionSelectionService.cs:46-47`), starting a scoring run is not idempotent, so a retried POST
    could queue a second run behind the first. The call goes straight to the `HttpClient` (`:48`).
    Both methods are expression-bodied and return the `HttpResultExecutor.ExecuteAsync` task directly
    instead of awaiting it (`:18-21,36-39`).
    `[Rubric §29, Resilience & Business Continuity]` (assesses whether retry is applied only where the
    operation can safely be repeated).
  The second idea is the **202 Accepted** path. Scoring runs in the background, so the endpoint can
  answer 202 with no body. A body-less 2xx would look like a failure to
  [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader), so the status is checked
  **before** the reader is reached and answered with a sentinel
  [`ScoreEventSessionsResultDTO`](group-17-conference-domain.md#scoreeventsessionsresultdto) carrying
  `SessionsScored = -1` (`SessionSelectionService.cs:50-57`). That sentinel is not a magic number left
  for the reader to guess: the page turns it into a polling session rather than a finished-run report.
  `[Rubric §9, API & Contract Design]` (assesses whether an asynchronous operation is represented
  honestly at the boundary rather than being made to look synchronous).
- **Walkthrough**
  - `GetDashboardAsync(eventId, ct)` (`SessionSelectionService.cs:18-34`): inside
    [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor)`.ExecuteAsync` (`:21`) it
    creates the authenticated client (`:24`), builds `sessionselection/dashboard/{eventId}` with
    `string.Create(CultureInfo.InvariantCulture, ...)` (`:26`), GETs it through the retry policy
    (`:27-29`), and reads the body into a
    `Result<`[`SessionSelectionDashboardDTO`](group-17-conference-domain.md#sessionselectiondashboarddto)`>`
    (`:31-32`).
  - `ScoreSessionsAsync(eventId, ct)` (`SessionSelectionService.cs:36-62`): same executor and client
    (`:39,42`), URL `sessionselection/score/{eventId}` (`:44`), a bare POST with no retry (`:48`), the
    202 short-circuit described above (`:54-57`), and otherwise the normal reader path (`:59-60`).
- **Why it's built this way**: decision support is a projection plus a long-running job, neither of which
  is CRUD, so the service sits on the authenticated base and spells out both calls. Keeping the 202
  branch inside the service means the page never sees an HTTP status code, only a typed result it can
  branch on.
- **Where it's used**: registered explicitly as
  [`ISessionSelectionUIService`](#isessionselectionuiservice) at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:47`, and injected
  into [`SessionSelectionDashboard`](#sessionselectiondashboard)
  (`Pages/SessionSelection/SessionSelectionDashboard.razor.cs:17`), which loads the projection at `:123`,
  starts a run at `:172` and branches on the `SessionsScored == -1` sentinel at `:180`.
  [`ScorePollSession`](#scorepollsession) then re-reads the dashboard while the run proceeds
  (`Pages/SessionSelection/ScorePollSession.cs:67`).
- **Caveats / not-in-source**: what the server does with a second concurrent scoring request is not
  visible here; the client simply declines to create one by not retrying. The `-1` sentinel is a
  convention shared between this service and its page, not a value the DTO documents.

### SessionService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Sessions/SessionService.cs:10` · Level 5 · class (sealed)

- **What it is**: a body-less concrete CRUD service for the `sessions` WebAPI resource, extending
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  over [`SessionDTO`](group-17-conference-domain.md#sessiondto) and `SessionIdentifierType`, and
  implementing [`ISessionUIService`](#isessionuiservice) (`SessionService.cs:10-14`).
- **Depends on**:
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`SessionDTO`](group-17-conference-domain.md#sessiondto); [`ISessionUIService`](#isessionuiservice).
- **Concept**: the thin-leaf CRUD service taught at [`ActivityService`](#activityservice), over the
  busiest resource in the module. `[Rubric §2, Design Patterns]`, `[Rubric §15, Best Practices & Code Quality]`. It is
  worth noticing what this one class carries without knowing it: the base's `GetPagedAsync` builds the
  filter, sort and paging query string (`EntityServiceBase.cs:92-118`), which is exactly the surface
  [`PublicSessionScheduleService`](#publicsessionscheduleservice) composes over for the "My Schedule"
  `Id IN (...)` scope.
- **Walkthrough**: a primary-constructor class, base call only (`SessionService.cs:10-12`):
  `EntityServiceBase<SessionDTO, SessionIdentifierType>("sessions", httpClientFactory,
  tokenStorageService)`, with an empty body (`:13-14`).
- **Why it's built this way**: sessions need nothing beyond generic CRUD from the UI's point of view, so
  the empty subclass is enough to give DI a concrete type behind a named interface. The two session reads
  that *are* special, the speaker's own sessions and the offline-first public schedule, live in their own
  services ([`SpeakerDashboardService`](#speakerdashboardservice) and
  [`PublicSessionScheduleService`](#publicsessionscheduleservice)) rather than as overrides here.
- **Where it's used**: registered by the `AddUIModule<ConferenceUIModule>()` scan
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:31`), and injected
  as [`ISessionUIService`](#isessionuiservice) into [`SessionList`](#sessionlist)
  (`Pages/Session/SessionList.razor.cs:24`), [`SessionDetail`](#sessiondetail)
  (`Pages/Session/SessionDetail.razor.cs:23`), [`SessionCreate`](#sessioncreate)
  (`Pages/Session/SessionCreate.razor.cs:19`), [`PublicSessionDetail`](#publicsessiondetail)
  (`Pages/Public/PublicSessionDetail.razor.cs:24`), [`PublicSpeakerDetail`](#publicspeakerdetail)
  (`Pages/Public/PublicSpeakerDetail.razor.cs:23`), [`SpeakerDetail`](#speakerdetail)
  (`Pages/Speaker/SpeakerDetail.razor.cs:28`) and
  [`OrganizerSessionFeedback`](#organizersessionfeedback)
  (`Pages/Feedback/OrganizerSessionFeedback.razor.cs:20`). It is also consumed service-to-service by
  [`PublicSessionScheduleService`](#publicsessionscheduleservice)
  (`Services/PublicSessionScheduleService.cs:18`), which is how the public schedule reaches the API.

### SponsorService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Sponsors/SponsorService.cs:10` · Level 5 · class (sealed)

- **What it is**: a body-less concrete CRUD service for the `sponsors` WebAPI resource. It extends
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  over [`SponsorDTO`](group-17-conference-domain.md#sponsordto) and `SponsorIdentifierType`, passes the
  resource name to the base constructor, and implements the equally empty
  [`ISponsorUIService`](#isponsoruiservice) (`ISponsorUIService.cs:9-11`), inheriting the entire CRUD
  implementation with no added code (`SponsorService.cs:10-13`).
- **Depends on**:
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`SponsorDTO`](group-17-conference-domain.md#sponsordto);
  [`ISponsorUIService`](#isponsoruiservice); the `SponsorIdentifierType` alias, an `int`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:26`);
  BCL `IHttpClientFactory`.
- **Concept**: the thin-leaf CRUD service taught at [`ActivityService`](#activityservice), over a
  different resource. `[Rubric §2, Design Patterns]`, `[Rubric §15, Best Practices & Code Quality]` (assesses what a
  new resource costs: here four lines plus an empty interface, with the verbs, retry, auth and error
  translation all inherited).
- **Walkthrough**: a primary-constructor class whose base call is the only content
  (`SponsorService.cs:10-12`):
  `EntityServiceBase<SponsorDTO, SponsorIdentifierType>("sponsors", httpClientFactory, tokenStorageService)`,
  with an empty body (`:13`). The base constructor takes only the endpoint, the HTTP client factory and
  the token store, with no UI read cache
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/EntityServiceBase.cs:35-38`), so every
  read goes to the API through the plain `SendGetAsync` helper (`EntityServiceBase.cs:164`, `:226`).
- **Why it's built this way**: sponsors need nothing beyond CRUD in the UI, so an empty subclass is the
  smallest concrete type that still gives DI a binding for
  [`ISponsorUIService`](#isponsoruiservice) and keeps the resource name in exactly one place.
- **Where it's used**: picked up automatically by the Scrutor scan inside
  `AddUIModule<ConferenceUIModule>()`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs:31`), so no
  explicit `AddScoped` line exists for it. Injected as [`ISponsorUIService`](#isponsoruiservice) into
  [`SponsorList`](#sponsorlist) (`Pages/Sponsor/SponsorList.razor.cs:23`),
  [`SponsorDetail`](#sponsordetail) (`Pages/Sponsor/SponsorDetail.razor.cs:22`),
  [`SponsorCreate`](#sponsorcreate) (`Pages/Sponsor/SponsorCreate.razor.cs:19`) and
  [`PublicSponsorList`](#publicsponsorlist) (`Pages/Public/PublicSponsorList.razor.cs:26`).

### FeedbackQuestionLoader

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Feedback` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Feedback/FeedbackQuestionLoader.cs:16` · Level 5 · internal static class (helper)

- **What it is**: a one-method helper that reads **every** feedback question of one entity type
  (`"Event"` or `"Session"`), paging until the server's reported total is reached, so an organizer
  feedback report cannot silently truncate.
- **Depends on**: [`IQuestionUIService`](#iquestionuiservice) (line 2),
  [`QuestionDTO`](group-17-conference-domain.md#questiondto) (line 1), and
  [`Result`](group-01-result-error-handling.md#result) (line 3). No Blazor.
- **Concept introduced, paging to exhaustion behind a bounded loop.** A single page read is the obvious
  thing to write and the wrong thing here, and the `<remarks>` (lines 11-16) explains why in operational
  terms: the razor iterates only what it was handed, so questions past the page size, **and every answer
  under them**, vanish from the report with nothing on screen to say so. Raising the requested size does
  not fix it either, because the API base clamps any requested size to its own maximum. So the loop reads
  `PageSize = 100` at a time (line 20) and stops on one of three conditions: an empty page (lines 59-62),
  the accumulated count reaching the server's `TotalItems` (lines 66-69), or the `MaxPages = 20` ceiling
  (line 49). That ceiling is a runaway guard, not a business limit: the comment (lines 22-25) notes 2000
  questions is far past any real feedback form, and its job is to stop a server that keeps reporting a
  larger total than it returns.
  `[Rubric §12, Performance & Scalability]` assesses whether an unbounded read is actually bounded: this
  one is, twice over, and the cost is capped at twenty round trips.
  `[Rubric §19, State Management & Data Flow]`: the first page failure short-circuits the whole load with
  `Result.Failure<List<QuestionDTO>>(result.Errors)` (line 56), so a partial read never reaches the page
  disguised as a complete one.
  `[Rubric §15, Best Practices & Code Quality]`: making this a shared internal static rather than a copy in each
  feedback page means the two organizer reports cannot diverge in their notion of "all questions".
- **Walkthrough**
  - `LoadAllAsync(IQuestionUIService questions, string questionEntity, CancellationToken)` (lines 35-73)
    guards the service argument (line 40), then builds the single server filter
    `QuestionEntity equals <questionEntity>` with an ordinal comparer (lines 42-45).
  - The loop (lines 49-70) calls `GetPagedAsync(filters, pageNumber, 100, "Sort", "asc", ...)` (lines
    51-52), so questions come back in their display order rather than in insertion order.
  - Accumulation is `AddRange` into a single list (line 64); the method returns
    `Result.Success(accumulated)` (line 72).
- **Why it's built this way**: a feedback report is one of the few screens where a missing row is worse
  than a slow load. The paged-to-exhaustion read trades a handful of extra requests for the guarantee
  that what an organizer sees is what attendees submitted. The filter-as-operator-plus-value shape is the
  client data-access contract of `Website/docs-src/adr/094-client-entity-data-access.md`: the caller
  never touches `HttpClient`, only the typed `I*UIService`.
- **Where it's used**: [`OrganizerEventFeedback`](#organizereventfeedback)
  (`.../Pages/Feedback/OrganizerEventFeedback.razor.cs:69-70`, with `"Event"`) and
  [`OrganizerSessionFeedback`](#organizersessionfeedback)
  (`.../Pages/Feedback/OrganizerSessionFeedback.razor.cs:66-67`, with `"Session"`).
- **Caveats / not-in-source**: the API's own maximum page size is enforced server-side and is not visible
  in this file; the 100 here is what the client asks for, not necessarily what it receives.

### OrganizerEventFeedback

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Feedback` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Feedback/OrganizerEventFeedback.razor.cs:17` · Level 6 · class (Blazor code-behind)

- **What it is**: the organizer's read-and-moderate view of event feedback. It loads every question and
  every answer submitted for one event, groups the answers under their question, averages the rating
  questions, and lets the organizer delete an individual free-text answer.
- **Depends on**: [`IOrganizerEventFeedbackUIService`](#iorganizereventfeedbackuiservice) (line 19),
  [`IQuestionUIService`](#iquestionuiservice) (line 20),
  [`IEventLookupService`](#ieventlookupservice) (line 21) returning [`EventInfo`](#eventinfo),
  [`IToastService`](group-15-common-ui-framework.md#itoastservice) (line 22), and
  [`FeedbackQuestionLoader`](#feedbackquestionloader) (line 86); the
  [`QuestionDTO`](group-17-conference-domain.md#questiondto) and
  [`EventQuestionAnswerDTO`](group-17-conference-domain.md#eventquestionanswerdto) shapes;
  [`ConferenceRoutePaths`](#conferenceroutepaths). Externals: Blazor
  `[Parameter]`, MudBlazor (`MudCard`, `MudIconButton`, `BreadcrumbItem`), and from `MMCA.Common.UI` the
  `PageLoadingState` and `DetailLoadStateContent` components, the
  [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate) enum, and
  [`RatingStars`](group-15-common-ui-framework.md#ratingstars).
- **Concept introduced, the inline page-level error state with a classified Retry.** Unlike the create
  and detail pages, which toast their failures, this page keeps a `_loadError` string (line 37) and
  renders `DetailLoadStateContent` **instead of** the body when the load failed
  (`.../Pages/Feedback/OrganizerEventFeedback.razor:17-24`). The distinction is deliberate: a toast
  expires, and a feedback page that silently shows zero responses after a failed fetch reads as "nobody
  answered". A second field, `_loadNotFound` (line 40), records whether the error is a missing record
  rather than a failed load: a missing event sets it together with `L["Error.EventNotFound"]`
  (lines 79-80), and the template maps it to `DetailLoadState.NotFound` versus `DetailLoadState.Failed`
  (`.../OrganizerEventFeedback.razor:20`). Only the failed state offers Retry, wired as
  `OnRetry="LoadAsync"` (`.../OrganizerEventFeedback.razor:23`): retrying a fetch can succeed, retrying
  a nonexistent event cannot.
  `[Rubric §19, State Management & Data Flow]` assesses where view state lives and how failure is
  represented: loading, not-found, failed, empty, and populated are distinct rendered states driven by
  `IsLoading` (line 35), `_loadError`, `_loadNotFound`, and the two collections.
  `[Rubric §30, Compliance, Privacy & Data Governance]` assesses control over user-submitted content:
  answer deletion is the organizer's moderation lever over free-text feedback (BR-53, cited in the type's
  own doc comment, lines 12-15).
  `[Rubric §23, Front-End Performance & Rendering]`: aggregation happens client-side over one bulk answer
  fetch (line 97) rather than per-question round trips.
- **Walkthrough**
  - The route id arrives already typed as `[Parameter] public EventIdentifierType EventId` (line 24), so
    the page passes it straight to the event lookup and feedback calls (lines 73, 97, 120, 133) with no
    string parse step and no separate parsed-id field; the alias keeps the page compiling whichever
    primitive it maps to (ADR-048, revisited in ADR-085).
  - Every awaited call takes `LifetimeToken` (line 31) instead of reading `_cts.Token` directly: reading
    `Token` off a disposed source throws `ObjectDisposedException`, and `Dispose` cancels before it
    disposes (lines 151-165), so a load or handler resuming after the user navigated away gets a
    cancelled token and stops through its `OperationCanceledException` path.
  - `OnInitializedAsync` (lines 45-55) only builds breadcrumbs (lines 47-52) and returns `LoadAsync()`
    (line 54). `LoadAsync` (lines 58-114) is both the first load and the Retry action, so it starts by
    resetting `IsLoading`, `_loadError` and `_loadNotFound` (lines 60-62). It then resolves the event
    name from the lookup dictionary, flagging a lookup failure as `Error.LoadFailed` (lines 67-71) and an
    unknown id as not-found (lines 73-82), loads **every** event question through
    [`FeedbackQuestionLoader`](#feedbackquestionloader)`.LoadAllAsync(QuestionService, "Event", ...)`
    (lines 86-87), then loads all answers for the event (line 97). The `finally` always clears
    `IsLoading` (lines 110-113).
  - Rendering (`.../Pages/Feedback/OrganizerEventFeedback.razor:41-92`) pairs each question with
    `_answers.Where(a => a.QuestionId == question.Id)` (line 43). A question whose `QuestionType` is
    `"Rating"` (case-insensitive, line 59) parses the answer values to integers, drops the unparseable
    ones, and renders a `RatingStars` at the average with its own `AriaLabel`, plus the average to one
    decimal and the ratings count (lines 61-74). Anything else renders each answer as pre-wrapped text
    with a delete icon button carrying an `aria-label` (lines 79-88). `[Rubric §21, Accessibility]`.
  - `DeleteAnswerAsync` (lines 116-147) deletes one answer and, on failure, toasts
    `Snackbar.AnswerDeleteFailed` and stops (lines 120-125). On success it drops the answer from
    `_answers` locally and toasts `Snackbar.AnswerDeleted` immediately (lines 130-131), **then**
    refetches the whole answer set to refresh the tallies (line 133). A failed refetch toasts
    `Error.LoadFailed` (line 140), a load failure, never a failed delete.
- **Why it's built this way**: the organizer needs one screen that answers "what did attendees say about
  this event", and the aggregate-versus-free-text split follows from the question model itself: ratings
  are only meaningful in aggregate, free text is only meaningful individually (and is the only thing that
  can need moderating).
- **Where it's used**: the `/events/{EventId}/feedback` route
  (`.../Pages/Feedback/OrganizerEventFeedback.razor:1-2`, organizer-only), reached from the "view
  feedback" button on [`EventDetail`](#eventdetail), which links through
  `ConferenceRoutePaths.EventFeedbackOrganizer` (`.../Pages/Events/EventDetail.razor:141-142`,
  `.../ConferenceRoutePaths.cs:73`). The attendee-facing counterpart lives in the Engagement module
  ([`EventFeedback`](group-22-engagement-module.md#eventfeedback)).
- **Caveats / not-in-source**: the delete affordance renders only in the non-rating branch
  (`.../Pages/Feedback/OrganizerEventFeedback.razor:79-88`), so a rating answer has no moderation button
  on this page.

### OrganizerSessionFeedback

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Feedback` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Feedback/OrganizerSessionFeedback.razor.cs:17` · Level 6 · class (Blazor code-behind)

- **What it is**: the session-scoped twin of [`OrganizerEventFeedback`](#organizereventfeedback). Same
  load-group-aggregate-moderate flow, one level down the hierarchy: answers for a single session instead
  of a whole event.
- **Depends on**: [`IOrganizerSessionFeedbackUIService`](#iorganizersessionfeedbackuiservice) (line 19),
  [`IQuestionUIService`](#iquestionuiservice) (line 20), and [`ISessionUIService`](#isessionuiservice)
  (line 21) in place of the event lookup, plus
  [`IToastService`](group-15-common-ui-framework.md#itoastservice) (line 22) and
  [`FeedbackQuestionLoader`](#feedbackquestionloader) (line 83); the
  [`SessionQuestionAnswerDTO`](group-17-conference-domain.md#sessionquestionanswerdto) and
  [`QuestionDTO`](group-17-conference-domain.md#questiondto) shapes;
  [`ConferenceRoutePaths`](#conferenceroutepaths).
- **Concept introduced**: none new. The page-level error state with its not-found-versus-failed Retry
  split (`_loadNotFound`, line 40; `.../Pages/Feedback/OrganizerSessionFeedback.razor:18-25`), the
  rating-versus-text rendering split, the `LifetimeToken` guard (line 31), and the
  remove-then-refetch-after-delete rule are the ones taught in
  [`OrganizerEventFeedback`](#organizereventfeedback).
- **Walkthrough** (only the differences from its twin):
  - The route parameter is typed directly as `[Parameter] public SessionIdentifierType SessionId`
    (line 24), so there is no parse step and no parsed-id field; the id goes straight to the session fetch
    and the feedback calls (lines 67, 94, 117, 130).
  - `OnInitializedAsync` (lines 45-55) again only builds breadcrumbs and returns `LoadAsync()`, the
    load that doubles as the Retry action (lines 58-111).
  - The title comes from the session itself rather than a lookup dictionary:
    `SessionService.GetByIdAsync(SessionId, false, ...)` with `includeChildren: false` (line 67),
    since only `session.Title` is needed (line 79).
  - **Failure is classified, not flattened.** The load distinguishes a genuine miss from any other error:
    `sessionResult.IsNotFound()` sets `_loadNotFound` (line 72), which chooses
    `L["Error.SessionNotFound"]` and suppresses Retry, while anything else keeps the generic
    `L["Error.LoadFailed"]` with Retry (lines 73-75); the in-code comment (lines 70-71) records that
    this is the `Result`-based replacement for what used to arrive as a null success. The event twin
    makes the same split from a dictionary miss rather than from a fetch result.
  - The question filter is `"Session"` (line 84), the other half of the same question table that the
    event page filters on `"Event"`.
  - `DeleteAnswerAsync` (lines 113-144) takes a `SessionQuestionAnswerIdentifierType` and passes the
    route session id alongside it (line 117); the local removal and success toast (lines 127-128) precede
    the refetch (line 130), whose failure toasts `Error.LoadFailed` (line 137).
  - The template renders the session title as a `MudLink` back to its detail page
    (`.../Pages/Feedback/OrganizerSessionFeedback.razor:28`) where the event page renders plain text, and
    ends with a back button to the same route (lines 96-100).
- **Why it's built this way**: session and event feedback are two instances of one questionnaire model,
  so the two pages stay structurally identical rather than sharing a parameterized component. The cost is
  duplication; the benefit is that each page's queries and route contract read literally. The genuinely
  shared part, the paged question read, was extracted into
  [`FeedbackQuestionLoader`](#feedbackquestionloader) rather than duplicated.
- **Where it's used**: the `/sessions/{SessionId}/feedback` route
  (`.../Pages/Feedback/OrganizerSessionFeedback.razor:1-2`), reached from the "view feedback" button on
  [`SessionDetail`](#sessiondetail) through `ConferenceRoutePaths.SessionFeedbackOrganizer`
  (`.../Pages/Sessions/SessionDetail.razor:183-184`, `.../ConferenceRoutePaths.cs:74`). The
  attendee-facing counterpart is [`SessionFeedback`](group-22-engagement-module.md#sessionfeedback).

### PublicActivityList
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Activities/PublicActivityList.razor.cs:22` · Level 9 · class (Blazor code-behind)

- **What it is**: the public social and networking programme. It lists the current (or next) event's activities (pre-conference party, coffee connect, after-party, closing ceremony) ordered by start time then display order, read-only and anonymous, BR-43 (class doc, `PublicActivityList.razor.cs:13-21`).
- **Depends on**: [`IActivityUIService`](#iactivityuiservice) and [`IEventLookupService`](#ieventlookupservice) (`:29-30`), [`ActivityDTO`](group-17-conference-domain.md#activitydto), [`EventInfo`](#eventinfo) (through the lookup), [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector) (`:80-85`), [`IMapNavigationService`](group-26-device-capability-layer.md#imapnavigationservice) (`:31`), [`IToastService`](group-15-common-ui-framework.md#itoastservice) (`:32`), and the injected `TimeProvider` (`:33`) that supplies "now" to the selector (`:85`). It derives from `ComponentBase` directly (`:22`), not from the list-page base.
- **Concept introduced, the bounded, deterministically ordered, single-shot read.** This page is not a data grid, and reading it next to [`PublicEventList`](#publiceventlist) is the clearest way to see when the base class is the wrong tool. An activity programme is a handful of items with a fixed narrative order (chronological), so there is nothing to page, sort or search.
  - **Bounded read**: `MaxActivities = 200` with the reasoning written on the constant, a conference schedules a handful, not thousands (`:24-25`). `[Rubric §12, Performance & Scalability]` (assesses that unbounded reads are avoided by design, not by luck).
  - **Deterministic order**: the server is asked for `StartTime` ascending (`:98-99`), and the result is re-ordered in memory by `StartTime`, then `SortOrder`, then `Name` (`:109-115`). The comment (`:106-108`) explains the layering: start time is the programme order, sort order breaks ties between activities that start together, and name is the final tiebreak so the list is deterministic rather than dependent on insertion order.
  - **The event lookup fails closed; the activity fetch fails soft.** A failed event lookup sets `_loadFailed` and returns before any fetch is issued (`:72-76`), and the markup hands that flag to `ListNoRecordsContent` with `OnRetry="LoadAsync"` (`PublicActivityList.razor:26-27`), so the reader gets an error with a retry. The doc on `LoadAsync` states the reason (`:60-65`): falling through to a fetch with no event filter would list every edition's activities; a *successful* lookup that genuinely finds no current or next event still keeps the unscoped fetch, matching [`PublicSpeakerList`](#publicspeakerlist). The activity page itself (`:104`) stays non-critical: a failed fetch leaves the page on its empty state (`:102-103`). Only `OperationCanceledException` is caught (`:118-121`) as expected teardown or an InteractiveAuto transition, and the `finally` always clears `_isLoading` (`:122-125`). `[Rubric §29, Resilience & Business Continuity]` and `[Rubric §11, Security]` (an audience-scoped read never silently widens).
  - **Only a published event can be featured.** The selector is fed `events.Values.Where(e => e.IsPublished)` (`:81`): the event lookup is unscoped for staff callers, so it can hold a draft that is live today, and the comment at `:78-79` (OBS-7) records why the page filters it out. The server already scopes non-privileged callers; this closes the same gap for staff.
  - **Disposal-safe token.** Every call passes `LifetimeToken` (`:40`) instead of reading `_cts.Token` directly, because reading `Token` off a disposed source throws `ObjectDisposedException`; `Dispose` cancels before it disposes, so a load or handler that resumes after the user navigated away gets a cancelled token and exits through the `OperationCanceledException` path (comment `:37-39`). It is used at `:72`, `:100` and `:139`.
  - **Culture-aware time rendering**: `FormatTimeRange` (`:52-56`) formats start and end with `CultureInfo.CurrentCulture` and composes them through a localized `Text.TimeRange` resource, so both the times and the separator follow the viewer's culture. `[Rubric §27, Internationalization]` (assesses that formatting and phrasing are both localized, not just the strings).
  The class doc also draws the domain line that shapes the whole page (`:18-20`): activities are not sessions. They carry no room and no speakers, and an activity with its own venue offers the same directions affordance the public event page uses for the conference venue.
- **Walkthrough**
  - `OnInitializedAsync` (`:58`) delegates to `LoadAsync` (`:66-126`), which is also the retry target: reset `_isLoading` and `_loadFailed` (`:68-69`), load the event lookup and stop on the error state when it fails (`:72-76`), resolve the current or next event, among published events only (`:81`), through [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector)`.SelectCurrentOrNext` with the four accessors passed explicitly because the lookup returns [`EventInfo`](#eventinfo) rather than [`EventDTO`](group-17-conference-domain.md#eventdto), and with `TimeProvider.GetUtcNow().UtcDateTime` as the clock (`:80-85`), remember its id and name (`:87-88`), build an `EventId equals` filter when one resolved (`:90-92`), fetch one bounded page (`:94-100`), and materialize the ordered list (`:109-115`).
  - `OpenDirectionsAsync` (`:128-145`): does nothing for an activity with no venue address (`:130-133`), otherwise launches the platform maps app on native heads or a maps site in a browser (`:135-139`), labelling the pin with the venue name and falling back to the activity name when the venue is unnamed (`:138`); a false return raises one warning toast (`:141-144`).
  - Disposal (`:147-169`) is the standard cancel-on-disposal pattern over the `CancellationTokenSource` at `:35`.
- **Why it's built this way**: a fixed-order programme wants a readable timeline, not sortable columns, and the read is small enough that one bounded call beats the machinery of server paging.
- **Where it's used**: the `/conference/activities` route (`PublicActivityList.razor:1`, the same string as `ConferenceRoutePaths.PublicActivities` at `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/ConferenceRoutePaths.cs:54`), reached from [`PublicEventDetail`](#publiceventdetail)'s `ViewActivities` action (`PublicEventDetail.razor.cs:191`).
- **Caveats / not-in-source**: the page relies on the server scoping non-privileged callers to published events (class doc, `:15-17`); that scoping is enforced in the Conference API, not here. For staff callers the page adds its own published-only filter (`:81`).

### PublicSponsorList
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sponsors/PublicSponsorList.razor.cs:21` · Level 9 · class (Blazor code-behind)

- **What it is**: the public sponsor and exhibitor page. It groups the current (or next) event's sponsors by tier, orders them within each tier, and renders them as logo cards. Read-only and anonymous, BR-43 (class doc, `PublicSponsorList.razor.cs:12-20`).
- **Depends on**: [`ISponsorUIService`](#isponsoruiservice) and [`IEventLookupService`](#ieventlookupservice) (`:28-29`), [`SponsorDTO`](group-17-conference-domain.md#sponsordto) and [`SponsorTier`](group-17-conference-domain.md#sponsortier) (`:52`), [`EventInfo`](#eventinfo) (through the lookup), [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector) (`:79-84`), and the injected `TimeProvider` (`:30`) that supplies "now" to the selector (`:84`); MudBlazor and the page's `IStringLocalizer` (`PublicSponsorList.razor:3`). Like [`PublicActivityList`](#publicactivitylist) it derives from `ComponentBase` directly (`:21`).
- **Concept introduced, the deterministic grouped read and the graceful empty state.** Like [`PublicActivityList`](#publicactivitylist), this page is not a data grid: the roster is small and needs a fixed visual hierarchy, so the page fetches one bounded page and shapes it in memory.
  - **Bounded read**: `MaxSponsors = 200` with the reasoning stated on the constant, a conference sells dozens, not thousands (`:23-24`). `[Rubric §12, Performance & Scalability]`.
  - **Deterministic order**: sponsors are grouped by tier, tiers ordered ascending because that is package order (Platinum first), and each group ordered by `Sort` then `Name` (`:109-117`), so the strip does not depend on insertion order. The comment states the rule (`:106-108`).
  - **Empty state with no dead link**: when the event has no sponsors the page falls back to the sponsorship-packet call to action, and when the event publishes no packet URL that call to action is hidden entirely rather than offering a dead link (class doc `:17-19`, field doc `:45-49`, assigned at `:88`). `[Rubric §24, Forms, Validation & UX Safety]` and `[Rubric §25, Navigation & Information Architecture]`: a missing value removes an affordance instead of producing a broken one.
  - **The event lookup fails closed; the sponsor fetch fails soft.** A failed event lookup sets `_loadFailed` and returns before any fetch is issued (`:71-75`), and the markup hands that flag to `ListNoRecordsContent` with `OnRetry="LoadAsync"` (`PublicSponsorList.razor:26-27`), so the reader gets an error with a retry. The doc on `LoadAsync` states the reason (`:59-64`): falling through to a fetch with no event filter would show every edition's sponsors; a *successful* lookup that genuinely finds no current or next event still keeps the unscoped fetch, matching [`PublicSpeakerList`](#publicspeakerlist). A failed sponsor fetch (`:104`) stays non-fatal and falls back to the sponsorship call to action (`:102-103`). Only `OperationCanceledException` is caught (`:120-123`) as expected teardown or an InteractiveAuto transition, and the `finally` always clears `_isLoading` (`:124-127`). `[Rubric §29, Resilience & Business Continuity]` and `[Rubric §11, Security]` (an audience-scoped read never silently widens).
  - **Only a published event can be featured.** The selector is fed `events.Values.Where(e => e.IsPublished)` (`:80`): the event lookup is unscoped for staff callers, so it can hold a draft that is live today, and the comment at `:77-78` (OBS-7) records why. The class doc now says the same (`:15-16`): the server scopes non-privileged callers and the page features only a published event for staff too.
  - **Disposal-safe token.** Every call passes `LifetimeToken` (`:37`) rather than `_cts.Token`, because reading `Token` off a disposed source throws `ObjectDisposedException`; `Dispose` cancels first, so a late-resuming load gets a cancelled token and stops through the `OperationCanceledException` path (comment `:34-36`; used at `:71` and `:100`).
- **Walkthrough**: `OnInitializedAsync` (`:57`) delegates to `LoadAsync` (`:65-128`), which is also the retry target. It resets `_isLoading` and `_loadFailed` (`:67-68`), loads the event lookup and stops on the error state when it fails (`:71-75`), resolves the current or next event among published events with [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector) passing the four accessors explicitly and `TimeProvider.GetUtcNow().UtcDateTime` as the clock (`:79-84`), remembers its name and sponsorship packet URL (`:87-88`), builds an `EventId equals` filter when an event resolved (`:90-92`), fetches one page sorted by `Sort` ascending (`:94-100`), and materializes `_tiers` as an ordered list of tier-to-sponsors pairs (`:109-117`). `HasSocialLinks` (`:130-133`, SP-01) is a static guard that is true when a sponsor has a LinkedIn URL or a Twitter handle, so the card's social row renders only when there is something to link. `TierLabel` (`:55`) localizes each tier name through the page's `IStringLocalizer` with a `Tier.{tier}` key, so the tier enum never reaches the screen untranslated (`[Rubric §27, Internationalization]`). Disposal (`:135-157`) is the standard cancel-on-disposal pattern over the `CancellationTokenSource` at `:32`.
- **Why it's built this way**: the sponsor page is a marketing surface with a fixed hierarchy, so it wants deterministic grouping rather than sortable columns, and it must look intentional on an event that has not sold a sponsorship yet.
- **Where it's used**: the `/conference/sponsors` route (`PublicSponsorList.razor:1`, matching `ConferenceRoutePaths.PublicSponsors` at `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/ConferenceRoutePaths.cs:53`). The roster it renders is authored by the organizer through the sponsor admin pages in this module.
- **Caveats / not-in-source**: the page relies on the server scoping non-privileged callers to published events (class doc, `:15-16`); that scoping is enforced in the Conference API, not here. For staff callers the page adds its own published-only filter (`:80`).

### PublicSpeakerDetail
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Speakers/PublicSpeakerDetail.razor.cs:21` · Level 10 · class (Blazor code-behind)

- **What it is**: the public speaker profile: photo, bio, social links, and the sessions that speaker presents at the conference the reader is allowed to see. Email is deliberately **not** rendered, BR-66 (class doc, `PublicSpeakerDetail.razor.cs:17-20`).
- **Depends on**: inherits [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) (`PublicSpeakerDetail.razor:6`), which supplies the page-lifetime `PageToken` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DetailPageBase.cs:38`), the [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard) exposed as `LoadGuard` (`DetailPageBase.cs:34`), the [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate) `LoadState` (`DetailPageBase.cs:41`), `BeginLoad` / `CompleteLoad` (`DetailPageBase.cs:48`, `:78`) and disposal (`DetailPageBase.cs:28`, `:138-149`). Injected: [`ISpeakerUIService`](#ispeakeruiservice), [`ISessionUIService`](#isessionuiservice) and [`IEventUIService`](#ieventuiservice) (`:23-25`), `AuthenticationStateProvider` read directly rather than as a cascading task (`:26`; the `BL0013` suppression at `:246-248` records why: it is read once per load, and signing out or switching account navigates away, so the instance never outlives the identity it read), [`IToastService`](group-15-common-ui-framework.md#itoastservice) (`:28`), the injected `TimeProvider` (`:29`). Also [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) and [`SessionDTO`](group-17-conference-domain.md#sessiondto), [`ConferenceReadAudience`](group-17-conference-domain.md#conferencereadaudience) (`:249`), [`CurrentEventDefaults`](group-17-conference-domain.md#currenteventdefaults) (`:256`), and [`ConferenceRoutePaths`](#conferenceroutepaths) (`:46`, `:260`). The route parameter `Id` is typed `SpeakerIdentifierType` directly (`:31`), so the page does not string-parse it.
- **Concept introduced, a prerender that fetches once and hands off, the server-side filter that replaced an in-memory one, fail-closed audience scoping, clearing stale child data before a reload, and a load state the page body states instead of a toast.**
  1. **Prerender fetches the speaker once and hands it over.** When `!RendererInfo.IsInteractive`, `OnParametersSetAsync` returns `PrerenderSpeakerAsync()` (`:85-88`): under InteractiveAuto the interactive instance re-runs the method, so a naive page fetched the speaker and the session catalog twice per visit (comment, `:80-84`). `PrerenderSpeakerAsync` (`:103-118`) fetches only the speaker, with `PageToken` (`:107`), and stores it in the two `[PersistentState]` properties `PrerenderedSpeaker` and `PrerenderedSpeakerId` (`:56-67`), so persistent component state carries it to the interactive instance; an abandoned prerender's `OperationCanceledException` is swallowed (`:114-117`). The page state stays Loading, so the prerendered markup is the same skeleton (doc, `:99-102`), and the session read stays interactive-only. On the interactive side `TakePrerenderedSpeaker` (`:124-130`) returns the persisted speaker only when it was fetched for the current route `Id`, and clears both properties either way, so it answers one load at most and never a different id. The interactive path still compares the typed `Id` with `_loadedId` (`:90`, comment at `:51-53`: the load generation, not this id, is authoritative) and hands back the `LoadSpeakerAsync()` task (`:96`). [ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html) is the render-mode strategy this works within. `[Rubric §23, Front-End Performance & Rendering]` (assesses avoidable duplicate work per view).
  2. **Push the filter to the server.** `LoadSpeakerSessionsAsync` (`:198-235`) sends a `SpeakerId equals` filter with `includeChildren: false`, sorted by `StartsAt` ascending, capped at `MaxSpeakerSessions = 100` (`:33-34`, request at `:219-226`). The remarks block (`:188-193`) records what this replaced: the page used to pull the entire session catalog with all child collections and filter it in memory on `SessionSpeakers`, so viewing one speaker cost a full-catalog read. Since the page never renders those children, they are gone from the request too. `[Rubric §12, Performance & Scalability]` and `[Rubric §8, Data Architecture]` (a bounded page size instead of an unbounded read).
  3. **Fail closed on the audience scope.** `ResolveSessionEventScopeAsync` (`:243-258`) returns an unscoped result for a privileged reader (`:249-252`) and otherwise resolves the current or next event through [`CurrentEventDefaults`](group-17-conference-domain.md#currenteventdefaults), with `TimeProvider.GetUtcNow().UtcDateTime` as "now" (`:256`); a failed events lookup returns `(false, null)` (`:257`), an *unresolved* scope rather than a wide one, and the caller turns that into a load failure (`:208-212`). The comment states the leak it prevents (`:205-207`): without this, a speaker who also presented at past conferences leaked those sessions to attendees here. `[Rubric §11, Security]` and `[Rubric §26, Front-End Security]`.
  4. **Clear the previous speaker's sessions up front.** `LoadSpeakerAsync` resets `_speakerSessions` to empty right after `BeginLoad()` and before any await (`:137-139`, the L156 comment): the session list belongs to the previous speaker until this load replaces it, so a failed scope or fetch for the new speaker cannot leave the old speaker's sessions on screen. `[Rubric §24, Forms, Validation & UX Safety]` (stale data is never shown under the wrong heading).
  5. **The page body states a missing or failed speaker.** `CompleteLoad(generation, result)` (`:149`) moves `LoadState` to Loaded, NotFound or Failed, and only for the current generation (`DetailPageBase.cs:67-82`); the markup renders `DetailLoadStateContent` for every state but Loaded (`PublicSpeakerDetail.razor:16`), with Retry for a failure, so a not-found or failed speaker raises no toast (comment, `:147-148`). A transport fault is mapped to `Error.Unexpected("PublicSpeakerDetail.LoadFailed", ...)` and completed the same way (`:176`); that catch-all is a deliberate `CA1031` suppression (`:171-173`), justified inline as the last-resort path that turns any fault into the failed-load body with Retry rather than a broken page. The one toast left is for a session-list failure after the speaker loaded (`:162-165`). `[Rubric §24, Forms, Validation & UX Safety]`.
  `[Rubric §30, Compliance, Privacy & Data Governance]` (assesses deliberate handling of personal data): the speaker email exists on the DTO but is never rendered on the public page, and the class doc names the rule.
- **Walkthrough**
  - `OnInitialized` (`:40-49`) builds the Home / Speakers / Profile breadcrumbs; unlike [`PublicEventDetail`](#publiceventdetail) it is synchronous, because the speaker list is reachable by every audience and the trail does not vary.
  - `HasSocialLinks` (`:72-76`) collapses the four optional link fields into a single render guard, so the social row is absent rather than empty when a speaker supplied none.
  - `LoadSpeakerAsync` (`:132-182`): `BeginLoad()` (`:135`) supersedes the load in flight through `LoadGuard` and puts the page back in Loading (`DetailPageBase.cs:48-51`), returning the cancellation token and the generation together; empty `_speakerSessions` (`:137-139`); take the prerendered speaker, else `GetByIdAsync(Id, true, token)` with the already-typed id (`:143-145`); when `CompleteLoad` reports a superseded response or the result carries no speaker, clear `Speaker` only if this generation is still current and return (`:149-158`); otherwise set `Speaker` (`:160`), load the sessions and toast one load failure if that resolver returned false (`:162-165`). `OperationCanceledException` is swallowed (`:167-170`); any other exception completes the load as a failure and clears `Speaker` for the current generation (`:172-181`).
  - Session links are plain `MudLink` markup to `ConferenceRoutePaths.PublicSessionDetails(session.Id)` (`PublicSpeakerDetail.razor:117`), not a code-behind navigation method; the page keeps only `NavigateToList` (`:260`) for the back action. The page declares no disposal of its own: [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) implements `IDisposable` and disposes `LoadGuard` and its token source (`DetailPageBase.cs:125`, `:149`), so the base that owns the load generation also owns cancellation of the in-flight fetch.
- **Why it's built this way**: a public profile is a read-only, cache-friendly page; keeping its fetches narrow (one speaker, fetched once across prerender and interactive render, that speaker's sessions for one event, no children) is what makes it cheap enough to serve to an anonymous crowd, and scoping those sessions to the reader's event keeps the profile consistent with the schedule they can actually browse.
- **Where it's used**: the `/conference/speakers/{Id:guid}` route (`PublicSpeakerDetail.razor:1`), reached from [`PublicSpeakerList`](#publicspeakerlist) cards and from session pages. Its markup renders the `QrCodeButton` for its own link (`PublicSpeakerDetail.razor:47`).

### PublicSpeakerList
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Speakers/PublicSpeakerList.razor.cs:33` · Level 10 · class (Blazor code-behind)

- **What it is**: the public speaker directory, rendered as a photo-forward responsive **card grid** with infinite scroll, the same layout on desktop and mobile. Read-only for everyone (BR-43), no emails (BR-66), and the server returns only speakers with a visible session in the listed event, or in any published event when no event filter is applied, BR-239 (class doc, `PublicSpeakerList.razor.cs:10-32`).
- **Depends on**: extends [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) closed over [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) (`:33`), which itself extends [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Common/EventFilteredListPageBase.cs:25`); [`ISpeakerUIService`](#ispeakeruiservice) (`:42`), [`PublicReadAudience`](#publicreadaudience) (`:122`), which applies [`ConferenceReadAudience`](group-17-conference-domain.md#conferencereadaudience)'s privileged roles (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/PublicReadAudience.cs:28`), and [`InfiniteScrollSentinel`](group-15-common-ui-framework.md#infinitescrollsentinel) (`PublicSpeakerList.razor:146`). Note what is **absent**: no `MudDataGrid`, no `GridRef` override, no [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem).
- **Concept introduced, borrowing a base class's plumbing for a layout it was not written for.** A speaker is a face and a tagline, not a row of columns, so this page throws away the grid and keeps everything else. The class doc explains the trade (`:21-28`): paging keeps the page-based model of the base's mobile path (`MobileItems`, `MobileCurrentPage`, `MobileTotalItems`, `MobilePageSize`, declared at `MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs:93-96`), which already owns the cancellation token, the loading and failure flags, and the saved-state plumbing, and layers infinite scroll on top by **appending** each fetched page to `_loadedSpeakers` (`:55`) through `AppendNewSpeakers` (`:231-244`, called at `:215` and `:281`) rather than replacing, which is what the base's mobile path does on its own.
  The event-filter half is not hand-rolled either: [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) owns the events load, the `"all"` sentinel, the picker, and the `EventId` filter, and this page supplies four overrides. `EventFilterIsUserControlled => _isPrivileged` (`:53`) is the audience gate: only privileged readers pick their own event, so only their choice is persisted and restored, and everyone else is recomputed to the current or next event (doc at `:49-52`, base contract at `EventFilteredListPageBase.cs:65`). `OnEventsLoadingAsync` (`:115-123`) resolves privileged status *before* the events are fetched, because that decides whether a restored choice survives. It returns early, leaving the reader non-privileged, when no authentication state cascades (`:117-120`), and otherwise delegates to `PublicReadAudience.IsPrivilegedReaderAsync` (`:122`), whose catch degrades any non-cancellation failure to the least-privileged audience (`PublicReadAudience.cs:30-34`). `ReloadForEventFilterAsync` (`:313`), `SavePageFilters` / `RestorePageFilters` (`:97-101`) and `OnRestoredStateAppliedAsync` (`:304-305`, below) fill in the rest. `[Rubric §15, Best Practices & Code Quality]` and `[Rubric §1, SOLID]` (assess reuse of one tested mechanism rather than a parallel implementation); `[Rubric §11, Security]` and `[Rubric §26, Front-End Security]` for the persistence gate.
  Six correctness details make that borrowing safe, and they are the real lesson of this page.
  1. **A generation counter supersedes in-flight fetches.** `_generation` (`:89`) is bumped by every reset (search, event filter, breakpoint change, retry) inside `LoadSpeakersAsync` (`:191`), and both `LoadSpeakersAsync` (`:204-211`) and `LoadMoreSpeakersAsync` (`:258`, `:267-270`, `:285-291`) discard their rows when a newer generation has taken over. Without it a slow page-1 fetch could append to the list a later query had already cleared. The check also runs *before* the fetch: both callers pass their generation into `FetchCurrentPageAsync(int generation)` (`:135`, called at `:204` and `:265`), which returns without fetching when a newer reset took over during the `WaitForEventsAsync()` await (`:139-143`) or the events re-lookup (`:154-157`). The doc (U-20, `:125-134`) gives the reason: the base hands the rows to whichever load entered `LoadMobileDataAsync` last, so a superseded reset that entered after its replacement would take the rows the newest reset needs and leave it painting "No speakers found."; checking with no await between the check and the call keeps the newest generation and the base's newest load the same. `[Rubric §19, State Management & Data Flow]`.
  2. **The list is cleared before the await, not after.** The comment (`:197-198`) states why: the grid, and with it the sentinel, is gone while page 1 is in flight, so a stray intersection-observer callback cannot ask for page 2 of the query being replaced. The id set is cleared alongside it (`:199-200`). `[Rubric §18, UI Architecture & Component Design]`.
  3. **The page number is committed only on success.** `LoadMoreSpeakersAsync` saves `previousPage`, optimistically advances, and rolls back when `LoadFailed` is set (`:259-275`), so the retry button re-requests the same page instead of silently skipping it. `[Rubric §29, Resilience & Business Continuity]`.
  4. **An unscoped query is refused rather than issued.** `ScopeUnresolvedForPublicReader()` (`:172`) is true exactly when a non-privileged reader has no event scope *because the events fetch failed*. `FetchCurrentPageAsync` (`:135-169`) re-resolves the events first in that state (`:151-157`), which heals a transient failure on the retry path. If the scope is still unresolved, the fetch delegate issues no request at all: it answers with a failed `Result` carrying the lookup's own `EventsLoadErrors` (`:166`) instead of falling through to an unscoped query that would show other conferences' speakers (`:163-168`). Because the refusal travels the base's ordinary `Result` path, the base words the toast with the mapped HTTP text and shows the failed state with Retry; the comment notes that `EventsLoadFailed` is only ever set together with those (never empty) errors (`:160-162`). The comment above records the invariant and its one deliberate exception (`:145-150`): a *successful* fetch that genuinely found no published events keeps the unscoped default, matching [`PublicSessionList`](#publicsessionlist). `[Rubric §11, Security]` and `[Rubric §26, Front-End Security]`.
  5. **Offset paging can repeat a row, so appends are de-duplicated and the end is detected.** `_loadedSpeakerIds` (`:62`) records every id shown, and `AppendNewSpeakers` (`:231-244`) adds only unseen speakers, lazily, so a repeat inside one page is skipped too (the cards are keyed by id, and a repeat would render two siblings with one key). Paging still advances by page number; `EndReached` (`:82`) is set when an append fetched a short page yet added nothing (`:280-282`), and `HasMoreSpeakers` (`:95`) includes `!EndReached`, so the sentinel stops instead of re-requesting empty pages forever while `MobileTotalItems` still counts rows the shifting window skipped. `[Rubric §29, Resilience & Business Continuity]`.
  6. **"No speakers found." is withheld while a reset is still resolving scope.** `_resetInFlight` (`:75`) starts `true`, is set again by every reset (`:194`), and is cleared in the `finally` only by the reset of the current generation (`:217-224`). A reset resolves the event scope, with retries, before the base's loading flag flips, so without it the empty state would flash during that gap. For the same ordering reason `FetchCurrentPageAsync` first awaits `WaitForEventsAsync()` (`:139`): the viewport subscription can fire a reset right after first render, before initialization's event load has finished. The same flag also covers the server prerender: `LoadSpeakersAsync` returns immediately when `!RendererInfo.IsInteractive` (`:186-189`), because the base's state write navigates and throws during prerender, which would bake "Error loading Speakers." into the prerendered HTML; instead the prerender shows the loading state and the interactive render loads the cards. The doc calls this a stopgap until the framework guards that write itself (`:178-182`). `[Rubric §24, Forms, Validation & UX Safety]`.
- **Walkthrough**
  - `CardsPerPage = 12` (`:35-36`) is assigned to the base's `MobilePageSize` in the constructor (`:38`), with the reasoning on the constant: a multiple of 2, 3 and 4 so a full chunk fills whole rows at every breakpoint. `[Rubric §22, Responsive & Cross-Browser]`.
  - `HasMoreSpeakers` (`:95`) is true exactly while pages remain unfetched (and the end has not been detected), and that is exactly when the sentinel renders (`PublicSpeakerList.razor:135-149`, comment at `:133-134`), so the trigger and the condition cannot disagree; the markup comment notes that the sentinel's absence *is* the "everything is loaded" signal, for the reader and for the tests.
  - `OnInitializedAsync` (`:103-109`) awaits the base first, because the base starts the events load before its own first await so the default event filter is resolved before the first speaker fetch, then runs `LoadSpeakersAsync`.
  - `FetchCurrentPageAsync` (`:135-169`) delegates to the base's `LoadMobileDataAsync` (`DataGridListPageBase.cs:1577`) with a fixed `FullName` ascending sort; `ApplyFilters` (`:315-320`) emits `FullName contains` plus the base's `ApplyEventFilter` (`:319`, `EventFilteredListPageBase.cs:216`), which travels as the **virtual** `EventId` filter key that the speakers endpoint resolves through the EventSpeaker and SessionSpeaker joins, since a Speaker row has no `EventId` column (class doc, `:19-20`).
  - `OnMobileDataRequestedAsync` (`:298`) is the base's breakpoint-change hook (`DataGridListPageBase.cs:1999`, invoked at `:396` and `:419`), overridden here to restart the accumulation rather than fetch one replacement page.
  - `RetryLoadAsync` (`:295`), `OnSearchChanged` (`:307-311`, a non-`async` method returning the reset task), `ReloadForEventFilterAsync` (`:313`) and `OnRestoredStateAppliedAsync` (`:304-305`) all funnel through `LoadSpeakersAsync` (`:184-225`), which is the single reset entry point. The last is the late-restore hook (M245, doc at `:300-303`): the page has no data grid for the base to reload, so a search or event restored from sessionStorage after first render (a new circuit) reloads the cards here when `needsReload` is true.
  - `Initials` (`:322-330`) builds the no-photo avatar text with spans, tolerating a blank first or last name; `HasSocialLinks` (`:332-336`) hides the social row when a speaker supplied none.
- **Why it's built this way**: attendees browse "the speakers at this conference", not a lifetime roster, so the default filter is the primary behavior and the picker is the privileged exception; and a directory of faces reads better as an endless wall of cards than as a pager. The class doc adds one more deliberate omission (`:29-31`): category chips are absent because the paged endpoint is called with `includeChildren=false`, so `SpeakerCategoryItems` is empty on this DTO and asking for them would enlarge the payload.
- **Where it's used**: the `/conference/speakers` route (`PublicSpeakerList.razor:1`, matching `ConferenceRoutePaths.PublicSpeakers` at `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/ConferenceRoutePaths.cs:51`); cards navigate to [`PublicSpeakerDetail`](#publicspeakerdetail).
- **Caveats / not-in-source**: the join-based resolution of the virtual `EventId` filter is asserted by the class doc comment; the resolution itself lives in the Conference API. A restored mobile page number is deliberately ignored (class doc, `:27-28`), so a reader returning to this page starts at page 1 rather than at the scroll depth they left.


---
[⬅ ADC Conference - API, gRPC Contracts & Service Host](group-20-conference-api-grpc.md)  •  [Index](00-index.md)  •  [ADC Engagement Module (Session Bookmarks) ➡](group-22-engagement-module.md)
