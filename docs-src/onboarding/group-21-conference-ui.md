# 21. ADC Conference - UI

**What this chapter covers.** This is the **consumer half** of the "write-once UI, render everywhere" story ([primer §2](00-primer.md#2-architectural-styles-this-codebase-commits-to)): the Blazor pages, page-local collaborators, and per-entity HTTP services that turn the Conference REST surface ([G20](group-20-conference-api-grpc.md)) into the screens an organizer, a content editor, a speaker, or an attendee (signed in or anonymous) actually touches. Everything here lives in the per-module Razor Class Library `MMCA.ADC.Conference.UI` (under `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/`, the path every `File` citation below is relative to), which, like every consumer UI, assembles the reusable primitives taught in [G15 (Common UI Framework)](group-15-common-ui-framework.md) into concrete pages. There is very little new *infrastructure* here: the value is in seeing how a fifteen-area feature surface (events, sessions, speakers, conference categories and their items, questions, rooms, sponsors, partners, activities, session materials, feedback moderation, public browsing, session selection, feature flags, and the conference landing page) is *composed* from the framework's list-page base, typed HTTP service base, validation bridge, device-capability abstractions, and module system. The headline lens is `[Rubric §18, UI Architecture & Component Design]`, which assesses component reuse, separation of presentation from data access, and a coherent composition model. Because the same Razor components compile into the Blazor Server, WebAssembly, and .NET MAUI hybrid heads, this one library renders the conference across web, Android, iOS, macOS, and Windows with no per-platform reimplementation. `[Rubric §22, Responsive & Cross-Browser/Device]`.

Folders follow the workspace's feature-by-folder rule with a technical root: pages live under `Pages/<Aggregate>/` (`Pages/Events/`, `Pages/Sessions/`, `Pages/Partners/`, with the anonymous family nested one level deeper as `Pages/Public/<Aggregate>/`) and services under `Services/<Aggregate>/`, so a citation's folder names the feature area it belongs to.

## The layering inside the UI: a page never touches HttpClient

Each page but one is a `.razor` + `.razor.cs` code-behind pair (`FeatureFlagList` is markup only: a route and an Organizer gate around Common's `FeatureFlagAdmin`), and a page that needs data depends on a *UI service interface*, never on `HttpClient` and never on the API's internals. The ten CRUD-shaped entities (events, sessions, speakers, conference categories, category items, questions, rooms, sponsors, partners, activities) each get a service deriving from Common's [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype) and exposing the [`IEntityService<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype) contract: [`EventService`](#eventservice), [`SessionService`](#sessionservice), [`SpeakerService`](#speakerservice), [`ConferenceCategoryService`](#conferencecategoryservice), [`CategoryItemService`](#categoryitemservice), [`QuestionService`](#questionservice), [`RoomService`](#roomservice), [`SponsorService`](#sponsorservice), [`PartnerService`](#partnerservice), and [`ActivityService`](#activityservice) (`Services/Events/EventService.cs`, `Services/Sessions/SessionService.cs`, `Services/Speakers/SpeakerService.cs`, `Services/Categories/ConferenceCategoryService.cs`, `Services/Categories/CategoryItemService.cs`, `Services/Questions/QuestionService.cs`, `Services/Rooms/RoomService.cs`, `Services/Sponsors/SponsorService.cs`, `Services/Partners/PartnerService.cs`, `Services/Activities/ActivityService.cs`). They inherit `GetAllAsync`/`GetPagedAsync`/`GetByIdAsync`/`AddAsync`/`UpdateAsync`/`DeleteAsync` and write only what differs: the handful of bespoke verbs the conference *adds*, and the few inherited writes it overrides. Five add nothing at all: `ActivityService`, `SponsorService`, `PartnerService`, `SessionService`, and `QuestionService` are fourteen-line files whose entire job is to bind an endpoint name to a DTO and an identifier alias, and their interfaces ([`IActivityUIService`](#iactivityuiservice) at `Services/Activities/IActivityUIService.cs`, [`ISponsorUIService`](#isponsoruiservice) at `Services/Sponsors/ISponsorUIService.cs`, [`IPartnerUIService`](#ipartneruiservice) at `Services/Partners/IPartnerUIService.cs`, and siblings) are equally empty extensions of the generic contract.

Three services show where extension goes. `EventService` layers `PublishAsync`, `UnpublishAsync`, `RefreshFromSessionizeAsync`, and `RefreshFromSessionizeWithCodeAsync` onto the inherited CRUD (`Services/Events/EventService.cs`). The first two are POSTs to `[Idempotent]` endpoints, so each sends an `Idempotency-Key` minted once per call (the argument is evaluated before the retry pipeline runs, so every attempt states the same key and a retry after a lost response replays the stored answer), and each carries the loaded row version as an `If-Match` header built by [`ConcurrencyETag`](group-08-auth.md#concurrencyetag), so a publish races against a concurrent edit at the API rather than in the browser. The Sessionize refresh deliberately sends *no* key, so one click is exactly one POST: the server never stores a failed answer for replay and stamps its refresh throttle before calling Sessionize, so a keyed retry after a 503 would run the handler again, hit that throttle, and replace the real failure with "throttled". The fourth is a small orchestration worth reading: an edited Sessionize code has to be persisted *before* the import runs (the import reads the code off the stored event), and the import rewrites the event's children and refresh stamp, so the method persists, imports, reloads, and hands back both halves as one [`SessionizeRefreshOutcome`](#sessionizerefreshoutcome) (`Services/Events/SessionizeRefreshOutcome.cs`). The import has already committed by the time the reload runs, so a failed reload travels *inside* a successful outcome rather than failing it. That is the recurring shape: one call, one [`Result`](group-01-result-error-handling.md#result), one failure branch for the page. `RoomService` *overrides* `AddAsync` to reshape the POST body, because the API's `AddRoomRequest` contract names the key `RoomId` while the DTO calls it `Id`, and it sends a default id as `null` so the handler allocates one rather than reading an explicit 0 as a client-chosen id (`Services/Rooms/RoomService.cs`). The override keeps the base's `Idempotency-Key`, because the endpoint is `[Idempotent]` and the server allocates the id: without a key the create is never retried after a lost response, and a manual retry lands a second room. It adds a two-argument `DeleteAsync` that passes the owning event on the query string, and the two room check-in code verbs, a read and a keyed rotate that names the event the same way. `SpeakerService` adds `LinkUserAsync`/`UnlinkUserAsync` for binding a speaker record to an identity account (`Services/Speakers/SpeakerService.cs`). `EventService` and `SpeakerService` also override the inherited `AddAsync`/`UpdateAsync`/`DeleteAsync`, and only to drop this scope's memoized lookup once a write succeeds: the organizers who write bypass the server's output cache, so a kept client memo would be the only staleness they could see. `CategoryItemService` and `ConferenceCategoryService` make the same three overrides for the category-item lookup, the second because that lookup carries each item's category title and a deleted category takes its items with it. Publish and unpublish invalidate the event lookup the same way, and a Sessionize refresh drops the speaker and category-item lookups as well, because the import rewrites speakers and categories.

Nothing in this layer throws for a server answer. Every call funnels through the framework's [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor) and [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader), so a transport fault and a `ProblemDetails` body both arrive as a failed `Result` with a typed error the page can branch on (`Services/Speakers/SpeakerLookupService.cs`, `Services/Events/EventLookupService.cs`, and `Services/Sessions/Selection/SessionSelectionService.cs` all show it). `[Rubric §3, Clean Architecture]` and `[Rubric §9, API & Contract Design]`: the page binds to a DTO contract ([`EventDTO`](group-17-conference-domain.md#eventdto), [`SessionDTO`](group-17-conference-domain.md#sessiondto), [`SpeakerDTO`](group-17-conference-domain.md#speakerdto), [`SponsorDTO`](group-17-conference-domain.md#sponsordto), [`ActivityDTO`](group-17-conference-domain.md#activitydto)) plus an interface, and the wire envelope is the uniform [`PagedCollectionResult<T>`](group-01-result-error-handling.md#pagedcollectionresultt) / [`CollectionResult<T>`](group-01-result-error-handling.md#collectionresultt) the API returns for the collection reads of those ten entities (a by-id read answers the bare DTO).

## The list pages: two bases, one recipe

Twelve list screens hang off [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto), which supplies server-side paging against `MudDataGrid<T>`, cancellation lifecycle, loading and load-failed state, filter and sort extraction from MudBlazor's `GridState<T>`, toast error surfacing, saved page/rows-per-page/scroll restoration, and the viewport detection and page fetchers with which a page swaps the grid for a [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem). Five derive from it directly (the public session list resolves its event scope through its own collaborators, described below): [`EventList`](#eventlist), [`QuestionList`](#questionlist), [`ConferenceCategoryList`](#conferencecategorylist), [`PublicEventList`](#publiceventlist), and [`PublicSessionList`](#publicsessionlist) (`Pages/Events/EventList.razor.cs`, `Pages/Questions/QuestionList.razor.cs`, `Pages/Categories/ConferenceCategoryList.razor.cs`, `Pages/Public/Events/PublicEventList.razor.cs`, `Pages/Public/Sessions/PublicSessionList.razor.cs`). An organizer page reduces to overriding `Title`, `GridRef`, `MobileListRef`, and `SaveFilters`/`RestoreFilters`, and supplying a `LoadServerData` delegate that reads through its service's `GetPagedAsync`, with delete-and-confirm delegated to the shared [`ListPageActions`](group-15-common-ui-framework.md#listpageactions) helper.

The other seven list pages scope their rows to one conference event, and *that* repetition earned its own ADC-local base: [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) (`Pages/Common/EventFilteredListPageBase.cs`), used by [`SessionList`](#sessionlist), [`RoomList`](#roomlist), [`SpeakerList`](#speakerlist), [`SponsorList`](#sponsorlist), [`PartnerList`](#partnerlist), [`ActivityList`](#activitylist), and [`PublicSpeakerList`](#publicspeakerlist) (`Pages/Sessions/SessionList.razor.cs`, `Pages/Rooms/RoomList.razor.cs`, `Pages/Speakers/SpeakerList.razor.cs`, `Pages/Sponsors/SponsorList.razor.cs`, `Pages/Partners/PartnerList.razor.cs`, `Pages/Activities/ActivityList.razor.cs`, `Pages/Public/Speakers/PublicSpeakerList.razor.cs`). It injects [`IEventLookupService`](#ieventlookupservice) and a `TimeProvider`, starts the event load before the first `await` of `OnInitializedAsync` and exposes it as `EventsLoadTask` (armed through `BeginEventsLoad`) because the grid's first `ServerData` call can race ahead of initialization, and closes that race in one place: it overrides Common's `OnBeforeFetchAsync` hook so every fetch the base runs, each grid loader and each mobile page fetcher, awaits `WaitForEventsAsync` before its filter callback reads the selected event, which leaves a derived page only `ApplyEventFilter` to add the selection to its outgoing filter set. The load itself, `LoadEventsAndResolveDefaultAsync`, is callable again on retry, so re-running it heals a transient lookup failure. It *seals* `SaveFilters`/`RestoreFilters` and hands pages `SavePageFilters`/`RestorePageFilters` instead, so the `eventId` half of the saved state is written once, with the explicit `"all"` sentinel that distinguishes a deliberate clear from no saved state at all. Default resolution is one method: a restored id that still exists wins, a dangling one falls back to the live-or-next event computed by [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector) against the clock read through the injected `TimeProvider`, and a page whose scope is *locked* is always pinned to that computed default (the property is `EventFilterIsUserControlled`, which `PublicSpeakerList` overrides so that only privileged readers choose). Three details are worth internalizing. The event picker renders only once the component is interactive and there is more than one event to choose: an SSR prerender would paint a fully formed picker into static HTML whose clicks are silently swallowed until the interactive runtime attaches, which under InteractiveAuto's WebAssembly leg is a whole runtime boot later. A failed lookup is remembered rather than swallowed, together with its errors, so a page that must fail closed can branch instead of falling through to an unscoped query, and can answer its fetch with that failure so the grid words the mapped HTTP text rather than a generic load error. And the prerender does not wait out an outage: the lookup runs through [`PrerenderLookupBudget`](#prerenderlookupbudget) (`Pages/Common/PrerenderLookupBudget.cs`), which bounds it only while the component is not yet interactive. Unbounded, the read is limited only by the API client's 90-second `HttpClient.Timeout` and the shared read retry, so during a Conference outage a first visit could wait a minute or more for the server to answer the page. The budget is five seconds on the injected clock; the lookup is also wrapped in `WaitAsync`, because a lookup that shares an in-flight memoized fetch may not observe the token itself; and an expiry answers a failure carrying the client timeout's own error code (`HttpResultExecutor.TimeoutErrorCode`), so the grid words it like any other timeout while the interactive render looks the events up again. The public session list's event catalog runs its events read through the same budget (`Pages/Public/Sessions/PublicSessionEventCatalog.cs`). `[Rubric §19, State Management & Data Flow]` and `[Rubric §23, Front-End Performance & Rendering]`.

Whether that event filter needs any translation at all depends on the entity. `PartnerList` is the simplest case in the family: `EventId` is a real Partner column, so the filter goes straight through the generic filter pipeline with no virtual-key resolution, and the page reduces to a title, a grid reference, a search box saved through `SavePageFilters`/`RestorePageFilters`, and a localized type column (`Pages/Partners/PartnerList.razor.cs`). [`ActivityList`](#activitylist) is the same shape (`Pages/Activities/ActivityList.razor.cs`). The speaker lists are the hard case: a speaker's event association travels through join tables, so their event filter is a *virtual* key resolved server-side (`Pages/Public/Speakers/PublicSpeakerList.razor.cs`).

Two public lists deliberately opt out of the grid entirely. [`PublicSponsorList`](#publicsponsorlist) and [`PublicActivityList`](#publicactivitylist) are plain `ComponentBase` pages (`Pages/Public/Sponsors/PublicSponsorList.razor.cs`, `Pages/Public/Activities/PublicActivityList.razor.cs`), because a sponsor roster and a social programme are bounded (both cap the fetch at 200 rows) and render as tier-grouped logo cards and a chronological programme rather than a sortable table, so each fetches one page and orders it in memory. `PublicSpeakerList` splits the difference: it keeps the base class's page-based mobile fetch path but *appends* each page to an accumulating list and hangs Common's `InfiniteScrollSentinel` below its card grid, twelve cards per chunk so a full chunk fills whole rows (`Pages/Public/Speakers/PublicSpeakerList.razor.cs`).

## Detail pages, form models, and one declaration of the rules

The organizer detail pages have no ADC-local base: all nine inherit Common's [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype) from markup, and that base owns the whole view, edit, save, and delete script. It loads the record named by the route id, opens the editor, saves (validate the form, run the page's own check, send the update, read the record back, adopt it), deletes, and returns to the list. A page supplies the parts that differ: its `Service`, `Localizer`, and `ListPath`, the record's display name (`NameOf`), and the two directions of its form model (`LoadEditModel`, `ApplyEdit`). It overrides an optional hook only when it needs one: `EventDetail` checks its date range in `CheckEdit`, `SessionDetail` and `ActivityDetail` check their schedule window there, `RoomDetail` and `QuestionDetail` turn `IncludeChildren` off, and `RoomDetail` replaces `SendDeleteAsync` because a room delete also names its owning event. Underneath sits [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase), which owns the state every detail page needs: a [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard) so an old load cannot overwrite a newer one, the [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate) (loading, loaded, not found, failed), and `IsEditing`/`IsDirty` with the `BeginEdit`/`EndEdit` transitions that keep the dirty flag from being left set behind a closed editor. The page-scoped cancellation token and its dispose pattern come from [`CancellablePageBase`](group-15-common-ui-framework.md#cancellablepagebase) below that. The nine are [`EventDetail`](#eventdetail), [`SessionDetail`](#sessiondetail), [`SpeakerDetail`](#speakerdetail), [`ConferenceCategoryDetail`](#conferencecategorydetail), [`RoomDetail`](#roomdetail), [`QuestionDetail`](#questiondetail), [`SponsorDetail`](#sponsordetail), [`PartnerDetail`](#partnerdetail), and [`ActivityDetail`](#activitydetail). The three public detail pages, for an event, a session, and a speaker, never edit, so they inherit `DetailPageBase` directly. The create pages inherit Common's [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase), whose `SubmitAsync` owns the matching submit script. In both families the dirty flag feeds Common's `UnsavedChangesGuard` directly. `[Rubric §24, Forms, Validation & UX Safety]`.

All nine also share one answer for the moment after a write: Common's [`CommittedWriteReload`](group-15-common-ui-framework.md#committedwritereload), which `EditableDetailPageBase` holds privately, so a page gets the behaviour by inheriting. It covers a write the server committed whose follow-up reload then fails (a timeout, an open circuit, a transient 5xx): the write is done, so the page leaves edit mode and says it saved, but it still holds the record and row version from before the write. `TryAdopt` takes the reload's `Result`, adopting the refreshed record on success and otherwise marking the page stale and raising the page's localized "saved, but not refreshed" warning (`Snackbar.SavedRefreshFailed`) instead of reporting the write as failed. `EnsureCurrentAsync` runs before the next edit or write: a page that is not stale gets its held record back unchanged, while a stale page re-reads the record so the form shows, and the write posts, what the server holds, rather than a row version the API refuses with 409 or 412 until a manual page reload; a failed re-read is reported through the page's toast and localizer and the page stays stale. `EventDetail` adopts through it on three write paths: the inherited save, a publish-state change with its own stale message, and the Sessionize refresh, whose reload arrives inside the `SessionizeRefreshOutcome` (`Pages/Events/EventDetail.razor.cs`). Two components that are not detail pages hold an instance of their own: [`ConferenceCategoryItemsPanel`](#conferencecategoryitemspanel) and [`SpeakerDashboard`](#speakerdashboard). `[Rubric §29, Resilience]`.

Editable fields are not loose page state. Each entity declares an abstract **form model** carrying its DataAnnotations, and the create page and the detail page's inline editor each bind a sealed subclass of it: [`EventFormModel`](#eventformmodel) with [`EventCreateModel`](#eventcreatemodel) and [`EventEditModel`](#eventeditmodel) (`Pages/Events/EventFormModel.cs`, `Pages/Events/EventCreateModel.cs`, `Pages/Events/EventEditModel.cs`), and the same triad for sessions, speakers, rooms, questions, sponsors, partners, activities, and conference categories ([`SessionFormModel`](#sessionformmodel) `Pages/Sessions/SessionFormModel.cs`, [`SpeakerFormModel`](#speakerformmodel) `Pages/Speakers/SpeakerFormModel.cs`, [`RoomFormModel`](#roomformmodel) `Pages/Rooms/RoomFormModel.cs`, [`QuestionFormModel`](#questionformmodel) `Pages/Questions/QuestionFormModel.cs`, [`SponsorFormModel`](#sponsorformmodel) `Pages/Sponsors/SponsorFormModel.cs`, [`PartnerFormModel`](#partnerformmodel) `Pages/Partners/PartnerFormModel.cs` with [`PartnerCreateModel`](#partnercreatemodel) `Pages/Partners/PartnerCreateModel.cs` and [`PartnerEditModel`](#partnereditmodel) `Pages/Partners/PartnerEditModel.cs`, [`ActivityFormModel`](#activityformmodel) `Pages/Activities/ActivityFormModel.cs`, [`ConferenceCategoryFormModel`](#conferencecategoryformmodel) `Pages/Categories/ConferenceCategoryFormModel.cs`). The speaker's own profile editor on the dashboard gets a model of its own, [`SpeakerProfileEditModel`](#speakerprofileeditmodel), carrying the six fields a speaker may edit under the same caps and absolute-URL rule the organizer form applies to them, so a malformed link is refused on the client instead of only by the API (`Pages/Speakers/SpeakerProfileEditModel.cs`). The rules live once: the MudForm fields bridge to the annotations through Common's [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) so an annotated field takes its `Required` flag and its `RequiredError` key from the model instead of declaring a second copy of the rule (a picker or a select that binds no annotated property, such as the event dates or the event picker, states its own in markup), the length caps come from the DTO's own constants (the Sessionize code is the one exception: its cap is `SessionizeCodeFormat.MaxLength`), and every `ErrorMessage` is a resource key resolved by the localizing [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator) ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)). `PartnerFormModel` is the compact worked example: its four text rules take their caps from `PartnerDTO.NameMaxLength`, `DescriptionMaxLength`, `LogoUrlMaxLength`, and `WebsiteUrlMaxLength`, the missing-value key is a single `const` shared by the model's `[Required]` and the field's `RequiredError` affordance so the two can never drift, the two URL fields carry Common's `AbsoluteUrl` rule, and the one enum field defaults to `PartnerType.Community` on the stated rationale that, unlike a sponsorship tier, a partner type carries no commercial weight. The subclasses own the direction of travel, plus the little that only a create page needs (`EventCreateModel` opens on the `America/New_York` time zone, and `QuestionCreateModel` carries the target entity and the question type, which an edit keeps as loaded): `EventCreateModel.ToNew()` always builds the posted DTO as an unpublished draft, because publishing is a separate gesture on the detail page, while `EventEditModel.LoadFrom(source)` copies the loaded event into the editor in one call and `ToUpdated(source)` writes the edited values over the identity, row version, and published state that were loaded. Because both pages bind the same `EventFormFields.razor` component to an instance of the same base, a value the create page accepts is a value the detail page accepts. `[Rubric §1, SOLID]` and `[Rubric §15, Best Practices & Code Quality]`. The inline form that adds a category item, which has no create page to mirror, follows the same discipline: [`ConferenceCategoryItemEditModel`](#conferencecategoryitemeditmodel) declares that form's rules against `CategoryItemDTO`'s own length constant (`Pages/Categories/ConferenceCategoryItemEditModel.cs`), while the row that edits an existing item states its name rule in the markup and the code-behind (`Pages/Categories/ConferenceCategoryItemsPanel.razor`).

Two of the event form's fields carry a **client rule written in this library that mirrors the server's**, so the form gives the verdict the API would rather than sending the user on a round trip to be refused. [`IanaTimeZoneAttribute`](#ianatimezoneattribute) resolves the typed identifier with the non-throwing `TimeZoneInfo.TryFindSystemTimeZoneById` (`Pages/Events/IanaTimeZoneAttribute.cs`), the non-throwing form of the lookup the server's rule performs, and .NET resolves IANA ids with it on the Blazor Server host, the WebAssembly head, and the MAUI heads (it also accepts a Windows zone id where the runtime can map one, on both sides); a typo such as `America/New York` would pass every length rule, and the time zone is the one field on that form where the refusal is not obvious from the value. [`SessionizeCodeAttribute`](#sessionizecodeattribute) calls the *shared* `SessionizeCodeFormat.IsValid` from the module's Shared project rather than restating the charset (`Pages/Events/SessionizeCodeAttribute.cs`), because that charset is a security control and not a cosmetic one: the import resolves a relative URI from the stored code, so a value carrying a slash or a colon could redirect the import to a foreign host, and a client copy that drifted from the server's would be worse than no client rule at all. Both rules pass on null, empty, and whitespace, leaving presence to `[Required]` so a blank required field shows one message instead of two, and both emit `ErrorMessage` unchanged rather than formatting it, which is exactly what lets a model declare a resource key there and have the localizing validator resolve it. `[Rubric §24, Forms, Validation & UX Safety]`.

## Container and presentational split, and page-local collaborators

The behaviour-heavy screens do not keep everything in one code-behind: the page stays the *container* (data fetching, filter and paging state) and hands rendering to *presentational* children that receive parameters and raise callbacks. `PublicSessionList` is the fullest example, splitting into [`PublicSessionListFilterBar`](#publicsessionlistfilterbar) (privileged event picker or locked chip, debounced title search, room picker, All Sessions / My Schedule toggle, share action, `Pages/Public/Sessions/PublicSessionListFilterBar.razor.cs`) and [`PublicSessionListView`](#publicsessionlistview) (the mobile card list, the desktop grid, and the inline bookmark stars, whose toggles it writes itself through the bookmark service the page passes in, `Pages/Public/Sessions/PublicSessionListView.razor.cs`), which exposes `Grid` and `MobileList` back to the page so the base class can reload whichever layout is active. A looser form of the split, in which the panel sends its own writes, shows up on the category detail page via [`ConferenceCategoryItemsPanel`](#conferencecategoryitemspanel), which owns the item table and its inline add/edit rows and hands the reloaded aggregate back through `CategoryChanged` (`Pages/Categories/ConferenceCategoryItemsPanel.razor.cs`), and on the speaker detail page via [`SpeakerCategoryItemsPanel`](#speakercategoryitemspanel) (`Pages/Speakers/SpeakerCategoryItemsPanel.razor.cs`). The selection dashboard uses the strict form, with [`SessionSelectionSpeakerOverlap`](#sessionselectionspeakeroverlap) and [`SessionSelectionAiScores`](#sessionselectionaiscores) (`Pages/Sessions/Selection/SessionSelectionSpeakerOverlap.razor.cs`, `Pages/Sessions/Selection/SessionSelectionAiScores.razor.cs`).

A second, quieter move keeps the code-behinds small: pure logic is lifted out into **page-local collaborators**, plain classes beside the page rather than registered services, several of them extracted, as their comments say, to keep the component within the `[Rubric §18]` line budget. [`SessionSelectionDisplay`](#sessionselectiondisplay) holds the locality-tier checks the dashboard shares with its speaker section, and the score colors and filter predicates its two children share (`Pages/Sessions/Selection/SessionSelectionDisplay.cs`); [`SessionStatusDisplay`](#sessionstatusdisplay) holds the one status-to-color map for session status chips, shared by the organizer session list and the selection dashboard's children, and the one localized status label, which the organizer and public session detail pages read too, so those pages word a status the same way, while the dashboard's own status filter lists the stored values (`Pages/Sessions/SessionStatusDisplay.cs`); [`SessionSelectionFilters`](#sessionselectionfilters) holds the five bound filter values and the option lists derived from the loaded board (`Pages/Sessions/Selection/SessionSelectionFilters.cs`, with the projection in [`SessionSelectionFilterOptions`](#sessionselectionfilteroptions) at `Pages/Sessions/Selection/SessionSelectionFilterOptions.cs`); [`PublicSessionListFilterState`](#publicsessionlistfilterstate) translates that page's filters to and from the persisted string map (`Pages/Public/PublicSessionListFilterState.cs`), and four more classes beside that page hold its event catalog, its bookmark state, its event-scope retry, and its overlapping grid loads (the public rendering section below walks them); [`PublicScheduleRoomOptions`](#publicscheduleroomoptions) builds the room picker out of events the page already loaded, so narrowing by room costs no extra fetch, and re-validates the active room against the newly scoped list rather than leaving a filter that matches nothing (`Pages/Public/PublicScheduleRoomOptions.cs`); [`SessionLookups`](#sessionlookups) caches the session detail page's dictionaries per page instance, re-fetching rooms when the session's event changes (`Pages/Sessions/SessionLookups.cs`); [`SpeakerUserSearch`](#speakerusersearch) runs three parallel lookups (by email, first name, and last name) over [`IEntityService<UserListDTO, UserIdentifierType>`](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype) and unions them into at most ten suggestions, because `GetPagedAsync` ANDs its filters server-side and one call with all three set would return the empty intersection (`Pages/Speakers/SpeakerUserSearch.cs`); and [`ADCHomeContent`](#adchomecontent) holds the landing page's editorial data (`Pages/Home/ADCHomeContent.cs`). All of them are testable without rendering anything. `[Rubric §28, Front-End Testing]` and `[Rubric §14, Testability]`.

## Child-and-join entities: a thin POST/DELETE base

Sessions and speakers own *join* relationships (a speaker added to a session, a category item to a session or a speaker) that the generic CRUD base cannot model, because the write carries a *parent* id. These get three near-identical services ([`SessionSpeakerService`](#sessionspeakerservice), [`SessionCategoryItemService`](#sessioncategoryitemservice), [`SpeakerCategoryItemService`](#speakercategoryitemservice)) over the shared [`ChildEntityServiceBase`](group-15-common-ui-framework.md#childentityservicebase) from `MMCA.Common.UI`. Each Conference join service reduces to supplying its endpoint and adding typed `AddAsync`/`DeleteAsync` wrappers over the base's two verbs (`Services/Common/ChildEntityServices.cs`), and their three interfaces live together in one file (`Services/Common/IChildEntityUIService.cs`). Note how the parent id travels: each add payload names the parent explicitly (`new { SessionId = sessionId, SpeakerId = speakerId }`), and every removal appends its owning aggregate's id through one shared helper, [`ChildEntityDeletePath`](#childentitydeletepath), which builds the `{childId}?{parent}={parentId}` suffix with the parent id escaped. The join controllers remove a row by loading the parent aggregate and asking it to drop the child, and they bind the parent id as a required query value, so a DELETE sent without it is refused with 400 before any handler runs while the UI reports a generic failure.

## Display-enrichment lookups: names the list reads leave out, joined in the UI

The rows a list read returns carry foreign keys rather than names: a sponsor, a partner, or an activity holds only its `EventId`, a session's speaker joins hold only a `SpeakerId`, and the flattened `RoomDTO.EventName` and `SessionDTO.RoomName` are filled only when the read asks for foreign-key navigations, which the list reads here do not. Several pages therefore need a cheap id-to-name map to render speaker names beside a session or an event name beside a room, a sponsor, a partner, or an activity. Three lookup services fill that role, [`SpeakerLookupService`](#speakerlookupservice), [`EventLookupService`](#eventlookupservice), and [`CategoryItemLookupService`](#categoryitemlookupservice) (behind [`ISpeakerLookupService`](#ispeakerlookupservice), [`IEventLookupService`](#ieventlookupservice), and [`ICategoryItemLookupService`](#icategoryitemlookupservice)). Events, speakers, and category items are each read whole through Common's [`PagedReadAll`](group-15-common-ui-framework.md#pagedreadall), which pages the `/paged` endpoint in stable id order with children and foreign keys suppressed until the server's reported total is reached, because a single read truncates silently at the API's 500-row page-size clamp; each page is a GET through [`IdempotentReadRetry`](group-15-common-ui-framework.md#idempotentreadretry). The category titles are the exception: one unpaged read beside the items. The rows fold into a `Dictionary` of lightweight projection records, [`SpeakerInfo`](#speakerinfo), [`EventInfo`](#eventinfo), [`CategoryItemInfo`](#categoryiteminfo), each declared beside its interface. All three memoize their read per scope (one server circuit, or one WebAssembly app instance) for five minutes, the event and speaker TTLs matched to the server-side output-cache policies, through Common's [`ScopedMemo<T>`](group-15-common-ui-framework.md#scopedmemot): concurrent callers within one scope share one in-flight fetch, so the overlapping loads `EventFilteredListPageBase` starts cost one round trip and an attendee moving between the public session list and a session page pays one speaker read rather than one per navigation, and only a successful read is kept, so a failed one is retried on the next call rather than cached. The sibling event reads do not go through this memo: `ADCHome` reads the unpaged events endpoint because it renders `EventDTO` fields the map does not carry, and Engagement's `LiveEventService` keeps its own 60-second memo of the published events. The speaker memo is per scope rather than per process because its payload is role-dependent (BR-239: a privileged caller sees speakers the public projection hides), so it must never be shared across users. For the same reason all three services implement Common's [`IIdentityTransitionParticipant`](group-15-common-ui-framework.md#iidentitytransitionparticipant) and drop the memo on sign-in, on sign-out, and when the server ends the session. Each interface exposes an `Invalidate` that the write services call, and organizers who write bypass the server's output cache, so that drop is what keeps their own edits visible. `EventInfo` is the one projection with a feature-specific field: `SponsorshipPacketUrl` is an *optional* trailing parameter defaulting to `null`, so the many call sites that need only identity and dates do not mention it, and only the public sponsor page reads it (`Pages/Public/Sponsors/PublicSponsorList.razor.cs`). The organizer detail pages use the same map for a plain display concern: `PartnerDetail` shows the owning event's name and falls back to the raw id when the lookup is unavailable, rather than failing the page over a label (`Pages/Partners/PartnerDetail.razor.cs`). This is a client-side join: the UI adds the names from maps it has already read. It does not stand in for the framework's [navigation populators](group-11-navigation-populators.md) ([ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html)), because the Conference module registers none of its own.

The speaker detail page needs two maps together, and gets a composite rather than two nullable caches and two failure branches: [`SpeakerDetailLookupService`](#speakerdetaillookupservice) reads the category items (each already carrying its category title) and the question texts side by side and answers both as a single [`SpeakerDetailLookups`](#speakerdetaillookups) record in one `Result`, reporting the category-item failure first when both reads fail (`Services/Speakers/SpeakerDetailLookupService.cs`). The same "one call, one failure branch" instinct shapes `SessionizeRefreshOutcome` above and `LoadGlobalAsync` on [`SessionLookups`](#sessionlookups) beside the session detail page, which loads the event, speaker, and category-item maps behind one `Result`; the rooms of the session's own event load through a second call, `LoadRoomsAsync`, with its own failure.

## Three feature areas that go beyond CRUD

First, the **speaker self-service dashboard**. [`SpeakerDashboard`](#speakerdashboard) sits behind a plain `[Authorize]` attribute and is gated on the `speaker_id` JWT claim, showing the linked speaker's profile, sessions, and per-session bookmark counts (`Pages/Speakers/SpeakerDashboard.razor.cs`). The sessions are narrowed to the current or next event, resolved through [`IEventLookupService`](#ieventlookupservice) and `CurrentEventSelector`, falling back to all of the speaker's sessions when no event resolves. A speaker is not a privileged reader, so a submission still under review does not appear there, which the empty-state copy names. The page also hosts the speaker's own profile editor over `SpeakerProfileEditModel`, validated through Common's `ModelValidation` and the localizing validator, with the dirty check comparing the edited model against the loaded speaker. It leans on [`SpeakerDashboardService`](#speakerdashboardservice) (behind [`ISpeakerDashboardUIService`](#ispeakerdashboarduiservice) at `Services/Speakers/ISpeakerDashboardUIService.cs`), whose session read pushes the speaker filter server-side onto the virtual `SpeakerId` key, caps the page at 100 rows, and appends a per-call cache-bust parameter so this one read is a guaranteed miss against the shared sessions output cache and a just-made assignment shows immediately, while public list reads keep their cache (`Services/Speakers/SpeakerDashboardService.cs`). Its bookmark counts come back from one batched endpoint rather than one hop per session, and it derives from Common's [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase) so its calls carry the bearer token and run through the shared retry policy. `[Rubric §12, Performance & Scalability]`.

Second, **organizer feedback moderation** (BR-53). [`OrganizerEventFeedback`](#organizereventfeedback) and [`OrganizerSessionFeedback`](#organizersessionfeedback) let organizers review and delete answers through [`OrganizerEventFeedbackService`](#organizereventfeedbackservice) and [`OrganizerSessionFeedbackService`](#organizersessionfeedbackservice) (`Pages/Feedback/OrganizerEventFeedback.razor.cs`, `Pages/Feedback/OrganizerSessionFeedback.razor.cs`, services at `Services/Feedback/OrganizerFeedbackService.cs`, behind [`IOrganizerEventFeedbackUIService`](#iorganizereventfeedbackuiservice) and [`IOrganizerSessionFeedbackUIService`](#iorganizersessionfeedbackuiservice) at `Services/Feedback/IOrganizerFeedbackUIService.cs`). The read is every answer for the one event or session, paged through `PagedReadAll` until the reported total, so the report never aggregates a truncated answer set, and each delete passes the parent id explicitly on the query string to satisfy the controller's binding. The questions the report groups by come through the same pager: [`QuestionUIServiceExtensions`](#questionuiserviceextensions) adds `GetAllForEntityAsync` to [`IQuestionUIService`](#iquestionuiservice), which reads every question of an owning entity type ordered by `Sort` and fails with `PagedReadAll.TruncatedCode` rather than answering a partial list when the pager's runaway guard stops the read (`Services/Questions/QuestionUIServiceExtensions.cs`). Both pages load from `OnParametersSetAsync` rather than `OnInitializedAsync`, remembering the id they last loaded: Blazor reuses the component on a same-route navigation from one report straight to another, so a load that ran only at initialization would keep showing the first report. `[Rubric §11, Security]`: the scoping is server-side and the pages carry `[Authorize(Roles = RoleNames.Organizer)]` (`Pages/Feedback/OrganizerEventFeedback.razor`, `Pages/Feedback/OrganizerSessionFeedback.razor`), not a client-side hide.

Third, **QR self-service**. [`SpeakerQr`](#speakerqr) renders a large code a speaker can hold up at the podium, and **the code itself needs no backend call**: the speaker comes from the `speaker_id` claim and the payload is built locally, so the code is part of the prerendered markup too, although that markup is sent only once the name read below has finished (`Pages/Speakers/SpeakerQr.razor.cs`). The one read is the name printed beside the code, so whoever scans can see whose profile they are about to open: the linked speaker's full name through [`ISpeakerUIService`](#ispeakeruiservice), whose self-read carve-out serves a speaker their own profile even while it is not public, with the account name standing in when that read fails. The payload is always the absolute public URL from Common's [`IPublicLinkBuilder`](group-15-common-ui-framework.md#ipubliclinkbuilder), never the WebView-internal origin, or a code scanned off the MAUI head would open for nobody else. The framework's `QrCodeButton` puts the same capability on five organizer and public pages: public event detail (`Pages/Public/Events/PublicEventDetail.razor`), public session detail (`Pages/Public/Sessions/PublicSessionDetail.razor`), public speaker detail (`Pages/Public/Speakers/PublicSpeakerDetail.razor`), room detail (`Pages/Rooms/RoomDetail.razor`), and sponsor detail (`Pages/Sponsors/SponsorDetail.razor`).

## Session materials, a resource deliberately not shaped as CRUD

Speakers publish the decks, handouts, and links that go with their own sessions, and anyone downloads them from the public session page (ADR-123, speaker session assets). Materials deliberately do **not** get an `IEntityService<,>`. [`ISessionAssetUIService`](#isessionassetuiservice) declares exactly the five operations the API offers, `GetBySessionAsync`, `AddLinkAsync`, `UploadFileAsync`, `UpdateAsync`, and `DeleteAsync` (`Services/SessionAssets/ISessionAssetUIService.cs`), with the rationale recorded on the interface itself: the endpoint has no paged list, no lookup, and no by-id read (an asset is only ever fetched as part of its session's list), and its two creates are separate POST routes with different bodies (JSON for a link, multipart for a file). Declaring only what exists keeps a page from reaching for a CRUD method with no endpoint behind it. The two write bodies sit beside the service as [`SessionAssetLinkRequest`](#sessionassetlinkrequest) and [`SessionAssetUpdateRequest`](#sessionassetupdaterequest) (`Services/SessionAssets/SessionAssetRequests.cs`) rather than being reused from the Application layer, because the UI RCL references the module's Shared project only; neither carries the caller's identity, which the API stamps from the token, so a request body can never claim to be a speaker it is not. `[Rubric §9, API & Contract Design]`.

[`SessionAssetService`](#sessionassetservice) derives from Common's [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase) (`Services/SessionAssets/SessionAssetService.cs`) and is the clearest worked example in this library of **per-verb transport policy**. Adding a link appends a row, so that POST carries an `Idempotency-Key` and keeps the shared retry policy. The file POST carries the key but has no retry at all: a picked file's stream is single-shot (neither a browser file input nor a native picker rewinds), so a second attempt would post an exhausted body. The key is minted per call and the request is sent once, so when a speaker tries again after a failure, that is a new call with a new key and the whole file uploads again. The upload streams straight from the browser file into the multipart body with the cap stated to `OpenReadStream`, because `OpenReadStream` refuses a file larger than its limit and Blazor's default limit is only 500 KB, and the four part names match the controller's `IFormFile` parameter and its `[FromForm]` arguments exactly. The update is conditional (the ADR-035 rule): the edited row version travels as `If-Match` through [`ConcurrencyETag`](group-08-auth.md#concurrencyetag), and a DTO carrying no token sends no header, so the API refuses with 428 rather than overwriting another editor's change. Both the key and the precondition are default headers on a client built once per logical operation, so every retry attempt repeats the value its operation started with (the link POST sends only the key, the update only the precondition). `[Rubric §29, Resilience]`.

Three components make up the UI, and two of them call that service: the panel and the download list. [`SessionAssetsPanel`](#sessionassetspanel) is the management half (`Pages/SessionAssets/SessionAssetsPanel.razor.cs`), a component rather than a page, so the organizer session detail page and a speaker's own dashboard host it by saying only *which* session and *whether* the viewer may manage it. `CanManage` decides only what the panel offers: the right itself is re-checked by the API on every write (the `conference:session-assets:manage` capability, held by role or by a stored grant, or a speaker whose `speaker_id` claim is on the session), so a viewer who reaches a hidden control still gets `SessionAsset.Forbidden`. `[Rubric §11, Security]`. The panel enforces the two limits client-side as courtesy rather than as the rule: the per-session cap closes the add controls and short-circuits both adds (`SessionAssetLimits.MaxAssetsPerSession` is 10), and the size check runs before the post so a speaker does not wait out a whole 50 MB upload on venue wifi to be told no. An API refusal is worded from its machine-readable error *code* through a resource-key table, with one generic sentence for any code the table does not name (a concurrency refusal, a transport fault), so `SessionAsset.UnsupportedFormat`, `SessionAsset.LimitReached`, and `SessionAsset.StorageNotConfigured` each read in the selected language instead of echoing the server's English sentence ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)); `Http.413` is the one transport status in that table, because Kestrel refuses an over-cap body before the friendly check ever runs. And every write funnels through one `MutateAsync` shape: run it; on a refusal, report it and stop; on success, run the caller's own reset, report the success, and reload the list. That reload carries a per-call query parameter so no cache can answer it, and the panel shows the write it just made.

[`SessionAssetComposer`](#sessionassetcomposer) is the "add a material" half, split out of that panel so the panel keeps the list, the writes, and the status region while the composer owns only the draft the speaker is typing (`Pages/SessionAssets/SessionAssetComposer.razor.cs`). It performs no write of its own: a well-formed link is raised on `OnAddLink` with its address already normalized, a refused address is raised on `OnInvalidLinkAddress` so the panel words the refusal in its own single `aria-live` region rather than growing a second one, and a picked file is raised untouched on `OnFileSelected` before any size or format check. The draft is cleared by the *panel* through `ClearDraft` rather than optimistically here, because only the panel knows whether the write actually succeeded and an `EventCallback` cannot report an outcome back to its raiser. One small detail earns its comment: the file input's id is per-instance rather than fixed, because a page can render one panel per session and a duplicated id would point the label at the wrong picker. `[Rubric §18, UI Architecture & Component Design]`.

[`SessionAssetsDownloadList`](#sessionassetsdownloadlist) is the public read-only half, embedded in the public session page (`Pages/SessionAssets/SessionAssetsDownloadList.razor.cs`, hosted at `Pages/Public/Sessions/PublicSessionDetail.razor`). It is anonymous because the list endpoint is, and a reader who cannot see the session gets an empty list rather than a refusal. A load failure here is deliberately silent: the materials are supplementary to the session page, so the section simply does not render rather than raising an alert for something the reader never asked for. A parameter change makes either component reload only when the session id actually changed, and both swallow `OperationCanceledException` from disposal or the InteractiveAuto render-mode transition. The presentation decisions they would otherwise duplicate live once in [`SessionAssetDisplay`](#sessionassetdisplay) (`Pages/SessionAssets/SessionAssetDisplay.cs`): the icon that names an asset by kind and by format so a reader can tell a deck from an archive before clicking, and a byte count split into an amount plus the resource *key* naming its unit, which the caller composes through its own localizer so a Spanish reader reads "1,4 MB". The extension is read off the stored blob name first, because a blob URL can carry a signature query string and taking the extension from that would yield the query rather than the format. `[Rubric §18, UI Architecture & Component Design]` and `[Rubric §27, Internationalization & Localization]`.

## Session-selection decision support, the asynchronous edge

The most behaviour-rich page is the organizer-only [`SessionSelectionDashboard`](#sessionselectiondashboard) (`Pages/Sessions/Selection/SessionSelectionDashboard.razor.cs`), which renders category distribution, speaker overlap, locality breakdown, and AI quality scores (topic relevance, description quality, novelty, and the rest) over an event's session pool via [`SessionSelectionService`](#sessionselectionservice) (`Services/Sessions/Selection/SessionSelectionService.cs`, behind [`ISessionSelectionUIService`](#isessionselectionuiservice)). Every load is stamped with a monotonic **generation** rather than an event id, so switching away from an event and back still discards the first response even though both carry the same id: the generation is snapshotted before the fetch, re-checked before the board is replaced or an error banner is painted, and re-checked again before the spinner is cleared. Filter options are recomputed from the returned [`SessionSelectionDashboardDTO`](group-17-conference-domain.md#sessionselectiondashboarddto) itself. `[Rubric §19, State Management & Data Flow]`.

Scoring is the asynchronous edge. `ScoreSessionsAsync` POSTs to the scoring endpoint under the shared retry policy, with an `Idempotency-Key` minted once per click. The endpoint does not store its answer for replay; what makes a repeated POST cheap is the work it schedules, which takes a per-event claim and skips every session scored since the request was made. Because AI scoring of every eligible session can take minutes, the API does not run the pass inline: [`SessionSelectionController`](group-20-conference-api-grpc.md#sessionselectioncontroller) schedules a [`ScoreEventSessionsInternalCommand`](group-18-conference-application.md#scoreeventsessionsinternalcommand) through the durable [`IInternalCommandScheduler`](group-14-module-system-composition.md#iinternalcommandscheduler) and answers `202 Accepted` with no body once it is queued, so the service reads the status *before* the body reader (which treats a body-less 2xx as a failure) and maps it to a sentinel [`ScoreEventSessionsResultDTO`](group-17-conference-domain.md#scoreeventsessionsresultdto) with `SessionsScored = -1` (`Services/Sessions/Selection/SessionSelectionService.cs`). The page keeps its runs in [`ScoringRuns`](#scoringruns), at most one [`ScoringRun`](#scoringrun) per event. A click records the run together with the scores the board already shows, which become its baseline. The sentinel, and only the sentinel, marks the run accepted and starts a fire-and-forget polling session; every other outcome ends the run at once. The Score button is held while the selected event has a run going, and switching to another event stops the polling but not the run: coming back to the event resumes following it.

The loop itself is factored into three pieces, which is the part worth studying. [`ScorePollSession`](#scorepollsession) runs the polling (`Pages/Sessions/Selection/ScorePollSession.cs`, `RunAsync`), re-reading the cadence through the host on every tick so a bUnit test can shrink it and ending the session, though not the run, as soon as the host reports that a newer load has begun. [`ScorePollHost`](#scorepollhost) is the record of callbacks through which that loop raises its UI side effects: the loop decides when to repaint and which outcome to report, while the rendering, the toasts, and the load guard stay on the component. And [`ScorePollTracker`](#scorepolltracker) is the pure state machine that turns each observation into a [`ScorePollSignal`](#scorepollsignal): keep polling, apply-and-continue, all sessions scored, no new score for longer than one provider call may take, or no scores at all within the zero-progress budget (`Pages/Sessions/Selection/ScorePollTracker.cs`). Its budgets are explicit constants, each with its sizing reason beside it: 225 polls for a 30-minute cap at the 8-second cadence, 5 consecutive fetch failures, 50 zero-progress polls (400 seconds), which must outlast the internal-command poll that picks the run up (60 seconds in production) plus one provider call, and 45 polls with an unchanged count (360 seconds), which must outlast one provider call plus its save. One provider call may take up to five minutes, the `Ai:Timeout` of the Conference service. Neither wait proves that the run ended, so both endings warn that the result is not known yet instead of reporting a failure. Progress counts only scores *this* run wrote: the session receives each already-scored session's `ScoredOn` as a baseline when the run starts and counts against it on every tick. Because the service answers a server error with a failed `Result` rather than an exception, the consecutive-failure budget is fed from the result branch, or a persistently failing endpoint would poll silently to the 30-minute cap and then be reported only as a timeout. `[Rubric §6, CQRS & Event-Driven]` and `[Rubric §29, Resilience]`.

## Public versus authenticated rendering, and the offline-first path

A recurring `[Rubric §11, Security]` pattern: the same conference entity is exposed through *two* page families. Every page under `Pages/Public/` carries an explicit `[AllowAnonymous]`, and the conference reads behind them are output-cached at the API. The management family gates on a capability in markup: each page carries [`[HasPagePermission]`](group-15-common-ui-framework.md#haspagepermissionattribute) with one of the [`ConferencePermissions`](group-17-conference-domain.md#conferencepermissions) (`EventList` names `EventsManage`), so a ContentEditor opens exactly the pages its grant covers. Only the two feedback pages and the feature-flag page name the `Organizer` role. `PublicSessionList` shows the nuance well. It is read-only for anonymous users (BR-43), but an authenticated user gets inline bookmark stars and a My Schedule toggle wired through the *optional* [`ISessionBookmarkUIService`](group-22-engagement-module.md#isessionbookmarkuiservice); because Blazor's `[Inject]` has no optional mode (an unregistered service throws at render), the page declares that dependency as a nullable property and resolves it via `IServiceProvider.GetService`, so it stays null when the Engagement module is disabled (`Pages/Public/Sessions/PublicSessionList.razor.cs`). `[Rubric §7, Microservices Readiness]`. Who counts as privileged is one shared call: [`PublicReadAudience`](#publicreadaudience) awaits the cascaded authentication state and tests it against the privileged-reader list [`ConferenceReadAudience`](group-17-conference-domain.md#conferencereadaudience), degrading a faulted state to the public (least-privileged) audience while letting a cancellation propagate, so an unreadable auth state does not fail this check (`IsPrivilegedReaderAsync` in `Pages/Public/PublicReadAudience.cs`). The public session, speaker, and event lists and the public event page all ask it rather than repeating the check, the session list through its `PublicSessionEventCatalog`; the public speaker page is the exception and tests the same role list itself (`Pages/Public/Speakers/PublicSpeakerDetail.razor.cs`). On the session list, non-privileged readers are always locked to the computed current or next event via [`CurrentEventDefaults`](group-17-conference-domain.md#currenteventdefaults), so a shared privileged URL cannot pin an attendee to a different or unpublished event; when the events fetch failed and no scope resolved, a public reader's session query fails closed instead of running unscoped, and only a privileged reader's resolved event choice is persisted at all (`Pages/Public/PublicSessionListFilterState.cs`).

`PublicSessionList` itself stays a container by handing its state to four page-local collaborators beside it, each kept out of the page for the code-behind size convention (`Pages/Public/Sessions/PublicSessionList.razor.cs`). [`PublicSessionEventCatalog`](#publicsessioneventcatalog) loads the reader's audience, the events with their rooms, and the speaker lookup, resolves the default event, rescopes the room picker, and adds the title, event, and room filters to every query, while the page keeps only the toasts (`Pages/Public/Sessions/PublicSessionEventCatalog.cs`). Its two data reads overlap instead of running back to back: the speaker lookup starts before the events read is awaited, and when the events read fails the speaker result is discarded, because it only labels sessions of events that never loaded, but still observed so a fault cannot surface later as an unobserved task exception. [`PublicSessionBookmarkState`](#publicsessionbookmarkstate) owns who the reader is and which sessions they starred; it starts eagerly from initialization because the grid's first `ServerData` call can race ahead of it, and a failed bookmark read in My Schedule mode is re-issued once and then surfaced as an error rather than as an empty schedule (`StartLoad` and `EnsureAsync` in `Pages/Public/Sessions/PublicSessionBookmarkState.cs`). [`PublicSessionEventScope`](#publicsessioneventscope) holds the events lookup the grid loads wait on: each load re-issues a failed lookup at most once, loads that waited on the same failed lookup share one retry, and its `Pending` flag holds the load-failed state (and its Retry button) back while a lookup may still succeed (`Pages/Public/Sessions/PublicSessionEventScope.cs`). And [`NewestLoadTracker<T>`](#newestloadtrackert) answers overlapping grid loads with the *newest* load's result, so a load superseded while it waited on the event scope never hands back its own empty page; its comment says MudDataGrid applies whichever `ServerData` call completes last, but the pinned MudBlazor 9.16.0 already discards a superseded call's result (`Track` in `Pages/Public/Sessions/NewestLoadTracker.cs`). The page also refuses to show a signed-out reader the full programme under a "My Schedule" title: on the interactive pass the `?mine=true` deep link sends them to sign in first, and a restored My Schedule state is cleared once the reader is known to be anonymous; while that redirect is in flight the grid fetch answers an empty page rather than querying. The same shortcut can also arrive on a list that is already open: the page rewrites its URL without `mine` after its first load, so a later tap turns the value from unset to true with no fresh initialization. A fifth small collaborator, [`MyScheduleArrival`](#myschedulearrival), tells that case apart by remembering the last value and whether a first parameter set has been seen, so it reports an arrival only for a later `mine=true` and leaves the fresh load to `OnInitializedAsync` (`Arrived` in `Pages/Public/Sessions/MyScheduleArrival.cs`). The page holds one instance and asks it from `OnParametersSetAsync`, sending a signed-out reader to sign in exactly as a fresh load would, while a signed-in reader is already switched by the filter restore. `[Rubric §19, State Management & Data Flow]` and `[Rubric §18, UI Architecture & Component Design]`.

The single *write* on the public session detail page is extracted into its own component rather than growing the page: [`SessionBookmarkButton`](#sessionbookmarkbutton) is the add-to / remove-from My Schedule toggle for one session, given only a session id and resolving everything else itself, so the page holds no bookmark state at all (`Pages/Public/Sessions/SessionBookmarkButton.razor.cs`). It repeats the optional-dependency move verbatim, resolving the Engagement-owned service through `IServiceProvider.GetService` and no-opping on every action when it is absent, so a deployment without Engagement renders an inert button rather than failing. It also skips its read during SSR prerender, for the same reason the session page skips its lookups there: under InteractiveAuto the interactive instance re-runs `OnParametersSetAsync`, so a prerender read would fetch the reader's bookmarks twice. On that page the guard is a second line of defence, because the prerender pass shows the loading skeleton and the button first renders interactively. `[Rubric §23, Front-End Performance & Rendering]`.

The public event page carries the one piece of third-party embedding in this library, and it is classified rather than trusted. [`VenueMapLinks`](#venuemaplinks) decides whether a stored venue map URL is a Google Maps *embed* link, which Google serves only inside an iframe and which answers "The Google Maps Embed API must be used in an iframe" when opened as a top-level page (`Pages/Public/Events/VenueMapLinks.cs`). The test is deliberately narrow: https only, one of three Google hosts, and either a `/maps/embed` path or a `/maps` path carrying `output=embed`; anything else keeps opening as an ordinary external link (the choice is made in `Pages/Public/Events/PublicEventDetail.razor`). The host allow-list is not cosmetic: the page CSP's `frame-src` has to permit exactly those origins, a coupling recorded next to the array. The companion `BuildSearchUrl` escapes the venue street address into a regular (non-embed) Maps search link, and answers `null` when there is no address to search for, so the affordance is absent rather than dead. The page itself is [`PublicEventDetail`](#publiceventdetail). `[Rubric §11, Security]`.

The offline-first behaviour sits behind an interface rather than in the page. [`IPublicSessionScheduleService`](#ipublicsessionscheduleservice) / [`PublicSessionScheduleService`](#publicsessionscheduleservice) run the live paged query and compose it with the framework's [`OfflineFirstPageSnapshot<TItem>`](group-15-common-ui-framework.md#offlinefirstpagesnapshottitem), keeping the last successful *first* page in the device-local cache so a dead venue network still shows a programme ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html), `Services/Public/IPublicSessionScheduleService.cs`, `Services/Public/PublicSessionScheduleService.cs`). The live path is never altered: the snapshot is consulted only when a fetch of the first page fails while the device reports itself offline, a failure with nothing cached travels on to the grid's own handling unchanged, and the page owns only the "showing cached data" banner it raises through a callback (`Pages/Public/Sessions/PublicSessionList.razor.cs`). The request is built once, so the fallback judges exactly the request a live fetch would send and never answers a My Schedule or narrowed request with the cached programme. Snapshots are keyed per page size and per audience: a privileged reader's wider projection is stored under their own subject id, so it never answers anyone else on the device, while anonymous readers and attendees share one public snapshot (the scope comes from `PublicReadAudience.SnapshotAudienceScopeAsync`). The one other door to the snapshot is a page whose query cannot run because the public scope is unresolved: offline, the cached programme answers before that gate fails the page, since a dead venue network fails the events read too, while online the snapshot never answers. A failed bookmark read goes through the same call but gets no snapshot, because it stops only a My Schedule request, so the page shows the error. A snapshot that belongs to another event is refused when it is read back. One page request is one [`SessionSchedulePageRequest`](#sessionschedulepagerequest), and My Schedule rides it as a set of bookmarked ids that scope the query server-side with an `Id IN (...)` filter rather than over-fetching and filtering in memory; an empty schedule short-circuits before the service is reached, so it can never overwrite the cached programme with nothing.

The rest of the device-capability layer ([G26](group-26-device-capability-layer.md)) shows up as injected interfaces whose web behaviour differs per capability. Haptics and screenshots have no browser implementation, so those calls do nothing on the web heads; sharing and maps do have one. The star toggle fires [`IHapticFeedbackService`](group-26-device-capability-layer.md#ihapticfeedbackservice) (in `PublicSessionListView`, and again in `SessionBookmarkButton`), the filter bar shares a schedule screenshot through [`IScreenshotService`](group-26-device-capability-layer.md#iscreenshotservice) and [`IShareService`](group-26-device-capability-layer.md#ishareservice) (`Pages/Public/Sessions/PublicSessionListFilterBar.razor.cs`), the public activity page opens directions through [`IMapNavigationService`](group-26-device-capability-layer.md#imapnavigationservice) (`Pages/Public/Activities/PublicActivityList.razor.cs`), and `/conference/sessions?mine=true` is a deep link the MAUI head's home-screen quick action targets, which beats the saved page state when present, and is honoured on a list that is already open: the filter restore on the location change switches a signed-in reader to My Schedule, and `MyScheduleArrival` detects the arrival so a signed-out one is sent to sign in. `[Rubric §29, Resilience]` and `[Rubric §22, Responsive & Cross-Browser/Device]`.

## Sponsors, partners, and activities, three feature areas in miniature

The sponsor surface is a compact tour of every pattern above. Organizers manage the roster through [`SponsorList`](#sponsorlist) / [`SponsorCreate`](#sponsorcreate) / [`SponsorDetail`](#sponsordetail): the list is an `EventFilteredListPageBase<SponsorDTO>` that inherits the default-event resolution and persistence wholesale (`Pages/Sponsors/SponsorList.razor.cs`), and the detail page edits every field *except* the owning event, on the stated rationale that moving a sponsorship between events is a create plus a delete (`Pages/Sponsors/SponsorDetail.razor.cs`). Attendees see the same data twice. `PublicSponsorList` resolves the featured event, filters the roster to it, and groups by [`SponsorTier`](group-17-conference-domain.md#sponsortier) ascending (package order) then by `Sort` and name, so the render order is deterministic rather than insertion-dependent (`Pages/Public/Sponsors/PublicSponsorList.razor.cs`); the featured event is chosen among *published* events only, because the events read is unscoped for privileged callers and could otherwise feature a draft, and when the event publishes no packet URL the sponsorship call to action is hidden entirely rather than offering a dead link. [`ADCHome`](#adchome) renders the same roster as a logo strip under the same tier-then-sort-then-name rule, reading it through the typed [`ISponsorUIService`](#isponsoruiservice) with a server-side filter to the featured event, so a second published edition's sponsors cannot bleed onto the landing page (`Pages/Home/ADCHome.razor.cs`), and any failure leaves the strip empty and the call to action standing. The read passes an explicit 200-row roster cap because the paged endpoints default to 10 rows.

**Partners** are the sponsor shape run a second time, and they are the cheapest available proof that the composition is open for extension. The organizer trio is [`PartnerList`](#partnerlist) / [`PartnerCreate`](#partnercreate) / [`PartnerDetail`](#partnerdetail) (`Pages/Partners/PartnerList.razor.cs`, `Pages/Partners/PartnerCreate.razor.cs`, `Pages/Partners/PartnerDetail.razor.cs`) over [`PartnerService`](#partnerservice) behind [`IPartnerUIService`](#ipartneruiservice), an empty extension of the generic CRUD contract (`Services/Partners/PartnerService.cs`, `Services/Partners/IPartnerUIService.cs`). Where sponsors carry a commercial tier, partners carry a `PartnerType` with its own localized label. The list code-behind differs from the sponsor one only in that field. The form and the detail page are smaller: a partner has no social links, booth number, exhibitor flag, or booth QR code. The create page makes the owning event a required field, precisely because the detail page refuses to move a partner afterwards, and pre-selects the current or next event so the common case is one click. That default goes through [`EventInfoDefaults`](#eventinfodefaults), the one `SelectCurrentOrNextId` over `CurrentEventSelector` written against the UI-only `EventInfo` lookup shape (the Shared project's `CurrentEventDefaults` serves `EventDTO` and cannot see `EventInfo`), so the five create pages with an event picker (partner, activity, sponsor, room, and session) choose their default event the same way (`Services/Events/EventInfoDefaults.cs`). On the attendee side, `ADCHome` renders an announced-partners band grouped by type with Community first and each group ordered by `Sort` then name, read through the typed `IPartnerUIService` with the same server-side event filter, and any failure hides the whole band (`Pages/Home/ADCHome.razor.cs`). The whole area takes one nav entry, one route triple, and no line in the module's service registration, for the reason the last section gives.

The activities area (the social programme: pre-conference party, coffee connect, after-party, closing ceremony) repeats the shape with two twists. [`ActivityCreate`](#activitycreate), [`ActivityDetail`](#activitydetail), and [`ActivityList`](#activitylist) are the organizer trio, with the create page defaulting the owning event to the current or next one through `EventInfoDefaults` (`Pages/Activities/ActivityCreate.razor.cs`, `Pages/Activities/ActivityDetail.razor.cs`, `Pages/Activities/ActivityList.razor.cs`). Because `EventId` is a real Activity column, the filter the base class's `ApplyEventFilter` adds needs no virtual-key resolution. The speaker lists call the same `ApplyEventFilter`, but there the server resolves `EventId` as a virtual key through the join tables (`Pages/Public/Speakers/PublicSpeakerList.razor.cs`). `PublicActivityList` renders the same programme chronologically for attendees, ordering by start time, then sort order, then name, so ties are deterministic (`Pages/Public/Activities/PublicActivityList.razor.cs`), and offers the directions affordance for an activity that carries its own off-site venue.

## The landing page

`ADCHome` is the conference front door, shared by the Blazor Server, WebAssembly, and MAUI heads through one adapter beside it: [`ADCHomePageContent`](#adchomepagecontent) implements Common's [`IHomePageContent`](group-15-common-ui-framework.md#ihomepagecontent), naming `ADCHome` as the component the shared `Home.razor` shell renders plus the page title, and each head registers it as a singleton (`Pages/Home/ADCHomePageContent.cs`; registered in `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web.Client/Program.cs`, `MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`). A keynote portrait, when one is set, is served once as a static web asset of this library under `_content/MMCA.ADC.Conference.UI`, the same root the heads already load `adc-ui.css` from, so no head carries its own copy. It reads the events list through the typed [`IEventUIService`](#ieventuiservice), the same contract the organizer pages use, and features the live-or-next published event via `CurrentEventSelector`, while a failed read leaves the page without a featured event; drafts are filtered out client-side, because the endpoint scopes only non-privileged callers to published events and an organizer's read would otherwise feature an unpublished edition (`Pages/Home/ADCHome.razor.cs`). With the sponsor and partner reads going through their typed services as well, the page declares no wire shapes of its own: its dependencies are the three injected UI services, its localizer, and the `TimeProvider` every clock read goes through. Three rendering decisions are worth internalizing. First, during SSR prerender it skips the backend fetches and the timer entirely and renders the static fallback (brand name, no date, no countdown digits), because a server-side call to a cold backend, bounded only by the `APIClient`'s 90-second timeout, would block the prerender and therefore the post-login navigation; on the interactive pass it loads the event, then the sponsor and partner rosters side by side, one round trip instead of two. Second, the countdown ticking (once a minute until 65 minutes remain, then once a second) lives in a child component, `HomeCountdown`, so each tick re-renders only the digits and this page arms only a single one-shot timer for the Live-to-Ended flip, classifying the moment into the [`EventPhase`](#eventphase) enum through `CurrentEventSelector.GetLiveWindowUtc`, the one live window every surface and the server live gate share, with the spring-forward-gap guard applied. Third, there is no fallback date at all: until a featured event is known the phase is `Unknown` and the hero shows no date and no countdown digits, rather than a guessed date that would visibly jump once the real event arrives, and the hero ticketing call to action shows only while the featured event is still ahead and publishes a ticketing URL. `[Rubric §23, Front-End Performance & Rendering]`. The editorial content it renders (the keynote and the twelve-entry track catalog) is held as static data in `ADCHomeContent`, typed by [`KeynoteSpeakerInfo`](#keynotespeakerinfo) and [`ConferenceTrackInfo`](#conferencetrackinfo) (`Pages/Home/ADCHomeContent.cs`). The keynote is nullable and currently unset: the section stays on the page and reads "To be announced" in the name slot rather than keeping a previous edition's speaker, and the portrait path resolves to `null` with it.

## Routes, navigation, and localized strings

The module's own paths are centralized in [`ConferenceRoutePaths`](#conferenceroutepaths), a static catalogue of literal routes and id-parameterized builder methods (`EventDetails(id)`, `PublicSessionDetails(id)`, `SponsorDetails(id)`, `PartnerDetails(id)`, `ActivityDetails(id)`, `EventFeedbackOrganizer(id)`, and so on) typed against the module's identifier aliases and, except for the two speaker-detail builders, formatted culture-invariantly, so every link built from it follows a route change made in one file, while the page's own `@page` literal has to change with it, and so do the copies of the public routes that Engagement.UI (`EngagementRoutePaths` and the feedback pages) and the MAUI head (`AppActionRouteMap`) keep, and the `SignInLinkLandingPath` setting of the Web and MAUI heads (`ConferenceRoutePaths.cs`; a new area adds a list, create, and details triple such as the partner one). Three entries in that file are deliberate duplicates of routes **owned by Engagement.UI**, `SponsorVisitLink`, `RoomCheckInLink`, and `SessionLive`, because Conference.UI must not reference Engagement.UI: the organizer print surfaces need the first two to encode into a QR, and the speaker dashboard links each session to its live page so a speaker can prepare draft polls ahead of the session, and the reasons are recorded in comments beside the three entries. The room link carries the room's check-in code, escaped, as proof of presence. Every room is issued a code when it is created, so the bare link is only a fallback for a room row that has none, and the room page offers its QR code only once it has read the code. `[Rubric §25, Navigation, Routing & Information Architecture]`. The public route `/conference/ai-assistant` is [`PublicAiAssistant`](#publicaiassistant) (`Pages/Public/AiAssistant/PublicAiAssistant.razor.cs`), which tells an attendee how to use the schedule from an AI assistant (ADR-138): the Conference MCP server's URL with a copy button, the setup steps for Claude Desktop, Claude Code, and ChatGPT connectors, the server's six read-only tools in plain words, and the privacy line, anonymous because the MCP endpoint itself is anonymous and serves public schedule data only. The tools are listed as resource keys in the order the server declares them. The URL is configuration (`Mcp:ServerUrl`), never a literal: the Web head forwards it to the WebAssembly client through `/client-config` and the MAUI head embeds the production value, so each environment shows its own gateway's `/mcp`, and the Claude Code command is composed from it with a `<url>` placeholder when it is unset. The copy goes through the device-capability `IClipboardService` with a token tied to the page's lifetime, so a copy that resumes after the reader navigated away sees a cancelled token rather than a disposed source, and a cancelled copy reports nothing. User-facing strings are **not** inline English: every page injects an `IStringLocalizer<TPage>` in its markup (except the feature-flag page, which only wraps Common's `FeatureFlagAdmin`) and resolves labels and snackbar messages through `L["..."]` over co-located `.resx` resource pairs, including enum labels composed as keys (`Pages/Partners/PartnerList.razor.cs`). Where a string is deliberately left untranslated (the conference brand name, a postal address) the code carries an explicit `// i18n: allow` marker with a reason (`Pages/Home/ADCHome.razor.cs`, `Pages/Home/ADCHomePageContent.cs`), and the holder of the English-only editorial content states its exemption in its remarks (`Pages/Home/ADCHomeContent.cs`). `[Rubric §27, Internationalization & Localization]` assesses externalized strings and culture-aware formatting; this area embodies it under [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html), which superseded the single-locale [ADR-011](https://ivanball.github.io/docs/adr/011-single-locale-i18n.html) ([primer §6](00-primer.md#6-the-34-category-architecture-evaluation-lens)).

## How it all plugs into the shell

Two registration types wire the area in. [`ConferenceUIModule`](#conferenceuimodule) implements Common's [`IUIModule`](group-15-common-ui-framework.md#iuimodule) (the front-end counterpart of the [`IModule`](group-14-module-system-composition.md#imodule) back-end contract): it declares the module's twenty [`NavItem`](group-15-common-ui-framework.md#navitem) entries, whose labels are resource *keys* (`Nav.Schedule`, `Nav.Events`, and so on) resolved by the shared NavMenu at render time against the co-located `ConferenceUIModule.resx` pair (`ConferenceUIModule.cs`). Those twenty split three ways. Six public entries come in the order an attendee uses them: Schedule, Speakers, Activities, Sponsors, Event Info (named for what it opens, because a non-privileged reader is redirected to the current event's page), and AI Assistant. Three sit in the signed-in user section: My Schedule, which is the public programme behind the `?mine=true` deep link, plus the two `speaker_id`-claim-gated entries, the dashboard and the speaker's own QR. And eleven are Administration entries: Events, Sessions, Speakers, Session Selection, Sponsors, Partners, Activities, Rooms, Categories, Questions, and Feature Flags. The management entries gate on a `ConferencePermissions` capability rather than a role, the same capability their pages require through `[HasPagePermission]`, so a ContentEditor sees exactly the catalog entries its grant covers and an Organizer sees them all, with `NavItemGuardContractTests` keeping an entry from being looser than its page; the Feature Flags entry names the `Organizer` role as well as the `AdministrationPermissions.ManageFeatures` capability its endpoints check. The module also describes every Administration group of the ADC menu, Conference Day, Program, Attendees and Access, Partners, Setup, and the framework's Notifications last, with the first two expanded, so the whole organizer layout is declared in one place even for the groups other modules fill. The General and My Account entries of ADC's modules carry negative orders so they sort ahead of the entries at the default order 0: the framework's own and the MAUI head's Device Settings. It then exposes its assembly so the host can discover the Razor routes.

The companion [`DependencyInjection`](#dependencyinjection) extension `AddConferenceUI()` (a C# `extension(IServiceCollection)` member, [primer §4](00-primer.md#c-extensiont-types-read-this-once)) is the one call a host makes (`MMCA.ADC.Conference.UI/DependencyInjection.cs`). It delegates the prologue to Common's `AddUIModule<ConferenceUIModule>()`, which scans the module assembly for every `IEntityService<,>` implementation as scoped and registers the descriptor as a singleton `IUIModule`, then explicitly registers what a scan cannot infer: the three child-entity services, the speaker dashboard, the two organizer feedback services, session selection, the session-materials service, which is outside the scan for exactly the reason its interface records, the framework's feature-flag administration client over the two flag-owning services' endpoints, in display order, so the shared `FeatureFlagAdmin` component on the Feature Flags page lists them as one table and the Web, WebAssembly, and MAUI clients all get it without a per-head registration, the offline-first schedule service, the three lookup services, and the composite speaker-detail lookup. Each of the three lookup services goes through a private `AddMemoizedLookup` helper (the composite is a plain scoped registration), which registers one scoped instance under both its own interface and `IIdentityTransitionParticipant`, so the instance the pages read is the one a sign-in or sign-out clears. Two things the pages depend on are *not* registered here. The `TimeProvider` that the current-event selection, the home countdown, and the lookup memos read comes from the framework's `AddUIShared`, which `TryAdd`s `TimeProvider.System` so a host that already registered a clock, or a test substituting a fake one, keeps its own (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`). Public share links come from the same method's `IPublicLinkBuilder` registration, which the MAUI head overrides after every module registration so shared links use the public web address configured as `PublicSite:BaseUrl` rather than the WebView's origin (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`). Because the scan covers the entity services, the partner area needs no line in this file at all, and because the module contributes its own nav and assembly, the shell folds it in with no edit to the shell either. `[Rubric §1, SOLID]` (Open/Closed) and `[Rubric §18, UI Architecture]`. Read the per-type sections that follow for the mechanics of each page, model, and service; the bUnit and Playwright tests that exercise this library live in the testing chapter ([G29](group-29-testing-infrastructure.md)).

### ConferenceRoutePaths
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI` · `MMCA.ADC.Conference.UI/ConferenceRoutePaths.cs` · Level 0 · class (static)

- **What it is**: one static class holding every Conference UI route, as `public static readonly string` constants for fixed paths and small factory methods for id-bearing paths. It covers the organizer management routes, the public attendee routes, the speaker surfaces, the two QR landing links, and the feature-flag administration page, so no link or `NavigateTo` call to a Conference page has to hard-code a URL. The `@page` directives are the exception: a page's own route template is a literal in its markup.
- **Depends on**: no first-party types. It uses the module's identifier aliases (`EventIdentifierType`, `SessionIdentifierType`, `SpeakerIdentifierType`, `ConferenceCategoryIdentifierType`, `QuestionIdentifierType`, `RoomIdentifierType`, `SponsorIdentifierType`, `PartnerIdentifierType`, `ActivityIdentifierType`) that the Conference Shared project declares as `global using` (see the primer on identifier-type aliases, and [ADR-048](https://ivanball.github.io/docs/adr/048-primitive-identifier-type-aliases.html)), plus `System.Globalization.CultureInfo`.
- **Concept introduced: a centralized navigation vocabulary.** [Rubric §25, Navigation and Information Architecture] assesses whether routes form a coherent, role-aware information architecture instead of scattered magic strings; this class is that story in miniature. The paths split into two deliberate namespaces mirroring the module's two audiences: organizers work under bare prefixes (`/events`, `/sessions`, `/speakers`, `/conferencecategories`, `/questions`, `/rooms`, `/sponsors`, `/partners`, `/activities`) while attendees work under a `/conference/...` prefix (`PublicSessions`, `PublicEvents`, `PublicSpeakers`, `PublicSponsors`, `PublicActivities`, `PublicAiAssistant`). Detail routes are methods rather than constants because they interpolate a typed id: `EventDetails(EventIdentifierType id)` builds `/events/{id}` with `string.Create(CultureInfo.InvariantCulture, ...)`, so an integer id is written the same way whatever the reader's culture is. [Rubric §27, Internationalization] shows up here as the negative case: URLs are the one place culture-aware formatting must be suppressed.
- **Walkthrough**: the file is a flat list grouped by entity, each group contributing a list route, a create route, and a details factory: events, sessions, speakers, conference categories, questions, rooms, sponsors, partners, activities. The public attendee block follows, and it carries three detail factories of its own, `PublicEventDetails`, `PublicSessionDetails`, and `PublicSpeakerDetails`, so an attendee-facing deep link never borrows an organizer route; it ends with `PublicAiAssistant`, the page that explains how to reach the public schedule from an AI assistant. Then the speaker surfaces `SpeakerDashboard` and `SpeakerQr`, the two QR self-service links, the session live link, the organizer feedback factories, the selection dashboard, and the feature-flag page.
  - **The partners routes follow the same shape as every other organizer entity**: `Partners`, `PartnerCreate`, and `PartnerDetails(PartnerIdentifierType id)`. They sit between sponsors and activities, the same order [ConferenceUIModule](#conferenceuimodule)'s nav list uses.
  - **The two QR links are deliberate duplicates**. `SponsorVisitLink` and `RoomCheckInLink` build `/engage/sponsors/{id}` and `/engage/rooms/{id}`, but those two pages are owned by Engagement.UI. The comment records the reason: Conference.UI must not reference Engagement.UI, yet the organizer print surfaces need the URL to encode into a QR code, and [EngagementRoutePaths](group-22-engagement-module.md#engagementroutepaths) duplicates a Conference session route the same way. Both are consumed by a `QrCodeButton` on the sponsor and room detail pages (`MMCA.ADC.Conference.UI/Pages/Sponsors/SponsorDetail.razor`, `MMCA.ADC.Conference.UI/Pages/Rooms/RoomDetail.razor`).
  - **The room link carries a proof-of-presence code**. `RoomCheckInLink(RoomIdentifierType id, string? checkInCode = null)` appends `?code=` with the value passed through `Uri.EscapeDataString` when a check-in code is supplied, and returns the bare `/engage/rooms/{id}` link only when it is null or empty. The comment states why the bare form is an edge case: every room is issued a code at creation, so the bare link remains only for a room row written outside the domain. The room detail page reads the code separately, because the anonymous room reads never carry it, and shows the QR button only once that read has answered (`RoomDetail.razor`).
  - **The session live link is a third deliberate duplicate**. `SessionLive(SessionIdentifierType id)` builds `/conference/sessions/{id}/live`, a page owned by Engagement.UI (`EngagementRoutePaths.SessionLive`). The comment records that the speaker dashboard links each session to it so a speaker can prepare draft polls ahead of the session, while attendees keep entering it from Happening Now.
  - **Feedback routes nest under their parent entity**: `EventFeedbackOrganizer` gives `/events/{id}/feedback` and `SessionFeedbackOrganizer` gives `/sessions/{id}/feedback`, so the URL itself expresses the ownership hierarchy. `SessionSelectionDashboard` follows, and `FeatureFlags` (`/feature-flags`) closes the file: the one organizer page that lists every service's flags in one table, per its comment and [ADR-031](https://ivanball.github.io/docs/adr/031-feature-flag-management.html).
  - Two factories differ from the rest: `SpeakerDetails` and `PublicSpeakerDetails` use plain interpolation rather than `string.Create(CultureInfo.InvariantCulture, ...)`, because `SpeakerIdentifierType` is a `Guid` whose `ToString()` is already culture-invariant.
- **Why it's built this way**: if the admin prefix ever moves (say `/events` becomes `/admin/events`), editing the constants here propagates the change to every link and navigation call. The matching `@page` literals still have to change with them. The method parameters use the identifier aliases, which document which id a route takes. The compiler catches only a `Guid` passed for an `int` or the reverse: every alias here is `int` except `SpeakerIdentifierType`, so an event id passed to `SessionDetails` compiles.
- **Where it's used**: the Conference UI pages' links, breadcrumbs and `NavigationManager.NavigateTo` calls, the "see all sponsors" link on the landing page (`ADCHome.razor`), the `NavItems` collection in [ConferenceUIModule](#conferenceuimodule) (`ConferenceUIModule.cs`), and even one Engagement page, which links back to `PublicSponsors` (`MMCA.ADC.Engagement.UI/Pages/CheckIns/Sponsors/SponsorVisit.razor`).

### IanaTimeZoneAttribute
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Events` · `MMCA.ADC.Conference.UI/Pages/Events/IanaTimeZoneAttribute.cs` · Level 0 · sealed class (`ValidationAttribute`)

- **What it is**: a client-side DataAnnotations rule that a string is a valid IANA time zone identifier (for example `America/New_York`), rather than any free-form text. An empty or whitespace value passes, so it composes with `[Required]` rather than duplicating it.
- **Depends on**: `System.ComponentModel.DataAnnotations` (`ValidationAttribute`, `ValidationResult`, `ValidationContext`) and `System.TimeZoneInfo` (externals only, no first-party types).
- **Concept introduced: validating client-side against the same authority the runtime trusts.** `IsValid` does not maintain its own list of legal identifiers; it calls `TimeZoneInfo.TryFindSystemTimeZoneById`, the non-throwing form of the lookup the server's own rule, [`EventTimeZoneRules<T>`](group-18-conference-application.md#eventtimezonerulest), performs. Client and server therefore judge a value by the same lookup rather than by two lists, at the cost of the rule depending on the time zone data each platform carries. The remarks record that .NET resolves IANA ids on every platform this UI runs on. The lookup is wider than the attribute's name: it also accepts a Windows zone id such as `Eastern Standard Time` where the runtime can map one, and the server's rule accepts it the same way. `[Rubric §24, Forms, Validation and UX Safety]` assesses whether a form rejects only truly illegal input; this does, because "illegal" is defined by the same authority that will later parse the value.
- **Walkthrough**: the constructor seeds a default English message. `IsValid` guards the null `ValidationContext` with `ArgumentNullException.ThrowIfNull`, returns success on anything that is not a non-empty string, returns success when `TryFindSystemTimeZoneById` finds the zone, and otherwise builds a `ValidationResult` carrying `ErrorMessage` against the failing member name. The message is emitted unchanged, not formatted, which is what lets a model declare a resource key there.
- **Why it's built this way**: [EventFormModel](#eventformmodel)'s `TimeZone` property already carries `[Required]`; layering this attribute on top rejects a present but meaningless value (`"Nowhere"`, or the `America/New York` typo the class doc names) before the record ever reaches the server, where the same check would otherwise run for the first time.
- **Where it's used**: [EventFormModel](#eventformmodel)`.TimeZone` (`MMCA.ADC.Conference.UI/Pages/Events/EventFormModel.cs`), with the resource key `Validation.TimeZoneFormat` as its message, resolved through the page's `IStringLocalizer` per ADR-027. Tests: `ClientEventFormatValidationTests`.

### SessionizeCodeAttribute
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Events` · `MMCA.ADC.Conference.UI/Pages/Events/SessionizeCodeAttribute.cs` · Level 1 · sealed class (`ValidationAttribute`)

- **What it is**: a client-side DataAnnotations rule that an event's optional Sessionize import code is well formed: 1 to 64 ASCII letters, digits, underscores, and hyphens. Like [IanaTimeZoneAttribute](#ianatimezoneattribute), an empty or whitespace value passes, so it composes with the field being optional rather than required.
- **Depends on**: `System.ComponentModel.DataAnnotations` (externals), plus the first-party [SessionizeCodeFormat](group-17-conference-domain.md#sessionizecodeformat) from `MMCA.ADC.Conference.Shared.Events`, which owns the actual pattern.
- **Concept introduced: the attribute as a thin DataAnnotations adapter over a plain format check.** The attribute itself holds no regular expression or character-class logic; it delegates to `SessionizeCodeFormat.IsValid(code)` and only translates the answer into a `ValidationResult`. That keeps the format rule reusable outside DataAnnotations: the server's [`EventSessionizeCodeRules<T>`](group-18-conference-application.md#eventsessionizecoderulest) and the Sessionize HTTP client in Infrastructure call the same method. `[Rubric §15, Best Practices and Code Quality]`: the format rule has exactly one implementation, which this attribute wraps rather than duplicates.
- **Walkthrough**: the constructor seeds the default message ("may contain only letters, digits, underscores and hyphens"). `IsValid` guards the null context, passes on anything that is not a non-empty string, passes when `SessionizeCodeFormat.IsValid` accepts the code, and otherwise returns a `ValidationResult` against the failing member.
- **Why it's built this way**: the server builds a relative URL from the stored code when it imports an event, so the character set is a security control: a value with a slash or a colon could send the import to a foreign host. The class doc states the consequence for the client: a copy of the pattern that drifted would be worse than no client rule. Rejecting the code in the form also saves a round trip the server would refuse for the same reason. `[Rubric §11, Security]`.
- **Where it's used**: [EventFormModel](#eventformmodel)`.SessionizeCode` (`MMCA.ADC.Conference.UI/Pages/Events/EventFormModel.cs`). Tests: `ClientEventFormatValidationTests`.

### ConferenceUIModule
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI` · `MMCA.ADC.Conference.UI/ConferenceUIModule.cs` · Level 3 · class (sealed)

- **What it is**: the Conference module's UI descriptor, and the one place the whole ADC organizer menu layout is declared. It contributes the public programme entries (Schedule, Speakers, Activities, Sponsors, Event info, AI assistant), the signed-in My Schedule entry, the claim-gated speaker Dashboard and QR page, and the management entries (Events, Sessions, Speakers, Session Selection, Sponsors, Partners, Activities, Rooms, Categories, Questions, Feature Flags); it describes every Administration group of the menu, including groups other modules fill; and it exposes its assembly so the host can discover the module's routable Blazor components.
- **Depends on**: [IUIModule](group-15-common-ui-framework.md#iuimodule) (the contract it implements), [NavItem](group-15-common-ui-framework.md#navitem), [NavGroup](group-15-common-ui-framework.md#navgroup) and [NavSection](group-15-common-ui-framework.md#navsection) (the nav vocabulary from `MMCA.Common.UI.Common`), [ConferencePermissions](group-17-conference-domain.md#conferencepermissions) (the capability each management entry requires), [AdministrationPermissions](group-08-auth.md#administrationpermissions) (`ManageFeatures`), [RoleNames](group-24-identity-module.md#rolenames) (the `Organizer` role string) and [ClaimNames](group-24-identity-module.md#claimnames) (`SpeakerId`), [ConferenceRoutePaths](#conferenceroutepaths) (the URLs), plus MudBlazor `Icons` and `System.Reflection.Assembly` (externals) and the co-located `ConferenceUIModule.resx` / `ConferenceUIModule.es.resx` pair.
- **Concept introduced: the modular-UI descriptor, the front-end analogue of `IModule`.** [Rubric §18, UI Architecture and Component Design] assesses whether UI is composed from cohesive, self-describing modules rather than a hard-coded master shell; a module declaring its own menu is exactly that, and it is the Open/Closed half of [Rubric §1, SOLID]: enabling a module adds its navigation with no edit to the shell. [Rubric §25, Navigation and Information Architecture] is served because the items are role- and claim-aware and grouped into sections. [Rubric §11, Security] applies with an important caveat: hiding a nav item is UX only. The services still enforce authorization server-side, so the claim, role and permission here are not the security boundary. What the class does guarantee is that each management entry gates on the same `ConferencePermissions` capability its page requires through `[HasPagePermission]` (for example `Pages/Events/EventList.razor`), so a ContentEditor sees exactly the catalog entries its grant covers and an Organizer sees them all; `NavItemGuardContractTests`, which the class remarks name, keeps an entry from being looser than its page. Per [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) the `Title` and `Group` strings are resource *keys*, not literals: `typeof(ConferenceUIModule)` in the `TitleResource` position on every item tells the shared NavMenu to resolve them against the co-located `.resx` at render time, which the file's own comment records. The record's own documentation adds the failure mode (`MMCA.Common.UI/Common/NavItem.cs`): a key the resource type does not declare renders as the raw string, so a not-yet-translated entry is legible rather than blank.
- **Walkthrough**: the class opens with five public group-key constants, `GroupConferenceDay`, `GroupProgram`, `GroupAttendeesAccess`, `GroupPartners` and `GroupSetup`, plus a private `GroupNotifications` that repeats the framework's own key for its Push Notifications entry. The Engagement and Identity UI modules place entries in the Conference Day and Attendees and Access groups. Neither one uses these constants: each repeats the key it needs as its own private constant (`EngagementUIModule.cs`, `IdentityUIModule.cs`), so a renamed key here has to be renamed there too. `NavItems` is an `IReadOnlyList<NavItem>` initialized with a collection expression, twenty items in four tiers. Ordering follows the class remarks: ADC's own General and My Account entries carry negative `Order` values so they sort ahead of entries that keep the default 0 (the framework's Notification Inbox, the MAUI head's Device Settings), and inside Administration every entry sits in a group and is ordered within it.
  - **Public**: six items for everyone, anonymous included, in the order an attendee uses them: `Nav.Schedule` (`PublicSessions`, `Order = -50`), Speakers (-40), Activities (-30), Sponsors (-20), `Nav.EventInfo` (`PublicEvents`, -10, named for what it opens because a non-privileged reader is redirected to the current event's page), and `Nav.AiAssistant` (`PublicAiAssistant`, -5), the last General entry and still ahead of the framework's order-0 entries. They carry no role, permission or `Section`, so they default to `NavSection.General`.
  - **Signed-in user**: `Nav.MySchedule` points at `PublicSessions + "?mine=true"`, the public programme filtered to the caller's bookmarks (the same deep link the MAUI quick action opens), with `Section: NavSection.User` and `Order = -80`.
  - **Speaker**: `Nav.SpeakerDashboard` and `Nav.SpeakerQr`, both carrying `RequiredClaim: ClaimNames.SpeakerId` and `Section: NavSection.User`, so they appear only for a user whose token links them to a speaker record and they render in the user menu rather than the main list.
  - **Administration**: eleven items with `Section: NavSection.Admin`. The ten management entries each carry `RequiredPermission:` the matching `ConferencePermissions` capability (`EventsManage`, `SessionsManage`, and so on) and a group with an in-group order: Program holds Events, Sessions, Speakers and Session Selection, Partners holds Sponsors, Partners and Activities, Setup holds Rooms, Categories and Questions. Per the comment they use their own icons (`EditCalendar`, `ViewAgenda`, `Mic`, `Storefront`, `LocalActivity`), distinct from the public entries of the same name. `Nav.FeatureFlags` closes Setup at order 4: the page is Organizer-gated, so the item carries `RoleNames.Organizer` and also states the capability its endpoints check, `AdministrationPermissions.ManageFeatures`.
  - `NavGroups` is the organizer layout as six [NavGroup](group-15-common-ui-framework.md#navgroup) records, each with a key, an icon and an order: Conference Day (1) and Program (2) start expanded because they are the two an organizer opens most, Attendees and Access (3), Partners (4) and Setup (5) start collapsed, and the framework's Notifications group comes last (6), per the comment.
  - `Assembly` returns `typeof(ConferenceUIModule).Assembly` so the host's Blazor router can discover this library's routable components. "Speakers", "Sponsors" and "Activities" each appear twice in the list, once public and once in Administration, differing in route, icon and gating: the same label serves two audiences with two destinations.
- **Why it's built this way**: mirroring the backend [IModule](group-14-module-system-composition.md#imodule) pattern on the UI side keeps the app extensible. A host that boots without the Conference module simply has no conference nav and no conference routes, with no conditional code anywhere in the shell. The class also leaves the component slots of [IUIModule](group-15-common-ui-framework.md#iuimodule), such as `AppBarComponentTypes` and `LayoutComponentTypes`, at their empty interface defaults: Conference contributes no app-bar badge and no root overlay.
- **Where it's used**: registered as a singleton `IUIModule` by this module's [DependencyInjection](#dependencyinjection) through `AddUIModule<ConferenceUIModule>()` (`DependencyInjection.cs`, implemented at `MMCA.Common.UI/DependencyInjection.cs`) and read by the shared [NavMenu](group-15-common-ui-framework.md#navmenu), which gathers the items and groups of every registered module.

### EventFormModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventFormModel.cs` · Level 3 · abstract class (form model)

- **What it is**: the editable shape of a conference event, declared once and bound by two different
  screens: the organizer create page and the detail page's inline editor. It is a plain
  DataAnnotations-decorated class with no Blazor, no service, and no MudBlazor reference.
- **Depends on**: [`EventDTO`](group-17-conference-domain.md#eventdto) for every length cap but the
  Sessionize code's, which is [`SessionizeCodeFormat`](group-17-conference-domain.md#sessionizecodeformat)`.MaxLength`;
  [`QuestionModerationDefault`](group-17-conference-domain.md#questionmoderationdefault) for the
  moderation field (`MMCA.ADC.Conference.Shared.Events.Live`), plus
  [`AbsoluteUrlAttribute`](group-15-common-ui-framework.md#absoluteurlattribute) from
  `MMCA.Common.UI.Validation`, [`OptionalEmailAttribute`](group-15-common-ui-framework.md#optionalemailattribute)
  from the same namespace, and the co-located
  [`IanaTimeZoneAttribute`](#ianatimezoneattribute) and [`SessionizeCodeAttribute`](#sessionizecodeattribute).
  Externals: `System.ComponentModel.DataAnnotations` (`Required`, `MaxLength`).
- **Concept introduced, the shared form model as the single declaration of a form's rules.** A Blazor
  form can end up declaring its rules in three places at once: on the DTO, on each `MudTextField`'s
  `Required` / `RequiredError` / `MaxLength` attributes, and again in a hand-written check inside the
  submit handler. This type is the one declaration the form's fields and handlers read, and it also owns
  the one cross-field rule the submit handlers would otherwise each re-type (`DateRangeErrorKey`). Each
  text property carries the `[Required]` / `[MaxLength]` / `[OptionalEmail]` / `[AbsoluteUrl]` rules that
  apply to it, and two of them add a format rule declared in this folder:
  [`IanaTimeZoneAttribute`](#ianatimezoneattribute) on `TimeZone` and
  [`SessionizeCodeAttribute`](#sessionizecodeattribute) on `SessionizeCode`. The pages bridge
  MudBlazor to them through
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation)`.For` rather than repeating a rule
  per field. The two `ErrorMessage` resource keys that name a missing value are hoisted to consts,
  `NameRequiredKey` and `TimeZoneRequiredKey`, so the model's rule and the field's
  own `RequiredError` affordance quote the same key instead of two string literals that can drift.
  Every other `ErrorMessage` is a bare resource key too, resolved at render time by the page's
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator)
  wrapped around that page's `IStringLocalizer` (ADR-027,
  `Website/docs-src/adr/027-multi-locale-i18n.md`).
  `[Rubric §24, Forms, Validation & UX Safety]` assesses whether a form can express only legal input and
  says why in place: the caps here are not invented, they are `EventDTO.NameMaxLength` and its siblings,
  the same constants the domain's [`EventInvariants`](group-17-conference-domain.md#eventinvariants)
  aliases for the server rules and the column lengths. The Sessionize code is the one exception: its
  column holds 100 characters, but the code format stops at 64, so the form's cap is
  `SessionizeCodeFormat.MaxLength` and the too-long message names 64.
  `[Rubric §15, Best Practices & Code Quality]` assesses whether one change lands in one place: adding a field to the
  event form means one property here and one control in the shared `EventFormFields` component, which both
  screens render, plus a line in each mapping method of the two concrete models.
  `[Rubric §27, Internationalization]`: no message is a literal, every one is a key (ADR-027).
- **Walkthrough**
  - Two resource-key consts for the required-value messages.
  - Ten annotated text properties: `Name` and `TimeZone` are required and non-nullable with
    `string.Empty` defaults; the eight optional ones are nullable. `TimeZone` also carries
    `[IanaTimeZone]` so a value that is present but not a real zone identifier is rejected
    before it reaches the server, and the optional `SessionizeCode` carries `[SessionizeCode]`
    for the same reason. `OrganizerContactEmail` adds `[OptionalEmail]`, the framework attribute that validates the address only when one is entered, and `VenueMapUrl`,
    `SponsorshipPacketUrl`, and `TicketingUrl` all add `[AbsoluteUrl]`, the framework
    attribute that rejects a relative or scheme-less URL.
  - One protected helper, `SessionizeCodeOrNull`: the code as a request sends it. A cleared
    field (which the text field reports as an empty string) or white space becomes `null`, so any number
    of events can carry no code (the doc comment tags it O-09). Both concrete models post
    the code through it rather than through the raw property.
  - Three unannotated properties: `StartDate`, `EndDate`, and
    `QuestionModerationDefault`. The class doc is explicit that this is deliberate:
    DataAnnotations cannot express a date-range rule or a picker's required affordance, so the pickers
    keep their own required markup and the pages decide when to run the date-range check, but the
    values still live on the one model rather than as loose page fields.
  - One public method, `DateRangeErrorKey()`: the date-range refusal as a resource key,
    or `null` when the range may be sent. A missing start or end day returns
    `"Validation.DateRangeRequired"`, an end day before the start day returns
    `"Validation.EndDateBeforeStart"`. Its doc comment records that it mirrors
    the server rule in [`EventDateRangeRules<T>`](group-18-conference-application.md#eventdaterangerulest)
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/Validation/EventValidationRules.cs`)
    and that both the create page and the detail page's inline
    editor ask here, "so the two cannot drift". Returning a key rather than a message keeps the model
    free of any localizer; each page resolves the key through its own `L`.
- **Why it's built this way**: the create page and the detail editor edit the same thing, so a value one
  accepts must be a value the other accepts. Making the model abstract and letting the two concrete
  models add only their save shape (see [`EventCreateModel`](#eventcreatemodel) and
  [`EventEditModel`](#eventeditmodel)) makes that guarantee structural instead of a convention someone
  has to remember.
- **Where it's used**: [`EventCreateModel`](#eventcreatemodel) and [`EventEditModel`](#eventeditmodel)
  derive from it; [`EventCreate`](#eventcreate) and [`EventDetail`](#eventdetail) bind an instance to the
  shared `EventFormFields` component
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventFormFields.razor`),
  and both call `DateRangeErrorKey()` before posting. Tests: `EventFormModelDateRangeTests`,
  `EventFormModelEmailTests`, `EventFormModelSessionizeCodeTests` (under `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Events/`),
  and `ClientEventFormatValidationTests` (one folder up, in `Pages/`).

### EventCreateModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventCreateModel.cs` · Level 4 · sealed class (form model)

- **What it is**: the create-side concrete of [`EventFormModel`](#eventformmodel). It adds exactly two
  things to the shared base: the time zone a new event opens on, and the method that turns the entered
  values into the DTO the create posts.
- **Depends on**: [`EventFormModel`](#eventformmodel) and
  [`EventDTO`](group-17-conference-domain.md#eventdto). No services, no Blazor.
- **Concept introduced, the model owns the save shape.** The recurring alternative is a page handler that
  news up a DTO inline from a dozen backing fields. Moving that into `ToNew` means the "what a create
  posts" decision is one readable object initializer instead of a paragraph inside an `async Task`, and
  it is unit-testable without a renderer. `[Rubric §14, Testability]` assesses whether behavior can be
  exercised without its host: this class has no Blazor surface at all.
  `[Rubric §18, UI Architecture & Component Design]`: the code-behind keeps orchestration (validate,
  post, navigate) and delegates shape.
- **Walkthrough**
  - The parameterless constructor seeds `TimeZone = "America/New_York"`, the conference's home
    zone, so the common case needs no edit. That is the entire create-specific default.
  - `ToNew()` builds an [`EventDTO`](group-17-conference-domain.md#eventdto) with
    **`Id = default`**, converts the two `DateTime?` pickers with `DateOnly.FromDateTime`, copies nine text fields across as entered, sends the tenth, the Sessionize code,
    through the base's `SessionizeCodeOrNull` so a blank field posts no code rather than an
    empty string, and hard-codes `IsPublished = false`.
    The null-forgiving `StartDate!.Value` is safe because the page runs its date guards first; the
    `<remarks>` says exactly that.
  - Note what `ToNew` does **not** carry: `QuestionModerationDefault` is on the base but is not written
    into the created DTO. The create form does not show the setting, and the server's
    [`EventCreateRequestMapper`](group-18-conference-application.md#eventcreaterequestmapper) starts every
    event at `Pending`. Only [`EventEditModel`](#eventeditmodel) posts an organizer's choice.
- **Why it's built this way**: `Id = default` hands identifier assignment to the server, and the
  unpublished default exists so an organizer can fill in venue details and refresh from Sessionize before
  anything is publicly visible. Publishing is a separate deliberate gesture on
  [`EventDetail`](#eventdetail).
- **Where it's used**: instantiated as the `_model` field of [`EventCreate`](#eventcreate) and consumed by
  its `CreateEventAsync`.

### EventEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventEditModel.cs` · Level 4 · sealed class (form model)

- **What it is**: the edit-side concrete of [`EventFormModel`](#eventformmodel), used by
  [`EventDetail`](#eventdetail)'s inline editor. It is a round trip in two methods: `LoadFrom` fills the
  editor from the loaded event, `ToUpdated` produces the DTO the update posts.
- **Depends on**: [`EventFormModel`](#eventformmodel) and
  [`EventDTO`](group-17-conference-domain.md#eventdto).
- **Concept introduced, shadow editing through a model instead of shadow fields.** The live loaded
  `EventDTO` is never mutated: opening the editor copies it into this model, and only a validated save
  produces a new DTO. Each direction is one method and the two sit side by side in one file, so a property
  that one carries and the other drops is easy to see. The doc comments name the failure mode this
  avoids: a field-by-field transcription in the page that a new property can be left out of.
  `[Rubric §8, Data Architecture]` assesses whether concurrency is handled deliberately: `ToUpdated`
  carries the loaded `RowVersion`, which the entity service sends as the `If-Match` header: the client half of the optimistic-concurrency token in
  `Website/docs-src/adr/035-optimistic-concurrency.md`, so a stale edit is rejected rather than silently
  overwriting a concurrent one.
  `[Rubric §11, Security]` assesses whether a client can move state through a path it should not:
  `IsPublished` is copied straight off the source, never off the form, so the edit form
  structurally cannot publish or unpublish.
- **Walkthrough**
  - `LoadFrom(EventDTO source)`: `ArgumentNullException.ThrowIfNull`, then copies
    the ten text fields, converts the two `DateOnly` values back to `DateTime` at `TimeOnly.MinValue`
    for the pickers, and copies `QuestionModerationDefault`.
  - `ToUpdated(EventDTO source)`: builds a new `EventDTO` carrying identity and concurrency
    from the source (`Id`, `RowVersion`, `IsPublished`), the edited text and
    dates from the model, and the edited `QuestionModerationDefault`. The Sessionize code goes
    out through the base's `SessionizeCodeOrNull`, so clearing the field removes the code
    instead of posting an empty string; `LoadFrom` copies the stored code back unchanged.
    Same null-forgiving date access, same `<remarks>` justification.
  - The class doc records the deliberate omission: no published flag on the form, because
    publishing and unpublishing are their own buttons.
- **Why it's built this way**: an update endpoint reads a full DTO, so something must write every
  property; doing it in one place is the only way to keep the read path and the write path in agreement
  as fields are added.
- **Where it's used**: the `_model` field of [`EventDetail`](#eventdetail), whose `LoadEditModel` override
  calls `LoadFrom` and whose `ApplyEdit` override calls `ToUpdated`. The page's base,
  [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype),
  calls those two from its `StartEditingAsync` and `SaveChangesAsync`.

### EventCreate

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventCreate.razor.cs` · Level 7 · class (Blazor code-behind)

- **What it is**: the organizer form that creates a conference event. It binds an
  [`EventCreateModel`](#eventcreatemodel) to the shared `EventFormFields` block, runs a date-range
  pre-check, posts the record unpublished through the framework's create-page base, and redirects to the
  new event's detail page. It is the place where the Conference create-form shape is taught.
- **Depends on**: [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) (`@inherits`, `.../Pages/Events/EventCreate.razor`) and its
  [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions);
  [`IEventUIService`](#ieventuiservice),
  [`EventCreateModel`](#eventcreatemodel),
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) plus
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator), and [`ConferenceRoutePaths`](#conferenceroutepaths). The toast service, the form reference,
  and the `IsSaving` / `IsDirty` / `SaveResult` state all come from the base
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs`).
  Externals: Blazor (`[Inject]`, `NavigationManager`, `OnInitialized`), MudBlazor (`MudForm`,
  `BreadcrumbItem`, `Icons.Material.Filled.Home`), the `UnsavedChangesGuard`, `EventFormFields`, and
  `ErrorSummary` components wired in the template, and the `IStringLocalizer<EventCreate>` the template
  injects as `L` (both in `.../Pages/Events/EventCreate.razor`).
- **Concept introduced, the create form over a shared create-page base.** A Conference create page is a
  `.razor` template plus a `.razor.cs` partial, and the partial holds only what is specific
  to the entity, because [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) owns the
  submit lifecycle every create page repeats. The page contributes four things:
  1. **Model-declared validation**: `OnInitialized` builds one delegate,
     `ModelValidation.For(_model, new DataAnnotationsModelValidator(L))`, and the template
     hands that single delegate to `EventFormFields`, which sets it on every text field. The text rules
     live on [`EventFormModel`](#eventformmodel) and the `ErrorMessage` keys are resolved through `L`
     (ADR-027). `EventFormFields` still sets `Required` and `MaxLength` on its fields, but as
     affordances: `Required` is read off the model through `ModelValidation.IsRequired`, and the caps are
     the shared constants. The two date pickers spell `Required="true"` themselves, because
     DataAnnotations cannot express their requirement.
  2. **A pre-check for the rules DataAnnotations cannot express**: `PreCheckDateRange` is
     one expression over the model's own rule: it asks
     [`EventFormModel`](#eventformmodel)`.DateRangeErrorKey()` and, when that returns a key
     (`Validation.DateRangeRequired` for a missing date, `Validation.EndDateBeforeStart` for an end before
     the start), resolves it through `L`; otherwise it returns `null`. Its doc comment
     records that the rule is shared with the detail page's editor, so the organizer sees a refusal
     without a round trip and the two screens cannot disagree about it.
  3. **The save and the success step**: `CreateEventAsync` is one call to the base's
     `SubmitAsync`, passing the save delegate `ct => EventService.AddAsync(_model.ToNew(), ct)`,
     the success callback that toasts `Snackbar.Created` and navigates to
     `ConferenceRoutePaths.EventDetails(created.Id)`, and
     `new CreateSubmitOptions { Localizer = L, PreCheck = PreCheckDateRange }`.
  4. **Dirty tracking in markup**: the template passes the base's `MarkDirty` to `EventFormFields` as
     `OnFieldChanged` and feeds `IsDirty` to the `UnsavedChangesGuard`.

  The base's `SubmitAsync` (`.../Pages/Common/CreatePageBase.cs`) is the sequence the page does
  not write: it returns early when there is no form or a save is already running, clears
  `SaveResult`, validates the form and warns with `ErrorMessages.ValidationError`,
  toasts the pre-check message and stops when there is one, then saves with the base's
  `PageToken`. On success it clears `SaveResult` and `IsDirty` before invoking the callback, so the guard does not block the page's own redirect. On failure it keeps the result in
  `SaveResult` for the template's `ErrorSummary` and, since `ToastOnFailure` defaults to true
  (`.../Pages/Common/CreateSubmitOptions.cs`), notifies through `NotifyOnFailure(Toast, options.Localizer)`.
  The page's comment gives the reason for the inline copy: the snackbar can time out while the reader is
  still reading the form. `OperationCanceledException` returns `false` and `IsSaving` is cleared in
  `finally`. Cancellation on disposal comes from the base's own parent, `CancellablePageBase`, so this
  page declares no `CancellationTokenSource` and no `Dispose`.
  `[Rubric §24, Forms, Validation & UX Safety]` assesses client validation, unsaved-change protection,
  and safe submits: this page validates before posting, tracks dirty state, and guards navigation away.
  `[Rubric §18, UI Architecture & Component Design]`: the code-behind holds the entity-specific parts,
  the base holds the submit lifecycle, the model holds rules and shape, the shared field component holds
  markup.
  `[Rubric §11, Security]`: the route requires the `EventsManage` capability via
  `@attribute [HasPagePermission(ConferencePermissions.EventsManage)]`
  (`.../Pages/Events/EventCreate.razor`).
  `[Rubric §27, Internationalization]`: every label, breadcrumb, and toast reads through `L` (for example
  `L["Snackbar.Created"]`), per ADR-027.
- **Walkthrough**
  - `OnInitialized` builds the three-item breadcrumb trail (Home, the events list, a
    disabled "Create" leaf) and wires the validation delegate.
  - `_model` is a single `EventCreateModel`, whose constructor already seeded the time zone;
    the page keeps no per-field backing state of its own.
  - `CreateEventAsync` hands the whole submit to the base, as described above; the
    navigation uses the id the server returned.
  - `NavigateToList` is the cancel path back to `/events`.
  - The template's `ErrorSummary` (`.../Pages/Events/EventCreate.razor`) takes both the base's
    `SaveResult` and `Form?.Errors` and collapses duplicates: its own comment notes
    MudBlazor validates a `For`-bound field through the model annotations as well as through the shared
    delegate, so one empty field can report the same rule twice, once localized and once as the bare key.
    Resolving every entry and de-duplicating leaves one wording per broken rule.
- **Why it's built this way**: a new event starts unpublished so an organizer can complete venue details
  and refresh from Sessionize before anything is publicly visible; publishing is a separate deliberate
  action on [`EventDetail`](#eventdetail). Binding the same `EventFormFields` block that the detail
  editor binds is what makes "a value the create page accepts is a value the detail page accepts" true by
  construction rather than by review, and leaving the submit lifecycle to `CreatePageBase` keeps the
  validate, pre-check, save, notify, and cancel steps identical on every create page.
- **Where it's used**: the `/events/create` route (`.../Pages/Events/EventCreate.razor`), reached from
  [`EventList`](#eventlist)'s create button; on success it hands off to [`EventDetail`](#eventdetail).
  Tests: `EventCreateTests` under `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Events/`.

### EventList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventList.razor.cs` · Level 7 · class (Blazor code-behind)

- **What it is**: the organizer browse page for events: a server-paged, server-sorted grid on desktop, an
  infinite-scroll card list on mobile, with a name search, a delete-with-confirmation action, and
  navigation into create and detail. It adds nothing to the shared list base beyond what every list page
  must supply, so it is the place where the Conference list-page shape is taught.
- **Depends on**: extends
  [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) over
  [`EventDTO`](group-17-conference-domain.md#eventdto) and injects
  [`IEventUIService`](#ieventuiservice). The template is one
  [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem)
  (`.../Pages/Events/EventList.razor`), which hosts the grid, the
  [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem), and
  the delete dialog. It also uses
  [`ListPageActions`](group-15-common-ui-framework.md#listpageactions),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages), and
  [`ConferenceRoutePaths`](#conferenceroutepaths). The toast service, the `IsMobile` flag, and the
  `ReloadActiveLayoutAsync` and `MobilePageFetcher` helpers come from the base.
- **Concept introduced, the two-layout list page over one shared base and one shell.** A Conference list
  page is short because everything hard lives in
  [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) and the
  layout lives in [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem). Beyond
  its title and its navigation handlers, the derived page supplies five things:
  1. **A shell reference**: `_shell` captured via `@ref`, surfaced to the base through the
     overridden `GridRef` (`_shell?.Grid`) and `MobileListRef` (`_shell?.MobileList`),
     which the base needs to restore rows-per-page and to reach the live layout.
  2. **Filter persistence**: `SaveFilters` / `RestoreFilters` write and read the page's own
     search string, and the base persists them so filters survive navigation, refresh, and a shared link.
     `[Rubric §25, Navigation & Information Architecture]`.
  3. **One fetch for both layouts**: `FetchEventsAsync` is the single call to
     `EventService.GetPagedAsync`, and `ApplyFilters` appends `Name contains <search>` when
     the search is not blank. `LoadServerData` hands both to the base's
     `LoadServerDataAsync`, which owns cancellation-token resetting, page-index conversion, sort
     extraction, the `IsLoading` and `LoadFailed` flags, and uniform error reporting.
  4. **A mobile fetch from the same parts**: `FetchMobilePage` is
     `MobilePageFetcher(FetchEventsAsync, ApplyFilters, "Name")`, so the card list, which fetches
     the next page as the reader scrolls instead of using a pager and sorts by `Name`, reuses the grid's fetch and filter rather than
     repeating them. `[Rubric §22, Responsive & Cross-Browser]`: the shell renders two genuinely different
     layouts off the base's `IsMobile` flag rather than reflowing one grid
     (`.../Pages/Events/EventList.razor`).
  5. **Actions**: `DeleteEventAsync` delegates the confirm, delete, toast, and reload
     sequence to
     [`ListPageActions`](group-15-common-ui-framework.md#listpageactions)`.DeleteWithConfirmationAsync`
     against the shell's `DeleteDialog`, and `ReloadActiveLayoutAsync` passes the shell's
     mobile list to the base helper of the same name, which refreshes whichever layout is live.
  The failure path is worth noting: when a grid fetch fails the base sets `LoadFailed`, and the template hands
  it, with `EmptyConfirmed`, to the shell (`.../Pages/Events/EventList.razor`), so a failed load is
  reported as a failure rather than as an empty list that reads as "no events". The phone card list does
  not use that flag: `MobilePageFetcher` returns the failed result and the list shows its own error and Retry.
  `[Rubric §19, State Management & Data Flow]`.
  Data access follows `Website/docs-src/adr/094-client-entity-data-access.md`: the page never touches
  `HttpClient`, only the typed `I*UIService` client, and expresses filters as operator-plus-value pairs
  the server model binder understands.
- **Walkthrough**
  - `EntityName` and `Title` come from the injected localizer; `Title` is the
    abstract member the base names in the toast for a fetch that throws (a failed `Result` is toasted with
    its own mapped error text instead).
  - `OnSearchChanged` stores the text and returns the active-layout reload task directly
    (no `async`/`await`, since nothing follows the reload), so typing drives a
    server round trip rather than a client-side filter over the current page.
  - Navigation: a grid cell is a `RowLinkCell` link to `ConferenceRoutePaths.EventDetails(id)`, a tapped
    card goes to the same route through `OnMobileCardClick` and `NavigateToDetails`, and
    `NavigateToCreate` opens [`EventCreate`](#eventcreate).
  - The grid declares four sortable `PropertyColumn`s over `Name`, `StartDate`, `EndDate`, and
    `IsPublished` (`.../Pages/Events/EventList.razor`), with `Name` carrying
    `InitialDirection="SortDirection.Ascending"` so the first page arrives ordered. Only `Name` is
    filterable, the two date columns hide below the desktop width, and a fifth, unsortable column holds
    the delete button.
- **Why it's built this way**: many list pages across the workspace share this base and shell, so browse
  behavior, state persistence, layout, and error handling stay identical everywhere and a new list page
  costs a few dozen lines.
- **Where it's used**: the `/events` organizer route (`.../Pages/Events/EventList.razor`, `[HasPagePermission(ConferencePermissions.EventsManage)]`); rows open [`EventDetail`](#eventdetail) and
  the create button opens [`EventCreate`](#eventcreate). Tests: `EventListPageTests`.

### EventDetail

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventDetail.razor.cs` · Level 7 · class (Blazor code-behind)

- **What it is**: the organizer's event console. It loads one event by route id and offers four distinct
  operations on it: inline edit, publish/unpublish, refresh from Sessionize, and delete. The first and the
  last come from the framework's editable detail base; this file holds the event-specific parts, and it is
  the place where the detail-page shape is taught.
- **Depends on**: [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype)
  closed over [`EventDTO`](group-17-conference-domain.md#eventdto) and `EventIdentifierType` (`@inherits`,
  `.../Pages/Events/EventDetail.razor`), which itself derives from
  [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase);
  [`IEventUIService`](#ieventuiservice) for every event call;
  [`EventEditModel`](#eventeditmodel);
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) plus
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator);
  [`RefreshFromSessionizeResultDTO`](group-17-conference-domain.md#refreshfromsessionizeresultdto),
  [`SessionizeRefreshOutcome`](#sessionizerefreshoutcome) and
  [`SessionizeCodeFormat`](group-17-conference-domain.md#sessionizecodeformat);
  [`IAuditHistoryUIService`](group-15-common-ui-framework.md#iaudithistoryuiservice);
  [`ConferenceRoutePaths`](#conferenceroutepaths); and
  [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions)`.ActionErrorMessage`. The
  toast service, the navigation manager, the form and dialog references, `Record`, `IsSaving`, and the
  load and edit state all come from the base. The template adds the `UnsavedChangesGuard`,
  `DetailLoadStateContent`, `EventFormFields`, `ErrorSummary`, and `DeleteConfirmation` components and the
  framework's [`AuditHistoryPanel`](group-15-common-ui-framework.md#audithistorypanel).
- **Concept introduced, a detail page as overrides over a shared script.** The nine admin detail pages of
  this module derive from the same base, which fixes the order of the steps: load by route id, open the
  editor, validate and save, read the saved record back, confirm and delete. The page answers questions
  the base asks:
  1. **What the base needs to know**: `Service` returns the event service, `Localizer` returns `L`,
     `ListPath` is `ConferenceRoutePaths.Events`, and `NameOf` gives the name the delete dialog shows.
  2. **How an edit maps**: `LoadEditModel` calls [`EventEditModel`](#eventeditmodel)`.LoadFrom` and
     `ApplyEdit` calls `ToUpdated`. The shown `Record` is never mutated; a validated save posts a new DTO.
     `[Rubric §24, Forms, Validation & UX Safety]`.
  3. **What spans several fields**: `CheckEdit` asks [`EventFormModel`](#eventformmodel)`.DateRangeErrorKey()`
     and returns the localized warning, the same rule [`EventCreate`](#eventcreate) runs as its pre-check.
  4. **What to take from a fresh record**: `OnRecordLoadedAsync` and `OnRecordSaved` both re-seed
     `_sessionizeCode`, the text box of the Sessionize panel, which is not part of the edit form.

  The route id is the base's `[Parameter] Id`, typed here as `EventIdentifierType`, so the page parses no
  string: the `{Id:int}` route constraint and the alias agree on the primitive (ADR-048, ADR-085).
  `[Rubric §8, Data Architecture]` assesses a deliberate concurrency strategy: every conditional write
  sends the loaded `RowVersion`, on save through `ToUpdated` and on publish or unpublish as an explicit
  argument, which is the client half of the optimistic-concurrency token described in
  `Website/docs-src/adr/035-optimistic-concurrency.md`. A committed write whose follow-up read fails would
  leave that token stale. The base covers this with a
  [`CommittedWriteReload`](group-15-common-ui-framework.md#committedwritereload): the write still counts as
  done, the page warns that it could not refresh, and the next edit or write reads the record again first.
  The page's own writes join that rule through two protected members, `EnsureCurrentRecordAsync` before the
  write and `TryAdoptAfterWrite` after it (the comments tag it M246).
  `[Rubric §6, CQRS & Event-Driven]`: publish and unpublish are not `IsPublished` flag edits, they are
  their own named service operations (`PublishAsync` / `UnpublishAsync` on
  [`IEventUIService`](#ieventuiservice)), so each state transition stays a use case the server can guard on
  its own terms.
  `[Rubric §13, Observability & Operability]`: the Sessionize refresh returns a
  [`RefreshFromSessionizeResultDTO`](group-17-conference-domain.md#refreshfromsessionizeresultdto) held
  in `_refreshResult`, so the organizer sees the counts and warnings the import reported.
- **Walkthrough**
  - `OnInitialized` builds breadcrumbs and wires the validation delegate against `_model`, exactly as
    [`EventCreate`](#eventcreate) does.
  - **Load, edit, save and delete** are the base's `LoadAsync`, `StartEditingAsync`, `SaveChangesAsync` and
    `DeleteRecordAsync`, which the template binds directly. The effects here: a new route id starts one
    load and a re-render starts none; the template renders `DetailLoadStateContent` for every state but
    `Loaded`, with `OnRetry="LoadAsync"`, so a failed load raises no toast; a committed save ends the edit
    even when the read-back fails; a confirmed delete returns to `/events`; and the delete button is
    disabled while `IsSaving` is set, as on all nine admin detail pages
    (`DetailPageDeleteWhileSavingTests`). The section on
    [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype)
    walks each step.
  - `PublishAsync` / `UnpublishAsync` both delegate to `SetPublishedAsync(bool)`. It returns when
    there is no event or a write is already running, so a second tap sends nothing
    (`EventDetailActionErrorTests`). It picks the failure message up front, sets `IsSaving`, resolves the event through `EnsureCurrentRecordAsync`, calls the
    chosen named operation with that event's `RowVersion`, and reads the event back. A failed read-back
    does not fail the gesture: `TryAdoptAfterWrite` warns with a publish- or unpublish-specific stale
    message, and the page shows the committed state by setting
    `Record = current with { IsPublished = publish }`, so the button does not offer the toggle again. A
    failed toggle shows `toggled.ActionErrorMessage(L, failureMessage)`: a refusal the API stated, such as
    a stale row version answering 412 with `Concurrency.PreconditionFailed`, shows its own localized
    message (comment, tagged O-38).
  - `ActionErrorMessage` is the framework's shared rule for a failed user action, an extension on
    `Result` in [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions): an
    `ErrorType.Unexpected` failure (a 500, a transport failure, a timeout) shows the page's `fallback`
    rather than raw diagnostic text, anything else shows the API's stated refusal as
    `LocalizedErrorMessage` composes it, falling back only when that composes to nothing, and it returns
    `null` for a success. The page calls it only on a failure branch, hence the `!` at both call sites.
    [`ErrorType`](group-01-result-error-handling.md#errortype) is the classification it tests.
  - `SessionizeCodeError` is the Sessionize panel's own format check: null while the
    code is blank or well formed, otherwise the same `Validation.SessionizeCodeFormat` message the Edit
    form shows, since [`SessionizeCodeAttribute`](#sessionizecodeattribute) applies the same
    `SessionizeCodeFormat` rule.
  - `RefreshFromSessionizeAsync` returns when there is no event or no code, and rejects a malformed code
    before any call, toasting `SessionizeCodeError`, because the persist step would refuse it after a round
    trip with a less specific message. It then resolves the event through `EnsureCurrentRecordAsync` and
    hands the whole gesture to one service call,
    `RefreshFromSessionizeWithCodeAsync(current, _sessionizeCode, token)`. The service owns
    persist-then-import-then-reload and returns a single
    [`SessionizeRefreshOutcome`](#sessionizerefreshoutcome) carrying the import summary and the reload's
    own result, so the page keeps one failure message for the whole gesture.
    The failure branch toasts through `ActionErrorMessage` and does one more thing: because
    the code persist and the refresh stamp can both commit before the import fails, moving the row
    version, it reads the stored event again and adopts it when the read succeeds. The comment names
    the payoff: the next refresh, save, or publish carries the current `RowVersion` instead of hitting a
    409 until a reload, while the typed `_sessionizeCode` is left as entered so a retry re-persists it.
    This is the same client half of [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)
    described above, applied to a partially committed gesture.
    On success the summary is stored first (`_refreshResult`), and only then is the reload adopted through
    `TryAdoptAfterWrite(refreshed.Reloaded, ...)`: a good reload replaces `Record`, re-seeds
    `_sessionizeCode` and toasts `Snackbar.SessionizeRefreshCompleted`, while a failed one warns with
    `Snackbar.SessionizeRefreshedRefreshFailed` instead. The comment (M246) states why the import is not
    reported as failed: it committed, so its summary still shows, and the next write re-reads rather than
    posting the pre-import row version.
  - **Change history** ([ADR-075](https://ivanball.github.io/docs/adr/075-audit-trail.html)): the markup
    hosts the framework's [`AuditHistoryPanel`](group-15-common-ui-framework.md#audithistorypanel) with
    `FetchPage="FetchHistoryPageAsync"`, inside an `AuthorizeView` that shows it only to a viewer whose
    token carries the [`AdministrationPermissions`](group-08-auth.md#administrationpermissions)`.ViewAuditTrail`
    permission claim. `PropertyLabel` names each changed field with the page's `History.*` resource, or
    with the field's own name when there is none.
    `FetchHistoryPageAsync` asks
    [`IAuditHistoryUIService`](group-15-common-ui-framework.md#iaudithistoryuiservice)`.GetPageAsync` for
    one page of the event's recorded changes, newest first, as
    [`AuditHistoryEntryDTO`](group-08-auth.md#audithistoryentrydto) rows, passing the Conference
    service's route prefix `AuditHistoryRoutePrefix` (`"Admin/Conference/AuditHistory"`, served
    through the Gateway), the entity name `"Event"`, and the id formatted with
    `CultureInfo.InvariantCulture`. The service is resolved from the injected `IServiceProvider` only when
    the panel actually fetches; the comment gives the reason, a host or
    test that never shows the panel needs no audit-history client registered.
- **Why it's built this way**: an event is the root aggregate of the whole conference, so publishing,
  importing, and editing carry separate audit meaning rather than collapsing into one PUT; keeping each
  as its own service call is what lets the server enforce its own rules per transition. Pushing the
  three-step Sessionize gesture into the service (rather than sequencing it in the page) is the same
  instinct applied one level down, and leaving the load, save and delete script to the base is that
  instinct applied one level up.
- **Where it's used**: the `/events/{Id:int}` organizer route (gated by
  `[HasPagePermission(ConferencePermissions.EventsManage)]`),
  reached from [`EventList`](#eventlist) rows and from [`EventCreate`](#eventcreate)'s success redirect.
  Its "view feedback" button opens [`OrganizerEventFeedback`](#organizereventfeedback). Tests:
  `EventDetailTests`, `EventDetailSaveTests`, `EventDetailSavedRefreshFailedTests`,
  `EventDetailActionErrorTests` and `EventDetailHistoryPanelTests`
  under `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Events/`.
- **Caveats / not-in-source**: what the Sessionize refresh imports, and how it reconciles existing rows,
  is server-side; this page only shows the returned summary.

### DependencyInjection
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI` · `MMCA.ADC.Conference.UI/DependencyInjection.cs` · Level 7 · class (static)

- **What it is**: the Conference UI composition root. Its single public `AddConferenceUI()` method is the one call a host makes to register every Conference UI service (the per-entity CRUD services by assembly scan, then the child-entity, dashboard, feedback, selection, session-asset, offline-schedule, and lookup services explicitly) plus the module descriptor and the framework's feature-flag administration client. A private helper, `AddMemoizedLookup<TService, TImplementation>`, registers the three memoizing lookups.
- **Depends on**: [ConferenceUIModule](#conferenceuimodule) and, through `AddUIModule<T>`, the framework's own assembly-scanning helper `AddAssignableTypes` and the open generic [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype). Then this module's own service contracts: [ISessionSpeakerUIService](#isessionspeakeruiservice), [ISessionCategoryItemUIService](#isessioncategoryitemuiservice), [ISpeakerCategoryItemUIService](#ispeakercategoryitemuiservice), [ISpeakerDashboardUIService](#ispeakerdashboarduiservice), [IOrganizerEventFeedbackUIService](#iorganizereventfeedbackuiservice), [IOrganizerSessionFeedbackUIService](#iorganizersessionfeedbackuiservice), [ISessionSelectionUIService](#isessionselectionuiservice), [ISessionAssetUIService](#isessionassetuiservice), [IPublicSessionScheduleService](#ipublicsessionscheduleservice), [ISpeakerLookupService](#ispeakerlookupservice), [IEventLookupService](#ieventlookupservice), [ICategoryItemLookupService](#icategoryitemlookupservice), and [ISpeakerDetailLookupService](#ispeakerdetaillookupservice). From the framework it also calls `AddFeatureFlagAdministrationUI`, which backs the shared [FeatureFlagAdmin](group-15-common-ui-framework.md#featureflagadmin) component (see [FeatureFlagAdminService](group-15-common-ui-framework.md#featureflagadminservice)), and it registers the lookups as [IIdentityTransitionParticipant](group-15-common-ui-framework.md#iidentitytransitionparticipant) (`MMCA.Common.UI.Services.Auth.Transitions`). Externals: `Microsoft.Extensions.DependencyInjection` and its `Extensions` namespace for `TryAddEnumerable`.
- **Concept introduced: the `extension(IServiceCollection)` registration block, half convention and half explicit.** [Rubric §3, Clean Architecture] and [Rubric §15, Best Practices & Code Quality] both come down to keeping wiring at the edges; this file is the module's one wiring point. It uses a C# `extension(IServiceCollection services)` block to hang `AddConferenceUI` off `IServiceCollection`, the same idiom every module's `DependencyInjection` uses. The convention half is delegated to `AddUIModule<ConferenceUIModule>()`, which does two things in one call: a scan of this assembly through the framework's `AddAssignableTypes` (no third-party scanning library) registering every `IEntityService<,>` implementation under its implemented interfaces (`ScanRegistration.ImplementedInterfaces`) with `ServiceLifetime.Scoped`, and the singleton registration of the descriptor itself as `IUIModule`; the `<summary>` on `AddConferenceUI` calls it "the framework's assembly scan". Registering under the implemented interfaces is what makes a page able to inject the narrow per-entity interface rather than the open generic, and it means adding a new entity service needs no edit here.
- **Walkthrough**: the scan runs first, then the method registers by hand exactly the services the scan cannot see, because they do not implement `IEntityService<,>`:
  - three child-entity managers for the join relationships: session speakers, session category items, and speaker category items;
  - the speaker dashboard service;
  - the two organizer feedback moderation services, tagged BR-53 in the comment;
  - the session-selection decision-support service;
  - the session-asset service, registered explicitly because the endpoint has no paged list, no lookup, and no by-id read, so the service declares only the five operations the API actually offers, per the comment;
  - the feature-flag administration client, given the two flag-owning services' endpoint prefixes in display order, `"Admin/Conference/FeatureFlags"` then `"Admin/Engagement/FeatureFlags"` (both behind `features:manage`), so the shared `FeatureFlagAdmin` component on the Feature flags page lists every flag in one table. Its comment ([ADR-031](https://ivanball.github.io/docs/adr/031-feature-flag-management.html)) records why it lives here rather than in each head: the Web, WebAssembly and MAUI clients all get it;
  - the offline-first page fetch for the public session schedule, tagged to [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html);
  - three lookup services, each through `AddMemoizedLookup`: speakers, events, and category items. The comment calls them cross-module (Engagement's `EventFeedback` page injects `IEventLookupService`; the other two are consumed only inside this module) and gives the reason for the helper: each memoizes a read made under the signed-in account's audience, so each is also an identity-transition participant that drops its memo on sign-in, sign-out and a session ended on the server, and it must be resolved as the same scoped instance the pages read through;
  - and the composite lookup for the speaker detail page, which gives that page one call and one failure branch over the two lookups it needs together (the comment beside it says three).

  The private `AddMemoizedLookup<TService, TImplementation>` is where that "same instance" rule is made structural. Its constraint requires the implementation to be both the contract and an `IIdentityTransitionParticipant`. It registers the concrete type once as scoped, then forwards both the contract and the participant role (through `TryAddEnumerable`, so a repeated call adds no duplicate participant) to `sp.GetRequiredService<TImplementation>()`. A plain `AddScoped<TService, TImplementation>()` plus a second participant registration would build two instances per scope, and the sign-out reset would clear a memo no page reads.

  Every per-service registration is scoped; the one singleton is the descriptor, which is stateless, so one instance per container is correct. The method registers no `TimeProvider` and no `IPublicLinkBuilder`: neither appears in this file. It returns `services` for chaining.
- **Why it's built this way**: scanning the uniform bulk and spelling out the one-off collaborators keeps registration short without hiding the non-trivial wiring, and the forwarding helper keeps the memoizing lookups from drifting into two instances per scope.
- **Where it's used**: called at startup by each of the three UI heads, only when `UIModuleConfiguration.IsModuleEnabled(configuration, "Conference")` answers true: the Blazor Server host (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`), the WebAssembly client (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web.Client/Program.cs`), and the MAUI host (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`), alongside the other modules' `AddXxxUI()` extensions, each behind the same kind of check. `IdentityTransitionRegistrationTests` pins that the three lookups register as participants resolving the instance the pages read through, and that a second call adds no duplicate.

### ConferenceTrackInfo
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Home` · `MMCA.ADC.Conference.UI/Pages/Home/ADCHomeContent.cs` · Level 0 · record (sealed, internal)

- **What it is**: one row of the landing page's track catalogue: a track `Name`, an `Icon` (a MudBlazor icon path constant), and a `Topics` string listing the track's subject areas.
- **Depends on**: no first-party types. The `Icon` values are MudBlazor `Icons.Material.Filled.*` constants (external).
- **Concept introduced**: this is one of the two static-content records behind [ADCHomeContent](#adchomecontent); the two-tier content model is taught under its sibling, [KeynoteSpeakerInfo](#keynotespeakerinfo).
- **Walkthrough**: a three-property positional record. The whole catalogue is the `ADCHomeContent.Tracks` property, an `IReadOnlyList<ConferenceTrackInfo>` initialized inline as a collection expression with twelve entries, each spanning two lines: the track name and its icon constant on the first, the topics line on the second. They run from "AI Applications & Intelligent Systems" to "Cloud & AI Foundations", with AI infrastructure, data platforms, cloud native, Kubernetes, serverless, infrastructure as code, observability and SRE, security, multi-cloud and edge, and professional development in between. Every `Icon` is a MudBlazor `Icons.Material.Filled.*` constant picked per track (`Psychology`, `Memory`, `Storage`, `Cloud`, `ViewInAr`, `FlashOn`, `CloudQueue`, `Visibility`, `Security`, `DeviceHub`, `Groups`, `School`). Storing the icon as a `string` (rather than a `RenderFragment` or an enum) is what keeps the record a plain data type: the markup passes it straight to `<MudIcon Icon="@track.Icon">` (`ADCHome.razor`).
- **Why it's built this way**: the track list is editorial rather than transactional, so it lives in the assembly instead of behind an API call or a CMS; the remark on [ADCHomeContent](#adchomecontent) names the track catalog alongside the keynote bio as deliberately English-only editorial content, with the localized chrome around it. The collection is a get-only static property, so it is initialized once per process, not per render.
- **Where it's used**: `ADCHomeContent.Tracks`, rendered as the track grid in `ADCHome.razor`: one `MudItem`/`MudCard` per entry, keyed by `track.Name`, showing the icon, the name, and the topics line.

### EventPhase
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Home` · `MMCA.ADC.Conference.UI/Pages/Home/ADCHome.razor.cs` · Level 0 · enum (private)

- **What it is**: the four-state classification of the featured event relative to now: `Unknown`, `Upcoming`, `Live`, `Ended`. It is the single switch the landing page's hero renders from. `Unknown` is the first member, so it is also the field's default value, and its doc comment defines it as no featured event known yet (prerender, read pending, or read failed), in which case the hero shows no date and no countdown digits rather than a guessed date that would visibly jump once the real event arrives. A read that succeeds but finds no published event also stays `Unknown`, because `_event` is still null.
- **Depends on**: nothing.
- **Concept introduced: deriving a render state from a clock instead of storing it.** [Rubric §19, State Management and Data Flow] assesses whether UI state is derived from a single source of truth or duplicated into flags. There is no `IsLive` boolean anywhere on the page: `UpdateCountdown()` recomputes `_phase` every time it runs, first from whether an event is known at all (`_event is null` gives `Unknown`) and otherwise from the injected `TimeProvider` against the converted UTC window, and the markup branches on that one field. Every point where the answer can change (the event load, the countdown reaching zero, the end-of-event timer) recomputes it, so no second flag can disagree with it. The `Unknown` state is the same idea applied to missing data: the page states "nothing known" as a phase instead of inventing a fallback date to classify.
- **Walkthrough**: with an event present, the assignment is a switch expression over `now`: `now < _startUtc` gives `Upcoming`, `now < _endUtc` gives `Live`, anything later gives `Ended`. `ArmPhaseTimerForEventEnd()` reads it as its guard, returning immediately unless the phase is `Live`, which is what makes the Live-to-Ended timer a single one-shot rather than a recurring tick. Because that timer runs on a monotonic clock while the phase reads the wall clock, it can fire a hair early, so `OnEventEnded` calls the arm method again and a phase that still reads `Live` gets a timer for the remainder; `TicketsOnSale()` reads it too, true only for `Upcoming` once loading has ended. In the markup (`ADCHome.razor`) the loading branch comes first (a `PageLoadingState` while `_isLoading`), then `Unknown` renders an empty, `aria-hidden` `countdown-placeholder` block of the countdown's height so the hero does not shift, `Upcoming` renders the `HomeCountdown` child, `Live` renders the "event live" chip plus a button to `/happening-now`, and `Ended` renders the post-event chip. The hero's ticketing button sits outside that branch but is gated on `TicketsOnSale()`, so it shows only in the `Upcoming` phase and only when the event publishes a URL.
- **Why it's built this way**: four named states read far better at the call site than nested date and null comparisons, and keeping the enum private to the component signals it is a view concern, not a domain concept. The live window itself is not defined here: it comes from [CurrentEventSelector](group-17-conference-domain.md#currenteventselector) in the Conference Shared project, which the server's live gate reads too.
- **Where it's used**: the `_phase` field on [ADCHome](#adchome), `UpdateCountdown()` (the only writer), `TicketsOnSale()` and `ArmPhaseTimerForEventEnd()` in the same file, and its Razor markup only. `ADCHomeEventUnknownTests` pins the `Unknown` rendering: no date while the read is pending, no date and no countdown digits when it fails, the keynote and track cards still rendering, and the date and countdown appearing once the event loads (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Home/ADCHomeEventUnknownTests.cs`).

### KeynoteSpeakerInfo
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Home` · `MMCA.ADC.Conference.UI/Pages/Home/ADCHomeContent.cs` · Level 0 · record (sealed, internal)

- **What it is**: the keynote card's content: the speaker's `Name`, `Title` (their role), an optional `Badge` (a recognition chip rendered above the title, e.g. "Microsoft MVP"), the `TalkTitle`, an optional `PhotoFileName`, and `BioParagraphs` as an `IReadOnlyList<string>`.
- **Depends on**: no first-party types. BCL only.
- **Concept introduced: the two-tier content model of a landing page.** The page splits its content into *dynamic* data fetched from the API (dates, venue, name, ticketing link, sponsors and partners, through the three UI services injected at `ADCHome.razor.cs`) and *editorial* data compiled into the assembly (the keynote and the tracks, held by [ADCHomeContent](#adchomecontent) as this record and its sibling [ConferenceTrackInfo](#conferencetrackinfo)). [Rubric §23, Front-End Performance and Rendering] is the payoff: the keynote section and the track grid render with zero network dependency, so a cold or unreachable backend never takes them off the page. `ADCHomeEventUnknownTests` pins that for a failed event read (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Home/ADCHomeEventUnknownTests.cs`). [Rubric §27, Internationalization] is the deliberate exception: the holder class carries a written remark recording that this English-only editorial content is the same copy the API would serve, while the chrome around it is localized instead. The remark carries that decision alone: the [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) convention test, which exempts a deliberate literal per line with an `i18n: allow` marker, scans only `.razor` and `.razor.cs` files, so it never reads this one.
- **Walkthrough**: a six-property positional record. The one place that can hold an instance is the get-only `ADCHomeContent.Keynote` property, which is nullable and has no initializer, so it is `null`: no keynote speaker is announced for the featured edition. The markup branches on it (`ADCHome.razor`): with a speaker it renders the card, and without one it keeps the section heading and shows the localized `Keynote.ToBeAnnounced` line in the name slot, so the section stays on the page between editions and never keeps the previous edition's speaker. `Badge` is its own nullable property, separate from `Title`, so the markup can render it as a chip and omit it for a speaker with none. `BioParagraphs` is a list rather than one string so the template emits each paragraph in its own element instead of relying on whitespace preservation. The record carries only the portrait's *file name*, not a path: `KeynoteImageSrc` composes the `src` from the constant `KeynoteImagePath`, the Razor class library's static web assets root, and returns `null` when there is no speaker or no file name (`ADCHome.razor.cs`). The markup then skips the photo frame and the card renders the name and title without a portrait.
- **Why it's built this way**: the keynote changes once per conference cycle, so a database round-trip and an admin screen would be pure overhead. The doc comment on `Keynote` states the asset rule for whoever announces the next speaker: a WebP at display resolution, 640px square against the 300px CSS frame, placed in this library's `wwwroot/images/speakers`. Because the library serves its own static web assets, one file reaches every head. The markup adds `loading="lazy"` with the reason inline: the keynote sits below the hero, so it is never the largest-contentful-paint element, and `MudImage` splats unmatched attributes onto the rendered `img`, so the hint actually reaches the DOM. Both are [Rubric §23, Front-End Performance and Rendering] in the small.
- **Where it's used**: `ADCHomeContent.Keynote`, read by `ADCHome.KeynoteImageSrc` (`ADCHome.razor.cs`) and by the keynote section of `ADCHome.razor`.

### PublicSessionListFilterState
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/PublicSessionListFilterState.cs` · Level 0 · class (internal static)

- **What it is**: the translation layer between [`PublicSessionList`](#publicsessionlist)'s live filter fields and the flat `string`-to-`string` map that [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) persists per page. Two static methods, `Save` and `Restore`, and no state of its own.
- **Depends on**: only `System.Globalization` and the `RoomIdentifierType` / `EventIdentifierType` aliases. No component base, no injected service, no fetch. The class doc records the placement rule: it is kept beside the page, like [`PublicScheduleRoomOptions`](#publicscheduleroomoptions), so the code-behind holds only the live filter fields and the handlers that change them.
- **Concept introduced, persisted filter state as a pure, audience-aware codec.** The list-page base can only persist strings, so every page that saves filters needs a codec. Writing it as a static pair rather than as two page methods buys three things worth naming.
  1. **A sentinel that distinguishes "cleared" from "never set".** `Save` writes `"all"` when a privileged reader has explicitly cleared the event filter, because an absent key means "no saved state, apply the default" while an empty string would be ambiguous. `Restore` reads that sentinel back as an explicit null plus a resolved flag. `[Rubric §19, State Management & Data Flow]` (assesses that restored state is distinguishable from absent state).
  2. **Persistence itself is audience-scoped.** `persistEventId` is a caller-supplied flag and the parameter doc states the rule: only a privileged reader persists an event choice, because everyone else is always locked to the computed current or next event, so persisting it would only leak into shared URLs. The room filter, by contrast, is persisted for every audience, and the `roomId` doc says why in one sentence: a room only ever narrows within the reader's own event. `[Rubric §26, Front-End Security]` (assesses that a client-persisted preference cannot widen what a reader sees) and `[Rubric §11, Security]`.
  3. **A restore does not reset an id it cannot read.** The event and room branches in `Restore` need both a `TryGetValue` and a `TryParse`, and each current value is passed *in* and returned *out* unchanged when the map has nothing usable, so a corrupt or partial map degrades to "keep what the page already has". The other two filters are simpler: `mySchedule` keeps its value only when the key is missing (any saved text other than `true` turns it off), and a missing `search` becomes an empty string. `[Rubric §24, Forms, Validation & UX Safety]`.
- **Walkthrough**
  - `Save`: writes `search` verbatim, the My Schedule toggle as an invariant `bool` string, the room id as an invariant number or empty, and the event id only when `persistEventId` is true, with the `"all"` sentinel for an explicit clear.
  - `Restore`: parses `eventId` first, accepting `"all"` case-insensitively as an explicit clear and any invariant integer as a pick, setting `eventFilterResolved` in both cases so the page knows not to recompute the default; then `roomId`, then `mySchedule` compared case-insensitively against `"true"`; `search` falls back to empty. An empty `roomId`, which `Save` writes when no room is picked, does not parse, so it keeps the value passed in. The five values leave as one named tuple that the caller destructures straight into its search and My Schedule fields and its event catalog.
  - The method doc records the one thing `Restore` deliberately does not do: a restored room that the resolved event does not offer is dropped afterwards by the page's room-options rescope, not here, because this type never sees the events.
- **Why it's built this way**: the codec is pure and total, so its rules (the sentinel, the audience gate, the keep-on-unparseable behavior) can be exercised without a renderer, and the page's `SaveFilters` / `RestoreFilters` pair holds no string handling of its own. `[Rubric §14, Testability]` and `[Rubric §1, SOLID]`.
- **Where it's used**: called only from [`PublicSessionList`](#publicsessionlist)'s overrides of the base's two filter methods: `SaveFilters`, which passes `persistEventId: _catalog.IsPrivileged && _catalog.EventFilterResolved`, and `RestoreFilters`, which calls `Restore` and then applies the page's own rules (a `?mine=true` link wins over the saved toggle, and a reader known to be signed out loses it).

### ADCHomeContent
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Home` · `MMCA.ADC.Conference.UI/Pages/Home/ADCHomeContent.cs` · Level 1 · class (static, internal)

- **What it is**: the landing page's editorial content, kept out of the code-behind in its own file: the keynote card and the conference track catalog, as two get-only static properties. The keynote slot is currently empty (`null`), which the page renders as "To be announced".
- **Depends on**: [KeynoteSpeakerInfo](#keynotespeakerinfo) and [ConferenceTrackInfo](#conferencetrackinfo) (both declared in this same file), plus MudBlazor's `Icons.Material.Filled.*` constants.
- **Concept introduced: separating content from orchestration inside one page.** [Rubric §18, UI Architecture and Component Design] assesses whether a component has one job and whether its structure makes that job legible. The class summary states the intent: the content is kept beside the page, like the other page-local data holders, so the code-behind stays orchestration only. That is the practical difference between a code-behind that reads as a lifecycle (fetch, classify, arm a timer, dispose) and one where a dozen track descriptions sit between `OnInitializedAsync` and `Dispose`. [Rubric §15, Best Practices & Code Quality] is the follow-on: editing the track list touches exactly one file that contains no logic, so the review is a content review.
  The accessibility is deliberate too. The holder is `internal static` and its two records are `internal sealed`, so they are visible to the page and to nothing outside the assembly except its test project (`InternalsVisibleTo` in the csproj), but unlike the private [EventPhase](#eventphase) enum nested inside [ADCHome](#adchome) they can live in their own file. [Rubric §27, Internationalization]: the class remark is where the English-only decision for this content is recorded, per [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html).
- **Walkthrough**: two static get-only properties, each fixed at type initialization.
  - **`Keynote`**: a nullable [KeynoteSpeakerInfo](#keynotespeakerinfo) with no initializer, so it is `null`. The doc comment defines that as a real state: the featured edition has not announced a speaker, and the keynote section then reads "To be announced". It also records where a portrait goes when there is one: this library's `wwwroot/images/speakers`, as a WebP at display resolution (640px square against the 300px CSS frame), named by `PhotoFileName`. Every head would serve it from `_content/MMCA.ADC.Conference.UI`, the path [ADCHome](#adchome) composes through its `KeynoteImagePath` constant (`ADCHome.razor.cs`).
  - **`Tracks`**: an `IReadOnlyList<ConferenceTrackInfo>` collection expression with the twelve conference tracks.
- **Why it's built this way**: exposing both as `{ get; }` properties rather than mutable members means the content is initialized exactly once per process and shared by every circuit on the server head. Returning `IReadOnlyList<T>` rather than an array keeps the markup's `@foreach` honest about the collection being read-only. Making `Keynote` nullable lets the section stay on the page between editions without keeping the previous edition's speaker, which is the reason the markup comment gives (`ADCHome.razor`).
- **Where it's used**: [ADCHome](#adchome) only: `KeynoteImageSrc` reads `ADCHomeContent.Keynote?.PhotoFileName` (`ADCHome.razor.cs`), and the markup (`ADCHome.razor`) reads `Keynote` once to choose between the speaker card and the placeholder, and `Tracks` for the track grid.

### PublicReadAudience
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/PublicReadAudience.cs` · Level 2 · class (internal static)

- **What it is**: the one audience read the public Conference pages share. Two public methods sit on one private user read: `IsPrivilegedReaderAsync` answers whether the reader behind the cascaded authentication state holds one of [`ConferenceReadAudience`](group-17-conference-domain.md#conferencereadaudience)`.PrivilegedRoles` (class doc), and `SnapshotAudienceScopeAsync` answers which device-local offline snapshot key that reader's public read may land under.
- **Depends on**: `Microsoft.AspNetCore.Components.Authorization` for `AuthenticationState`, `System.Security.Claims` for `ClaimsPrincipal`, [`ConferenceReadAudience`](group-17-conference-domain.md#conferencereadaudience) from `MMCA.ADC.Conference.Shared.Authorization`, and the `GetUserId` claims extension from `MMCA.Common.Shared.Auth`. No injected service and no state; the only field is the `PrivilegedScopeWithoutSubject` constant `"privileged"`.
- **Concept introduced, a fail-closed audience read that still honors cancellation, reused as an offline cache key.** Several pages branch on "is this reader an Organizer or a ContentEditor"; keeping the read in one place fixes the semantics once, and the private `ReadUserAsync` doc states them:
  1. **No cascaded state means the public audience.** A `null` task answers a `null` user before any await, which `IsPrivileged` reads as not privileged.
  2. **The state is awaited, never read synchronously**, so a token that hydrates asynchronously (from the HttpOnly cookie on the web heads, from `SecureStorage` on the MAUI head) is settled before the role test runs. The callers' own comments explain why that ordering matters for them (see [`PublicEventList`](#publiceventlist) and [`PublicEventDetail`](#publiceventdetail)).
  3. **A faulted state degrades to the narrowest audience, a cancellation does not.** The catch filter is `ex is not OperationCanceledException`, so an unreadable auth state answers a `null` user and the public page still renders, while a cancellation propagates to the caller's own teardown handling. The `CA1031` suppression carries its reason inline. `[Rubric §26, Front-End Security]` (fail closed to the narrower audience) and `[Rubric §11, Security]`.
  4. **The offline snapshot is scoped by audience, not by identity.** The method doc gives the rule: a privileged reader's unfiltered projection is keyed by that reader's subject id so it never answers anyone else on the device, while anonymous readers and attendees share one `null` key because they receive the identical public projection. Keying ordinary readers per subject would strand their own snapshot when an access token expires offline and the reader suddenly reads as anonymous. A privileged reader whose token carries no subject falls back to the `"privileged"` constant, so a privileged projection never lands under the shared public key. `[Rubric §26, Front-End Security]` (a cached privileged view cannot leak to a narrower audience).
- **Walkthrough**
  - `IsPrivilegedReaderAsync(Task<AuthenticationState>?)`: an expression body, `IsPrivileged(await ReadUserAsync(...))`.
  - `SnapshotAudienceScopeAsync(Task<AuthenticationState>?)`: reads the user once, then returns `user.GetUserId()` formatted with `CultureInfo.InvariantCulture`, or `"privileged"` when that is null, for a privileged reader, and `null` otherwise.
  - `IsPrivileged(ClaimsPrincipal?)`: `user is not null && PrivilegedRoles.Any(user.IsInRole)`.
  - `ReadUserAsync(Task<AuthenticationState>?)`: null guard, `(await task).User`, and the filtered `catch` returning `null`.
- **Why it's built this way**: the audience decision gates what a public page shows (a grid, a breadcrumb, a redirect) and, for the session list, which offline snapshot it reads and writes, so its edge cases (no state, a faulted state, a cancelled state) must answer identically everywhere. Routing both public methods through one `ReadUserAsync` and one `IsPrivileged` means the role test and the cache key can never disagree about who is privileged. One `internal static` helper makes that a property of the code rather than of copies kept in step by hand, and it is unit-testable without a renderer. `[Rubric §14, Testability]`.
- **Where it's used**: [`PublicEventList`](#publiceventlist), [`PublicEventDetail`](#publiceventdetail) and [`PublicSpeakerList`](#publicspeakerlist), each assigning `_isPrivileged` from `IsPrivilegedReaderAsync`. [`PublicSessionEventCatalog`](#publicsessioneventcatalog) calls both methods in its `LoadAsync` and exposes the results as `IsPrivileged` and `SnapshotAudienceScope`, which [`PublicSessionList`](#publicsessionlist) reads for its filter persistence and passes as the offline snapshot's `AudienceScope`. `PublicReadAudienceTests` pins the behaviors of both methods: for `IsPrivilegedReaderAsync`, a cancelled task and a thrown `OperationCanceledException` both propagating (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Public/PublicReadAudienceTests.cs`), a faulted state reading as non-privileged, a privileged reader keyed by subject id, a subject-less privileged reader still kept off the shared key, and attendees, anonymous readers and a missing state sharing the public key.

### PublicScheduleRoomOptions
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/PublicScheduleRoomOptions.cs` · Level 3 · class (internal static)

- **What it is**: the pure functions behind the public schedule's Room picker and Room column. Given the events that the page's [`PublicSessionEventCatalog`](#publicsessioneventcatalog) has already loaded, `IndexNames` builds the id-to-name map the list renders with, and `Scope` returns the ordered room options for the active event filter plus the room filter that survives that scoping.
- **Depends on**: [`RoomDTO`](group-17-conference-domain.md#roomdto) from `MMCA.ADC.Conference.Shared.Rooms` and [`EventDTO`](group-17-conference-domain.md#eventdto) from `MMCA.ADC.Conference.Shared.Events`, plus the `RoomIdentifierType` and `EventIdentifierType` aliases. Nothing else: no injected service, no fetch, no component base.
- **Concept introduced, the derived filter option set with a self-healing selection.** Two ideas are worth extracting from a small file.
  1. **Derive, do not fetch.** The class doc states the rule: the page already reads `/events?includeChildren=true`, so its rooms are in memory and narrowing the schedule by room costs zero extra round trips. The same doc records the security consequence that comes for free: that events read is published-only for non-privileged audiences server-side, so an unpublished event's rooms never reach those readers' picker. `[Rubric §23, Front-End Performance & Rendering]` (assesses avoidable network work per interaction) and `[Rubric §26, Front-End Security]` (assesses that a client-derived option set cannot widen what the server already scoped).
  2. **A selection that cannot go stale.** The last block of `Scope` re-validates `selectedRoomId` against the freshly scoped list and returns `null` when the room is no longer offered. The comment names both ways that happens: the reader switched events, or a stale choice was restored from saved page state by [`PublicSessionListFilterState`](#publicsessionlistfilterstate). Without it, an unreachable room id would filter every session out and the reader would see an empty schedule with no visible cause. `[Rubric §19, State Management & Data Flow]` (assesses that derived state is reconciled rather than left to drift) and `[Rubric §24, Forms, Validation & UX Safety]`.
- **Walkthrough**
  - `IndexNames`: a nested loop over every loaded event's `Rooms`, adding each `Id`-to-`Name` pair with `TryAdd`. The map outlives one load, so when a Retry runs the load again a room already indexed is skipped rather than throwing. The map it fills is the catalog's `RoomNames` dictionary, added to in place, which is what the list's Room column and mobile card line read.
  - `Scope`: scoping, where a non-null `eventId` takes that event's `Rooms` (an unknown id yields an empty list through the `?? []` fallback) and a null id takes the union across all loaded events (a privileged reader viewing every event; for anyone else the id is null only when there is no event to default to, so the union is empty); shaping, `DistinctBy(r => r.Id)` as a guard on the union (each room belongs to one event, so it normally removes nothing), then `OrderBy(Sort).ThenBy(Name, StringComparer.OrdinalIgnoreCase)` so the picker order is the organizer's intended order with a deterministic case-insensitive tiebreak; reconciliation and the tuple return, which the caller destructures straight into its `Rooms` and `SelectedRoomId` properties.
- **Why it's built this way**: keeping this out of the page and the catalog makes it a plain static function over data, directly unit-testable without a renderer, and each caller needs one line. `[Rubric §14, Testability]` and `[Rubric §1, SOLID]`.
- **Where it's used**: only by [`PublicSessionEventCatalog`](#publicsessioneventcatalog). Its `LoadAsync` calls `IndexNames` once per successful events load. Its private `RefreshRoomOptions` calls `Scope` after each load, on every event-filter change (`SelectEvent`), and when a saved selection is restored over a loaded catalog (`RescopeRestoredSelection`). [`PublicSessionList`](#publicsessionlist) passes the resulting options down to [`PublicSessionListFilterBar`](#publicsessionlistfilterbar)'s `Rooms` parameter and the surviving id to its `SelectedRoomId`.

### ADCHome
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Home` · `MMCA.ADC.Conference.UI/Pages/Home/ADCHome.razor.cs` · Level 9 · class (sealed partial component)

- **What it is**: the conference landing page: hero with a live countdown and a ticketing button, keynote, track catalogue, sponsor strip with a sponsorship call to action, a partners band, and venue block. It loads the events through the UI service layer to find which published event to feature, classifies that event as Upcoming/Live/Ended, loads that event's sponsors and partners, and renders the rest from the compiled-in editorial content in [ADCHomeContent](#adchomecontent). It is shared verbatim by the Web and MAUI heads through the one [ADCHomePageContent](#adchomepagecontent), and its class doc records that a keynote portrait, when one is set, ships once, as a static web asset of this library.
- **Depends on**: [IEventUIService](#ieventuiservice), [ISponsorUIService](#isponsoruiservice), and [IPartnerUIService](#ipartneruiservice) for the three reads, an injected `TimeProvider` as the page's only clock and timer source, [EventDTO](group-17-conference-domain.md#eventdto) for the featured event, [SponsorDTO](group-17-conference-domain.md#sponsordto) and [PartnerDTO](group-17-conference-domain.md#partnerdto) for the grouped strips, [EventPhase](#eventphase) (a private inner enum), [ADCHomeContent](#adchomecontent) with its [KeynoteSpeakerInfo](#keynotespeakerinfo) and [ConferenceTrackInfo](#conferencetrackinfo) records, [CurrentEventSelector](group-17-conference-domain.md#currenteventselector) from `MMCA.ADC.Conference.Shared.Events`, [SponsorTier](group-17-conference-domain.md#sponsortier) and [PartnerType](group-17-conference-domain.md#partnertype), and [ConferenceRoutePaths](#conferenceroutepaths) for the "see all sponsors" link. Externals: `IStringLocalizer<ADCHome>` injected in the markup as `L`, `System.Threading.ITimer`, MudBlazor, the Blazor `RendererInfo` API, and the framework's `LifetimeToken()` extension on `CancellationTokenSource` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/ComponentLifetimeExtensions.cs`). It composes one child component of its own, `HomeCountdown`, which lives in the same folder as a single `.razor` file with no code-behind, and two framework components: `PageLoadingState`, and `ExternalLink` for every link that leaves the app (tickets, sponsor and partner sites, the sponsorship packet, the venue map).
- **Concept introduced: rendering correctly across the prerender and interactive passes.** [Rubric §23, Front-End Performance and Rendering] assesses whether a page avoids wasted renders and blocking work; this component is the chapter's clearest case study, and both of its decisions are recorded in the code comments. See [ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html) for the render-mode strategy these two decisions live inside.
  - **Skip the fetch during prerender.** `OnInitializedAsync` checks `RendererInfo.IsInteractive` and, when false, sets `_isLoading = false`, runs `UpdateCountdown()` (which, with no event, yields the `Unknown` phase), and returns without touching the network. The reason is that a server-side call to a cold or unreachable backend would hold up the prerender, and therefore the page load and the post-login `NavigateTo("/")`, for up to the API client's 90-second limit (the comment calls the call untimed). The static fallback (brand name, no date, no countdown digits) renders immediately and the interactive pass loads the real event. Prerender is a one-shot static render, so the timer is moot there. [Rubric §29, Resilience and Business Continuity] is the same point from the availability angle.
  - **Fence the per-second re-render.** The ticking digits live in the `HomeCountdown` child, which owns its own timer, so this page arms only a *one-shot* timer for the Live-to-Ended flip. The method's summary records the alternative: a 1-second timer would tick the entire page for the whole event just to catch this one flip. The child goes further still: it ticks once a minute while more than 65 minutes remain (`SlowTickThreshold`) and switches to once a second only for the final 65 minutes (`MMCA.ADC.Conference.UI/Pages/Home/HomeCountdown.razor`), and it too refuses to start a timer unless `RendererInfo.IsInteractive`.

  Four more rubric threads run through it. [Rubric §22, Responsive and Cross-Browser/Device]: one component compiles into the Blazor Server, WebAssembly, and MAUI heads with no per-head parameter at all: a keynote portrait resolves from the fixed `KeynoteImagePath` constant, `_content/MMCA.ADC.Conference.UI/images/speakers`, the same static-web-asset root every head already loads `adc-ui.css` from. [Rubric §27, Internationalization]: user-facing chrome resolves through `L[...]`, while the strings in the code-behind that must not be translated carry explicit `// i18n: allow` markers with reasons (the brand name, and the postal address). [Rubric §20, Design System and Theming]: the page's scoped stylesheet is a single shared copy rendered by both heads, and an architecture fitness test embeds it and fails the build if it re-hardcodes the brand hex instead of using `var(--mmca-primary)` (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Ui/BrandColorTokenTests.cs`, embedded via `MMCA.ADC.Architecture.Tests.csproj`). [Rubric §14, Testability]: every read of "now" (featured-event selection, the end-of-event delay, the phase switch) goes through the injected `TimeProvider` rather than `DateTime.UtcNow`, and the one-shot timer is created from the same provider, so a test can drive the whole Live-to-Ended flip with a fake clock and no real waiting.
- **Walkthrough**, in lifecycle order:
  - **Constants and state**: `MaxRoster`, a fixed upper bound of `200` on one event's sponsor or partner roster, passed explicitly to the paged reads because the underlying endpoints default to 10 rows and a conference announces dozens, not thousands, then `KeynoteImagePath`, the library's static-web-asset folder for a keynote portrait. Then the three injected UI services, the injected `TimeProvider`, the derived `KeynoteImageSrc`, a `static` property that returns `$"{KeynoteImagePath}/{fileName}"`, or `null` when there is no keynote speaker or no photo file, a `CancellationTokenSource` with a `LifetimeToken` accessor over it, the one-shot `_phaseTimer`, the computed `_startUtc`/`_endUtc`, `_phase`, the nullable `_event` (`EventDTO?`), the grouped `_sponsorTiers` over `SponsorDTO` and `_partnerGroups` over `PartnerDTO`, `_isLoading` (starting `true`), and a `_disposed` guard the timer callback checks. `LifetimeToken` exists because reading `Token` off a disposed source throws `ObjectDisposedException`; `Dispose` cancels before it disposes, so a load that resumes after the reader navigated away gets an already-cancelled token and stops through its `OperationCanceledException` path.
  - **`TicketsOnSale()`**: a method rather than a cached flag, returning true only when `_isLoading` is false and `_phase` is `EventPhase.Upcoming`. The markup reads it on every render to gate the hero ticketing button, which also requires a published `TicketingUrl`, so the Upcoming-to-Live flip from the countdown removes the button without a reload and it never shows while the featured event is still loading (markup comment).
  - **Derived display properties**: `EventName`, `EventDescription`, and `VenueAddress` are each `_event?.X ?? <fallback>`, so the page is fully renderable before and without a successful fetch. The name and address fallbacks are `i18n: allow` literals ("Atlanta Cloud + AI Conference" and the Kennesaw State University address), while the description falls back to the `Fallback.EventDescription` resource, formatted with the event's name. `MapSearchUrl` builds a Google Maps search URL with `Uri.EscapeDataString` over the address.
  - **`HeroTitleParts()`**: splits the event name so the hero can accent the keyword between "Atlanta " and " Conference" (the doc comment's example is "2026 Atlanta Developers Conference", which accents "Developers"; the fallback name accents "Cloud + AI"). It uses `IndexOf`/`LastIndexOf` with `StringComparison.Ordinal` and falls back to rendering the whole name plain when the name does not match the brand shape, which is why an arbitrary event name never renders broken markup; the markup branches on the accent being non-empty.
  - **`OnInitializedAsync`**: creates the CTS, takes the prerender short-circuit described above, otherwise awaits `LoadEventAsync()` first (both follow-up reads need the featured event id), then runs `LoadSponsorsAsync()` and `LoadPartnersAsync()` side by side under one `Task.WhenAll`. The comment gives the reason: both depend only on the featured event, write separate fields, and each swallows its own failure, so running them together costs the landing page one round trip instead of two. It then arms the phase timer.
  - **`LoadEventAsync`**: calls `EventService.GetAllAsync(cancellationToken: LifetimeToken)` and, on a successful [Result](group-01-result-error-handling.md#result), picks the event with `CurrentEventSelector.SelectCurrentOrNext(...)` passing three accessor lambdas plus `TimeProvider.GetUtcNow().UtcDateTime`. The candidates are `events.Where(e => e.IsPublished)`: the endpoint scopes only non-privileged callers to published events, while an Organizer or ContentEditor reads it unscoped, so a draft edition has to be filtered out here or the landing page would feature it (tagged OBS-7). The comment is also the reason it is not a `FirstOrDefault`: an unordered first-item pick would pin the oldest seeded event. A failed read (API unavailable) surfaces as an unsuccessful `Result` handled by the `if`, which simply leaves `_event` null and the fallback defaults in place; the only exception caught is `OperationCanceledException`, meaning the component was disposed mid-load. The `finally` block always clears `_isLoading` and recomputes the countdown, so no failure path leaves a spinner on screen.
  - **`LoadSponsorsAsync`**: returns immediately when no event was featured, then calls `SponsorService.GetPagedAsync` filtered to the featured event, `pageNumber: 1`, `pageSize: MaxRoster`, sorted by `Sort` ascending, under `LifetimeToken`, and on a successful page reduces `sponsors.Items` to a tier-grouped list: tiers ascending in package order (Platinum first, per the comment), each tier ordered by `Sort` then `Name`. The event scoping happens server-side; the method's remarks record that the server filters to the featured event the way `PublicSponsorList` does, so a second published edition's sponsors never bleed onto this page, and that any failure leaves the list empty, which falls back to the sponsorship-packet call to action rather than a blank strip. Its one catch arm is `OperationCanceledException`.
  - **`LoadPartnersAsync`**: the same shape as `LoadSponsorsAsync` one method up: returns immediately with no featured event, otherwise calls `PartnerService.GetPagedAsync` the same way, again under `LifetimeToken`, and reduces a successful page's `partners.Items` to the type-grouped list, Community first. Its one catch arm mirrors the sponsor load and an unsuccessful page leaves `_partnerGroups` empty, which hides the whole partners band rather than rendering a partial one.
  - **`EventFilter`**: a small static helper that builds the one-entry `{"EventId": ("equals", eventId)}` filter dictionary both `GetPagedAsync` calls pass, formatting the id with `CultureInfo.InvariantCulture` so the filter value is stable regardless of the host's culture.
  - **`UpdateCountdown`**: with no featured event it sets `_phase` to `Unknown` and returns. Otherwise it takes the event's UTC window from one call, `CurrentEventSelector.GetLiveWindowUtc(_event.StartDate, _event.EndDate, _event.TimeZone)`; the comment records that this is the one live window every surface and the server live gate share: 08:00 on the first day through the midnight after the last, in the event's zone, with the spring-forward-gap guard applied (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/CurrentEventSelector.cs`). `now` is read from `TimeProvider` and `_phase` is then assigned from the switch described under [EventPhase](#eventphase).
  - **Phase timing**: `OnCountdownElapsedAsync` handles the `Elapsed` callback the `HomeCountdown` child raises at zero: it recomputes the phase, re-arms, and returns the `InvokeAsync(StateHasChanged)` task directly (the method is not `async`). `ArmPhaseTimerForEventEnd` returns unless the phase is `Live`, then measures the remaining time against `TimeProvider.GetUtcNow()`. If the end has already passed since the phase was read, it recomputes and re-renders on the spot, because no timer is left to do it; otherwise it disposes any prior timer and schedules one callback at `untilEnd` through `TimeProvider.CreateTimer`, with `Timeout.InfiniteTimeSpan` as the period, meaning fire once and never repeat. `OnEventEnded` returns if `_disposed`, recomputes the phase, then calls `ArmPhaseTimerForEventEnd` again before re-rendering. The comment explains the second arm: the timer runs on a monotonic clock while the phase reads the wall clock, so the callback can land a hair before the end and still read `Live`; re-arming for the remainder keeps the hero from sticking on the live chip. Once the phase reads `Ended`, the re-arm is a no-op.
  - **`FormatEventDate`**: returns `null` while no featured event is known, and the markup then holds the line's height with a non-breaking space instead of painting a guessed date. A one-day event shows its single day; an event whose `EndDate` is later shows the first and the last day, joined through the `Hero.DateRangeFormat` resource. The private `FormatDay` formats each day with a pattern read from a *resource* (`L["Hero.DateFormat"]`) against `CultureInfo.CurrentCulture`, so both the layout and the month names follow the selected language ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)).
  - **`Dispose`**: sets `_disposed`, cancels and disposes the CTS, then stops the phase timer (`Change` with `Timeout.InfiniteTimeSpan` for both arguments) and disposes it. Setting the flag first is what makes a callback already in flight return without touching the torn-down component.
  - **The keynote section in the markup** (`ADCHome.razor`): always present, with its heading, but its body depends on `ADCHomeContent.Keynote`. With a speaker it renders the portrait (only when `KeynoteImageSrc` is not null), name, badge, title, talk, and abstract; with `null`, the current value, it renders the localized `Keynote.ToBeAnnounced` line in the name slot.
- **Why it's built this way**: the landing page is also the post-login destination, and the two failure modes its comments guard against have nothing to do with its content: a slow backend blocking the prerender, and a per-second render loop multiplied by every connected circuit. Both are solved structurally (skip the fetch, fence the tick) rather than by tuning, and every dynamic block has a defined empty state, so the page is never blank. Routing the three reads through [IEventUIService](#ieventuiservice), [ISponsorUIService](#isponsoruiservice), and [IPartnerUIService](#ipartneruiservice) keeps the event-scoping filter server-side and lets the page consume the same [Result](group-01-result-error-handling.md#result)-based service layer the group's other pages use. The conditional calls to action follow the same discipline: the hero ticketing button and the sponsorship packet block each render only when the featured event publishes the corresponding URL, and hide entirely otherwise rather than offering a dead link, which the markup comments state at both sites. The whole sponsors band hides when there are neither announced tiers nor a packet URL, as the partners band does when it has no groups. The ticketing button is further gated on `TicketsOnSale()`, so the page never sells tickets to an event already under way or over.
- **Where it's used**: resolved as the home component by [ADCHomePageContent](#adchomepagecontent), the one adapter beside it in the same folder, whose `ComponentType` is `typeof(ADCHome)` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Home/ADCHomePageContent.cs`) and which all three heads register. [Rubric §28, Front-End Testing]: bUnit suites render the page directly (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Home/ADCHomeTests.cs`), covering the hero eyebrow and title class, the "To be announced" keynote, the ticketing call to action with and without a URL, the `TicketsOnSale()` gate while upcoming, once live or over, while loading, and at the live flip, the partners band ordering and empty state, the sponsors band with and without tiers and a packet URL, a live but unpublished event never being featured, and disposal during an in-flight load. A second suite pins the `Unknown` rendering (`ADCHomeEventUnknownTests.cs`, see [EventPhase](#eventphase)), a third drives a fake clock through the end of the event, including a timer that fires just before the end (`ADCHomeEventEndTests.cs`), a fourth pins the wording around the event, including the one-day and multi-day date line in each language (`ADCHomeEventWordingTests.cs`), and a fifth pins that the partner read goes out while the sponsor read is still in flight (`ADCHomeParallelLoadTests.cs`). Two more checks hold it to account from outside: the brand-token fitness test above and the E2E pseudo-localization sentinel, which probes this page's `Location.OpenInMaps` resource and settles on the always-rendered `.location-section`, precisely because that button is static markup rather than event-load-gated (`MMCA.ADC/Tests/E2E/MMCA.ADC.E2E.Tests/Workflows/PseudoLocalizationTests.cs`).
- **Caveats / not-in-source**: the countdown and [CurrentEventSelector](group-17-conference-domain.md#currenteventselector) share one live window, because `UpdateCountdown` reads it from `GetLiveWindowUtc` rather than computing its own: it opens at `DayOneStartLocalTime` (08:00) local on the first day and closes, exclusive, at the midnight after the last day (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/CurrentEventSelector.cs`). When no event loads there is no fallback date: the phase is `Unknown` and the hero shows neither a date nor countdown digits. The remaining hard-coded fallbacks are the brand name and the venue address, both marked `i18n: allow`; the description fallback is a localized resource.

### ADCHomePageContent
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Home` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Home/ADCHomePageContent.cs` · Level 10 · class (sealed)

- **What it is**: the ADC binding of the framework's home-page extension point. It tells the shared `Home.razor` shell which component to render as the landing page ([ADCHome](#adchome)) and what title to show, and it is the one adapter every head registers: Blazor Server, WebAssembly, and MAUI (class doc).
- **Depends on**: [IHomePageContent](group-15-common-ui-framework.md#ihomepagecontent) (implemented, imported from `MMCA.Common.UI.Common.Interfaces`) and [ADCHome](#adchome), referenced by `typeof` in the same namespace. No injected services, no state.
- **Concept introduced: app-supplied content for a shared shell.** The framework ships one generic home shell; each host app registers a single `IHomePageContent` that hands the shell a `ComponentType` and a `PageTitle`. The dependency is inverted: the shared shell never references an ADC page. [Rubric §18, UI Architecture and Component Design] assesses how a reusable shell is specialized per app, and here the entire specialization is two properties. [Rubric §2, Design Patterns] applies as well, since this is a minimal adapter between the shared shell and one app's page. [Rubric §22, Responsive and Cross-Browser/Device]: because the adapter lives beside the page in the Conference UI library rather than in each head, the three heads share not only the page but its binding, and the class doc places the page's editorial image in this library too, as a static web asset shipped once, so no head needs a wrapper page or a base-path override. No such image is in the library while the keynote is unannounced (see [ADCHomeContent](#adchomecontent)).
- **Walkthrough**: two expression-bodied properties. `ComponentType => typeof(ADCHome)` selects the shared landing component directly. `PageTitle => "Atlanta Cloud + AI Conference"` carries an explicit `// i18n: allow` marker because the conference brand name is deliberately not localized ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)).
- **Why it's built this way**: pointing every head at the Conference module's component means the web and MAUI heads render the same marketing surface, and a change to the conference home lands everywhere at once. Keeping the adapter in the same folder as the page it names keeps the pair discoverable together, and it leaves the heads with one registration line each rather than a per-head class.
- **Where it's used**: registered as a singleton `IHomePageContent` by all three heads, each importing `MMCA.ADC.Conference.UI.Pages.Home`: the WebAssembly client (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web.Client/Program.cs`), the Blazor Server host (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`), and [MauiProgram](group-25-adc-host-composition.md#mauiprogram) (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/MauiProgram.cs`). [ADCHome](#adchome)'s class doc names it as the binding through which the Web and MAUI heads share the page.

### SessionAssetComposer

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/SessionAssets/SessionAssetComposer.razor.cs` · Level 0 · class (Blazor code-behind)

- **What it is**: the input surface for one new session material, add-a-link or pick-a-file, the child of
  [`SessionAssetsPanel`](#sessionassetspanel) that holds the draft. It owns the two link text fields
  and validates and normalizes the typed address before ever raising an event; the panel still owns the
  cap check, the actual write, and every status message.
- **Depends on**: [`SessionAssetsPanel`](#sessionassetspanel) as its only host. The markup reads the field
  lengths from [`SessionAssetDTO`](group-17-conference-domain.md#sessionassetdto), the picker's accept list
  from [`SessionAssetLimits`](group-17-conference-domain.md#sessionassetlimits)`.FileInputAccept` and the size
  hint from [`SessionAssetDisplay`](#sessionassetdisplay)`.MaxFileMegabytes`, and renders the shared
  [`FilePickerButton`](group-15-common-ui-framework.md#filepickerbutton). Externals: the Blazor primitives
  `EventCallback<T>` and `InputFileChangeEventArgs`/`IBrowserFile`. It injects no service beyond its
  localizer.
- **Concept introduced, a composer that validates before it emits.** Rather than raise a raw string and let
  the host re-validate, `AddLinkAsync` checks `CanSubmitLink` and normalizes the
  address through `TryNormalizeWebUrl` itself, and only ever raises one of two outcomes:
  `OnAddLink` with the trimmed title and the normalized absolute URL, or `OnInvalidLinkAddress` with no
  payload at all, leaving the host to word the refusal. `[Rubric §19, State Management & Data Flow]`
  assesses where UI state is owned: the draft fields (`_newLinkTitle`, `_newLinkUrl`) live
  entirely in the composer, and `ClearDraft` is the only way the host reaches back in, called
  only once a write has actually succeeded (the host's `AddLinkAsync` calls `_composer?.ClearDraft()` after
  `MutateAsync` reports success).
- **Walkthrough**
  - `Disabled` is one flag the host sets whenever every control should render inert (at the
    session's material cap or mid-write), rather than the composer re-deriving that from state it does not
    own.
  - `_fileInputId` is generated per instance with `Guid.NewGuid():N`, because a page can render several
    panels (the speaker dashboard renders one per session) and a fixed id would collide across composers
    and point the label at the wrong picker.
  - `AddLinkAsync` re-checks `CanSubmitLink`, normalizes through `TryNormalizeWebUrl`, echoes
    the normalized URL back into `_newLinkUrl` (so the speaker sees the address that will actually
    be stored) before raising `OnAddLink` with the trimmed title and normalized URL.
  - `OnFileSelectedAsync` forwards the picked `IBrowserFile` through `OnFileSelected`; it does
    no size or format check itself, that stays the host's job against `SessionAssetLimits`.
  - `TryNormalizeWebUrl` accepts a value that already parses as an absolute `http`/`https`
    URL as-is (an `Ordinal` scheme comparison, the same http-or-https rule the domain invariant and the
    FluentValidation rule apply server-side) and refuses an absolute value with any other scheme. A value
    that does not parse but contains `://` is refused too. Any other value is prefixed with `https://` and
    re-parsed, so a speaker pasting `github.com/me/repo` is treated as a web address rather than rejected
    outright.
- **Why it's built this way**: keeping the add-link fields and their normalization out of the panel keeps
  the panel's `MutateAsync` gateway focused on the write itself, and gives the input surface a
  `ClearDraft` the host can call only when a write actually lands, so a refused write leaves the speaker
  with what they typed instead of silently emptying the fields.
- **Where it's used**: rendered inside [`SessionAssetsPanel`](#sessionassetspanel)'s markup as the add-material
  affordance, only when the panel's `CanManage` is true. `SessionAssetsPanelTests` covers the normalization
  and the refusal through the panel
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/SessionAssets/SessionAssetsPanelTests.cs`).

### NewestLoadTracker<T>
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/NewestLoadTracker.cs` · Level 0 · class (internal sealed, generic)

- **What it is**: a tiny tracker that makes overlapping asynchronous loads all resolve to the result of the newest one. `Track` records a load as the newest and returns a task that completes with the newest load's result.
- **Depends on**: nothing beyond `Task<T>`; the only state is `_newest`.
- **Concept introduced, newest wins without cancelling.** A grid can issue a second `ServerData` call while the first is still waiting on a prerequisite. Rather than let the superseded call paint its own (possibly empty) page, `NewestResultAsync` awaits its own load, then loops while `_newest` is a different task, switching to it and awaiting it, until the task it just finished is the newest. Calls that overlap therefore all return the same final data. The doc states the contract: call `Track` before anything yields, so an earlier load resuming afterwards already sees this one as its successor. `[Rubric §19, State Management & Data Flow]`.
- **Walkthrough**
  - `Track(load)` assigns `_newest = load` and returns `NewestResultAsync(load)`, so the assignment happens synchronously on the caller's turn.
  - `NewestResultAsync`: the `while (_newest is { } newest && !ReferenceEquals(newest, load))` loop advances `load` and `data` until nothing newer exists, then returns `data`.
- **Why it's built this way**: the class remarks say `MudDataGrid` applies whichever `ServerData` call completes last, not the newest one. The pinned MudBlazor 9.16.0 does not: it cancels the earlier call's token and discards its result, so the tracker is a second guard rather than the only one. The framework list base ([`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto)) chains overlapping loads the same way, but only from the moment a load reaches its fetch, and this page first waits for its event scope. Making the superseded load answer with the newer result covers that wait too.
- **Where it's used**: held as `_gridLoads` and applied in `PublicSessionList.LoadServerData`, where it fixes the U-35 case of a load superseded while waiting on the event scope.

### PublicSessionEventScope
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionEventScope.cs` · Level 0 · class (internal sealed)

- **What it is**: the coordinator for the page's events lookup. It remembers the initial lookup task, reports whether a lookup is still pending, and lets overlapping grid loads await it, re-issuing it at most once while the scope is unresolved so the Retry button heals a transient failure.
- **Depends on**: nothing beyond `Task` and delegates supplied by the caller (`scopeUnresolved`, `reissue`, `onReissued`); state is `_lookup` and `_resolutionsInFlight`.
- **Concept introduced, a shared single re-issue.** Several grid loads can wait on the same failed lookup. `EnsureAsync` counts itself in `_resolutionsInFlight`, awaits the current lookup, and if the lookup it waited on has since been replaced by a sibling load's re-issue it joins that new one instead and marks itself as retried. It only re-issues when it has not retried and the scope is still unresolved, storing the new task in `_lookup` and calling `onReissued` so the page can re-render its pending state. Loads that waited on the same failed lookup therefore share one extra lookup, and a lookup that keeps failing ends every waiting load on the failed state; a load that starts later may re-issue once again. `[Rubric §29, Resilience & Business Continuity]`.
- **Walkthrough**
  - `Pending` is true while `_lookup` has not completed or any `EnsureAsync` call is still resolving, because a resolving load may yet re-issue a failed lookup.
  - `Start(lookup)` records the page's initial lookup and returns it for the caller to await.
  - `EnsureAsync` decrements `_resolutionsInFlight` in a `finally`, so `Pending` cannot stick after a fault.
- **Why it's built this way**: the class doc states it: the page stays a container while the lookup, its retry and the pending state live in one place. The shared retry is pinned through the rendered page by `PublicSessionListRetryRaceTests` (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Public/Sessions/PublicSessionListRetryRaceTests.cs`).
- **Where it's used**: held as `_eventScope` by [`PublicSessionList`](#publicsessionlist); `Start` is called in `OnInitializedAsync`, `Pending` backs `EventsLookupPending`, and `EnsureAsync` backs `EnsureEventScopeAsync`.

### MyScheduleArrival
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/MyScheduleArrival.cs` · Level 0 · class (internal sealed)

- **What it is**: a two-field edge detector that recognises the My Schedule deep link (`?mine=true`) arriving as a parameter update on a schedule list that is already open, rather than as a fresh page load (class doc, tags A-23 and Run 20 D4).
- **Depends on**: nothing; its only state is the last `mine` value seen, `_last`, and whether any parameter set has been seen yet, `_seen`.
- **Concept introduced, telling a later arrival from the first load.** The list page rewrites its URL without `mine` after its first load, so a home-screen shortcut tapped while the list is open turns the value from unset to true with no fresh initialization; the first parameter set is the fresh load itself, which the page's `OnInitializedAsync` already handles. `Arrived(mine)` therefore reports true only when `mine` is true, was not true last time, and an earlier parameter set has already been seen, then records the value and marks the instance as seen. The first call can never report an arrival, which is what keeps the two paths from both acting on one deep link. `[Rubric §25, Navigation & Information Architecture]`.
- **Walkthrough**
  - `Arrived` is the only member: it takes the page's current `mine` query value and returns whether this call is a later arrival of `mine=true`. It updates its state on every call, so a repeated `true` (no transition) does not fire twice.
- **Why it's built this way**: Blazor reuses the open page component and only re-supplies query parameters when the URL changes, so the transition has to be detected across `OnParametersSetAsync` calls; holding that rule in a small class keeps the page's lifecycle override to one condition.
- **Where it's used**: held as `_mineArrival` by [`PublicSessionList`](#publicsessionlist) and called in its `OnParametersSetAsync`, where an arrival sends a signed-out reader to sign in exactly as a fresh deep-link load does.

### SessionAssetDisplay

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/SessionAssets/SessionAssetDisplay.cs` · Level 2 · internal static class

- **What it is**: a small, stateless helper shared by the session-materials components: it picks the
  icon for an asset, formats a byte count for display and states the upload cap in megabytes. It holds no
  mutable state; the only input beyond the arguments is the current culture, which `FormatSize` reads.
- **Depends on**: [`SessionAssetDTO`](group-17-conference-domain.md#sessionassetdto),
  [`SessionAssetKind`](group-17-conference-domain.md#sessionassetkind) and
  [`SessionAssetLimits`](group-17-conference-domain.md#sessionassetlimits)`.MaxFileBytes`. Externals:
  MudBlazor `Icons.Material.Filled.*`, `System.Collections.Frozen.FrozenDictionary`, `System.Globalization.CultureInfo`.
- **Concept introduced, deriving display facts instead of storing them.** Neither the icon nor the
  formatted size is persisted anywhere; both are computed on demand from the asset's `Kind`, its
  stored file name (or URL path) and its byte count, so a rendering change (a new icon, a different rounding) touches this one file and nothing
  in the data model.
  `[Rubric §15, Best Practices & Code Quality]` assesses whether a number lives in one place: the upload
  cap shown in the UI hint and the over-size message is `MaxFileMegabytes`, derived from
  `SessionAssetLimits.MaxFileBytes` by division rather than restated as a literal, so the client hint and
  the server-enforced cap cannot drift apart.
  `[Rubric §27, Internationalization]` assesses whether user-facing text is externalized: `FormatSize`
  returns the numeric amount and a resource key (`"Size.Megabytes"`, `"Size.Kilobytes"`, `"Size.Bytes"`),
  not a formatted sentence, so the caller composes it through its own localizer and a Spanish reader sees
  "1,4 MB" rather than an English-punctuated string.
- **Walkthrough**
  - `IconsByExtension` is a `FrozenDictionary<string, string>` built over
    `StringComparer.OrdinalIgnoreCase`, mapping seven extensions (`.pdf`, `.pptx`, `.docx`, `.xlsx`, `.zip`, and `.md` / `.txt` sharing the article icon) to MudBlazor icons. Its doc comment gives both choices: the comparison ignores case, so `deck.pptx` and `DECK.PPTX` name the
    same format, and a lookup rather than a switch makes the closed set read as data, so adding a format is
    one entry. Because the comparer owns the casing, no extension is ever upper- or lower-cased.
  - `IconFor(SessionAssetDTO asset)` null-guards, returns the link icon outright
    for `SessionAssetKind.Link`, and otherwise looks `ExtensionOf(asset)` up in
    `IconsByExtension` through `GetValueOrDefault`, falling back to the generic `InsertDriveFile` icon.
  - `FormatSize(long sizeBytes)` picks the largest unit the value clears (megabytes, then
    kilobytes, then bytes) and rounds through `Round`, which formats with
    `"0.#"` under `CultureInfo.CurrentCulture` so the decimal separator matches the active locale.
  - `ExtensionOf(SessionAssetDTO asset)` reads the extension off the stored blob name
    first, and only falls back to the asset's `Url` when the blob name is blank. It
    returns `Path.GetExtension(name)` as stored, with its dot and in its original case. The doc comment
    gives the hazard: a blob URL can carry a signature query string, and an extension taken from that would
    be the query rather than the format. The fallback avoids it as well, because it reads
    `uri.AbsolutePath`, which has no query.
- **Why it's built this way**: both helpers are side-effect-free, so a component that needs an
  icon or a formatted size calls a static method instead of duplicating the lookup or the rounding logic,
  and the panel and the public list cannot drift apart. The words themselves stay in each component's own
  resource set.
- **Where it's used**: `IconFor` renders the material icon on
  [`SessionAssetsPanel`](#sessionassetspanel) and [`SessionAssetsDownloadList`](#sessionassetsdownloadlist);
  `FormatSize` backs `DescribeSize` on both of those components; `MaxFileMegabytes` is quoted in
  [`SessionAssetsPanel`](#sessionassetspanel)'s over-size message and in
  [`SessionAssetComposer`](#sessionassetcomposer)'s accepted-formats hint.
  The icon lookup is pinned by `SessionAssetDisplayIconTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/SessionAssets/SessionAssetDisplayIconTests.cs`).
- **Caveats / not-in-source**: the seven extensions are the same seven that
  `SessionAssetLimits.AllowedFileExtensions` accepts, but the two lists are separate declarations: a format
  added to the allow-list alone is accepted and shows the generic file icon.

### PublicSessionListFilterBar
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionListFilterBar.razor.cs` · Level 3 · class (Blazor code-behind)

- **What it is**: the presentational filter bar for [`PublicSessionList`](#publicsessionlist): the privileged-reader Filter-by-Event picker (or the locked "Showing" chip for everyone else), the debounced title search box, the Room picker, the All Sessions / My Schedule toggle, and the share-my-schedule action (class doc).
- **Depends on**: [`EventDTO`](group-17-conference-domain.md#eventdto) and [`RoomDTO`](group-17-conference-domain.md#roomdto); [`IScreenshotService`](group-26-device-capability-layer.md#iscreenshotservice), [`IShareService`](group-26-device-capability-layer.md#ishareservice), and [`IToastService`](group-15-common-ui-framework.md#itoastservice). Its `Rooms` option set is produced by [`PublicScheduleRoomOptions`](#publicscheduleroomoptions).
- **Concept introduced, the container/presentational split.** The bar owns **no** filter state. Every value arrives as a `[Parameter]` and every change leaves through a matching `EventCallback`: `IsPrivileged`, `CatalogPending`, `Events`, `SelectedEventId` / `SelectedEventIdChanged`, `SearchString` / `SearchStringChanged`, `Rooms`, `SelectedRoomId` / `SelectedRoomIdChanged`, and `ShowMyScheduleOnly` / `ShowMyScheduleOnlyChanged`. The page stays the single source of truth and the bar is a pure view over it, with no lifecycle method of its own. `[Rubric §18, UI Architecture & Component Design]` (assesses decomposition and separation of layout from behavior) and `[Rubric §19, State Management & Data Flow]` (assesses where mutable state lives): with nothing to initialize, the bar cannot drift from the data the grid actually fetched.
  Four details reward a close read. The parameter is `IsPrivileged`, not "is organizer", because the privileged read audience is a role set ([`ConferenceReadAudience`](group-17-conference-domain.md#conferencereadaudience)) rather than one role; the picker also needs an interactive renderer and more than one event. `CatalogPending` (tag Run 22 D9) is true while the event catalog is still loading: the event slot and the room slot then render a same-height 56px `MudSkeleton` placeholder (`PublicSessionListFilterBar.razor`), so the controls that arrive with the catalog do not shift the page; the page feeds it its own `EventsLookupPending` (`PublicSessionList.razor`). `Rooms` documents its own empty case: an empty list hides the Room picker entirely, because an event with no rooms has nothing to narrow by, so a control with no meaningful options is removed rather than shown disabled (`[Rubric §24, Forms, Validation & UX Safety]`). And the localizer injected in the markup is `IStringLocalizer<PublicSessionList>`, not one of its own (`PublicSessionListFilterBar.razor`), so the split into three components did not split the page's resource file into three. `[Rubric §27, Internationalization]`.
- **Walkthrough**
  - `GetSelectedEventName()`: resolves the chip label from the passed-in `Events` list, returning empty when nothing is selected.
  - `ShareScheduleAsync()`: its button shows only to a signed-in reader in the My Schedule view on a device where `Screenshot.IsSupported` is true. It captures the current view to a file through [`IScreenshotService`](group-26-device-capability-layer.md#iscreenshotservice) and hands it to [`IShareService`](group-26-device-capability-layer.md#ishareservice) as `image/png`; a null capture or a failed share collapses into one warning toast, and the `||` short-circuit means a null path never reaches the share call. The whole body sits in a `try` that swallows `OperationCanceledException` as expected disposal or an InteractiveAuto transition and turns any other exception into the same warning toast: it runs from an `OnClick` callback, where on the native heads an escaped exception is fatal to the host (tag A-08). The broad catch is the one deliberate CA1031 exception in the file, so the suppression is scoped to that single `catch` line by a `#pragma warning disable` / `restore` pair carrying the same justification rather than silenced project-wide. This is a native-head capability ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)) that degrades quietly on the web. `[Rubric §29, Resilience & Business Continuity]`.
- **Why it's built this way**: pushing all filter state to the page means the same chrome can sit above both the desktop grid and the mobile card list without either layout owning a second copy of the filters.
- **Where it's used**: rendered once by [`PublicSessionList`](#publicsessionlist) (`PublicSessionList.razor`); its callbacks land on that page's `OnEventFilterChanged`, `OnSearchChanged`, `OnRoomFilterChanged` and `OnMyScheduleToggled` handlers.

### PublicSessionBookmarkState
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionBookmarkState.cs` · Level 4 · class (internal sealed, primary constructor)

- **What it is**: the reader-and-bookmarks state for [`PublicSessionList`](#publicsessionlist): whether the reader is signed in, their user id, and the dictionary of starred sessions (session id to bookmark id). The same dictionary instance is handed to [`PublicSessionListView`](#publicsessionlistview), which patches it in place as stars toggle. Its values are nullable `UserSessionBookmarkIdentifierType?`: a star set by an add queued offline has no server bookmark id yet, so its value is `null` until the next read ([ADR-144](https://ivanball.github.io/docs/adr/144-offline-writes-and-delta-reads.html)).
- **Depends on**: the cascaded `Task<AuthenticationState>?` and the optional [`ISessionBookmarkUIService`](group-22-engagement-module.md#isessionbookmarkuiservice) as primary-constructor parameters; [`ClaimsPrincipalExtensions`](group-08-auth.md#claimsprincipalextensions)'s `GetUserId`; [`Result`](group-01-result-error-handling.md#result) for the kept failure.
- **Concept introduced, a load whose failure is kept rather than thrown.** The state is built from the page's cascaded authentication task and its already-resolved bookmark service, so it has no `[Inject]` surface of its own. `StartLoad` runs `LoadAsync` and stores the task, because the page must start it eagerly: the grid's first `ServerData` call can race ahead of initialization. `[Rubric §19, State Management & Data Flow]` (assesses where mutable state lives and how loads are ordered).
- **Walkthrough**
  - `LoadAsync` returns immediately when there is no authentication task or no bookmark service, so a disabled Engagement module leaves the reader anonymous with an empty dictionary. Otherwise it awaits the authentication state, reads the id through `GetUserId` (accepting both the `sub` claim and the `NameIdentifier` form the bearer handler maps it to), sets `CurrentUserId` and `IsAuthenticated`, and loads the bookmarked ids. The failure is stored in `_loadFailure` and a success replaces `BookmarkedSessions`, widening each server-confirmed id to the nullable value type so the read and an offline-queued star share one dictionary shape. `OperationCanceledException` is swallowed as expected disposal or an InteractiveAuto transition.
  - `EnsureAsync(showMyScheduleOnly)` awaits the load task and returns `null` unless My Schedule is active for a signed-in reader whose read failed. In that case it re-issues the load once and returns what `_loadFailure` then holds: `null` when the retry succeeded, or the new failure, so the page shows an error, not an empty schedule. Plain browsing is unaffected: a failed read only leaves the stars unset. `[Rubric §29, Resilience & Business Continuity]`.
- **Why it's built this way**: My Schedule is the one view that cannot be answered without the bookmark read, so the failure has to be kept somewhere the fetch path can see it. Holding it here keeps that rule out of the page.
- **Where it's used**: created per page initialization as `_bookmarks`, awaited by `FetchSessionsAsync` through `EnsureAsync`, and read for `IsAuthenticated` and `BookmarkedSessions` when building the request; the page's markup hands `IsAuthenticated`, `CurrentUserId` and the `BookmarkedSessions` instance down to [`PublicSessionListView`](#publicsessionlistview) (`PublicSessionList.razor`).

### PublicSessionListView
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionListView.razor.cs` · Level 4 · class (Blazor code-behind)

- **What it is**: the presentational session-list view for [`PublicSessionList`](#publicsessionlist): the mobile infinite-scroll card list and the desktop server-paged data grid, including the inline bookmark stars and their toggle flow (class doc).
- **Depends on**: [`SessionDTO`](group-17-conference-domain.md#sessiondto), the optional [`ISessionBookmarkUIService`](group-22-engagement-module.md#isessionbookmarkuiservice) and the [`BookmarkWriteOutcome`](group-22-engagement-module.md#bookmarkwriteoutcome) its `SetBookmarkedAsync` returns, [`SpeakerInfo`](#speakerinfo), [`Result`](group-01-result-error-handling.md#result) in the mobile fetch delegate's signature, [`ConferenceRoutePaths`](#conferenceroutepaths), [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem), [`IToastService`](group-15-common-ui-framework.md#itoastservice) and [`IHapticFeedbackService`](group-26-device-capability-layer.md#ihapticfeedbackservice), plus MudBlazor's `MudDataGrid<T>` / `GridState<T>` / `GridData<T>` and `NavigationManager`.
- **Concept introduced, the presentational child that patches container-owned state in place.** Like [`PublicSessionListFilterBar`](#publicsessionlistfilterbar), the view owns no fetch or filter state: the page hands down its `ServerData` and `FetchPageResult` delegates, its paging parameters, the speaker and room lookups, its layout-known, loading, failure and empty-confirmed flags, and the shared `BookmarkedSessions` dictionary. The subtlety is that the view **mutates that dictionary in place** when a star is toggled (`AddBookmarkAsync` writes `BookmarkedSessions[sessionId] = outcome.BookmarkId`, `RemoveBookmarkAsync` removes), so the page's My Schedule fetch, which reads the same dictionary to scope the query, sees the change without a round trip. The dictionary's values are nullable: a star set by an add queued offline maps to a `null` bookmark id until the next read. The class doc names the sibling that uses the same pattern, [`SessionLivePollPanel`](group-23-engagement-live-layer.md#sessionlivepollpanel). It also exposes the captured `Grid` and the phone card list as `MobileList` so the page's [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) overrides (`GridRef`, `MobileListRef`) keep restoring rows-per-page and current page and let the base save its filters before the phone list reloads. `[Rubric §18, UI Architecture & Component Design]` and `[Rubric §19, State Management & Data Flow]`: the starred set has one owner (the page, which loads it) and, after a load, one place that changes it (this component).
  The class doc also records a deliberate omission: the list shows no track or category chips, because the detail page is where a session's categories are read and the list stays scannable on time, speakers, and room. `[Rubric §25, Navigation & Information Architecture]`.
- **Walkthrough**
  - `IsLayoutKnown` is the page's own [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto)`.IsLayoutKnown` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs`), passed down in `PublicSessionList.razor`. It is false until the first viewport notification, while `IsMobile` is only its default, so until then the view renders neither layout: the markup shows a shared viewport-high `list-layout-pending` placeholder with an indeterminate progress bar and fetches nothing (`PublicSessionListView.razor`, tag X-17). The parameter defaults to `true`, so a host that never supplies it renders a layout at once. `[Rubric §23, Front-End Performance & Rendering]`.
  - `Loading`, `LoadFailed` and `EmptyConfirmed`: three page-owned parameters, all passed down by the page (`PublicSessionList.razor`). `Loading` is the page's load in flight or the event scope still pending; `LoadFailed` drives the inline error-with-retry empty content. `EmptyConfirmed` is a parameter rather than a value the view derives: the page passes its [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto)`.EmptyConfirmed` (the newest load completed with no rows) AND its event scope resolved (`PublicSessionList.razor`). The doc records why it cannot be derived from `Loading`: the loading state ends, and renders, before `MudDataGrid` has received the rows, and the grid paints `NoRecordsContent` in every render where it holds none, so a gate on the flags flashed the empty text before a non-empty page (U-35). Both `ListNoRecordsContent` slots consume it (`PublicSessionListView.razor`). `[Rubric §24, Forms, Validation & UX Safety]`.
  - `ReloadAsync` is private: it resets `MobileList` on a phone and otherwise reloads the grid's server data, for a retry or a removed My Schedule row. Its doc states the boundary: no filter changed, so nothing is saved, and a filter change goes through the page instead.
  - `IsBookmarked` is a dictionary lookup, so star state costs no request per row.
  - `CanBookmark`: a session is bookmarkable only when the user is authenticated, the Engagement-owned service resolved, the session is not a service session, and [`SessionStatuses`](group-17-conference-domain.md#sessionstatuses)`.IsEligible` accepts its status. The comment records this as the BR-49 allow-list (unset or `"Accepted"`), the same rule the server-side bookmark validation applies, precisely so the UI never shows a star the server would then reject. `[Rubric §11, Security]` and `[Rubric §24, Forms, Validation & UX Safety]`.
  - `ToggleBookmarkAsync`: guards re-entry with a **per-session** `HashSet` (`_togglingSessionIds`) whose `Add` doubles as the guard test, fires `Haptics.Click()` (a no-op off native heads), then removes when the session is a key in the dictionary and adds otherwise, so a starred session with a `null` id still toggles to a remove. It catches `OperationCanceledException` as expected teardown or an InteractiveAuto transition and clears the guard entry in the `finally`. The comment on the field gives the reason for a per-session guard: a single global in-flight flag made one slow toggle swallow every other star's click, so the list stopped responding until that request came back.
  - `RemoveBookmarkAsync`: one `SetBookmarkedAsync(CurrentUserId, sessionId, bookmarked: false, bookmarkId)` call with the possibly-null id. The service drops any write still queued for that session first, resolves a missing id through the session-ids read and treats an already-gone (404) bookmark as removed, so only a real miss keeps the star and raises the error toast. Otherwise it clears the entry, toasts through `ToastWritten`, and reloads the My Schedule view only when the outcome was not queued: a removal kept on the device has not reached the server, so a reload would only bring the row back or fail.
  - `AddBookmarkAsync`: `SetBookmarkedAsync(..., bookmarked: true, knownBookmarkId: null)`. A write that was neither confirmed nor queued leaves the star unset, so the view reports a warning rather than a success toast that would contradict its own UI; otherwise it stores `outcome.BookmarkId` (`null` for a queued add, and for an online add the server answered as already bookmarked), after which the next tap is still a remove, and toasts.
  - `ToastWritten`: an info toast for a queued write (`Snackbar.ScheduleQueuedOffline`, "saved on this device") and the confirmed message as a success toast otherwise. This is the list's side of [ADR-144](https://ivanball.github.io/docs/adr/144-offline-writes-and-delta-reads.html): a star toggled with no network is kept on the device and the reader is told so, rather than shown a failure. `[Rubric §29, Resilience & Business Continuity]`.
  - `GetSpeakerList` maps a session's `SessionSpeakers` to display names through the passed-in lookup, skipping ids the lookup does not know; `OnMobileCardClick` routes to [`PublicSessionDetail`](#publicsessiondetail) through [`ConferenceRoutePaths`](#conferenceroutepaths).
- **Why it's built this way**: separating the grid and card layouts from the page's fetch-and-filter logic lets one bookmark implementation serve both, while the page remains the owner of every piece of state either layout renders.
- **Where it's used**: rendered by [`PublicSessionList`](#publicsessionlist), which holds it as `_view`, reads `_view?.Grid` and `_view?.MobileList` for its `GridRef` and `MobileListRef` overrides, and passes `_view?.MobileList` to the base's `ReloadActiveLayoutAsync` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.StatePersistence.cs`) through its `ReloadViewAsync` helper for every filter change. The bookmark flow is pinned by `PublicSessionListViewBookmarkTests` (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Public/Sessions/PublicSessionListViewBookmarkTests.cs`).

### SessionBookmarkButton

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/SessionBookmarkButton.razor.cs` · Level 4 · class (Blazor code-behind)

- **What it is**: the standalone bookmark toggle for one session (a button with a star icon). It keeps
  [`PublicSessionDetail`](#publicsessiondetail) from having to inject the Engagement-owned bookmark
  service or carry a reader's authentication state just to draw one toggle.
- **Depends on**: optionally [`ISessionBookmarkUIService`](group-22-engagement-module.md#isessionbookmarkuiservice),
  resolved through `IServiceProvider`, and the [`BookmarkWriteOutcome`](group-22-engagement-module.md#bookmarkwriteoutcome)
  its `SetBookmarkedAsync` returns; [`IToastService`](group-15-common-ui-framework.md#itoastservice)
  and [`IHapticFeedbackService`](group-26-device-capability-layer.md#ihapticfeedbackservice);
  the `SessionId` parameter typed as `SessionIdentifierType`; `UserIdentifierType` and
  `UserSessionBookmarkIdentifierType?` for its local state (`_currentUserId` and `_bookmarkId`); and
  [`ClaimsPrincipalExtensions`](group-08-auth.md#claimsprincipalextensions)'s `GetUserId`, read off the
  cascading `AuthenticationStateTask`.
- **Concept introduced, an optional cross-module service resolved per component instance rather than
  per page.** Blazor's `[Inject]` has no optional mode (an unregistered service throws at render), so `BookmarkService` is resolved with
  `ServiceProvider.GetService<T>()` in `OnInitialized` and every call site null-checks before
  using it. The host page therefore holds no bookmark state, and with Engagement absent the button still
  renders but does nothing. `[Rubric §7, Microservices Readiness]` (assesses that a module can be
  switched off without breaking its consumers) and `[Rubric §18, UI Architecture & Component
  Design]` (assesses decomposition: one focused component owns one piece of optional behavior instead
  of the host page carrying it).
- **Walkthrough**
  - `LifetimeToken` is `_cts.LifetimeToken()`: reading `Token` off a disposed source
    throws `ObjectDisposedException`, and because `Dispose` cancels before it disposes, a read or toggle that
    resumes after the reader navigated away gets a cancelled token and ends through its
    `OperationCanceledException` catch. The bookmark read and the toggle write pass it.
  - `OnParametersSetAsync` (a non-async override that returns `Task.CompletedTask` on a skip and otherwise `LoadBookmarkStateAsync()`'s task) skips the read during SSR prerender for the reason every other
    interactive page states: under InteractiveAuto the interactive instance re-runs this method, so
    without the guard every visit would fetch the reader's bookmarks twice; the prerender pass renders
    the unset star. It then reloads only when `SessionId` actually changed, and clears `_isBookmarked` and
    `_bookmarkId` before that read: Blazor reuses the page for another session, so the previous session's
    star must not stay on while the read runs or after it fails.
  - `LoadBookmarkStateAsync`: awaits the cascading authentication state, reads the identifier
    through `GetUserId` (accepting both the `sub` claim and the `NameIdentifier` form the bearer
    handler maps it to, and parsing invariantly), then loads the bookmarked ids; a failed read is
    non-critical and leaves the star unset.
  - `ToggleBookmarkAsync`: a single `_isTogglingBookmark` re-entry guard, a haptic click (a no-op off native heads), then one `SetBookmarkedAsync` write whose direction is the star's own state (`bookmark = !_isBookmarked`), passing the
    held `_bookmarkId` only on a remove. The comment states why the star decides and the held
    id does not: a star set by an add queued offline has no id until the next read, and its next tap must
    be a remove (the service drops the queued add, then resolves the id and still issues the remove), not a
    second add. The method keeps the session id it wrote for: when the page has moved to another session
    by the time the answer arrives, the answer neither sets the star nor shows a toast. Otherwise
    `ShowWriteOutcome` applies it. A write that
    was neither confirmed nor queued leaves the star where it was, with a warning toast for an add and an
    error toast for a remove. Otherwise the star flips, an add keeps
    `outcome.BookmarkId` (`null` while queued, or when the server answered already bookmarked), and a queued write raises the
    `Snackbar.ScheduleQueuedOffline` info toast instead of the added or removed success toast ([ADR-144](https://ivanball.github.io/docs/adr/144-offline-writes-and-delta-reads.html)). The body
    catches `OperationCanceledException` as expected component disposal or an InteractiveAuto transition and clears the re-entry guard in the `finally`. `[Rubric §29,
    Resilience & Business Continuity]`.
  - Disposal is the standard cancel-on-disposal pattern over the component's own
    `CancellationTokenSource`.
- **Why it's built this way**: a bookmark toggle is genuinely optional (it needs the Engagement module's
  service, which is absent when that module is disabled), so the toggle is a component with its own
  lifecycle and the page keeps only the read-only view.
- **Where it's used**: rendered by [`PublicSessionDetail`](#publicsessiondetail) for its single session's
  star, only for a signed-in reader and an eligible session that is not a service session, and pinned by `SessionBookmarkButtonTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Public/Sessions/SessionBookmarkButtonTests.cs`).
  [`PublicSessionListView`](#publicsessionlistview) keeps its own inline bookmark implementation
  (a per-session `HashSet` re-entry guard over a shared `BookmarkedSessions` dictionary, not this
  component), because a list needs to mutate one shared dictionary in place across many rows rather than
  own independent per-row state; both write through the same `SetBookmarkedAsync`.

### SessionAssetsDownloadList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/SessionAssets/SessionAssetsDownloadList.razor.cs` · Level 6 · class (Blazor code-behind, `IDisposable`)

- **What it is**: the read-only, attendee-facing list of a session's slides, links and files. It loads
  once per session, has no add, rename or delete affordance, and renders nothing at all (not even its
  heading) when the list is empty.
- **Depends on**: [`ISessionAssetUIService`](#isessionassetuiservice), `SessionIdentifierType` (the `SessionId`
  parameter), [`SessionAssetDisplay`](#sessionassetdisplay)`.FormatSize`, the `LifetimeToken`
  extension on the `CancellationTokenSource`, and the framework's `ExternalLink` component
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Capabilities/ExternalLink.razor`). Externals: Blazor
  `[Inject]`/`[Parameter]`, `System.Threading.CancellationTokenSource`.
- **Concept introduced, none new.** This component is the minimal half of the pattern
  [`SessionAssetsPanel`](#sessionassetspanel) teaches in full: load-once-per-session, swallow
  `OperationCanceledException` during disposal, dispose the `_cts` exactly once. Reading the two side by
  side is the point: this one keeps only the load and render path and drops every mutation.
  `[Rubric §19, State Management]` assesses whether fetched state is invalidated deliberately:
  `OnParametersSetAsync` returns immediately when `_loadedSessionId == SessionId`, the same reload guard the mutable panel uses, so re-rendering the same session never refetches.
- **Walkthrough**
  - `OnParametersSetAsync` sets `_loadedSessionId`, then awaits
    `SessionAssetService.GetBySessionAsync(SessionId, cancellationToken: LifetimeToken)`, where
    `LifetimeToken` is `_cts.LifetimeToken()`: reading `Token` off a disposed
    source throws `ObjectDisposedException`, and because `Dispose` cancels before it disposes, a load that
    resumes after the user navigated away gets an already-cancelled token and stops through its
    `OperationCanceledException` catch instead. It leaves
    `bypassCache` at its `false` default so the attendee read is served from the shared output cache
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/SessionAssets/ISessionAssetUIService.cs`),
    and unwraps the
    [`Result`](group-01-result-error-handling.md#result) with `TryGetValue`, falling back to an empty
    list on failure rather than surfacing an error state.
  - `DescribeSize(long sizeBytes)` forwards to
    [`SessionAssetDisplay.FormatSize`](#sessionassetdisplay) and resolves the returned unit key through
    the component's own localizer (`L[unitKey, amount].Value`).
  - The `_disposed`-guarded `Dispose(bool)` / `Dispose` pair cancels and disposes `_cts`
    exactly once, the same shape as on [`SessionAssetsPanel`](#sessionassetspanel).
  - `_headingId` is generated per instance, as on [`SessionAssetsPanel`](#sessionassetspanel), so the
    section's `aria-labelledby` always points at its own heading.
  - Each material is an `ExternalLink`, because the target is speaker-supplied. It opens in a new tab with
    `rel="noopener noreferrer"`, in the phone app it hands the address to the system browser, and an address
    with a refused scheme shows as plain text. The link's accessible label says that it opens a new window.
- **Why it's built this way**: an attendee never edits a session's materials, so giving them a component
  with no mutation surface at all (rather than the management panel with `CanManage="false"`) means there
  is no upload input, no delete button and no edit state to accidentally expose in a public view.
- **Where it's used**: rendered once by [`PublicSessionDetail`](#publicsessiondetail), which passes the
  loaded session's id. `SessionAssetsDownloadListTests` pins the empty, failed and filled cases
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/SessionAssets/SessionAssetsDownloadListTests.cs`).
- **Caveats / not-in-source**: a failed load renders nothing, so an attendee cannot distinguish "this
  session has no materials" from "the materials failed to load". The class remarks state that this is
  deliberate: the materials are supplementary, and an error for something the reader did not ask for is
  worse than a missing section.

### SessionAssetsPanel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/SessionAssets/SessionAssetsPanel.razor.cs` · Level 6 · class (Blazor code-behind, `IDisposable`)

- **What it is**: the organizer- and speaker-facing manager for a session's materials: add a link, upload
  a file, rename or delete an asset, with one per-session cap on the two adds and one failure-to-message
  mapping for all four. With the `CanManage` parameter false it renders the same list without any of those
  controls. Its add-link and pick-a-file inputs
  live in a child [`SessionAssetComposer`](#sessionassetcomposer) (field `_composer`); this
  panel keeps the cap check, the write itself, and every status message.
- **Depends on**: [`ISessionAssetUIService`](#isessionassetuiservice), `SessionIdentifierType` (the `SessionId`
  parameter), [`SessionAssetComposer`](#sessionassetcomposer), [`SessionAssetDisplay`](#sessionassetdisplay)
  for `MaxFileMegabytes` and `FormatSize`, [`SessionAssetLimits`](group-17-conference-domain.md#sessionassetlimits)`.MaxAssetsPerSession` (10) and
  `MaxFileBytes` (50 MB), [`SessionAssetLinkRequest`](#sessionassetlinkrequest) and
  [`SessionAssetUpdateRequest`](#sessionassetupdaterequest), the
  `LifetimeToken` extension on `_cts`, [`Result`](group-01-result-error-handling.md#result), the
  `DeleteConfirmation` component from `MMCA.Common.UI.Components.Forms`, and the `ExternalLink` component from
  `MMCA.Common.UI.Components.Capabilities`, which renders each material's address. Externals: Blazor (`[Inject]`,
  `[Parameter]`, `IBrowserFile`) and MudBlazor (`Severity`).
- **Concept introduced, one mutation gateway for every write.** Add-link, upload-file, rename and delete
  are four different service calls, but they all route through `MutateAsync` (plus the
  `Task<Result<T>>`-adapting overload): set busy, run the operation, then either report the failure
  through `DescribeFailure` and stop, or run the caller's callback, set a localized success status and
  reload the list; busy is cleared in a `finally`. A caller supplies only the operation delegate, the success resource key, and an
  optional post-success callback (`AddLinkAsync` clears the composer's draft, `SaveTitleAsync` calls
  `CancelEditing`).
  `[Rubric §24, Forms, Validation & UX Safety]` assesses whether a rejection is explained in place:
  `FailureResourceKeys` maps each machine-readable error code the panel can explain
  to a resource key, with the field's own doc comment explaining two edge cases
  directly in the source: `Http.413` is the one transport-level status in the
  table, because Kestrel refuses an over-cap request body before the friendly `SessionAsset.InvalidUpload`
  check ever runs, which is the one case the client-side size check cannot catch (a body
  inflated past the cap by multipart framing); and a title refusal is listed under two different codes
  because two layers can raise it under different codes: the domain invariant emits
  `SessionAsset.Title.Empty` / `SessionAsset.Title.TooLong`, while the request validator's
  `SessionAssetTitleRules` answers under `SessionAsset.Title.Required` / `SessionAsset.Title.MaxLength`, and both pairs map to the same two resource keys. `DescribeFailure` falls back to one
  generic sentence for any code not in the table (a transport fault, a concurrency refusal, an unexpected
  500) rather than surfacing the server's raw text.
  `[Rubric §27, Internationalization]` assesses whether every user-facing string is externalized: every
  key in `FailureResourceKeys` and every success key passed into `MutateAsync` is a resource lookup
  through `L[...]`, never an inline sentence.
- **Walkthrough**
  - `IsAtCap` is true once the list holds `MaxAssetsPerSession` assets; the markup passes it into the
    composer as `Disabled` alongside the busy flag.
  - `LifetimeToken` is `_cts.LifetimeToken()`: reading `Token` off a disposed
    source throws `ObjectDisposedException`, and because `Dispose` cancels before it disposes, a load or
    handler that resumes after the user navigated away gets a cancelled token and stops through its
    `OperationCanceledException` path. Every service call below (load, add link, upload, rename, delete)
    passes it instead of `_cts.Token`.
  - `OnParametersSetAsync` / `LoadAsync` (`OnParametersSetAsync` is a non-async override that returns `Task.CompletedTask` when the session id is unchanged and otherwise hands back `LoadAsync()`'s task) mirror
    [`SessionAssetsDownloadList`](#sessionassetsdownloadlist)'s reload guard, but differ in two main ways. The
    fetch passes `bypassCache: true`, which makes the UI service add a unique query parameter, a
    guaranteed miss against the shared output cache
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/SessionAssets/ISessionAssetUIService.cs`).
    The API's own policy already answers a caller with a speaker id or the materials permission fresh
    ([`SessionAssetsOutputCachePolicy`](group-20-conference-api-grpc.md#sessionassetsoutputcachepolicy)), so
    for those callers the parameter is a second guard.
    And on a failed fetch this version keeps the list empty **and** sets an error status message (`SetStatus`), unlike the read-only list's silent fallback.
  - `AddLinkAsync` takes the `(Title, Url)` tuple the composer already normalized, re-checks
    only `IsAtCap`, builds a `SessionAssetLinkRequest` with `SortOrder = _assets.Count` (a value the API ignores: a new link always takes the position after the highest stored one), and clears the composer's draft (`_composer?.ClearDraft()`) only once `MutateAsync` reports the write
    succeeded, so a refused write leaves the speaker with what they typed (in-code comment).
    Like `OnFileSelectedAsync` and `SaveTitleAsync` below, it is a plain `Task`-returning method that returns the
    `MutateAsync` task (or `Task.CompletedTask` on an early exit) rather than awaiting it.
  - `ReportInvalidLinkAddress` words the composer's own refusal of a typed address. The
    doc comment explains why the wording stays here rather than moving into the composer: every outcome of
    every action reaches the one aria-live status region in the panel's markup, and the sentence stays beside the matching
    API refusal it mirrors in `FailureResourceKeys`.
  - `OnFileSelectedAsync` takes the composer's forwarded `IBrowserFile` directly, exits at the cap,
    rejects an over-cap file client-side against
    `SessionAssetLimits.MaxFileBytes` before ever posting, and otherwise uploads it under a title from
    `DefaultTitleFor`, which strips the extension and falls back to the raw file name only
    if the stripped result is blank, capped at `SessionAssetDTO.TitleMaxLength`.
  - `StartEditing` / `CancelEditing` toggle the inline rename state; `SaveTitleAsync` echoes the asset's own `SortOrder` back unchanged (in-code comment: omitting it would
    silently move the material to the top) and posts through `UpdateAsync` with the asset's `RowVersion`
    for optimistic concurrency.
  - `DeleteAsync` confirms through the `DeleteConfirmation` component its markup renders (captured as `_deleteConfirm`) rather than
    a native browser `confirm()` (in-code comment: unstyled, untranslated and unreachable from the MAUI
    head), then deletes through `MutateAsync`.
  - The `_disposed`-guarded dispose pair cancels and disposes `_cts` exactly once.
- **Why it's built this way**: four writes with the same busy/report/reload shape and a shared failure
  vocabulary are cheaper to keep correct as one gateway method than as four hand-written try/catch blocks,
  and centralizing `FailureResourceKeys` is what lets a new server error code be wired to a message in one
  place instead of four. Holding the add-link fields in [`SessionAssetComposer`](#sessionassetcomposer)
  keeps this gateway focused on the write itself rather than also owning the draft the write is built from.
- **Where it's used**: rendered by [`SpeakerDashboard`](#speakerdashboard), once per session of the speaker
  with `CanManage="true"`, and by the organizer's [`SessionDetail`](#sessiondetail), where `CanManage` is true
  only for a caller whose token carries the `conference:session-assets:manage` permission. The API re-checks the right
  on every write. `SessionAssetsPanelTests` pins the behavior
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/SessionAssets/SessionAssetsPanelTests.cs`).
- **Caveats / not-in-source**: with `CanManage` false the panel is still not the same view as
  [`SessionAssetsDownloadList`](#sessionassetsdownloadlist): it bypasses the cache, shows a progress bar and
  an empty-list sentence, counts the materials in its heading and reports a failed load. The codebase
  therefore carries two components that can show a read-only materials list. Whether that overlap is
  deliberate is not determinable from this source.

### PublicSessionDetail
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionDetail.razor.cs` · Level 9 · class (Blazor code-behind)

- **What it is**: the public read-only view of one session (speakers, categories, room and wayfinding, and the published materials) with the actions any reader gets (add to calendar, QR code, share, a listen-aloud button where the device supports it, and the session's own live-stream link during the live window) and the ones an authenticated attendee gets on an eligible, non-service session: the bookmark toggle (rendered through [`SessionBookmarkButton`](#sessionbookmarkbutton)), the feedback button, and the Live entry point when the Engagement module is present and the session is inside its event's live window.
- **Depends on**: its base class [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) (`@inherits` in `PublicSessionDetail.razor`), which supplies `BeginLoad`, `CompleteLoad`, the [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard) `LoadGuard`, `LoadState` and `PageToken` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DetailPageBase.cs`); [`ISessionUIService`](#isessionuiservice), [`ISpeakerLookupService`](#ispeakerlookupservice), [`IRoomUIService`](#iroomuiservice), [`ICategoryItemLookupService`](#icategoryitemlookupservice), [`IEventLookupService`](#ieventlookupservice) and an injected BCL `TimeProvider` for the live-window check; optionally [`ISessionLiveUIService`](group-23-engagement-live-layer.md#isessionliveuiservice); [`ITextToSpeechService`](group-26-device-capability-layer.md#itexttospeechservice); [`SessionDTO`](group-17-conference-domain.md#sessiondto), [`RoomDTO`](group-17-conference-domain.md#roomdto), [`IToastService`](group-15-common-ui-framework.md#itoastservice), [`Result`](group-01-result-error-handling.md#result) and `Error.Unexpected`, [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector)`.GetLiveWindowUtc`, [`SessionCalendarExport`](group-17-conference-domain.md#sessioncalendarexport)`.IsExportable` (the markup's gate on the calendar button), [`ConferenceRoutePaths`](#conferenceroutepaths), and the typed route parameter `Id` (a `SessionIdentifierType`) that the page passes straight to the service. The bookmark toggle, including [`ISessionBookmarkUIService`](group-22-engagement-module.md#isessionbookmarkuiservice) and the `ClaimsPrincipalExtensions`-based user lookup, lives entirely in [`SessionBookmarkButton`](#sessionbookmarkbutton), and the materials list in [`SessionAssetsDownloadList`](#sessionassetsdownloadlist); the page injects no service for either.
- **Concept introduced, optional cross-module service resolved through the container.** Blazor's `[Inject]` has no optional mode (an unregistered service throws at render), so the Engagement-owned `ISessionLiveUIService` is resolved with `ServiceProvider.GetService<T>()` in `OnInitialized` and left null when that module is disabled. The markup only renders the Live button when `SessionLive` resolved and `_isLiveNow` is true. `[Rubric §7, Microservices Readiness]` (assesses that a module can be switched off without breaking its consumers): when Engagement is absent the page still renders and only the Live button disappears. The bookmark button and the feedback button are not gated on the module: a signed-in reader still sees both, and the bookmark button does nothing when pressed. `[Rubric §3, Clean Architecture]`: the dependency is on an interface owned by the other module's UI contract, never on its internals.
  The page combines three mechanisms taught elsewhere. The **prerender hand-off**: under InteractiveAuto the interactive instance re-runs `OnParametersSetAsync` (a non-async method returning the chosen task directly), so a page that loaded everything in both passes would fetch the session, all speakers, all category items, the room and the bookmark state twice per visit; the comment names the category-item read as the expensive one, a full-table read per view. The SSR pass therefore runs `PrerenderSessionAsync`, which fetches only the session (on the base's `PageToken`) and stores it in two `[PersistentState]` properties, `PrerenderedSession` and `PrerenderedSessionId`; the lookups stay interactive-only and the prerendered markup is still the loading skeleton. The interactive load then calls `TakePrerenderedSession`, which returns the persisted DTO only when it was fetched for the current route id and clears both properties either way, so it answers one load at most and never a different id. The per-reader bookmark state is not part of that DTO and is fetched interactively by [`SessionBookmarkButton`](#sessionbookmarkbutton). `[Rubric §23, Front-End Performance & Rendering]`. The **load guard** comes from [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase): `LoadSessionAsync` calls `BeginLoad()` to get back both a token and a generation, so starting a new load also **cancels** the fetch already in flight, and `CompleteLoad(generation, result)` records the outcome into the base's `LoadState` only when the generation is still current, with `LoadGuard.IsCurrent(generation)` re-checked by the resolvers once the enrichment lookups have answered. The comment on `_loadedId` explains why the generation rather than the route id is authoritative. The page owns no `CancellationTokenSource`: the load's token is kept in `_sessionToken`, which the next route change and disposal both cancel, and the listen-aloud call runs on it. Blazor keeps this routed instance when only the `Id` changes, so running the read-aloud on the load's token rather than on a page-lifetime one is what stops it reading the previous session (U-25). The page also applies the BR-49 status allow-list as `IsStatusIneligible`, with the comment pointing at [`SessionStatuses`](group-17-conference-domain.md#sessionstatuses)`.IsEligible` as the same rule the server applies.
- **Walkthrough**
  - `LoadSessionAsync`: right after `BeginLoad()` it records the load's token as `_sessionToken` and resets the derived per-session state (`_room`, `_roomName`, `_speakerNames`, `_categoryNames`, `_isLiveNow` and `_isSpeaking`) so a session with no room, or a failed enrichment lookup, never shows the previous session's room, speakers, categories or live state (tags L156 and U-25; starting the load cancelled the previous session's read-aloud, so the button starts as Listen). It then takes the prerendered session or fetches the session with children by the typed `Id`. A not-found or failed fetch raises no toast: `CompleteLoad` records it into `LoadState`, which the page body states through `DetailLoadStateContent` (`PublicSessionDetail.razor`, with Retry for a failure), and `Session` is cleared only when the generation is still current, so a superseded response changes nothing. On success the four enrichment lookups, which do not depend on each other, start together on the load's token (the speaker lookup, the category-item lookup, `FetchRoomAsync` and the event lookup) and are awaited with one `Task.WhenAll` (tag G21-14). The speaker, category-item and room results are then checked in a single short-circuiting condition in that order, so the first failing one decides the outcome exactly as a serial chain would, and any one failing raises one load-failure toast and skips the live-window check. Otherwise `ResolveLiveWindow` runs over the event lookup's result, whose failure raises no toast. The broad `catch (Exception)` records that every resolve step above answers with a `Result`, so nothing here is expected to throw; a fault that does completes the load as a failure with `Error.Unexpected("PublicSessionDetail.LoadFailed", ...)` and clears `Session`, leaving the reader the failed-load body and its Retry rather than a blank card. Its CA1031 suppression is a `#pragma warning disable` / `restore` pair around that one `catch` line with the justification written inline, so the analyzer stays on for the rest of the file.
  - `ResolveSpeakerNames` and `ResolveCategoryNames` are synchronous: each takes the generation plus the lookup's `Result`, returns false when the generation is stale or the lookup failed, and otherwise joins the session's child collections against the lookup, skipping ids it does not know; the category resolver prefixes the owning category title when present, so a chip reads "Level: Intermediate".
  - `FetchRoomAsync` reads the room including wayfinding info (BR-94), or answers `null` without a call for a session with no room. `ResolveRoom` returns success immediately for that `null`, re-checks the generation, and treats a not-found as a tolerable miss that leaves the wayfinding block empty, which the markup renders field by field. It does not clear `_room` / `_roomName` on a miss: `LoadSessionAsync` already reset them up front.
  - `ResolveLiveWindow`: decides, over the event lookup's `Result` from [`IEventLookupService`](#ieventlookupservice), whether the session is inside its event's live window. It re-checks the generation and returns with `_isLiveNow` false when the lookup failed or the event is unknown. Otherwise `CurrentEventSelector.GetLiveWindowUtc` turns the event's start date, end date and time zone into a UTC range from the first day at `CurrentEventSelector.DayOneStartLocalTime` to the day after the last (the same window the server enforces), compared against `TimeProvider.GetUtcNow().UtcDateTime`. A missing Live button is deliberately not worth a toast. `[Rubric §29, Resilience & Business Continuity]`.
  - `ToggleListenAsync`: text to speech over the description, where the same button stops playback; `SpeakAsync` runs on `_sessionToken` and completes when playback finishes, `StopAsync` cancels it, or the page moves to another session or is disposed, and the `finally` clears `_isSpeaking` either way. `[Rubric §21, Accessibility]` (assesses alternative modalities for content) and [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html).
  - Navigation returns to the schedule or opens the session feedback form (the route is built with `string.Create(CultureInfo.InvariantCulture, ...)` over the typed `Id`). The page declares no disposal of its own: the comment records that disposal is [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase)'s (`Dispose(bool)`, `MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DetailPageBase.cs`), which disposes `LoadGuard` and so cancels `_sessionToken`, stopping a read-aloud still in progress. The page sits on the same base as [`PublicEventDetail`](#publiceventdetail) and [`PublicSpeakerDetail`](#publicspeakerdetail).
- **Why it's built this way**: this is the page an attendee opens in a hallway, so the expensive lookups run only in the interactive pass and in parallel, the optional Live capability fails soft, and the bookmark toggle is a self-contained component so the page's own load path does not carry a user's authentication state just to draw one star.
- **Where it's used**: the `/conference/sessions/{Id:int}` route, reached from [`PublicSessionListView`](#publicsessionlistview) rows and cards, from [`PublicSpeakerDetail`](#publicspeakerdetail) and [`SpeakerDashboard`](#speakerdashboard), and from Engagement pages (session feedback and Happening Now) and session reminder notifications through `EngagementRoutePaths.SessionDetails`. Its markup renders [`SessionBookmarkButton`](#sessionbookmarkbutton) for the star, [`SessionAssetsDownloadList`](#sessionassetsdownloadlist) for the materials, and a `QrCodeButton` and a `SharePageButton` for its own public link.

### PublicSessionEventCatalog
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionEventCatalog.cs` · Level 10 · class (internal sealed)

- **What it is**: the page-state holder for everything [`PublicSessionList`](#publicsessionlist) knows about events, rooms and speakers: the loaded events with their rooms, the Room picker options, a room-name index, the speaker lookup, the event and room filter selection, and the offline snapshot's audience scope. The page holds one instance as `_catalog` and keeps the user-visible side effects (the toasts).
- **Depends on**: [`IEventUIService`](#ieventuiservice) and [`ISpeakerLookupService`](#ispeakerlookupservice) as `LoadAsync` arguments, a BCL `TimeProvider`, the cascaded `Task<AuthenticationState>`, [`PublicReadAudience`](#publicreadaudience), [`PrerenderLookupBudget`](#prerenderlookupbudget), [`PublicScheduleRoomOptions`](#publicscheduleroomoptions), [`CurrentEventDefaults`](group-17-conference-domain.md#currenteventdefaults), [`SpeakerInfo`](#speakerinfo), `Error` for the kept events failure, and [`EventDTO`](group-17-conference-domain.md#eventdto) / [`RoomDTO`](group-17-conference-domain.md#roomdto).
- **Concept introduced, state plus its rules in a plain class.** The catalog takes its collaborators as method arguments rather than injecting them, so the page keeps ownership of the `[Inject]` surface and the catalog stays a plain object whose rules (who is privileged, which event is the default, what a failed fetch means) sit beside the data they govern. `[Rubric §18, UI Architecture & Component Design]` (assesses decomposition of a page into focused units).
- **Walkthrough**
  - `LoadAsync` resolves privilege through [`PublicReadAudience`](#publicreadaudience) and, from the same authentication state, the offline snapshot's audience scope, then overlaps its two reads. The speaker lookup is started first and left un-awaited (`speakersTask`), and only then are the events read with children through [`PrerenderLookupBudget`](#prerenderlookupbudget)`.RunAsync`, so the two round trips run concurrently instead of back to back. `RunAsync` receives the `prerendering` flag and the clock, and hands the events read its token: during the server pre-render the read is given up after `PrerenderLookupBudget.Budget` (5 seconds), and in an interactive render it is unbounded. The speaker lookup runs on `CancellationToken.None`, outside that budget, and sharing it is safe because [`SpeakerLookupService`](#speakerlookupservice) holds a per-scope [`ScopedMemo<T>`](group-15-common-ui-framework.md#scopedmemot) whose concurrent callers share one in-flight fetch (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/SpeakerLookupService.cs`). `[Rubric §23, Front-End Performance]` (assesses how much waiting a page imposes before it is useful).
  - After the events read, `LoadAsync` takes one of two branches. On success it clears the failure state, indexes every event's rooms into `RoomNames`, and awaits the speaker task it already started, keeping the lookup in `Speakers` and recording whether it failed. On failure it remembers the failure in `_eventsLoadFailed` and its errors in `EventsLoadErrors` (reset to empty on success), and discards the speaker result without waiting for it: that lookup only labels sessions of the events that failed to load, so it neither counts as a failure nor populates `Speakers`. Either way it then marks the catalog loaded, resolves the default event filter and rescopes the Room picker, and returns which reads failed as `(EventsFailed, SpeakersFailed)` so the page can toast.
  - `ObserveDiscarded` is what makes that discard safe. A task nobody awaits that later faults surfaces as an unobserved task exception, so the failure branch attaches a continuation that only reads `completed.Exception`. `NotOnRanToCompletion` limits it to a fault or cancellation, and the outcome itself is ignored.
  - `SnapshotAudienceScope` is the offline programme snapshot's audience scope: the privileged reader's subject id, or `null` for anonymous readers and attendees, who share the public snapshot. The page forwards it on every [`SessionSchedulePageRequest`](#sessionschedulepagerequest) as `AudienceScope`, whose doc records why: a privileged reader's unfiltered projection must never be served to anyone else on the device, while an ordinary reader gets no per-subject key because an access token that expires offline reads as anonymous and would strand that reader's own snapshot (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Public/IPublicSessionScheduleService.cs`, tag CUI-101). `[Rubric §11, Security]`.
  - `EventsLoadErrors` keeps the most recent failed events read's errors so the page can answer a refused fetch with that failure instead of a generic load error.
  - `ScopeUnresolvedForPublicReader` is `!IsPrivileged && !SelectedEventId.HasValue && _eventsLoadFailed`: true only for a non-privileged reader with no selected event because the fetch failed. A successful fetch that finds no current or next event stays unscoped, and the doc records that the view also renders its load-failed state with Retry while this holds, no lookup is in flight and the offline snapshot has not answered (the page's `ShowLoadFailed`), because a pre-rendered empty grid could otherwise read as "No sessions found." `[Rubric §29, Resilience & Business Continuity]`.
  - `RescopeRestoredSelection` rescopes the Room picker after a saved selection was restored over an already-loaded catalog (M245, the base page's late sessionStorage restore). It does nothing until `LoadAsync` has run, tracked by the `_loaded` flag, because `LoadAsync` rescopes itself and an empty catalog would drop the restored room.
  - `SelectEvent` switches the event filter and rescopes the Room picker in one call.
  - `ApplyFilters` adds `Title contains`, `EventId equals` and `RoomId equals` to the query's filter dictionary. The comment on the room branch notes that `Session.RoomId` is a real nullable column, so it rides the generic filter pipeline like `EventId`.
  - `ResolveDefaultEventFilter`: a privileged reader keeps a restored choice when it is "all events" (a resolved filter with no id) or an id that still exists in the loaded events, and falls back to the default otherwise; everyone else is always locked to [`CurrentEventDefaults`](group-17-conference-domain.md#currenteventdefaults)`.SelectCurrentOrNext` evaluated against `timeProvider.GetUtcNow().UtcDateTime`, so a shared privileged URL can never pin an attendee to a different or unpublished event. `[Rubric §11, Security]`.
- **Why it's built this way**: the audience rule and the fail-closed rule are the page's security-relevant logic, and a plain class can hold them where a unit test reaches them without rendering a grid. The load order is pinned the same way: `PublicSessionListEventsLoadFailedTests` drives the catalog directly to check that the speaker lookup starts before the events read completes (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Public/Sessions/PublicSessionListEventsLoadFailedTests.cs`), and that a failed events read neither reports a speaker failure nor waits for a pending speaker lookup. The trade-off is recorded in [ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html): because the speaker lookup carries no budget and is awaited once the events load, a slow speaker read can still hold this page's prerender.
- **Where it's used**: held as `_catalog` by [`PublicSessionList`](#publicsessionlist), which loads it in `LoadEventsAndResolveDefaultAsync`, saves and restores its selection through [`PublicSessionListFilterState`](#publicsessionlistfilterstate), passes its `SnapshotAudienceScope` on every schedule request, applies its filters to every fetch, and answers a fail-closed fetch with its `EventsLoadErrors`.

### PublicSessionList
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionList.razor.cs` · Level 11 · class (Blazor code-behind)

- **What it is**: the public conference schedule and the most heavily wired page in this unit. It is the container half of a three-part page (this class, [`PublicSessionListFilterBar`](#publicsessionlistfilterbar), [`PublicSessionListView`](#publicsessionlistview)), and it delegates its state to four small helpers: [`PublicSessionEventCatalog`](#publicsessioneventcatalog) for events, rooms, speakers and the event and room filters, [`PublicSessionBookmarkState`](#publicsessionbookmarkstate) for who the reader is and what they starred, [`PublicSessionEventScope`](#publicsessioneventscope) for the in-flight events lookup, and [`NewestLoadTracker<T>`](#newestloadtrackert) for racing grid loads. The page itself keeps the search string, the My Schedule flag and the server-paged fetch.
- **Depends on**: extends [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) closed over [`SessionDTO`](group-17-conference-domain.md#sessiondto), whose `MobileListRef`, `ReloadActiveLayoutAsync`, `MobilePageFetcher`, `OnRestoredStateAppliedAsync` and `NavigateAway` it uses; [`IPublicSessionScheduleService`](#ipublicsessionscheduleservice) with its [`SessionSchedulePageRequest`](#sessionschedulepagerequest), [`IEventUIService`](#ieventuiservice) and [`ISpeakerLookupService`](#ispeakerlookupservice), an injected BCL `TimeProvider`, the optional [`ISessionBookmarkUIService`](group-22-engagement-module.md#isessionbookmarkuiservice); the four helpers above and [`MyScheduleArrival`](#myschedulearrival); [`PublicSessionListFilterState`](#publicsessionlistfilterstate), [`ConferenceRoutePaths`](#conferenceroutepaths), [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem), and [`Result`](group-01-result-error-handling.md#result). Event, room and speaker types ([`EventDTO`](group-17-conference-domain.md#eventdto), [`RoomDTO`](group-17-conference-domain.md#roomdto), [`SpeakerInfo`](#speakerinfo)), [`PublicReadAudience`](#publicreadaudience), [`PublicScheduleRoomOptions`](#publicscheduleroomoptions) and [`CurrentEventDefaults`](group-17-conference-domain.md#currenteventdefaults) are used inside [`PublicSessionEventCatalog`](#publicsessioneventcatalog), and [`ClaimsPrincipalExtensions`](group-08-auth.md#claimsprincipalextensions)'s `GetUserId` inside [`PublicSessionBookmarkState`](#publicsessionbookmarkstate).
- **Concept introduced, the container page with racing loads, a dual-branch fetch, and a fail-closed scope.** The page adds a bookmark read, a second fetch mode and an audience-locked event scope to what the shared list base already does.
  1. **Two startup tasks, both awaited by the fetch path.** `OnInitializedAsync` creates `_bookmarks` and starts its load, then starts the events load through `_eventScope.Start(...)`, both **before** the first `await` that matters. The comments name the failure each guards: the grid's first `ServerData` call can race ahead of initialization (in-app back-navigation has no prerendered data), and the fetch awaits the same bookmark task so My Schedule never fetches as a signed-out reader, while the default (current or next) event must be resolved before the first fetch. `LoadScopedPageAsync` awaits `EnsureEventScopeAsync` before entering the base's `LoadServerDataAsync`, because `ApplyAdditionalFilters` runs inside it, and `FetchSessionsAsync` awaits the bookmark load through `_bookmarks.EnsureAsync`. `[Rubric §19, State Management & Data Flow]`.
  2. **Racing grid loads resolve to the newest.** `LoadServerData` wraps each load in `_gridLoads.Track(LoadScopedPageAsync(state))`. [`NewestLoadTracker<T>`](#newestloadtrackert) records the load as the newest before anything yields, so a load superseded while it waited on the event scope answers with the newest load's result instead of its own empty page (tag U-35). `[Rubric §19, State Management & Data Flow]`.
  3. **Two fetch branches, both truly server-paged.** In My Schedule mode with bookmarks present, the page passes the bookmarked ids as `MyScheduleSessionIds` on the [`SessionSchedulePageRequest`](#sessionschedulepagerequest) and the service turns them into a server-side `Id IN (...)` filter so the server still pages (`QueryAsync` in `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Public/PublicSessionScheduleService.cs`). The request is built once, so the offline fallback judges exactly the request a live fetch would send (tag M208); it also carries the catalog's `SnapshotAudienceScope` as `AudienceScope`, which keys a privileged reader's offline snapshot apart from the shared public one (see [`PublicSessionEventCatalog`](#publicsessioneventcatalog)). An empty bookmark set short-circuits to `([], 0)` rather than issuing a query that would return the whole catalog, and returns *before* the offline snapshot is written so an empty schedule never overwrites the cached programme. `[Rubric §12, Performance & Scalability]`.
  4. **Audience-scoped filter persistence.** Only privileged readers persist an event choice, expressed as `persistEventId: _catalog.IsPrivileged && _catalog.EventFilterResolved` in the call to [`PublicSessionListFilterState`](#publicsessionlistfilterstate)`.Save`. The default-event rule itself (everyone else locked to the current or next event) lives in [`PublicSessionEventCatalog`](#publicsessioneventcatalog)`.ResolveDefaultEventFilter`. `[Rubric §11, Security]` and `[Rubric §26, Front-End Security]`.
  5. **Fail closed, with a retry that heals.** When the public scope is unresolved, or the bookmark read failed in My Schedule mode, `FetchSessionsAsync` routes to `AnswerUnqueryablePageAsync`. Offline, the cached programme answers an unresolved scope first, because a dead venue network fails the events read as well as the sessions read (tag A-09). The service serves it only for page 1 of the unfiltered programme: a request narrowed by a search or a room, or a My Schedule request, gets no snapshot, so a failed bookmark read is never hidden behind the full programme. Otherwise a bookmark failure is returned as a failed [`Result`](group-01-result-error-handling.md#result) carrying the same errors, and an unresolved scope returns a failed `Result` carrying the catalog's `EventsLoadErrors` rather than issue an unscoped session query. The comment records why the lookup's own (never empty) errors answer the fetch: the base's `Result` path words the toast and shows the failed grid state, whose Retry re-resolves the scope first. `EnsureEventScopeAsync` delegates to [`PublicSessionEventScope`](#publicsessioneventscope)`.EnsureAsync`, which re-issues a failed events lookup at most once and lets overlapping loads share that one re-issue. `EventsLookupPending` and `ShowLoadFailed` hold the load-failed state back while a lookup is still in flight (tag U-35), and `ScopeFailureShown` does not count an unresolved scope as a failure when the offline snapshot is on screen. `[Rubric §29, Resilience & Business Continuity]` and `[Rubric §11, Security]`.
  6. **A deep link that beats saved state, unless the reader is signed out.** `[SupplyParameterFromQuery(Name = "mine")]` carries the MAUI head's home-screen quick action into the My Schedule view, and `OnInitializedAsync` applies it *after* the base has restored saved page state so intent wins, also recording `_mineDeepLinked`. When the reader is not authenticated, the interactive pass redirects to sign in instead of showing the full programme under a "My Schedule" title (tag A-23). The check is `IsReaderSignedOutAsync`, where an unknown auth state counts as signed out. `RedirectToLogin` sets `_redirectingToLogin` and navigates to `/login` with a `returnUrl` back to `?mine=true` through the base's `NavigateAway` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.Navigation.cs`), because the base reload on the same location change must not rewrite the URL after the redirect. `FetchSessionsAsync` returns an empty page while that flag is set. The same link can also arrive on a list that is already open: the page drops `mine` from its URL after the first load, so a shortcut tap only changes a parameter. `OnParametersSetAsync` asks [`MyScheduleArrival`](#myschedulearrival) whether this parameter set is such a later arrival and, for a signed-out reader not already on the way out, calls the same `RedirectToLogin`; a signed-in reader is switched by the filter restore instead. `[Rubric §25, Navigation & Information Architecture]` and [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html).
  7. **A restored My Schedule is not an intent (L155).** `ClearMyScheduleForAnonymousReader` drops `_showMyScheduleOnly` once the reader is known to be anonymous (`_readerKnownAnonymous`). It runs after the initial load and again inside `RestoreFilters`, because the base page's later sessionStorage restore can re-apply a stale flag. `RestoreFilters` also re-applies the `?mine=true` deep link after the restore (`if (Mine == true || _mineDeepLinked)`), so the link still beats saved state. `_mineDeepLinked` exists because the first load drops `mine` from the URL before the base's late restore runs (it waits for the layout render, X-17), so the intent is kept on the page instead (M245); toggling My Schedule by hand clears it. `RestoreFilters` ends by calling `_catalog.RescopeRestoredSelection()` so the Room picker follows a restored event (M245). `[Rubric §25, Navigation & Information Architecture]`.
  8. **The offline snapshot lives in the service, not the page.** The section comment states the division: [`IPublicSessionScheduleService`](#ipublicsessionscheduleservice) keeps the last successful first page of the programme so a dead venue network still shows a schedule, and only the banner stays here. The page passes `OnCacheStateChanged` into the fetch and the offline read, and that handler sets `ShowingCachedData`, calling `StateHasChanged()` only on the raise, because the clear rides the render the grid does for the fresh rows anyway. The chip itself is markup (`PublicSessionList.razor`). `[Rubric §29, Resilience & Business Continuity]` and [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html).
  9. **A one-time set-a-password hint after a sign-in link.** `[SupplyParameterFromQuery(Name = "signedInByLink")]` `SignedInByLink` is set by the sign-in link landing path (`SignIn:SignInLinkLandingPath`) after a visitor redeems an invitation or a sign-in link. `OnParametersSet` captures it the first time it arrives, guarded by `_passwordHintCaptured`, into `_showPasswordHint`, because the list page rewrites its URL with its own state on first load and that drops the value from the query. The markup shows an info `MudAlert` with a dismiss button while the flag holds (`PublicSessionList.razor`; its comment records that an account an invitation created has no password yet, and Forgot password is how it gets one), and `DismissPasswordHint` clears it. `[Rubric §24, Forms, Validation & UX Safety]`.
- **Walkthrough**
  - `SaveFilters` / `RestoreFilters` delegate to [`PublicSessionListFilterState`](#publicsessionlistfilterstate), reading and writing the catalog's `SelectedEventId`, `EventFilterResolved` and `SelectedRoomId` rather than page fields. After the restore, `RestoreFilters` forces My Schedule on when the `mine` query parameter is true or the page opened on the deep link, clears it for an anonymous reader, and rescopes the Room picker through the catalog.
  - `OnRestoredStateAppliedAsync` overrides the base's no-op hook (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.FirstRender.cs`) to re-render the page. The base calls the hook once, on the first interactive render, after the saved state has been applied; this override ignores `needsReload`, so it re-renders whether or not the grid was reloaded. The remarks (tag Run 23 D7) give the reason: the late sessionStorage restore runs after the layout render (X-17) and on a phone reloads only the card list, so without this re-render the filter bar would not show the restored event, its rooms, or a scope resolved since the last render, and would stay on its skeleton.
  - `LoadEventsAndResolveDefaultAsync`: one call to `_catalog.LoadAsync`, passing `prerendering: !RendererInfo.IsInteractive` so the pre-render bounds the events read, then a single toast for whichever read failed, the events error taking precedence over the speakers error. The events toast is skipped on a public reader's fail-closed path (`ScopeUnresolvedForPublicReader`), because there the grid's own `Result` toast already reports that failure. One children-loaded events fetch plus one speaker lookup replace per-row enrichment calls. `[Rubric §23, Front-End Performance & Rendering]`.
  - Filter handlers each update one value (the search string, the catalog's selection, or the My Schedule flag, whose handler also clears `_mineDeepLinked`) and return `ReloadViewAsync` directly rather than awaiting it. `ReloadViewAsync` calls the base's `ReloadActiveLayoutAsync(_view?.MobileList)` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.StatePersistence.cs`): on a phone the base saves the filters first, because the card list fetches through `FetchMobilePage`, which saves nothing, so the My Schedule state an earlier `?mine=true` link saved would otherwise come back when the reader returns.
  - `ApplyAdditionalFilters` forwards to `_catalog.ApplyFilters(filters, _searchString)`; the `Title`, `EventId` and `RoomId` filters are described under [`PublicSessionEventCatalog`](#publicsessioneventcatalog). The room branch is worth reading against [`PublicSpeakerList`](#publicspeakerlist): `Session.RoomId` is a real nullable column, so it rides the generic filter pipeline with no virtual-key interception in the controller, unlike the speaker page's `EventId`.
  - `FetchMobilePage` awaits the same `EnsureEventScopeAsync` and then runs the delegate the base's `MobilePageFetcher` builds over `FetchSessionsAsync`, `ApplyAdditionalFilters` and a start-time sort (`nameof(SessionDTO.StartsAt)`; `MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.PagedLoad.cs`), matching the desktop grid's sort, plus an `afterFetchAsync` step that re-renders the page, which the base runs only after a successful fetch (`DataGridListPageBase.PagedLoad.cs`). The comment (tags Run 23 D6 and D8) gives the reason: the card list re-renders only itself, so without the page render the filter bar would stay on its skeleton and the stars would not show the bookmarks a Retry re-read. The comment above the method explains why the scope wait stays here rather than in the base's `OnBeforeFetchAsync`: the grid path already awaits it before entering the base loader (so a superseded load is tracked, U-35), and a second `EnsureEventScopeAsync` in the same load could re-issue a failed lookup a second time. Both layouts share one fetch implementation including its offline path and its fail-closed guard.
  - The optional Engagement service is resolved with `GetService` for the same reason as on [`PublicSessionDetail`](#publicsessiondetail): `[Inject]` has no optional mode.
- **Why it's built this way**: this is the public conference programme, opened on venue networks by both anonymous browsers and signed-in attendees managing a personal schedule. That drives every design decision visible here: server-side everything, one enrichment fetch, ordering guarantees around the grid's eager first call, newest-load-wins when loads overlap, an audience-locked event filter that refuses to run unscoped when its scope could not be loaded, a room filter derived from data already in hand, and a cached last-known-good first page owned by the service rather than the page.
- **Where it's used**: the `/conference/sessions` route (matching [`ConferenceRoutePaths`](#conferenceroutepaths)`.PublicSessions`), including the `?mine=true` deep link; it renders [`PublicSessionListFilterBar`](#publicsessionlistfilterbar) (feeding it `EventsLookupPending` as `CatalogPending`) and [`PublicSessionListView`](#publicsessionlistview) and routes onward to [`PublicSessionDetail`](#publicsessiondetail).

### ScorePollSignal
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/ScorePollTracker.cs` · Level 0 · enum (internal)

- **What it is**: the five-valued verdict that [ScorePollTracker](#scorepolltracker) returns for one observation of the AI-scoring poll loop. It says what should happen next: keep waiting, re-render with fresh data, or stop and report an outcome.
- **Depends on**: nothing. It is a bare `internal enum` declared above the tracker in the same file, visible to the bUnit test project through the project's `InternalsVisibleTo` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/MMCA.ADC.Conference.UI.csproj`).
- **Concept introduced: the decision/effect split.** `[Rubric §18, UI Architecture]` assesses whether components stay thin and free of tangled control flow; naming each outcome as an enum member is how that is achieved here. The decision (what did this poll mean?) is computed by a pure state machine, [ScorePollTracker](#scorepolltracker), and the effects (toast, re-render, stop the loop) are applied in a single `switch` inside [ScorePollSession](#scorepollsession), so neither half has to know the other's internals. `[Rubric §14, Testability]` follows for free: the signal sequence for a synthetic count series is asserted without rendering anything (`ScorePollTrackerTests`).
- **Walkthrough**: `Continue` means nothing changed this tick, keep polling. `Progressed` means new scores arrived, so apply the fresh board, re-render, and keep polling. `CompletedAll` means this run has written a score for every session, so apply and finish successfully. `CompletedStable` means no new score arrived for longer than one provider call may take, so apply the board and stop waiting; whether the run ended is not known, and the success-versus-partial wording is decided from coverage. `GaveUpNoScores` means no score arrived inside the zero-progress budget, so stop waiting and say so rather than wait out the full cap; whether the run failed is not known either.
- **Why it's built this way**: a run can end complete, partial, or with nothing written, and each ending needs its own user-facing message. An enum makes the `switch` in [ScorePollSession](#scorepollsession) readable and keeps that vocabulary in one place. Two more endings are not signals: a persistently failing fetch is reported through `ScorePollTracker.RegisterFailure`, and a timeout is what falling out of the poll loop means.
- **Where it's used**: returned by `ScorePollTracker.RegisterFetch` and consumed by `ScorePollSession.HandleSignalAsync` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/ScorePollSession.cs`).

### ScoringRun
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/ScoringRuns.cs` · Level 0 · class (sealed, internal)

- **What it is**: one AI scoring run the dashboard page started. It records which event the run scores, what the scores looked like before it, and whether the server has queued it.
- **Depends on**: nothing first-party. Its members use the Conference `EventIdentifierType` and `SessionIdentifierType` aliases and the BCL `IReadOnlyDictionary` and `DateTime`.
- **Concept introduced: the baseline snapshot.** `[Rubric §19, State Management]` assesses whether asynchronous work carries the state it needs instead of reading whatever the page holds later. The scoring runner replaces each session's score in place, so the raw number of scores says nothing about the progress of a re-run. `Baseline` keeps each session's `ScoredOn` from the moment the run was asked for, and a score counts as written by this run only when it is new or its timestamp moved. Because the event id and the baseline travel together on the run, the picker can move to another event without mixing up the two boards.
- **Walkthrough**: a primary constructor takes the event id and the baseline and exposes them as get-only properties, `EventId` and `Baseline`. `IsAccepted` is the only mutable member. It stays `false` until the server answers that it queued the run; until then there is nothing to follow.
- **Why it's built this way**: a run is an object with an identity, not a value: [ScoringRuns](#scoringruns)`.End` compares by reference (`ReferenceEquals`), so an old run that ends late cannot free the event while a newer run of the same event is going.
- **Where it's used**: created only by [ScoringRuns](#scoringruns)`.TryBegin`, then handed through the start, follow and poll methods of [SessionSelectionDashboard](#sessionselectiondashboard).

### SessionSelectionDisplay
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/SessionSelectionDisplay.cs` · Level 1 · class (static, internal)

- **What it is**: a stateless helper holding the display and filter-matching rules shared by the session-selection dashboard and its two presentational sub-components. It answers these questions with no side effects: what color a score chip should be, whether a locality tier counts as local or is the "Unknown" sentinel, and whether a session passes the active score-tier or status filter. Status chip colors come from [SessionStatusDisplay](#sessionstatusdisplay).
- **Depends on**: the MudBlazor `Color` enum (external NuGet) and [SessionStatuses](group-17-conference-domain.md#sessionstatuses) for the eligibility rule. No other first-party types: it is deliberately dependency-light so both [SessionSelectionSpeakerOverlap](#sessionselectionspeakeroverlap) and [SessionSelectionAiScores](#sessionselectionaiscores) can call the same predicates, and so can the page markup itself.
- **Concept introduced: extracting view logic into testable pure functions.** `[Rubric §18, UI Architecture]` rewards keeping decision logic out of `.razor` markup so it can be unit-tested and reused; `[Rubric §14, Testability]` is the same point from the other side. Every method here is `static` and total (each `switch` has a default arm), so the same input always yields the same color or boolean regardless of component state.
- **Walkthrough**: `UnknownLocalityTier` (the literal `"Unknown"`) is the tier name the dashboard handler reports for a speaker with no resolvable locality; it is a sentinel rather than data, so `IsUnknownTier` (an ordinal equality test) lets the page swap in the localized `Chip.Unknown` label instead of showing the raw string. `IsLocalTier` folds three locality substrings (`Atlanta`, `Georgia`, `Surrounding`, all matched with `StringComparison.OrdinalIgnoreCase`) into one "is this speaker local" test. `GetScoreColor` buckets a `decimal` score into four bands (at or above 8.0 success, 6.0 info, 4.0 warning, otherwise error). `ScoreMatchesFilter` turns a filter token (`"9.0"` down to `"3.0"`, plus `"<3.0"`) into a threshold predicate, with an unrecognized token matching everything; `<3.0` is the only strict-less-than case. `MatchesAcceptedFilter` compares the filter with `SessionStatuses.Accepted`. `SessionMatchesStatus` uses it to pick the rule: under the Accepted filter a session matches when `SessionStatuses.IsEligible` says so (Accepted or no status at all), and under every other filter the match is a plain case-insensitive equality test.
- **Why it's built this way**: the two sibling sections filter over different DTO shapes but must agree on what "score tier 8.0" or "status Accepted" means; hoisting the rules here guarantees they never drift apart. Routing the status literal and the eligibility rule through `SessionStatuses` keeps this file and [SessionSelectionFilterOptions](#sessionselectionfilteroptions) from drifting on what "Accepted" means. The tier tokens it understands are exactly the values [SessionSelectionFilters](#sessionselectionfilters)`.ScoreTierOptions` offers in the picker.
- **Where it's used**: [SessionSelectionSpeakerOverlap](#sessionselectionspeakeroverlap) and [SessionSelectionAiScores](#sessionselectionaiscores) both call `SessionMatchesStatus` and `ScoreMatchesFilter` from their code-behind and `GetScoreColor` from their markup. `IsLocalTier` colors the locality chips in the speaker section and in the page's own locality table, and the page's `LocalityTierLabel` calls `IsUnknownTier`. `MatchesAcceptedFilter` has no caller outside this class.

### ScorePollTracker
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/ScorePollTracker.cs` · Level 1 · class (sealed, internal)

- **What it is**: the pure state machine behind the dashboard's fire-and-forget AI-scoring poll loop. It counts progress, stability, zero-progress polls, and consecutive failures, and converts each observation into a [ScorePollSignal](#scorepollsignal). It performs no I/O and touches no UI.
- **Depends on**: nothing first-party except the co-located [ScorePollSignal](#scorepollsignal) enum it returns and, for `CountScoredSince`, [SessionAiScoreDTO](group-17-conference-domain.md#sessionaiscoredto); its own state is four `int` fields.
- **Concept introduced: taming a fire-and-forget loop with an explicit budget.** `[Rubric §12, Performance and Scalability]` and `[Rubric §29, Resilience and Business Continuity]` both ask whether long-running work has bounded cost and a defined give-up path, and this class is where those bounds are written down as named constants instead of being scattered through a component. The class doc names the motivation directly: the state machine was extracted from the page code-behind so the component keeps only the UI side effects, which is the `[Rubric §18, UI Architecture]` concern about component size. `[Rubric §14, Testability]` applies because the whole loop policy can be exercised by calling `RegisterFetch` with a synthetic count series, with no timers and no rendering.
- **Walkthrough**: two public constants set the outer limits. `MaxPolls = 225` (documented as a 30-minute cap at 225 polls times an 8-second interval) and `MaxConsecutiveFailures = 5`, whose doc comment explains why failures are tolerated at all: the polling task is fire-and-forget, so an escaping exception would be unobserved and would wedge the Score button until a full reload. Two private constants set the inner heuristics: `ZeroProgressLimit = 50` (400 seconds with no score written by this run, sized to outlast the pick-up of the queued internal command, within 60 seconds, plus one provider call of up to 300 seconds) and `StablePollsForCompletion = 45` (360 seconds with an unchanged count, sized to outlast one provider call of up to 300 seconds plus its save, or a single slow call mid-pass reads as the end of the run). Four fields carry the state: `_previousCount`, `_stablePolls`, `_zeroProgressPolls`, `_consecutiveFailures`. `ResetFailures` zeroes the failure counter after any successful fetch; `RegisterFailure` increments it and returns `true` once the budget is exhausted. `CountScoredSince(scores, baseline)` is a `static` helper: it counts a session as scored-this-run when it is missing from the baseline dictionary or its `ScoredOn` moved, because the scoring runner replaces each session's score in place, so the raw dashboard count cannot tell a re-run's progress from its starting point. `RegisterFetch(currentCount, totalSessions)` (taking the scored-this-run count rather than the raw dashboard count) is the core: a zero count increments `_zeroProgressPolls` and returns `GaveUpNoScores` at the limit, otherwise `Continue`; any nonzero count clears the zero-progress counter; a count greater than the previous one advances `_previousCount`, resets `_stablePolls`, and returns `CompletedAll` when the count has reached `totalSessions` (guarded by `totalSessions > 0`) or `Progressed` otherwise; an unchanged count increments `_stablePolls` and returns `CompletedStable` once the 45-poll stability window is full; anything else returns `Continue`.
- **Why it's built this way**: server-side AI scoring is a batch whose duration depends on an external model, so the UI has no completion event to await and must infer completion from the score count. Treating completion as either full coverage or a run of unchanged polls yields an answer even when some sessions fail to score, and the separate zero-progress budget reports a run whose every request fails (a missing API key, for example) well before the 30-minute cap. Neither wait proves that the run ended, so the page says what is not known yet instead of calling those sessions failed. Counting only the scores this run wrote matters for a re-run over an already scored event: there the raw count stays flat while the run works, so the poll would end early: as complete on its first fetch when every session already has a score, otherwise through the stability check, while the run is still writing scores.
- **Where it's used**: instantiated once per polling session by [ScorePollSession](#scorepollsession)`.RunAsync`, whose `for` loop bounds itself with `ScorePollTracker.MaxPolls` and which calls `CountScoredSince` on every fetched board. [SessionSelectionDashboard](#sessionselectiondashboard)`.FollowRun` also calls `CountScoredSince`, to seed the progress count when it takes a run up. Covered by `ScorePollTrackerTests` in the Conference UI test project.
- **Caveats / not-in-source**: the latency claim in the `MaxPolls` comment ("enough for ~200+ sessions at typical Haiku latency") is a code comment, not a measurement recorded in this repo. The 300-second call length that sizes both waits is the Conference service's `Ai:Timeout` (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/appsettings.json`); the UI does not read that setting, so raising it means changing these constants too.

### ScorePollHost
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/ScorePollSession.cs` · Level 4 · record (sealed, internal)

- **What it is**: the five-callback contract a [ScorePollSession](#scorepollsession) uses to reach back into the page that started it. The polling session owns no rendering: everything it needs from the component (whether the session is still current, the poll cadence, applying a board, re-rendering, finishing with a message) arrives as a delegate in this record.
- **Depends on**: [SessionSelectionDashboardDTO](group-17-conference-domain.md#sessionselectiondashboarddto) (the payload of `ApplyFreshDashboard`) and [ToastSeverity](group-15-common-ui-framework.md#toastseverity) (the severity of the finish message), plus BCL `Func<>`, `Action<>`, `Task`, and `TimeSpan`. It is a positional `record` with no body.
- **Concept introduced: the callback record as an inverted UI port.** `[Rubric §1, SOLID]` assesses dependency inversion and interface segregation: rather than handing the loop a reference to the whole component (which would let it touch any field and would make it untestable outside a renderer), the component passes exactly the five capabilities the loop needs, each as its own delegate. `[Rubric §19, State Management]` is the reason this shape exists at all: two of the five members are *readers*, not values. `IsCurrent` and `PollInterval` are `Func<>` rather than captured snapshots, so the loop re-reads the page's live state on every tick, which is what lets an event switch end a running session mid-flight and lets a bUnit test shrink the cadence.
- **Walkthrough**: `IsCurrent` tells whether the page still shows the load this session was started from; the page wires it to `LatestLoadGuard.IsCurrent` with the generation of that load, and the loop stops as soon as it answers `false`. `PollInterval` reads the page's cadence, re-read every tick. `ApplyFreshDashboard` is an `Action<SessionSelectionDashboardDTO, int>`: it hands a freshly polled [SessionSelectionDashboardDTO](group-17-conference-domain.md#sessionselectiondashboarddto) to the page together with the number of scores the current run has written so far, and the page swaps the board in, stores that count for the progress display, and recomputes the derived state. The count travels separately because a rescore rewrites each session's score in place, so the board's own score list cannot measure the run's progress. `RenderAsync` is the component's `InvokeAsync(StateHasChanged)`, so the re-render is marshalled onto the renderer's synchronization context from whatever thread the loop resumed on. `FinishScoring` frees the run's event and surfaces the outcome as a toast, taking the message and a [ToastSeverity](group-15-common-ui-framework.md#toastseverity).
- **Why it's built this way**: the doc comment states the rule: the loop raises side effects, the page performs them, so `StateHasChanged`, the toasts, and the load guard that supersedes a stale session all stay on the component. Making the port a `record` of delegates instead of an interface keeps the wiring to one expression at the call site.
- **Where it's used**: constructed inline by [SessionSelectionDashboard](#sessionselectiondashboard)`.PollForScoresAsync` and consumed throughout [ScorePollSession](#scorepollsession).

### ScoringRuns
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/ScoringRuns.cs` · Level 4 · class (sealed, internal)

- **What it is**: the page's record of the scoring runs it started and has not seen end, at most one per event. It answers one question for the Score button (is a run of this event going?) and hands a queued run back when its event returns to the screen.
- **Depends on**: [ScoringRun](#scoringrun), and [SessionSelectionDashboardDTO](group-17-conference-domain.md#sessionselectiondashboarddto) as the source of a new run's event id and baseline. BCL `Dictionary<,>` and `NotNullWhenAttribute`.
- **Concept introduced: work that belongs to its subject, not to the screen.** `[Rubric §19, State Management]` assesses who owns a piece of state and for how long. A scoring run belongs to its event for as long as the page is open, whichever board is showing. A single "is scoring" flag on the page could not say that: it would either lock the button on another event or free it when the organizer switches away and back. The class doc gives the reason this matters: the server does not refuse a second run, and each scored session is a paid model call.
- **Walkthrough**: one private dictionary, `_going`, maps an event id to its [ScoringRun](#scoringrun).
  - `IsGoing(eventId)` is `true` from the moment a run is recorded, so a start request that has not been answered yet already holds the button. A null event id answers `false`.
  - `TryBegin(board, out run)` builds a run from the board (its `EventId`, plus each score's `ScoredOn` as the baseline) and records it with `TryAdd`. When the event already has a run it returns `false` and a null run, so a second click starts nothing.
  - `TryGetAccepted(eventId, out run)` finds a run the server has queued; a run whose start is unanswered does not qualify.
  - `End(run)` removes the entry only when it is the same instance, so a newer run of the same event is left alone.
- **Why it's built this way**: the rules are plain dictionary operations with no rendering and no I/O, kept beside the page so the component only decides when to call them.
- **Where it's used**: a `readonly` field on [SessionSelectionDashboard](#sessionselectiondashboard), whose markup binds `IsGoing(_selectedEventId)` to the `IsScoring` parameter of [SessionSelectionAiScores](#sessionselectionaiscores). Its behavior is asserted through the page by `SessionSelectionScoringRunTests` and `SessionSelectionScoringRunReturnTests` (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/Selection/`).
- **Caveats / not-in-source**: the record lives in the page instance. After a reload of the page it is empty, so a run that is still going on the server does not hold the button; what limits a duplicate then is the server side, where the pass takes a per-event claim and skips sessions scored since the request (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommandHandler.cs`). A duplicate that finds the claim held is skipped whole; one that runs after the earlier pass pays again for each session that pass scored before the duplicate was requested.

### SessionSelectionAiScores
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/SessionSelectionAiScores.razor.cs` · Level 4 · class (partial component)

- **What it is**: the presentational AI-scores section of the selection dashboard. It renders the "Score Sessions with AI" action with its in-progress state and the per-session score table, narrowed by the parent's active filters. The scoring flow itself stays on the containing page and is triggered upward through an `EventCallback`.
- **Depends on**: [SessionSelectionDashboardDTO](group-17-conference-domain.md#sessionselectiondashboarddto) and its [SessionAiScoreDTO](group-17-conference-domain.md#sessionaiscoredto) rows, [SessionSelectionDisplay](#sessionselectiondisplay) for the shared predicates, [SessionStatusDisplay](#sessionstatusdisplay) for the status chips, two injected `IStringLocalizer` instances in the markup, and the Blazor `[Parameter]` and `EventCallback` infrastructure from `Microsoft.AspNetCore.Components` (external).
- **Concept introduced: lifting the action up via `EventCallback`.** `[Rubric §19, State Management]` favors child components that raise intent rather than own the operation; here the child never calls a service. The scoring trigger is exposed as `[Parameter] public EventCallback ScoreRequested` alongside an `IsScoring` flag the parent flips and a `ScoredThisRun` count the parent feeds from the polling run, so the start request, the polling loop, its cancellation, and the toasts all stay with [SessionSelectionDashboard](#sessionselectiondashboard) and its [ScorePollSession](#scorepollsession), while this section only shows the button and the progress state. Like its sibling it is otherwise a pure function of its parameters: the whole `Dashboard` DTO, the scoring flag and count, plus the same five filter strings, each defaulting to empty.
- **Walkthrough**: `ScoredThisRun` carries its reason in its doc comment: a rescore rewrites each session's score in place, so `Dashboard.AiScores` can still hold every previous score while the run is in flight, and only this count measures the run's progress. `ScoredShown` clamps the count to `Dashboard.TotalSessions`, and `ScoringPercent` turns it into a percentage, guarding a zero total. The markup's in-progress alert renders both: the "N / total sessions scored" line and a named progress bar whose share also reads as text. The "no scores yet" message shows only when the board has no scores and nothing is scoring. `HasActiveFilters` is a cheap short-circuit over the five filter strings. `GetFilteredAiScores()` is a method rather than a computed property; the markup calls it for the "showing N of M" line and again for the row loop. It returns an empty list when the board has no scores yet, returns `Dashboard.AiScores` untouched when no filter is active, and otherwise materializes `ApplyAiScoreFilters` into a list with a collection expression. `ApplyAiScoreFilters` is a straight pipeline of `Where` clauses over the flat score rows: status through a single call to [SessionSelectionDisplay](#sessionselectiondisplay)`.SessionMatchesStatus`; locality against the row's `SpeakerLocalities` collection; category against `SessionCategories`; level as a case-insensitive equality on `SessionLevel`; and score tier via `ScoreMatchesFilter` on `OverallScore`. The markup colors each row's status and score chip through [SessionStatusDisplay](#sessionstatusdisplay) and [SessionSelectionDisplay](#sessionselectiondisplay).
- **Why it's built this way**: the score table is a flat DTO list, so its filter pipeline is simpler than the speaker section's nested rebuild. Sharing [SessionSelectionDisplay](#sessionselectiondisplay) keeps the two sections' notion of "matches this filter" identical even though their data shapes differ. Keeping the pipeline lazy until one final materialization avoids an intermediate array per filter stage (`[Rubric §23, Front-End Performance]`).
- **Where it's used**: rendered inside [SessionSelectionDashboard](#sessionselectiondashboard)'s markup, which binds `IsScoring` to `_runs.IsGoing(_selectedEventId)`, `ScoredThisRun` to the page's `_scoredThisRun`, and `ScoreRequested` to the page's `ScoreSessionsAsync`; covered by `SessionSelectionAiScoresTests` in the Conference UI bUnit tier (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/Selection/SessionSelectionAiScoresTests.cs`), which asserts that the progress counts this run and not every stored score.

`[Rubric §16, AI-Native Application Architecture]` applies: this type is part of the AI session-scoring feature (a model call behind a port, versioned prompt and model, an evaluation gate, metered spend; ADR-111).

### SessionSelectionFilterOptions
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/SessionSelectionFilterOptions.cs` · Level 4 · record (sealed, internal)

- **What it is**: the four dropdown option lists the dashboard's filters bind to (statuses, localities, categories, levels), together with the pure projection that derives them from a loaded board. It holds no page state: it is the answer to "given this dashboard, what can the organizer filter by?".
- **Depends on**: [SessionSelectionDashboardDTO](group-17-conference-domain.md#sessionselectiondashboarddto) as the projection input, reading its `SpeakerOverlap.Speakers`, `AiScores`, `SpeakerLocality`, and `CategoryDistribution.Categories` collections, and [SessionStatuses](group-17-conference-domain.md#sessionstatuses) for the Accepted constant. Externally it is LINQ plus `StringComparer.OrdinalIgnoreCase`.
- **Concept introduced: the derived-option projection as a static factory on a record.** `[Rubric §19, State Management]` distinguishes stored state from derived state; option lists are derived, so they are computed by one `static` method from the board and never edited afterwards. `[Rubric §14, Testability]` follows: the whole "what shows up in the pickers" rule set is one pure function of a DTO. The four `IReadOnlyList<string>` members are positional record parameters, so instances are immutable by construction.
- **Walkthrough**: a private `static readonly Empty` instance is the null-board answer, so callers never get `null` lists and no allocation happens on the not-yet-loaded path. `From(SessionSelectionDashboardDTO?)` returns `Empty` for a null board, then derives each list. Statuses come from every listed speaker's sessions plus every AI-score row, with `null` normalized to `SessionStatuses.Accepted`, then de-duplicated and ordered case-insensitively. Localities are the `LocalityTier` values from the board's locality breakdown, ordered the same way. The level group is the first one whose `CategoryTitle` contains "Level" (case-insensitive), and its items become the level list in the order the board gives them; if no such group exists the list is empty. Categories then take every *other* category group's items, so the Level values do not appear twice in two different pickers, de-duplicated and ordered. All four use collection expressions over LINQ, materializing once at the end.
- **Why it's built this way**: deriving the options from the loaded board, and not from a fixed vocabulary, keeps the status and locality pickers to values the event really contains. Category and level options are wider: the board carries every live item of a category group that at least one of the event's non-declined sessions uses, so an item with no submissions is still offered. Deriving statuses from both the speaker sessions and the score rows covers both child sections, and splitting the Level group out of the category options mirrors the two separate pickers in the page markup.
- **Where it's used**: called only by [SessionSelectionFilters](#sessionselectionfilters)`.ComputeOptions`, which copies the four lists onto the page's filter state.
- **Caveats / not-in-source**: the level group is identified by a title substring match, so it depends on the conference's category naming ("Level"). The category titles themselves come from the Conference data, not from this file.

### ScorePollSession
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/ScorePollSession.cs` · Level 5 · class (sealed, internal)

- **What it is**: one fire-and-forget AI-score polling session for the selection dashboard. It drives [ScorePollTracker](#scorepolltracker) (the pure counters) over repeated dashboard fetches and turns each resulting [ScorePollSignal](#scorepollsignal) into the page's UI side effects through a [ScorePollHost](#scorepollhost).
- **Depends on**: [ISessionSelectionUIService](#isessionselectionuiservice) for the fetch, `IStringLocalizer` for the outcome messages, and a [ScorePollHost](#scorepollhost) for the callbacks, all primary-constructor parameters. Internally it uses [ScorePollTracker](#scorepolltracker), [ScorePollSignal](#scorepollsignal), [SessionSelectionDashboardDTO](group-17-conference-domain.md#sessionselectiondashboarddto)'s [SessionAiScoreDTO](group-17-conference-domain.md#sessionaiscoredto) rows, and [ToastSeverity](group-15-common-ui-framework.md#toastseverity); externally `Task.Delay`, `CancellationToken`, and the Conference `EventIdentifierType`/`SessionIdentifierType` aliases.
- **Concept introduced: the guard against a superseded async loop.** `[Rubric §19, State Management]` asks whether asynchronous work can corrupt state it no longer owns. A polling session belongs to the board load it was started from. If the organizer switches events, the page starts a newer load and this loop, which asks `host.IsCurrent()`, exits instead of painting the previous event's board (and its toasts) over the new selection. That ends the session, not the run: the server keeps scoring, and the page starts another session when the event comes back. Note the question is asked *twice per tick*, once after the delay and once after the fetch, because both are await points where the selection can move, and once more before the timeout is reported. `[Rubric §29, Resilience and Business Continuity]` covers the second concept here: because [ISessionSelectionUIService](#isessionselectionuiservice) answers every non-2xx response and transport fault with a failed `Result` rather than an exception, the consecutive-failure budget has to be fed from the *result* path, and the code comment says exactly why: left on the exception path it would be dead code and a persistently failing endpoint would poll silently to `MaxPolls` without ever reporting.
- **Walkthrough**: `RunAsync(eventId, baseline, cancellationToken)` takes a `baseline` (each already scored session's `ScoredOn` before the run started) so progress is measured as scores this run wrote, not the raw dashboard count. It creates a tracker and two locals, `lastFresh` and `lastScoredThisRun`, remembering the last board a poll fetched. The page clears the replaced scores from view when it takes up a run that has written nothing yet, so every ending that reports an outcome must put the server's board back; otherwise the board would read "No AI scores yet." until a reload. It then loops up to `ScorePollTracker.MaxPolls` times. Each iteration awaits `host.PollInterval()` under the page's disposal token, asks `host.IsCurrent()`, fetches the board through `selectionService.GetDashboardAsync`, and asks again. A failed `Result` feeds `tracker.RegisterFailure()`, and when the budget is exhausted the run calls `RestoreLastBoard`, reports `Snackbar.ScoringPollFailed` as an error and returns; a failure inside budget falls through to `continue` because `TryGetValue` yields nothing. A successful fetch resets the failure counter, computes `scoredThisRun` via `ScorePollTracker.CountScoredSince(fresh.AiScores, baseline)`, records it with the board in the two locals, and passes it (not the raw count) to both `tracker.RegisterFetch` and `HandleSignalAsync`; a `true` return means the run is over and the finish callback has already fired. `OperationCanceledException` exits quietly, which is component disposal. Falling out of the loop means the cap was reached, so, unless the session has meanwhile been superseded, it restores the last board and reports `Snackbar.ScoringTimedOut` as a warning. `RestoreLastBoard` calls `host.ApplyFreshDashboard(lastFresh, scoredThisRun)` only when some poll succeeded. `HandleSignalAsync(fresh, scoredThisRun, signal)` is the effects half of the split introduced under [ScorePollSignal](#scorepollsignal): `GaveUpNoScores` applies the fresh board first (the run wrote nothing so far but the server still holds the earlier scores) and then finishes with a warning, not an error, because the page only knows that no score arrived; `Progressed` calls `host.ApplyFreshDashboard(fresh, scoredThisRun)` and re-renders but keeps going; `CompletedAll` applies the board with the same count, re-renders, and finishes with a success message carrying `scoredThisRun`; `CompletedStable` applies the board with the count and defers to `FinishStable(fresh, scoredThisRun)`; and `Continue` does nothing. Every apply passes `scoredThisRun` through the [ScorePollHost](#scorepollhost) callback, which is how the page's progress display learns the run's own count rather than inferring it from a score list that still holds the previous run's rows. `FinishStable(fresh, currentCount)` compares the caller-computed count against `TotalSessions` and reports either `Snackbar.ScoringPartial` as a warning, with the number of sessions whose result is not known yet, or `Snackbar.ScoringComplete` as a success.
- **Why it's built this way**: the class doc states the placement rule: the session was extracted from the page code-behind under the rubric §18 line cap, and it stays *beside the page* rather than moving into [ISessionSelectionUIService](#isessionselectionuiservice) because every step it takes is a rendering decision, not a data-access one. Every user-visible string is a resource key resolved through the injected localizer, so the outcome messages follow a language switch like the rest of the page (ADR-027, `Website/docs-src/adr/027-multi-locale-i18n.md`).
- **Where it's used**: constructed and run by [SessionSelectionDashboard](#sessionselectiondashboard)`.PollForScoresAsync`, which passes the event id and the baseline of the [ScoringRun](#scoringrun) it follows. Its supersede behavior is asserted end to end by `WhenEventChangesMidScoring_ThePollingSessionStopsWithoutTouchingTheNewBoard` (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/Selection/SessionSelectionStaleResponseTests.cs`), the timeout ending by the "reaches the poll limit" cases of `SessionSelectionScoringRunTests` and `SessionSelectionScoringRunReturnTests`, and the two not-known-yet endings by `SessionSelectionScoringOutcomeTests`.
- **Caveats / not-in-source**: the resource keys used here (`Snackbar.ScoringPollFailed`, `Snackbar.ScoringNoScores`, `Snackbar.ScoringComplete`, `Snackbar.ScoringPartial`, `Snackbar.ScoringTimedOut`) resolve against the page's localizer, which the caller supplies; their text lives in `SessionSelectionDashboard.resx` and `SessionSelectionDashboard.es.resx`, not in this file.

### SessionSelectionFilters
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/SessionSelectionFilters.cs` · Level 5 · class (sealed, internal)

- **What it is**: the dashboard's filter state object. It holds the five selected values the markup two-way binds to (an empty string means "all") plus the four option lists derived from the loaded board, and it exposes the localized score-tier choices.
- **Depends on**: [SessionSelectionFilterOptions](#sessionselectionfilteroptions) for the derivation, [SessionSelectionDashboardDTO](group-17-conference-domain.md#sessionselectiondashboarddto) as the input to `ComputeOptions`, and `IStringLocalizer` (external) for the tier labels.
- **Concept introduced: the bindable state object as a component field.** `[Rubric §19, State Management]` is the whole point: five separate `_filterX` fields on the page would be five things to reset, five things to pass down, and five things to keep in step with their option lists. Collapsing them into one object lets the markup bind `@bind-Value="_filters.Status"` directly and lets the page reset or recompute everything with one call. `[Rubric §18, UI Architecture]` is the stated motive in the class doc: extracted from the code-behind under the line cap so the component keeps only its load and scoring orchestration. `[Rubric §27, i18n]` shows in `ScoreTierOptions`, which is a method taking a localizer rather than a stored list, "so the labels follow a language switch" (ADR-027).
- **Walkthrough**: the five selections are plain `get; set;` string properties defaulting to empty: `Status`, `Locality`, `Category`, `Level`, `ScoreTier`. The four option lists are `IReadOnlyList<string>` with `private set`, so only this class can replace them; they start empty. `ScoreTierOptions(IStringLocalizer)` is `static` and returns nine label/value tuples pairing a localized label with the token [SessionSelectionDisplay](#sessionselectiondisplay)`.ScoreMatchesFilter` understands: the empty string for "all", then `"9.0"` down to `"3.0"`, then `"<3.0"` for Poor; the markup enumerates it directly. `Reset()` clears all five selections back to "all". `ComputeOptions(SessionSelectionDashboardDTO?)` delegates the projection to [SessionSelectionFilterOptions](#sessionselectionfilteroptions)`.From` and copies its four lists across, so a null board yields four empty lists rather than a null reference.
- **Why it's built this way**: separating *selection* (mutable, bound to the UI) from *projection* (pure, derived from data) means a polling update can recompute the options without disturbing the selections, and a full load can reset both with two calls. The page uses exactly that asymmetry: [SessionSelectionDashboard](#sessionselectiondashboard)`.LoadDashboardAsync` calls `Reset()` then `ComputeOptions(...)` for a new board, while `ApplyFreshDashboard` calls only `ComputeOptions(...)` mid-poll, so the organizer's active filters survive a polling update.
- **Where it's used**: one instance is a `readonly` field on [SessionSelectionDashboard](#sessionselectiondashboard), bound by the five filter `MudSelect` pickers in the page markup and passed down as parameters to [SessionSelectionSpeakerOverlap](#sessionselectionspeakeroverlap) and [SessionSelectionAiScores](#sessionselectionaiscores).

### SessionSelectionSpeakerOverlap
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/SessionSelectionSpeakerOverlap.razor.cs` · Level 8 · class (partial component)

- **What it is**: the presentational speaker section of the selection dashboard. It lists every speaker linked to at least one non-service session of the event, busiest first, with their locality and per-session status and score chips, narrowed to whatever filters the parent dashboard currently has active. The type names speak of "overlap" and "multi-session" because spotting speakers with several submissions is the purpose; single-session speakers are listed too.
- **Depends on**: [MultiSessionSpeaker](group-17-conference-domain.md#multisessionspeaker) and [SpeakerSessionSummary](group-17-conference-domain.md#speakersessionsummary) (the DTOs it renders), [SessionSelectionDisplay](#sessionselectiondisplay) for the shared predicates, [SessionStatusDisplay](#sessionstatusdisplay) for the status chips, the `SessionIdentifierType` alias, and the Blazor `[Parameter]` infrastructure (external).
- **Concept introduced: the presentational (dumb) child component.** `[Rubric §19, State Management]` distinguishes components that own state from components that only render state passed in; this is the second kind. It injects nothing but two string localizers and has no mutable fields, only `[Parameter]` inputs: the `Speakers` list, an `AiScoreLookup` dictionary from session id to score, and the five filter strings, each defaulting to empty. All state flows down from [SessionSelectionDashboard](#sessionselectiondashboard), which makes this component a pure function of its parameters. `[Rubric §18, UI Architecture]` is served by keeping the filtering in the code-behind and the template thin.
- **Walkthrough**: `HasActiveFilters` is a cheap short-circuit: when every filter string is empty the component returns `Speakers` exactly as it received it. `GetFilteredSpeakerOverlap()` is the method the markup calls once per render, capturing the result in a local; it applies filters when any are set and otherwise passes the list through, and it never re-sorts: its doc comment says the rows keep the order the server returned (most sessions first, then speakers with an accepted session, then by name, produced by [GetSessionSelectionDashboardHandler](group-18-conference-application.md#getsessionselectiondashboardhandler)), because the table caption promises "most submissions first". `ApplySpeakerFilters` works in two passes, neither of which changes that order: the locality filter drops whole speakers by comparing `LocalityCategory ?? "Unknown"` against the selection; then, if any session-level filter is set, a record `with` expression rebuilds each speaker's `Sessions` collection keeping only matching sessions, and speakers left with zero sessions are dropped. `SessionMatchesFilters` ands together the status test (delegated to [SessionSelectionDisplay](#sessionselectiondisplay)`.SessionMatchesStatus`), a category and a level test that both search the session's `CategoryItemNames`, and the score-tier test. `SessionMatchesScoreTier` looks the session up in `AiScoreLookup` and hands the score to `SessionSelectionDisplay.ScoreMatchesFilter`; it returns false when the session has no score yet, so an active score-tier filter hides unscored sessions. The markup adds a suffix to the name of a deleted speaker, because such a speaker keeps the submitted sessions, and a chip when the speaker already has an accepted session.
- **Why it's built this way**: rebuilding the speaker record with a filtered `Sessions` list (rather than hiding rows in markup) means the "drop empty speakers" rule operates on already-filtered data, so the rendered list and any counts derived from it stay consistent. Leaving the ordering to the server keeps one owner for the "most submissions first" rule instead of a client sort that could contradict the caption. The `with` copy leaves the source DTOs untouched, which matters because the parent keeps rendering from the same board.
- **Where it's used**: rendered inside [SessionSelectionDashboard](#sessionselectiondashboard)'s markup, fed the board's speakers, the page's `_aiScoreLookup`, and the five values off [SessionSelectionFilters](#sessionselectionfilters); covered by `SessionSelectionSpeakerOverlapTests` in the Conference UI bUnit tier.

### SessionSelectionDashboard
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/Selection/SessionSelectionDashboard.razor.cs` · Level 9 · class (partial component)

- **What it is**: the organizer decision-support page for choosing a conference program. It picks an event (defaulting to the current or next one), loads its decision-support DTO (category distribution, speaker overlap, locality breakdown, and AI session scores), owns the filter state the two child sections read, and starts and follows the asynchronous "score all sessions with AI" runs.
- **Depends on**: [ISessionSelectionUIService](#isessionselectionuiservice) (loads the board and starts scoring), [IEventLookupService](#ieventlookupservice) (the event picker source), [IToastService](group-15-common-ui-framework.md#itoastservice), and the BCL `TimeProvider` (the clock behind the default-event pick), all injected as properties; [SessionSelectionDashboardDTO](group-17-conference-domain.md#sessionselectiondashboarddto), [EventInfo](#eventinfo), [CurrentEventSelector](group-17-conference-domain.md#currenteventselector), [ConferenceRoutePaths](#conferenceroutepaths), [ToastSeverity](group-15-common-ui-framework.md#toastseverity), the framework's [LatestLoadGuard](group-15-common-ui-framework.md#latestloadguard), and the co-located [SessionSelectionFilters](#sessionselectionfilters), [ScoringRuns](#scoringruns), [ScoringRun](#scoringrun), [ScorePollTracker](#scorepolltracker), [ScorePollSession](#scorepollsession), and [ScorePollHost](#scorepollhost). It composes [SessionSelectionSpeakerOverlap](#sessionselectionspeakeroverlap) and [SessionSelectionAiScores](#sessionselectionaiscores) in its markup, and the page is routed and permission-gated in the `.razor` half (`@page "/sessions/selection-dashboard"` with `[HasPagePermission(ConferencePermissions.SessionSelectionManage)]`, the attribute from [HasPagePermissionAttribute](group-15-common-ui-framework.md#haspagepermissionattribute) and the `"conference:session-selection:manage"` constant from [ConferencePermissions](group-17-conference-domain.md#conferencepermissions), `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Authorization/ConferencePermissions.cs`). A failed load renders the Common `DetailLoadStateContent` in its [DetailLoadState](group-15-common-ui-framework.md#detailloadstate)`.Failed` state with `OnRetry="RetryLoadAsync"`.
- **Concept introduced: the smart (container) component that owns state and lifecycle, and the load guard that decides whose answer counts.** This is the counterpart to the two presentational sections above. `[Rubric §19, State Management]` is fully exercised: the component holds the loaded DTO, the selected event id, the filter object, the `_aiScoreLookup`, the scoring runs and the followed run's score count, the loading and error state, and an `_eventsLoaded` flag that decides what Retry re-runs, and passes what the children need down as parameters. The concept worth learning here is `_load`, a [LatestLoadGuard](group-15-common-ui-framework.md#latestloadguard): any `await` in a Blazor page is a window in which the user can change the selection, so every asynchronous result must prove it is still wanted before it writes anything. Each load gets a cancellation token and a generation number, and starting a load cancels the one before. The *generation* and not the event id is what counts: switching away from an event and back must still discard the first response even though both carry the same id. A second idea sits beside it: a *load* belongs to the screen, while a scoring *run* belongs to its event, so [ScoringRuns](#scoringruns) outlives any one board. `[Rubric §18, UI Architecture]` is served by splitting a large page into a container, two presentational children, an extracted filter object, an extracted run record, and an extracted polling session. `[Rubric §14, Testability]` shows in `internal TimeSpan PollInterval` (eight seconds by default), documented as internal so bUnit tests can shrink the cadence and exercise the loop quickly. `[Rubric §27, i18n]` applies throughout: the page's own labels and messages resolve through the injected `IStringLocalizer<SessionSelectionDashboard>` against the co-located `SessionSelectionDashboard.resx` and its `.es.resx` translation (ADR-027). `[Rubric §11, Security]` applies with the usual caveat that the page-permission attribute is a UX gate; the API controller behind the service requires the same permission independently.
- **Walkthrough**
  - **Tokens and disposal.** The component implements `IDisposable` and owns two cancellation sources. Loads use the token that `_load.Begin()` hands out, so a newer load cancels an older one. The scoring start and the polling session use `LifetimeToken`, which returns `_cts.LifetimeToken()` and never reads `.Token` directly: reading `Token` from a disposed source throws `ObjectDisposedException`, whereas `Dispose` cancels before it disposes, so work resuming after navigation gets a cancelled token and exits through its `OperationCanceledException` path. The Common architecture rule `ComponentsReadTheirTokenThroughLifetimeToken` enforces the habit (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Ui/ArchitectureRules.LifetimeTokens.cs`). `Dispose` disposes the guard and cancels and disposes the source exactly once through the `_disposed` flag.
  - **`OnInitializedAsync`** is a non-`async` method returning a `Task`: it builds the three breadcrumbs and returns `LoadEventsAsync()`.
  - **`BeginLoad`** is the one way to start a load. It calls `_load.Begin()`, stores the new generation in `_loadGeneration`, and returns the token and the generation.
  - **`LoadEventsAsync`** turns the spinner on, clears any prior error and loads the events. A superseded answer is dropped, and a failed lookup sets the `Error.LoadEventsFailed` message and returns. On success it records `_eventsLoaded = true` and defaults the picker through [CurrentEventSelector](group-17-conference-domain.md#currenteventselector)`.SelectCurrentOrNext` (live now, else next upcoming, else most recently ended), passing "now" from the injected `TimeProvider`; then it loads the board when an event was found. `OperationCanceledException` is swallowed as disposal. Its `finally` clears `IsLoading` only when no newer load has begun, because the dashboard load that follows clears its own.
  - **`RetryLoadAsync`** re-runs `LoadEventsAsync` when the event lookup is what failed, and only `LoadDashboardAsync` once `_eventsLoaded` is set, so a dashboard failure does not refetch the event list.
  - **`OnEventSelectedAsync`** stores the selection and loads the board. When the selection is cleared it still calls `BeginLoad`, so a late response cannot bring back the board just cleared, then drops the board and the spinner.
  - **`LoadDashboardAsync`** is the guard pattern in full. It begins a load, keeps the requested id, turns the spinner on and fetches with the load's token. It returns early if superseded, because a superseded *failure* must not paint an error over a board that loaded fine. On success it stores the board, calls `_filters.Reset()` and `_filters.ComputeOptions(...)`, rebuilds the score lookup, and, when [ScoringRuns](#scoringruns) holds a queued run of this event, follows it. On failure it clears the board and sets `Error.LoadDashboardFailed`. Even the `finally` is guarded, so a stale response cannot switch off the spinner a newer load just turned on.
  - **`LocalityTierLabel`** renders a tier in the locality table: tier names are data shown as stored, except the handler's `"Unknown"` sentinel, which gets the localized `Chip.Unknown` label the speaker table uses. **`RebuildAiScoreLookup`** projects the score rows into a `SessionId` to `OverallScore` dictionary for the speaker section.
  - **`ScoreSessionsAsync`** does nothing while the page loads, without a board, or when `_runs.TryBegin` refuses because a run of the event is going. Otherwise it awaits `StartRunAsync(run)` and shows the answer only if the page is alive and the run's own event is on screen. The picker stays enabled while the start request is in flight, so the answer is judged against the run, never against whatever is selected when it arrives.
  - **`StartRunAsync`** calls the service with `LifetimeToken` and marks the run accepted only for a success with `SessionsScored == -1`. However else the request ends, an exception included, its `finally` ends the run and the event is free again.
  - **`ShowStartAnswerAsync`** has three branches. A failure toasts an error; the comment there lists the causes: a 404 (unknown event, or scoring switched off), another non-2xx answer, or a transport fault, and never a refused duplicate, because the endpoint only queues the pass. An accepted run toasts "started" and is followed at once, unless the board is still loading, in which case the end of that load follows it. Any other success toasts the scored and failed counts and reloads the board.
  - **`FollowRun`** counts what the run has already written (`ScorePollTracker.CountScoredSince` against the run's baseline). At zero it clears the scores the run will replace from view, with a `with` expression and a rebuilt lookup, so the table and the speaker chips empty together. Then it re-renders and launches the fire-and-forget `PollForScoresAsync(run, _loadGeneration)`. A failed start never reaches this method, so it leaves the board exactly as it was.
  - **`PollForScoresAsync`** builds a [ScorePollSession](#scorepollsession) with the service, the localizer and a [ScorePollHost](#scorepollhost) wired to `_load.IsCurrent(generation)`, `PollInterval`, `ApplyFreshDashboard`, `InvokeAsync(StateHasChanged)` and `FinishScoring`, and awaits it. Its `finally` ends the run whatever path left the loop, so the Score button always comes back, except when the session was superseded: then the run is still going and stays recorded, and the load that brings its event back starts the next session.
  - **`ApplyFreshDashboard`** swaps the board in, stores the run's count in `_scoredThisRun` for the [SessionSelectionAiScores](#sessionselectionaiscores) progress display, and recomputes the options and the lookup, without resetting the filters. **`FinishScoring`** ends the run, shows the toast and requests a re-render.
- **Why it's built this way**: AI scoring is a long, failure-prone batch that depends on an external model with variable latency, and the start endpoint answers before the work begins, so the page cannot block on it and polls instead. Delegating the loop to [ScorePollSession](#scorepollsession), the counting policy to [ScorePollTracker](#scorepolltracker) and the one-run-per-event rule to [ScoringRuns](#scoringruns) leaves this class holding lifecycle, state, and UI effects. Cancelling the token on disposal stops the loop from outliving the page, the load guard stops it from outliving its *board*, and the run record stops an organizer from paying for the same sessions twice by switching events and clicking again.
- **Where it's used**: the organizer route `/sessions/selection-dashboard`, reachable from the admin navigation registered by [ConferenceUIModule](#conferenceuimodule). Covered in the Conference UI bUnit tier (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/Selection/`) by `SessionSelectionDashboardTests`, `SessionSelectionStaleResponseTests` (late answers), `SessionSelectionScoringRunTests` (which run holds the button on another event's board), `SessionSelectionScoringRunReturnTests` (a run taken up again when its event returns) and `SessionSelectionScoringOutcomeTests` (what the page says when it stops waiting), and by a Playwright `SessionSelectionDashboardTests` in the E2E project.
- **Caveats / not-in-source**: the `-1` sentinel on `SessionsScored` is what distinguishes a deferred scoring start from a synchronous one; its meaning is documented on [ISessionSelectionUIService](#isessionselectionuiservice), and the UI service behind it produces the value when the endpoint answers HTTP 202, which carries no body. The endpoint has no other success answer, so the synchronous branch is not reached against the current server. The model used for scoring, its per-session timeout, and its failure modes are not determinable from this file.

### CategoryItemInfo

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Categories/ICategoryItemLookupService.cs` · Level 0 · record

- **What it is**: a four-field projection record carrying everything a Conference page needs to render
  one category item: `Id`, `Name`, `CategoryId`, and the parent category's `CategoryTitle`. It is the value type of the category-item lookup dictionary,
  not a wire contract and not a domain type.
- **Depends on**: no first-party types. Its two id parameters use the Conference identifier aliases
  `CategoryItemIdentifierType` and `ConferenceCategoryIdentifierType`, both `int` in this module
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`).
  BCL `string`.
- **Concept introduced, the UI lookup projection.** `[Rubric §18, UI Architecture]` (assesses whether
  the front end keeps its own display-shaped models instead of dragging server contracts through the
  render tree; this record is a UI-owned shape with two display strings and two ids).
  `[Rubric §23, Front-End Performance]` (assesses avoiding per-row round-trips: a list page holds
  category item *ids* but must render category item *names*, so the page pre-loads a dictionary of
  these records once and indexes it during render instead of issuing one request per row).
  `[Rubric §19, State Management]` (the dictionary is loaded once and memoized per scope by the lookup
  service, so the pages of one circuit or app instance share it). The same shape repeats for events and speakers, see [EventInfo](#eventinfo) and
  [SpeakerInfo](#speakerinfo).
- **Walkthrough**: a positional record with four members and no body.
  - `Id`: the dictionary key.
  - `Name`: the item's display name, for example a track or level value.
  - `CategoryId`: the owning category, which lets a page group items by category without a
    second fetch.
  - `CategoryTitle`: the parent category's title, denormalized onto the item. It is filled
    in by [CategoryItemLookupService](#categoryitemlookupservice) from a separate categories request
    and falls back to `string.Empty` when the parent title is not found
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Categories/CategoryItemLookupService.cs`).
- **Why it's built this way**: the denormalized `CategoryTitle` exists so a page can render the
  combined label without holding a second dictionary. [SessionLookups](#sessionlookups) does exactly
  that: `string.IsNullOrEmpty(item.CategoryTitle) ? item.Name : $"{item.CategoryTitle}: {item.Name}"`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionLookups.cs`),
  and [PublicSessionDetail](#publicsessiondetail) uses the same expression
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionDetail.razor.cs`).
  The empty-title fallback keeps the label sensible rather than rendering a stray colon.
- **Where it's used**: produced by [CategoryItemLookupService](#categoryitemlookupservice) behind
  [ICategoryItemLookupService](#icategoryitemlookupservice); consumed by
  [SessionLookups](#sessionlookups), which serves [SessionDetail](#sessiondetail), by
  [PublicSessionDetail](#publicsessiondetail), and, gathered with the question-text dictionary, by
  [SpeakerDetailLookups](#speakerdetaillookups), whose item dictionary
  [SpeakerCategoryItemsPanel](#speakercategoryitemspanel) renders.

### ChildEntityDeletePath

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Common/ChildEntityServices.cs` · Level 0 · class

- **What it is**: an `internal static` helper with a single generic method that builds the
  `"{childId}?{parent}={parentId}"` suffix the join endpoints' DELETE takes. It is a very small type, and it decides whether a removal works
  at all.
- **Depends on**: no first-party types. BCL `Convert`, `CultureInfo.InvariantCulture`, `Uri.EscapeDataString`, `string.Concat`.
- **Concept introduced, the parent-scoped child delete.** `[Rubric §9, API & Contract Design]`
  (assesses whether the client speaks the URL shape the server actually implements). The join
  controllers remove a row by loading the OWNING aggregate and asking it to drop the child, so the
  parent id is not decoration: the remarks on the file's first service record that the endpoint binds
  it as a required query value, so a DELETE sent without it is refused with 400 before any handler
  runs, while the UI reports a generic failure. The type's own summary
  states the consequence. `[Rubric §15, Best Practices & Code Quality]`:
  the whole difference between a removal that works and one the API refuses lives in this one place
  instead of being concatenated at three call sites. `[Rubric §26, Front-End Security]` in its smallest
  form: the parent id is percent-encoded before it reaches the query string.
- **Walkthrough**: one method, `For<TChildId, TParentId>(TChildId childId, string parentName, TParentId parentId)`, constrained `where TChildId : notnull` and `where TParentId : notnull`. The body is a single `string.Concat` that formats the child id with
  `Convert.ToString(..., CultureInfo.InvariantCulture)` (invariant so the URL never depends on the
  user's culture, which for an `int` could only change the negative sign), appends `"?"`, the caller's parameter name and `"="`, then the
  parent id through the same invariant conversion wrapped in `Uri.EscapeDataString`. Both conversions
  fall back to `string.Empty` on a null result. The generic parameters matter because Conference ids
  are not one type: `SpeakerIdentifierType` is a `System.Guid`, while `SessionIdentifierType` and the
  three join-row aliases are `int` (`MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`).
- **Why it's built this way**: the shared
  [ChildEntityServiceBase](group-15-common-ui-framework.md#childentityservicebase) appends whatever
  string it is given straight onto the endpoint, `var url = $"{endpoint}/{id}"`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/ChildEntityServiceBase.cs`), so the
  query has to be baked into the "id" argument. Keeping that formatting in one internal helper rather
  than in the framework base keeps the base generic while making the Conference-specific convention
  explicit.
- **Where it's used**: all three join services in the same file, each supplying its own parent
  parameter name to `DeleteByIdAsync`. They are the whole join-entity family: each derives from
  [ChildEntityServiceBase](group-15-common-ui-framework.md#childentityservicebase), supplies its
  resource root and two typed wrappers, and is registered explicitly in `AddConferenceUI`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`), because a
  join service is not an `IEntityService<,>` implementation and the assembly scan does not see it.

  | Service | Contract | Endpoint | Parent parameter |
  |---------|----------|----------|------------------|
  | [SessionSpeakerService](#sessionspeakerservice) | [ISessionSpeakerUIService](#isessionspeakeruiservice) | `"sessionspeakers"` | `"sessionId"` |
  | [SessionCategoryItemService](#sessioncategoryitemservice) | [ISessionCategoryItemUIService](#isessioncategoryitemuiservice) | `"sessioncategoryitems"` | `"sessionId"` |
  | [SpeakerCategoryItemService](#speakercategoryitemservice) | [ISpeakerCategoryItemUIService](#ispeakercategoryitemuiservice) | `"speakercategoryitems"` | `"speakerId"` |

### ICategoryItemLookupService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Categories/ICategoryItemLookupService.cs` · Level 3 · interface

- **What it is**: the contract for the category-item lookup: fetch everything once, hand back a
  dictionary wrapped in a [Result](group-01-result-error-handling.md#result), and let a write drop the
  memoized copy.
- **Depends on**: [CategoryItemInfo](#categoryiteminfo) (the dictionary value), the
  `CategoryItemIdentifierType` alias, and `Result<T>` from `MMCA.Common.Shared.Abstractions`. BCL `Task`, `IReadOnlyDictionary`, `CancellationToken`.
- **Concept introduced, the bulk-then-index lookup contract.** `[Rubric §23, Front-End Performance]`
  (assesses how many round-trips a render costs; one call plus O(1) dictionary reads replaces one
  request per referenced id) and `[Rubric §1, SOLID]` (a two-member interface is a small dependency
  for a page to take, and it is what the UI tests substitute). Returning `IReadOnlyDictionary<,>`
  rather than a list is the point of the contract: the caller is told, by the type, that this is a
  key-indexed cache to read from, not a collection to search. The `Result<T>` envelope is the second
  half: a failed fetch is a value the page branches on, not an exception, which is the workspace-wide
  Result pattern taught in [00-primer.md](00-primer.md). `[Rubric §19, State Management]`: the
  contract itself names the cache's invalidation point, so the services that change what the lookup
  holds can drop it without knowing how it is stored.
- **Walkthrough**: two members.
  - `GetAllAsync(CancellationToken cancellationToken = default)` returning
    `Task<Result<IReadOnlyDictionary<CategoryItemIdentifierType, CategoryItemInfo>>>`. The cancellation token is optional and defaulted, so page
    code can pass its own component-scoped token.
  - `Invalidate()`: the doc comment states that it
    drops the memoized lookup so the next `GetAllAsync` refetches, and that the write services call it
    after a successful category or category-item create, update or delete, and after a Sessionize
    refresh.
- **Why it's built this way**: pages depend on this interface, never on the HTTP class, so the
  requests the implementation actually makes (one categories read, then the items paged to their
  total) and the per-scope memo in front of them stay an implementation detail. Putting `Invalidate` on the interface rather than on the
  concrete class lets the write services take the same abstraction the pages do.
- **Where it's used**: implemented by [CategoryItemLookupService](#categoryitemlookupservice),
  registered scoped in `AddConferenceUI`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`) under the
  "cross-module lookup services" comment. Read side: injected into [SessionDetail](#sessiondetail),
  which passes it to the [SessionLookups](#sessionlookups) it constructs, into
  [PublicSessionDetail](#publicsessiondetail), and into
  [SpeakerDetailLookupService](#speakerdetaillookupservice). Invalidation side:
  [CategoryItemService](#categoryitemservice),
  [ConferenceCategoryService](#conferencecategoryservice), and [EventService](#eventservice) after a
  successful Sessionize import.

### ISessionCategoryItemUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Common/IChildEntityUIService.cs` · Level 3 · interface

- **What it is**: the join contract for tagging a session with a category item and untagging it.
- **Depends on**: [SessionCategoryItemDTO](group-17-conference-domain.md#sessioncategoryitemdto), the
  `SessionIdentifierType`, `CategoryItemIdentifierType`, and `SessionCategoryItemIdentifierType`
  aliases, and `Result` / `Result<T>`.
- **Concept**: the add/remove-only join contract taught at
  [ISessionSpeakerUIService](#isessionspeakeruiservice), including the parent-scoped delete. `[Rubric §9, API & Contract Design]`.
- **Walkthrough**: `AddAsync(sessionId, categoryItemId, ct)` returning
  `Task<Result<SessionCategoryItemDTO>>` and `DeleteAsync(sessionId, id, ct)` returning
  `Task<Result>`.
- **Where it's used**: implemented by [SessionCategoryItemService](#sessioncategoryitemservice)
  (`ChildEntityServices.cs`), registered in `AddConferenceUI`, injected into
  [SessionDetail](#sessiondetail), which pairs it with
  [ICategoryItemLookupService](#icategoryitemlookupservice), reached through
  [SessionLookups](#sessionlookups), to offer the untagged items as choices.

### ISessionSpeakerUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Common/IChildEntityUIService.cs` · Level 3 · interface

- **What it is**: the join contract for adding a speaker to a session and removing one.
- **Depends on**: [SessionSpeakerDTO](group-17-conference-domain.md#sessionspeakerdto), the
  `SessionIdentifierType`, `SpeakerIdentifierType`, and `SessionSpeakerIdentifierType` aliases, and
  `Result` / `Result<T>`.
- **Concept**: the add/remove-only join contract shared by the three interfaces in
  `IChildEntityUIService.cs` (this one,
  [ISessionCategoryItemUIService](#isessioncategoryitemuiservice) and
  [ISpeakerCategoryItemUIService](#ispeakercategoryitemuiservice)): an `AddAsync` that returns the
  created DTO and a `DeleteAsync` that takes the owning aggregate's id as well as the join row's own,
  because the API removes a row by loading that aggregate and asking it to drop the child, and refuses a
  call without it with 400. `[Rubric §18, UI Architecture]`. The two
  ids in this `AddAsync` are of different CLR types, an `int` session and a `Guid` speaker, so the
  compiler rejects swapped arguments; the speaker-tag contract has the same property, while the
  session-tag contract takes two `int` ids and does not.
- **Walkthrough**: `AddAsync(sessionId, speakerId, ct)` returning `Task<Result<SessionSpeakerDTO>>` and `DeleteAsync(sessionId, id, ct)` returning `Task<Result>`.
- **Where it's used**: implemented by [SessionSpeakerService](#sessionspeakerservice)
  (`ChildEntityServices.cs`), registered in `AddConferenceUI`, injected into
  [SessionDetail](#sessiondetail).

### ISpeakerCategoryItemUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Common/IChildEntityUIService.cs` · Level 3 · interface

- **What it is**: the join contract for tagging a speaker with a category item, which is how speaker
  attributes such as locality are modeled, and untagging one.
- **Depends on**: [SpeakerCategoryItemDTO](group-17-conference-domain.md#speakercategoryitemdto), the
  `SpeakerIdentifierType`, `CategoryItemIdentifierType`, and `SpeakerCategoryItemIdentifierType`
  aliases, and `Result` / `Result<T>`.
- **Concept**: see [ISessionSpeakerUIService](#isessionspeakeruiservice). `[Rubric §9, API & Contract
  Design]`. Its delete is the one that carries a `Guid` parent id into the query string, which
  [ChildEntityDeletePath](#childentitydeletepath) covers by being generic over both id types.
- **Walkthrough**: `AddAsync(speakerId, categoryItemId, ct)` returning
  `Task<Result<SpeakerCategoryItemDTO>>` and `DeleteAsync(speakerId, id, ct)` returning
  `Task<Result>`.
- **Where it's used**: implemented by [SpeakerCategoryItemService](#speakercategoryitemservice)
  (`ChildEntityServices.cs`), registered in `AddConferenceUI`, injected into
  [SpeakerCategoryItemsPanel](#speakercategoryitemspanel)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerCategoryItemsPanel.razor.cs`),
  the component [SpeakerDetail](#speakerdetail) hosts.

### ICategoryItemUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Categories/ICategoryItemUIService.cs` · Level 4 · interface

- **What it is**: the UI-service contract for the `categoryitems` REST resource, an empty marker over
  [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  bound to [CategoryItemDTO](group-17-conference-domain.md#categoryitemdto) and
  `CategoryItemIdentifierType`.
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  and [CategoryItemDTO](group-17-conference-domain.md#categoryitemdto).
- **Concept**: identical shape to [IActivityUIService](#iactivityuiservice); see it for the
  marker-interface and assembly-scan rationale. `[Rubric §18, UI Architecture]`.
- **Walkthrough**: no members. The doc comment repeats the "uses
  generic CRUD" formula.
- **Where it's used**: implemented by [CategoryItemService](#categoryitemservice); injected into
  [ConferenceCategoryItemsPanel](#conferencecategoryitemspanel), the editor for the items belonging to a
  category (`Pages/Categories/ConferenceCategoryItemsPanel.razor.cs`). It is the one CRUD
  marker in this family with a single consumer: category items are only ever managed from inside their
  parent category, never as a top-level list. Read-side enrichment of category items goes through the
  separate [ICategoryItemLookupService](#icategoryitemlookupservice) instead.

### IConferenceCategoryUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Categories/IConferenceCategoryUIService.cs` · Level 4 · interface

- **What it is**: the UI-service contract for the `conferencecategories` REST resource, an empty marker
  over [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  bound to [ConferenceCategoryDTO](group-17-conference-domain.md#conferencecategorydto) and
  `ConferenceCategoryIdentifierType`.
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  and [ConferenceCategoryDTO](group-17-conference-domain.md#conferencecategorydto).
- **Concept**: identical shape to [IActivityUIService](#iactivityuiservice). `[Rubric §18, UI
  Architecture]` and `[Rubric §15, Best Practices & Code Quality]` (a new aggregate resource costs one empty interface
  plus one thin class).
- **Walkthrough**: no members.
- **Where it's used**: implemented by [ConferenceCategoryService](#conferencecategoryservice); injected
  into [ConferenceCategoryList](#conferencecategorylist),
  [ConferenceCategoryDetail](#conferencecategorydetail),
  [ConferenceCategoryCreate](#conferencecategorycreate) and
  [ConferenceCategoryItemsPanel](#conferencecategoryitemspanel), all under `Pages/Categories/`. Pages
  that only need a category's title do not use it: each [CategoryItemInfo](#categoryiteminfo) from the
  item lookup already carries the title.

### CategoryItemLookupService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Categories/CategoryItemLookupService.cs` · Level 6 · class (sealed)

- **What it is**: the implementation behind [ICategoryItemLookupService](#icategoryitemlookupservice).
  It reads the categories in one API call and the items in as many paged calls as the item total
  needs, joins them in memory into a dictionary of [CategoryItemInfo](#categoryiteminfo), and keeps
  that dictionary per scope for five minutes. It is also an
  [IIdentityTransitionParticipant](group-15-common-ui-framework.md#iidentitytransitionparticipant),
  so a sign-in, a sign-out or a session ended on the server drops that dictionary.
- **Depends on**: [CategoryItemInfo](#categoryiteminfo) (what it emits),
  [CategoryItemDTO](group-17-conference-domain.md#categoryitemdto) and
  [ConferenceCategoryDTO](group-17-conference-domain.md#conferencecategorydto) (the wire shapes it
  reads), [CollectionResult<T>](group-01-result-error-handling.md#collectionresultt) and
  [PagedCollectionResult<T>](group-01-result-error-handling.md#pagedcollectionresultt) (the two
  envelopes those endpoints return),
  [HttpResultExecutor](group-15-common-ui-framework.md#httpresultexecutor) and
  [ProblemDetailsResultReader](group-08-auth.md#problemdetailsresultreader) (the two halves of the
  railway conversion), [PagedReadAll](group-15-common-ui-framework.md#pagedreadall) (the page-until-total
  loop and the lookup URL format),
  [IdempotentReadRetry](group-15-common-ui-framework.md#idempotentreadretry) (the transient-failure
  retry on each GET), [ScopedMemo<T>](group-15-common-ui-framework.md#scopedmemot) (the per-scope
  cache), [IIdentityTransitionParticipant](group-15-common-ui-framework.md#iidentitytransitionparticipant)
  and [IdentityTransition](group-15-common-ui-framework.md#identitytransition) (the sign-in and
  sign-out hook it implements), and BCL `IHttpClientFactory` and `TimeProvider`. Note what it does **not** take: no token storage, and no
  [AuthenticatedServiceBase](group-15-common-ui-framework.md#authenticatedservicebase) base class, so
  it never reads a token itself. The named `"APIClient"` pipeline still runs
  [AuthDelegatingHandler](group-15-common-ui-framework.md#authdelegatinghandler), which attaches the
  stored bearer when there is one (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`),
  so the read is made under whichever account the scope is signed in as, or anonymously for a
  visitor. That is why the memo has to drop on an identity transition.
- **Concept introduced, the client-side join.** `[Rubric §23, Front-End Performance]` assesses whether
  the front end minimizes round trips for a render, and `[Rubric §8, Data Architecture]` assesses where
  denormalization happens. The category-item endpoint returns a `CategoryId` but not the category's
  title, and the UI wants the pair. Rather than asking the server for a nested projection or fetching
  the parent per item, the client pulls both collections in full and does the join itself, producing
  the denormalized [CategoryItemInfo](#categoryiteminfo). The cost is one round trip for the categories
  plus one per 500 items (`PagedReadAll.PageSize`, `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/PagedReadAll.cs`), independent of
  how many rows the page renders. The second concept here is the **two-part railway
  conversion** that every lookup in this family uses:
  [ProblemDetailsResultReader](group-08-auth.md#problemdetailsresultreader) converts a *response* into a
  [Result](group-01-result-error-handling.md#result) with the server's original
  [ErrorType](group-01-result-error-handling.md#errortype) intact, while
  [HttpResultExecutor](group-15-common-ui-framework.md#httpresultexecutor) converts the *absence* of a
  response (refused connection, DNS failure, dropped socket, client timeout) into a failure, and
  deliberately lets caller cancellation propagate as an exception rather than reporting a disposed page
  as an error
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/HttpResultExecutor.cs`). Both halves
  are what let this method be honestly typed as returning a `Result`.
- **Concept introduced, the per-scope lookup memo.** `[Rubric §19, State Management]` (assesses where
  client state lives and how it goes stale) and `[Rubric §23, Front-End Performance]`. The class
  remarks state the design: the whole lookup is memoized PER
  SCOPE for `CacheTtl` through the framework's [ScopedMemo<T>](group-15-common-ui-framework.md#scopedmemot),
  as [EventLookupService](#eventlookupservice) and [SpeakerLookupService](#speakerlookupservice) are,
  because the session and speaker pages all read it and a user moving between them should pay for one
  fetch per time-to-live instead of one per page. The memo caches the *task*, so concurrent
  callers share one in-flight fetch, and only a successful `Result` is kept; a failure expires at once
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/ScopedMemo.cs`). The fetch is
  started without a caller token and each caller awaits it under its own, so a page disposing
  mid-load abandons only its own await. Staleness is handled by explicit
  invalidation from this scope's own writes, from a Sessionize refresh and from every identity
  transition, not by the TTL alone. The identity case is about audience, not freshness: the source
  comment records that a privileged reader's projection is wider than the public one, so the next
  account must never be answered from the previous account's copy.
- **Walkthrough**
  - `CacheTtl` is `TimeSpan.FromMinutes(5)`.
  - `_memo` is a `ScopedMemo<IReadOnlyDictionary<CategoryItemIdentifierType, CategoryItemInfo>>` built
    from `() => FetchAsync(httpClientFactory)`, the TTL and the injected `TimeProvider`.
  - `Invalidate()` forwards to `_memo.Invalidate()`.
  - `OnIdentityTransitionAsync(transition, ct)` ignores both arguments, calls `_memo.Invalidate()`
    and returns `Task.CompletedTask`: every transition drops the memo, and dropping it does
    not wait. Its summary notes this is safe off the renderer's thread because
    `ScopedMemo<T>.Invalidate` is lock-guarded.
  - `GetAllAsync(ct)` is not `async`: it returns `_memo.GetAsync(cancellationToken)` directly, so the caller's token governs only that caller's wait.
  - `FetchAsync` is private and static; the comment above it records that the memo calls it
    with no caller token because the fetch is shared by every page in the scope. The whole body
    is wrapped in `HttpResultExecutor.ExecuteAsync`, and every inner call passes
    `CancellationToken.None`.
    - Resolves the named `"APIClient"` `HttpClient` from the factory in a `using`, so the
      per-call handler lifetime is the factory's concern.
    - GETs `conferencecategories?includeFKs=false&includeChildren=false` through the private
      `GetAsync<T>` helper into a
      [CollectionResult<ConferenceCategoryDTO>](group-01-result-error-handling.md#collectionresultt). This one is the non-paged envelope: the GET-all endpoint answers with one list, cut at the API's maximum page size (500 by default).
    - Short-circuits on failure, re-wrapping the errors under the dictionary's type parameter, so a failed first call is never silently treated as "no categories".
    - `BuildCategoryTitles` folds the categories into a `Dictionary<ConferenceCategoryIdentifierType,
      string>`, null-guarding the collection.
    - Reads every item through `PagedReadAll.ReadAllAsync`, handing it a per-page fetch
      that GETs `PagedReadAll.LookupPageUrl("categoryitems", pageNumber)` into a
      [PagedCollectionResult<CategoryItemDTO>](group-01-result-error-handling.md#pagedcollectionresultt). That URL is the `/paged` endpoint in `Id` ascending order, 500 rows a page, with
      foreign keys and children excluded. The source comment states why: the GET-all endpoint ignores `pageSize` and returns at most the API's maximum page
      size (the paging metadata still reports the full count), so only paging to the reported total is complete. `ReadAllAsync` stops on an empty page or
      once the accumulated count reaches `TotalItemCount`, and returns the first failing page's errors
      unchanged.
    - `Map` projects the accumulated `List<CategoryItemDTO>` through `BuildLookup`, which
      loops the items, resolves each parent title with `TryGetValue` falling back to `string.Empty`,
      and stores one [CategoryItemInfo](#categoryiteminfo) per id.
  - The private `GetAsync<T>` is the shared read step for both calls: one
    `IdempotentReadRetry.GetAsync`, which re-sends the GET on a transient failure through the
    same retry policy [AuthenticatedServiceBase](group-15-common-ui-framework.md#authenticatedservicebase)
    applies (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/IdempotentReadRetry.cs`),
    then one `ProblemDetailsResultReader.ReadAsync<T>`.
- **Why it's built this way**: `includeFKs=false&includeChildren=false` keeps both payloads flat and
  small, which is the whole point of a lookup fetch, no navigation graphs, only the display fields. The
  stable `Id` sort means consecutive pages neither skip nor repeat a row, as long as no item is deleted
  between two page reads. The
  retry exists because this service has no base class: without `IdempotentReadRetry` a plain-client
  lookup would get a single attempt, and a GET is safe to re-send. The `TryGetValue` fallback
  means a missing or newly added category degrades to an unprefixed label instead of throwing
  mid-render. The fetch ignores every caller token because the result is shared: one page's
  cancellation must not fail the read the other pages in the scope are waiting on. The service is
  registered Scoped, the lifetime the memo requires, because a Singleton holder would share one
  user's lookup with every other user. The memo's state sits behind a short
  lock, which is what makes `OnIdentityTransitionAsync`
  safe when the transition arrives off the renderer's thread, as a session ended on the server does on
  MAUI. A fetch already in flight when the memo is dropped completes
  unobserved and, through a generation check, never stamps the entry that replaced it.
- **Where it's used**: registered scoped in `AddConferenceUI` through the private
  `AddMemoizedLookup` helper, which registers the concrete class once and resolves both
  [ICategoryItemLookupService](#icategoryitemlookupservice) and
  [IIdentityTransitionParticipant](group-15-common-ui-framework.md#iidentitytransitionparticipant) to
  that one scoped instance; injected into [SessionDetail](#sessiondetail), which passes it on as a
  constructor argument of [SessionLookups](#sessionlookups), and into
  [PublicSessionDetail](#publicsessiondetail), and composed by
  [SpeakerDetailLookupService](#speakerdetaillookupservice) as the first of its two side-by-side loads
  (the other is the questions). Its memo is dropped by [CategoryItemService](#categoryitemservice) and
  [ConferenceCategoryService](#conferencecategoryservice) after a successful write, by
  [EventService](#eventservice) after a successful Sessionize import, and on every identity
  transition through the participant registration above. Its item page-1 URL and its categories URL
  are both among the lookup paths
  [SelfHttpOutputCacheWarmupTask](group-20-conference-api-grpc.md#selfhttpoutputcachewarmuptask)
  replays to warm the server's output cache, which is why the URL format is treated as a byte-for-byte
  contract (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/SelfHttpOutputCacheWarmupTask.cs`).
- **Caveats / not-in-source**: the item read is bounded by `PagedReadAll`'s runaway guard of 40 pages
  of 500 rows, so beyond 20,000 category items the lookup fails with a named truncation error
  (`PagedReadAll.Truncated`) rather than returning a partial dictionary. The categories call is not
  paged, so categories past the API's maximum page size (500 by default) would be cut without an
  error, and their items would get an empty title. Invalidation reaches only the scope that made the write: another
  user's scope keeps its copy until its own five-minute TTL expires, so an organizer's category edit
  can take up to that long to appear for everyone else.

### CategoryItemService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Categories/CategoryItemService.cs` · Level 6 · class (sealed)

- **What it is**: the concrete HTTP service for the `categoryitems` resource, built on the same base as
  [`ActivityService`](#activityservice) and bound to
  [`CategoryItemDTO`](group-17-conference-domain.md#categoryitemdto) and `CategoryItemIdentifierType`,
  with one addition: every successful write drops the scope's category-item lookup. It implements [`ICategoryItemUIService`](#icategoryitemuiservice).
- **Depends on**:
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype),
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice),
  [`CategoryItemDTO`](group-17-conference-domain.md#categoryitemdto),
  [`ICategoryItemLookupService`](#icategoryitemlookupservice) (the memo it invalidates), [`Result`](group-01-result-error-handling.md#result); BCL
  `IHttpClientFactory`.
- **Concept introduced, the write that invalidates its read cache.** `[Rubric §19, State Management]`
  (assesses whether cached client state is kept coherent with the writes the same client makes). The
  remarks give the reason: a successful create, update or delete drops
  this scope's memoized lookup, so the session and speaker pages show the item just added, renamed or
  removed without waiting out the memo's time-to-live. The CRUD plumbing itself is the thin-leaf shape
  taught at [`ActivityService`](#activityservice). `[Rubric §15, Best Practices & Code Quality]`: the
  invalidation lives in one private helper rather than at every page that writes a category item.
- **Walkthrough**
  - The base call passes `"categoryitems"` alongside the factory and token storage, and the same
    declaration implements [`ICategoryItemUIService`](#icategoryitemuiservice).
  - `AddAsync`, `UpdateAsync` and `DeleteAsync` override the base members. Each awaits the base call and hands its result to `InvalidateOnSuccess`, so the return
    value is unchanged.
  - `InvalidateOnSuccess<TResult>`, constrained `where TResult : Result`, calls
    `categoryItemLookup.Invalidate()` only when `result.IsSuccess` and returns the result
    as is. A failed write leaves the memo alone, since nothing on the server changed.
- **Where it's used**: picked up by the same assembly scan as its siblings
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`) and
  resolved through [`ICategoryItemUIService`](#icategoryitemuiservice) in
  [`ConferenceCategoryItemsPanel`](#conferencecategoryitemspanel), the category detail page's items
  editor (`Pages/Categories/ConferenceCategoryItemsPanel.razor.cs`).
- **Caveats / not-in-source**: the invalidation reaches only the current scope's
  [`CategoryItemLookupService`](#categoryitemlookupservice); other users' scopes keep their copy until
  its own time-to-live expires.

### ConferenceCategoryService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Categories/ConferenceCategoryService.cs` · Level 6 · class (sealed)

- **What it is**: the concrete HTTP service for the `conferencecategories` resource, structurally
  identical to [`CategoryItemService`](#categoryitemservice) but bound to
  [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto) and
  `ConferenceCategoryIdentifierType`. It implements
  [`IConferenceCategoryUIService`](#iconferencecategoryuiservice).
- **Depends on**:
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype),
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice),
  [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto),
  [`ICategoryItemLookupService`](#icategoryitemlookupservice),
  [`Result`](group-01-result-error-handling.md#result).
- **Concept**: the write-that-invalidates pattern taught at
  [`CategoryItemService`](#categoryitemservice). `[Rubric §19, State Management]`. The reason a
  *category* write drops the *category-item* lookup is in the remarks: that lookup carries each item's category title, and a deleted
  category takes its items with it.
- **Walkthrough**: the base call passes `"conferencecategories"` alongside the factory and token
  storage. `AddAsync`, `UpdateAsync` and `DeleteAsync` override
  the base members and route each result through
  `InvalidateOnSuccess`, which calls `categoryItemLookup.Invalidate()` on success only.
- **Where it's used**: picked up by the same assembly scan as its siblings
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`) and
  resolved through [`IConferenceCategoryUIService`](#iconferencecategoryuiservice) in
  [`ConferenceCategoryList`](#conferencecategorylist)
  (`Pages/Categories/ConferenceCategoryList.razor.cs`),
  [`ConferenceCategoryDetail`](#conferencecategorydetail)
  (`Pages/Categories/ConferenceCategoryDetail.razor.cs`),
  [`ConferenceCategoryCreate`](#conferencecategorycreate)
  (`Pages/Categories/ConferenceCategoryCreate.razor.cs`), and
  [`ConferenceCategoryItemsPanel`](#conferencecategoryitemspanel)
  (`Pages/Categories/ConferenceCategoryItemsPanel.razor.cs`).

### SessionCategoryItemService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Common/ChildEntityServices.cs` · Level 6 · class (sealed)

- **What it is**: the HTTP service for the **SessionCategoryItem join entity**: add (POST) or remove
  (DELETE) a category-item tag on a session. It implements
  [`ISessionCategoryItemUIService`](#isessioncategoryitemuiservice).
- **Depends on**: [`ChildEntityServiceBase`](group-15-common-ui-framework.md#childentityservicebase);
  [`ChildEntityDeletePath`](#childentitydeletepath);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`SessionCategoryItemDTO`](group-17-conference-domain.md#sessioncategoryitemdto);
  [`Result`](group-01-result-error-handling.md#result); the `SessionIdentifierType` /
  `CategoryItemIdentifierType` / `SessionCategoryItemIdentifierType` aliases.
- **Concept**: cross-reference the join-entity mechanics and the parent-id rule taught at
  [`SessionSpeakerService`](#sessionspeakerservice). `[Rubric §18, UI Architecture]`.
- **Walkthrough**
  - The base call supplies the `"sessioncategoryitems"` endpoint. Both
    methods return the base helper's `Task` directly, not `async`.
  - `AddAsync(sessionId, categoryItemId, ct)`:
    `PostAsync<SessionCategoryItemDTO>(new { SessionId, CategoryItemId })`, returning the created
    [`SessionCategoryItemDTO`](group-17-conference-domain.md#sessioncategoryitemdto) in a `Result<T>`.
  - `DeleteAsync(sessionId, id, ct)`: `DeleteByIdAsync` over
    `ChildEntityDeletePath.For(id, "sessionId", sessionId)`, so the owning session id rides along in the
    query string.
- **Why it's built this way**: modeling each many-to-many link as its own tiny service over a shared
  child base keeps the add/remove surface uniform and each payload strongly typed, without the CRUD
  surface a join row does not need.
- **Where it's used**: registered explicitly at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`, and injected
  into [`SessionDetail`](#sessiondetail)'s "categories on this session" editor
  (`Pages/Sessions/SessionDetail.razor.cs`).

### SessionSpeakerService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Common/ChildEntityServices.cs` · Level 6 · class (sealed)

- **What it is**: the HTTP service for the **SessionSpeaker join entity**: add (POST) or remove (DELETE)
  a speaker on a session. It is the structural twin of
  [`SessionCategoryItemService`](#sessioncategoryitemservice) and
  [`SpeakerCategoryItemService`](#speakercategoryitemservice), differing only in endpoint, payload keys,
  DTO and parent parameter name. It implements [`ISessionSpeakerUIService`](#isessionspeakeruiservice).
- **Depends on**: [`ChildEntityServiceBase`](group-15-common-ui-framework.md#childentityservicebase);
  [`ChildEntityDeletePath`](#childentitydeletepath);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`SessionSpeakerDTO`](group-17-conference-domain.md#sessionspeakerdto);
  [`Result`](group-01-result-error-handling.md#result); the `SessionIdentifierType` /
  `SpeakerIdentifierType` / `SessionSpeakerIdentifierType` aliases.
- **Concept**: the join-entity mechanics and the parent-id rule, stated in this class's remarks: a join row is added with a POST and removed with a DELETE that
  carries the owning aggregate's id as a required query value, built by
  [`ChildEntityDeletePath`](#childentitydeletepath), because the join
  controllers remove a row by loading the parent aggregate and asking it to drop the child; a DELETE
  sent without it is refused with 400. `[Rubric §18, UI Architecture]`. The base sends the POST with an
  `Idempotency-Key` held across its automatic retries, so a retry of an add that already landed is
  replayed and not refused as a duplicate row.
- **Walkthrough**
  - The base call supplies the `"sessionspeakers"` endpoint. Both methods
    return the base helper's `Task` directly, not `async`.
  - `AddAsync(sessionId, speakerId, ct)`:
    `PostAsync<SessionSpeakerDTO>(new { SessionId, SpeakerId })`.
  - `DeleteAsync(sessionId, id, ct)`: `DeleteByIdAsync` over
    `ChildEntityDeletePath.For(id, "sessionId", sessionId)`.
- **Why it's built this way**: same rationale as the other join services, a tiny per-link service over
  the shared child base keeps the add/remove surface uniform and strongly typed.
- **Where it's used**: registered explicitly at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`, and injected
  into [`SessionDetail`](#sessiondetail)'s "speakers on this session" editor
  (`Pages/Sessions/SessionDetail.razor.cs`). The rows it creates are also what the server joins on when
  [`SpeakerDashboardService`](#speakerdashboardservice) filters sessions by the virtual `SpeakerId` key.

### SpeakerCategoryItemService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Common/ChildEntityServices.cs` · Level 6 · class (sealed)

- **What it is**: the HTTP service for the **SpeakerCategoryItem join entity**: add (POST) or remove
  (DELETE) a category-item tag on a speaker, which is the mechanism behind speaker categorization such
  as locality. It is the third structurally identical join service in
  the file and implements [`ISpeakerCategoryItemUIService`](#ispeakercategoryitemuiservice).
- **Depends on**: [`ChildEntityServiceBase`](group-15-common-ui-framework.md#childentityservicebase);
  [`ChildEntityDeletePath`](#childentitydeletepath);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`SpeakerCategoryItemDTO`](group-17-conference-domain.md#speakercategoryitemdto);
  [`Result`](group-01-result-error-handling.md#result); the `SpeakerIdentifierType` /
  `CategoryItemIdentifierType` / `SpeakerCategoryItemIdentifierType` aliases.
- **Concept**: cross-reference the join-entity mechanics and the parent-id rule taught at
  [`SessionSpeakerService`](#sessionspeakerservice). `[Rubric §18, UI Architecture]`.
- **Walkthrough**
  - The base call supplies the `"speakercategoryitems"` endpoint. Both
    methods return the base helper's `Task` directly, not `async`.
  - `AddAsync(speakerId, categoryItemId, ct)`:
    `PostAsync<SpeakerCategoryItemDTO>(new { SpeakerId, CategoryItemId })`.
  - `DeleteAsync(speakerId, id, ct)`: `DeleteByIdAsync` over
    `ChildEntityDeletePath.For(id, "speakerId", speakerId)`.
- **Why it's built this way**: same shared-child-base rationale as the other two join services. The
  three differ only in the resource name, the two id fields in the payload, the DTO, and the parent parameter
  name in the delete path, which is exactly the amount of code the base cannot supply.
- **Where it's used**: registered explicitly at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`, and injected
  into [`SpeakerCategoryItemsPanel`](#speakercategoryitemspanel), the speaker detail page's category
  editor (`Pages/Speakers/SpeakerCategoryItemsPanel.razor.cs`).

### EventInfo

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/IEventLookupService.cs` · Level 0 · record

- **What it is**: the event-side lookup projection: identity, name, the date window, the event's time
  zone, its published flag, and an optional sponsorship packet URL.
  Beyond name enrichment it is the input to the "which event is the current one" decision that several
  pages make on load.
- **Depends on**: no first-party types. `EventIdentifierType` is `int` in this module
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`); BCL `DateOnly`, `string`, `bool`.
- **Concept**: the same UI lookup projection introduced by [CategoryItemInfo](#categoryiteminfo). What
  is new here is that the projection carries *decision* fields, not only display fields.
  `[Rubric §18, UI Architecture]` and `[Rubric §19, State Management]`: pages feed `StartDate`,
  `EndDate`, and `TimeZone` into the shared
  [CurrentEventSelector](group-17-conference-domain.md#currenteventselector) to pick the current or
  next event, so the "default event filter" rule lives in one shared selector while the record just
  supplies its inputs.
- **Walkthrough**: a positional record with seven members.
  - `Id`, `Name`: key plus display name.
  - `StartDate`, `EndDate`: `DateOnly` bounds of the event.
  - `TimeZone`: the event's time zone id, passed to the selector so "current" is evaluated
    in the event's own zone rather than the browser's.
  - `IsPublished`.
  - `SponsorshipPacketUrl`: `string?` with a default of `null`. The remarks block records why: call
    sites that need only identity and dates can leave it out, and only the public sponsor page reads
    it, to decide whether the sponsorship call to action renders at all.
- **Why it's built this way**: the optional parameter comes last with a default, so a construction site
  that does not care about sponsorship (most of the page tests) compiles without naming it.
  `[Rubric §15, Best Practices & Code Quality]` (assesses whether a shape can grow without a ripple edit).
  [EventLookupService](#eventlookupservice) is the only production code that constructs the record, and
  it fills every member.
- **Where it's used**: [PublicSponsorList](#publicsponsorlist) resolves the current or next published
  event and then reads `SponsorshipPacketUrl` off it. Pages that inject
  [IEventLookupService](#ieventlookupservice) read these records to show an event name, to fill an event
  picker or to pick the default event, including [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Common/EventFilteredListPageBase.cs`),
  which supplies the shared event filter to its derived list pages.

### SessionAssetLinkRequest

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/SessionAssets/SessionAssetRequests.cs` · Level 0 · record

- **What it is**: the request DTO for adding one link-type session asset from the UI: the session it
  belongs to, the display title, the URL, and a sort order that the API ignores.
- **Depends on**: no first-party types. `SessionIdentifierType` is `int` in this module
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`); BCL `string`, `int`.
- **Concept**: a `record class` with no positional parameters: `init`-only, `required` members for the two
  values that must be supplied (`Title`, `Url`) and defaulted members for the rest. `[Rubric §24, Forms/Validation/UX Safety]`: the `required` modifier
  makes a missing title or URL a compile error at every construction site rather than a runtime
  validation surprise, before the request even reaches
  [SessionAssetLinkRequestValidator](group-18-conference-application.md#sessionassetlinkrequestvalidator)
  on the server.
- **Walkthrough**: four members.
  - `SessionId`: the owning session, defaults to the type's default (`0`).
  - `Title`: `required string`, the display title on the public session page.
  - `Url`: `required string`, the absolute http or https URL the link points at.
  - `SortOrder`: `int`. The API ignores it: a new link always lands after the session's existing
    materials. The panel still sends its current asset count.
- **Why it's built this way**: the UI project references the module's Shared project and never its
  Application project, so the wire shape is declared here a second time, with property names that match
  the server's own [SessionAssetLinkRequest](group-18-conference-application.md#sessionassetlinkrequest).
  The caller's identity is left out on purpose: the API stamps it from the token, so a body cannot claim
  to be another speaker.
- **Where it's used**: constructed by
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/SessionAssets/SessionAssetsPanel.razor.cs`
  and passed to [ISessionAssetUIService.AddLinkAsync](#isessionassetuiservice), implemented by
  [SessionAssetService](#sessionassetservice).

### SessionAssetUpdateRequest

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/SessionAssets/SessionAssetRequests.cs` · Level 0 · record

- **What it is**: the request DTO for editing one session asset's title, sort order and (for a link)
  URL.
- **Depends on**: no first-party types. BCL `string`, `int`.
- **Concept**: the sibling of [SessionAssetLinkRequest](#sessionassetlinkrequest), but `Url` here is
  optional (`string?`) rather than required, because the same update shape covers a FILE asset too, and
  the API refuses to repoint a file's URL (`SessionAsset.Url.NotEditable`): only its title and order can
  change.
- **Walkthrough**: three members.
  - `Title`: `required string`, the new display title.
  - `SortOrder`: `int`, the new display order.
  - `Url`: `string?`, the new URL for a LINK asset, or `null` to leave it unchanged. The doc
    comment states the "leave unchanged" meaning explicitly.
- **Why it's built this way**: one request shape serves both asset kinds instead of two near-duplicate
  DTOs, at the cost of `Url` being meaningless for a FILE asset. The panel itself never sets `Url`: its
  one edit gesture is a rename, which sends the new title and echoes the asset's own `SortOrder` back so
  the material does not move.
- **Where it's used**: constructed by
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/SessionAssets/SessionAssetsPanel.razor.cs`
  and passed to [ISessionAssetUIService.UpdateAsync](#isessionassetuiservice), implemented by
  [SessionAssetService](#sessionassetservice).

### SessionSchedulePageRequest

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Public` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Public/IPublicSessionScheduleService.cs` · Level 0 · record

- **What it is**: a `sealed record` describing one page request from the public session list: the
  list's filters, the 1-based page number, the page size, the optional sort column and direction, the
  optional set of bookmarked session ids that scopes the "My Schedule" view, and the optional audience
  scope that keys the offline snapshot.
- **Depends on**: no first-party types. `SessionIdentifierType` is `int`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`). BCL `Dictionary<string, (string Operator, string Value)>`
  and `IReadOnlyCollection<T>`.
- **Concept introduced, the parameter object for a grid fetch.** `[Rubric §9, API & Contract Design]`
  (assesses whether a call's inputs are named and typed rather than a positional run of primitives:
  seven arguments collapse into one record whose members carry the intent). `[Rubric §18, UI
  Architecture]`: the record is what lets the offline-first fetch live in a service instead of in the
  page, because a page's `ServerData` delegate can hand its whole request over in one object. The
  filter dictionary's tuple value, `(string Operator, string Value)`, is the MMCA.Common filter
  convention the paged query endpoints understand.
- **Walkthrough**: a positional record with seven members and no body.
  - `Filters`: the grid filters the page already assembled.
  - `Page`, `PageSize`: the 1-based page and rows per page.
  - `SortColumn`, `SortDirection`: both `string?`, null when the grid is unsorted.
  - `MyScheduleSessionIds`: `IReadOnlyCollection<SessionIdentifierType>?`. The param doc is the load-bearing part: when the "My Schedule" view is active for an authenticated
    user this holds the bookmarked ids so the query is scoped server-side with an `Id IN (...)` filter
    and the server still pages; it is `null` for the normal browse path. `FetchPageAsync` never
    receives an empty set, because an empty schedule has no query to run and the page answers it
    itself. (After a failed bookmark read the page can hand an empty set to the snapshot read, which
    refuses any My Schedule request.)
  - `AudienceScope`: `string?`, defaulting to `null`. Its param doc fixes the
    rule: the signed-in subject id for a privileged reader, whose unfiltered projection must never be
    served to anyone else on the device, and `null` for anonymous readers and attendees, who receive
    the identical public projection and share one snapshot. It is never a per-subject key for an
    ordinary reader, because an access token that expires offline reads as anonymous and would strand
    that reader's own snapshot. The value is not computed here: the page passes the
    `SnapshotAudienceScope` of its [PublicSessionEventCatalog](#publicsessioneventcatalog), resolved
    through [PublicReadAudience](#publicreadaudience), which falls back to the fixed word `privileged`
    when a privileged reader's token carries no subject.
- **Why it's built this way**: [PublicSessionScheduleService](#publicsessionscheduleservice) turns
  `MyScheduleSessionIds` into an extra `"Id"` filter with the `IN` operator before delegating to the
  paged session query. The service does not check for an empty set, so the "never empty" rule is
  documented on the record and kept by the page. `[Rubric §12, Performance & Scalability]`: the
  alternative that service's comment rules out, pulling a 500-row page and filtering in memory, reports
  a wrong total past 500 rows. The same service hands `AudienceScope` to the
  snapshot as its user scope, so carrying it on the request
  keeps the audience decision in the page, which knows the reader, and the keying in the service.
- **Where it's used**: constructed once per fetch by [PublicSessionList](#publicsessionlist)
  (`FetchSessionsAsync`, which both the desktop grid and the mobile card list use), so the offline
  fallback judges exactly the request a live fetch would send, and consumed by
  [IPublicSessionScheduleService](#ipublicsessionscheduleservice)'s `FetchPageAsync` and
  `TryReadOfflineSnapshotAsync`.

### IEventLookupService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/IEventLookupService.cs` · Level 3 · interface

- **What it is**: the event counterpart of [ICategoryItemLookupService](#icategoryitemlookupservice):
  one call returning an event-keyed dictionary of [EventInfo](#eventinfo), plus an `Invalidate()`
  hook that drops the memo.
- **Depends on**: [EventInfo](#eventinfo), the `EventIdentifierType` alias, and `Result<T>`.
- **Concept**: identical bulk-then-index shape, see
  [ICategoryItemLookupService](#icategoryitemlookupservice). `[Rubric §23, Front-End Performance]`.
  This is the most widely injected of the three lookups (events, speakers, category items) because so
  many Conference surfaces are event-scoped. All three implementations memoize per scope through
  [ScopedMemo<T>](group-15-common-ui-framework.md#scopedmemot): the cached unit is the `Task`, not the
  result, so concurrent callers in one scope share a single in-flight fetch. For events the TTL is five
  minutes, matched to the server's "EventsCache" output-cache policy, and an explicit `Invalidate()`
  covers this scope's own writes.
- **Walkthrough**: two members.
  - `GetAllAsync(CancellationToken cancellationToken = default)` returning
    `Task<Result<IReadOnlyDictionary<EventIdentifierType, EventInfo>>>`.
  - `void Invalidate()`: drops the memoized lookup so the next
    `GetAllAsync` refetches. The doc comment names the callers: the write services after a
    successful create, update, delete, publish, unpublish or Sessionize refresh. The reason, given on
    [EventService](#eventservice), is that privileged writers bypass the server output cache, so the
    client memo would otherwise be the only staleness they could see.
- **Where it's used**: implemented by [EventLookupService](#eventlookupservice), registered scoped by
  `AddConferenceUI`, and injected into
  [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto), [RoomDetail](#roomdetail),
  [RoomCreate](#roomcreate), [SessionCreate](#sessioncreate), [SessionDetail](#sessiondetail) (which
  passes it to [SessionLookups](#sessionlookups)), [ActivityDetail](#activitydetail),
  [ActivityCreate](#activitycreate), [PartnerDetail](#partnerdetail), [PartnerCreate](#partnercreate),
  [SponsorDetail](#sponsordetail), [SponsorCreate](#sponsorcreate),
  [SpeakerDashboard](#speakerdashboard), [SessionSelectionDashboard](#sessionselectiondashboard),
  [OrganizerEventFeedback](#organizereventfeedback), [PublicActivityList](#publicactivitylist),
  [PublicEventList](#publiceventlist), [PublicSessionDetail](#publicsessiondetail) and
  [PublicSponsorList](#publicsponsorlist). [EventService](#eventservice) takes it to invalidate. It is
  also consumed from the Engagement module's event feedback page,
  [EventFeedback](group-22-engagement-module.md#eventfeedback); `AddConferenceUI` labels its lookup
  registrations "cross-module lookup services".

### IPublicSessionScheduleService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Public` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Public/IPublicSessionScheduleService.cs` · Level 3 · interface

- **What it is**: the offline-first page fetch for the public session schedule. One method runs the live
  paged query and keeps the last successful FIRST page of the unfiltered programme in the device-local
  cache, so a dead venue network still shows a programme; a second reads that cache alone, for a page
  that cannot run its query.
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
  live path is never affected, and the snapshot is only consulted when a fetch fails or cannot run, and
  only for page 1 while the device reports itself offline. This is the ADR-042 device-capability
  abstraction at work (`Website/docs-src/adr/042-device-capability-abstraction.md`): the
  implementation composes
  [`OfflineFirstPageSnapshot<TItem>`](group-15-common-ui-framework.md#offlinefirstpagesnapshottitem)
  over [ILocalCacheStore](group-26-device-capability-layer.md#ilocalcachestore) and
  [IConnectivityStatusService](group-26-device-capability-layer.md#iconnectivitystatusservice), so the
  same page code runs on a head that has no local store at all.
- **Walkthrough**: two members.
  - `TryReadOfflineSnapshotAsync(SessionSchedulePageRequest request, Action<bool> onCacheStateChanged, CancellationToken cancellationToken = default)`
    returning `Task<(IReadOnlyList<SessionDTO> Items, int TotalItems)?>`. It reads the offline snapshot
    without a live fetch, for a page that cannot run its query at all because its event scope or
    bookmarks could not be read. It answers only on the fallback's terms: the unfiltered programme,
    page 1, device offline. A My Schedule or narrowed request gets no snapshot, and `null` means the snapshot
    cannot answer. `onCacheStateChanged` is raised with `true` when it does.
  - `FetchPageAsync(SessionSchedulePageRequest request, Action<bool> onCacheStateChanged, CancellationToken cancellationToken = default)`
    returning `Task<Result<(IReadOnlyList<SessionDTO> Items, int TotalItems)>>`.
    - `request`: the page to fetch, see [SessionSchedulePageRequest](#sessionschedulepagerequest).
    - `onCacheStateChanged`: a callback, raised with `true` when the snapshot answered, so the
      page shows its "cached schedule" banner and re-renders, and with `false` when a live fetch
      succeeded. Passing a callback rather than exposing a property keeps the service free of any
      rendering knowledge.
    - The failure contract is spelled out in the method doc: a successful first page is
      written back to the snapshot, a failed fetch falls back to it, and a failure with nothing cached
      travels on to the caller unchanged, a failed `Result` as a failed result and a throwing cache
      store as a rethrow, so the grid's own handling still applies. The write-back is narrower than "any
      first page": only the unfiltered programme is written or answered from, so a "My Schedule" page or
      a page narrowed by any filter other than the event scope never overwrites the snapshot and is
      never answered with it. The implementation enforces that rule on every branch through its private
      `IsProgrammePage` check. It also keeps one snapshot per page size and audience scope, and it does not answer
      a request scoped to one event with a snapshot of another.
- **Why it's built this way**: extracting the offline behavior behind an interface is what let the page
  keep a single fetch delegate for both the browse and "My Schedule" views. The page comment says it
  directly: only the banner stays in the page, the service decides when it is warranted.
- **Where it's used**: implemented by [PublicSessionScheduleService](#publicsessionscheduleservice),
  registered scoped by `AddConferenceUI` under an explicit ADR-042 comment, and injected into
  [PublicSessionList](#publicsessionlist), its only consumer, which calls `FetchPageAsync` from
  `FetchSessionsAsync` and `TryReadOfflineSnapshotAsync` from `AnswerUnqueryablePageAsync` when a page
  cannot run its query.

### ISessionAssetUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/SessionAssets/ISessionAssetUIService.cs` · Level 3 · interface

- **What it is**: the UI-service contract for a session's materials: list, add a link, upload a file,
  update, and delete. Unlike the generic entity-service pattern
  elsewhere in this chapter, this contract is hand-written rather than derived from
  `IEntityService<,>`, because the endpoint has no paged list, no lookup and no by-id read, and its two
  creates (link and uploaded file) are different calls on different routes. Declaring only the five
  operations the API has keeps a page from calling a CRUD method with no endpoint behind it.
- **Depends on**: [SessionAssetDTO](group-17-conference-domain.md#sessionassetdto),
  [SessionAssetLinkRequest](#sessionassetlinkrequest),
  [SessionAssetUpdateRequest](#sessionassetupdaterequest), `Result<T>`; ASP.NET Core `IBrowserFile`
  (`Microsoft.AspNetCore.Components.Forms`); BCL `byte[]`, `CancellationToken`.
- **Concept**: the conditional update carries the same `If-Match` shape as
  [IEventUIService](#ieventuiservice)'s transitions: `UpdateAsync` takes a required
  `byte[] rowVersion`, and the API refuses the write with 428 Precondition Required when it is empty,
  the same ADR-035 optimistic-concurrency contract. The list
  call is deliberately forgiving instead: `GetBySessionAsync` is anonymous, and a session the caller
  cannot see answers with an empty list rather than a failure, because it backs the public session
  page as well as the organizer panel. That list is served under a shared output-cache policy, and with
  the `bypassCache` flag the owner's management view adds a unique query parameter that is a guaranteed
  cache miss. The API's policy for this list
  ([SessionAssetsOutputCachePolicy](group-20-conference-api-grpc.md#sessionassetsoutputcachepolicy)) also
  reads fresh for a caller with a speaker id or the materials permission, so for those callers the flag is
  a second guard. `[Rubric §19, State Management]` (assesses whether cached state can go stale in front of
  the user who just changed it).
- **Walkthrough**: five members.
  - `GetBySessionAsync(sessionId, bypassCache = false, ct)`:
    `Task<Result<IReadOnlyList<SessionAssetDTO>>>`. The default keeps the cached public read; only the
    owner's management view passes `true`.
  - `AddLinkAsync(request, ct)`: `Task<Result<SessionAssetDTO>>`, takes a
    [SessionAssetLinkRequest](#sessionassetlinkrequest).
  - `UploadFileAsync(sessionId, title, file, sortOrder, ct)`:
    `Task<Result<SessionAssetDTO>>`. The doc comment frames it as streaming the picked
    file straight into the multipart body rather than buffering the whole deck in the circuit. The API
    ignores `sortOrder` here too: a new file lands after the session's existing materials.
  - `UpdateAsync(id, rowVersion, request, ct)`: `Task<Result<SessionAssetDTO>>`, conditional
    on `rowVersion` as described above.
  - `DeleteAsync(id, ct)`: `Task<Result>`. The doc comment notes a file asset also
    schedules its blob for removal.
- **Why it's built this way**: separating `AddLinkAsync` from `UploadFileAsync` instead of one
  polymorphic "add" call keeps the link path a small JSON POST and the file path a multipart stream,
  which matters because the upload path deliberately skips the shared retry policy (see
  [SessionAssetService](#sessionassetservice)).
- **Where it's used**: implemented by [SessionAssetService](#sessionassetservice), registered in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`, and injected
  into [SessionAssetsPanel](#sessionassetspanel), which lists with `bypassCache: true`, and
  [SessionAssetsDownloadList](#sessionassetsdownloadlist), which keeps the cached read.

### SessionizeRefreshOutcome

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/SessionizeRefreshOutcome.cs` · Level 3 · record (sealed)

- **What it is**: the two-field payload the event detail page gets back from one Sessionize refresh
  gesture: `Summary`, the per-entity counts and warnings the import reported, and `Reloaded`, the
  outcome of the event reload that followed the import, which is either the event with its fresh row
  version or the reload's own failure.
- **Depends on**:
  [RefreshFromSessionizeResultDTO](group-17-conference-domain.md#refreshfromsessionizeresultdto) and
  [EventDTO](group-17-conference-domain.md#eventdto), both from `MMCA.ADC.Conference.Shared.Events`, and [Result](group-01-result-error-handling.md#result) from
  `MMCA.Common.Shared.Abstractions`, which wraps the reload.
- **Concept introduced, a committed write is not undone by a failed read.** A Sessionize refresh is
  three server calls (persist an edited code, run the import, reload the event). The first two decide
  whether the refresh happened; the third only refreshes the page's copy. The doc comment draws exactly
  that line: the import has committed by the time this record exists, so a failed reload is not a failed
  refresh, and the page keeps the summary and adopts the reload through its committed-write rule (warn
  "imported, but not refreshed", re-read before the next write).
  Typing the second member as `Result<EventDTO>` rather than `EventDTO` is what makes that reachable: the
  outer `Result<SessionizeRefreshOutcome>` fails only for the persist or the import, and the reload's
  outcome travels inside a successful value. `[Rubric §19, State Management]` assesses whether the UI's
  copy of server state stays consistent after a write: the reload is *part of the success value*, so a
  page that handles the outcome has the new row version in hand, and when the reload fails it knows its
  copy is stale instead of believing the import failed. `[Rubric §9, API & Contract Design]`
  assesses whether a client contract models the operation rather than the transport; this record models
  the gesture's real outcome (one committed import plus one best-effort read) instead of collapsing three
  HTTP calls into a single pass or fail.
- **Walkthrough**: a positional `sealed record` with two members and no behavior. Value equality and `with` come from the record declaration; there
  is no constructor body, no validation, and no mapping code.
- **Why it's built this way**: the import rewrites the event's child data and its refresh stamp, so the
  caller's copy of the event is stale the moment the import succeeds. The service comment says so and
  concludes "hand back the reload with the summary": the import has committed, "so a failed reload
  travels inside a successful outcome rather than failing it" ([EventService](#eventservice)).
  Reporting a failed reload as a failed refresh would invite the organizer to re-run an import that
  already landed.
- **Where it's used**: produced by
  [IEventUIService](#ieventuiservice)`.RefreshFromSessionizeWithCodeAsync`,
  built by [EventService](#eventservice), and consumed by [EventDetail](#eventdetail), which shows
  `refreshed.Summary` whether or not the reload worked and hands `refreshed.Reloaded` to
  `TryAdoptAfterWrite` on its base,
  [EditableDetailPageBase](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype).
  That method goes through the framework's
  [CommittedWriteReload](group-15-common-ui-framework.md#committedwritereload)`.TryAdopt`, so the page
  adopts the event (and its stored Sessionize code) only when the reload succeeded.

### IEventUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/IEventUIService.cs` · Level 4 · interface

- **What it is**: the UI-service contract for the `events` resource. Unlike the plain CRUD markers, it
  *extends* the generic surface with four event-specific operations: publish, unpublish, a Sessionize
  refresh, and the composed refresh gesture.
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  bound to [EventDTO](group-17-conference-domain.md#eventdto),
  [RefreshFromSessionizeResultDTO](group-17-conference-domain.md#refreshfromsessionizeresultdto) (the
  import summary), [SessionizeRefreshOutcome](#sessionizerefreshoutcome) (the composed payload), and
  [Result](group-01-result-error-handling.md#result). BCL `Task`,
  `CancellationToken`, `byte[]`.
- **Concept introduced, extending the generic UI service with resource-specific verbs.**
  `[Rubric §9, API & Contract Design]` assesses whether non-CRUD state transitions get first-class,
  intention-revealing operations instead of being forced through a generic update. Publish and unpublish
  are lifecycle transitions on an event and refresh triggers an external Sessionize sync, none of which
  is a CRUD `Update`, so they earn their own methods mapped to dedicated WebAPI endpoints, as the doc
  comment says. The second concept is in the signatures: both
  transitions take a **required `byte[] rowVersion`**, the
  optimistic-concurrency token the client echoes back from the
  [EventDTO](group-17-conference-domain.md#eventdto) it acted on. The implementation turns it into an
  `If-Match` header via [ConcurrencyETag](group-08-auth.md#concurrencyetag)`.Format`, so a publish
  decided against a stale view comes back as 412 Precondition Failed rather than applying silently. That makes this contract a `[Rubric §8, Data Architecture]`
  touch point as well: concurrency control reaches all the way up into the UI service signature instead
  of stopping at the database. The rationale is
  [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html), which describes the
  `ETag` on the read and the conditional `If-Match` on the write as one exchange.
- **Walkthrough**: four declared members, all returning
  [Result](group-01-result-error-handling.md#result) values.
  - `PublishAsync(EventIdentifierType id, byte[] rowVersion, CancellationToken)`, returns `Task<Result>`: success is "the transition applied", with no
    payload.
  - `UnpublishAsync(EventIdentifierType id, byte[] rowVersion, CancellationToken)`, the mirror transition, same shape.
  - `RefreshFromSessionizeAsync(EventIdentifierType id, CancellationToken)`,
    returns `Task<Result<RefreshFromSessionizeResultDTO>>`. It takes no `rowVersion`: a Sessionize pull
    is not a lifecycle transition on the event row.
  - `RefreshFromSessionizeWithCodeAsync(EventDTO current, string? sessionizeCode, CancellationToken)`, returns `Task<Result<SessionizeRefreshOutcome>>`. The doc comment is
    the interesting part: this member runs the *whole organizer refresh gesture*, persisting the Sessionize code when the organizer changed it, calling
    `RefreshFromSessionizeAsync`, then reloading the event so the caller renders the server's new state.
    The persist and the import share one failure, so the page reports "refresh failed" once; the reload
    runs after the import committed, so its failure is carried in `SessionizeRefreshOutcome.Reloaded`
    rather than reported as a failed refresh. The `current` parameter is documented as carrying the row
    version the update is conditional on.
- **Why it's built this way**: the extra verbs live on the *interface* so the concrete
  [EventService](#eventservice) is the only place that knows the endpoint URLs, and pages stay
  transport-agnostic. Putting the three-step gesture on the contract (rather than orchestrating it in
  the page) is the same move [ISpeakerDetailLookupService](#ispeakerdetaillookupservice) makes for
  reads: one call, one failure branch for what decides the outcome, one success value.
- **Where it's used**: implemented by [EventService](#eventservice); injected into
  [EventList](#eventlist), [EventDetail](#eventdetail) (the only caller of
  `RefreshFromSessionizeWithCodeAsync`), [EventCreate](#eventcreate), [ADCHome](#adchome),
  [PublicEventList](#publiceventlist), [PublicEventDetail](#publiceventdetail),
  [PublicSessionList](#publicsessionlist) and [PublicSpeakerDetail](#publicspeakerdetail).
  [PublicSessionList](#publicsessionlist) passes it on to
  [PublicSessionEventCatalog](#publicsessioneventcatalog)`.LoadAsync`.

### PublicSessionScheduleService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Public` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Public/PublicSessionScheduleService.cs` · Level 5 · class (sealed)

- **What it is**: the offline-first page fetch behind the public session schedule. It runs the live paged
  session query and keeps the last successful **first** page of the unfiltered programme in the
  device-local cache, so a dead venue network still shows a programme. It implements
  [`IPublicSessionScheduleService`](#ipublicsessionscheduleservice).
- **Depends on**: [`ISessionUIService`](#isessionuiservice) as the live query (constructor), so it composes over
  [`SessionService`](#sessionservice) rather than issuing HTTP itself;
  [`ILocalCacheStore`](group-26-device-capability-layer.md#ilocalcachestore) and
  [`IConnectivityStatusService`](group-26-device-capability-layer.md#iconnectivitystatusservice); [`OfflineFirstPageSnapshot<TItem>`](group-15-common-ui-framework.md#offlinefirstpagesnapshottitem)
  as the snapshot mechanism; [`SessionSchedulePageRequest`](#sessionschedulepagerequest) as
  its request record; [`SessionDTO`](group-17-conference-domain.md#sessiondto);
  [`Result`](group-01-result-error-handling.md#result).
- **Concept introduced, offline-first as a composition, not a mode.** The service is a **decorator over
  a query**, not a second data path: `FetchPageAsync` always runs the live call first and consults the
  snapshot only when that call did not produce a page. (`TryReadOfflineSnapshotAsync` covers the one
  other case, a page that cannot build its query at all.) The framework piece it composes,
  [`OfflineFirstPageSnapshot<TItem>`](group-15-common-ui-framework.md#offlinefirstpagesnapshottitem),
  narrows the fallback deliberately: `CanServe` is true only when the device reports itself offline, the
  store is available, and the requested page is page 1, and
  `RememberAsync` records only page 1. That is what keeps the live path unaffected: while
  the device reports itself online, a snapshot never answers.
  [`ILocalCacheStore`](group-26-device-capability-layer.md#ilocalcachestore) persists on the MAUI head
  and in browser `localStorage` on the Blazor Server and WebAssembly heads, and reports itself
  unavailable only on a head left with the null default, so the
  same code becomes a no-op there rather than a branch. This is the device-capability abstraction of
  [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html) applied to a list
  surface. `[Rubric §29, Resilience & Business Continuity]` (assesses whether the app degrades usefully
  when a dependency is gone; a venue with no signal still renders yesterday's first page) and
  `[Rubric §19, State Management]` (the banner callback keeps the user aware of *which* data they are
  looking at).
- **Concept introduced, only the programme is remembered, and only the programme is answered from.**
  Page 1 alone is not a sufficient condition for the write-back or the read. The private
  `IsProgrammePage` check admits a page only when it is not
  "My Schedule" and carries no filter key other than the event scope (`EventId`, the key
  [`PublicSessionList`](#publicsessionlist) writes). Any other key, such as a title search, a room or a
  grid column filter, marks a narrowed view that must never overwrite the cached programme, nor be
  answered from it, while a different sort on page 1 still counts as the programme. The check gates
  every snapshot read as well as the write: without the read gate, a failed "My Schedule" fetch would
  be answered with the whole programme as its own result. `[Rubric §19, State Management]`.
- **Concept introduced, the snapshot is scoped per page shape, per audience and per event.** The
  programme snapshot is not one fixed slot. `SnapshotFor(request)`
  builds an
  [`OfflineFirstPageSnapshot<SessionDTO>`](group-15-common-ui-framework.md#offlinefirstpagesnapshottitem)
  per call under the key `ScheduleCacheKey + ".s" + PageSize` (invariant culture), so a page of another
  size never stands in for this one. It also passes the request's
  [`SessionSchedulePageRequest.AudienceScope`](#sessionschedulepagerequest) as the snapshot's user
  scope, which the framework folds into the stored key as a `.u{scope}` suffix when it is not
  blank. A privileged reader's snapshot is therefore keyed apart
  from the shared public one, so the wider privileged projection never answers another reader on the
  same device. The event scope is deliberately not in the key: a public reader
  whose events lookup failed offline sends no event scope at all and must still get the cached
  programme. It is checked on read instead by the private static `MatchesEventScope`: a request with no `EventId` filter takes the snapshot as is, while one with an `EventId`
  filter is answered only if every cached session's `EventId` equals the filter value (ordinal
  compare), so a privileged reader who browsed another event online never gets that event's sessions
  offline. `[Rubric §19, State Management]`, and `[Rubric §11, Security]` for
  the audience key: a shared device must not leak one reader's projection to the next.
- **Concept introduced, scoping "My Schedule" server-side.** The private `QueryAsync` shows the third
  idea. When the "My Schedule" view is active, the request carries the attendee's bookmarked session ids,
  and the service copies the grid's filter dictionary and adds an `Id IN (...)` filter built from those
  ids, then lets the server page the result. The doc comment names the alternative and its flaw: pulling
  a 500-row page and filtering in memory reports a wrong total past 500 rows. `[Rubric §12, Performance & Scalability]`.
- **Walkthrough**
  - `ScheduleCacheKey = "conference.publicSessions.page1"`: the
    device-local cache key prefix, unique to this surface. The comment states the consequence of changing
    it: every already-cached schedule is orphaned; `SnapshotFor` appends the page-size suffix.
    The uniqueness requirement is the framework's, since a shared key would let one list serve another
    list's rows.
  - `SnapshotFor(request)`: a private method that returns a
    fresh
    [`OfflineFirstPageSnapshot<SessionDTO>`](group-15-common-ui-framework.md#offlinefirstpagesnapshottitem)
    from the store, the connectivity probe, the page-size-scoped key and the request's `AudienceScope`
    as the user scope. The snapshot object is cheap to rebuild because the persisted state lives in the
    store, not in the object.
  - `MatchesEventScope(request, cached)`: the read-time event
    check described above.
  - `FetchPageAsync(request, onCacheStateChanged, ct)`, the
    first public method, and it has three exits.
    1. **Live success**: `QueryAsync` returns a page, the snapshot records it only when
       `IsProgrammePage(request)` holds, through `RememberSnapshotAsync(SnapshotFor(request), ...)`,
       which does not use the grid's own token; the page's cached-data banner is switched off through
       the `onCacheStateChanged(false)` callback, and the live result is returned.
    2. **Live failure with a snapshot**: a transport fault arrives as a failed
       [`Result`](group-01-result-error-handling.md#result), not an exception, so the fallback is tried
       on the same terms, but only when `IsProgrammePage(request)` holds, so a My
       Schedule or narrowed request is never answered with the programme snapshot; when the snapshot
       answers, the cached page is returned as a success; with nothing cached the original
       failure travels on to the grid's own handling.
    3. **Thrown fault with a snapshot**: the
       `catch (Exception) when (IsProgrammePage(request) && SnapshotFor(request).CanServe(request.Page))`
       filter still guards the paths that can throw rather than fail, the local cache store itself
       and a cancelled fetch. If the snapshot has nothing, the exception is rethrown so
       cancellation and genuine faults are not swallowed.
  - `TryReadOfflineSnapshotAsync(request, onCacheStateChanged, ct)`:
    the second public method. It reads the snapshot without a live fetch, for a page that cannot run
    its query at all (its event scope or bookmarks could not be read). It answers only on the
    fallback's terms: `IsProgrammePage(request) && SnapshotFor(request).CanServe(request.Page)`,
    else a completed task holding `null`. It guards a null request with
    `ArgumentNullException.ThrowIfNull`.
  - `RememberSnapshotAsync(snapshot, fetched, page)`: a
    `private static` method taking the request's snapshot as its first argument. It writes under its own
    `CancellationTokenSource` bounded by `SnapshotWriteTimeout`, a five-second
    `static readonly TimeSpan`, not the grid's token. A superseding reload (or the
    pre-render timeout) that cancels the grid's token after the 200 arrived therefore cannot turn that
    success into an empty page; an `OperationCanceledException` is swallowed because the snapshot is
    best-effort.
  - `IsProgrammePage(request)`: a `private static` predicate,
    `request.MyScheduleSessionIds is null && request.Filters.Keys.All(key => key == "EventId")`, the
    gate for every snapshot write and read described above.
  - `QueryAsync(request, ct)`: builds the effective filters
    described above and calls
    [`ISessionUIService`](#isessionuiservice)`.GetPagedAsync` with `includeChildren: true`, since the
    public schedule names each session's speakers from its `SessionSpeakers` rows.
  - `ReadSnapshotAsync(request, onCacheStateChanged, ct)`: reads
    the request's snapshot via `SnapshotFor(request).TryReadAsync` and returns `null` when nothing
    is cached or `MatchesEventScope` rejects it; only when a snapshot actually answers does it
    raise the "showing cached data" banner and return the page.
- **Why it's built this way**: the offline behavior is a property of *this list surface*, so it lives in
  a service the page injects rather than in the page or in the generic session service. Both the live
  service and the snapshot stay independently testable, and no other consumer of
  [`ISessionUIService`](#isessionuiservice) inherits the caching.
- **Where it's used**: registered explicitly as
  [`IPublicSessionScheduleService`](#ipublicsessionscheduleservice) at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`, under the
  comment naming ADR-042, and injected into [`PublicSessionList`](#publicsessionlist), whose fetch
  delegate (shared by the desktop grid and the mobile card list) calls `FetchPageAsync` and, for a page
  that cannot run its query, `TryReadOfflineSnapshotAsync`.
- **Caveats / not-in-source**: the snapshot is best-effort. Nothing here expires it by age, so on a
  device that has been offline for a long time the cached first page can be arbitrarily old; the only
  signal to the user is the banner the `onCacheStateChanged` callback raises. A sign-in, a sign-out or a
  session ended on the server does clear the whole store, through the framework's
  [LocalCacheIdentityTransitionParticipant](group-15-common-ui-framework.md#localcacheidentitytransitionparticipant).
  What the store does on a write failure is the store's concern, not visible in this class.

### SessionAssetService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/SessionAssets/SessionAssetService.cs` · Level 5 · class (sealed)

- **What it is**: the implementation behind [ISessionAssetUIService](#isessionassetuiservice): list,
  add a link, upload a file, conditionally update, and delete, all against the `SessionAssets`
  resource. Nothing here throws for a server answer: every response is
  read back through [ProblemDetailsResultReader](group-08-auth.md#problemdetailsresultreader) with the
  API's `ErrorType` and machine-readable `Error.Code` intact, which is what lets the management panel map
  codes such as `SessionAsset.UnsupportedFormat` onto localized wording.
- **Depends on**: [ISessionAssetUIService](#isessionassetuiservice) (implemented interface);
  [AuthenticatedServiceBase](group-15-common-ui-framework.md#authenticatedservicebase) for the
  authenticated client and the inherited `NewIdempotencyKey`, `SendRequestAsync` and
  `CreateRequestClientAsync`;
  [HttpResultExecutor](group-15-common-ui-framework.md#httpresultexecutor) and
  [ProblemDetailsResultReader](group-08-auth.md#problemdetailsresultreader) for the upload's hand-built
  request/response plumbing; [ConcurrencyETag](group-08-auth.md#concurrencyetag) for the `If-Match`
  header; [SessionAssetLinkRequest](#sessionassetlinkrequest),
  [SessionAssetUpdateRequest](#sessionassetupdaterequest),
  [SessionAssetDTO](group-17-conference-domain.md#sessionassetdto),
  [SessionAssetLimits](group-17-conference-domain.md#sessionassetlimits); BCL `IHttpClientFactory`,
  `IBrowserFile`, `MultipartFormDataContent`, `CultureInfo.InvariantCulture`.
- **Concept**: the upload path is the teaching point. Every other method dispatches through the base's
  `SendRequestAsync`, which sends each attempt through the shared `RetryPolicy`;
  `UploadFileAsync` alone builds its client by hand and posts
  exactly once, with no retry policy at all. The doc comment explains
  why: a picked file's stream is single-shot, neither a browser file input nor a native picker rewinds
  it, so a retried attempt would post an exhausted body. The `Idempotency-Key` it still sends is minted
  per call and the request goes out once, so it never replays a stored response: a user who retries
  after a failure makes a new call with a new key, and the file uploads again; the server still records
  one replay entry per upload. `[Rubric §29, Resilience & Business Continuity]` assesses
  whether a retry strategy actually fits the operation it wraps; here the right answer is to not retry a
  single-shot body at all and leave the retry decision to the user. `[Rubric §24, Forms/Validation/UX
  Safety]`: the 50 MB cap is declared once, in `SessionAssetLimits.MaxFileBytes`, and stated to
  `OpenReadStream`, because Blazor's own 512 KB default is too small for a real slide deck. The
  suppression of Sonar rule S5693 on `UploadFileAsync` documents that the length IS limited: the rule
  only accepts a value under its own, smaller default threshold.
- **Walkthrough**
  - `Endpoint = "SessionAssets"`.
  - `GetBySessionAsync(sessionId, bypassCache, ct)`: GETs `SessionAssets?sessionId={id}`
    through the base's `SendRequestAsync<SessionAssetDTO[]>` with no idempotency key and no `If-Match`,
    since it is a read, and maps the array to an `IReadOnlyList`. When `bypassCache`
    is `true` the URL gains a `&_={Guid.NewGuid():N}` parameter, so the owner's read is a guaranteed
    miss against the shared output cache, the same pattern the speaker dashboard uses; the public
    download list keeps the cached read.
  - `AddLinkAsync(request, ct)`: POSTs the [SessionAssetLinkRequest](#sessionassetlinkrequest)
    to `SessionAssets/link` through `SendRequestAsync` with `idempotencyKey: NewIdempotencyKey()` and no
    `If-Match`. Adding a link appends a row, so the key is what lets the retry policy resend the POST
    without publishing the same link twice.
  - `UploadFileAsync(sessionId, title, file, sortOrder, ct)`: inside
    `HttpResultExecutor.ExecuteAsync`, takes a client from
    `CreateRequestClientAsync(NewIdempotencyKey(), ifMatch: null)`; opens the file's stream
    capped at `SessionAssetLimits.MaxFileBytes`; copies the file's content type onto the file
    part when present; adds parts named `file`, `sessionId`, `title`, `sortOrder`, matching the
    controller's `IFormFile` parameter and its three `[FromForm]` arguments exactly, since a renamed
    `file`, `sessionId` or `title` part never binds and the upload is refused (a lost `sortOrder` costs
    nothing, the API ignores it); posts directly with
    `httpClient.PostAsync` to `SessionAssets/file` rather than through `RetryPolicy`, for
    the single-shot-stream reason above; and reads the answer through `ProblemDetailsResultReader`.
  - `UpdateAsync(id, rowVersion, request, ct)`: builds the `If-Match` header only when
    `rowVersion` is non-empty, so an empty token sends no header and the server answers 428
    rather than the write overwriting another editor's change; PUTs to
    `SessionAssets/{id}` through `SendRequestAsync` with that `ifMatch`.
  - `DeleteAsync(id, ct)`: DELETEs `SessionAssets/{id}` through the valueless
    `SendRequestAsync`, with neither header.
  - The headers themselves are attached by the base's `CreateRequestClientAsync`: each one the call
    asked for becomes a default request header on a client built once per logical operation, and
    `SendRequestAsync` sends every retry attempt through that one client. So a retried `AddLinkAsync`
    repeats the same idempotency key and dedups at the server, and an `UpdateAsync` that lost the
    concurrency race keeps failing the same precondition instead of eventually succeeding against a
    version the caller never saw.
- **Why it's built this way**: the API offers no paged list, lookup or by-id read for an asset, and it
  has two creation paths (a cheap link POST and an expensive multipart upload), so the service derives
  from [AuthenticatedServiceBase](group-15-common-ui-framework.md#authenticatedservicebase) rather than
  the generic entity service, and each method is shaped for what it actually sends over the wire.
- **Where it's used**: registered against [ISessionAssetUIService](#isessionassetuiservice) in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`, and injected
  into [SessionAssetsPanel](#sessionassetspanel) (the one caller passing `bypassCache: true`) and
  [SessionAssetsDownloadList](#sessionassetsdownloadlist).

### EventLookupService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/EventLookupService.cs` · Level 6 · class (sealed)

- **What it is**: the implementation behind [IEventLookupService](#ieventlookupservice): a paged read of
  the whole events collection projected into a dictionary of [EventInfo](#eventinfo), **memoized per
  scope** by the framework's single-flight memo. It is the most-injected
  Conference service in this chapter, so the caching is not an optimization detail, it is the reason the
  pattern scales. It is also an
  [IIdentityTransitionParticipant](group-15-common-ui-framework.md#iidentitytransitionparticipant), so
  a sign-in, sign-out or server-ended session drops that memo.
- **Depends on**: [EventInfo](#eventinfo), [EventDTO](group-17-conference-domain.md#eventdto),
  [ScopedMemo<T>](group-15-common-ui-framework.md#scopedmemot) (the cache),
  [IIdentityTransitionParticipant](group-15-common-ui-framework.md#iidentitytransitionparticipant) and
  [IdentityTransition](group-15-common-ui-framework.md#identitytransition) (the transition hook),
  [PagedCollectionResult<T>](group-01-result-error-handling.md#pagedcollectionresultt),
  [PagedReadAll](group-15-common-ui-framework.md#pagedreadall),
  [IdempotentReadRetry](group-15-common-ui-framework.md#idempotentreadretry),
  [HttpResultExecutor](group-15-common-ui-framework.md#httpresultexecutor),
  [ProblemDetailsResultReader](group-08-auth.md#problemdetailsresultreader); BCL `IHttpClientFactory`,
  `TimeProvider`, `TimeSpan`. The primary constructor takes the client factory and a `TimeProvider` and,
  like its speaker and category-item siblings, no token storage. The service attaches no bearer itself;
  the `"APIClient"` pipeline's
  [AuthDelegatingHandler](group-15-common-ui-framework.md#authdelegatinghandler) attaches the stored
  token when it can read one, so a signed-in organizer can get a wider list than the public. The clock
  is injectable and is handed to the memo.
- **Concept introduced, the scope-lifetime single-flight cache, written once in the framework.** The
  class remarks state the policy; the mechanics live in
  [ScopedMemo<T>](group-15-common-ui-framework.md#scopedmemot), so this class only declares what to fetch
  and for how long.
  - **The cached unit is the in-flight fetch, not the result.** Two callers in the same scope that ask
    while a fetch is running share that one fetch instead of starting one each. The remarks explain why
    overlap is the normal case rather than the edge case:
    [EventFilteredListPageBase<TDto>](#eventfilteredlistpagebasetdto) starts the load before its first
    await via `BeginEventsLoad` and a derived page awaits it later.
  - **Only a successful read is kept.** The memo stamps its TTL only when the result is a
    success and no `Invalidate` has superseded the fetch, so a faulted
    task, a cancelled one and a failed `Result` all expire immediately; a transient outage heals on the
    next page instead of being remembered for five minutes. `CacheTtl` is five minutes, matched
    to the server-side `"EventsCache"` output-cache policy, so the client keeps an answer no longer than
    the origin's own policy allows. The two do not expire together: a write evicts the server entry at
    once, while another scope's memo lives out its five minutes. A privileged reader bypasses the
    server cache, which is why the memo is also dropped on this scope's own writes.
  - **Explicit invalidation with a generation guard.** `Invalidate()` delegates to the memo,
    which bumps its generation and drops the entry. An in-flight fetch simply
    completes unobserved, and the generation check means it cannot stamp a TTL onto the fetch that
    replaced it. [EventService](#eventservice) is the caller here.
  - **Every identity transition drops the memo.** `OnIdentityTransitionAsync` calls
    `_memo.Invalidate()` for every [IdentityTransition](group-15-common-ui-framework.md#identitytransition)
    and returns a completed task, ignoring its token because dropping the memo does not wait. The doc
    comment gives the reason: the lookup was read under the previous account's audience, and
    a privileged reader's projection is wider than the public one, so the next account on the device
    must never be answered from it. `[Rubric §11, Security]`.
  - **The caller's token never cancels the shared fetch.** `FetchAsync` is `static` and takes no caller
    token, using `CancellationToken.None` throughout; `GetAllAsync` hands the caller's token
    to the memo, which awaits the shared task under it with `WaitAsync`, so a page disposing mid-load abandons only its own await.
  - **One scoped instance, a short lock in the memo.** The service is registered scoped in every head
    that calls `AddConferenceUI` (the Blazor Server host, the WebAssembly client and the MAUI app),
    "which is the lifetime the memo requires", through the private
    `AddMemoizedLookup` helper in the module's `DependencyInjection.cs`, which registers the
    implementation once and resolves both [IEventLookupService](#ieventlookupservice) and the
    `IIdentityTransitionParticipant` enumerable entry to that same scoped instance, so the transition clears the memo the pages actually read. Reads
    run on the renderer's thread, but a transition can arrive off it (on MAUI a session ended on the
    server is raised from a background continuation), which is why the memo guards its state with a
    short lock and `Invalidate` is safe from any thread.
  `[Rubric §23, Front-End Performance]` assesses redundant network work in a session: a user walking
  four grids within five minutes pays for the event list once instead of four times.
  `[Rubric §19, State Management]` assesses freshness policy: the client copy has a stated bound (the
  origin's own TTL) and two events that end it early (a write in this scope and an identity
  transition). `[Rubric §12, Performance & Scalability]` covers the
  single-flight collapse under concurrency.
- **Walkthrough**
  - `CacheTtl`: `static readonly TimeSpan` of five minutes.
  - `_memo`: a `ScopedMemo<IReadOnlyDictionary<EventIdentifierType, EventInfo>>` built from
    `() => FetchAsync(httpClientFactory)`, `CacheTtl` and the injected `timeProvider`.
  - `Invalidate()`: `_memo.Invalidate()`.
  - `OnIdentityTransitionAsync(transition, ct)`: `_memo.Invalidate()`, then
    `Task.CompletedTask`; every transition kind takes the same path.
  - `GetAllAsync(ct)`: `_memo.GetAsync(cancellationToken)`.
  - `FetchAsync(httpClientFactory)`: reads every page through
    [PagedReadAll](group-15-common-ui-framework.md#pagedreadall)`.ReadAllAsync` until the reported
    total, because the GET-all endpoint ignores `pageSize` and returns at most the API's maximum page
    size. The first failed page fails the whole read. Each page is one `HttpResultExecutor.ExecuteAsync` call that GETs
    `PagedReadAll.LookupPageUrl("events", pageNumber)` on the `"APIClient"` client through
    [IdempotentReadRetry](group-15-common-ui-framework.md#idempotentreadretry)`.GetAsync` and
    reads it through [ProblemDetailsResultReader](group-08-auth.md#problemdetailsresultreader). The
    combined list is mapped through `BuildLookup`; TTL stamping is the memo's job, not this method's.
  - `BuildLookup(events)`: takes the accumulated `List<EventDTO>` and projects each DTO into
    an [EventInfo](#eventinfo) carrying all seven members including `SponsorshipPacketUrl`,
    keyed by `evt.Id`.
- **Why it's built this way**: the projection is the boundary between the transport contract and the
  UI's own model, so a change to [EventDTO](group-17-conference-domain.md#eventdto) that does not affect
  these seven fields never reaches the pages that read the lookup (`[Rubric §15, Best Practices & Code Quality]`). Leaving the
  memo mechanics to `ScopedMemo<T>` keeps the single-flight, success-only, generation-guarded behavior in
  one framework type instead of a hand-rolled copy in each lookup service. The remarks also record a
  deliberate *non*-consolidation: the sibling read paths
  ([LiveEventService](group-22-engagement-module.md#liveeventservice), `ADCHome`, and the Conference
  service's [SelfHttpOutputCacheWarmupTask](group-20-conference-api-grpc.md#selfhttpoutputcachewarmuptask))
  stay off this service. The first two each issue the plain GET-all events read without children:
  `LiveEventService` keeps only the published events, in a 60-second `ScopedMemo<T>` of its own, and
  `ADCHome` reads through [EventService](#eventservice) with no client memo. The warm-up task replays
  `ADCHome`'s exact URL as well as this service's first page.
- **Where it's used**: registered scoped against [IEventLookupService](#ieventlookupservice) and as an
  `IIdentityTransitionParticipant` over one instance. It is injected across the Conference UI:
  [EventFilteredListPageBase<TDto>](#eventfilteredlistpagebasetdto) (which puts it behind every list
  page that derives from that base), [SessionDetail](#sessiondetail), [SessionCreate](#sessioncreate),
  [RoomDetail](#roomdetail), [RoomCreate](#roomcreate),
  [ActivityDetail](#activitydetail), [ActivityCreate](#activitycreate),
  [SponsorDetail](#sponsordetail), [SponsorCreate](#sponsorcreate),
  [PartnerDetail](#partnerdetail), [PartnerCreate](#partnercreate),
  [SpeakerDashboard](#speakerdashboard), [SessionSelectionDashboard](#sessionselectiondashboard), [OrganizerEventFeedback](#organizereventfeedback),
  [PublicEventList](#publiceventlist), [PublicActivityList](#publicactivitylist),
  [PublicSponsorList](#publicsponsorlist) and [PublicSessionDetail](#publicsessiondetail).
  [SessionLookups](#sessionlookups) receives it from [SessionDetail](#sessiondetail), and
  [EventService](#eventservice) takes it to invalidate. It also crosses a module
  boundary into Engagement's [EventFeedback](group-22-engagement-module.md#eventfeedback) page.
  The five create pages in this list feed the result to [EventInfoDefaults](#eventinfodefaults) to pick their
  default event.
- **Caveats / not-in-source**: the read has a row ceiling that is not visible in this class:
  `PagedReadAll` asks for 500 rows a page and stops after 40 pages (20,000 rows), and a read stopped
  there fails with `PagedReadAll.Truncated` rather than returning a partial lookup. The cache is per scope, so a Blazor
  Server circuit and a WebAssembly app instance each hold their own copy. `Invalidate()` only drops
  the copy in the scope that called it: an event edited from another circuit or device is not
  reflected here until the five minutes elapse, while a write through this scope's `EventService` or
  an identity transition in this scope clears it immediately. Which component raises the transitions
  is the framework's concern, not visible in this class.

### EventService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/EventService.cs` · Level 6 · class (sealed)

- **What it is**: the concrete HTTP service for the `events` resource. Unlike its plain-CRUD siblings it
  is **not** body-less: on top of the inherited CRUD it adds four event-specific operations: publish,
  unpublish and Sessionize refresh, each mapped to a dedicated WebAPI endpoint, and the composed
  refresh-with-code gesture over them. It also overrides the inherited
  `AddAsync`, `UpdateAsync` and `DeleteAsync` so that every successful write drops the
  scope's memoized event lookup (see the cache-invalidation concept below). It implements
  [`IEventUIService`](#ieventuiservice), which itself extends the generic
  `IEntityService<EventDTO, EventIdentifierType>`.
- **Depends on**:
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  for the CRUD surface, the `Endpoint` property and the protected
  `SendRequestAsync` dispatch it inherits from `AuthenticatedServiceBase`;
  [`ConcurrencyETag`](group-08-auth.md#concurrencyetag) to render the row version as a weak entity tag;
  [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase) for the
  inherited `NewIdempotencyKey()`, a fresh compact GUID per call; [`EventDTO`](group-17-conference-domain.md#eventdto),
  [`RefreshFromSessionizeResultDTO`](group-17-conference-domain.md#refreshfromsessionizeresultdto) and
  [`SessionizeRefreshOutcome`](#sessionizerefreshoutcome);
  [`Result`](group-01-result-error-handling.md#result);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`IEventLookupService`](#ieventlookupservice), [`ISpeakerLookupService`](#ispeakerlookupservice) and
  [`ICategoryItemLookupService`](#icategoryitemlookupservice), the three memoized lookups it
  invalidates (primary constructor); BCL `CultureInfo.InvariantCulture`.
- **Concept introduced, write-through invalidation of the scope memo.** The organizers who write
  bypass the server's output cache, so the client-side memo in
  [`EventLookupService`](#eventlookupservice) would be the only staleness they could see. Every
  successful write therefore calls `eventLookup.Invalidate()`. All but the Sessionize refresh go through
  the private generic helper `InvalidateEventsOnSuccess<TResult>(TResult result) where TResult : Result`,
  which passes the result through untouched and invalidates only when `result.IsSuccess`. It wraps the overridden `AddAsync`, `UpdateAsync` and `DeleteAsync` and
  the publish and unpublish transitions. Sessionize refresh is the one call that invalidates
  three memos: on success it drops the event lookup, the speaker lookup and the category item lookup,
  because the import rewrites the event, its speakers and the categories. A failed
  call invalidates nothing, so a refused write leaves the cache valid.
  `[Rubric §19, State Management]` (assesses whether client state is dropped when the server state it
  mirrors changes).
- **Concept introduced, the conditional state-transition call.** Publish and unpublish are not CRUD:
  they are named transitions the server owns, so they POST to `{Endpoint}/{id}/publish` and
  `{Endpoint}/{id}/unpublish` with **no body at all**. What they do carry
  is an `If-Match` header holding the event's current row version, rendered by
  [`ConcurrencyETag`](group-08-auth.md#concurrencyetag)`.Format` as a weak tag such as
  `W/"AAAAAAAAB9E="`. The tag is weak on
  purpose: a strong tag would promise byte-for-byte equality of the representation, while all this token
  answers is "is this still the same version of the resource", which is exactly what `If-Match` asks.
  So a publish issued against a stale copy of the event is refused by the
  server with 412 Precondition Failed rather than silently overwriting a concurrent edit
  ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)).
  `[Rubric §9, API & Contract Design]` (assesses whether state changes are modeled as intent-named
  resources rather than as generic updates) and `[Rubric §8, Data Architecture]` (assesses how
  concurrent writers are arbitrated; here by a version token on the wire, not by a last-writer-wins
  update).
- **Concept introduced, a keyed transition versus an unkeyed import.** Publish and unpublish are POSTs
  to endpoints marked [`[Idempotent]`](group-12-api-hosting-mapping.md#idempotentattribute)
  on [`EventLifecycleController`](group-20-conference-api-grpc.md#eventlifecyclecontroller),
  so each call also sends an `Idempotency-Key` minted by `NewIdempotencyKey()`.
  The argument is evaluated once, before the retry pipeline runs, so every retry of that one call
  carries the same key. Without a key the retry policy never resends a POST the server may have received
  (it retries only a failure before the send: name resolution, connect or TLS handshake), and with it a
  retry after a lost response replays the stored answer instead of running the transition twice. The
  Sessionize refresh deliberately sends **no** key, even though its endpoint is also `[Idempotent]`, so
  one click reaches the server at most once. The reason is in the class remarks: the server never stores a failed answer for replay and stamps its
  refresh throttle before calling Sessionize, so a keyed retry after a 503 would run the handler again,
  hit that throttle and replace the real failure with "throttled". An organizer retries a failed refresh
  by clicking again.
- **Concept introduced, composing a multi-call gesture behind one Result.**
  `RefreshFromSessionizeWithCodeAsync` is the second idea worth teaching here. The organizer's "refresh
  from Sessionize" button is really three server calls: persist an edited Sessionize code, run the
  import, reload the event. Doing that in the page would mean three failure branches printing the same
  message. Instead the service runs the sequence and returns **one**
  [`Result`](group-01-result-error-handling.md#result) carrying a
  [`SessionizeRefreshOutcome`](#sessionizerefreshoutcome). The three calls do not weigh the same, though: the persist
  and the import decide whether the refresh happened and share the one failure branch, while the reload
  runs after the import committed, so its `Result` travels inside a *successful* outcome rather than
  failing it. `[Rubric §18, UI Architecture]` (assesses whether orchestration lives in a
  service rather than in component code) and `[Rubric §24, Forms/Validation/UX Safety]` (one failure
  branch means one message, and a committed import is never reported as a failed one).
- **Walkthrough**
  - `AddAsync(entity, ct)`, `UpdateAsync(entity, ct)`, `DeleteAsync(id, ct)`:
    `override`s of the base CRUD, each `InvalidateEventsOnSuccess(await base.XAsync(...))`.
  - `PublishAsync(id, rowVersion, ct)`: a body-less POST to
    `{Endpoint}/{id}/publish` built with `string.Create(CultureInfo.InvariantCulture, ...)`,
    dispatched through the base's valueless `SendRequestAsync` with
    `idempotencyKey: NewIdempotencyKey()` and `ifMatch: ConcurrencyETag.Format(rowVersion)`, the whole
    call wrapped in `InvalidateEventsOnSuccess`. The base attaches both
    headers in `CreateRequestClientAsync` and turns the response into a
    [`Result`](group-01-result-error-handling.md#result).
  - `UnpublishAsync(id, rowVersion, ct)`: the exact mirror against
    `{Endpoint}/{id}/unpublish`, same idempotency key and conditional header, same
    invalidation.
  - `RefreshFromSessionizeAsync(id, ct)`: POSTs `{Endpoint}/{id}/refresh` through the value-returning
    `SendRequestAsync<T>` and yields the import summary as a
    `Result<`[`RefreshFromSessionizeResultDTO`](group-17-conference-domain.md#refreshfromsessionizeresultdto)`>`.
    No `If-Match` here: an import is not a conditional edit of the caller's copy. No `Idempotency-Key`
    either, so an import the server may have received is never resent behind the organizer's back (see
    the concept above). On
    success it invalidates the event, speaker and category item lookups.
  - `RefreshFromSessionizeWithCodeAsync(current, sessionizeCode, ct)`: guards a
    null event; compares the edited code against the stored one with `StringComparison.Ordinal`
    and, only when they differ, persists it first through the overridden `UpdateAsync` on a `with`-copy
    of the DTO, because the import reads the code off the **stored** event; short-circuits on
    a failed persist; runs the import and short-circuits again on failure using
    `TryGetValue`; then reloads the event through the inherited `GetByIdAsync(current.Id, true, ct)`
    (the `true` asks for the children), because the import rewrites the event's child data and its
    refresh stamp, so the caller's
    copy is stale the moment it succeeds; and finally returns `Result.Success` of a
    [`SessionizeRefreshOutcome`](#sessionizerefreshoutcome) pairing the summary with the reload's own
    `Result`, whether that reload succeeded or not. The two failure branches return the
    underlying call's own `Errors`, so nothing is re-worded on the way out. Because the persist goes
    through the overridden `UpdateAsync`, the code-change path invalidates the event lookup before the
    import runs.
  - `InvalidateEventsOnSuccess<TResult>(result)`: the private helper.
- **Why it's built this way**: publish, unpublish and refresh are server-owned operations with their own
  endpoints, so they are additive methods on the event's interface rather
  than flags smuggled through a PUT. The composed method exists because the reload after an import is not
  optional: returning a bare summary would leave the page holding an event whose row version no longer
  matches, and the next conditional write would fail. Carrying the reload as a `Result` rather than
  failing on it keeps that need from turning a committed import into a reported failure.
- **Where it's used**: registered by the `AddUIModule<ConferenceUIModule>()` entity-service scan
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`), since
  [`IEventUIService`](#ieventuiservice) derives from `IEntityService<,>`. It is injected as
  [`IEventUIService`](#ieventuiservice) into [`EventList`](#eventlist),
  [`EventDetail`](#eventdetail), [`EventCreate`](#eventcreate), [`ADCHome`](#adchome),
  [`PublicEventList`](#publiceventlist), [`PublicEventDetail`](#publiceventdetail),
  [`PublicSpeakerDetail`](#publicspeakerdetail) and [`PublicSessionList`](#publicsessionlist), which
  passes it to [`PublicSessionEventCatalog`](#publicsessioneventcatalog). Only
  [`EventDetail`](#eventdetail) calls the event-specific operations: publish, unpublish and the
  composed refresh.

### EventInfoDefaults

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/EventInfoDefaults.cs` · Level 9 · class (static)

- **What it is**: a one-method static helper that picks the default event for an organizer create page
  from the [EventInfo](#eventinfo) lookup: the event live now, else the next upcoming one, else the most
  recently ended.
- **Depends on**: [CurrentEventSelector](group-17-conference-domain.md#currenteventselector)`.SelectCurrentOrNext`
  for the rule itself, [EventInfo](#eventinfo) for the shape it reads, and `EventIdentifierType` for the
  answer. Its doc comment names
  [CurrentEventDefaults](group-17-conference-domain.md#currenteventdefaults) as its counterpart.
- **Concept introduced, one accessor triple written once.** `CurrentEventSelector` is generic over the
  event shape: a caller hands it the events plus three accessors (start date, end date, time zone) and
  the instant to classify against. The Shared project already wraps that call for
  [EventDTO](group-17-conference-domain.md#eventdto) as `CurrentEventDefaults`, but `EventInfo` is a
  UI-only type the Shared project cannot see, so this class is the `EventInfo` counterpart, "written
  once, so the organizer create pages pick their default event the same way".
  `[Rubric §15, Best Practices & Code Quality]` assesses duplication of logic that must stay in step:
  five create pages share one selection rule instead of five copies of the same lambdas.
  `[Rubric §18, UI Architecture]` assesses whether pages carry domain rules; here the rule stays in
  `CurrentEventSelector` and the pages only ask for an id.
- **Walkthrough**: one member.
  - `SelectCurrentOrNextId(IReadOnlyDictionary<EventIdentifierType, EventInfo>? events, DateTime utcNow)`: returns `null` when `events` is `null`, which the parameter doc
    defines as "the lookup failed"; otherwise passes `events.Values` with
    `e => e.StartDate`, `e => e.EndDate` and `e => e.TimeZone` and `utcNow` to `SelectCurrentOrNext`
    and returns the selected event's `Id`, or `null` when there is no event to pick.
- **Why it's built this way**: the instant is a parameter, not read inside, so the clock stays with the
  caller (each page passes `TimeProvider.GetUtcNow().UtcDateTime`) and a test can pin it. Accepting a
  `null` lookup lets a page call it straight on a failed read and get "no default" instead of a guard
  at every call site.
- **Where it's used**: five organizer create pages.
  [ActivityCreate](#activitycreate), [PartnerCreate](#partnercreate), [RoomCreate](#roomcreate) and
  [SponsorCreate](#sponsorcreate) assign it with `??=`, so it
  fills the event only when nothing preset one; [SessionCreate](#sessioncreate) pattern-matches the
  result. Each passes the dictionary it read
  from [IEventLookupService](#ieventlookupservice).

### SpeakerInfo

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/ISpeakerLookupService.cs` · Level 0 · record

- **What it is**: the speaker-side lookup projection, two fields wide: `Id` and `FullName`. It is what
  the session pages index when they hold a speaker id and must render a name.
- **Depends on**: no first-party types. `SpeakerIdentifierType` is `System.Guid` in this module
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`).
  Every other Conference alias is `int` except `SessionAssetIdentifierType`, also a GUID. Speaker ids
  are client-assigned (BR-61): the Sessionize id for an imported speaker, a new GUID otherwise.
- **Concept**: the UI lookup projection introduced by [CategoryItemInfo](#categoryiteminfo); see there
  for the mechanism and the reason a page pre-loads a dictionary. `[Rubric §18, UI Architecture]`.
- **Walkthrough**: a positional record with two members and no body;
  it is filled member for member from the speaker DTO in
  [SpeakerLookupService](#speakerlookupservice)'s `BuildLookup`.
- **Where it's used**: returned as the dictionary value of
  [ISpeakerLookupService.GetAllAsync](#ispeakerlookupservice), which the organizer and public session
  pages read to put names on speaker ids.
- **Caveats / not-in-source**: the name is reused. A separate, unrelated `SpeakerInfo` record exists in
  the Conference application layer for AI session scoring, documented as
  [SpeakerInfo](group-18-conference-application.md#speakerinfo). They share only a name; the
  namespaces keep them apart.

### SpeakerDetailLookups

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/ISpeakerDetailLookupService.cs` · Level 1 · record

- **What it is**: the two display lookups the speaker detail page needs to label what it shows for a
  speaker, gathered into one record: every category item by id, each carrying its category's title for
  grouping, and the text of every question by id. Neither is narrowed to one speaker (the record's doc
  comment describes only the use the page makes of them), so the page keeps the same value whichever
  speaker it shows.
- **Depends on**: [CategoryItemInfo](#categoryiteminfo) as the value type of its first dictionary, plus
  the `CategoryItemIdentifierType` and `QuestionIdentifierType` aliases. BCL `IReadOnlyDictionary`.
- **Concept introduced, the composite lookup bundle.** `[Rubric §19, State Management]` (assesses how
  many independent pieces of loaded state a component has to track and invalidate). The interface's
  doc comment states the problem it removes: a page that issues each load itself carries a nullable
  cache and a failure branch for each. One call answering with one `Result<T>` leaves the page a
  single point of failure to report and a single cache to check. `[Rubric §1, SOLID]`: the bundle is
  what lets the composite interface stay at one method with one named return value.
- **Walkthrough**: a positional record with two dictionary members and no body.
  - `CategoryItems`:
    `IReadOnlyDictionary<CategoryItemIdentifierType, CategoryItemInfo>`, for the category panel, which
    names the assigned items from it and offers the unassigned ones in its add picker.
    There is no separate category-title dictionary: each [CategoryItemInfo](#categoryiteminfo) value
    already carries its `CategoryId` and `CategoryTitle`, so the panel groups and labels from this one
    dictionary.
  - `QuestionTexts`: `IReadOnlyDictionary<QuestionIdentifierType, string>`, for the answers
    section.
- **Why it's built this way**: the two sources keep their own services because other pages share
  them; [SpeakerDetailLookupService](#speakerdetaillookupservice) only composes them, reporting the
  first failure in item, question order so the caller
  reports one error instead of branching twice. The two reads themselves run side by side under
  one `Task.WhenAll`.
- **Where it's used**: [SpeakerDetail](#speakerdetail) holds exactly one nullable field of this type,
  `_lookups` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerDetail.razor.cs`),
  loads it in `OnRecordLoadedAsync` when it is still null, and reads `QuestionTexts` in
  `GetQuestionText`, falling back to the raw id when a question is missing. `CategoryItems` is handed
  down to [SpeakerCategoryItemsPanel](#speakercategoryitemspanel) as its `CategoryItems` parameter, and
  the panel reads each item's `CategoryId` for the grouping and its `CategoryTitle` for the group
  heading.

### VenueMapLinks

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Events/VenueMapLinks.cs` · Level 1 · internal static class

- **What it is**: a small, stateless helper that decides how a stored venue map URL should render: as an
  embedded iframe, or as a plain external link. It also builds the fallback search link.
- **Depends on**: [HttpsUrl](group-08-auth.md#httpsurl) from `MMCA.Common.Shared.Http` for the scheme
  check. Externals: `System.Uri` and `System.StringComparer`.
- **Concept introduced, an allow-list of embeddable hosts.** `IsGoogleMapsEmbed` only
  returns true for an `https` URL whose host is in the fixed `EmbedHosts` array (`www.google.com`,
  `google.com`, `maps.google.com`) and whose path starts with `/maps/embed`, or starts with `/maps` and
  carries an `output=embed` query parameter. The in-code comment ties this directly to the page's CSP:
  the `frame-src` directive (`BlazorCsp:FrameSources` in the UI.Web host's `appsettings.json`) has to allow
  exactly these origins, so the allow-list here and the CSP origin list are two places that encode the same
  decision. `[Rubric §26, Front-End Security]` assesses exactly this: an arbitrary stored URL is never
  framed, only a URL from a host both this check and the CSP agree on.
- **Walkthrough**
  - `IsGoogleMapsEmbed` parses the URL, rejects anything the shared
    `HttpsUrl.IsAbsoluteHttps` check refuses or whose host is not on `EmbedHosts`,
    then accepts a path starting with `/maps/embed` outright, or one starting with `/maps` whose query
    string carries the pair `output=embed`. Host, path and pair all compare case-insensitively.
  - `BuildSearchUrl` builds a plain (non-embed) Google Maps search URL from a venue address,
    `Uri.EscapeDataString`-encoding the trimmed address, or returns `null` when the address is blank.
- **Why it's built this way**: a Google Maps embed URL only renders correctly inside an iframe (Google
  refuses to open it as a page directly), so the venue detail page needs to know, from the stored URL
  alone, which rendering the value calls for, without ever framing a URL from a host that was not agreed
  on in advance.
- **Where it's used**: [`PublicEventDetail`](#publiceventdetail)'s markup calls `IsGoogleMapsEmbed` to
  decide between the expand/collapse map toggle and a plain external link to the stored URL, and
  `BuildSearchUrl` to render an "open in Google Maps" fallback link beside the toggle when the event
  has a venue address
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Events/PublicEventDetail.razor`).
  `VenueMapLinksTests` covers both methods
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Public/VenueMapLinksTests.cs`).

### ISpeakerDetailLookupService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/ISpeakerDetailLookupService.cs` · Level 3 · interface

- **What it is**: a one-method composite lookup contract for the speaker detail page. One call gathers
  the two display lookups that page needs: the category items (each carrying its category's title) and
  the question texts, both keyed by id. It takes no speaker id, because neither lookup is specific to
  one speaker. The file also declares the payload record
  [SpeakerDetailLookups](#speakerdetaillookups).
- **Depends on**: [SpeakerDetailLookups](#speakerdetaillookups) (the gathered shape),
  [CategoryItemInfo](#categoryiteminfo) (carried inside it), the `CategoryItemIdentifierType` /
  `QuestionIdentifierType` aliases, and
  [Result](group-01-result-error-handling.md#result) from `MMCA.Common.Shared.Abstractions`.
- **Concept introduced, the composite lookup that collapses a page's failure branches.** The two
  underlying lookups already exist as separate services, each shared with other pages. What this
  contract adds is *aggregation of the outcome*: the doc comment names the shape it avoids, a page
  that issues its loads itself and carries a nullable cache with a failure branch for each. Gathering them behind one
  `Task<Result<SpeakerDetailLookups>>` gives the page a single point of failure to report and a single
  cache field to check. `[Rubric §18, UI Architecture]` assesses whether page code-behind stays a
  rendering concern rather than an orchestration one; here the orchestration moved down into a service
  and the page keeps one `if`. `[Rubric §15, Best Practices & Code Quality]` assesses the cost of adding a third
  lookup later: it becomes one more member on the record plus one more step in the implementation, and
  no new branch on the page. The railway convention itself is taught at
  [Result](group-01-result-error-handling.md#result), and the UI-side branching helpers live on
  [ResultUiExtensions](group-15-common-ui-framework.md#resultuiextensions).
- **Walkthrough**: one member.
  - `GetAllAsync(CancellationToken cancellationToken = default)`:
    returns `Task<Result<SpeakerDetailLookups>>`. The contract states the failure rule explicitly, a
    failure in either of the two loads fails the whole call,
    returning the first failure encountered, and names the
    token's meaning, cancelled when the calling page is disposed.
- **Why it's built this way**: the two sources stay independent services because other pages consume
  them individually; only the *composition* is speaker-detail-specific, so only the composition gets a
  new type. The implementation returns the first failure in item, question order, which is
  what makes "one error to report" true rather than aspirational
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/SpeakerDetailLookupService.cs`).
- **Where it's used**: implemented by [SpeakerDetailLookupService](#speakerdetaillookupservice),
  registered scoped in the Conference UI composition root under a comment that repeats the rationale
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`; that
  comment says "three lookups" while the implementation composes two), and
  injected into exactly one page, [SpeakerDetail](#speakerdetail)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerDetail.razor.cs`).

### ISpeakerLookupService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/ISpeakerLookupService.cs` · Level 3 · interface

- **What it is**: the speaker display-enrichment contract. One call returns a speaker-keyed dictionary
  of [SpeakerInfo](#speakerinfo) so a grid or detail page can turn the speaker ids on a session into
  names without a request per row. The same file declares
  the [SpeakerInfo](#speakerinfo) record it emits.
- **Depends on**: [SpeakerInfo](#speakerinfo), the `SpeakerIdentifierType` alias, and
  [Result](group-01-result-error-handling.md#result).
- **Concept**: the bulk-then-index lookup, the same shape as
  [ICategoryItemLookupService](#icategoryitemlookupservice) and
  [IEventLookupService](#ieventlookupservice): fetch one flat collection once, project it into a
  dictionary keyed by id, and let every consuming row do an O(1) `TryGetValue` instead of a fetch.
  `[Rubric §23, Front-End Performance]` assesses whether the front end avoids per-row network work; this
  contract is the shape that makes that possible. `[Rubric §18, UI Architecture]` assesses whether pages
  talk to typed services rather than raw HTTP; the page sees one method and no URL.
- **Walkthrough**: two members.
  - `GetAllAsync(CancellationToken cancellationToken = default)` returning
    `Task<Result<IReadOnlyDictionary<SpeakerIdentifierType, SpeakerInfo>>>`. The `Result` wrapper is what distinguishes this from a naive
    dictionary-returning helper: a transport fault or a failed response arrives as a failure the page can
    render, never as an empty dictionary that would look like "this event has no speakers".
  - `void Invalidate()`: drops the implementation's memoized lookup so the
    next `GetAllAsync` refetches. Its doc comment names the callers: the write services, after a
    successful create, update or delete ([SpeakerService](#speakerservice)) or Sessionize refresh
    ([EventService](#eventservice)). That makes the contract stateful: a consumer may get a cached
    answer, and a writer has a way to evict it.
- **Why it's built this way**: the enrichment payload is deliberately narrower than
  [SpeakerDTO](group-17-conference-domain.md#speakerdto), just id and full name, so a change to the transport DTO that does not touch those two
  fields never reaches the consuming pages.
- **Where it's used**: implemented by [SpeakerLookupService](#speakerlookupservice) and registered
  scoped
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`). Four pages
  inject it: [SessionList](#sessionlist), [SessionDetail](#sessiondetail), which passes it to the
  constructor of its [SessionLookups](#sessionlookups) helper,
  [PublicSessionList](#publicsessionlist), which passes it to
  [PublicSessionEventCatalog](#publicsessioneventcatalog)`.LoadAsync`, and
  [PublicSessionDetail](#publicsessiondetail). [SpeakerService](#speakerservice) and
  [EventService](#eventservice) take it only to call `Invalidate()`.

### ISpeakerDashboardUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/ISpeakerDashboardUIService.cs` · Level 3 · interface

- **What it is**: a bespoke, non-CRUD UI-service contract for a speaker's personalized dashboard: the
  sessions the speaker presents, the bookmark counts for those sessions in one batched read, and
  per-session feedback. It does not extend
  [`IEntityService<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype);
  it is its own read-only interface over the Conference contracts and `Result<T>`.
- **Depends on**: [SessionDTO](group-17-conference-domain.md#sessiondto) and
  [SessionFeedbackDTO](group-17-conference-domain.md#sessionfeedbackdto),
  [Result](group-01-result-error-handling.md#result), the `SpeakerIdentifierType`
  alias (a `Guid` in this module) and `SessionIdentifierType`.
- **Concept introduced, a cache-bypassing personalized read.** `[Rubric §23, Front-End Performance]`
  and `[Rubric §19, State Management]` (assess how the front end balances shared caching against
  read-your-writes freshness for a personalized view). The doc comment on `GetSpeakerSessionsAsync` is explicit and load-bearing: this read is fetched fresh,
  bypassing the shared sessions output cache, so a just-made speaker assignment is reflected
  immediately. Without the bypass, a read-populate-after-evict race on the output cache could leave a
  freshly assigned speaker seeing "no sessions". The contract, not just the implementation, is where
  that decision is written down; the implementation honors it with a unique `_=` cache-bust query
  parameter that makes this one read a guaranteed miss while public list reads keep their cache. The
  other two methods carry no such parameter.
- **Walkthrough**: three read methods, each taking the `SpeakerIdentifierType` first.
  - `GetSpeakerSessionsAsync(speakerId, ct)`: returns
    `Task<Result<IReadOnlyList<SessionDTO>>>`, the speaker's sessions, uncached. A speaker is not a
    privileged reader, so the server returns only the publicly visible ones (BR-49). The implementation
    filters server-side on the virtual `SpeakerId` key with a page size of 100 and no child
    collections.
  - `GetSessionBookmarkCountsAsync(speakerId, sessionIds, ct)`:
    returns `Task<Result<IReadOnlyDictionary<SessionIdentifierType, int>>>`, the
    active bookmark counts in a single request. The doc comment records that the dashboard
    never fans out per session, that only sessions assigned to the speaker come back, and that sessions
    with no bookmarks map to 0. It is the only bookmark-count member: there is no single-session
    variant on the contract. That is the `[Rubric §12, Performance & Scalability]` point in one
    signature: an N+1 of HTTP calls collapsed into one.
  - `GetSessionFeedbackAsync(speakerId, sessionId, ct)`:
    returns `Task<Result<SessionFeedbackDTO>>`, the average ratings and the text responses. A session
    with no attendee feedback comes back as a success whose `Ratings` and `TextResponses` are both
    empty. The doc comment says that state arrives as an
    [ErrorType](group-01-result-error-handling.md#errortype)`.NotFound` failure, but the server's
    `GetSessionFeedbackHandler` returns `NotFound` only when the session itself does not exist.
- **Why it's built this way**: keeping these on a dedicated interface, rather than folding them into
  [ISessionUIService](#isessionuiservice), isolates the cache-bypass semantics to the personalized
  surface and keeps the generic session CRUD cache-friendly. Every method takes the speaker id
  explicitly, but only the feedback read is an ownership check `[Rubric §11, Security]`:
  [SpeakerSessionsController](group-20-conference-api-grpc.md#speakersessionscontroller) answers it only
  for the Organizer role or a caller whose `speaker_id` claim matches the route. The other two are
  anonymous reads of public data that the speaker id narrows.
- **Where it's used**: implemented by [SpeakerDashboardService](#speakerdashboardservice)
  and registered explicitly in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs` (an
  explicit `AddScoped` because it is not an `IEntityService<,>` and the assembly scan would not find
  it); injected into [SpeakerDashboard](#speakerdashboard)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerDashboard.razor.cs`),
  which calls all three methods.

### ISpeakerUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/ISpeakerUIService.cs` · Level 4 · interface

- **What it is**: the UI-service contract for the `speakers` resource, extending generic CRUD with two
  user-linking operations.
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  bound to [SpeakerDTO](group-17-conference-domain.md#speakerdto),
  [Result](group-01-result-error-handling.md#result), and the
  `SpeakerIdentifierType` / `UserIdentifierType` aliases (the second is Identity's id, carried here as
  a plain scalar rather than as a user type).
- **Concept**: `[Rubric §9, API & Contract Design]`, state-transition verbs over generic update, the
  same rationale as [IEventUIService](#ieventuiservice). Linking a speaker to a user account is a
  distinct operation, not a field edit, so it gets `LinkUserAsync` / `UnlinkUserAsync`.
  `[Rubric §7, Microservices Readiness]` assesses whether cross-module consistency travels over
  decoupled edges: the UI issues one call against Conference, and the Identity side of the association
  is reconciled asynchronously by the `SpeakerLinkedToUser` / `SpeakerUnlinkedFromUser` integration
  events, so this contract deliberately says nothing about Identity.
  `[Rubric §18, UI Architecture]`.
- **Walkthrough**: two added members, both returning [Result](group-01-result-error-handling.md#result).
  - `LinkUserAsync(SpeakerIdentifierType speakerId, UserIdentifierType userId, CancellationToken)`.
  - `UnlinkUserAsync(SpeakerIdentifierType speakerId, CancellationToken)`;
    unlink needs only the speaker id, because the association is single-valued from the speaker's side.
- **Why it's built this way**: a valueless `Result` is the right return shape for a confirm-only call.
  There is no payload worth deserializing, but a failure still carries the server's errors and their
  [ErrorType](group-01-result-error-handling.md#errortype). The one caller,
  [SpeakerDetail](#speakerdetail), does not read them: it shows one fixed message for any failed link
  and another for any failed unlink.
- **Where it's used**: implemented by [SpeakerService](#speakerservice); injected into
  [SpeakerList](#speakerlist), [SpeakerDetail](#speakerdetail) (the only page that calls the two link
  members), [SpeakerCreate](#speakercreate), [SpeakerDashboard](#speakerdashboard) and
  [SpeakerQr](#speakerqr) under `Pages/Speakers/`, and into the public
  speaker pages ([PublicSpeakerList](#publicspeakerlist), [PublicSpeakerDetail](#publicspeakerdetail))
  under `Pages/Public/Speakers/`.

### SpeakerDashboardService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/SpeakerDashboardService.cs` · Level 5 · class (sealed)

- **What it is**: the bespoke authenticated HTTP service behind the speaker's own dashboard. It exposes
  three speaker-scoped reads: the sessions this speaker presents, how many attendees bookmarked each of
  those sessions (one batched read), and the aggregated feedback for a session. It extends
  [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase) directly rather
  than the CRUD base, and implements [`ISpeakerDashboardUIService`](#ispeakerdashboarduiservice).
- **Depends on**: [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase)
  for its protected `SendRequestAsync<T>` dispatch
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs`),
  which runs the call through the shared static Polly `RetryPolicy` inside
  [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor) and reads the answer with
  [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader);
  [`PagedCollectionResult<T>`](group-01-result-error-handling.md#pagedcollectionresultt);
  [`SessionDTO`](group-17-conference-domain.md#sessiondto) and
  [`SessionFeedbackDTO`](group-17-conference-domain.md#sessionfeedbackdto);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice); the
  `SpeakerIdentifierType` / `SessionIdentifierType` aliases; BCL `IHttpClientFactory`,
  `CultureInfo.InvariantCulture`, `Guid`.
- **Concept introduced, the server-filtered, cache-bypassing dashboard read.** These are computed,
  speaker-scoped reads, not an entity surface, so the class drops to the thinner authenticated base and
  hand-builds each request. Two mechanisms inside `GetSpeakerSessionsAsync` are load-bearing, and the
  inline comment block explains both.
  - **Filter on the server, not in memory.** The URL sends `filters[SpeakerId].operator=equals` and
    `filters[SpeakerId].value={speakerId}`, a *virtual* filter key.
    `Session` has no `SpeakerId` column, so
    [`SessionsController`](group-20-conference-api-grpc.md#sessionscontroller) removes the key from the
    filter dictionary, parses it with `TryParse` under the invariant culture, and turns it into an
    `Id IN (...)` filter over the session ids it first reads from the `SessionSpeaker` rows, before ANDing
    that with the public-session specification, which applies
    to every caller who is not a privileged reader
    (`BuildPagedSessionSpecificationAsync` in `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionsController.cs`). The request also asks for `includeFKs=false&includeChildren=false` and caps
    the page at `MaxSpeakerSessions = 100`. The comment names the alternative this avoids: fetching the
    whole catalog with every child collection and filtering in memory, uncached, on every dashboard load.
    `[Rubric §12, Performance & Scalability]` (assesses whether work happens where the data is; the
    predicate and the paging both run in the database) and `[Rubric §23, Front-End Performance]`
    (assesses payload size on the wire; the dashboard renders no child collections, so it asks for none).
  - **A deliberate cache bust.** A unique `_={Guid:N}` query parameter makes this one read a guaranteed
    miss against the shared output cache, whose sessions policy varies its key by every query-string
    parameter. The reason is a read-populate-after-evict race: a read that began before a session assignment
    can populate the cache *after* the assignment's eviction fired, so the cached list lags an assignment
    the speaker must see at once. Public and anonymous list reads keep their caching. `[Rubric §19, State Management]` (assesses how the UI keeps
    what it shows consistent with the server, and at what cost).
  The bookmark counts are produced server-side from the **Engagement** service across the gRPC boundary
  ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html)); the UI sees only this one
  typed contract, which is what lets Engagement move without touching this file.
  `[Rubric §7, Microservices Readiness]`.
- **Walkthrough**
  - `MaxSpeakerSessions = 100`: an upper bound, on the stated reasoning
    that a conference speaker presents a handful of sessions.
  - `GetSpeakerSessionsAsync(speakerId, ct)` mints the cache bust, builds the paged URL with `string.Create(CultureInfo.InvariantCulture, ...)` sorted
    `StartsAt asc`, dispatches through the private `SendGetRequestAsync<T>` into a
    [`PagedCollectionResult<SessionDTO>`](group-01-result-error-handling.md#pagedcollectionresultt)
    because the paged endpoint answers with an envelope rather than a bare array, then `Map`s
    the envelope to the item list, substituting an empty list for a null `Items`. `Map` runs only
    on success and a failure passes through untouched, which is what makes the one-line projection safe.
  - `GetSessionBookmarkCountsAsync(speakerId, sessionIds, ct)` is
    the one bookmark read; there is no per-session count method. It short-circuits an empty id list into
    a successful empty dictionary with no round trip, joins one repeated `sessionIds=`
    parameter per id onto `speakers/{speakerId}/sessions/bookmarks/counts`, and maps the
    concrete `Dictionary` up to the read-only interface the caller declares. One request for a
    whole grid instead of one per row. This read is not cache-busted: the endpoint is output-cached
    under the 60-second `BookmarkCountsCache` policy.
  - `GetSessionFeedbackAsync(speakerId, sessionId, ct)` GETs
    `speakers/{speakerId}/sessions/{sessionId}/feedback`. A session nobody has rated or commented on
    answers 200 with empty `Ratings` and `TextResponses`, which the page renders as its "none" text.
    The doc comment describes that state as an `ErrorType.NotFound` failure, but the server's
    `GetSessionFeedbackHandler` answers `NotFound` only for a session that does not exist. The page
    checks `IsNotFound()` and raises no toast for it, while any other failure does raise one.
  - `SendGetRequestAsync<T>(url, ct)` is the GET adapter every read
    goes through. It is one expression that hands a relative-URI `GetAsync` to the inherited
    `SendRequestAsync<T>`, and its doc comment calls it exactly that, a GET shorthand that
    adds nothing of its own. The base does the rest: it opens the authenticated client, runs
    the GET through the Polly `RetryPolicy`, and turns the response into a `Result<T>` with
    [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader), all inside
    [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor)`.ExecuteAsync`.
  - Every number in a URL is formatted under `CultureInfo.InvariantCulture`; the counts URL interpolates
    `speakerId` directly, which is safe because it is a GUID. Nothing here decides who may read what:
    `[Rubric §11, Security]` (assesses whether authorization is enforced on the server).
    [`SpeakerSessionsController`](group-20-conference-api-grpc.md#speakersessionscontroller) forbids the
    feedback read to anyone but an Organizer or the speaker named in the route. The counts endpoint is
    anonymous, and its handler counts only sessions that are assigned to that speaker and, for a caller
    who is not a privileged reader, publicly visible.
- **Why it's built this way**: aggregate dashboard reads fit neither the entity-CRUD nor the lookup
  shape, so they get their own narrow service. The cache bust trades one extra origin fetch for
  correctness on a surface where staleness is unacceptable, while the anonymous public list keeps
  its output cache.
- **Where it's used**: registered explicitly as [`ISpeakerDashboardUIService`](#ispeakerdashboarduiservice)
  in `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`, and injected
  into [`SpeakerDashboard`](#speakerdashboard), the "Speaker Dashboard" page at `/speaker/dashboard`
  (`Pages/Speakers/SpeakerDashboard.razor.cs`). `SpeakerDashboardServiceTests` covers it
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Services/SpeakerDashboardServiceTests.cs`).
- **Caveats / not-in-source**: the 100-session page cap is an
  upper bound, not a paging mechanism: a speaker with more sessions would silently see only the first
  100.

### SpeakerDetailLookupService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/SpeakerDetailLookupService.cs` · Level 5 · class (sealed)

- **What it is**: a composite read service that gathers the two display lookups the speaker detail
  page needs (the category items a speaker can be tagged with, each carrying its category's title, and
  the text of every question) behind one call, answering with a single
  [`Result`](group-01-result-error-handling.md#result) that carries either both or the first failure. It implements
  [`ISpeakerDetailLookupService`](#ispeakerdetaillookupservice) and its success value is the
  [`SpeakerDetailLookups`](#speakerdetaillookups) record.
- **Depends on**: two services injected through the primary constructor:
  [`ICategoryItemLookupService`](#icategoryitemlookupservice) (implemented by
  [`CategoryItemLookupService`](#categoryitemlookupservice)) and
  [`IQuestionUIService`](#iquestionuiservice), the latter a plain
  [`IEntityService<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  CRUD contract. Also
  [`Result`](group-01-result-error-handling.md#result) with its `Map`
  and `TryGetValue` members
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Result.cs`),
  [`CategoryItemInfo`](#categoryiteminfo) and
  [`QuestionDTO`](group-17-conference-domain.md#questiondto).
- **Concept introduced, the composite lookup service**. Most Conference pages load their reference data
  one service at a time, and every extra load costs the page a nullable cache field, a call site and a
  failure branch. A composite lookup collapses that into one interface, one call, one value object and
  one failure branch. The load-bearing detail is that it **composes, it does not replace**: each
  underlying lookup keeps its own service because other pages use them independently, and this class
  holds no state and no cache of its own (it declares nothing but
  the two injected dependencies). It also reads nothing it does not need: category titles get no read
  of their own, because each [`CategoryItemInfo`](#categoryiteminfo) already carries its
  `CategoryTitle` from the item lookup's memoized categories read, as the class summary states. `[Rubric §1, SOLID]` (assesses whether a type has one reason
  to change): the page's job is rendering, and the gathering of its reference data lives in one
  substitutable class, so a third lookup is a change here rather than a third branch in the page.
  `[Rubric §18, UI Architecture]` (assesses how presentation is layered above data access): the page
  depends on one narrow interface instead of two. `[Rubric §2, Design Patterns]` (assesses whether a
  recognized pattern is applied where it earns its keep): this is a facade over two collaborators,
  deliberately thin enough that it adds no behavior beyond running the reads together and choosing
  which failure to report.
- **Walkthrough** (one method)
  - `GetAllAsync(cancellationToken)` starts both reads before awaiting either:
    `categoryItemLookupService.GetAllAsync(cancellationToken)` and
    `questionService.GetAllAsync(cancellationToken: cancellationToken)`, then
    `await Task.WhenAll(itemsTask, questionsTask)`. The inline comment states why: the
    reads are independent, so they run side by side, and awaiting them afterwards in a fixed order keeps
    the first-failure precedence. The named argument on the entity-service call is required because
    the contract's first two parameters are the `includeFKs` and `includeChildren` flags
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Interfaces/IEntityService.cs`), so
    the call takes both defaults and asks only for the flat rows.
  - The category items are inspected first: `await itemsTask`, unwrap with
    `Result<T>.TryGetValue`, and on failure re-wrap the errors into a failure of the composite type,
    `Result.Failure<SpeakerDetailLookups>(itemsResult.Errors)`, so the error list travels
    intact and nothing is invented at this layer.
  - The questions are last, so they need no early return: `await questionsTask`, then
    `questionsResult.Map(...)` either projects the success value or passes the errors through
    unchanged.
  - The projection builds the [`SpeakerDetailLookups`](#speakerdetaillookups) record. The
    category-item dictionary arrives already keyed from
    [`ICategoryItemLookupService`](#icategoryitemlookupservice)
    and passes through as is, while the questions are a list indexed here:
    `questions.ToDictionary(q => q.Id, q => q.QuestionText)`. That projection keeps only the
    single display string the page renders, so the DTO does not travel further into the UI.
- **Why it's built this way**: the two loads are a set, not two independent concerns, because the
  page needs both to name the ids it holds: the category items for its category panel and the question
  texts for its answers section. Making
  them one call means one place decides the order and one place decides what a partial failure means,
  and here that decision is strict: a failure in either of them fails the whole call. Returning
  [`Result`](group-01-result-error-handling.md#result) rather than throwing follows the framework-wide
  error contract ([ADR-013](https://ivanball.github.io/docs/adr/013-result-pattern.html)).
- **Where it's used**: registered explicitly rather than by the entity-service scan, because it
  implements no `IEntityService<,>`:
  `services.AddScoped<ISpeakerDetailLookupService, SpeakerDetailLookupService>()`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`). Its one
  consumer is [`SpeakerDetail`](#speakerdetail)
  (`Pages/Speakers/SpeakerDetail.razor.cs`), which holds the value in the nullable field `_lookups` for
  the life of the page, calls the service from `OnRecordLoadedAsync` when that field is
  still null, toasts a failure and stops there (the speaker's sessions are then not loaded), renders
  `QuestionTexts` through `GetQuestionText` and hands `CategoryItems` to
  [`SpeakerCategoryItemsPanel`](#speakercategoryitemspanel), which groups by and labels from each
  item's own `CategoryId` and `CategoryTitle`. The class has its own tests
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Services/Speakers/SpeakerDetailLookupServiceTests.cs`),
  which pin that the question read is issued before the item read completes, that the item failure
  wins when both fail, and that the items keep their category titles when both succeed. The interface is also what
  [`SpeakerDetailTests`](group-29-testing-infrastructure.md#per-project-test-rollup) mocks
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Speakers/SpeakerDetailTests.cs`),
  which is the practical payoff of the facade: one `Mock<ISpeakerDetailLookupService>` stands in for
  both collaborators. `[Rubric §14, Testability]` (assesses whether collaborators can be substituted
  at a narrow boundary).
- **Caveats / not-in-source**: the two loads run concurrently under one `Task.WhenAll`, so
  the page waits for the longer of the two round trips rather than their sum. `[Rubric §23,
  Front-End Performance]` (assesses how much latency the first render waits on). The consequence of
  running them together is that both requests are always made: a category-item failure does not
  save the question call, it only decides which error is reported, and the page still reports one
  cause even when both are broken. `ToDictionary` throws on duplicate keys and nothing
  here guards that; uniqueness comes from the server, since the key is the entity primary key. The
  registration comment above `AddScoped` speaks of "the three lookups that page needs together";
  the class composes two. Nothing in this class caches: the
  "cached for the life of the page" behavior is the page's own null check on its field, and the
  category items are memoized by their own lookup service.

### SpeakerLookupService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/SpeakerLookupService.cs` · Level 6 · class (sealed)

- **What it is**: a read service that fetches every speaker and builds a speaker-keyed lookup
  dictionary (`SpeakerIdentifierType` to [`SpeakerInfo`](#speakerinfo)), so pages holding raw speaker ids
  can render display names. It memoizes that
  lookup per DI scope for five minutes and drops the memo on every
  identity transition. It implements [`ISpeakerLookupService`](#ispeakerlookupservice) and
  [`IIdentityTransitionParticipant`](group-15-common-ui-framework.md#iidentitytransitionparticipant).
- **Depends on**: [`SpeakerInfo`](#speakerinfo), the two-field projection it emits;
  [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) as the wire shape;
  [`PagedCollectionResult<T>`](group-01-result-error-handling.md#pagedcollectionresultt);
  [`PagedReadAll`](group-15-common-ui-framework.md#pagedreadall) for the page loop and the page URL;
  [`IdempotentReadRetry`](group-15-common-ui-framework.md#idempotentreadretry) for the GET;
  [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor) and
  [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader); BCL `IHttpClientFactory`.
  [`ScopedMemo<T>`](group-15-common-ui-framework.md#scopedmemot) holds the per-scope memo, and BCL `TimeProvider` is handed to it as the clock for the memo's
  expiry.
  [`IIdentityTransitionParticipant`](group-15-common-ui-framework.md#iidentitytransitionparticipant)
  and [`IdentityTransition`](group-15-common-ui-framework.md#identitytransition) from
  `MMCA.Common.UI.Services.Auth.Transitions`.
  Note what is **absent**: the primary constructor takes only `IHttpClientFactory` and `TimeProvider`, with no
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice) and no
  [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase) base. The class
  attaches no token itself; the named client's
  [`AuthDelegatingHandler`](group-15-common-ui-framework.md#authdelegatinghandler) adds the bearer its own
  storage holds, if any. It still gets that base's Polly retry, but by composition:
  `IdempotentReadRetry.Policy` is the same `AuthenticatedServiceBase.SharedRetryPolicy` object
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/IdempotentReadRetry.cs`).
- **Concept introduced, the client-side denormalizing lookup.** Session and event pages hold speaker
  *ids* but must show speaker *names*. Rather than issue one fetch per referenced speaker, this service
  pulls the whole speaker set in a short run of 500-row pages and hands back an in-memory dictionary the
  page indexes locally; the doc comment states exactly that use.
  The second idea is the **per-scope single-flight memo**, the same shape as
  [`EventLookupService`](#eventlookupservice), and the class remarks give the reasons. The memo is
  the framework's [`ScopedMemo<T>`](group-15-common-ui-framework.md#scopedmemot), held in one field
  (`_memo`): concurrent callers in one scope share one in-flight fetch and only a successful
  read is kept. The public session list and detail pages both read the full speaker
  list, so without the memo an attendee moving between them on conference day would pay one identical
  read per navigation, each counted against the gateway's per-client-IP window that a whole venue Wi-Fi
  shares. It is per scope rather than per process because the payload is
  role-dependent (BR-239: a privileged caller sees speakers the public projection hides), so it must
  never be shared across users. For the same reason the memo must not outlive the account it
  was read under, so the service also joins the identity-transition fan-out and drops the memo on
  sign-in, sign-out and a session ended on the server. `[Rubric §26, Front-End Security]`
  (assesses that a wider audience's data never answers a narrower one).
  `[Rubric §23, Front-End Performance]` (assesses whether a view avoids N per-item round trips; one paged
  sweep serves a whole grid). `[Rubric §9, API & Contract Design]` shows up in the URL
  `PagedReadAll.LookupPageUrl` builds: `speakers/paged?...&pageSize=500&sortColumn=Id&sortDirection=asc&includeFKs=false&includeChildren=false`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/PagedReadAll.cs`). The stable id
  order keeps consecutive pages from skipping or repeating a row, and the two `include` flags ask for the
  flat rows only, so the bulk read stays cheap on both ends. The dictionary is keyed by the identifier
  alias rather than a bare primitive, which is what makes a wrong-id lookup a compile error
  ([ADR-048](https://ivanball.github.io/docs/adr/048-primitive-identifier-type-aliases.html)).
- **Walkthrough**
  - `GetAllAsync(ct)` is a memo front, not the fetch itself: one
    expression returning `_memo.GetAsync(cancellationToken)`. The memo reuses an in-flight fetch
    (single-flight) or a completed one still inside its time-to-live, and otherwise starts a new fetch
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/ScopedMemo.cs`). The shared
    fetch runs WITHOUT the caller's token; a cancelable caller token is applied with
    `entry.WaitAsync(token)` instead, so a page disposing mid-load abandons only its
    own await and never cancels the fetch other callers share.
  - `Invalidate()` forwards to `_memo.Invalidate()`, which bumps a
    generation counter and drops the cached entry; an in-flight fetch completes unobserved.
    The memo stamps the expiry only when the `Result` succeeded and the
    generation is still current, so a faulted, canceled or failed read expires
    at once and a fetch a write superseded cannot stamp the entry that replaced it. `CacheTtl` is five
    minutes, matched to the server's "SpeakersCache" output-cache policy; a privileged reader bypasses that server cache, which is why the write services call
    `Invalidate`.
  - `OnIdentityTransitionAsync(transition, ct)` is the
    [`IIdentityTransitionParticipant`](group-15-common-ui-framework.md#iidentitytransitionparticipant)
    hook: whatever the [`IdentityTransition`](group-15-common-ui-framework.md#identitytransition), it calls
    `_memo.Invalidate()` and returns a completed task, ignoring the token because dropping the memo does
    not wait. The doc comment gives the reason: the lookup was read under the previous
    account's audience and a privileged projection is wider than the public one, and the call is safe
    off the renderer's thread because `ScopedMemo<T>.Invalidate` is lock-guarded. The
    framework's [`IdentityTransitionRunner`](group-15-common-ui-framework.md#identitytransitionrunner)
    invokes it in turn with the other registered participants
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/Transitions/IdentityTransitionRunner.cs`).
  - `FetchAsync(httpClientFactory)` is a private static the memo calls with no caller token. The
    inline comment names why it pages: the GET-all endpoint ignores
    `pageSize` and returns at most the API's maximum page size (the paging metadata still reports the
    full count). It hands
    [`PagedReadAll`](group-15-common-ui-framework.md#pagedreadall)`.ReadAllAsync` a per-page delegate, every token argument `CancellationToken.None`. Each page runs inside
    [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor)`.ExecuteAsync`, so
    a dead network becomes a transport failure rather than a thrown exception. The delegate resolves the
    named `"APIClient"` client from the factory, GETs `LookupPageUrl("speakers", pageNumber)`
    through [`IdempotentReadRetry`](group-15-common-ui-framework.md#idempotentreadretry)`.GetAsync`, which re-sends on a transient failure up to three times with exponential backoff,
    and reads the response into a
    `Result<PagedCollectionResult<SpeakerDTO>>` through
    [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader).
    `ReadAllAsync` loops pages from 1, stopping on an empty page or once the accumulated count reaches
    the reported `TotalItemCount`, and returns the first failing page's errors unchanged.
    The method then `Map`s the accumulated `List<SpeakerDTO>` through
    `BuildLookup`. Mapping rather than unwrapping is the point: the
    projection runs only on success, and an API-described failure travels out with its
    [`ErrorType`](group-01-result-error-handling.md#errortype) intact. Being `static` and taking the
    factory as a parameter, the fetch touches no instance state; the memo owns all of it.
  - `BuildLookup(speakers)` is a private static taking the flattened
    `List<SpeakerDTO>`; the null-`Items` guard lives in `ReadAllAsync`. It
    fills a `Dictionary<SpeakerIdentifierType, SpeakerInfo>` with `Id` and `FullName`
    per speaker and returns it as an `IReadOnlyDictionary`.
    Being `static` is not decoration: it proves the projection touches no instance state, so it reads in
    isolation.
- **Why it's built this way**: one paged sweep plus a local index is far cheaper than per-id lookups when
  a page renders many speaker references, and the projection to [`SpeakerInfo`](#speakerinfo) keeps only
  the id and the name rather than the full
  [`SpeakerDTO`](group-17-conference-domain.md#speakerdto), so what a page holds in memory stays small.
  Paging to the reported total, instead of asking for one oversized page, is the only route that does not
  truncate silently at the API's page-size clamp, as `PagedReadAll`'s remarks state.
- **Where it's used**: registered among the "cross-module lookup services" through
  `AddMemoizedLookup<ISpeakerLookupService, SpeakerLookupService>`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`), which adds
  the concrete class Scoped once and resolves both [`ISpeakerLookupService`](#ispeakerlookupservice) and
  an enumerable `IIdentityTransitionParticipant` entry to that one scoped instance, so the
  memo the pages read is the memo a transition drops; and injected
  into [`SessionList`](#sessionlist), [`SessionDetail`](#sessiondetail) (passed on to
  [`SessionLookups`](#sessionlookups)), [`PublicSessionList`](#publicsessionlist) (passed on to
  [`PublicSessionEventCatalog`](#publicsessioneventcatalog)) and
  [`PublicSessionDetail`](#publicsessiondetail). [`SpeakerService`](#speakerservice) and
  [`EventService`](#eventservice) hold it for eviction.
  The Conference service's
  [`SelfHttpOutputCacheWarmupTask`](group-20-conference-api-grpc.md#selfhttpoutputcachewarmuptask) replays
  this service's first page URL as a literal
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/SelfHttpOutputCacheWarmupTask.cs`), so the
  output cache is warm for it.
- **Caveats / not-in-source**: `ReadAllAsync` stops after 40 pages of 500 (20,000 rows) whatever the
  server reports, and then fails with `TruncatedCode`
  (`PagedReadAll.Truncated`) rather than returning a partial list, so a speaker set past
  that surfaces as a failed lookup, not a silently short one. The warm-up literal must match `LookupPageUrl` byte for
  byte; a change to the URL format silently turns the warm-up into a miss.
  The memo requires a per-user scope, so the class must stay registered Scoped. A write made
  outside this scope (another organizer, or a Sessionize refresh the caller did not trigger) is not seen
  until the five-minute TTL lapses, because the memo is only dropped by this scope's own write
  services and by an identity transition in this scope. What the payload contains depends on the bearer
  the `"APIClient"` pipeline attaches and the server's role-dependent projection (BR-239), not on
  anything here.

### SpeakerService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Speakers/SpeakerService.cs` · Level 6 · class (sealed)

- **What it is**: the concrete HTTP service for the `speakers` WebAPI resource. It inherits the whole
  CRUD surface from
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype),
  overrides the three write verbs (`AddAsync`, `UpdateAsync`, `DeleteAsync`) to evict the scope's
  memoized speaker lookup after a success, and adds the two operations specific to speakers: linking a
  user account to a speaker record and unlinking it again. It implements
  [`ISpeakerUIService`](#ispeakeruiservice).
- **Depends on**:
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  and, through it, [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase);
  the base's `Endpoint` property
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/EntityServiceBase.cs`) and the valueless
  `SendRequestAsync` overload it inherits from
  [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase)
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs`);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`SpeakerDTO`](group-17-conference-domain.md#speakerdto);
  [`LinkUserRequest`](group-17-conference-domain.md#linkuserrequest);
  [`ISpeakerLookupService`](#ispeakerlookupservice), whose `Invalidate()` it calls;
  [`ISpeakerUIService`](#ispeakeruiservice); [`Result`](group-01-result-error-handling.md#result); the
  `SpeakerIdentifierType` and `UserIdentifierType` aliases; BCL `IHttpClientFactory` and
  `System.Net.Http.Json`.
- **Concept**: the thin-leaf CRUD service is taught at [`ActivityService`](#activityservice); this is
  that shape plus a two-method extension, and the extension is the standard recipe for adding a
  non-CRUD verb to an entity service. Build the relative URI from the inherited `Endpoint` so the
  resource name still lives in exactly one place, and dispatch through the base's protected
  `SendRequestAsync` instead of an `HttpClient` of your own, which is what buys the call the
  authenticated client, the Polly retry pipeline and the
  [`Result`](group-01-result-error-handling.md#result) conversion through
  [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader).
  `[Rubric §9, API & Contract Design]` (assesses whether the client
  speaks the server's contract exactly rather than an assumed one): link is a `PUT` to `{id}/link`
  carrying a [`LinkUserRequest`](group-17-conference-domain.md#linkuserrequest) body and unlink is a
  `DELETE` to the same path, which is precisely what the controller declares
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Speakers/SpeakerLinksController.cs`). `[Rubric §2, Design Patterns]` (assesses use of template-method style bases): the subclass
  supplies only what varies, the resource name and the two extra verbs.
- **Walkthrough**
  - The primary constructor takes `IHttpClientFactory`,
    [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice) and
    [`ISpeakerLookupService`](#ispeakerlookupservice); the first two are forwarded with the resource
    name to the base:
    `EntityServiceBase<SpeakerDTO, SpeakerIdentifierType>("speakers", httpClientFactory, tokenStorageService)`. The lookup service is held only for eviction. The base takes exactly
    those three arguments and holds no client-side read cache, so
    every read here goes to the API.
  - `AddAsync`, `UpdateAsync` and `DeleteAsync` are
    expression-bodied overrides that await the base call and pass its result through the private generic
    `InvalidateOnSuccess<TResult>`, constrained to `Result`. On `IsSuccess` it calls
    `speakerLookup.Invalidate()`; a failure leaves the memo alone. The class remarks say why
    it matters: the organizers and content editors who write bypass the server's output cache, so a
    stale client memo is the only thing that could keep a new speaker out of the pickers.
    Link and unlink do not change the lookup's rows, so they do not evict.
  - `LinkUserAsync(speakerId, userId, cancellationToken)`: calls the
    valueless `SendRequestAsync` with a lambda that `PutAsJsonAsync`es a
    `new LinkUserRequest { UserId = userId }` to
    `new Uri($"{Endpoint}/{speakerId}/link", UriKind.Relative)`. The URI is relative because
    the base resolves the named API client, and its configured base address, inside
    `CreateAuthenticatedClientAsync`, which
    is also where the bearer token is attached. The interpolated
    `speakerId` is culture-safe because `SpeakerIdentifierType` aliases `System.Guid`
    ([ADR-048](https://ivanball.github.io/docs/adr/048-primitive-identifier-type-aliases.html)).
  - `UnlinkUserAsync(speakerId, cancellationToken)`: the same dispatch with
    `DeleteAsync` against the identical path and no body. Both methods return the
    [`Result`](group-01-result-error-handling.md#result) the base produced, success for any 2xx and
    otherwise the errors the response described; the
    server answers `NoContent` on both success paths.
  - Neither call passes an `idempotencyKey` or an `ifMatch`, both optional parameters of that overload.
    That matches the contract the base documents: a key is for
    non-idempotent writes (creates, and updates so a replayed attempt is answered from the stored
    outcome) and is left null for naturally idempotent writes, and link and unlink are a `PUT` and a
    `DELETE` that name the end state ([ADR-017](https://ivanball.github.io/docs/adr/017-request-idempotency.html)).
- **Why it's built this way**: linking a user to a speaker is a relationship operation, not a field
  edit, so it is its own endpoint rather than a `PUT` of the whole
  [`SpeakerDTO`](group-17-conference-domain.md#speakerdto), and the client mirrors that. Keeping the
  two methods on the subclass, and on [`ISpeakerUIService`](#ispeakeruiservice) which extends the
  generic contract, keeps the generic `IEntityService` free of speaker verbs while
  the organizer page that needs them gets them without a cast.
- **Where it's used**: registered by the assembly scan inside `AddUIModule<ConferenceUIModule>()`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`, which scans
  the module assembly for `IEntityService<,>` implementations at
  `MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`), so no explicit
  `AddScoped` line exists for it. Injected as [`ISpeakerUIService`](#ispeakeruiservice) into
  [`SpeakerList`](#speakerlist), [`SpeakerDetail`](#speakerdetail),
  [`SpeakerCreate`](#speakercreate), [`SpeakerDashboard`](#speakerdashboard),
  [`SpeakerQr`](#speakerqr), [`PublicSpeakerList`](#publicspeakerlist) and
  [`PublicSpeakerDetail`](#publicspeakerdetail). The
  two link verbs have exactly one caller each, both on [`SpeakerDetail`](#speakerdetail)
  (`OnUserPickedAsync` and `UnlinkUserAsync`).
- **Caveats / not-in-source**: the only client-side state this service evicts is the speaker lookup
  memo, through its own private generic `InvalidateOnSuccess`; the base
  keeps no read cache to evict, so the two link verbs here evict
  nothing on the client. The server-side output cache is evicted on both
  paths by the controller's class-level
  [`[EvictOutputCache]`](group-12-api-hosting-mapping.md#evictoutputcacheattribute) attribute, which
  names the speakers tag only ([ADR-040](https://ivanball.github.io/docs/adr/040-authenticated-output-caching-for-public-reads.html)).
  Authorization for both endpoints is enforced server side with
  `[HasPermission(ConferencePermissions.SpeakersLink)]`, a capability only the Organizer role holds
  (BR-209), narrower than the `SpeakersManage` that opens the page
  ([ADR-020](https://ivanball.github.io/docs/adr/020-permission-based-authorization.html)). The page
  hides the link controls from a user without it; this service
  sends the bearer token and reports whatever the server decides.

### PublicEventDetail
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Events/PublicEventDetail.razor.cs` · Level 8 · class (Blazor code-behind)

- **What it is**: the read-only public view of one event: venue information, support and organizer contacts, and the conference-day conveniences (copy the Wi-Fi details, open directions, a distance-to-venue hint, a collapsible venue map, a calendar export, a QR code and a share button for the page itself, and a tickets button when the organizer published a ticketing URL). The class summary names exactly that scope, a published event with venue info and the organizer contact. For a public visitor it is also the landing page of the whole conference, because [`PublicEventList`](#publiceventlist) redirects them here. The page inherits [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) (`PublicEventDetail.razor`), so the load guard, the page-lifetime token, the load state and disposal all come from the shared base rather than being declared here.
- **Depends on**: [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) for `BeginLoad`, `CompleteLoad`, `LoadGuard`, `LoadState` and `PageToken` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DetailPageBase.cs`), which wraps a [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard) and reads its token through [`ComponentLifetimeExtensions`](group-15-common-ui-framework.md#componentlifetimeextensions); [`IEventUIService`](#ieventuiservice), [`EventDTO`](group-17-conference-domain.md#eventdto), [`IToastService`](group-15-common-ui-framework.md#itoastservice), [`PublicReadAudience`](#publicreadaudience) (which reads [`ConferenceReadAudience`](group-17-conference-domain.md#conferencereadaudience) on the page's behalf), [`ConferenceRoutePaths`](#conferenceroutepaths), the `EventIdentifierType` alias for the typed route parameter, [`VenueMapLinks`](#venuemaplinks) (called from the markup, not the code-behind) to decide the venue-map rendering, and four device-capability abstractions: [`IClipboardService`](group-26-device-capability-layer.md#iclipboardservice), [`IMapNavigationService`](group-26-device-capability-layer.md#imapnavigationservice), [`IGeolocationService`](group-26-device-capability-layer.md#igeolocationservice), [`IGeocodingService`](group-26-device-capability-layer.md#igeocodingservice), whose [`GeoPoint`](group-26-device-capability-layer.md#geopoint) results supply `DistanceKmTo` for the distance hint. It also reads `IConfiguration` for the host-wide support contacts. The markup renders the loading, not-found and failed states through the shared `DetailLoadStateContent` component keyed on [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate), and every link that leaves the app (tickets, maps, the contact mail and phone) through the framework's `ExternalLink`.
- **Concept introduced, the load guard, the prerender hand-off, the audience-shaped breadcrumb trail, and best-effort progressive enhancement.** Four mechanisms are worth extracting.
  1. **Load once per id, and let the newest load win.** The route value arrives already typed as `[Parameter] EventIdentifierType Id` (bound by the `{Id:int}` route constraint), and `OnParametersSetAsync` compares it against the nullable `_loadedId` so a re-render does not refetch; it is a non-async method that returns `Task.CompletedTask` on the no-change path and otherwise hands back the `LoadEventAsync` task directly. On top of that, each `LoadEventAsync` call opens a fresh generation and cancellation token through the base's `BeginLoad()`, which also puts the page back into the loading state; both the fetch and the distance hint run under that token. The outcome is recorded through `CompleteLoad(generation, result)`, which returns false and changes nothing when a newer load has superseded this one, and the distance hint re-checks `LoadGuard.IsCurrent(generation)` after each await, so a superseded fetch both drops its results and is actually cancelled, not merely ignored. The field comment explains why the generation and not the route id is authoritative: `_loadedId` is stamped synchronously before the first await, so two rapid route changes would otherwise let the later-completing fetch paint the wrong event. Clearing `Event` on a failed or superseded result is itself guarded by `LoadGuard.IsCurrent`, so a stale failure cannot blank the event a newer load already painted. The load also resets `_distanceMiles` to null on entry: the hint belongs to the previous event, and a venue-less or unsupported event never recomputes it, so without the reset the previous event's distance would stay on screen. The base adds one more step before any of this: its `SetParametersAsync` sees the `Id` parameter change, cancels the load in flight and swaps `PageToken` for a fresh one, so calls made for the previous event are cancelled too. `[Rubric §19, State Management & Data Flow]`.
  2. **The prerender's fetch is handed to the interactive pass, once.** `PrerenderedEvent` and `PrerenderedEventId` carry `[PersistentState]`, so the event the SSR prerender fetched travels to the interactive instance through persistent component state. `LoadEventAsync` first asks `TakePrerenderedEvent()`, which returns the persisted DTO only when it was fetched for the current route id and clears both properties either way, so the hand-off answers one load at most and never a different id. Every successful load writes both properties back, which is what the prerender pass persists at its end. The doc comment notes the DTO is the public event record with no per-reader field, which is why sharing it across the two passes is safe. See [ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html) for the render-mode strategy this lives inside. `[Rubric §23, Front-End Performance and Rendering]` (no duplicate fetch per page view).
  3. **The breadcrumb trail depends on the audience, and the audience is awaited first.** `OnInitializedAsync` resolves privileged status through [`PublicReadAudience`](#publicreadaudience)`.IsPrivilegedReaderAsync` before building the trail, then adds the "Events" crumb only for a privileged reader. The doc comment states both halves of the reasoning: a public visitor was redirected *to* this page by the event list, so an Events crumb would bounce them straight back here, and the access token hydrates asynchronously (from the HttpOnly cookie on the web heads, from `SecureStorage` on the MAUI head), so reading roles synchronously would render the wrong trail and correct it on the next render. A faulted auth read is treated as non-privileged by the shared helper, which lets a cancellation propagate instead (`PublicReadAudience.cs`). `[Rubric §25, Navigation & Information Architecture]` (assesses that navigation affordances lead somewhere the reader can actually use) and `[Rubric §26, Front-End Security]` (fail closed to the narrower audience).
  4. **Every capability is optional.** `TryComputeDistanceAsync` returns early when geolocation or geocoding is unsupported or the venue address is blank, and again on any null result or superseded generation, so a denied permission or an offline geocoder simply leaves the hint off. The doc comment states the rule plainly: this must never block the page. `[Rubric §29, Resilience & Business Continuity]` (assesses degradation when an optional dependency is absent) and `[Rubric §26, Front-End Security]` (a location read is soft and unblocking, never a gate on content). These come from the device-capability layer of [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html).
  A fifth detail is a small but real configuration rule: a per-event `OrganizerContactEmail` wins over the host-wide `Support:Email`, and it is re-evaluated on every load so navigating between events never leaves the previous organizer's address on screen. `[Rubric §15, Best Practices & Code Quality]`: a conference can publish its own contact without a redeploy. A sixth is how the one-shot device calls get their token: they pass the base's `PageToken`, which reads its source through `LifetimeToken()` because reading `Token` off a disposed source throws `ObjectDisposedException`; a handler that resumes after the reader navigated away receives an already-cancelled token instead.
- **Walkthrough**
  - `LoadEventAsync`: begin a fresh generation and token from `BeginLoad()`, reset `_distanceMiles`, then take the prerendered event if one was persisted for this id, or else fetch with children under that token, passing the typed `Id` straight through with no string parse (`GetByIdAsync(Id, true, token)`). A superseded, not-found or failed result goes through `CompleteLoad` and clears `Event` if this load is still current; it raises no toast, because the page body states the outcome through `DetailLoadStateContent` with a Retry for a failure (its `OnRetry` re-runs `LoadEventAsync`). On success it persists the event for the prerender hand-off, sets `Event` and resets `_showMap` to false (so navigating to a different event never leaves the previous one's map expanded), resolves the support address, and runs the distance hint, passing both the generation and the same token. `OperationCanceledException` is swallowed as expected teardown; a broad `catch (Exception)` treats a transport fault as a failed load, recording an `Error.Unexpected` failure through `CompleteLoad` and clearing `Event` under the same currency check. That catch-all sits inside a `CA1031` suppression pair whose justification is stated on the disable line: a last-resort load failure becomes the failed-load body with Retry, never a broken page.
  - `TakePrerenderedEvent`: returns `PrerenderedEvent` only when `PrerenderedEventId == Id`, then nulls both properties.
  - `_showMap` and `ToggleMap` back a collapse/expand toggle for the venue map: the markup only offers it when `VenueMapLinks.IsGoogleMapsEmbed` recognizes the stored `VenueMapUrl` (any other map URL renders as a plain external link), and only actually renders the iframe when `_showMap` is true, so third-party map content does not load until the reader asks for it. When the event has a venue address, `VenueMapLinks.BuildSearchUrl` supplies a plain "open in Google Maps" link beside the toggle as a fallback.
  - `CopyWifiAsync`: copies `Event.WiFiInfo` through the clipboard abstraction under `PageToken` and reports success or failure with one toast whose severity flips on the result.
  - `OpenDirectionsAsync`: native heads launch the platform maps app, browsers open a maps site, again under `PageToken`; a false return raises a warning.
  - `TryComputeDistanceAsync`: takes the load generation and a `CancellationToken` from the caller rather than reading a page token itself, geocodes the venue under that token, reads the current-or-last-known position the same way, converts kilometres to miles with an explicit named constant, and calls `StateHasChanged()` because the value arrives after the render that requested it; the markup renders it to at most one decimal in the viewer's culture.
  - Navigation helpers route back to the list (privileged readers only, per the comment), on to the public schedule, on to the activities page, and to the event feedback form (its button renders only for a signed-in reader), whose `/feedback/event/{Id}` path is built with `string.Create(CultureInfo.InvariantCulture, ...)` so the numeric id formats the same under any UI culture. The page declares no disposal of its own: the base's `Dispose(bool)` releases the load guard and then calls `CancellablePageBase.Dispose(bool)`, which cancels and disposes the page-scoped token source (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CancellablePageBase.cs`).
- **Why it's built this way**: the public event page is the one an attendee opens while standing in the building, so its extras (Wi-Fi, directions, distance, the venue map) are worth having, none of them is worth failing the page over, and the map specifically stays collapsed by default so the table stays compact and no third-party (Google) content loads until the reader chooses to see it, as the markup comment states. Taking the load guard, token and load state from [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) gives this page the same not-found and failed-with-Retry body as the other detail pages built on that base, rather than a page-specific toast.
- **Where it's used**: the `/conference/events/{Id:int}` route (`PublicEventDetail.razor`, `[AllowAnonymous]`), reached from [`PublicEventList`](#publiceventlist) either as a grid row or phone card (privileged) or as a `replace: true` redirect (everyone else), and from outside through the public link that its own `QrCodeButton` and `SharePageButton` hand out. A bUnit suite renders it directly (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Public/PublicEventDetailTests.cs`).

### PublicEventList
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Events/PublicEventList.razor.cs` · Level 9 · class (Blazor code-behind)

- **What it is**: the `/conference/events` route, where the audience decides whether a list is shown at all. A privileged reader (Organizer or ContentEditor) gets the full grid of published **and** unpublished events; every other visitor is redirected to the current or next event's detail page.
- **Depends on**: extends [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) closed over [`EventDTO`](group-17-conference-domain.md#eventdto), whose `ReloadActiveLayoutAsync` and `MobilePageFetcher` it calls; [`IEventUIService`](#ieventuiservice) and [`IEventLookupService`](#ieventlookupservice), an injected `TimeProvider`, [`PublicReadAudience`](#publicreadaudience), [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector), [`EventInfo`](#eventinfo), [`ConferenceRoutePaths`](#conferenceroutepaths), [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem) (the phone layout), and [`Result`](group-01-result-error-handling.md#result) in the shared fetch signature. Server-side the audience split is enforced by [`PublishedEventSpecification`](group-18-conference-application.md#publishedeventspecification).
- **Concept introduced, the audience gate as a routing decision, and the three-state render.** This page is the sharpest example in the group of a UI decision that has to wait for identity.
  1. **Resolve the audience before deciding anything.** `OnInitializedAsync` awaits [`PublicReadAudience`](#publicreadaudience)`.IsPrivilegedReaderAsync` over the cascading `Task<AuthenticationState>` first. The comment and the class doc both name the failure this prevents: the access token hydrates asynchronously, so a synchronous role read would see an anonymous principal and bounce an organizer off their own list. (They say it comes from the HttpOnly cookie on all three heads; that holds for Blazor Server and WebAssembly, while the MAUI head reads it from the device's `SecureStorage`.) A faulted read is treated as non-privileged by the shared helper (`PublicReadAudience.cs`). `[Rubric §11, Security]` and `[Rubric §26, Front-End Security]` (assess that an authorization-shaped branch reads a settled principal, and fails to the narrower audience).
  2. **Three states, and the third is only a loading state.** `_showGrid` opens the search box and the layout for a privileged reader (the phone list or the grid, both held back behind a placeholder until the viewport is known, `IsLayoutKnown`); `_showEmpty` is set when there is no redirect target, because nothing is published or the event lookup failed, so the page has to stay and say so; and the redirect path deliberately leaves **both** false, so the markup shows the shared `PageLoadingState` until the navigation takes effect instead of flashing a list on the way out. The same loading state covers the time the audience is still resolving. `[Rubric §24, Forms, Validation & UX Safety]` (assesses that intermediate states are designed rather than incidental).
  3. **`replace: true` on the redirect.** The comment records the exact trap it prevents: left in the history stack, Back from the event detail would land here and redirect straight forward again, trapping the visitor on the detail page (`NavigateTo`). `[Rubric §25, Navigation & Information Architecture]` (assesses that the Back button keeps working).
  The redirect target is computed with [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector)`.SelectCurrentOrNext`, passing the start-date, end-date and time-zone accessors explicitly because the lookup returns [`EventInfo`](#eventinfo) rather than [`EventDTO`](group-17-conference-domain.md#eventdto), which the comment calls out. "Now" comes from the injected `TimeProvider` (`TimeProvider.GetUtcNow().UtcDateTime`) rather than the static system clock, so the live-window decision reads a replaceable clock. It is the same live-window math every other landing surface uses, so a visitor lands on the conference that is running, else the next one, else the most recent past one. A failed lookup is non-critical and leaves `events` null, which falls through to the empty state rather than to a broken redirect.
- **Walkthrough**
  - `GridRef` exposes the captured grid so the base can restore rows-per-page and current page, and `MobileListRef` exposes the phone list so the base can reload the cards when a same-route navigation or the tab's stored state restores other filters; `RetryLoadAsync` re-runs the grid fetch from the inline error state that the markup's `ListNoRecordsContent` renders when the base sets `LoadFailed` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs`). `[Rubric §29, Resilience & Business Continuity]`.
  - `SaveFilters` / `RestoreFilters` persist the one search term; `OnSearchChanged` (a non-async method that returns the reload task) stores it and reloads whichever layout is active through the base's own `ReloadActiveLayoutAsync(_infiniteList)` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.StatePersistence.cs`), which on a phone saves the filters before resetting the card list and otherwise reloads `GridRef`.
  - One fetch and one filter callback serve both layouts. `FetchEventsAsync` (commented "The one fetch both layouts use") forwards to `EventService.GetPagedAsync`, and `ApplyFilters` turns the search string into a `Name contains` server filter. `LoadServerData` hands both to the base's `LoadServerDataAsync` with `showCancelSnackbar: false`, so a superseded fetch (the reader typed another character) is silent rather than raising a toast. `[Rubric §15, Best Practices & Code Quality]`: the grid and the phone list cannot drift apart on their filter.
  - `FetchMobilePage` is the parallel infinite-scroll path, a property built by the base's `MobilePageFetcher(FetchEventsAsync, ApplyFilters, "Name")` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.PagedLoad.cs`), so it reuses that same fetch and filter and sorts by `Name` ascending; `OnMobileCardClick` routes to [`PublicEventDetail`](#publiceventdetail).
- **Why it's built this way**: a public visitor cares about the conference that is running or coming up, not about a roster of past editions, while an organizer curating the catalog needs every row including the unpublished ones. One route serving both is cheaper than two, provided the audience is known before the branch is taken.
- **Where it's used**: the `/conference/events` route (`PublicEventList.razor`, `[AllowAnonymous]`), which [`ConferenceUIModule`](#conferenceuimodule) puts in the menu as `Nav.EventInfo`. A non-privileged arrival leaves for [`PublicEventDetail`](#publiceventdetail) as soon as an event resolves; privileged rows and cards navigate to the same page. `PublicEventListRedirectTests` covers the audience gate for anonymous visitors, attendees, organizers and content editors, and the empty state when nothing is published (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Public/PublicEventListRedirectTests.cs`). `PublicEventListSavedStateTests` beside it pins that a stored or linked search filters the rows and cards, not only the text in the box.
- **Caveats / not-in-source**: the published-only scoping of the underlying reads for non-privileged callers (BR-108) is enforced in the Conference API through [`PublishedEventSpecification`](group-18-conference-application.md#publishedeventspecification), not on this page.

### ConferenceCategoryItemEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Categories/ConferenceCategoryItemEditModel.cs` · Level 2 · class (sealed form model)

- **What it is**: the one-field form model behind the inline "add category item" form that
  [`ConferenceCategoryItemsPanel`](#conferencecategoryitemspanel) hosts. It carries a single `Name`
  property and the rules that property must satisfy.
- **Depends on**: [`CategoryItemDTO`](group-17-conference-domain.md#categoryitemdto) for the length cap; `System.ComponentModel.DataAnnotations`.
  It is consumed through [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator).
- **Concept introduced, the page form model as the single declaration of a form's rules.** Every `MudForm`
  in this unit follows the same three-part arrangement, and this is the smallest instance of it,
  so it is the clearest place to read the mechanism.
  1. **The rules live on a plain C# model, as DataAnnotations.** `[Required(ErrorMessage = NameRequiredKey)]`
     and `[MaxLength(CategoryItemDTO.NameMaxLength, ErrorMessage = "Validation.NameMaxLength")]` sit on the
     `Name` property. The cap is not a literal: it reads `CategoryItemDTO.NameMaxLength`,
     which is `500` and is declared once on the DTO
     (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Categories/CategoryItemDTO.cs`),
     so the client cap and the contract cap cannot drift.
  2. **The markup bridges to those rules instead of restating them.** The panel builds one delegate with
     `ModelValidation.For(_model, new DataAnnotationsModelValidator(L))`
     (`.../Pages/Categories/ConferenceCategoryItemsPanel.razor.cs`) and hands it to the field's
     `Validation` parameter (`.../Pages/Categories/ConferenceCategoryItemsPanel.razor`).
     MudBlazor invokes that delegate with `(model, member path)` and the model's own annotations decide the
     outcome (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Validation/ModelValidation.cs`), so one
     delegate serves every field on the form and no rule is written twice.
  3. **Every `ErrorMessage` is a resource key, not a sentence.** `NameRequiredKey` is the constant
     `"Validation.NameRequired"`, and the localizing validator resolves the key when it runs the rule
     ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)). The constant exists so the
     model's `[Required]` rule and the field's `RequiredError` affordance quote the *same* key rather than
     two copies of one string literal.
  `[Rubric §24, Forms, Validation & UX Safety]` (assesses whether a form's rules are declared once and
  enforced before submit): the annotation is the only declaration for the add form, and its field renders
  the asterisk and message from it. The panel's inline row editor is not a `MudForm` and does not bind this
  model, so it states `Required` in markup and checks for a blank name by hand. `[Rubric §15, Best Practices & Code Quality]` (assesses whether a change has one landing site):
  the item-name cap is one DTO constant that the model, the input's `MaxLength`, the character counter and
  the domain's `CategoryInvariants` all read. `[Rubric §27, Internationalization]`: the message is a key, so the wording
  is a resource concern rather than a code concern.
- **Walkthrough**
  - `NameRequiredKey`: the shared resource key described above.
  - `Name`: `string` initialized to `string.Empty`, so a fresh model binds cleanly to a text
    field, carrying the required and max-length rules.
- **Why it's built this way**: there is no standalone item-creation page to mirror (the doc comment says
  so), and unlike its siblings this model has no abstract base and no `ToNew`. The
  panel builds the [`CategoryItemDTO`](group-17-conference-domain.md#categoryitemdto) itself. The sort
  order is a plain numeric field, so it stays on the panel rather than joining the model.
- **Where it's used**: held as the private `_model` of
  [`ConferenceCategoryItemsPanel`](#conferencecategoryitemspanel)
  (`.../Pages/Categories/ConferenceCategoryItemsPanel.razor.cs`), reset on every "add item"
  click and read when the new item is posted.

### ActivityFormModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Activities/ActivityFormModel.cs` · Level 2 · class (abstract)

- **What it is**: the editable activity fields, declared once, for both the create page and the detail page's inline editor. It carries the DataAnnotations rules for the text fields, the four half-picked schedule values, the computed properties that recombine them, and the one schedule rule both forms ask before sending.
- **Depends on**: `System.ComponentModel.DataAnnotations` and [`ActivityDTO`](group-17-conference-domain.md#activitydto), which owns the length constants the rules quote. Its rules are executed through [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator). `VenueUrl` also carries [`AbsoluteUrlAttribute`](group-15-common-ui-framework.md#absoluteurlattribute) (imported from `MMCA.Common.UI.Validation`).
- **Concept introduced, one form model behind two forms.** This is the shape every Conference create/edit pair in this unit uses, and it is worth reading once here.
  1. **Rules declared once, not per control.** Each property carries its own `[Required]` / `[MaxLength]` with the length taken from the DTO constant, and the pages bridge MudBlazor's per-field validation to those attributes with a single delegate built by `ModelValidation.For(...)` rather than restating each rule on every `MudTextField`. Because both pages bind the same `ActivityFormFields` component to an instance of this type, a name the create page accepts is a name the detail page accepts. `[Rubric §24, Forms, Validation & UX Safety]` (assesses whether validation is expressed once and consistently) and `[Rubric §15, Best Practices & Code Quality]`: adding a field is one property here, one control in the shared field block, and one line in each of the three mappings (`ToNew`, `LoadFrom`, `ToUpdated`).
  2. **Error messages are resource keys, not sentences.** `ErrorMessage = "Error.NameMaxLength"` is a key that the page's localizing validator resolves when it runs the rule, which is what lets DataAnnotations participate in the localization strategy of [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html). `[Rubric §27, Internationalization]`. The `NameRequiredKey` constant exists so the model rule and the field's own `RequiredError` affordance quote one key instead of two copies of a literal.
  3. **The rule DataAnnotations cannot express is a method, not an attribute.** The start/end window is four separate properties because two `DateTime` values are picked as four controls, and none of the DataAnnotations rules here can state "end not before start" across them. So the model exposes the raw parts, the derived answers, and `ScheduleErrorKey()`, which answers the refusal as a resource key: `Error.StartRequired` when the start is incomplete, `Error.EndRequired` when the end is, `Error.EndBeforeStart` when the end precedes the start, and `null` when the window may be sent. An end equal to the start is accepted, matching the server rule in [`ActivityTimeRangeRules<T>`](group-18-conference-application.md#activitytimerangerulest) (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Activities/Validation/ActivityValidationRules.cs`). Both [`ActivityCreate`](#activitycreate) (in `ValidateSchedule`) and [`ActivityDetail`](#activitydetail) (in `CheckEdit`) ask this one method, so the create and edit paths cannot drift on the window; each page only resolves the returned key through its own localizer and owns where the message renders, so the wording of the three schedule messages stays in the page resources (class doc). `[Rubric §1, SOLID]` and `[Rubric §15, Best Practices & Code Quality]`.
- **Walkthrough**
  - Text fields: `Name` (required, `ActivityDTO.NameMaxLength`), `Description`, `VenueName`, `VenueAddress`, `VenueUrl`, each capped from the DTO constant; `VenueUrl` also runs the shared `[AbsoluteUrl(ErrorMessage = "Error.AbsoluteUrl")]` rule, which accepts only an absolute `http` or `https` link and lets a blank one pass.
  - Schedule parts: `StartDate` / `StartTime` and `EndDate` / `EndTime`, nullable so "not picked yet" is representable.
  - `SortOrder`: the tie-break between activities starting at the same instant.
  - Derived: `HasStart` and `HasEnd` report whether both halves are present; `StartsAt` and `EndsAt` collapse a date plus a `TimeSpan` into one `DateTime` and are documented as valid only once the matching `Has*` is true.
  - `ScheduleErrorKey()`: the window rule above, consulted in that order so the first missing part is the message shown. It reads `StartsAt` / `EndsAt` only after both `Has*` checks pass, which is the precondition those properties document.
- **Why it's built this way**: the create form and the edit form of the same aggregate diverging is a classic and invisible defect (a field that is required on one and optional on the other, or a window one form accepts and the other refuses). Making the shared base the only declaration site, for the attributes and for the cross-field window rule, removes the possibility rather than testing for it. The window rule is covered directly by `ActivityFormModelScheduleTests` (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Activities/ActivityFormModelScheduleTests.cs`).
- **Where it's used**: subclassed by [`ActivityCreateModel`](#activitycreatemodel) and [`ActivityEditModel`](#activityeditmodel); bound by [`ActivityCreate`](#activitycreate) and [`ActivityDetail`](#activitydetail) through the shared `ActivityFormFields` component.

---

### ConferenceCategoryFormModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Categories/ConferenceCategoryFormModel.cs` · Level 3 · class (abstract base form model)

- **What it is**: the editable conference-category fields shared by the create page and the detail page's
  inline editor: the title with its rules, the display order, and the optional type discriminator.
- **Depends on**: [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto) for the
  title cap. Its subclasses are
  [`ConferenceCategoryCreateModel`](#conferencecategorycreatemodel) and
  [`ConferenceCategoryEditModel`](#conferencecategoryeditmodel).
- **Concept introduced**: none new. This is the category-side twin of
  [`QuestionFormModel`](#questionformmodel); read that section for the shared-base rationale, and
  [`ConferenceCategoryItemEditModel`](#conferencecategoryitemeditmodel) for the annotations-to-MudBlazor
  bridge. `[Rubric §24, Forms, Validation & UX Safety]` and `[Rubric §15, Best Practices & Code Quality]` apply for the
  same reasons.
- **Walkthrough**
  - `CategoryTitleRequiredKey`: the resource key `"Validation.TitleRequired"`, quoted by the
    model's `[Required]` and by the field's `RequiredError`
    (`.../Pages/Categories/ConferenceCategoryFormFields.razor`).
  - `CategoryTitle`: required and capped at `ConferenceCategoryDTO.TitleMaxLength`, which is
    `255` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Categories/ConferenceCategoryDTO.cs`).
    The name is deliberate and the doc comment says why: a property named `Title`
    would read as the page title, and the pages already expose a localized `Title`.
  - `Sort` and `Type`: plain properties with no annotation. `Type` is nullable and
    optional (for example `"session"` or `"speaker"`); its input caps itself at
    `ConferenceCategoryDTO.TypeMaxLength` in markup
    (`.../Pages/Categories/ConferenceCategoryFormFields.razor`) rather than through an
    annotation.
- **Why it's built this way**: the same anti-drift argument as [`QuestionFormModel`](#questionformmodel).
  The shared `ConferenceCategoryFormFields` component takes this type as its `Model`
  (`.../Pages/Categories/ConferenceCategoryFormFields.razor`), so both consuming pages render
  the same field block under the same rules; only the wording of the type field's label differs.
- **Where it's used**: base of [`ConferenceCategoryCreateModel`](#conferencecategorycreatemodel) and
  [`ConferenceCategoryEditModel`](#conferencecategoryeditmodel); bound by
  [`ConferenceCategoryCreate`](#conferencecategorycreate)
  (`.../Pages/Categories/ConferenceCategoryCreate.razor`) and
  [`ConferenceCategoryDetail`](#conferencecategorydetail)
  (`.../Pages/Categories/ConferenceCategoryDetail.razor`).

### ActivityCreateModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Activities/ActivityCreateModel.cs` · Level 3 · class (sealed)

- **What it is**: the create page's binding target. It adds nothing to [`ActivityFormModel`](#activityformmodel) except the mapping onto the DTO that gets posted.
- **Depends on**: [`ActivityFormModel`](#activityformmodel), [`ActivityDTO`](group-17-conference-domain.md#activitydto) and the `EventIdentifierType` alias.
- **Concept introduced**: none new. It is the create half of the shared-form-model pattern [`ActivityFormModel`](#activityformmodel) teaches.
- **Walkthrough**: `ToNew(EventIdentifierType eventId)` is the only member. It sends `Id = default` because activity ids are database-generated, sets `StartTime` / `EndTime` from the base's combined `StartsAt` / `EndsAt`, and stamps the owning event from the argument. `[Rubric §8, Data Architecture]` (assesses a deliberate identity strategy): compare [`SpeakerCreateModel`](#speakercreatemodel), which mints its own `Guid` client-side because a speaker's key is a GUID rather than a database-generated int.
- **Why it's built this way**: the owning event is a create-time-only decision (the class doc says so), so it is a parameter of the mapping rather than a property on the shared base that the edit form would also have to bind.
- **Where it's used**: [`ActivityCreate`](#activitycreate) holds one instance and calls `ToNew` in the save step of `CreateActivityAsync`.

---

### ActivityEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Activities/ActivityEditModel.cs` · Level 3 · class (sealed)

- **What it is**: the detail page's inline-editor binding target: the same shared fields plus the two mappings an edit needs, load-from-record and build-the-update.
- **Depends on**: [`ActivityFormModel`](#activityformmodel) and [`ActivityDTO`](group-17-conference-domain.md#activitydto).
- **Concept introduced, the edit buffer as a typed object.** Holding the edited values in a model class, rather than in loose fields on the code-behind, gives the buffer a name, puts copy-in and copy-out in two methods, and lets the DataAnnotations that guard the create form guard the editor too. The loaded `ActivityDTO` is never mutated: cancelling an edit simply abandons this object. `[Rubric §19, State Management & Data Flow]` (assesses where mutable state lives and how long it lives).
  `ToUpdated` also carries the concurrency token forward: `RowVersion = activity.RowVersion` is the client half of the optimistic-concurrency contract in [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html) (the UI service sends it as the `If-Match` header), so a stale editor loses the write instead of silently overwriting a newer one. `[Rubric §8, Data Architecture]`.
- **Walkthrough**
  - `LoadFrom(ActivityDTO)`: null-guards, then copies the ten editable values off the loaded record, splitting the two instants back into the four picker halves.
  - `ToUpdated(ActivityDTO)`: rebuilds the DTO from the edited values over three preserved fields, `Id`, `RowVersion` and `EventId`. Preserving the event id here, rather than binding it, is what enforces the class doc's rule that moving an activity between events is a create plus a delete.
- **Why it's built this way**: an unmapped field is the failure mode of a hand-rolled edit form; keeping copy-in and copy-out adjacent in one small file makes the two halves reviewable against each other.
- **Where it's used**: [`ActivityDetail`](#activitydetail) holds one instance, seeds it in its `LoadEditModel` override and returns `ToUpdated` from its `ApplyEdit` override; the page base calls both.

---

### ConferenceCategoryCreateModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Categories/ConferenceCategoryCreateModel.cs` · Level 4 · class (sealed form model)

- **What it is**: the form model for the category-creation page. It adds nothing to
  [`ConferenceCategoryFormModel`](#conferencecategoryformmodel) except the shape of the post.
- **Depends on**: [`ConferenceCategoryFormModel`](#conferencecategoryformmodel) (base) and
  [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto).
- **Concept introduced**: none new. `ToNew` is the mapping-on-the-model idea introduced on
  [`QuestionCreateModel`](#questioncreatemodel).
- **Walkthrough**
  - `ToNew()` builds a [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto)
    with `Id = default` plus the three entered values. Category ids are database-generated, so the
    page navigates on the id read back from the response. Contrast
    [`SpeakerCreateModel`](#speakercreatemodel), whose `ToNew` mints a `Guid` on the client.
    [`QuestionCreateModel.ToNew`](#questioncreatemodel) also sends the default, but there the create
    handler allocates the id inside a reserved range.
    `[Rubric §8, Data Architecture]` (assesses a deliberate identity strategy): each entity's choice is
    visible in its mapping method.
- **Why it's built this way**: keeping the create model empty apart from `ToNew` is the point. Every field
  a reader could look for is on the shared base, which is the same base the detail page's editor binds, so
  the two forms cannot drift apart (doc comment).
- **Where it's used**: the `_model` field of [`ConferenceCategoryCreate`](#conferencecategorycreate)
  (`.../Pages/Categories/ConferenceCategoryCreate.razor.cs`), read at the post.

### ConferenceCategoryEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Categories/ConferenceCategoryEditModel.cs` · Level 4 · class (sealed form model)

- **What it is**: the edit buffer for the inline category editor on the detail page: it loads from the
  fetched category and projects back onto an updated DTO.
- **Depends on**: [`ConferenceCategoryFormModel`](#conferencecategoryformmodel) (base) and
  [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto).
- **Concept introduced**: none new. The load-into-buffer and `RowVersion` round-trip mechanics are taught
  on [`QuestionEditModel`](#questioneditmodel). `[Rubric §8, Data Architecture]`: `ToUpdated` carries
  `RowVersion = category.RowVersion`, so the category edit participates in optimistic
  concurrency ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)). The item
  edits in [`ConferenceCategoryItemsPanel`](#conferencecategoryitemspanel) do the same with each item's
  own token.
- **Walkthrough**
  - `LoadFrom(ConferenceCategoryDTO category)`: null-guards, then copies `Title` into
    `CategoryTitle`, plus `Sort` and `Type`.
  - `ToUpdated(ConferenceCategoryDTO category)`: null-guards, then rebuilds the DTO with the
    loaded `Id` and `RowVersion` and the edited title, sort, and type.
- **Why it's built this way**: the class doc records the deliberate omission: the category
  items are absent from this model because they are edited in their own panel, not in this form. That is
  what lets the save be a single `UpdateAsync` with no child reconciliation.
- **Where it's used**: the `_model` field of [`ConferenceCategoryDetail`](#conferencecategorydetail)
  (`.../Pages/Categories/ConferenceCategoryDetail.razor.cs`), loaded in its `LoadEditModel` override and
  read in its `ApplyEdit` override.

### ConferenceCategoryCreate

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Categories/ConferenceCategoryCreate.razor.cs` · Level 5 · class (Blazor code-behind)

- **What it is**: the category-creation form for organizers and content editors. It renders the shared field block over a
  [`ConferenceCategoryCreateModel`](#conferencecategorycreatemodel), posts one
  [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto) through the UI service,
  and redirects to the detail page for the record it just made.
- **Depends on**: extends [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase)
  (`.../Pages/Categories/ConferenceCategoryCreate.razor`), which itself extends
  [`CancellablePageBase`](group-15-common-ui-framework.md#cancellablepagebase);
  [`IConferenceCategoryUIService`](#iconferencecategoryuiservice),
  [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions),
  [`ConferenceRoutePaths`](#conferenceroutepaths),
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator). The toast service, the `Form`, `IsSaving`, `IsDirty`, `SaveResult` and `MarkDirty` all come
  from the base. Externals: Blazor (`[Inject]`, `NavigationManager`, `OnInitialized`), MudBlazor
  (`MudForm`, `BreadcrumbItem`, `Icons.Material.Filled.Home`), the shared `UnsavedChangesGuard` and
  `ErrorSummary` components from `MMCA.Common.UI`, and the `IStringLocalizer<ConferenceCategoryCreate>`
  the template injects as `L`.
- **Concept introduced, the create-page shape and its three safety rails.** This is the smallest create
  form in the group, which makes it the clearest place to read the shape the others repeat. The page
  declares only its fields, its save call and its success step; the submit sequence lives once in
  `CreatePageBase.SubmitAsync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs`), which
  `CreateCategoryAsync` calls.
  1. **Validate before you mutate.** `SubmitAsync` ignores a submit while one is in flight,
     clears `SaveResult`, validates the form and
     returns with a warning toast when it is invalid, all before the service
     call. The server validates again; this pass keeps a round trip off the wire and puts the message next
     to the field. Errors are then collapsed and localized once by the shared `ErrorSummary`
     (`.../Pages/Categories/ConferenceCategoryCreate.razor`), whose comment records why
     de-duplication is needed: MudBlazor runs a field's annotations through `For` as well as through the
     shared delegate, so one empty field can report the same rule twice. `[Rubric §24, Forms, Validation &
     UX Safety]`. A failed save is kept on `SaveResult` for that summary and
     toasted through `NotifyOnFailure` with the page's localizer (passed as
     `new CreateSubmitOptions { Localizer = L }`), so the wording survives
     a snackbar timing out while the user is still reading the form.
  2. **Dirty tracking that cannot block its own redirect.** Every field change raises the base's
     `MarkDirty()` (wired through the field block's `OnFieldChanged`, `.../Pages/Categories/ConferenceCategoryCreate.razor`) and the markup mounts
     `<UnsavedChangesGuard IsDirty="IsDirty" IsDirtyAccessor="() => IsDirty" />`
     (`.../Pages/Categories/ConferenceCategoryCreate.razor`). The accessor is the load-bearing half:
     the guard prefers the live accessor over the parameter snapshot, because clearing the flag and
     calling `NavigateTo` without an intervening render would otherwise still prompt. On success the base
     clears `IsDirty` **before** it runs the page's success step, which is where the navigation happens.
  3. **Cancel on disposal.** The save delegate receives the base's `PageToken`,
     defined on `CancellablePageBase` as `_cts.LifetimeToken()`
     (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CancellablePageBase.cs`) rather than
     `_cts.Token`, because reading `Token` off a disposed source throws `ObjectDisposedException`; a
     submit that resumes after disposal gets a cancelled token instead. `SubmitAsync` treats
     `OperationCanceledException` as a quiet `false`, the expected teardown
     or InteractiveAuto render-mode transition outcome
     ([ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html)).
     `[Rubric §23, Front-End Performance & Rendering]`: an abandoned form does not keep a response alive
     for a component that no longer exists.
  `[Rubric §11, Security]` (assesses authorization at the boundary the user actually reaches): the route
  carries `@attribute [HasPagePermission(ConferencePermissions.CategoriesManage)]`
  (`.../Pages/Categories/ConferenceCategoryCreate.razor`), a permission check rather than a role name
  (see [`ConferencePermissions`](group-17-conference-domain.md#conferencepermissions)).
  `[Rubric §27, Internationalization]`: every label, breadcrumb, and success toast reads through `L`; the
  validation warning is the framework's own localized text.
- **Walkthrough**
  - `OnInitialized` builds the Home / Categories / Create breadcrumb trail and
    then builds the validation delegate once, so the bridge is created per page instance rather
    than per render.
  - The page's own form state is two fields: the `_model` and the `_validate` delegate. The captured `MudForm` is the base's `Form`, bound with `@ref="Form"`
    (`.../Pages/Categories/ConferenceCategoryCreate.razor`).
  - `CreateCategoryAsync` is one `SubmitAsync` call: the save posts `_model.ToNew()` with
    the token the base supplies, and the success step toasts `Snackbar.Created` and
    redirects to `ConferenceRoutePaths.ConferenceCategoryDetails(created.Id)` using the id the server
    returned. The base's `finally` always clears `IsSaving`, so a
    failed save leaves the create and cancel buttons enabled (both bound to `Disabled="IsSaving"`, `.../Pages/Categories/ConferenceCategoryCreate.razor`) rather than a stuck spinner.
  - `NavigateToList` is the cancel action, routed through
    [`ConferenceRoutePaths`](#conferenceroutepaths) rather than a literal.
    `[Rubric §25, Navigation & Information Architecture]`: the module routes the page navigates to are
    named in one file.
- **Why it's built this way**: one create shape repeated per entity keeps the organizer's mental model
  constant (fill, validate, save, land on the new record) while each page varies only in the fields it
  collects. With the fields declared once on
  [`ConferenceCategoryFormModel`](#conferencecategoryformmodel) and the submit rails declared once on
  [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase), the page is left with its route,
  its model, its save call and its success step.
- **Where it's used**: the `/conferencecategories/create` route
  (`.../Pages/Categories/ConferenceCategoryCreate.razor`), reached from
  [`ConferenceCategoryList`](#conferencecategorylist)'s create button; on success it hands off to
  [`ConferenceCategoryDetail`](#conferencecategorydetail).

### ConferenceCategoryDetail

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Categories/ConferenceCategoryDetail.razor.cs` · Level 5 · class (Blazor code-behind)

- **What it is**: the container half of the organizer's category console. It shows one
  [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto) with its children by
  route id, offers the inline category editor and the delete action, and hosts the item panel that owns the
  child-entity CRUD.
- **Depends on**: extends
  [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype)
  closed over [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto) and
  `ConferenceCategoryIdentifierType` (via `@inherits`, `.../Pages/Categories/ConferenceCategoryDetail.razor`).
  That base supplies the `Id` route parameter, `Record`, `Form`, `DeleteDialog`, `IsSaving`, `Toast`,
  `NavigationManager`, `LoadAsync`, `StartEditingAsync`, `SaveChangesAsync`, `DeleteRecordAsync` and
  `NavigateToList`, and it extends
  [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) for `LoadState`, `IsEditing`,
  `IsDirty`, `MarkDirty` and `EndEdit`. Also
  [`IConferenceCategoryUIService`](#iconferencecategoryuiservice),
  [`ConferenceCategoryEditModel`](#conferencecategoryeditmodel),
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) with
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator),
  [`ConferenceCategoryItemsPanel`](#conferencecategoryitemspanel),
  [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate) and
  [`ConferenceRoutePaths`](#conferenceroutepaths). Externals: MudBlazor
  `MudForm`, plus the `UnsavedChangesGuard`, `DetailLoadStateContent`, `ErrorSummary`, and
  `DeleteConfirmation` components from `MMCA.Common.UI`
  (`.../Pages/Categories/ConferenceCategoryDetail.razor`).
- **Concept introduced, the container/presentational split of a parent-with-children editor.** The class
  doc states the division: this page owns the loaded aggregate, the inline category editor,
  and the delete flow; the item CRUD lives in the presentational
  [`ConferenceCategoryItemsPanel`](#conferencecategoryitemspanel), which reloads the aggregate itself and
  hands the refreshed copy back through a callback that this page adopts in one line
  (`OnCategoryReloaded` sets `Record`). The page therefore has exactly one entry point for child data
  and no child-collection logic at all. The panel is rendered only in the read view, so the category editor
  and the item editors are never on screen together. `[Rubric §18, UI Architecture & Component Design]` (assesses
  decomposition) and `[Rubric §19, State Management & Data Flow]` (assesses single ownership of state): the
  category has one owner, this page.
  The second idea is that **the page writes no load, save or delete script**. The script lives in
  `EditableDetailPageBase`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/EditableDetailPageBase.cs`,
  [ADR-146](https://ivanball.github.io/docs/adr/146-ui-page-bases-and-list-shell.html)), and the page fills
  in six members. Four behaviors of that script are worth reading here.
  - **Load once per id.** The route `Id` is a typed `ConferenceCategoryIdentifierType` parameter, so there
    is no string parse. `OnParametersSetAsync` compares it with the id it last loaded, so a re-render does not refetch.
  - **The page body states a failed load.** `LoadState` becomes `Loaded`, `NotFound` or `Failed`, and a
    superseded response changes nothing. A failed load raises no toast: `DetailLoadStateContent` renders the
    not-found message, or an error with Retry.
    `[Rubric §29, Resilience & Business Continuity]`: not-found and failed are distinct rendered states.
  - **Refetch, do not patch.** A successful update is followed by a fresh `GetByIdAsync`, and the
    page renders the server's answer. That costs one extra read and removes an entire class of drift
    between what was saved and what is shown.
  - **A committed save ends the edit even when the reload fails.** The base holds a
    [`CommittedWriteReload`](group-15-common-ui-framework.md#committedwritereload). When the read back fails
    it shows the page's `Snackbar.SavedRefreshFailed` text as a warning, marks the page stale and still
    closes the editor, because the update already committed. The next edit reads the record again first.
  `[Rubric §8, Data Architecture]`: the save posts `_model.ToUpdated(record)`, which round-trips the
  `RowVersion` ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)).
  `[Rubric §11, Security]`: the route is gated by `HasPagePermission(ConferencePermissions.CategoriesManage)`
  (`.../Pages/Categories/ConferenceCategoryDetail.razor`), a permission that both the organizer and the
  content-editor capability sets include.
- **Walkthrough**
  - The six overrides: `Service` returns the injected `CategoryService`, `Localizer` returns `L`, `ListPath`
    is `ConferenceRoutePaths.ConferenceCategories`, `NameOf` returns the title for the delete prompt,
    `LoadEditModel` calls `_model.LoadFrom(record)`, and `ApplyEdit` returns `_model.ToUpdated(record)`.
    `IncludeChildren` keeps its default of `true`, which is what brings the items along.
  - `OnInitialized`: breadcrumbs and the validation delegate.
  - Editing, inherited: the edit button calls `StartEditingAsync`, which loads the edit model and opens the
    editor; Cancel is bound straight to `EndEdit`. `SaveChangesAsync` validates the form, posts the update,
    toasts a failure through `NotifyOnFailure` and stays in the editor, or reads the record back and closes
    it. A read back that answers not-found moves the page to its not-found body.
  - Deleting, inherited: `DeleteRecordAsync` asks the `DeleteConfirmation` dialog, seeded with the category
    title, and stops when the organizer backs out. On success it toasts and returns to the list; a refusal
    is toasted and the page stays.
  - `OnCategoryReloaded` is a one-liner.
- **Why it's built this way**: a category is only meaningful together with its items (a topic list, a
  session-level list, a locality list), so editing them on two routes would be worse than one composite
  page. Splitting the panel out keeps that composite page readable: the container is the size
  of any other detail page, and the child-entity concerns are in a component that can be read on its own.
- **Where it's used**: the `/conferencecategories/{Id:int}` route
  (`.../Pages/Categories/ConferenceCategoryDetail.razor`), reached from
  [`ConferenceCategoryList`](#conferencecategorylist) rows and
  [`ConferenceCategoryCreate`](#conferencecategorycreate)'s redirect. The items authored here are what
  [`ICategoryItemLookupService`](#icategoryitemlookupservice) resolves for the session and speaker pages.

### ConferenceCategoryList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Categories/ConferenceCategoryList.razor.cs` · Level 5 · class (Blazor code-behind)

- **What it is**: the category browse page for organizers and content editors: a server-paged grid with a single title search box,
  delete-with-confirmation, and a mobile card layout. It is a thin binding over the shared list-page base
  and the shared list shell.
- **Depends on**: extends
  [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) closed over
  [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto) (declared in
  markup at `.../Pages/Categories/ConferenceCategoryList.razor`);
  [`IConferenceCategoryUIService`](#iconferencecategoryuiservice),
  [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem) (mounted at
  `.../Pages/Categories/ConferenceCategoryList.razor`), which renders the grid, the
  [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem) and
  the shared `DeleteConfirmation`;
  [`ListPageActions`](group-15-common-ui-framework.md#listpageactions),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages),
  [`ConferenceRoutePaths`](#conferenceroutepaths), and
  [`Result`](group-01-result-error-handling.md#result).
- **Concept introduced, the list page as a set of overrides.** The base owns the machinery: the abstract
  `Title`, the grid and mobile-list reference plumbing, the `IsMobile` switch, the mobile paging, the
  filter save/restore contract, the inline `LoadFailed` state, the `OnBeforeFetchAsync` hook,
  `LoadServerDataAsync`, `MobilePageFetcher` and `ReloadActiveLayoutAsync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs` and its partial
  files). The shell owns
  the markup of both layouts, including the grid's inline failure content and its Retry button (the card
  list shows its own). This page
  supplies the following and nothing else.
  - The captured shell and, through it, the `GridRef` and `MobileListRef` overrides. The base uses the
    grid to restore rows-per-page and the current page after a back-navigation, and the card list to
    reload it when a same-route navigation restores other filters.
  - `SaveFilters` / `RestoreFilters` for the one search term.
    `[Rubric §25, Navigation & Information Architecture]`: a reader who opens a record and comes back finds
    the same view, not a reset grid.
  - One fetch, `FetchCategoriesAsync`, used by both layouts, and one filter builder,
    `ApplyFilters`, which turns the search string into a server-side `Title contains`
    filter. `LoadServerData` hands both to the base's `LoadServerDataAsync`;
    `FetchMobilePage` is the base's `MobilePageFetcher(FetchCategoriesAsync, ApplyFilters, "Title")`, which defaults the card list to `Title` ascending
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.PagedLoad.cs`).
    `[Rubric §12, Performance & Scalability]` and `[Rubric §23, Front-End Performance & Rendering]`: search,
    sort, and paging all execute where the data is, so the client never materializes a whole table.
    `[Rubric §22, Responsive & Cross-Browser]` (assesses a genuine mobile layout rather than a shrunk
    grid): the same service call backs both branches, selected by the base's `IsMobile`.
  Two details separate this page from its siblings. The shared fetch passes `includeChildren: true`, because both layouts render the child item count from the loaded collection
  (`.../Pages/Categories/ConferenceCategoryList.razor`). Among the module's organizer list pages only
  this one and the session list ask for children. And deletion is not reimplemented:
  `ListPageActions.DeleteWithConfirmationAsync` takes the shell's `DeleteDialog`, the label
  to show, the delete call, the toast service, the localized success text, an error formatter (here the
  fixed `ErrorMessages.DeleteFailed` sentence), and the reload callback.
  `[Rubric §1, SOLID]` and `[Rubric §15, Best Practices & Code Quality]`: confirm, delete, toast, reload has one
  implementation for all nine organizer list pages of the module.
  `[Rubric §29, Resilience & Business Continuity]`: a failed load offers a Retry in either layout instead of a
  dead list.
- **Walkthrough**: `ReloadActiveLayoutAsync` passes the shell's mobile list to the base's
  `ReloadActiveLayoutAsync(MobileInfiniteScrollList<TDto>?)` (`DataGridListPageBase.StatePersistence.cs`), which
  reloads whichever of the two layouts is live, and on a phone saves the filters first; it is the single
  reload entry point shared by search
  changes and post-delete refreshes. `OnSearchChanged` stores the term and returns that
  reload task directly rather than awaiting it; `OnMobileCardClick` and `NavigateToCreate` route through [`ConferenceRoutePaths`](#conferenceroutepaths). The grid's columns are
  `PropertyColumn`s over `Title`, `Sort`, `Type` and `CategoryItemCount`
  (`.../Pages/Categories/ConferenceCategoryList.razor`), all sortable, the last sorting on a
  count mapped server-side, with the delete action in a non-sortable `TemplateColumn`. Each data cell is a
  `RowLinkCell` to the detail page.
- **Why it's built this way**: several near-identical organizer browse surfaces are exactly the case a base
  class is for. Because each page is only its overrides, a change to paging, scroll restoration, the
  failure state, or the mobile switch lands in one place and every list inherits it.
- **Where it's used**: the `/conferencecategories` route
  (`.../Pages/Categories/ConferenceCategoryList.razor`, gated by
  `HasPagePermission(ConferencePermissions.CategoriesManage)`). Row links and cards navigate to
  [`ConferenceCategoryDetail`](#conferencecategorydetail); the create button opens
  [`ConferenceCategoryCreate`](#conferencecategorycreate).

### ConferenceCategoryItemsPanel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Categories/ConferenceCategoryItemsPanel.razor.cs` · Level 7 · class (Blazor component code-behind)

- **What it is**: the category-item half of the category detail page: the item-count header, the inline add
  form, and the item table with its inline edit row and delete action. It performs the child-entity
  mutations itself and hands the reloaded parent category back to the page.
- **Depends on**: [`ICategoryItemUIService`](#icategoryitemuiservice) for the mutations and
  [`IConferenceCategoryUIService`](#iconferencecategoryuiservice) for the reload;
  [`ConferenceCategoryDTO`](group-17-conference-domain.md#conferencecategorydto) and
  [`CategoryItemDTO`](group-17-conference-domain.md#categoryitemdto); the `CategoryItemIdentifierType`
  alias; [`ConferenceCategoryItemEditModel`](#conferencecategoryitemeditmodel) with
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator); [`CommittedWriteReload`](group-15-common-ui-framework.md#committedwritereload);
  [`IToastService`](group-15-common-ui-framework.md#itoastservice);
  [`IAppDialogService`](group-15-common-ui-framework.md#iappdialogservice) for the item delete
  prompt; [`ErrorMessages`](group-15-common-ui-framework.md#errormessages); and the
  `ActionErrorMessage` extension of
  [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions). Externals: MudBlazor `MudForm` and the shared `ErrorSummary` component
  (`.../Pages/Categories/ConferenceCategoryItemsPanel.razor`).
- **Concept introduced, the presentational child that owns its own writes.** This is a different split
  from the filter-bar style of presentational component. The panel takes the category as a `[Parameter]` and never mutates it; instead, every committed mutation re-reads the aggregate through
  `ReloadCategoryAsync` and, when that read succeeds, raises the refreshed copy on the
  `CategoryChanged` callback, which the page adopts. State therefore still has exactly one
  owner ([`ConferenceCategoryDetail`](#conferencecategorydetail)) while the write logic lives next to the
  markup that triggers it. `[Rubric §18, UI Architecture & Component Design]` and
  `[Rubric §19, State Management & Data Flow]`.
  Four details reward a close read.
  - **A committed item write is reported even when the reload fails (M252).** The panel holds its own
    [`CommittedWriteReload`](group-15-common-ui-framework.md#committedwritereload). After a successful add, update, or delete it
    toasts success (an add or update also closes its editor) and only then calls `ReloadCategoryAsync`. There `TryAdopt` either yields the refreshed category for the page or reports
    `Snackbar.SavedRefreshFailed` and marks the panel stale. Every later item edit or write calls
    `EnsureCurrentCategoryAsync` before it opens the row or posts: when nothing is stale it answers the shown `Category`; otherwise it re-reads through `EnsureCurrentAsync`, hands the result to the page, and answers `null` on a failed re-read so the write does not run. `StartEditingItemAsync`
    opens the row on the re-read category's copy of the item and does not open an item the re-read no
    longer contains, so an update posts what the server holds.
    `[Rubric §29, Resilience & Business Continuity]`.
  - **The panel injects the page's localizer.** Its template declares
    `@inject IStringLocalizer<ConferenceCategoryDetail> L`
    (`.../Pages/Categories/ConferenceCategoryItemsPanel.razor`), so the page and the panel share one
    resource file.
    `[Rubric §27, Internationalization]`.
  - **The two editors are mutually exclusive by construction.** `StartAddingItem` closes any open row edit and `StartEditingItemAsync` closes the add form, so the panel can never show two open
    editors at once. `[Rubric §24, Forms, Validation & UX Safety]`.
  - **The item delete prompt states its cascade.** Deleting an item also unassigns it from every session
    and speaker that carries it, so `DeleteItemAsync` does not use the generic `DeleteConfirmation`
    wording; it asks `IAppDialogService.ConfirmAsync` with the
    `DeleteItem.Title`, `DeleteItem.Message` (formatted with the item name) and
    `DeleteItem.Confirm` strings, `destructive: true` so the confirming button is drawn in the error
    color, and the `confirm-delete` test id held in `ConfirmDeleteTestId`, the id Common's
    `DeleteConfirmation` sets, so the E2E confirm helpers find the button. The cascade itself is
    server-side, in
    [`RemoveCategoryItemHandler`](group-18-conference-application.md#removecategoryitemhandler).
    `[Rubric §24, Forms, Validation & UX Safety]`.
  `[Rubric §21, Accessibility]`: every icon-only action carries an `aria-label` read from the localizer
  (`.../Pages/Categories/ConferenceCategoryItemsPanel.razor`).
  `[Rubric §8, Data Architecture]`: the item update is an optimistic-concurrency write. `StartEditingItemAsync`
  captures the item's `RowVersion` as the row opens (into `_editItemRowVersion`), and
  `UpdateItemAsync` puts it on the posted DTO. The UI service sends it as `If-Match`
  ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)), so a save over another organizer's newer edit of the same item answers
  412 instead of overwriting. `CategoryItemDTO` implements `IConcurrencyAware`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Categories/CategoryItemDTO.cs`) and
  carries the token. The add carries none, because there is no prior
  version of a new item to conflict with.
- **Walkthrough**
  - `OnInitialized` builds the validation delegate over the panel's own
    [`ConferenceCategoryItemEditModel`](#conferencecategoryitemeditmodel).
  - Add: `StartAddingItem` clears the model and the sort field and opens the form;
    `AddItemAsync` validates its own `MudForm`, runs
    `EnsureCurrentCategoryAsync`, builds a
    [`CategoryItemDTO`](group-17-conference-domain.md#categoryitemdto) stamped with the parent
    `CategoryId`, posts, and on a failed add toasts
    `addResult.ActionErrorMessage(L, L["Snackbar.ItemSaveFailed"].Value)`. That Common extension
    answers the fixed fallback for an `Unexpected` error, otherwise the API's own localized refusal, and the
    fallback again when that composes to nothing
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/ResultUiExtensions.cs`); the comment calls it
    a carve-out to ADR-027 Decision 9. On success it toasts, closes
    the form, and reloads.
  - Edit: `StartEditingItemAsync` seeds the row-edit fields, the row version included, from
    the re-read copy of the clicked item, and
    `UpdateItemAsync`, unlike the add, does **not** use a `MudForm`: it hand-checks
    `string.IsNullOrWhiteSpace(_editItemName)` and warns with the same resource key the model declares, because the row editor is inline in the table rather than a form. After
    `EnsureCurrentCategoryAsync` it builds the DTO with the captured `RowVersion` and
    posts; a failed update, such as a rename to an existing name (BR-138), surfaces through the same
    `ActionErrorMessage` call `AddItemAsync` uses, and a committed one toasts, closes
    the row, and reloads.
  - Delete: `DeleteItemAsync` confirms through the cascade-stating prompt described above and returns on `if (!confirmed)` when the organizer backs out. Only then
    does it set `_isSavingItem` and call `StateHasChanged()`, so a cancelled prompt never
    leaves the row actions disabled and, because the handler already yielded at the prompt, the
    disabled state renders before the delete completes. It runs
    `EnsureCurrentCategoryAsync`, deletes, and on a failed delete toasts
    `deleteResult.ActionErrorMessage(L, L["Snackbar.ItemDeleteFailed"].Value)`, so an
    API-stated refusal shows the API's own message as the add and update paths do and only an
    unexpected fault keeps the fixed text. A committed delete toasts and
    reloads, and a `finally` clears `_isSavingItem`.
  - `ReloadCategoryAsync`: re-reads the category with children and raises
    `CategoryChanged` only when `TryAdopt` succeeds; the comment states that a failed
    reload is not a failed write.
  - `EnsureCurrentCategoryAsync`: the stale-repair step described above.
  - Disposal: the panel owns its own `CancellationTokenSource` and implements the
    standard `Dispose(bool)` pattern, because it is a component rather than a page and so has no
    `PageToken` from [`CancellablePageBase`](group-15-common-ui-framework.md#cancellablepagebase). Every service call
    (add, update, delete, and the category reload) takes the `LifetimeToken` property (`_cts.LifetimeToken()`)
    instead of `_cts.Token`, so a call resuming after disposal sees a cancelled token rather than an
    `ObjectDisposedException`.
- **Why it's built this way**: the item CRUD is the bulk of what a category console does. Keeping it in a
  presentational panel that reloads the aggregate itself leaves the page with one aggregate, one editor,
  and one callback.
- **Where it's used**: rendered once by [`ConferenceCategoryDetail`](#conferencecategorydetail) as
  `<ConferenceCategoryItemsPanel Category="Record" CategoryChanged="OnCategoryReloaded" />`
  (`.../Pages/Categories/ConferenceCategoryDetail.razor`).

### ActivityDetail

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Activities/ActivityDetail.razor.cs` · Level 7 · class (Blazor code-behind)

- **What it is**: the activity record page for organizers and content editors. It loads one activity by route id, inline-edits every field except the owning event, and deletes with confirmation (class doc).
- **Depends on**: extends [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype) closed over [`ActivityDTO`](group-17-conference-domain.md#activitydto) and `ActivityIdentifierType` (`ActivityDetail.razor`), which supplies `Id`, `Record`, `Form`, `DeleteDialog`, `IsSaving`, `Toast`, `NavigationManager` and the load, edit, save and delete script, and which extends [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) for `LoadState`, `LoadGuard` (a [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard)), `IsEditing`, `IsDirty`, `MarkDirty` and `EndEdit`. Also [`IActivityUIService`](#iactivityuiservice), [`IEventLookupService`](#ieventlookupservice) returning [`EventInfo`](#eventinfo), [`ActivityEditModel`](#activityeditmodel), [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) with [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator), the `NotifyOnFailure` extension of [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions), [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate) and [`ConferenceRoutePaths`](#conferenceroutepaths). Externals: `System.Globalization`, MudBlazor's `MudForm`, the shared `UnsavedChangesGuard`, `DetailLoadStateContent`, `ErrorSummary`, `DeleteConfirmation` and `ExternalLink` components, and the `IStringLocalizer<ActivityDetail>` from the template.
- **Concept introduced, culture-formatted display and the field that is deliberately not editable.** The load, edit, save and delete script is inherited; [`ConferenceCategoryDetail`](#conferencecategorydetail) walks through it. Four things are specific here.
  1. **Two computed display properties.** `EventName` resolves the record's `EventId` against the lookup and falls back to the invariant-culture id, so the read-only event line never renders blank. `TimeRange` formats the window as one localized sentence by passing the start (`"f"`, full date and short time) and the end (`"t"`, short time) rendered in `CultureInfo.CurrentCulture` into the `Text.TimeRange` resource; the joining wording lives in the `.resx`, not in the code, so a locale can reorder or reword the range. `[Rubric §27, Internationalization]` (assesses whether user-visible text and formats follow the request culture, [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)).
  2. **The immutable field on an editable record.** [`ActivityEditModel`](#activityeditmodel) has no event property and re-sends `EventId` from the loaded record, so this form cannot even express a move between events, which is the rule the class doc states. `[Rubric §24, Forms, Validation & UX Safety]`.
  3. **A cross-field rule through the base's hook.** The base calls `CheckEdit` once the form itself is valid. The override asks the model's shared `ScheduleErrorKey()`, stores the localized message in `_scheduleError` (shown in a `MudAlert` below the error summary) and returns it. A non-null answer stops the save, and the base shows it as a warning toast. The rule itself lives once on [`ActivityFormModel`](#activityformmodel), so the create and edit paths validate a window identically. `[Rubric §15, Best Practices & Code Quality]`.
  4. **A second read guarded by the load's generation.** `OnRecordLoadedAsync` runs after the base adopted the activity and fetches the event lookup once per page instance. After the await it checks `LoadGuard.IsCurrent(generation)`, so an answer that belongs to a superseded load changes nothing. A failed lookup is toasted through `NotifyOnFailure`; the activity stays on screen with the raw event id. `[Rubric §29, Resilience & Business Continuity]`.
- **Walkthrough**
  - The required overrides: `Service` returns `ActivityService`, `Localizer` returns `L`, `ListPath` is `ConferenceRoutePaths.Activities`, `NameOf` returns the activity name for the delete prompt, `LoadEditModel` calls `_model.LoadFrom(record)` and clears `_scheduleError`, and `ApplyEdit` returns `_model.ToUpdated(record)`.
  - The optional overrides: `CheckEdit` and `OnRecordLoadedAsync`, described above.
  - `OnInitialized`: breadcrumbs plus the validation delegate.
  - `CancelEditing`: clears `_scheduleError` and calls the base's `EndEdit()`, so neither a stale cross-field error nor the unsaved-changes guard can fire after a cancel.
  - The template binds the inherited methods directly: `LoadAsync` as the Retry of `DetailLoadStateContent`, `StartEditingAsync`, `SaveChangesAsync`, `DeleteRecordAsync` and `NavigateToList` on the buttons.
- **Why it's built this way**: an activity is a per-event programme item, so its name, window, order and venue are freely editable while its owning event is not. The base's re-fetch after a save keeps the concurrency token current for the next edit, and a save whose read back answers not-found (someone else deleted the record) leaves the page on the same not-found body a bad id shows.
- **Where it's used**: the `/activities/{Id:int}` route gated by `[HasPagePermission(ConferencePermissions.ActivitiesManage)]` (`ActivityDetail.razor`; see [`HasPagePermissionAttribute`](group-15-common-ui-framework.md#haspagepermissionattribute) and [`ConferencePermissions`](group-17-conference-domain.md#conferencepermissions)), reached from [`ActivityList`](#activitylist) rows and from [`ActivityCreate`](#activitycreate)'s success redirect. It edits the aggregate the [`Activity`](group-17-conference-domain.md#activity) entity models. The page is covered by `ActivityDetailTests`, `ActivityDetailDeleteTests` and `ActivityDetailSavedRefreshFailedTests` (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Activities/`).

---

### ActivityCreate

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Activities/ActivityCreate.razor.cs` · Level 10 · class (Blazor code-behind)

- **What it is**: the organizer and content-editor form that schedules an activity, meaning a social or networking item attached to an event (a party, a coffee connect, an after-party, a closing ceremony). It collects the name, the owning event, the start and end of the window as separate date and time pickers, the display order, and an optional off-site venue (class doc).
- **Depends on**: [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) (`ActivityCreate.razor`), which supplies `Toast`, `Form`, `IsSaving`, `IsDirty`, `SaveResult`, `MarkDirty` and `SubmitAsync` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs`) and, through [`CancellablePageBase`](group-15-common-ui-framework.md#cancellablepagebase), the disposal-safe `PageToken` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CancellablePageBase.cs`). Also [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions), [`IActivityUIService`](#iactivityuiservice), [`IEventLookupService`](#ieventlookupservice) returning [`EventInfo`](#eventinfo), [`ActivityCreateModel`](#activitycreatemodel), [`EventInfoDefaults`](#eventinfodefaults) (which wraps [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector)), [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) with [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator), [`ConferenceRoutePaths`](#conferenceroutepaths), and [`ErrorMessages`](group-15-common-ui-framework.md#errormessages). Externals: `NavigationManager`, `TimeProvider`, MudBlazor's `MudForm` (bound as `@ref="Form"`) and `BreadcrumbItem`, and the `IStringLocalizer<ActivityCreate>` from the template (`ActivityCreate.razor`).
- **Concept introduced, the cross-field rule that lives outside the form.** The text-field rules on this page are declared on [`ActivityFormModel`](#activityformmodel) and executed by MudBlazor through the shared `_validate` delegate. The schedule window is not: the model's DataAnnotations do not state "end not before start" across four controls. `ValidateSchedule` therefore asks the model's shared `ActivityFormModel.ScheduleErrorKey()` (the same rule the detail page's editor asks) and puts the localized message for the key it answers in `_scheduleError` instead of the form's error list, and the markup renders that string in its own `MudAlert` above the shared error summary (`ActivityCreate.razor`). A cross-field failure therefore reads like every other validation error to the organizer even though `MudForm` knows nothing about it. `[Rubric §24, Forms, Validation & UX Safety]` (assesses whether a form can express only legal input and explains a rejection in place): the check runs as the base's pre-check, after the form validates and before anything is posted (`PreCheckCreate`), and the warning toast quotes the specific message rather than a generic one.
  The second idea is the **two-stage smart default**, which removes the two most common clicks without hiding either field.
  1. The event picker is seeded by [`EventInfoDefaults.SelectCurrentOrNextId`](#eventinfodefaults) against `TimeProvider.GetUtcNow().UtcDateTime`, rather than the weaker "auto-select when exactly one exists" rule. That helper is the accessor triple over [`CurrentEventSelector.SelectCurrentOrNext`](group-17-conference-domain.md#currenteventselector) written once (each event's start date, end date and IANA time zone), so the five create pages that need an event (activity, partner, room, session, sponsor) pick their default the same way; it answers `null` when the lookup failed or there is no event to pick. The clock is the injected `TimeProvider`, not the static `DateTime.UtcNow`, so "current or next" is a dependency a test can control. The event stage uses `??=`, so an event already set is kept, and the choice is remembered in `_defaultEventId`.
  2. `ApplyEventDateDefaults` then seeds **both** date pickers with the selected event's first day, and re-runs on every event change through `OnEventSelected`. It remembers the day it last seeded in `_seededDay`, and overwrites a picker only when it is empty or still holds that seeded day. So an untouched date follows the next event the organizer picks, while a date the organizer chose is kept. `[Rubric §24, Forms, Validation & UX Safety]`.
  The event lookup is explicitly non-critical: a failed load leaves the picker empty and the picker's own `Required` error guides the user (with `PreCheckCreate` checking the event again), rather than blocking the page. `[Rubric §29, Resilience & Business Continuity]`.
  The third idea is the **seeded form is not a dirty form**. The defaults above land after the first render and echo back through the pickers' change notifications, so a naive "any change marks dirty" rule would prompt about unsaved changes on a form the user never touched. The field block raises `OnFieldChanged` (`ActivityFormFields.razor`) into `OnFormFieldChanged`, which calls the base's `MarkDirty` only when `IsAsSeeded` is false: the event still equals `_defaultEventId`, every text field is empty (`AreTextFieldsEmpty`), both dates are empty or the seeded day (`IsSeededOrEmpty`), both times are unset and the sort order is `0`. Cancel on an untouched form therefore leaves without the `UnsavedChangesGuard` prompt (`ActivityCreate.razor`). `[Rubric §24, Forms, Validation & UX Safety]`.
  The fourth idea is the **shared create pipeline**. `CreateActivityAsync` is one call to the base's `SubmitAsync`, passing the save (`ActivityService.AddAsync(_model.ToNew(_eventId!.Value), ct)`), the success step (toast and navigate) and `new CreateSubmitOptions { Localizer = L, PreCheck = PreCheckCreate }`. The base owns the rest: it ignores a submit with no form or one already saving, clears `SaveResult` and validates, runs the pre-check, saves on `PageToken`, on success clears `SaveResult` and `IsDirty` before calling the success step, on failure keeps the result for the template's `ErrorSummary` (`ActivityCreate.razor`) and toasts it through `NotifyOnFailure` with the page's localizer, swallows `OperationCanceledException`, and always clears `IsSaving`. The page holds no `CancellationTokenSource` and no dispose code of its own: `CancellablePageBase` cancels and disposes its source once on dispose and returns an already-cancelled token afterwards. See [ADR-146](https://ivanball.github.io/docs/adr/146-ui-page-bases-and-list-shell.html). `[Rubric §15, Best Practices & Code Quality]`, `[Rubric §29, Resilience & Business Continuity]`.
- **Walkthrough**
  - `OnInitialized`: three breadcrumbs, then the validation delegate over `_model`.
  - `OnInitializedAsync`: loads the events through `PageToken`, resolves and records the default event, applies the date defaults, and swallows `OperationCanceledException` as the expected disposal or InteractiveAuto transition outcome ([ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html)).
  - `PreCheckCreate`: a missing event answers with `ErrorMessages.ValidationError`; otherwise `ValidateSchedule` decides, and its specific message is returned on failure.
  - `CreateActivityAsync`: the `SubmitAsync` call above; on success it toasts `Snackbar.Created` and routes to `ConferenceRoutePaths.ActivityDetails(created.Id)` using the database-generated key.
  - `NavigateToList`: the Cancel button's target (`ActivityCreate.razor`).
- **Why it's built this way**: an activity belongs to exactly one event and its schedule is a window rather than a point, so the form's job is to make the window easy to enter and impossible to invert. Defaulting the event and both dates from the selected conference removes the routine clicks, comparing against those defaults keeps them from counting as edits, and keeping the window check in the page's pre-check lets one message name the actual problem (a missing part versus an inverted window) instead of a generic "invalid form".
- **Where it's used**: the `/activities/create` route gated by `[HasPagePermission(ConferencePermissions.ActivitiesManage)]` (`ActivityCreate.razor`; permission constant at `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Authorization/ConferencePermissions.cs`, see [`HasPagePermissionAttribute`](group-15-common-ui-framework.md#haspagepermissionattribute) and [`ConferencePermissions`](group-17-conference-domain.md#conferencepermissions)), reached from [`ActivityList`](#activitylist)'s create button; on success it hands off to [`ActivityDetail`](#activitydetail).
- **Caveats / not-in-source**: `StartsAt` and `EndsAt` compose local `DateTime` values from the pickers with no time-zone conversion, even though the event's `TimeZone` is available on [`EventInfo`](#eventinfo) and is used for the default-event choice. That matches the contract: [`ActivityDTO`](group-17-conference-domain.md#activitydto) documents both times as event-local, and the [`Activity`](group-17-conference-domain.md#activity) entity stores them as wall-clock values in the owning event's time zone.

---

### ActivityList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Activities/ActivityList.razor.cs` · Level 10 · class (Blazor code-behind)

- **What it is**: the organizer and content-editor browse page for activities: a server-paged `MudDataGrid` with a name search, start-time, venue and display-order columns, an event filter, a mobile card layout, and delete-with-confirmation (class doc).
- **Depends on**: extends [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) closed over [`ActivityDTO`](group-17-conference-domain.md#activitydto), which itself extends [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) and supplies `Toast`, `IsMobile`, `LoadServerDataAsync`, `MobilePageFetcher`, `ReloadActiveLayoutAsync`, the event lookup and the persisted event filter. It injects [`IActivityUIService`](#iactivityuiservice) and renders inside a [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem) (`_shell`; markup at `ActivityList.razor`), which owns the grid, the [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem), the delete dialog and the inline retry. It also uses [`ListPageActions`](group-15-common-ui-framework.md#listpageactions), [`ErrorMessages`](group-15-common-ui-framework.md#errormessages), [`ConferenceRoutePaths`](#conferenceroutepaths), and [`Result<T>`](group-01-result-error-handling.md#result) as the fetch's return type.
- **Concept introduced, the event-filtered list page as a thin override set.** Once the base class owns the event lookup, the persisted `eventId` filter and the current-or-next default, and the shell owns the layouts, a list page is reduced to a handful of small overrides, and this page is the clearest place to read them.
  - `SavePageFilters` / `RestorePageFilters` persist only the page's **own** filter, the search string; the event choice is the base's business.
  - `ReloadForEventFilterAsync` tells the base how to refresh this page, which here means "reload whichever layout is on screen" through the base's `ReloadActiveLayoutAsync(_shell?.MobileList)` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.StatePersistence.cs`).
  - `ApplyFilters` adds the search term as a `contains` filter on `Name` and then calls the base's `ApplyEventFilter`, which adds `EventId` equals when a scope is selected (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Common/EventFilteredListPageBase.cs`). For activities that key needs no special handling: `EventId` is a real Activity column, so it travels straight through the generic filter pipeline (class doc). Contrast [`SpeakerList`](#speakerlist), where a speaker has no such column and the endpoint resolves the key through joins.
  - `GridRef` and `MobileListRef` hand the base the shell's `Grid` and `MobileList` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Lists/ListPageShell.razor.cs`), each null unless its own layout is rendered.
  `[Rubric §15, Best Practices & Code Quality]` (assesses whether shared behavior is factored rather than repeated) and `[Rubric §1, SOLID]`: the base defines the algorithm, the page supplies the varying steps ([ADR-146](https://ivanball.github.io/docs/adr/146-ui-page-bases-and-list-shell.html)).
  The **startup race** is solved entirely in the base: every fetch the base runs, grid or mobile, awaits `OnBeforeFetchAsync` first (`DataGridListPageBase.PagedLoad.cs`, `DataGridListPageBase.Fetch.cs`, `DataGridListPageBase.Layout.cs`), which `EventFilteredListPageBase` overrides to wait for the event load (`EventFilteredListPageBase.cs`), because the grid's first `ServerData` call can run ahead of initialization and `ApplyFilters` reads the selected event. The page awaits nothing itself.
  Both layouts share **one fetch**, `FetchActivitiesAsync`: the grid passes it to `LoadServerDataAsync` and the phone list gets it wrapped by `MobilePageFetcher`. What is specific to activities is the **mobile sort**: `FetchMobilePage` pins `"StartTime"` with the default ascending direction (`DataGridListPageBase.PagedLoad.cs`) because, as the comment says, the programme reads chronologically, while the desktop grid lets the organizer re-sort any sortable column. The two layouts share filters and a data contract but not ordering. `[Rubric §22, Responsive & Cross-Browser]`: one DTO feeds the desktop grid and the mobile infinite-scroll list, switched on the base's `IsMobile`. `[Rubric §12, Performance & Scalability]`: paging, searching, sorting and filtering all happen server-side.
- **Walkthrough**
  - `FormatStartTime`: the start time in the grid cell and on the phone card, rendered in the viewer's culture (`"g"`, short date plus short time). `[Rubric §27, Internationalization]`.
  - `OnSearchChanged`: store the term, reload the active layout.
  - `LoadServerData`: hand the base the shared fetch and `ApplyFilters`.
  - `FetchMobilePage`: the same fetch and filters through `MobilePageFetcher`, with the chronological sort pinned.
  - `OnMobileCardClick`: a card opens the activity's detail page.
  - `DeleteActivityAsync`: delegates the whole confirm, delete, toast and reload sequence to [`ListPageActions`](group-15-common-ui-framework.md#listpageactions), passing the shell's `DeleteDialog`, the activity name, the delete call, the toast service, the success message, the fixed `ErrorMessages.DeleteFailed` sentence and the reload.
  - `NavigateToCreate` / `NavigateToDetails`: route constants, never literals. `[Rubric §25, Navigation & Information Architecture]`.
  - The grid's inline error state retries through the shell's own `RetryAsync` (`ListPageShell.razor.cs`), so the page declares none.
- **Why it's built this way**: an organizer works one conference at a time, so scoping to an event is the default rather than an option, and the base class makes that scoping identical on every event-scoped list page that derives from it; the shell keeps the layout markup identical too.
- **Where it's used**: the `/activities` route gated by `[HasPagePermission(ConferencePermissions.ActivitiesManage)]` (`ActivityList.razor`), linking on to [`ActivityCreate`](#activitycreate) and [`ActivityDetail`](#activitydetail).

---

### QuestionFormModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Questions/QuestionFormModel.cs` · Level 2 · class (abstract base form model)

- **What it is**: the editable question fields that the create page and the detail page's inline editor
  have in common: the question text with its rules, the display order, and the required flag. It is
  abstract, and the two concrete models derive from it.
- **Depends on**: [`QuestionDTO`](group-17-conference-domain.md#questiondto) for the text cap;
  `System.ComponentModel.DataAnnotations`. Its subclasses are
  [`QuestionCreateModel`](#questioncreatemodel) and [`QuestionEditModel`](#questioneditmodel).
- **Concept introduced, one shared model as the anti-drift device between a create form and an edit
  form.** The form-model mechanism itself is introduced on
  [`ConferenceCategoryItemEditModel`](#conferencecategoryitemeditmodel); what this type adds is the
  abstract base. Two pages edit a question: `/questions/create` and the inline editor on
  `/questions/{Id}`. Both bind the *same* `QuestionFormFields` component
  (from `QuestionCreate.razor` and `QuestionDetail.razor`), and that
  component's `Model` parameter is typed as `QuestionFormModel`. The consequence is structural rather than
  conventional: a question text the create page accepts is a question text the detail page accepts,
  because the form rules for that field are one `[Required]` and one `[MaxLength]` on this base, and
  neither page declares a rule of its own for it.
  `[Rubric §24, Forms, Validation & UX Safety]`: a create form and an edit form that disagree on a rule is
  a classic source of "it saved yesterday and will not save today"; the shared base removes the
  possibility. `[Rubric §1, SOLID]` (assesses whether shared behavior is factored to one owner): the base
  holds what is common, the subclasses hold only what differs (what a post looks like).
  `[Rubric §15, Best Practices & Code Quality]`: `QuestionDTO.QuestionTextMaxLength` is `1000`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Questions/QuestionDTO.cs`) and is
  referenced, never copied.
- **Walkthrough**
  - `QuestionTextRequiredKey`: the resource key `"Validation.QuestionTextRequired"`, quoted both by the model's `[Required]` and by the field's `RequiredError`
    in `QuestionFormFields.razor`.
  - `QuestionText`: required, capped at `QuestionDTO.QuestionTextMaxLength`, rendered
    as a two-line text field whose `MaxLength` and `Counter` read the same constant.
  - `Sort` and `IsRequired`: plain properties. The doc comment records why they live
    here at all: DataAnnotations cannot express either rule, but keeping them on the model
    lets one object carry the whole form instead of a parallel set of loose page fields.
- **Why it's built this way**: the alternative (each page owning its own fields plus its own copy of the
  rules) makes every rule change a two-file edit with no compiler help. Abstract rather than concrete because there is no
  scenario that binds "just the shared part": every use is a create or an edit.
- **Where it's used**: as the base of [`QuestionCreateModel`](#questioncreatemodel) and
  [`QuestionEditModel`](#questioneditmodel), and as the declared parameter type of the shared
  `QuestionFormFields` component.

### PartnerFormModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Partners/PartnerFormModel.cs` · Level 2 · class (abstract base form model)

- **What it is**: the editable partner fields shared by the create page and the detail page's inline
  editor: name, description, logo URL, website URL, partner type, and display order.
- **Depends on**: [`PartnerDTO`](group-17-conference-domain.md#partnerdto) for the four length caps
  and [`AbsoluteUrlAttribute`](group-15-common-ui-framework.md#absoluteurlattribute)
  for the two URL fields; [`PartnerType`](group-17-conference-domain.md#partnertype).
  Its subclasses are [`PartnerCreateModel`](#partnercreatemodel) and
  [`PartnerEditModel`](#partnereditmodel).
- **Concept introduced**: none new. This is the partner-side instance of the shared-base form model
  taught on [`ConferenceCategoryFormModel`](#conferencecategoryformmodel) and
  [`QuestionFormModel`](#questionformmodel): the create and edit pages bind one type and one field block
  (`PartnerFormFields.razor`), so the two forms share every rule declared here. `[Rubric §24, Forms, Validation & UX Safety]` and
  `[Rubric §15, Best Practices & Code Quality]` apply for the same reasons.
- **Walkthrough**
  - `NameRequiredKey`: the resource key `"Error.NameRequired"`, quoted by `Name`'s
    `[Required]` and, per the doc comment, by the field's `RequiredError`.
  - `Name`: required, capped at `PartnerDTO.NameMaxLength`.
  - `Description`: optional, capped at `PartnerDTO.DescriptionMaxLength`.
  - `LogoUrl` and `WebsiteUrl`: optional, each validated by
    `[AbsoluteUrl(ErrorMessage = "Error.AbsoluteUrl")]` plus its own `PartnerDTO` length cap. Unlike
    `Name` and `Description`, these two fields carry a format rule as well as a length rule.
  - `PartnerType`: defaults to `PartnerType.Community`, the doc comment explaining that this
    is deliberately harmless because, unlike a sponsorship tier, a partner type carries no commercial
    weight.
  - `Sort`: plain `int`, display order within the partner type.
- **Why it's built this way**: the same anti-drift argument as
  [`ConferenceCategoryFormModel`](#conferencecategoryformmodel): one field block, bound by both
  consuming pages, cannot fall out of sync with itself.
- **Where it's used**: base of [`PartnerCreateModel`](#partnercreatemodel) and
  [`PartnerEditModel`](#partnereditmodel); bound by [`PartnerCreate`](#partnercreate) and
  [`PartnerDetail`](#partnerdetail) through their respective model fields, and the declared
  parameter type of the shared `PartnerFormFields` component. `ClientUrlValidationTests` pins its two URL
  rules (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/ClientUrlValidationTests.cs`).

### PublicAiAssistant

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.AiAssistant` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/AiAssistant/PublicAiAssistant.razor.cs` · Level 2 · class (Blazor code-behind)

- **What it is**: the public "use the schedule in your AI assistant" page (ADR-138). It shows the Conference MCP server's URL with a copy button, the setup steps for Claude Desktop,
  Claude Code and ChatGPT connectors, the server's six read-only tools in plain words, and a privacy line.
  It is anonymous because the MCP endpoint itself is anonymous and serves public schedule data only.
- **Depends on**: `IConfiguration` for the URL,
  [`IClipboardService`](group-26-device-capability-layer.md#iclipboardservice) for the copy,
  [`IToastService`](group-15-common-ui-framework.md#itoastservice) and
  [`ToastSeverity`](group-15-common-ui-framework.md#toastseverity) for the outcome. Externals:
  Blazor (`ComponentBase`, `[Inject]`, `OnInitialized`), `IDisposable`, MudBlazor cards and buttons, and the
  `IStringLocalizer<PublicAiAssistant>` the template injects as `L`.
- **Concept introduced, a discovery page driven by configuration.** The page owns no data; it explains how
  to point an external AI assistant at an endpoint whose address differs per environment.
  1. **The URL is configuration, never a literal.** `ServerUrlKey` is the constant `"Mcp:ServerUrl"`, read once in `OnInitialized`. The remarks record where the value
     comes from on each head: the Web head reads its own settings and forwards the value to the
     WebAssembly client through `/client-config`, so each web environment shows its own gateway's
     `/mcp`, while the MAUI head embeds the production value. A missing value degrades rather than
     breaks: the card renders `ServerUrl.Unavailable` and no copy button, `CopyUrlAsync` returns early, and `ClaudeCodeCommand` falls back to a `<url>` placeholder inside
     `claude mcp add --transport http adc ...`, the command the setup card renders.
  2. **The tool list is resource keys, not text.** `ToolKeys` holds the six keys
     (`Tools.ListEvents` through `Tools.NowNext`) in the order the MCP server declares its tools, and the
     markup renders each through `L`.
     `[Rubric §27, Internationalization]`: every heading, step, tool description and toast reads through
     `L`.
  3. **The copy is cancelled when the page goes away.** A private `CancellationTokenSource` is
     read through `LifetimeToken` (`_cts.LifetimeToken()`), whose comment records
     why: reading `Token` off a disposed source throws, and `Dispose(bool)` cancels before
     it disposes. `CopyUrlAsync` passes that token to `SetTextAsync`, shows
     `Snackbar.Copied` as a success or `Snackbar.CopyFailed` as a warning from the returned flag, and ignores `OperationCanceledException`. The page derives from
     `ComponentBase` directly, so it carries this pattern itself rather than inheriting it.
     `[Rubric §23, Front-End Performance & Rendering]`.
  `[Rubric §11, Security]`: the route carries `@attribute [AllowAnonymous]`, and the type is named in the anonymous allowlist checked by
  `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Api/AnonymousEndpointTests.cs`, so making
  another page anonymous is a reviewed change rather than a silent one.
- **Walkthrough**
  - `Title`: the localized page title.
  - `OnInitialized`: the only lifecycle override; it reads `ServerUrlKey` into `_serverUrl`.
  - Markup: four cards (URL and copy button, setup steps per assistant, the tools, the privacy line), each card heading rendered as an `h2` and each assistant's
    heading as an `h3`, the copy button with its own `aria-label`, and
    `data-testid` hooks on the URL, copy button, command, tool list and privacy text
    that `PublicAiAssistantTests` queries (it clicks the copy button through its `aria-label`).
- **Why it's built this way**: the MCP server's address is a deployment fact, so the page reads it from
  configuration on every head instead of carrying one gateway's address into every environment; and the
  tool list lives in resources so the page can describe the server in each supported culture without code
  changes.
- **Where it's used**: the `/conference/ai-assistant` route, named as
  [`ConferenceRoutePaths`](#conferenceroutepaths)`.PublicAiAssistant`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/ConferenceRoutePaths.cs`) and reached
  from the `Nav.AiAssistant` menu entry that [`ConferenceUIModule`](#conferenceuimodule) registers
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/ConferenceUIModule.cs`). Covered by
  `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Public/PublicAiAssistantTests.cs`.

### QuestionCreateModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Questions/QuestionCreateModel.cs` · Level 3 · class (sealed form model)

- **What it is**: the form model for the organizer question-creation page. It adds the two fields that are
  chosen once at creation and never edited afterwards (the target entity and the input type) and knows how
  to turn itself into the [`QuestionDTO`](group-17-conference-domain.md#questiondto) the create posts.
- **Depends on**: [`QuestionFormModel`](#questionformmodel) (base),
  [`QuestionDTO`](group-17-conference-domain.md#questiondto), and the `QuestionIdentifierType` alias
  ([ADR-048](https://ivanball.github.io/docs/adr/048-primitive-identifier-type-aliases.html)).
- **Concept introduced, the model owns the shape of the post.** The page validates and calls the service;
  it does not build the DTO field by field. `ToNew` is the one place that maps form state
  onto the wire contract, which keeps the page's save handler down to "validate, map, post, navigate".
  `[Rubric §18, UI Architecture & Component Design]` (assesses whether logic sits outside the component
  where it can be reasoned about alone): mapping is a pure function of the model, testable without a
  renderer. `[Rubric §9, API & Contract Design]` (assesses how the client fills the contract): the create
  post is a full `QuestionDTO`, not a partial patch.
- **Walkthrough**
  - `QuestionEntity` defaults to `"Session"` and `QuestionType` defaults to
    `"Rating"`, the common combination, so the organizer's most frequent case needs no interaction. Both
    render as `MudSelect` pickers only on the create leg, gated by the field block's `ShowTargetPickers`
    parameter (`QuestionFormFields.razor`).
  - `ToNew()` projects the model onto a `QuestionDTO` with `Id = default`; the
    in-code comment records that the create handler always allocates the id inside the
    reserved range. Neither the model nor [`QuestionCreate`](#questioncreate) carries any identifier
    policy: [`CreateQuestionHandler`](group-18-conference-application.md#createquestionhandler) owns it.
- **Why it's built this way**: an entity/type pair chosen at creation determines how every answer to the
  question will be captured, so it belongs to the create form only; putting it on the create model rather
  than the shared base is what makes [`QuestionEditModel`](#questioneditmodel) structurally unable to
  change it.
- **Where it's used**: the `_model` field of [`QuestionCreate`](#questioncreate),
  bound to its form and read at the post in its `CreateQuestionAsync`.

### QuestionEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Questions/QuestionEditModel.cs` · Level 3 · class (sealed form model)

- **What it is**: the form model for the inline editor on the question detail page. It loads itself from
  the question that was fetched and projects itself back onto an updated
  [`QuestionDTO`](group-17-conference-domain.md#questiondto).
- **Depends on**: [`QuestionFormModel`](#questionformmodel) (base) and
  [`QuestionDTO`](group-17-conference-domain.md#questiondto).
- **Concept introduced, the edit buffer plus the concurrency round trip.** Two mechanisms are worth
  reading closely.
  1. **The loaded record is never mutated.** `LoadFrom` copies the three editable values off
     the fetched DTO into the model; the editor binds the model and the read view renders from the DTO.
     Cancelling an edit therefore needs no undo: the edited values are simply abandoned, and the read view
     still shows exactly what the server last returned. `[Rubric §19, State Management & Data Flow]` (assesses where mutable state
     lives and how long it lives): the edit buffer is a separate object, and every editing session
     starts by loading it again.
  2. **`ToUpdated` round-trips what it must not change.** The new DTO carries the edited
     `QuestionText`, `Sort`, and `IsRequired` over the loaded record's `Id`, `RowVersion`,
     `QuestionEntity`, and `QuestionType`. `RowVersion` is the client half of the optimistic-concurrency
     contract in [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html) (the UI
     service sends it as the `If-Match` header): a stale editor loses the write instead of silently overwriting a newer one. `QuestionEntity` and
     `QuestionType` are re-sent unchanged because the update contract is a full replacement, not a patch.
     `QuestionSource` is left unset: the update request has no such field, so an edit cannot change it.
     `[Rubric §8, Data Architecture]` (assesses how concurrent writes are reconciled and how immutable
     fields are protected).
  Both methods open with `ArgumentNullException.ThrowIfNull`, so a null argument fails at
  the call rather than as a `NullReferenceException` several lines later. `[Rubric §15, Best Practices &
  Code Quality]`.
- **Walkthrough**
  - `LoadFrom(QuestionDTO question)`: copies `QuestionText`, `Sort`, `IsRequired`.
  - `ToUpdated(QuestionDTO question)`: builds the replacement DTO as described above.
- **Why it's built this way**: the class doc records the reasoning for the omission.
  Retargeting a question or changing how it is answered would invalidate the answers already collected, so
  both fields are displayed but never edited; leaving them off the model makes that a compile-time fact
  rather than a markup discipline. The class is the client half of a rule
  [`UpdateQuestionHandler`](group-18-conference-application.md#updatequestionhandler) enforces once
  answers exist.
- **Where it's used**: the `_model` field of [`QuestionDetail`](#questiondetail):
  its `LoadEditModel` override calls `LoadFrom` when the editor opens, and its `ApplyEdit` override
  calls `ToUpdated` at the save.

### PartnerCreateModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Partners/PartnerCreateModel.cs` · Level 3 · class (sealed form model)

- **What it is**: the form model for the partner-creation page. It adds nothing to
  [`PartnerFormModel`](#partnerformmodel) except the shape of the post.
- **Depends on**: [`PartnerFormModel`](#partnerformmodel) (base) and
  [`PartnerDTO`](group-17-conference-domain.md#partnerdto); `EventIdentifierType` (the module's
  identifier-type alias).
- **Concept introduced**: none new. `ToNew` is the mapping-on-the-model idea introduced on
  [`QuestionCreateModel`](#questioncreatemodel).
- **Walkthrough**
  - `ToNew(EventIdentifierType eventId)` builds a
    [`PartnerDTO`](group-17-conference-domain.md#partnerdto) with `Id = default` plus the six
    entered values, stamped with the caller-supplied `eventId`. Unlike
    [`ConferenceCategoryCreateModel.ToNew`](#conferencecategorycreatemodel), which takes no argument
    because a category has no owning event, this one needs the event passed in: the page holds the event
    picker's selected value, not the model.
- **Why it's built this way**: keeping the create model empty apart from `ToNew` mirrors
  [`ConferenceCategoryCreateModel`](#conferencecategorycreatemodel): every field a reader could look for
  is on the shared base.
- **Where it's used**: the `_model` field of [`PartnerCreate`](#partnercreate), read at the post.

### PartnerEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Partners/PartnerEditModel.cs` · Level 3 · class (sealed form model)

- **What it is**: the edit buffer for the inline partner editor on the detail page: it loads from the
  fetched partner and projects back onto an updated DTO.
- **Depends on**: [`PartnerFormModel`](#partnerformmodel) (base) and
  [`PartnerDTO`](group-17-conference-domain.md#partnerdto).
- **Concept introduced**: none new. The load-into-buffer and `RowVersion` round-trip mechanics are
  taught on [`QuestionEditModel`](#questioneditmodel). `[Rubric §8, Data Architecture]`: `ToUpdated`
  carries `RowVersion = partner.RowVersion`, so the partner edit participates in
  optimistic concurrency ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)),
  the same as the category edit and the category's item edits.
- **Walkthrough**
  - `LoadFrom(PartnerDTO partner)`: null-guards, then copies `Name`, `PartnerType`, `Sort`,
    `Description`, `LogoUrl`, and `WebsiteUrl` onto the form fields.
  - `ToUpdated(PartnerDTO partner)`: null-guards, then rebuilds the DTO with the loaded
    `Id`, `RowVersion`, and `EventId` alongside the edited name, type, logo, description, website, and
    sort.
- **Why it's built this way**: the shared-base split lets the edit form reuse every validation rule the
  create form declares, and `ToUpdated` is the one place identity, concurrency token, and the owning
  event are carried forward from the loaded record rather than re-entered.
- **Where it's used**: the `_model` field of [`PartnerDetail`](#partnerdetail): its
  `LoadEditModel` override calls `LoadFrom` when the editor opens, and its `ApplyEdit` override calls
  `ToUpdated` at the save.

### QuestionCreate

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Questions/QuestionCreate.razor.cs` · Level 7 · class (Blazor code-behind)

- **What it is**: the organizer form that defines a feedback question: its text, the entity it attaches to
  (`Event` or `Session`), its input type (`Rating`, `Text`, or `Email`), its sort order, and whether an
  answer is required.
- **Depends on**: extends [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) (declared in
  `QuestionCreate.razor`), which supplies the injected `IToastService`
  `Toast`, the `Form` reference, `IsSaving`, `IsDirty`, `SaveResult`, `MarkDirty` and `SubmitAsync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs`);
  [`IQuestionUIService`](#iquestionuiservice),
  [`QuestionCreateModel`](#questioncreatemodel),
  [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions),
  [`ConferenceRoutePaths`](#conferenceroutepaths),
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator). Externals: MudBlazor (`BreadcrumbItem`, `Icons`), the `UnsavedChangesGuard` and
  `ErrorSummary` components, and the
  `IStringLocalizer<QuestionCreate>` the template injects as `L`.
- **Concept introduced, the server-allocated identifier in a reserved range.**
  [`QuestionDTO`](group-17-conference-domain.md#questiondto)`.Id` is a non-nullable alias over `int`, but
  the page does not choose it: it posts `_model.ToNew()`, which leaves `Id` at its default
  ([`QuestionCreateModel`](#questioncreatemodel)). Identity is assigned on the server.
  [`CreateQuestionHandler`](group-18-conference-application.md#createquestionhandler) always allocates the
  next free id in the user-created question band, `QuestionInvariants.ManualIdRangeStart` to
  `ManualIdRangeEnd` (999_999_000 to 999_999_999, [`QuestionInvariants`](group-17-conference-domain.md#questioninvariants), `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Questions/QuestionInvariants.cs`),
  a range Sessionize never assigns, and overwrites the request with it; its comment states that
  "Caller-provided IDs are ignored"
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Questions/UseCases/Create/CreateQuestionHandler.cs`).
  When two concurrent creates compute the same id, the one whose insert fails on the unique key is retried
  in a fresh scope, up to three attempts in all
  ([`ManualIdAllocator`](group-18-conference-application.md#manualidallocator)). The page therefore navigates using `created.Id` read back
  from the response. This is the same shape as
  [`ConferenceCategoryCreate`](#conferencecategorycreate) and [`RoomCreate`](#roomcreate), which also
  post a default id.
  `[Rubric §8, Data Architecture]` (assesses who owns identifier assignment): identity is server-owned
  inside a reserved range, because the same table also holds rows imported from Sessionize under
  externally assigned ids.
  `[Rubric §24, Forms, Validation & UX Safety]`: the validate-then-submit, dirty-guard, and
  cancel-on-disposal rails are not written on this page at all; they live once in
  [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase), and `CreateQuestionAsync` is a single `SubmitAsync` call. The base ignores a submit while the form is unbound or a
  save is in flight, clears `SaveResult`, validates and toasts `ErrorMessages.ValidationError` on an
  invalid form, runs the optional pre-check, sets `IsSaving` and calls the page's save delegate with the inherited `PageToken`. On
  success it clears `SaveResult` and `IsDirty` before it runs the page's success step, so
  the `UnsavedChangesGuard` does not fire on the page's own redirect. On failure it keeps the result in
  `SaveResult`, which the page binds to its `ErrorSummary` alongside the form's own validation messages, and also raises `NotifyOnFailure` with the options'
  localizer, so the wording survives a snackbar that times
  out while the organizer is still reading the form. An `OperationCanceledException` (the page token is
  cancelled when the component is disposed) ends the submit with `false`, and `IsSaving`
  is cleared in the `finally`.
- **Walkthrough**
  - `OnInitialized`: the Home / Questions / Create breadcrumb trail, then the
    validation delegate (with the ADR-027 comment).
  - The page's own form state is the `_model` and the `_validate` delegate; the form
    reference, the dirty and saving flags and the last failed
    [`Result`](group-01-result-error-handling.md#result) are inherited from
    [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase). The defaults for target entity
    and type live on the model, not the page (see [`QuestionCreateModel`](#questioncreatemodel)).
  - `CreateQuestionAsync` returns `Task<bool>`. Its save delegate posts `_model.ToNew()`
    with the token the base hands it; its success step toasts `Snackbar.Created` and
    redirects to `ConferenceRoutePaths.QuestionDetails(created.Id)`; its options set
    `Localizer = L`. The in-code comment notes that a failed save is kept for the
    `ErrorSummary` and toasted.
  - `NavigateToList` is the cancel path back to `/questions`.
- **Why it's built this way**: questions are the schema behind every feedback screen in both the Conference
  and Engagement modules, so they are organizer-authored data rather than configuration. The reserved id
  band is what lets hand-authored questions and imported ones share a table without collisions.
- **Where it's used**: the `/questions/create` organizer route, gated by
  `HasPagePermission(ConferencePermissions.QuestionsManage)`, reached from [`QuestionList`](#questionlist)'s create
  button; on success it hands off to [`QuestionDetail`](#questiondetail). It has a bUnit component test
  class (as does [`RoomCreate`](#roomcreate)),
  [`QuestionCreateTests`](group-29-testing-infrastructure.md#per-project-test-rollup)
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Questions/QuestionCreateTests.cs`),
  which asserts that a blank submit shows the model's own required message without MudBlazor's duplicate,
  that the required field keeps its `aria-required` affordance, that an overlong text shows the model's
  max-length message and does not post, that Cancel returns to the list without posting, and that a valid submit calls `AddAsync` with the defaults and
  navigates to the detail page. `[Rubric §28, Front-End Testing]`.

### QuestionList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Questions/QuestionList.razor.cs` · Level 7 · class (Blazor code-behind)

- **What it is**: the organizer browse page for feedback questions. Structurally the twin of
  [`ConferenceCategoryList`](#conferencecategorylist): same base class, same two layouts, same delete flow,
  with the search bound to the question text.
- **Depends on**: extends
  [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto) over
  [`QuestionDTO`](group-17-conference-domain.md#questiondto) (declared in both
  `QuestionList.razor` and the code-behind); [`IQuestionUIService`](#iquestionuiservice);
  [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem) (mounted in
  `QuestionList.razor`), which owns the grid, the mobile list and the delete
  dialog that the page reads back through `GridRef` and `MobileListRef` and
  `_shell!.DeleteDialog!`;
  [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem), [`ListPageActions`](group-15-common-ui-framework.md#listpageactions),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages),
  [`ConferenceRoutePaths`](#conferenceroutepaths), and
  [`Result`](group-01-result-error-handling.md#result).
- **Concept introduced**: none new. See [`ConferenceCategoryList`](#conferencecategorylist) for the
  base-class contract (the grid reference override, filter persistence, the fetch delegates, the
  inline retry, and the shared delete action).
- **Walkthrough** (only the differences from [`ConferenceCategoryList`](#conferencecategorylist)):
  - One fetch, `FetchQuestionsAsync`, serves both layouts. `LoadServerData` hands it to the
    base's `LoadServerDataAsync` together with `ApplyFilters`, and `FetchMobilePage` is built by the base's `MobilePageFetcher` from the same fetch and the same filters,
    sorting by `QuestionText`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.PagedLoad.cs`).
    `ApplyFilters` adds `QuestionText contains <search>` when a search string is present.
  - The fetch passes no `includeChildren`: a question has no children to count, so the list stays a
    plain paged read. `[Rubric §12, Performance & Scalability]`.
  - `ReloadActiveLayoutAsync` forwards the shell's mobile list to the base overload
    (`DataGridListPageBase.StatePersistence.cs`), which reloads whichever layout is mounted and, on a phone,
    saves the filters first.
  - `OptionLabel` is the one member the category twin does not have: it
    maps a stored question entity, type or source string to a localized label through the
    `Option.{raw}` resource keys the question form also uses (ADR-027), returning an empty string for
    null or empty input and falling back to the raw value when `ResourceNotFound` is set, so a missing
    resource never surfaces the key.
  - `DeleteQuestionAsync` passes the shell's delete dialog and
    `question.QuestionText` as the confirmation label, so the dialog names the question being
    removed rather than showing a bare id. `[Rubric §24, Forms, Validation & UX Safety]`.
- **Why it's built this way**: questions are low-volume reference data, so the page needs browse, search,
  and delete but no page-level filter control or enrichment; keeping it on the same base means it inherits URL-persisted
  paging, sorting, and the inline retry state for free.
- **Where it's used**: the `/questions` organizer route, gated by
  `HasPagePermission(ConferencePermissions.QuestionsManage)`; the create button opens
  [`QuestionCreate`](#questioncreate) and rows and cards open [`QuestionDetail`](#questiondetail).
  Covered by `QuestionListPageTests` (title, empty state, failed fetch, row link) and `QuestionListTests.cs`
  (the Spanish option labels)
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Questions/`).

### PartnerDetail

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Partners/PartnerDetail.razor.cs` · Level 7 · class (Blazor code-behind)

- **What it is**: the partner console for organizers and content editors: it shows one
  [`PartnerDTO`](group-17-conference-domain.md#partnerdto) loaded by route id, edits it inline, deletes
  it, and resolves the owning event's display name for the read view.
- **Depends on**:
  [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype)
  (base class, closed over `PartnerDTO` in `PartnerDetail.razor`), which supplies `Toast`, the navigation
  manager, the form and dialog references and the load, edit, save and delete steps;
  [`IPartnerUIService`](#ipartneruiservice) as the base's `Service`,
  [`IEventLookupService`](#ieventlookupservice) and [`EventInfo`](#eventinfo) for the event name,
  [`PartnerEditModel`](#partnereditmodel),
  [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions) for `NotifyOnFailure`,
  [`ConferenceRoutePaths`](#conferenceroutepaths),
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator).
  Externals: MudBlazor `MudForm`, plus the shared `UnsavedChangesGuard`, `DetailLoadStateContent`,
  `ErrorSummary`, `DeleteConfirmation` and `ExternalLink` (the partner's website) components
  (`PartnerDetail.razor`).
- **Concept introduced**: none new. The load, edit, save and delete script belongs to
  [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype),
  and this page only fills in what differs for a partner. One addition: the event name is resolved for
  display rather than edited.
  - **The event name is a computed property over the loaded lookup, not a field.** `EventName` reads the
    record's `EventId` out of `_events` when the lookup succeeded, and falls back to the raw id formatted
    with `InvariantCulture` otherwise, so the page degrades gracefully rather than blanking the row.
    `[Rubric §29, Resilience & Business Continuity]`.
  - **A failed event lookup does not fail the page.** The lookup runs in the `OnRecordLoadedAsync`
    override, after the base has adopted the partner, so the partner is on screen either way. A failure is
    toasted through `NotifyOnFailure` and leaves `_events` null. A lookup that succeeded is kept for the
    life of the page instance (the `_events is not null` guard), and an answer that belongs to a
    superseded load is ignored (`LoadGuard.IsCurrent(generation)`).
  `[Rubric §8, Data Architecture]`: the save posts `_model.ToUpdated(record)`, round-tripping
  the `RowVersion` ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)).
  `[Rubric §11, Security]`: the route is gated by
  `HasPagePermission(ConferencePermissions.PartnersManage)` (`PartnerDetail.razor`).
- **Walkthrough**
  - What the page tells the base: `Service` is the partner service, `Localizer` is `L`, `ListPath` is
    `ConferenceRoutePaths.Partners`, `NameOf` is the partner name shown by the delete dialog,
    `LoadEditModel` calls `_model.LoadFrom(record)` and `ApplyEdit` returns `_model.ToUpdated(record)`.
    `IncludeChildren` keeps its default of `true`.
  - `OnRecordLoadedAsync`: the event lookup described above.
  - `OnInitialized`: the Home / Partners / Details breadcrumb trail and the validation delegate.
  - `TypeLabel(PartnerType type)`: the localized label of a partner type.
  - Inherited and bound in the markup: `LoadAsync` (the Retry of `DetailLoadStateContent`),
    `StartEditingAsync`, `SaveChangesAsync`, `EndEdit` (the Cancel button), `DeleteRecordAsync` and
    `NavigateToList`. A save the server committed ends the edit even when the partner cannot be read back;
    the page then warns with `Snackbar.SavedRefreshFailed`, and the next edit reads the partner again first.
- **Why it's built this way**: the same page shape as the module's other admin detail pages, with
  the one variation the entity requires: a read-only lookup of the owning event's name rather than a
  second editable field, because the owning event is fixed at creation. The class doc states the rule:
  moving a partner between events is a create plus a delete.
- **Where it's used**: the `/partners/{Id:int}` route, reached from [`PartnerList`](#partnerlist) rows and
  [`PartnerCreate`](#partnercreate)'s redirect. Covered by `PartnerDetailTests` (the loaded render, the
  load states, and a save that keeps the owning event), `PartnerDetailDeleteTests` and
  `PartnerDetailSavedRefreshFailedTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Partners/`).

### QuestionDetail

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Questions/QuestionDetail.razor.cs` · Level 7 · class (Blazor code-behind)

- **What it is**: the organizer's view, edit, and delete page for a single feedback question. It is one of
  the simplest detail pages in the group: three editable fields, no lookups, and no child entities.
- **Depends on**:
  [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype)
  (base class, closed over [`QuestionDTO`](group-17-conference-domain.md#questiondto) in
  `QuestionDetail.razor`),
  [`IQuestionUIService`](#iquestionuiservice) as the base's `Service`,
  [`QuestionEditModel`](#questioneditmodel),
  [`ConferenceRoutePaths`](#conferenceroutepaths),
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator). Externals: MudBlazor
  `MudForm`, plus the `DetailLoadStateContent`, `ErrorSummary`, `UnsavedChangesGuard`, and
  `DeleteConfirmation` components (`QuestionDetail.razor`).
- **Concept introduced**: none new. The typed `Id` route parameter, load-once-on-parameters,
  refetch-after-save, the stale-record handling and the delete flow are inherited from
  [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype),
  and the load state machine (`LoadState`), `IsEditing` / `IsDirty` and `EndEdit` from its own base,
  [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase). The edit buffer and the
  `RowVersion` round trip are covered on [`QuestionEditModel`](#questioneditmodel). The code-behind
  carries none of that plumbing itself.
  `[Rubric §8, Data Architecture]`: the update fields this page shows but never edits (`QuestionEntity`,
  `QuestionType`) are round-tripped by [`QuestionEditModel.ToUpdated`](#questioneditmodel) rather than
  omitted, so the update contract stays a full replacement.
  `[Rubric §11, Security]`: the route is gated by
  `HasPagePermission(ConferencePermissions.QuestionsManage)` (`QuestionDetail.razor`).
- **Walkthrough**
  - What the page tells the base: `Service` is the question service, `Localizer` is `L`, `ListPath` is
    `ConferenceRoutePaths.Questions`, `NameOf` is the question text shown by the delete dialog,
    `LoadEditModel` calls `_model.LoadFrom(record)` and `ApplyEdit` returns `_model.ToUpdated(record)`.
    `IncludeChildren` is overridden to `false`, because a question has no children to read.
  - `OptionLabel` localizes a stored question entity, type or source through the
    `Option.{raw}` resource keys shared with the question form (ADR-027): empty input yields an empty
    string, and a value with no resource falls back to the raw value rather than the missing key.
  - `OnInitialized`: the Home / Questions / Details breadcrumb trail, then the validation
    delegate.
  - Load (inherited `LoadAsync`): a not-found or failed load raises no toast. The template's
    `DetailLoadStateContent` states it, with a Retry button that calls `LoadAsync` again for a failure.
  - Edit (inherited `StartEditingAsync`): when an earlier committed save could not be read back, the
    question is read again first, and the editor stays closed if that read fails. Cancel is bound
    straight to `EndEdit`.
  - Save (inherited `SaveChangesAsync`): validate, post `ApplyEdit(record)`, then read the question back.
    A refused update is toasted and leaves the editor open. Once the update has committed the editor
    closes whatever the read-back answers: `Snackbar.Updated` when the record came back (or is gone),
    `Snackbar.SavedRefreshFailed` when the read failed.
  - Delete (inherited `DeleteRecordAsync`): confirm with the question text as the label, delete, toast
    `Snackbar.Deleted`, and navigate back to the list. A refused delete is toasted and the page stays.
- **Why it's built this way**: a question's entity and type determine how every existing answer was
  captured, so changing them after answers exist would invalidate stored data; restricting the edit surface
  to text, order, and required-ness is the simplest way to keep answers interpretable. The server holds
  the rule too: [`UpdateQuestionHandler`](group-18-conference-application.md#updatequestionhandler)
  refuses a changed entity or type once an answer exists (BR-137).
- **Where it's used**: the `/questions/{Id:int}` organizer route,
  reached from [`QuestionList`](#questionlist) rows and from [`QuestionCreate`](#questioncreate)'s success
  redirect. Covered by `QuestionDetailTests` (the loaded render, the load states, the edit toggle, a save,
  and the Spanish labels), `QuestionDetailDeleteTests` and `QuestionDetailSavedRefreshFailedTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Questions/`).

### PartnerCreate

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Partners/PartnerCreate.razor.cs` · Level 10 · class (Blazor code-behind)

- **What it is**: the partner-creation form (the doc comment names Organizer and ContentEditor). It picks
  the owning event, renders the shared field block over a [`PartnerCreateModel`](#partnercreatemodel),
  posts one [`PartnerDTO`](group-17-conference-domain.md#partnerdto) through the UI service, and
  redirects to the detail page for the record it just made.
- **Depends on**: extends [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase)
  (declared in `PartnerCreate.razor`); [`IPartnerUIService`](#ipartneruiservice) for
  the post, [`IEventLookupService`](#ieventlookupservice) for the event picker, the injected
  `TimeProvider` as the clock for the event default,
  [`EventInfoDefaults`](#eventinfodefaults) for the default event, which in turn calls
  [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector),
  [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions), [`ErrorMessages`](group-15-common-ui-framework.md#errormessages),
  [`ConferenceRoutePaths`](#conferenceroutepaths),
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator). Externals: Blazor (`[Inject]`, `NavigationManager`, `OnInitialized`/`OnInitializedAsync`),
  MudBlazor (`MudForm`, `BreadcrumbItem`, `Icons.Material.Filled.Home`), .NET `TimeProvider`.
- **Concept introduced**: none new. This is the same create-page shape taught on
  [`ConferenceCategoryCreate`](#conferencecategorycreate), with the rails inherited from
  `CreatePageBase.SubmitAsync`: validate before mutate, a failed save kept on `SaveResult` for the
  `ErrorSummary` and toasted with the page's localizer,
  `IsDirty` cleared before the success step navigates, and the save run on the base's `PageToken`
  ([ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html) for the
  cancellation outcome). One addition over that shape: an event picker.
  - **The event defaults, it does not require a click.** `OnInitializedAsync` loads the event lookup on
    `PageToken` and then, if no event id is already chosen, calls
    `EventInfoDefaults.SelectCurrentOrNextId(_events, TimeProvider.GetUtcNow().UtcDateTime)`.
    That helper answers `null` when the lookup failed and otherwise runs `CurrentEventSelector.SelectCurrentOrNext`
    over the events' start, end, and time-zone accessors
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/EventInfoDefaults.cs`),
    the one accessor triple the organizer create pages share. "Now" comes from the injected
    `TimeProvider` rather than the static clock, so a test can pin which event counts as current
    or next. A failed lookup is treated as non-critical: it leaves the picker empty and the required-field
    error guides the user.
  - **The save guards on the event, not only the form.** `CreatePartnerAsync` passes
    `PreCheck = () => _eventId is null ? ErrorMessages.ValidationError : null`, which
    `SubmitAsync` runs after form validation and before the service call, warning and returning on a
    non-null message
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs`). A partner
    therefore cannot be created without an owning event even though the event is not one of
    `PartnerFormModel`'s own fields, and the missing event answers with the same generic warning an
    invalid form does.
  `[Rubric §24, Forms, Validation & UX Safety]` and `[Rubric §29, Resilience & Business Continuity]`: an
  event-lookup failure degrades to a guided empty picker rather than an unhandled error.
  `[Rubric §11, Security]`: the route is gated by
  `HasPagePermission(ConferencePermissions.PartnersManage)`.
  `[Rubric §27, Internationalization]`: every label, breadcrumb, and toast reads through `L`.
- **Walkthrough**
  - `OnInitialized` builds the Home / Partners / Create breadcrumb trail
    and the validation delegate.
  - `OnInitializedAsync`: loads `_events` from
    [`IEventLookupService`](#ieventlookupservice), then defaults `_eventId` through
    [`EventInfoDefaults`](#eventinfodefaults) against `TimeProvider.GetUtcNow().UtcDateTime`, with
    `OperationCanceledException` swallowed.
  - Form state: `_events`, the `_model`, `_eventId`, and `_validate`. The `MudForm`, `IsSaving`, `IsDirty` and `SaveResult` belong to the base.
  - `CreatePartnerAsync`: one `SubmitAsync` call that posts
    `_model.ToNew(_eventId!.Value)` with the base's token, and on success toasts
    `Snackbar.Created` and redirects to `ConferenceRoutePaths.PartnerDetails(created.Id)`; the options carry the localizer and the event pre-check.
  - `NavigateToList` routes through [`ConferenceRoutePaths`](#conferenceroutepaths).
- **Why it's built this way**: one create shape repeated per entity, with the event picker as the piece
  a partner needs that a category or a question does not, because a partner belongs to a single event.
  The activity, room, session and sponsor create pages also pick an owning event and default it through the
  same helper; the room and session pages render the picker only when more than one event exists. The pre-check hook lets that
  extra guard ride the shared submit pipeline instead of reopening it.
- **Where it's used**: the `/partners/create` route, reached
  from [`PartnerList`](#partnerlist)'s create button (`NavigateToCreate`); on success it hands off to
  [`PartnerDetail`](#partnerdetail). Covered by
  `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Partners/PartnerCreateTests.cs`
  (blank and over-long names, cancel, the picked and the default partner type, and the defaulted event).

### PartnerList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Partners/PartnerList.razor.cs` · Level 10 · class (Blazor code-behind)

- **What it is**: the partner browse page for organizers and content editors: a server-paged grid and mobile card list, scoped
  by default to the current or next event (clearing the picker shows every event's partners), with a name search box and delete-with-confirmation.
- **Depends on**: extends
  [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) closed over
  [`PartnerDTO`](group-17-conference-domain.md#partnerdto);
  [`IPartnerUIService`](#ipartneruiservice),
  [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem) (mounted in
  `PartnerList.razor`) for the grid, the mobile card list and the
  `DeleteConfirmation`, [`ListPageActions`](group-15-common-ui-framework.md#listpageactions),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages), and
  [`ConferenceRoutePaths`](#conferenceroutepaths).
- **Concept introduced**: none new. This is the event-scoped variant of the list-page-as-overrides shape
  taught on [`ConferenceCategoryList`](#conferencecategorylist), built over
  [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) rather than the plain data-grid
  base: the extra base contributes the event picker state and `ApplyEventFilter`, and it overrides the
  data-grid base's `OnBeforeFetchAsync` hook to wait for the event load
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Common/EventFilteredListPageBase.cs`).
  - **Every fetch waits for the event filter first, without the page saying so.** The page has one fetch,
    `FetchPartnersAsync`, handed to `LoadServerDataAsync` and to
    `MobilePageFetcher(FetchPartnersAsync, ApplyFilters, "Name")`. Both base paths await
    `OnBeforeFetchAsync` before they build the filters, so the default event filter is resolved by the
    time `ApplyFilters` reads it; the comment above the fetch says so.
  - **The reload path also answers to the event filter, not only the search box.**
    `ReloadForEventFilterAsync` overrides the base's hook by delegating to the same
    `ReloadActiveLayoutAsync` that `OnSearchChanged` uses, so changing the selected event
    reloads whichever layout (grid or mobile
    list) is on screen exactly the way a changed search term does.
  `[Rubric §12, Performance & Scalability]` and `[Rubric §23, Front-End Performance & Rendering]`: search,
  event filter, sort, and paging all execute server-side.
- **Walkthrough**
  - `EntityName` and `Title`: localized labels; `TypeLabel` localizes a
    `PartnerType`.
  - The captured shell with the `GridRef` and `MobileListRef` overrides: the same
    grid-reference plumbing as every other organizer list page; the shell supplies the inline-error Retry.
  - `SavePageFilters` / `RestorePageFilters`: the one search term.
  - `ReloadActiveLayoutAsync` passes the shell's mobile list to the base's reload;
    `OnSearchChanged` stores the term and returns that reload task directly rather than
    awaiting it.
  - `FetchPartnersAsync`, `LoadServerData` and `FetchMobilePage`: the paired server and mobile fetch paths over the one service call, both delegating
    field-level filtering to `ApplyFilters`, which adds a `Name` contains filter when the
    search box is non-empty and then calls `ApplyEventFilter`.
  - `OnMobileCardClick`, `DeletePartnerAsync(PartnerDTO)` (routed through
    [`ListPageActions.DeleteWithConfirmationAsync`](group-15-common-ui-framework.md#listpageactions) with
    the shell's `DeleteDialog`), `NavigateToCreate`, and `NavigateToDetails`.
- **Why it's built this way**: a partner belongs to exactly one event, so browsing it without an event
  filter would either show every event's partners at once or force a manual filter on every visit; the
  shared base makes the filter the default instead, and its fetch hook means a page does not have to
  remember to wait for it.
- **Where it's used**: the `/partners` route, gated by
  `HasPagePermission(ConferencePermissions.PartnersManage)`. The name cell of a row and the cards navigate to
  [`PartnerDetail`](#partnerdetail); the create button opens [`PartnerCreate`](#partnercreate).

### RoomFormModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Rooms/RoomFormModel.cs` · Level 2 · abstract class

- **What it is**: the editable half of a room, expressed once as a plain C# class with DataAnnotations
  on it. It is `abstract` because nobody binds it directly: the create page binds
  [`RoomCreateModel`](#roomcreatemodel) and the detail page's inline editor binds
  [`RoomEditModel`](#roomeditmodel), and both inherit exactly these six properties. One declaration of
  the rules means a name the create form accepts is a name the edit form accepts.
- **Depends on**: [`RoomDTO`](group-17-conference-domain.md#roomdto) for the length caps, and nothing else first-party. Externals: `System.ComponentModel.DataAnnotations`
  (`RequiredAttribute`, `MaxLengthAttribute`, `RangeAttribute`). It is consumed by
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator),
  both named in its class doc.
- **Concept introduced, the shared form model.** A Blazor page could hold a loose field per input and
  repeat the rules on each control. This codebase does the opposite: the fields live on one model,
  the rules live on that model as attributes, and the MudBlazor controls bound to it declare no rule of
  their own (the event picker, which is not a model field, is marked `Required` in markup).
  Each bound control carries `For` plus a single shared `Validation` delegate, and its length cap is read from the same
  constant the model uses (see
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Rooms/RoomFormFields.razor`).
  The delegate is built once per page by
  [`ModelValidation.For`](group-15-common-ui-framework.md#modelvalidation) over a
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator)
  (`.../Pages/Rooms/RoomCreate.razor.cs`, `.../Pages/Rooms/RoomDetail.razor.cs`), so a rule is
  declared exactly once and evaluated by both forms. Even the required affordance is derived rather
  than restated: the field asks `ModelValidation.IsRequired(Model, nameof(RoomFormModel.Name))`
  (`.../Pages/Rooms/RoomFormFields.razor`) instead of hard-coding `Required="true"`.
  `[Rubric §24, Forms, Validation & UX Safety]` assesses whether a form can express only legal input
  and explains a rejection in place; here the model is the only client-side declaration of the field rules, so create and edit
  cannot diverge on what "legal" means, and the numeric fields mirror the server's own rules so the
  form refuses what the API would refuse before it posts.
  `[Rubric §27, Internationalization]` assesses whether user-facing text is externalized: every
  `ErrorMessage` on this model is a **resource key**, not a sentence, and
  the page's localizing validator resolves it (see
  [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)).
  `[Rubric §15, Best Practices & Code Quality]` assesses whether a number lives in one place: the caps are not
  literals here, they are `RoomDTO.NameMaxLength` (255), `RoomDTO.FloorMaxLength` (100),
  `RoomDTO.LocationMaxLength` (255) and `RoomDTO.AccessibilityInfoMaxLength` (500), declared at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Rooms/RoomDTO.cs`, the
  lowest layer the domain invariants, the EF configuration and this UI can all reach.
- **Walkthrough**
  - `NameRequiredKey = "Validation.NameRequired"` is a `const` rather than a literal so that
    the model's `[Required]` rule and the name field's `RequiredError` affordance quote the same key
    instead of two copies drifting apart.
  - `Name` is the only mandatory field: `[Required(ErrorMessage = NameRequiredKey)]` plus
    `[MaxLength(RoomDTO.NameMaxLength, ...)]`, defaulted to `string.Empty`, so the text field
    never starts from null.
  - `Sort` carries `[Range(0, int.MaxValue, ErrorMessage = "Validation.SortNegative")]`, the client mirror of
    [`RoomSortRules<T>`](group-18-conference-application.md#roomsortrulest), which refuses a negative
    sort order on the server
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/Validation/RoomValidationRules.cs`).
  - `Capacity` carries `[Range(1, int.MaxValue, ErrorMessage = "Validation.CapacityNotPositive")]`, the mirror of
    [`RoomCapacityRules<T>`](group-18-conference-application.md#roomcapacityrulest), which requires a
    value greater than zero only when one is given (`RoomValidationRules.cs`). `Capacity` is
    `int?` and `[Range]` passes a null value, so "unknown capacity" stays
    legal while "zero seats" is refused, exactly as the server decides it. Both numeric fields render
    with `Immediate="true"` and the shared `Validation` delegate
    (`.../Pages/Rooms/RoomFormFields.razor`), so the rejection shows as the user types.
  - `Floor`, `Location` and `AccessibilityInfo` are nullable strings
    carrying only a `[MaxLength]` each, each with its own resource key.
- **Why it's built this way**: a room has one hard rule (it needs a name), four length caps (nothing
  may exceed the column width) and two numeric ranges the server also enforces. Encoding that as
  attributes on a shared base is the cheapest way to make the create page and the inline editor
  provably agree, and it keeps the caps traceable to the single constant the persistence layer also
  uses, so widening a column is one constant to change plus its migration.
- **Where it's used**: subclassed by [`RoomCreateModel`](#roomcreatemodel) and
  [`RoomEditModel`](#roomeditmodel); bound as the `Model` parameter of the shared `RoomFormFields`
  component (`.../Pages/Rooms/RoomFormFields.razor`), which both [`RoomCreate`](#roomcreate) and
  [`RoomDetail`](#roomdetail) render. The numeric ranges are pinned by
  `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Rooms/RoomFormModelNumericRulesTests.cs`
  (a negative sort and a zero or negative capacity are refused with their resource keys; a missing or
  positive capacity and a zero sort are accepted).
- **Caveats / not-in-source**: the `[Range]` attributes restate the server's numeric rules rather than
  sharing a constant with them, so a change to `RoomSortRules<T>` or `RoomCapacityRules<T>` needs the
  matching edit here; the server validator stays the authority on what is accepted.

### SponsorFormModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sponsors/SponsorFormModel.cs` · Level 2 · abstract class

- **What it is**: the sponsor equivalent of [`RoomFormModel`](#roomformmodel): one abstract class holding the ten editable sponsor fields and the DataAnnotations that govern them, shared
  by [`SponsorCreateModel`](#sponsorcreatemodel) and [`SponsorEditModel`](#sponsoreditmodel).
- **Depends on**: [`SponsorDTO`](group-17-conference-domain.md#sponsordto) for every length cap and
  [`SponsorTier`](group-17-conference-domain.md#sponsortier) for the package enum, plus
  [`AbsoluteUrlAttribute`](group-15-common-ui-framework.md#absoluteurlattribute) from
  `MMCA.Common.UI.Validation`. Externals: `System.ComponentModel.DataAnnotations`.
- **Concept introduced, the nullable enum as "not chosen yet".** The shared-form-model pattern itself
  was taught on [`RoomFormModel`](#roomformmodel); what is new here is `Tier`. It is declared
  `SponsorTier?` and `[Required]`, and the property's doc comment states the reason: `SponsorTier.Platinum` is the enum's zero value, so a non-nullable `SponsorTier Tier` would
  make "the organizer has not picked a package yet" indistinguishable from "the top package", and an
  unmade choice would be silently sold as Platinum. Making the property nullable moves that ambiguity
  into the type system, and `[Required]` turns it into a validation error the organizer sees.
  `[Rubric §24, Forms, Validation & UX Safety]` assesses whether a form can express only legal input:
  a default-valued enum is exactly the class of bug this rules out, and the tier
  is a paid package, so the mistake would be a commercial one rather than a cosmetic one.
  The second new idea is URL validation. Three fields (`LogoUrl`, `WebsiteUrl`, `LinkedInUrl`) each carry `[AbsoluteUrl(ErrorMessage = "Error.AbsoluteUrl")]` on top of
  their `[MaxLength]`, the shared
  rule from [`AbsoluteUrlAttribute`](group-15-common-ui-framework.md#absoluteurlattribute): an absolute `http` or
  `https` URL, or blank. It mirrors the server's
  [`AbsoluteUrlRules<T>`](group-06-validation.md#absoluteurlrulest).
  `[Rubric §26, Front-End Security]` assesses whether untrusted input reaches a rendering or
  navigation surface unchecked: `LogoUrl` is rendered as an image source and `WebsiteUrl` and
  `LinkedInUrl` as outbound links on [`SponsorDetail`](#sponsordetail)
  (`.../Pages/Sponsors/SponsorDetail.razor`), so refusing a `javascript:` or `data:` value at entry
  is the first line of defence. The links render through the framework's `ExternalLink`, which carries
  `rel="noopener noreferrer"` and turns an unsafe scheme into plain text.
  `[Rubric §27, Internationalization]` applies exactly as on the room model: every `ErrorMessage` is a
  resource key resolved by the page's localizer ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html)). Note the key prefix
  differs from the room model's: sponsors use `Error.*` where rooms use
  `Validation.*`.
- **Walkthrough**
  - `NameRequiredKey = "Error.NameRequired"` and `TierRequiredKey = "Error.TierRequired"` are the two required-message keys, named as constants for the same reason as on the room
    model.
  - `Name` is `[Required]` plus `[MaxLength(SponsorDTO.NameMaxLength)]`, 200 characters
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sponsors/SponsorDTO.cs`).
  - `Description` is capped at `SponsorDTO.DescriptionMaxLength`, 2000 (`SponsorDTO.cs`).
  - `LogoUrl`, `WebsiteUrl` and `LinkedInUrl` each pair `[AbsoluteUrl]`
    with a 2000-character cap (`SponsorDTO.cs`).
  - `TwitterHandle` is a handle, not a URL, so it gets a `[MaxLength]` of 100
    (`SponsorDTO.cs`) and deliberately no `[AbsoluteUrl]`.
  - `BoothNumber` is capped at 50 (`SponsorDTO.cs`).
  - `Tier`, `Sort` and `IsExhibitor` close the model out. `Sort` and
    `IsExhibitor` are the attribute-free properties the class doc calls out.
- **Why it's built this way**: a sponsorship is a paid package shown in public, so the
  model puts its extra rules on the values that can be wrong silently (the tier's zero value and a
  malformed branding URL) and stays plain everywhere else.
- **Where it's used**: subclassed by [`SponsorCreateModel`](#sponsorcreatemodel) and
  [`SponsorEditModel`](#sponsoreditmodel); bound as the `Model` parameter of `SponsorFormFields`
  (`.../Pages/Sponsors/SponsorFormFields.razor`), rendered by [`SponsorCreate`](#sponsorcreate) and
  [`SponsorDetail`](#sponsordetail). `ClientUrlValidationTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/ClientUrlValidationTests.cs`)
  pins the URL rule on its three fields.
- **Caveats / not-in-source**: `TwitterHandle` has no format rule at all, so a full URL pasted into it
  passes validation. What the detail page does with it is render it as text through a localized
  template (`.../Pages/Sponsors/SponsorDetail.razor`), not as a link.

### RoomCreateModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Rooms/RoomCreateModel.cs` · Level 3 · sealed class

- **What it is**: the create-page binding target. It adds no fields to [`RoomFormModel`](#roomformmodel), only the one method that turns the entered values into the
  [`RoomDTO`](group-17-conference-domain.md#roomdto) the page posts.
- **Depends on**: [`RoomFormModel`](#roomformmodel) (base),
  [`RoomDTO`](group-17-conference-domain.md#roomdto) from `MMCA.ADC.Conference.Shared.Rooms`, and the solution-wide `EventIdentifierType` alias. No externals.
- **Concept introduced, the server-allocated key for an app-assigned identity.** Room identity is
  **app-assigned**, not database-generated, because the `int` primary key *is* the Sessionize room id
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Room.cs`),
  which is how an imported room keeps a stable identity across refreshes. An organizer-created room has
  no Sessionize id, so someone has to pick one, and that someone is the server, not this page. `ToNew`
  posts `Id = default`, exactly like
  [`SponsorCreateModel`](#sponsorcreatemodel) (`.../Pages/Sponsors/SponsorCreateModel.cs`).
  [`RoomService`](#roomservice)`.AddAsync` then sends a default id as `null` in the request's `RoomId`
  field, because an explicit `0` would otherwise read as a client-chosen id
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Rooms/RoomService.cs`).
  The controller passes `request.RoomId` into
  [`AddRoomCommand`](group-18-conference-application.md#addroomcommand)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/RoomsController.cs`),
  and [`AddRoomHandler`](group-18-conference-application.md#addroomhandler), on `command.RoomId is null`,
  asks [`ManualIdAllocator`](group-18-conference-application.md#manualidallocator) for the highest id
  already in the reserved range
  `EventInvariants.RoomManualIdRangeStart` to `RoomManualIdRangeEnd` (999_999_000 to 999_999_999, declared on
  [`EventInvariants`](group-17-conference-domain.md#eventinvariants)) plus one, or the range start when it
  is empty, failing with `Room.ManualIdRangeExhausted` past the end
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/AddRoom/AddRoomHandler.cs`).
  [`RoomSyncStrategy`](group-18-conference-application.md#roomsyncstrategy) skips any Sessionize room
  whose id falls in that range (`.../Events/UseCases/RefreshFromSessionize/RoomSyncStrategy.cs`),
  so a room allocated this way and an imported room cannot collide.
  `[Rubric §8, Data Architecture]` assesses how identity is allocated and whether it stays stable:
  this is a deliberate trade of database-generated keys for import-stable ones, with allocation of the
  non-imported keys kept in one place on the server.
- **Walkthrough**
  - `ToNew(EventIdentifierType eventId)` is an expression-bodied factory returning a
    fresh [`RoomDTO`](group-17-conference-domain.md#roomdto). `Id` is left at `default` and
    every editable property is copied straight off the base.
  - `EventId = eventId` comes in as a parameter rather than living on the model: the owning
    event is picked on the page and never changed afterwards, so it is not a form field.
- **Why it's built this way**: keeping the create-only concern (build the posted DTO, stamp the owning
  event) on the create model and every shared field on the base is what lets
  [`RoomEditModel`](#roomeditmodel) reuse the rules without inheriting a `ToNew` it must not call.
  Leaving the key to the handler means the page never has to know the reserved range.
- **Where it's used**: instantiated once as `_model` on [`RoomCreate`](#roomcreate)
  and consumed in its `CreateRoomAsync`. Covered by
  `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Rooms/RoomCreateModelTests.cs`.
- **Caveats / not-in-source**: the next id is computed as max-plus-one from a read of the reserved range
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Common/ManualIdAllocator.cs`),
  so two organizer creates racing each other can compute the same id. The handler absorbs that: an
  organizer create runs through `ManualIdAllocator.RetryOnCollisionAsync`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/AddRoom/AddRoomHandler.cs`),
  which re-runs the whole attempt in a fresh DI scope on a duplicate-key violation of the room id, up to
  `MaxAttempts = 3` attempts in all; a room-name uniqueness violation is deliberately
  not treated as a collision.

### RoomEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Rooms/RoomEditModel.cs` · Level 3 · sealed class

- **What it is**: the binding target for the inline editor on [`RoomDetail`](#roomdetail). Like its
  create sibling it adds no fields to [`RoomFormModel`](#roomformmodel), only the two methods
  that move values between the loaded room and the form.
- **Depends on**: [`RoomFormModel`](#roomformmodel) (base) and
  [`RoomDTO`](group-17-conference-domain.md#roomdto). No externals beyond
  `ArgumentNullException`.
- **Concept introduced, load-then-project as the edit contract.** A create model needs one direction
  (form to DTO); an edit model needs both, and the pair is deliberately asymmetric about which fields
  survive. `LoadFrom` copies only editable values in; `ToUpdated` puts the edited values back over the
  identity, the owning event and the row version **taken from the originally loaded DTO**, never from
  the form. That is what makes "the event is displayed but never edited here" (its class doc)
  structurally true rather than a UI convention: there is no path by which a form field could change
  `EventId`. `[Rubric §24, Forms, Validation & UX Safety]` assesses whether a form can express only
  legal input: moving a room between events is defined as a create plus a delete, so
  the edit model simply cannot express the illegal operation.
- **Walkthrough**
  - `LoadFrom(RoomDTO room)` null-guards with `ArgumentNullException.ThrowIfNull`, then assigns the six editable properties. It does not touch `Id`,
    `EventId` or `RowVersion`, because the model has no such properties.
  - `ToUpdated(RoomDTO room)` null-guards again and returns a new
    [`RoomDTO`](group-17-conference-domain.md#roomdto) whose `Id`, `RowVersion` and
    `EventId` come from the passed-in loaded room and whose six editable values come from the form.
    `EventName`, a read-only field, is left unset.
  - The row version is the client half of optimistic concurrency.
    [`RoomDTO`](group-17-conference-domain.md#roomdto) implements `IConcurrencyAware` and declares
    `RowVersion` (`.../MMCA.ADC.Conference.Shared/Rooms/RoomDTO.cs`), the same shape as
    [`SponsorDTO`](group-17-conference-domain.md#sponsordto), so this model carries the token exactly as
    [`SponsorEditModel`](#sponsoreditmodel) does. The method's doc comment states the
    contract: the row version travels as the PUT's `If-Match` precondition
    ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)), so a save over
    another organizer's newer edit answers 412 instead of silently overwriting it.
    `[Rubric §8, Data Architecture]`.
- **Why it's built this way**: the DTO is a `record class` with `init`-only members
  (`RoomDTO.cs`), so "edit" cannot mean mutating the loaded object. Projecting a new DTO from the
  form over the loaded identity and version is the shape immutability forces, and it makes the set of
  fields an edit is allowed to change readable at a glance.
- **Where it's used**: instantiated once as `_model` on [`RoomDetail`](#roomdetail), which calls
  `LoadFrom` from its `LoadEditModel` override and `ToUpdated` from its `ApplyEdit` override; the shared
  base runs those when the editor opens and when a save is posted. Covered by
  `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Rooms/RoomEditModelTests.cs`.

### SponsorCreateModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sponsors/SponsorCreateModel.cs` · Level 3 · sealed class

- **What it is**: the create-page binding target for sponsors. It adds one method to
  [`SponsorFormModel`](#sponsorformmodel) and no fields.
- **Depends on**: [`SponsorFormModel`](#sponsorformmodel) (base),
  [`SponsorDTO`](group-17-conference-domain.md#sponsordto) and the `EventIdentifierType` alias.
- **Concept introduced**: none new. It is the same "values to DTO" factory taught on
  [`RoomCreateModel`](#roomcreatemodel), which posts a default id in the same way.
- **Walkthrough**
  - `ToNew(EventIdentifierType eventId)` returns a fresh
    [`SponsorDTO`](group-17-conference-domain.md#sponsordto).
  - `Id = default`: the server allocates the id, so the page posts a
    placeholder and reads the real key back off the response
    (`.../Pages/Sponsors/SponsorCreate.razor.cs` navigates to `created.Id`).
  - `Tier = Tier!.Value` is the one null-forgiving operator on the model, and the in-code
    comment above it states the justification: the form's `[Required]` rule gates the submit, so a
    validated model always carries a tier (the rule is on
    [`SponsorFormModel`](#sponsorformmodel)).
  - `EventId = eventId` arrives as a parameter for the same reason as on rooms: the owning
    event is chosen on the page and fixed thereafter.
- **Why it's built this way**: the tier opens unset on purpose, because it is a
  paid package and inheriting the enum's zero value would sell Platinum by accident. The nullable
  property is the mechanism; this factory is where the nullability is discharged, once, at the point
  the form has already been validated.
- **Where it's used**: instantiated as `_model` on [`SponsorCreate`](#sponsorcreate)
  and consumed
  in its `CreateSponsorAsync`.
- **Caveats / not-in-source**: the `!` is only as safe as the caller's validation.
  The base `SubmitAsync` that `CreateSponsorAsync` goes through checks `Form.IsValid` and the event
  `PreCheck` before the save delegate calls `ToNew`, but nothing on this type enforces that contract.

### SponsorEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sponsors/SponsorEditModel.cs` · Level 3 · sealed class

- **What it is**: the binding target for the inline editor on [`SponsorDetail`](#sponsordetail), adding
  `LoadFrom` and `ToUpdated` to [`SponsorFormModel`](#sponsorformmodel).
- **Depends on**: [`SponsorFormModel`](#sponsorformmodel) (base) and
  [`SponsorDTO`](group-17-conference-domain.md#sponsordto).
- **Concept introduced, carrying the concurrency token through the round trip.** The load-then-project
  shape itself, row version included, was taught on [`RoomEditModel`](#roomeditmodel); this model repeats
  it with `RowVersion = sponsor.RowVersion` in `ToUpdated`. [`SponsorDTO`](group-17-conference-domain.md#sponsordto)
  implements `IConcurrencyAware` and carries a `byte[] RowVersion`
  (`.../MMCA.ADC.Conference.Shared/Sponsors/SponsorDTO.cs`), so the token the page loaded must
  survive back to the server for optimistic-concurrency checking to mean anything. Notice that
  `RowVersion` is **not** a property on [`SponsorFormModel`](#sponsorformmodel): it is never bound to a
  control and never editable, it is simply threaded from the loaded DTO through the projection.
  `[Rubric §8, Data Architecture]` assesses concurrency control: the token travels as
  the PUT's `If-Match` header, and the sponsor update endpoint requires it. A stale token answers 412, and
  a projection that dropped the token would send no header and be refused with 428
  ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)), so neither mistake
  can overwrite another editor's change silently.
- **Walkthrough**
  - `LoadFrom(SponsorDTO sponsor)` null-guards and copies the ten editable
    values, including `Tier = sponsor.Tier`, which widens the non-nullable DTO enum into the
    model's nullable one.
  - `ToUpdated(SponsorDTO sponsor)` null-guards and projects a new DTO: `Id`, `RowVersion` and `EventId` from the loaded sponsor, everything else
    from the form.
  - `Tier = Tier!.Value` discharges the nullability exactly as the create model does, with
    the same comment naming the `[Required]` rule that guarantees it.
- **Why it's built this way**: the owning event is absent from the editable set for the same reason as
  on rooms (moving a sponsorship between events is a create plus a delete), and the
  three carried-through values (identity, token, event) are exactly the three a UI must not be able to
  change.
- **Where it's used**: instantiated as `_model` on [`SponsorDetail`](#sponsordetail), which
  calls `LoadFrom` from its `LoadEditModel` override and `ToUpdated` from its `ApplyEdit` override.
  `SponsorDetailSavedRefreshFailedTests` asserts that a save after a failed reload posts the current
  `RowVersion`.

### RoomDetail

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Rooms/RoomDetail.razor.cs` · Level 7 · class (Blazor code-behind)

- **What it is**: the organizer's single-room page at `/rooms/{Id:int}`
  (`.../Pages/Rooms/RoomDetail.razor`, `HasPagePermission(ConferencePermissions.RoomsManage)`). It
  loads one room, renders it read-only, flips into an inline editor bound to
  [`RoomEditModel`](#roomeditmodel), deletes behind a confirmation dialog, and manages the room's door
  check-in code: its QR code, whether the server requires it, and a confirmed rotation.
- **Depends on**:
  [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype)
  (the `@inherits` base, closed over `RoomDTO` and `RoomIdentifierType`: supplies `Id`, `Record`,
  `Toast`, `NavigationManager`, `Form`, `DeleteDialog`, `IsSaving` and the load, edit, save and delete
  steps) and, beneath it, [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase)
  (`LoadState`, `LoadGuard`, `IsEditing`, `IsDirty`, `PageToken`);
  [`IRoomUIService`](#iroomuiservice),
  [`IEventLookupService`](#ieventlookupservice) with [`EventInfo`](#eventinfo),
  [`IAppDialogService`](group-15-common-ui-framework.md#iappdialogservice) for the rotation
  confirmation, [`RoomEditModel`](#roomeditmodel), [`RoomDTO`](group-17-conference-domain.md#roomdto),
  [`RoomCheckInCodeDTO`](group-17-conference-domain.md#roomcheckincodedto) (returned by
  `GetCheckInCodeAsync` and `RotateCheckInCodeAsync`),
  [`ConferenceRoutePaths`](#conferenceroutepaths),
  [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions) for `NotifyOnFailure`, and
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) with
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator).
  Externals: Blazor, MudBlazor (`MudForm`, `MudSimpleTable`, `BreadcrumbItem`),
  `System.Globalization.CultureInfo`. The markup composes `DetailLoadStateContent`,
  `ErrorSummary`, `UnsavedChangesGuard`, `QrCodeButton` and `DeleteConfirmation` from
  `MMCA.Common.UI.Components`, and the ADC-local `RoomFormFields`.
- **Concept introduced, the page that fills in a shared detail script.** The page contains no load,
  save or delete method. It overrides the members
  [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype)
  leaves open: `Service`, `Localizer`, `ListPath`, `NameOf`, `LoadEditModel` and `ApplyEdit` are the
  six required ones, and `IncludeChildren` (`false` here), `SendDeleteAsync` and `OnRecordLoadedAsync`
  are the three optional ones this page needs. The template binds the inherited `LoadAsync`,
  `StartEditingAsync`, `SaveChangesAsync`, `EndEdit`, `DeleteRecordAsync` and `NavigateToList` directly.
  `[Rubric §18, UI Architecture & Component Design]` assesses whether a repeated page flow exists once:
  all nine Conference admin detail pages run the same script, so what remains here is what is specific
  to a room ([ADR-146](https://ivanball.github.io/docs/adr/146-ui-page-bases-and-list-shell.html)).
  The template is a single `if / else if / else` chain: anything short of a loaded room, then the
  editor, then the read-only card. The first branch hands `LoadState`
  ([`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate)) to `DetailLoadStateContent`,
  which renders loading, not-found, or failed-with-Retry, so a missing room and an unreachable one never
  share the same body, and the page never renders a half-populated card.
  The route id is typed: `{Id:int}` in the route and `RoomIdentifierType Id` on the base, so there is no
  string parsing. The base starts a load only for the first id or a different one, so an unrelated
  re-render does not refetch the room.
  `[Rubric §19, State Management]` assesses whether component state is fetched once and
  invalidated deliberately: the id is the invalidation key, and `_events` is fetched only while it is
  still null, so switching rooms does not refetch an event lookup that succeeded.
  The check-in code is a second piece of state, read beside the room rather than with it, because the
  room reads are anonymous and never carry the code. It has three states on the page: being read
  (`IsReadingCheckInCode`), known (`CheckInCodeKnown`, with `CheckInCode` null when none was issued) and
  unreadable (`CheckInCodeReadFailed`). The template renders the `QrCodeButton` only when the code is
  known, and shows an error with a retry button when the read failed, so a print can never silently lose
  the code.
  `[Rubric §24, Forms, Validation & UX Safety]` shows up in the edit lifecycle: a save is validated
  before it is posted, and a committed save reads the room back from the server rather than trusting the
  local projection.
- **Walkthrough**
  - `OnInitialized` builds the breadcrumbs and constructs the shared validation delegate, the same
    one-line wiring [`RoomCreate`](#roomcreate) uses.
  - **Load** (inherited `LoadAsync`, also the template's Retry): reads the room through
    [`IRoomUIService`](#iroomuiservice)`.GetByIdAsync` with the load's own token, sets `LoadState`, and on
    success stores `Record` and calls `OnRecordLoadedAsync`. A not-found or failed room load raises no
    toast; the page body states it.
  - `OnRecordLoadedAsync` clears `IsRotating` (a rotation still in flight for the room that was left must
    not hold this room's button), awaits `ReadCheckInCodeAsync`, then loads the event lookup if `_events`
    is still null. It adopts the lookup only when `LoadGuard.IsCurrent(generation)`; a failed lookup is
    toasted through `NotifyOnFailure` and leaves the room on the page.
  - `ReadCheckInCodeAsync` first drops everything known about a code, so another room's code never shows,
    then calls `GetCheckInCodeAsync`. A cancelled token throws, so a late answer is ignored. A success
    goes to `ShowCheckInCode`, which sets the code, the required flag and `CheckInCodeKnown`; a failure is
    toasted and sets `CheckInCodeReadFailed`.
  - `RetryCheckInCodeAsync` re-reads the code with `PageToken`, swallowing
    `OperationCanceledException`; it is bound to the retry button.
  - `GetEventName` resolves an event's display name from the lookup, falling back to
    the raw id under `CultureInfo.InvariantCulture`. The template renders the event row only when there
    is more than one event to distinguish.
  - **Edit** (inherited `StartEditingAsync`): takes the current record, re-reading it first when an
    earlier committed save could not be read back
    ([`CommittedWriteReload`](group-15-common-ui-framework.md#committedwritereload)), passes it to
    `LoadEditModel` (`_model.LoadFrom`) and opens the editor. When that re-read fails the editor stays
    closed. The Cancel button is bound to the inherited `EndEdit`.
  - **Save** (inherited `SaveChangesAsync`): validates the form, posts `ApplyEdit(record)`, which is
    `_model.ToUpdated`, through `UpdateAsync`, then re-fetches the room. A refused update is toasted and
    leaves the editor open. A committed one always ends the edit: with `Snackbar.Updated` when the room
    was read back, with the `Snackbar.SavedRefreshFailed` warning when it was not, and in the not-found
    state when the room is gone.
  - **Delete** (inherited `DeleteRecordAsync`): returns while another write runs (the button is disabled
    then too), shows the confirmation with `NameOf(record)`, the room's
    name, returns when it is declined, then calls this page's `SendDeleteAsync` override, which is
    [`IRoomUIService`](#iroomuiservice)`.DeleteAsync(record.Id, record.EventId, cancellationToken)`. A
    success toasts and navigates to `ListPath`.
  - `RotateCheckInCodeAsync` returns when there is no room or a rotation is already in
    flight. It captures `PageToken` first: that token ends when the page moves to another room, so after
    each await it tells whether the page moved on. It asks for confirmation through
    `IAppDialogService.ConfirmAsync` with `destructive: true`, because the service issues a new code and
    the previous printed QR stops working. It then sets `IsRotating`, posts
    `RotateCheckInCodeAsync(room.Id, room.EventId, token)`, and on success shows the new code and toasts
    `CheckInCode.Rotated`. The `finally` clears `IsRotating` only while the token is live, because the
    next room may have a rotation of its own. The rotate button is disabled during a rotation and while
    the code is being read.
- **Why it's built this way**: an inline editor on the same page as the read-only record keeps the
  organizer's context (they are looking at the room they are changing) and lets one component,
  `RoomFormFields`, serve both create and edit. Reading the room back after a successful update shows
  what the server stored, and it picks up the row version the next save needs.
- **Where it's used**: it is the navigation target of [`RoomCreate`](#roomcreate) on success
  and of every row link and mobile card on [`RoomList`](#roomlist). Its `QrCodeButton` points at
  `ConferenceRoutePaths.RoomCheckInLink(Record.Id, CheckInCode)`,
  which resolves to the Engagement-owned `/engage/rooms/{id}` landing page, with `?code=` appended when
  the room has a code (`.../MMCA.ADC.Conference.UI/ConferenceRoutePaths.cs`), so the printed
  code takes an attendee to self check-in rather than to this management screen. Its tests are
  `RoomDetailTests` and `RoomDetailRoomChangeTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Rooms/`); the second covers
  answers that arrive after the page moved to another room.
- **Caveats / not-in-source**: the `SendDeleteAsync` override is what keeps the delete correct. The
  base's default calls `Service.DeleteAsync(record.Id, cancellationToken)`, which sends no `eventId`. The
  two-key overload issues `DELETE rooms/{roomId}?eventId={eventId}`
  (`.../Services/Rooms/RoomService.cs`), and the API's delete action requires that value: it declares
  `[FromQuery, BindRequired] EventIdentifierType eventId` and builds
  `new RemoveRoomCommand(eventId, id)` from it
  (`.../MMCA.ADC.Conference.API/Controllers/Events/RoomsController.cs`). [`RoomList`](#roomlist)
  calls the same overload. `RoomDetailTests.DeletingFromTheDetailPage_PassesTheRoomsEventId` fails if
  this page falls back to the one-key form.

### SponsorDetail

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sponsors/SponsorDetail.razor.cs` · Level 7 · class (Blazor code-behind)

- **What it is**: the sponsor record page at `/sponsors/{Id:int}`
  (`.../Pages/Sponsors/SponsorDetail.razor`, gated by
  `HasPagePermission(ConferencePermissions.SponsorsManage)`, which Organizer and ContentEditor hold). It
  loads one sponsor, renders it as a branded card, inline-edits every field except the owning event,
  deletes behind a confirmation, and exposes the booth-visit QR code. The class doc states the event
  exclusion and its reason: moving a sponsorship between events is a create plus a delete.
- **Depends on**:
  [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype)
  (the `@inherits` base, closed over `SponsorDTO` and `SponsorIdentifierType`: supplies `Id`, `Record`,
  `Toast`, `Form`, `DeleteDialog`, `IsSaving` and the load, edit, save and delete steps) and, beneath it,
  [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) (`LoadState`, `LoadGuard`,
  `IsEditing`, `IsDirty`);
  [`ISponsorUIService`](#isponsoruiservice),
  [`IEventLookupService`](#ieventlookupservice) with [`EventInfo`](#eventinfo),
  [`SponsorEditModel`](#sponsoreditmodel),
  [`SponsorDTO`](group-17-conference-domain.md#sponsordto),
  [`SponsorTier`](group-17-conference-domain.md#sponsortier),
  [`ConferenceRoutePaths`](#conferenceroutepaths),
  [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions), and
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) with
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator).
  Externals: Blazor,
  MudBlazor (`MudForm`, `MudAvatar`, `MudImage`, `MudSimpleTable`, `MudDivider`),
  `System.Globalization.CultureInfo`. The markup composes the same shared components as
  [`RoomDetail`](#roomdetail) plus `ExternalLink`, with `SponsorFormFields` as the field block.
- **Concept introduced, localized enum rendering by convention.** `TierLabel(SponsorTier tier)`
  is a one-liner: `L[$"Tier.{tier}"].Value`. The enum member's name is interpolated into a resource
  key, so adding a tier means adding a resource entry, not a `switch`. The same helper appears on
  [`SponsorList`](#sponsorlist) and in the shared `SponsorFormFields` component.
  `[Rubric §27, Internationalization]` assesses whether every user-visible string is externalized: this
  is the pattern that keeps enums from leaking English identifiers into the UI.
  The page structure is the one taught on [`RoomDetail`](#roomdetail): the base owns the script and the
  page overrides `Service`, `Localizer`, `ListPath`, `NameOf`, `LoadEditModel`, `ApplyEdit` and
  `OnRecordLoadedAsync`. It keeps two defaults that
  [`RoomDetail`](#roomdetail) overrides: `IncludeChildren` stays `true`, and the
  delete goes through the base's `Service.DeleteAsync(record.Id, ...)`, because a sponsor is its own
  aggregate and its delete endpoint needs only the id.
  `[Rubric §15, Best Practices & Code Quality]` assesses whether a cross-page concern is written once:
  the load generation, the edit flags, the save-and-read-back sequence and the delete confirmation all
  live in the base, and this file holds only sponsor-specific code.
  `[Rubric §26, Front-End Security]` assesses outbound-link handling: the two sponsor URLs render through
  the framework's `ExternalLink`, which sets `target="_blank"` and `rel="noopener noreferrer"` and shows
  plain text for a scheme that is not on its allow-list. The whole links block is only
  rendered when at least one of the three link fields has content.
  `[Rubric §21, Accessibility]` assesses whether structure and labelling carry meaning to assistive
  technology: the detail table uses `<th scope="row">` for its labels rather than bold `<td>`,
  the logo image gets `Alt="@Record.Name"`, and the edit and delete icon buttons carry `aria-label`.
- **Walkthrough**
  - `EntityName` and `Title` are localizer lookups; `EventName`
    resolves the owning event's display name from the lookup and falls back to the invariant-formatted
    id.
  - `OnInitialized` builds the breadcrumbs and the validation delegate.
  - **Load** (inherited `LoadAsync`, also the template's Retry): fetches the sponsor with
    `includeChildren: true`, the base default. A missing or unreachable sponsor raises no toast: the
    template renders `DetailLoadStateContent` for every state but `Loaded`.
  - `OnRecordLoadedAsync` then loads the event lookup once, while `_events` is null, with the load's
    token. It adopts the lookup only when `LoadGuard.IsCurrent(generation)`; a failure is toasted through
    `NotifyOnFailure`, and the page shows the event id instead of its name.
  - **Edit** (inherited `StartEditingAsync`): `LoadEditModel` seeds
    [`SponsorEditModel`](#sponsoreditmodel) from the current record. When an earlier save committed but
    could not be read back, the base re-reads the sponsor first
    ([`CommittedWriteReload`](group-15-common-ui-framework.md#committedwritereload)), and does not open
    the editor if that read fails. Cancel is bound to `EndEdit`, which leaves `Record` untouched.
  - **Save** (inherited `SaveChangesAsync`): validates, posts `ApplyEdit(record)`, which is
    `_model.ToUpdated`, then reads the sponsor back. On success `Record` becomes the stored sponsor and
    `Snackbar.Updated` shows; when the read-back fails the page is marked stale and the
    `Snackbar.SavedRefreshFailed` warning shows instead. Either way the edit ends, because the update
    already committed. [`SponsorEditModel`](#sponsoreditmodel) carries `RowVersion` through the
    projection, and the re-read before the next edit is what stops the next save posting the old one.
  - **Delete** (inherited `DeleteRecordAsync`): confirms with the sponsor's name through
    `DeleteConfirmation.ShowAsync`, which returns `true` only on a confirmation (Escape and Cancel both
    come back `false`), then deletes, toasts and returns to the list.
  - The read-only card renders the logo as a `MudAvatar` when present, the name and localized
    tier, the description when there is one, then a compact table of event, sort and exhibitor status,
    where the exhibitor row picks between three localized strings depending on whether the sponsor
    exhibits and whether a booth number is known.
- **Why it's built this way**: the card puts branding (logo, name, tier) before the administrative
  fields, and it leaves out the description and the links block when they are empty rather than showing
  blank rows. Everything a sponsor page shares with the other detail pages stays in the base
  ([ADR-146](https://ivanball.github.io/docs/adr/146-ui-page-bases-and-list-shell.html)).
- **Where it's used**: the navigation target of [`SponsorCreate`](#sponsorcreate) and of
  [`SponsorList`](#sponsorlist), both through `ConferenceRoutePaths.SponsorDetails`. Its
  `QrCodeButton` points at `ConferenceRoutePaths.SponsorVisitLink(Record.Id)`, which resolves to the
  Engagement-owned `/engage/sponsors/{id}` landing page
  (`.../MMCA.ADC.Conference.UI/ConferenceRoutePaths.cs`), so the
  printed booth code takes an attendee to the visit flow, not to this management screen. Its UI tests
  are `SponsorDetailTests`, `SponsorDetailDeleteTests` and `SponsorDetailSavedRefreshFailedTests`
  under `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sponsors/`.
- **Caveats / not-in-source**: `includeChildren: true` is only the base's default here. The `Sponsor`
  entity declares no child collection, just the parent `Event` navigation
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sponsors/Sponsor.cs`).

### RoomCreate

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Rooms/RoomCreate.razor.cs` · Level 10 · class (Blazor code-behind)

- **What it is**: the organizer form that adds a room to an event's venue. It collects the name, the
  owning event, the display order, an optional capacity, floor, location and accessibility note, then
  posts one [`RoomDTO`](group-17-conference-domain.md#roomdto) and routes to the new room's detail
  page. The route is `/rooms/create`, gated by `HasPagePermission(ConferencePermissions.RoomsManage)`
  (`.../Pages/Rooms/RoomCreate.razor`).
- **Depends on**: extends [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) (declared in
  markup at `.../Pages/Rooms/RoomCreate.razor`), which supplies `Toast`, `Form`, `IsSaving`,
  `IsDirty`, `SaveResult`, `MarkDirty` and `SubmitAsync`, and through
  [`CancellablePageBase`](group-15-common-ui-framework.md#cancellablepagebase) the `PageToken`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs`);
  [`IRoomUIService`](#iroomuiservice),
  [`IEventLookupService`](#ieventlookupservice) returning [`EventInfo`](#eventinfo),
  [`EventInfoDefaults`](#eventinfodefaults),
  [`ConferenceRoutePaths`](#conferenceroutepaths),
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator), [`RoomCreateModel`](#roomcreatemodel), and
  [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions).
  Externals: Blazor (`[Inject]`, `NavigationManager`), `TimeProvider`, MudBlazor
  (`BreadcrumbItem`, `Icons`), and the
  `IStringLocalizer<RoomCreate>` injected by the template (`.../Pages/Rooms/RoomCreate.razor`).
  The markup also uses `UnsavedChangesGuard` and `ErrorSummary` from
  `MMCA.Common.UI.Components.Forms` and the ADC-local `RoomFormFields`.
- **Concept introduced, the shared field block plus the shared validation delegate.** The form model
  taught the "declare the rules once" half; this page shows the other half at work. The page owns no
  markup for the fields at all: it renders `RoomFormFields` inside a `MudForm`
  (`.../Pages/Rooms/RoomCreate.razor`), passes the model, the delegate and the localizer, and
  that same component is rendered by [`RoomDetail`](#roomdetail)'s editor
  (`.../Pages/Rooms/RoomDetail.razor`). The delegate itself is one field on the page,
  `Func<object, string, IEnumerable<string>> _validate`, built from the model and
  a localizing validator. MudBlazor calls it with `(model, memberPath)` and the model's own
  DataAnnotations decide the outcome, which the in-code comment states directly.
  `[Rubric §18, UI Architecture]` assesses whether presentation is decomposed so that a change lands in
  one place: the create page and the edit page render the same field block over the same rules. Each
  passes its own localizer, and the block itself differs only in whether the event picker is offered.
  `[Rubric §24, Forms, Validation & UX Safety]` also applies, and the mechanics come from
  [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) rather than the page. The base
  validates before it posts and reports with a localized toast rather than a silent no-op. `IsDirty`, set by `MarkDirty` bound to the field
  block's `OnFieldChanged`, drives `UnsavedChangesGuard`
  so navigating away mid-edit prompts; the base clears it
  **before** it runs the page's success step, which is what
  stops the guard from firing on the page's own redirect. A failed save is kept in `SaveResult`, bound
  to the page's `ErrorSummary` alongside the form's own validation messages,
  and still raises the snackbar through `NotifyOnFailure`, so the wording survives a snackbar that times out while
  the organizer is still reading the form.
- **Walkthrough**
  - `OnInitializedAsync` builds the three breadcrumbs (Home, Rooms, Create, with the last
    `disabled: true` so it renders as the current page), then builds the validation
    delegate.
  - It then loads the event lookup through the inherited `PageToken`. A failed lookup is
    **fatal to initialization** here: it toasts `Snackbar.LoadEventsFailed` and returns.
    Contrast [`SponsorCreate`](#sponsorcreate), which treats the same failure as non-critical.
  - The default event is the current or next one: `_eventId ??=
    EventInfoDefaults.SelectCurrentOrNextId(_eventLookup, TimeProvider.GetUtcNow().UtcDateTime)`, the same rule
    [`SponsorCreate`](#sponsorcreate) applies (`.../Pages/Sponsors/SponsorCreate.razor.cs`).
    [`EventInfoDefaults`](#eventinfodefaults) picks the event live now, else the next upcoming, else the
    most recently ended, and returns `null` when there is no event to pick
    (`.../Services/Events/EventInfoDefaults.cs`). Reading the clock through the injected
    `TimeProvider` keeps the choice testable. The `??=` leaves an already chosen event alone.
  - The picker is only rendered when there is a real choice: `ShowEventPicker` is bound to
    `_eventLookup is not null && _eventLookup.Count > 1` (`.../Pages/Rooms/RoomCreate.razor`), so a
    single-event deployment never shows a one-option dropdown; with two or more events the picker opens
    on the defaulted one.
  - `_eventId` is a nullable `EventIdentifierType?`:
    it stays `null` until an event is picked or defaulted, so a failed lookup or an empty picker
    cannot post the default id 0.
  - `CreateRoomAsync` returns `Task<bool>`; the in-code comment states its
    order. When no event is chosen, the form is bound and no save is in flight, it validates the form
    itself so the field errors show inline, toasts `EventRequiredMessage` (the localized
    `Validation.EventRequired`) and returns `false`: the missing event is reported
    ahead of the form's own validity, because the required picker makes the form invalid too. Otherwise
    it hands off to `SubmitAsync`: the save delegate posts `_model.ToNew(_eventId!.Value)`
    through [`IRoomUIService`](#iroomuiservice)`.AddAsync` with the token the base passes, the
    success step toasts `Snackbar.Created` and navigates to
    `ConferenceRoutePaths.RoomDetails(created.Id)`, and the options carry `Localizer = L`
    plus a `PreCheck` that returns `EventRequiredMessage` when `_eventId` is null. The base
    runs that pre-check after its own validation await, so it
    guards the `_eventId!.Value` read against a value that changed during the await.
  - `OperationCanceledException` is swallowed in `OnInitializedAsync` and inside
    `SubmitAsync` as expected during disposal or an
    `InteractiveAuto` render-mode transition (see
    [ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html)).
    `IsSaving` is cleared in the base's `finally`, which
    re-enables the submit button after a failure.
  - `NavigateToList` is the cancel path. The page declares no `Dispose` of its own: the
    lifetime token and its cancellation belong to
    [`CancellablePageBase`](group-15-common-ui-framework.md#cancellablepagebase).
- **Why it's built this way**: a room is a small entity with one required field, so the page carries no
  cross-field rules and no staged workflow. The two pieces of discipline every create page in this group
  needs, a cancellation token tied to component lifetime and a dirty flag that is cleared only on a
  successful save, come from the shared base instead of being re-implemented on the page.
- **Where it's used**: reached from [`RoomList`](#roomlist)'s create button
  (`.../Pages/Rooms/RoomList.razor.cs`); on success it hands off to [`RoomDetail`](#roomdetail).
  Its tests are `RoomCreateTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Rooms/RoomCreateTests.cs`).
- **Caveats / not-in-source**: the page never chooses the room id. `ToNew` posts a default id and the
  server allocates one in the reserved manual range (see [`RoomCreateModel`](#roomcreatemodel)), so the
  page navigates with the `created.Id` read back from the response.

### RoomList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Rooms/RoomList.razor.cs` · Level 10 · class (Blazor code-behind)

- **What it is**: the organizer's room index at `/rooms` (`.../Pages/Rooms/RoomList.razor`, gated by
  `HasPagePermission(ConferencePermissions.RoomsManage)`): a server-paged, sortable, filterable grid on
  desktop and an infinite-scroll card list on mobile, both inside one `ListPageShell`, with a name
  search and an event filter.
- **Depends on**: [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) as its base
  (declared in markup at `.../Pages/Rooms/RoomList.razor`),
  [`IRoomUIService`](#iroomuiservice),
  [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem) (mounted at
  `.../Pages/Rooms/RoomList.razor`),
  [`ListPageActions`](group-15-common-ui-framework.md#listpageactions),
  [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem), [`ConferenceRoutePaths`](#conferenceroutepaths),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages),
  [`Result`](group-01-result-error-handling.md#result) and
  [`RoomDTO`](group-17-conference-domain.md#roomdto). Externals: MudBlazor (`MudDataGrid`,
  `GridState`, `GridData`), Blazor `NavigationManager`.
- **Concept introduced**: none new at the page level. The event-scoped list machinery lives in
  [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto)
  (`.../Pages/Common/EventFilteredListPageBase.cs`), which sits on
  [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto). This page is
  worth reading as the **minimal** derivation: it overrides only what is page-specific and inherits everything else.
  `[Rubric §1, SOLID]` assesses whether a base class exposes the right extension points: the
  three event-filter hooks (`SavePageFilters`, `RestorePageFilters`, `ReloadForEventFilterAsync`) plus
  `GridRef`, `MobileListRef` and `Title` are everything this page overrides, and everything else the page needs (the event lookup, the persisted `eventId` filter, the
  current-or-next default) comes for free.
  `[Rubric §22, Responsive and Cross-Browser]` assesses whether the layout adapts rather than shrinks:
  the shell is handed `IsMobile` (`.../Pages/Rooms/RoomList.razor`) and switches between the card
  template and the grid columns, and within the grid three columns carry
  `HeaderClass="hide-below-desktop" CellClass="hide-below-desktop"`, so capacity, floor
  and location drop out on narrow viewports instead of forcing a horizontal scroll.
  `[Rubric §23, Front-End Performance]` assesses payload and round-trip discipline: paging, sorting and
  filtering are all server-side (`ServerData="LoadServerData"`, `.../Pages/Rooms/RoomList.razor`).
- **Walkthrough**
  - `SavePageFilters` / `RestorePageFilters` persist exactly one page-specific value, the
    search string, under the key `search`. The event filter is persisted by the base.
  - `ReloadActiveLayoutAsync` forwards the shell's mobile list to the base overload
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.StatePersistence.cs`), which
    reloads whichever of the mobile list or the grid is actually mounted.
    `ReloadForEventFilterAsync` is the abstract hook
    the event-filtered base calls when the event picker changes, and it simply forwards.
  - One fetch, `FetchRoomsAsync`, serves both layouts; `LoadServerData`
    hands it to the base's `LoadServerDataAsync` with `ApplyFilters`. The in-code comment
    states the ordering rule: the base waits for the event load before `ApplyFilters` reads the selected
    event. That wait is `EventFilteredListPageBase`'s override of `OnBeforeFetchAsync`, which returns
    `WaitForEventsAsync()`, the hook every fetch path of `DataGridListPageBase<TDto>` awaits before
    building filters.
  - `ApplyFilters` contributes the page-specific `Name` `contains` filter when a search
    string is present, then calls the base's `ApplyEventFilter`, which adds
    `EventId` `equals` when an event is selected.
  - `FetchMobilePage` is the mobile equivalent, built by the base's `MobilePageFetcher`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.PagedLoad.cs`)
    from the same fetch and the same `ApplyFilters`,
    sorted by `Name`. Both layouts therefore share one fetch, one search and one event
    filter; the grid's own column filters are not part of the phone list's query.
  - `DeleteRoomAsync` hands the whole confirm-delete-toast-reload sequence to
    [`ListPageActions`](group-15-common-ui-framework.md#listpageactions)`.DeleteWithConfirmationAsync`,
    passing the shell's delete dialog
    (`_shell!.DeleteDialog!`), the row's name, the delete call, the toast service, the success
    message, a failure-message factory and the reload callback. Note the delete call here is the
    **ADC-specific** overload `RoomService.DeleteAsync(room.Id, room.EventId)` (`.../Services/Rooms/IRoomUIService.cs`), which appends `?eventId=` to the request
    (`.../Services/Rooms/RoomService.cs`).
  - The inline retry for a failed fetch belongs to the shell, which is handed the base's `LoadFailed`
    (`.../Pages/Rooms/RoomList.razor`); the page declares no retry method of its own.
  - `NavigateToCreate` and `OnMobileCardClick` are the two navigation edges in the code-behind. The
    grid's cells link to the detail page through `RowLinkCell` in the markup.
  - The event column and the mobile card's event line are both conditional on
    `Events is not null && Events.Count > 1` (`.../Pages/Rooms/RoomList.razor`), so a
    single-event deployment shows no redundant column.
- **Why it's built this way**: one fetch method and one filter callback feed both the card layout on a phone and the grid
  on a wide screen, so the same search text and event select the same rooms in both. The two templates
  still choose their own fields: the grid has a location column that the card does not show.
- **Where it's used**: it is the `/rooms` route, reached from the Rooms entry of the navigation menu
  (`ConferenceUIModule`, shown to holders of `RoomsManage`) and from the Rooms breadcrumb on both
  [`RoomCreate`](#roomcreate) and [`RoomDetail`](#roomdetail), and it navigates on to both of
  them. `RoomListPageTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Rooms/RoomListPageTests.cs`)
  runs the framework's shared list-page tests over it.
- **Caveats / not-in-source**: the mobile card shows the capacity line only when `item.Capacity > 0`
  (`.../Pages/Rooms/RoomList.razor`), so a zero would look the
  same as no capacity at all. The case should not arise: `Room.Create` and `Room.Update` refuse a capacity
  that is not positive. The grid tests for null instead and shows a dash only then.

### SponsorCreate

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sponsors/SponsorCreate.razor.cs` · Level 10 · class (Blazor code-behind)

- **What it is**: the form that records a sold sponsorship at `/sponsors/create`
  (`.../Pages/Sponsors/SponsorCreate.razor`, gated by
  `HasPagePermission(ConferencePermissions.SponsorsManage)`; the Organizer and
  ContentEditor roles hold it). It collects the sponsor name, tier, owning event, branding links and the
  optional expo booth details, and the class doc is explicit that the event picker is required because
  sponsorships are sold per event and the owning event cannot be changed afterwards.
- **Depends on**: [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) (the `@inherits` base, `.../Pages/Sponsors/SponsorCreate.razor`: supplies `Toast`, `Form`, `IsSaving`, `IsDirty`, `SaveResult`, `MarkDirty`, the page-scoped `PageToken` and `SubmitAsync`),
  [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions),
  [`ISponsorUIService`](#isponsoruiservice),
  [`IEventLookupService`](#ieventlookupservice) with [`EventInfo`](#eventinfo), an injected
  BCL `TimeProvider`, [`SponsorCreateModel`](#sponsorcreatemodel),
  [`EventInfoDefaults`](#eventinfodefaults) (which wraps
  [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector)),
  [`ConferenceRoutePaths`](#conferenceroutepaths),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages), and
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) with
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator). Externals: Blazor, MudBlazor (`MudForm`, `BreadcrumbItem`), and the
  `IStringLocalizer<SponsorCreate>` from the template (`.../Pages/Sponsors/SponsorCreate.razor`).
- **Concept introduced, the split initialization and the smart event default.** This page uses **both**
  lifecycle hooks deliberately. `OnInitialized` does the synchronous work (breadcrumbs,
  validation delegate) so the first render already has them, and `OnInitializedAsync`
  does the network work. Blazor renders the page while `OnInitializedAsync` is still waiting for the
  network, and the page must not be blank or unvalidatable in between. The split makes that order
  plain; [`RoomCreate`](#roomcreate) gets the same effect by building both before the first `await` in
  its `OnInitializedAsync`.
  The default-event rule is the one shared by the five create pages that pick an owning event (activity,
  partner, room, session and sponsor). The page makes one call,
  [`EventInfoDefaults.SelectCurrentOrNextId`](#eventinfodefaults), with the looked-up events and the
  injected `TimeProvider.GetUtcNow().UtcDateTime`. That helper returns `null` when the lookup
  failed or there is no event to pick, and otherwise runs
  [`CurrentEventSelector.SelectCurrentOrNext`](group-17-conference-domain.md#currenteventselector) over
  each event's start date, end date and IANA time zone
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/EventInfoDefaults.cs`),
  picking the event live now, else the next upcoming, else the most recently ended. [`RoomCreate`](#roomcreate) makes the identical call
  (`.../Pages/Rooms/RoomCreate.razor.cs`), so for the create pages the accessor triple is written once
  and they all pick their default the same way. The picker opens on the conference the organizer is most likely
  selling against, and a test can pin "now" instead of depending on the wall clock. The `??=`
  means a value the organizer already picked is never overwritten, and the picker stays open for the
  rest (`ShowEventPicker="true"`, `.../Pages/Sponsors/SponsorCreate.razor`).
  The failure policy differs from [`RoomCreate`](#roomcreate), which toasts `Snackbar.LoadEventsFailed`
  and returns on a failed lookup (`.../Pages/Rooms/RoomCreate.razor.cs`): a failed lookup here is
  **non-critical** and silently leaves the picker empty, because the required-field error then guides
  the user.
  `[Rubric §24, Forms, Validation & UX Safety]` assesses whether a form makes the common case cheap
  without hiding a field: the default is a pre-selection, not a lock, and the submit still checks the
  event through the `PreCheck` option, which answers a missing event with the same
  `ErrorMessages.ValidationError` warning an invalid form gets, so an empty picker cannot post.
  `[Rubric §19, State Management]` assesses ownership of transient state: the page declares none of the
  submit state itself. The saving flag, the dirty flag and the last failed save result all live in
  [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase)
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs`): the template binds
  `MarkDirty` to the `OnFieldChanged` callback of `SponsorFormFields` (`.../Pages/Sponsors/SponsorCreate.razor`),
  reads `IsDirty` in its `UnsavedChangesGuard`, and feeds `SaveResult` to the `ErrorSummary` so a failed save renders inline alongside the form's own validation messages, because a
  snackbar can time out while the organizer is still reading the form.
- **Walkthrough**
  - `OnInitialized`: breadcrumbs Home, Sponsors, Create with the last `disabled: true`, then the
    validation delegate.
  - `OnInitializedAsync`: awaits `base.OnInitializedAsync()`, loads the event
    lookup with the base's `PageToken`, then resolves the default in one line.
    `OperationCanceledException` is swallowed.
  - `CreateSponsorAsync` is one expression: a call to the base's `SubmitAsync` with three
    arguments. The save delegate posts `_model.ToNew(_eventId!.Value)` through `AddAsync` with the token
    the base hands it; the success step toasts `Snackbar.Created` and routes to
    `ConferenceRoutePaths.SponsorDetails(created.Id)`; the options pass the page localizer
    and the event `PreCheck`. The base does the rest
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs`): it ignores a
    submit while one is in flight, clears `SaveResult`, validates the form, runs the pre-check, sets
    `IsSaving`, clears `IsDirty` before calling the success step, stores a failed
    [`Result`](group-01-result-error-handling.md#result) in `SaveResult` and toasts it through
    `NotifyOnFailure` with the page localizer, and clears `IsSaving` in a `finally`.
  - `NavigateToList` closes the page out. There is no dispose pair on the page: cancellation on
    navigation-away comes from the base's `PageToken`.
  - The template passes two extra localized strings into the shared field block, `LinksHeading` and
    `TwitterPlaceholder` (`.../Pages/Sponsors/SponsorCreate.razor`), which is how one
    `SponsorFormFields` component (`.../Pages/Sponsors/SponsorFormFields.razor`) serves both
    this page and the detail editor while each keeps its own wording (the detail editor passes its own
    `LinksHeading` and no placeholder). The Create button binds
    `CreateSponsorAsync` and is disabled while `IsSaving` (`.../Pages/Sponsors/SponsorCreate.razor`).
- **Why it's built this way**: a sponsorship is sold against one event and the tier is a paid package,
  so the page's whole design goal is to make the event obvious and the tier explicit. Defaulting the
  event removes a click in the common case; leaving the tier unset (see
  [`SponsorFormModel`](#sponsorformmodel)) forces the one choice that must not be inherited. With the
  submit pipeline in the shared base, the page holds only what is sponsor-specific.
- **Where it's used**: reached from [`SponsorList`](#sponsorlist)'s create button
  (`.../Pages/Sponsors/SponsorList.razor.cs`); on success it hands off to
  [`SponsorDetail`](#sponsordetail). Its UI tests are `SponsorCreateTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sponsors/SponsorCreateTests.cs`).

### SponsorList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sponsors/SponsorList.razor.cs` · Level 10 · class (Blazor code-behind)

- **What it is**: the sponsor index at `/sponsors`
  (`.../Pages/Sponsors/SponsorList.razor`, gated by
  `HasPagePermission(ConferencePermissions.SponsorsManage)`; Organizer and
  ContentEditor hold it). Structurally the twin of [`RoomList`](#roomlist): server-side paging with search, an
  event filter, a mobile card layout, and a tier column. The class doc makes the interesting
  point explicitly: unlike the speaker list, `EventId` is a real Sponsor column, so the event filter goes
  straight through the generic filter pipeline with no special handling.
- **Depends on**: [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto),
  [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem) (and the
  `@ref="_shell"` markup at `.../Pages/Sponsors/SponsorList.razor`),
  [`ISponsorUIService`](#isponsoruiservice),
  [`ListPageActions`](group-15-common-ui-framework.md#listpageactions),
  [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem), [`SponsorTier`](group-17-conference-domain.md#sponsortier),
  [`ConferenceRoutePaths`](#conferenceroutepaths),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages),
  [`Result`](group-01-result-error-handling.md#result) and
  [`SponsorDTO`](group-17-conference-domain.md#sponsordto). Externals: MudBlazor (`MudDataGrid`,
  `MudChip`, `GridState`, `GridData`).
- **Concept introduced**: none new. Read this page **against** [`RoomList`](#roomlist): the two share
  the same override set (`SavePageFilters`, `RestorePageFilters`, `ReloadForEventFilterAsync`, `GridRef`, `MobileListRef`, `Title`), the
  same single fetch method feeding both layouts, the same `Name` `contains` search filter, and
  the same [`ListPageActions`](group-15-common-ui-framework.md#listpageactions) delegation for delete. That repetition across the list pages is precisely what
  [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) and
  [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem) exist to keep down: the
  shell owns the grid, the mobile list, the search box, the loading, empty and failed states and the
  delete dialog, so the page holds only references to them through `_shell`.
  `[Rubric §18, UI Architecture]` assesses whether shared UI structure is reused rather than copied per
  page: an engineer who has read one of these list pages can read all of them, and the
  differences that remain (such as the tier column here and the two-key delete on rooms) are the
  entity-specific parts.
  `[Rubric §20, Design System and Theming]` assesses consistent use of the component vocabulary: the
  tier renders as a `MudChip` in the grid (`.../Pages/Sponsors/SponsorList.razor`) and as secondary
  body text on the mobile card, both fed by the same `TierLabel` helper, so the same value
  reads consistently in two layouts.
- **Walkthrough**
  - `TierLabel(SponsorTier tier)` is the same convention-keyed localizer lookup
    [`SponsorDetail`](#sponsordetail) uses (`.../Pages/Sponsors/SponsorDetail.razor.cs`).
  - `SavePageFilters` / `RestorePageFilters` persist the `search` key only.
  - `ReloadActiveLayoutAsync` passes the shell's mobile list to the framework base's
    `ReloadActiveLayoutAsync(mobileList)`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.StatePersistence.cs`), and
    `ReloadForEventFilterAsync` and `OnSearchChanged` both call it.
  - `FetchSponsorsAsync` is the one paged fetch both layouts use, a straight
    `SponsorService.GetPagedAsync` call. The comment records the ordering it relies on: the
    base waits for the event load in `OnBeforeFetchAsync` before `ApplyFilters` reads the selected event,
    so the page itself awaits nothing.
  - `LoadServerData` hands the grid state, `FetchSponsorsAsync` and `ApplyFilters` to the
    base's `LoadServerDataAsync`.
  - `ApplyFilters` adds the `Name` `contains` filter then the inherited
    `ApplyEventFilter`. This is where the class doc's point lands: because `EventId` is a
    real column on the sponsor, the base's generic `EventId` `equals` filter is sufficient
    and the page adds nothing.
  - `FetchMobilePage` is a property built by the base's `MobilePageFetcher` from the same
    `FetchSponsorsAsync` and `ApplyFilters`, sorted by `Name`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.PagedLoad.cs`).
  - `DeleteSponsorAsync` uses
    [`ListPageActions`](group-15-common-ui-framework.md#listpageactions)`.DeleteWithConfirmationAsync`
    with the shell's `DeleteDialog` and the **base** `DeleteAsync(sponsor.Id)`:
    [`ISponsorUIService`](#isponsoruiservice) declares no extra members
    (`.../Services/Sponsors/ISponsorUIService.cs`) and [`SponsorService`](#sponsorservice) adds nothing
    to [`EntityServiceBase`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
    (`.../Services/Sponsors/SponsorService.cs`), so the generic CRUD surface is the whole surface.
  - `NavigateToCreate` and `NavigateToDetails` are the navigation edges;
    `OnMobileCardClick` routes through the latter rather than duplicating the URL build.
  - The template is one `ListPageShell` (`.../Pages/Sponsors/SponsorList.razor`). Its `Filters` slot
    renders the event picker only behind `CanRenderEventPicker` and iterates `EventPickerOptions`. The grid columns are `Name` (with an initial ascending sort and a `RowLinkCell`), `Tier`
    (sortable, rendered as a chip), `Sort` and `BoothNumber` (both hidden below desktop), plus a delete
    action column. The load-failed and empty states are shell parameters (`LoadFailed`, `EmptyConfirmed`, `EmptyMessage`), not page markup.
- **Why it's built this way**: the tier is what tells two sponsors apart after the name, so it is the one
  column rendered as a chip, and it is the only field promoted onto the mobile card alongside the name.
- **Where it's used**: the `/sponsors` route, reached from the Sponsors entry of the navigation menu
  (`ConferenceUIModule`, shown to holders of `SponsorsManage`) and from the Sponsors breadcrumb on
  [`SponsorCreate`](#sponsorcreate) and [`SponsorDetail`](#sponsordetail), and it navigates on to both.
  `EventFilteredListPageBaseTests` and `EventFilteredListPagePrerenderTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Common/`) exercise the base through
  this page, and `SponsorListPageTests` (`.../Pages/Sponsors/`) runs the framework's shared list-page tests
  over it.
- **Caveats / not-in-source**: the tier column is `Sortable="true"`
  (`.../Pages/Sponsors/SponsorList.razor`), and the column is stored as the enum's `int`
  (`SponsorConfiguration`), so the server sorts by numeric value, not by the localized label.
  [`SponsorTier`](group-17-conference-domain.md#sponsortier) numbers its members in display order
  (Platinum first, Community last), so an ascending sort is the commercial ranking.

### SessionFormModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionFormModel.cs` · Level 3 · abstract class (form model)

- **What it is**: the session twin of [`EventFormModel`](#eventformmodel). It declares the editable
  session fields once for both the create page and the detail page's inline editor, and it owns the
  schedule logic. Both models check their date order; a session form also has to rejoin a date picker
  and a time picker into a single timestamp, refuse a timestamp entered by halves, and require the
  rejoined end to fall strictly after the rejoined start.
- **Depends on**: [`SessionDTO`](group-17-conference-domain.md#sessiondto) for every length cap
  (`MMCA.ADC.Conference.Shared.Sessions`) and the `Room` identifier alias. Externals:
  `System.ComponentModel.DataAnnotations`.
- **Concept introduced**: the shared-form-model idea is [`EventFormModel`](#eventformmodel)'s. Four
  details go beyond it:
  1. **The split date/time pair.** MudBlazor has no single date-and-time control, so a session's
     `StartsAt` and `EndsAt` are each bound as two properties: `StartsAtDate` / `StartsAtTime` and
     `EndsAtDate` / `EndsAtTime`. `Combine` is the `protected static` rejoin,
     and it returns `null` unless **both** halves are set, so no midnight is ever invented for a missing
     time. Both derived models call it, so the create page and the editor split and rejoin a timestamp
     identically.
  2. **One schedule verdict, checked before any request.** `ScheduleErrorKey()` is the counterpart of
     `EventFormModel.DateRangeErrorKey()`: it returns
     the resource key of the refusal the form shows, or `null` when the schedule may be sent. It checks in
     order: a start with only one of its halves returns `StartIncompleteKey`, an end with
     only one returns `EndIncompleteKey`, and otherwise it defers to `HasEndAfterStart`. The
     doc comment states why the half-entered case is refused rather than silently dropped: a chosen end date is never saved as no
     end. The doc comment on `StartIncompleteKey` names the concrete way to reach that shape: the time
     pickers parse 24-hour input only and empty themselves on anything else, so a retyped "1:00 PM" leaves
     a date with no time.
  3. **A client mirror of a server invariant.** `HasEndAfterStart` rejoins both
     timestamps through `Combine` and returns `false` only when both are present and the end is not
     strictly after the start, so a zero-duration session is refused too. The doc comment
     names the server rule it mirrors, BR-122 (`SessionInvariants.EnsureEndsAtIsAfterStartsAt`), and
     states the same scope: a missing half is not this rule's concern (that is `ScheduleErrorKey`'s
     first two checks). `EndsAtAfterStartsAtKey` is the resource key the hosting pages resolve
     for the refusal message, carried with the server's own wording (`Session.Duration.Invalid`, per the
     doc comment).
  4. **`SessionTitle` rather than `Title`.** The doc comment records the reason: the name cannot be
     confused with the page's own localized `Title` property (it cites SonarAnalyzer S4275). It is an
     analyzer-driven naming choice, not a domain one.
  `[Rubric §24, Forms, Validation & UX Safety]`: the caps are `SessionDTO.TitleMaxLength` and its
  siblings, so the browser rejects what the column would reject; a
  half-entered timestamp is refused with its own message instead of being posted as no value; and
  `ScheduleErrorKey` lets both pages refuse an inverted schedule before a round trip
  the server would refuse anyway.
  `[Rubric §15, Best Practices & Code Quality]` assesses whether the analyzers-as-errors baseline is
  honored rather than suppressed: this is a case where the code picks a name that satisfies the rule instead of
  adding a `#pragma`.
- **Walkthrough**
  - `SessionTitleRequiredKey` is the hoisted resource key, the same technique
    [`EventFormModel`](#eventformmodel) uses; `EndsAtAfterStartsAtKey` is its BR-122 sibling,
    and `StartIncompleteKey` and `EndIncompleteKey` are the two half-entered
    refusals.
  - Five annotated text properties: `SessionTitle` is required, `Description`, `Status`,
    `AccessibilityInfo`, and `ResourceLinks` are optional.
  - Six unannotated properties: the four date/time halves, `IsServiceSession` (the
    lunch-or-break flag), and the nullable `RoomId`.
  - `ScheduleErrorKey()` compares `HasValue` across each pair and
    returns `HasEndAfterStart() ? null : EndsAtAfterStartsAtKey` last.
  - `HasEndAfterStart()` returns `startsAt is null || endsAt is null || endsAt.Value >
    startsAt.Value` over the two rejoined timestamps.
  - `Combine(DateTime? date, TimeSpan? time)` returns `date.Value.Date + time.Value` when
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
  call `ScheduleErrorKey` before posting, and resolve the returned key for the inline refusal.
  `ScheduleErrorKey` is tested through the create model in
  `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/SessionCreateModelTests.cs`.

### SessionCreateModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionCreateModel.cs` · Level 4 · sealed class (form model)

- **What it is**: the create-side concrete of [`SessionFormModel`](#sessionformmodel). One method,
  `ToNew`, turns the entered fields plus the event the organizer filed the session against into the DTO
  the create posts.
- **Depends on**: [`SessionFormModel`](#sessionformmodel) and
  [`SessionDTO`](group-17-conference-domain.md#sessiondto), plus the `Event` identifier alias.
  No externals.
- **Concept introduced, server-allocated identifiers in an app-assigned key space.** Like
  [`EventCreateModel`](#eventcreatemodel), this model posts `Id = default`. The difference is what happens
  next: an event's id is database-generated, while a session's `int` primary key **is** its Sessionize id,
  so the column is app-assigned and something has to pick the number. The in-code comment
  (tagged M162) records that the server does: when `command.Id == default`,
  [`CreateSessionHandler`](group-18-conference-application.md#createsessionhandler) allocates the next id
  inside the reserved manual range (`SessionInvariants.ManualIdRangeStart` to `ManualIdRangeEnd`) through
  `ManualIdAllocator.NextAsync` and fails with `Session.ManualIdRangeExhausted` past its end
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/Create/CreateSessionHandler.cs`),
  retrying on a unique-constraint collision through
  [`ManualIdAllocator`](group-18-conference-application.md#manualidallocator)`.RetryOnCollisionAsync`, up
  to `ManualIdAllocator.MaxAttempts` (3) attempts in all
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Common/ManualIdAllocator.cs`). The page reads
  `created.Id` back off the response before navigating.
  `[Rubric §8, Data Architecture]`: identifier assignment is an explicit, documented policy per aggregate
  rather than an implicit database default or a client guess, which is what lets Sessionize-imported and
  organizer-created sessions share one key space without colliding.
- **Walkthrough**
  - `ToNew(EventIdentifierType eventId)`: `Id = default`, `Title` from the base's
    `SessionTitle`, `Description`, the owning `EventId` from the parameter,
    the optional `RoomId`, `StartsAt` and `EndsAt` each through the base's `Combine`, and `IsServiceSession`.
  - The `Status`, `AccessibilityInfo`, and `ResourceLinks` properties the base declares are not written
    here: they are edit-time fields, so a newly created session carries none of them.
- **Why it's built this way**: sessions live in a key space shared with Sessionize, so the id is chosen
  where the existing ids are visible (the handler's range query) rather than guessed by the client; and a
  timestamp is only sent when both its halves are set, which the page has already guaranteed: an
  organizer who picks a date but no time is refused before `ToNew` runs, through
  [`SessionFormModel`](#sessionformmodel)`.ScheduleErrorKey` (doc comment), so no midnight
  is ever invented.
- **Where it's used**: the `_model` field of [`SessionCreate`](#sessioncreate), consumed by its
  `CreateSessionAsync`. Its tests are
  `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/SessionCreateModelTests.cs`.

### SessionEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionEditModel.cs` · Level 4 · sealed class (form model)

- **What it is**: the edit-side concrete of [`SessionFormModel`](#sessionformmodel), used by
  [`SessionDetail`](#sessiondetail)'s inline editor. `LoadFrom` opens the editor and `ToUpdated` closes
  it, instead of a run of per-field assignments in the page each way (class doc).
- **Depends on**: [`SessionFormModel`](#sessionformmodel) and
  [`SessionDTO`](group-17-conference-domain.md#sessiondto).
- **Concept introduced**: none new. The shadow-editing-through-a-model idea is
  [`EventEditModel`](#eventeditmodel)'s, and the split-timestamp handling is
  [`SessionFormModel`](#sessionformmodel)'s. What is worth naming is the symmetry: `LoadFrom` **splits**
  each timestamp with `?.Date` and `?.TimeOfDay` and `ToUpdated` **rejoins** it with
  `Combine`, so an untouched session round-trips to the same value. `ToUpdated` builds its
  result as `session with { ... }`, so every field the form does not edit is carried over from
  the loaded record rather than re-listed.
  `[Rubric §8, Data Architecture]`: because of that `with` expression the loaded `RowVersion`, the
  optimistic-concurrency token of ADR-035, is re-sent unchanged, along with the identity and owning event.
- **Walkthrough**
  - `LoadFrom(SessionDTO session)`: null guard, then eleven copies, including the four
    schedule halves and the `RoomId`.
  - `ToUpdated(SessionDTO session)`: null guard, then `session with` overriding nine
    members off the model: `Title`, `Description`, `RoomId`, the two rejoined timestamps,
    `Status`, `IsServiceSession`, `AccessibilityInfo`, and `ResourceLinks`. The doc comment
    names what round-trips instead of resetting: the identity, concurrency token, owning event, and the
    fields this form does not show (informed, confirmed, plenum, live and recording links). A timestamp
    is sent only when both its halves are set; a timestamp whose **both** halves are blank
    sends `null`, which clears the stored value rather than preserving it, while one with a single half
    never reaches this method, because the page refuses it first through
    [`SessionFormModel`](#sessionformmodel)`.ScheduleErrorKey` (doc comment).
  - The class doc records the deliberate omission: the owning event is displayed but never
    edited, because moving a session between events is a create plus a delete.
- **Why it's built this way**: the session form has nine editable values and two of them (the start and
  the end) are composites, so a hand-written transcription in the page is a likely place for a dropped field.
  One method each way makes the round trip verifiable by reading two adjacent blocks, and copying from
  the loaded record with `with` means a DTO field the form never shows cannot be reset by omission.
- **Where it's used**: the `_model` field of [`SessionDetail`](#sessiondetail), driven by its
  `LoadEditModel` (`LoadFrom`) and `ApplyEdit` (`ToUpdated`) overrides, which
  [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype)
  calls when an edit opens and when it is saved. Its test,
  `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/SessionEditModelTests.cs`,
  asserts that the fields the form does not show survive the round trip.

### SessionLookups

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionLookups.cs` · Level 5 · sealed class (page collaborator)

- **What it is**: the display-enrichment layer behind [`SessionDetail`](#sessiondetail). It holds the
  three global lookup dictionaries (events, speakers, category items) plus the room list of the loaded
  session's event, and exposes the naming and "not yet assigned" queries the page renders from.
- **Depends on**: four service clients taken as primary-constructor parameters,
  [`IEventLookupService`](#ieventlookupservice), [`ISpeakerLookupService`](#ispeakerlookupservice),
  [`ICategoryItemLookupService`](#icategoryitemlookupservice), and
  [`IRoomUIService`](#iroomuiservice); the [`EventInfo`](#eventinfo), [`SpeakerInfo`](#speakerinfo), and
  [`CategoryItemInfo`](#categoryiteminfo) lookup records;
  [`RoomDTO`](group-17-conference-domain.md#roomdto); and
  [`Result`](group-01-result-error-handling.md#result). Externals:
  `System.Globalization.CultureInfo`.
- **Concept introduced, the page-owned collaborator with an input-keyed cache.** Two ideas make this
  class worth reading:
  1. **Not a registered service, deliberately.** The `<remarks>` says it caches per **page
     instance**, because the underlying lookup services already do their own scope-wide caching; holding
     it here keeps the page's own state down to the session being edited. So it is constructed in the
     page's `OnInitialized` rather than injected.
     `[Rubric §19, State Management & Data Flow]` assesses where view state lives and how long it lives:
     this puts derived display state at exactly the lifetime that needs it.
  2. **The room cache is keyed by the event it was fetched for.** The three global dictionaries are
     each fetched until one fetch succeeds, behind a null check, but rooms are per event, so `_roomNames`
     is paired with `_roomsForEventId` and refetched whenever the loaded session belongs to a
     different event. The in-code comment records what the key prevents:
     navigating to a session in another event would otherwise render the previous event's room names and
     offer its rooms in the edit picker. The other event's rooms are dropped before the fetch, so they are
     gone while it runs and when it fails, and the picker never offers a room BR-130 refuses.
  A third, quieter rule runs through the naming methods: **a name falls back to the identifier when its
  lookup is unloaded or has no entry for it**, so a failed lookup load degrades to raw ids
  instead of an empty cell (`<remarks>`). One method distinguishes the two cases:
  `SpeakerName` takes a localized `deletedSpeakerLabel`, because a session keeps its link
  to a speaker deleted later (BR-70) while the lookup serves live speakers only, so an id missing from
  a **loaded** lookup is a deleted speaker and shows the label rather than a raw GUID (OBS-1). Only an unloaded lookup still yields the identifier. `[Rubric §29, Resilience & Business Continuity]` assesses graceful
  degradation: a non-critical enrichment failure costs readability, not the page.
- **Walkthrough**
  - State: three nullable `IReadOnlyDictionary` fields, the room-name dictionary,
    and the event key.
  - `EditableRooms` is the room list the edit picker binds, initialized to an empty array so the
    picker renders no options rather than needing a null check per render. `HasMultipleEvents`
    is true only when more than one event exists, which is when naming a session's event earns a row in
    the detail table.
  - `LoadGlobalAsync(CancellationToken)` fetches each dictionary that is not loaded yet, one after the other,
    and stops at the **first** failure, returned unchanged, so the page reports the real error rather than a generic
    one.
  - `LoadRoomsAsync(EventIdentifierType, CancellationToken)` short-circuits when the
    cached list is already for that event. Otherwise it clears `_roomNames`, `EditableRooms` and
    `_roomsForEventId`, fetches up to 500 rooms filtered by `EventId equals <id>`, and assigns the three
    together on success; a failure is returned and leaves them empty.
  - Naming: `EventName`, `SpeakerName(id, deletedSpeakerLabel)`, `CategoryItemName`, and `RoomName`. `Describe` is the shared qualifier that renders a
    category item as `"Category: Item"` when the category has a title and just the item name otherwise.
  - Picker sources: `SpeakersExcept` and `CategoryItemsExcept` subtract
    the already-assigned ids through a `HashSet` so the add pickers never offer a duplicate, and return
    an empty sequence while the lookup is unloaded.
- **Why it's built this way**: without this class the code-behind of [`SessionDetail`](#sessiondetail) would
  carry four dictionaries, a cache key, five naming methods, and two set-difference queries on top of its
  two join editors. Extracting the enrichment leaves the page with orchestration only. The class is
  shaped entirely by Conference's own lookup services, so it lives in ADC and not in `MMCA.Common`.
- **Where it's used**: [`SessionDetail`](#sessiondetail) only: constructed in its code-behind and read
  throughout its template. `SessionDetailRoomCacheTests` and `SessionDetailDeletedSpeakerTests` cover the
  room cache key and the deleted-speaker label through the page.

### SessionCreate

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionCreate.razor.cs` · Level 10 · class (Blazor code-behind)

- **What it is**: the organizer form that creates a session. It collects the shared
  [`SessionCreateModel`](#sessioncreatemodel) fields plus the owning event, posts the new record, and
  redirects to that session's detail page. It shows one thing the simpler create forms do not have: a
  **dependent lookup**, because rooms belong to the chosen event.
- **Depends on**: [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) (`@inherits` in
  `SessionCreate.razor`), which supplies the injected `Toast`, the bound `Form`, `IsSaving`, `IsDirty`,
  `SaveResult`, `MarkDirty`, the `SubmitAsync` pipeline and, through its
  [`CancellablePageBase`](group-15-common-ui-framework.md#cancellablepagebase) parent, `PageToken` and the
  `Dispose(bool)` the page overrides;
  [`ISessionUIService`](#isessionuiservice),
  [`IEventLookupService`](#ieventlookupservice) returning [`EventInfo`](#eventinfo),
  `TimeProvider` as the clock for the default-event choice,
  [`IRoomUIService`](#iroomuiservice) for the room dropdown,
  [`EventInfoDefaults`](#eventinfodefaults) for that default,
  [`SessionCreateModel`](#sessioncreatemodel) and its base
  [`SessionFormModel`](#sessionformmodel)'s `ScheduleErrorKey` for the schedule refusal,
  [`RoomDTO`](group-17-conference-domain.md#roomdto),
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) plus
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator), [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions),
  [`ConferenceRoutePaths`](#conferenceroutepaths), and the
  [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard) (`_roomsLoad`). The
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages) validation toast and the
  [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions)`.NotifyOnFailure` call that
  reports a failed [`Result`](group-01-result-error-handling.md#result) live in the base, not in this file. It uses the `Event`, `Room`, and `Session` identifier
  aliases. Externals: Blazor (`[Inject]`, `NavigationManager`), MudBlazor (`BreadcrumbItem`, `MudAlert`),
  `System.Globalization.CultureInfo`, and the `IStringLocalizer<SessionCreate>` injected by the template.
- **Concept introduced, the dependent lookup.** The create-form shape itself is
  [`EventCreate`](#eventcreate)'s; what is new here is that one field's options depend on another field's
  value. `LoadRoomsAsync` fetches rooms filtered by the selected event, and
  `OnEventChangedAsync` drops the previous event's rooms, clears the previous choice and
  reloads whenever the event changes. The doc comment records why this is not cosmetic: BR-130 rejects a
  room from another event server-side, so the dropdown must only ever offer rooms of the chosen event.
  `[Rubric §24, Forms, Validation & UX Safety]`: the client rules out the refusals it can know about (a room
  double-booking is still the server's to refuse), and that covers the owning event and the schedule too:
  `PreCheckSchedule` refuses a missing event first (O-115, which also covers the case where
  the picker is hidden), then asks [`SessionFormModel`](#sessionformmodel)`.ScheduleErrorKey` for a
  half-entered start or end or an end not after the start (BR-122), and the base runs it after
  the form validates and before anything is posted.
  `[Rubric §19, State Management & Data Flow]`: `_rooms` is derived state, refetched when its input
  changes, and `_model.RoomId` is nulled first, with an in-code note that keeping it would have the server
  reject the save. The fetch is also
  **last-writer-wins**: `LoadRoomsAsync` calls `_roomsLoad.Begin()` for a token and a
  generation, before the unset-event branch so clearing the event cancels a fetch in flight, and drops a
  superseded answer after the await (`IsCurrent`), so a slow earlier event's rooms can
  never overwrite those of the event now selected (in-code comment).
  A second idea belongs to the model rather than the page: [`SessionCreateModel`](#sessioncreatemodel)
  posts `Id = default` and leaves the allocation in the reserved manual-id range to the server.
- **Walkthrough**
  - `OnInitializedAsync` builds the breadcrumb trail, wires the validation
    delegate, loads the event lookup through the base's `PageToken` (a failure toasts
    `Snackbar.LoadLookupsFailed` and stops there, with no room fetch), **defaults to the current or next event**
    through [`EventInfoDefaults`](#eventinfodefaults)`.SelectCurrentOrNextId(_eventLookup,
    TimeProvider.GetUtcNow().UtcDateTime)` when it returns an id (the in-code comment says
    every organizer create page does this, so the common case is one click even with two editions
    loaded, as in [`RoomCreate`](#roomcreate)), then calls `LoadRoomsAsync`. Reading "now"
    from the injected `TimeProvider` lets a test pin the clock.
  - `LoadRoomsAsync`: returns at once when the page is disposed, begins
    the room-load generation, then with no event chosen clears `_rooms` and returns; otherwise it fetches
    up to 500 rooms filtered by `EventId equals <selected>` with the guard's token. A stale generation
    returns silently. On failure it toasts and leaves `_rooms` as it is. That never shows another event's
    rooms, because `OnEventChangedAsync` sets `_rooms` to null before the reload when the event differs:
    nothing is offered while the read runs or when it fails, and only a failed re-read of the same event
    keeps its rooms.
  - `CreateSessionAsync` clears `_scheduleError` and
    returns the base's `SubmitAsync` with three arguments: the save delegate, which posts
    `_model.ToNew(_eventId)` with the token the base passes in; the success step, which toasts
    `Snackbar.Created` and navigates to `ConferenceRoutePaths.SessionDetails(created.Id)`;
    and a [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions) carrying the page
    localizer and `PreCheck = PreCheckSchedule`. The base does the rest: it ignores a submit
    while the form is unbound or a save is in flight, validates the form and toasts
    `ErrorMessages.ValidationError` on failure, runs the pre-check and toasts its message as a warning,
    sets `IsSaving`, saves with `PageToken`, clears the dirty flag before the success step, keeps a failed
    result in `SaveResult` and reports it through `NotifyOnFailure`, treats `OperationCanceledException`
    as a stopped submit, and always clears `IsSaving`.
    `PreCheckSchedule` returns the localized `Validation.EventRequired` text for a missing event without
    touching `_scheduleError`; for a schedule refusal it stores the localized text of the key
    `ScheduleErrorKey` returned in `_scheduleError` and returns it, so that refusal is
    both toasted and rendered as an inline `MudAlert` until the next attempt.
    A failed save renders inline too, through `<ErrorSummary Result="SaveResult">`, which survives the
    snackbar timing out while the organizer is still reading the form (in-code comment).
  - `Dispose(bool)` overrides the base: it disposes `_roomsLoad` once, then
    calls `base.Dispose(disposing)`, which cancels the page token (doc comment).
  - The template shows the event picker only when it is worth showing,
    `ShowEventPicker="@(_eventLookup is not null && _eventLookup.Count > 1)"`, and passes `_rooms` plus
    `RoomPickerBeforeSchedule="true"` so the dependent field is chosen before the schedule.
- **Why it's built this way**: one create-form shape (validate, post, redirect to detail) is reused across
  the Conference create pages, and it lives once in
  [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) so behavior stays uniform; the page
  keeps its model, its two lookups, its save call, its success step and its one domain pre-check. The split
  date/time editing exists because MudBlazor has no single date-time picker, so
  [`SessionFormModel`](#sessionformmodel) composes two controls, refuses a half-entered pair, recombines
  them defensively, and checks their order; and the event-scoped room reload
  keeps the picker on the chosen event's rooms, the only ones BR-130 accepts, or on none.
- **Where it's used**: the `/sessions/create` route, gated by
  `[HasPagePermission(ConferencePermissions.SessionsManage)]`, reached
  from [`SessionList`](#sessionlist)'s create button; on success it hands off to [`SessionDetail`](#sessiondetail). Its UI tests are
  `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/SessionCreateTests.cs`.

### SessionDetail

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionDetail.razor.cs` · Level 7 · class (Blazor code-behind)

- **What it is**: the organizer's full **session editor**: load one session by route id, inline-edit it,
  delete it, and manage its two join collections (speakers and category items), with event, room,
  speaker, and category names resolved through [`SessionLookups`](#sessionlookups), plus the session's
  materials panel and, for a viewer allowed to see it, its recorded change history.
- **Depends on**: [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype)
  over [`SessionDTO`](group-17-conference-domain.md#sessiondto) (`@inherits` in `SessionDetail.razor`),
  which supplies the route `Id`, `Record`, `Form`, `DeleteDialog`, `Toast`, `NavigationManager`,
  `LoadAsync`, `StartEditingAsync`, `SaveChangesAsync`, `DeleteRecordAsync`, `NavigateToList` and
  `IsSaving`, and through its own base
  [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) `LoadState`, `LoadGuard`,
  `PageToken`, `IsEditing`, `IsDirty`, `MarkDirty` and `EndEdit`; seven service clients,
  [`ISessionUIService`](#isessionuiservice), [`IEventLookupService`](#ieventlookupservice),
  [`ISpeakerLookupService`](#ispeakerlookupservice),
  [`ICategoryItemLookupService`](#icategoryitemlookupservice),
  [`ISessionSpeakerUIService`](#isessionspeakeruiservice),
  [`ISessionCategoryItemUIService`](#isessioncategoryitemuiservice), and
  [`IRoomUIService`](#iroomuiservice), plus an `IServiceProvider` from which it resolves
  [`IAuditHistoryUIService`](group-15-common-ui-framework.md#iaudithistoryuiservice) only on demand;
  [`AuditHistoryEntryDTO`](group-08-auth.md#audithistoryentrydto),
  [`AuditHistoryOrder`](group-08-auth.md#audithistoryorder) and the
  [`AuditHistoryPanel`](group-15-common-ui-framework.md#audithistorypanel) component; the
  [`SessionAssetsPanel`](#sessionassetspanel) component;
  [`SessionLookups`](#sessionlookups), [`SessionEditModel`](#sessioneditmodel) and
  [`SessionFormModel`](#sessionformmodel)'s `ScheduleErrorKey` for the schedule refusal;
  [`SessionStatusDisplay`](#sessionstatusdisplay) for the localized status label; the
  [`SpeakerInfo`](#speakerinfo) / [`CategoryItemInfo`](#categoryiteminfo) lookup records;
  [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) plus
  [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator);
  [`Result`](group-01-result-error-handling.md#result),
  [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions) (`NotifyOnFailure`,
  `ActionErrorMessage`), [`ConferenceRoutePaths`](#conferenceroutepaths), and the
  `DetailLoadStateContent` and `DeleteConfirmation` components. Uses the
  `Speaker`/`Session`/`SessionSpeaker`/`SessionCategoryItem`/`CategoryItem` identifier aliases.
- **Concept introduced, the join-collection editor on top of a scripted base.** The load, edit, save and
  delete script belongs to
  [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype),
  and the model-based shadow editing is [`EventEditModel`](#eventeditmodel)'s. Two things are worth
  studying here:
  1. **Further reads under the base's load generation.** The page overrides `OnRecordLoadedAsync`, which
     the base calls after a current load adopted the session. It hydrates the global lookups, then the
     rooms of the session's event, with the load's own token, and checks
     `LoadGuard.IsCurrent(generation)` after each await, so a lookup answer that belongs to a session the
     reader already left raises no toast and starts no further read. The generation comes from the
     shared [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard). A failed current load
     sets `Record` to `null` in the base, because the edit, delete and join actions are bound to `Record`
     and must not act on the previous session under the new id. A not-found or failed load raises no
     toast: the template renders `DetailLoadStateContent` for every state but `Loaded`, with
     `OnRetry="LoadAsync"` for a failure, so a missing record and an unreachable one never share the same
     body.
     `[Rubric §19, State Management & Data Flow]` assesses whether concurrent updates to view state are
     ordered: this is an explicit last-writer-wins protocol rather than an implicit one.
  2. **Join management as an add/remove/available triple, factored once.** The same three-method pattern
     applies twice, to speakers and to category items, and both funnel through `MutateChildAsync`, which
     takes the operation, its own failure and success resource keys, and an optional picker-clearing
     callback. Each successful mutation ends with a full `LoadAsync` rather than a local patch. Its
     failure toast is one call, `result.ActionErrorMessage(L, L[failureKey].Value)`, the shared
     [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions) helper: an
     `ErrorType.Unexpected` fault (a 500, transport failure, or timeout) shows that operation's fixed
     failure message rather than raw diagnostic text, while any refusal the API stated (O-46, for
     example "already associated") shows the API's own localized message, falling back to the fixed
     key when that composes to nothing (ADR-027 Decision 9 carve-out).
  `[Rubric §8, Data Architecture]`: the update DTO re-sends the loaded `RowVersion` through
  [`SessionEditModel`](#sessioneditmodel)`.ToUpdated`, the client half of the optimistic-concurrency
  token (ADR-035). When an update committed but the read back failed, the base marks the page stale
  through [`CommittedWriteReload`](group-15-common-ui-framework.md#committedwritereload), and the next
  edit re-reads the session before opening the form, so the next save does not post the old `RowVersion`.
  `[Rubric §24, Forms, Validation & UX Safety]`: the save refuses a half-entered start or end and an end
  that is not after the start (BR-122) on the client, through the shared
  [`SessionFormModel`](#sessionformmodel)`.ScheduleErrorKey`, before it posts.
  `[Rubric §18, UI Architecture & Component Design]`: the page's size comes from breadth (two
  join collections, four lookups, seven clients, two panels), not from bespoke mechanics: the
  load/edit/save/delete script lives in the framework base, enrichment in
  [`SessionLookups`](#sessionlookups), form shape in [`SessionEditModel`](#sessioneditmodel), and the
  history list in the shared
  [`AuditHistoryPanel`](group-15-common-ui-framework.md#audithistorypanel).
- **Walkthrough**
  - `OnInitialized` builds the breadcrumbs, constructs [`SessionLookups`](#sessionlookups) from
    the four injected lookup clients, and wires the validation delegate.
  - What the page tells the base: `Service` (the session client), `Localizer`, `ListPath`
    (`ConferenceRoutePaths.Sessions`), `NameOf` (the title, shown in the delete confirmation),
    `LoadEditModel` (`_model.LoadFrom` plus clearing `_scheduleError`), `ApplyEdit`
    (`_model.ToUpdated`), `CheckEdit` and `OnRecordLoadedAsync`.
  - Load: the base's `OnParametersSetAsync` loads only when `Id` differs from the id it last started a
    load for. `LoadAsync` calls `GetByIdAsync` with `includeChildren: true` (the base's `IncludeChildren`
    default, which this page keeps), so the join collections arrive with the record.
    `OnRecordLoadedAsync` stops at a failed global lookup, which it reports through `NotifyOnFailure`, so
    the rooms are then not fetched; a room failure is reported the same way, and the edit picker then
    offers no room rather than those of the previous session's event.
  - Route change during an edit: `DetailPageBase` watches the id parameter, closes the open editor and
    cancels the calls made with `PageToken`, so the next session opens read-only
    (`SessionDetailStaleLoadTests`).
  - Edit: the base's `StartEditingAsync` re-reads the session first when the page is stale, then calls
    `LoadEditModel` and opens the editor.
  - Save: the button calls `SaveSessionAsync`, which clears `_scheduleError` and hands over to the base's
    `SaveChangesAsync`. That validates the form, then runs `CheckEdit`: when `_model.ScheduleErrorKey()`
    returns a key (a half-entered start or end, or an end not after the start) the page stores that key's
    localized text in `_scheduleError`, the base toasts it as a warning and stops without posting, and the
    template renders it as an inline `MudAlert`. Otherwise the base posts `ApplyEdit(record)`; a failed
    update is toasted and leaves the editor open. After a committed update the base reads the session back:
    on success it shows the refreshed record and toasts `Snackbar.Updated`; when the read back fails it
    keeps the old record, marks the page stale and shows the `Snackbar.SavedRefreshFailed` warning; when
    the session is gone by then, the page goes to the not-found state. In all three cases the edit ends,
    because the update is already committed.
  - Delete: the base's `DeleteRecordAsync` confirms through `DeleteDialog`, deletes, toasts, and
    navigates to `ListPath`. Its button is disabled while a write runs.
  - Joins: `GetAvailableSpeakers` / `GetAvailableCategoryItems` delegate the set
    difference to [`SessionLookups`](#sessionlookups) so a picker never offers an already-assigned entry;
    `AddSessionSpeakerAsync` and `AddSessionCategoryItemAsync` each
    capture their ids into locals **before** building the delegate, with an in-code note on the first that
    nullable flow analysis does not reach inside a lambda; both are non-async methods that return the
    `MutateChildAsync` task directly and `Task.CompletedTask` on the guard path; the two
    remove methods are expression-bodied calls to the same `MutateChildAsync`.
  - Materials: the template hosts [`SessionAssetsPanel`](#sessionassetspanel) for the session. The page
    is gated on `ConferencePermissions.SessionsManage`, which does not imply managing materials, so
    `CanManage` is a separate check of the `ConferencePermissions.SessionAssetsManage` claim, and the API
    re-checks the right on every write (in-template comment).
  - History: `FetchHistoryPageAsync` (ADR-075) returns one page of the session's recorded
    changes, newest first (`AuditHistoryOrder.NewestFirst`), by calling
    `IAuditHistoryUIService.GetPageAsync` with the Conference
    audit-history route `Admin/Conference/AuditHistory` (`AuditHistoryRoutePrefix`), the entity
    name `"Session"`, and the route `Id` as an invariant string. The service is resolved from the
    injected `IServiceProvider` inside the fetch rather than injected directly, so a host or test that
    never shows the panel needs no audit-history client registered (in-code comment). The template
    hands this method to `AuditHistoryPanel` as `FetchPage`, passes a `PropertyLabel` that shows the
    page's `History.<name>` text for a recorded field or the field's own name when there is none, and
    renders the panel only when the viewer's token carries the
    [`AdministrationPermissions`](group-08-auth.md#administrationpermissions)`.ViewAuditTrail` permission
    claim, checked on the claim and never on a role name.
- **Why it's built this way**: a session joins speakers, category items, a room, an event and a time
  slot, so the organizer edits all of it from one console. Reloading after each
  join mutation keeps the page a single source of truth instead of hand-patching local collections, and
  the load generation is what makes that reload safe when the reader is navigating quickly between
  sessions. The history panel is gated on a permission rather than a role, and its client is resolved
  lazily, so it is not a mandatory dependency of the page.
- **Where it's used**: the `/sessions/{Id:int}` route, gated by
  `[HasPagePermission(ConferencePermissions.SessionsManage)]`, reached from
  [`SessionList`](#sessionlist), from [`SessionCreate`](#sessioncreate)'s success redirect, and from links
  in [`SpeakerDetail`](#speakerdetail), [`OrganizerSessionFeedback`](#organizersessionfeedback) and the
  selection dashboard's [`SessionSelectionAiScores`](#sessionselectionaiscores) and
  [`SessionSelectionSpeakerOverlap`](#sessionselectionspeakeroverlap) sections. Its "view feedback"
  button, shown to the Organizer role only, opens
  [`OrganizerSessionFeedback`](#organizersessionfeedback) through
  `ConferenceRoutePaths.SessionFeedbackOrganizer`.
  Its UI tests live under `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/`
  (`SessionDetailStaleLoadTests`, `SessionDetailRoomCacheTests`, `SessionDetailScheduleTests`,
  `SessionDetailChipErrorTests`, `SessionDetailCategoryChipTests`, `SessionDetailDeletedSpeakerTests`,
  `History/SessionDetailHistoryPanelTests`, and `SessionDetailStatusLabelTests`, which sits in
  `SessionListStatusChipTests.cs`).
- **Caveats / not-in-source**: how the server populates the join collections, and how the audit-history
  endpoint records and pages the entries, are outside this page.

### SessionStatusDisplay

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionStatusDisplay.cs` · Level 10 · static class

- **What it is**: a small internal static helper that maps a session status string to a MudBlazor
  `Color` and to a localized label for chip rendering. `GetStatusColor` switches on [`SessionStatuses`](group-17-conference-domain.md#sessionstatuses)`.Accepted`,
  `Waitlisted`, `AcceptQueue`, `Nominated`, `DeclineQueue`, and `Declined`, defaulting to `Color.Default`
  for anything else. `GetStatusLabelKey` maps the same six statuses to `Status.*` resource
  keys and returns `null` for anything else, and `GetStatusLabel` resolves that key through
  an `IStringLocalizer<SessionList>`, returning the status as stored when no key matches.
- **Depends on**: [`SessionStatuses`](group-17-conference-domain.md#sessionstatuses) for the status
  constants, and [`SessionList`](#sessionlist) as the type argument of the localizer in
  `GetStatusLabel`, which is why the helper sits at the same level as the page.
  Externals: MudBlazor's `Color` enum, `IStringLocalizer<T>`.
- **Concept introduced, one label source for filter and chip.** The labels come from the `SessionList`
  resources so a status chip shows exactly the wording of the page's status filter (doc comments); a free-text status outside `SessionStatuses` (Sessionize imports any string) is shown
  as stored rather than hidden. `GetStatusLabel` null-guards the localizer.
- **Why it's built this way**: keeping the color switch, the label-key switch, and the label lookup in
  one `internal static class` lets the organizer list, the detail pages and the selection dashboard share
  them instead of each page keeping its own copy of the same six-case switch.
- **Where it's used**: color and label in [`SessionList`](#sessionlist) and in the selection dashboard's
  [`SessionSelectionAiScores`](#sessionselectionaiscores) and
  [`SessionSelectionSpeakerOverlap`](#sessionselectionspeakeroverlap) sections; the label alone in
  [`SessionDetail`](#sessiondetail)'s status row and in
  [`PublicSessionDetail`](#publicsessiondetail)'s preview-only status chip.

### SessionList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionList.razor.cs` · Level 10 · class (Blazor code-behind)

- **What it is**: the organizer browse page for sessions. It
  carries three filters (free-text title search, session status, and event), enriches each row with room
  and speaker names, and color-codes the session status.
- **Depends on**: extends
  [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) over
  [`SessionDTO`](group-17-conference-domain.md#sessiondto), which owns the event scope: the
  persisted `eventId` filter with its `"all"` sentinel, the default current or next event, the pre-fetch
  wait and the bounded pre-render lookup (`<remarks>`). That base is itself a
  [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto). The page
  injects [`ISessionUIService`](#isessionuiservice), [`IRoomUIService`](#iroomuiservice) and
  [`ISpeakerLookupService`](#ispeakerlookupservice), `NavigationManager` and a
  `TimeProvider` named `Clock` for the pre-render budget. Its markup is one
  [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem), held as `_shell`, which owns the grid, the
  [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem), and
  the delete dialog; the page hands the first two to the base through the `GridRef` and `MobileListRef`
  overrides. It uses [`SpeakerInfo`](#speakerinfo),
  [`PrerenderLookupBudget`](#prerenderlookupbudget),
  [`SessionStatusDisplay`](#sessionstatusdisplay) for the status-to-color mapping and the localized
  status label, [`ConferenceRoutePaths`](#conferenceroutepaths),
  [`ErrorMessages`](group-15-common-ui-framework.md#errormessages), and
  [`ListPageActions`](group-15-common-ui-framework.md#listpageactions). The default event is
  chosen in the base through
  [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector), not in this file. Uses the `Room`/`Session`/`Speaker` aliases.
- **Concept introduced, the multi-filter enriched list.** `SessionList` layers three refinements on the
  shared event scope of [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto):
  1. **Two page filters on top of the inherited event filter.** `SavePageFilters` and
     `RestorePageFilters` persist only `search` and `status`; the base persists `eventId`,
     writing `"all"` for an explicit clear so it is told apart from no saved state, which is what lets
     the computed default apply only when nothing usable was saved.
     `ApplyFilters` emits `Title contains` and `Status equals`, then calls the base's
     `ApplyEventFilter` for `EventId equals`.
  2. **Enrichment from two bulk loads instead of per-row fetches.** `OnInitializedAsync` starts the
     speaker lookup and an all-rooms `GetAllAsync` side by side with the event load, each through
     `PrerenderLookupBudget.RunAsync`, bounded only while the page is not yet interactive (the budget is 5 seconds per lookup).
     The rooms fold into one `_roomNames` dictionary, and the speakers back
     `GetSpeakerList`, which maps a row's `SessionSpeakers` to display names and skips ids
     the lookup does not know. Both loads are explicitly **non-critical**: a failed `Result` is simply
     not unwrapped, and the comment says the fallback is no speaker names and a dash for the
     room, not a broken page. The paged fetch itself passes `includeChildren: true` so each
     row arrives with its speaker joins.
  3. **Status color and label, delegated rather than local.** The mapping is
     [`SessionStatusDisplay`](#sessionstatusdisplay)`.GetStatusColor`, called from both the mobile card
     and the grid's status chip, so this page and the selection dashboard share one copy of the switch. The chip text
     goes through `StatusLabel` (X-01), which calls
     `SessionStatusDisplay.GetStatusLabel(status, L)`, so a chip shows the same localized label as the
     status filter and an unrecognized free-text status is shown as stored.
  The startup race guard lives in the base: the page calls `BeginEventsLoad()` **before the first
  await**, and the base's override of the `OnBeforeFetchAsync` hook of `DataGridListPageBase<TDto>`
  returns `WaitForEventsAsync()`, so every fetch the base runs, grid and
  phone list alike, waits for the event load before `ApplyFilters` reads the selected event, because the
  grid's first `ServerData` call can race ahead of initialization completing (comment).
  `[Rubric §18, UI Architecture & Component Design]`: the status filter surfaces the program-committee
  workflow inline instead of hiding it behind a separate screen, and the event scope is written once in
  a base shared by the event-filtered lists rather than per page.
  `[Rubric §23, Front-End Performance & Rendering]`: one all-rooms fetch plus one speaker lookup, run
  concurrently, replace what would otherwise be per-row enrichment calls.
  `[Rubric §25, Navigation & Information Architecture]`: all three filters survive navigation through the
  base classes' persistence contract, with the `"all"` sentinel and the computed default.
  `[Rubric §29, Resilience & Business Continuity]`: both enrichment loads degrade rather than fail, and
  the pre-render budget keeps an outage from stalling the first visit.
- **Walkthrough**
  - `OnInitializedAsync`: begin the event load, start the two bounded lookups, adopt the speakers and fold in the rooms when they succeed, then
    `await WaitForEventsAsync()`.
  - Default event: the base's `ResolveDefaultEventFilter` keeps an explicit "all events" or a restored id
    that still **exists** in the loaded events, otherwise falls back to
    `CurrentEventSelector.SelectCurrentOrNext` over them with the base's `TimeProvider`, so a dangling saved id never silently shows
    an empty grid and a test can pin the clock (`SessionListCurrentEventClockTests`).
  - `OnSearchChanged` and `OnStatusChanged` are non-async methods that each update one
    filter and return the page's `ReloadActiveLayoutAsync`, which passes the shell's
    mobile list to the base's `ReloadActiveLayoutAsync(MobileInfiniteScrollList<TDto>?)`. The event picker
    binds the base's `OnEventFilterChanged`, which calls the page's `ReloadForEventFilterAsync`
    override, the same reload.
  - Both layouts share one fetch, `FetchSessionsAsync`, which
    calls `GetPagedAsync` with `includeChildren: true`. `LoadServerData` hands it and
    `ApplyFilters` to the base's `LoadServerDataAsync` for the grid; `FetchMobilePage` is
    a property built by the base's `MobilePageFetcher` over the same pair,
    with no default sort, so the phone list keeps the API's own order (comment).
  - `DeleteSessionAsync` delegates the confirm, delete, toast, and reload sequence to
    `ListPageActions.DeleteWithConfirmationAsync`, passing the shell's `DeleteDialog`;
    `NavigateToCreate` and `NavigateToDetails` route to [`SessionCreate`](#sessioncreate)
    and [`SessionDetail`](#sessiondetail), and `OnMobileCardClick` opens the detail from a card.
  - The event picker renders only when `CanRenderEventPicker` holds:
    the page is interactive and there is more than one event.
  - The grid uses `PropertyColumn`s for the sortable fields (`Title`, `StartsAt`, `EndsAt`, `RoomName`, `Status`) and
    `TemplateColumn`s only
    for the speakers and row actions. The status column keeps its chip inside a
    `CellTemplate` of a `PropertyColumn` because server-side sorting keys off the property expression
    (in-template comment). `RoomName` is a sort key only: the server maps it to `Room.Name`, but list
    reads do not fill it, so the cell shows the name from `_roomNames` (in-template comment).
- **Why it's built this way**: sessions are the central editable entity of the program, so the list has
  to answer "what is in this conference, in what state, presented by whom" at a glance; defaulting to the
  active event and enriching from two bulk loads keeps that view both relevant and cheap. The shell, the
  event-scope base and the data-grid base's fetch hook leave the page with its two filters, its
  enrichment, its paged fetch and its delete.
- **Where it's used**: the `/sessions` organizer route (`[HasPagePermission(ConferencePermissions.SessionsManage)]`); rows open
  [`SessionDetail`](#sessiondetail) and the create button opens [`SessionCreate`](#sessioncreate). Its UI
  tests are `SessionListEventFilterTests`, `SessionListCurrentEventClockTests` and
  `SessionListStatusChipTests` under `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Sessions/`.
- **Caveats / not-in-source**: the page builds speaker and room names from its own lookups, because
  the paged rows carry ids only, so an unknown room shows a dash in the grid and an unknown speaker is
  left out; how the paged endpoint populates `SessionSpeakers` is a server-side concern outside this file.

### IOrganizerEventFeedbackUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Feedback` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Feedback/IOrganizerFeedbackUIService.cs` · Level 3 · interface

- **What it is**: the organizer-facing contract for **event** feedback moderation: read every answer
  for an event, and delete one. Its doc comment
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
  - `GetAllAnswersAsync(eventId, ct)`: returns
    `Task<Result<IReadOnlyList<EventQuestionAnswerDTO>>>`, a flat list rather than a paged envelope, so
    paging is the implementation's problem.
  - `DeleteAnswerAsync(eventId, answerId, ct)`: returns `Task<Result>`, with the event id
    carried alongside the answer id because the endpoint scopes the delete to its parent, the same
    parent-scoped rule the join services follow.
- **Why it's built this way**: exposing `IReadOnlyList<T>` keeps the report page simple, and the
  implementation absorbs the transport shape; see
  [OrganizerEventFeedbackService](#organizereventfeedbackservice)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Feedback/OrganizerFeedbackService.cs`)
  for the paged request it actually issues and the ceiling that comes with it.
- **Where it's used**: implemented by [OrganizerEventFeedbackService](#organizereventfeedbackservice),
  registered scoped at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs` (whose comment
  names BR-53 moderation), and injected into [OrganizerEventFeedback](#organizereventfeedback)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Feedback/OrganizerEventFeedback.razor.cs`).

### IOrganizerSessionFeedbackUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Feedback` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Feedback/IOrganizerFeedbackUIService.cs` · Level 3 · interface

- **What it is**: the **session** twin of
  [IOrganizerEventFeedbackUIService](#iorganizereventfeedbackuiservice), the same two operations keyed
  on a session instead of an event, with the same BR-53
  all-users note in its doc comment.
- **Depends on**: [SessionQuestionAnswerDTO](group-17-conference-domain.md#sessionquestionanswerdto),
  the `SessionIdentifierType` and `SessionQuestionAnswerIdentifierType` aliases, and `Result` /
  `Result<T>`.
- **Concept**: see [IOrganizerEventFeedbackUIService](#iorganizereventfeedbackuiservice) for the
  audience-scoped read contract. `[Rubric §9, API & Contract Design]`.

  | Member | Differs from the event twin |
  |--------|-----------------------------|
  | `GetAllAnswersAsync(sessionId, ct)` | scoped by `SessionIdentifierType`; returns `SessionQuestionAnswerDTO` |
  | `DeleteAnswerAsync(sessionId, answerId, ct)` | parent id is the session |

- **Where it's used**: implemented by
  [OrganizerSessionFeedbackService](#organizersessionfeedbackservice)
  (`OrganizerFeedbackService.cs`), registered scoped at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`, and
  injected into [OrganizerSessionFeedback](#organizersessionfeedback)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Feedback/OrganizerSessionFeedback.razor.cs`).

### SpeakerFormModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerFormModel.cs` · Level 3 · class (abstract)

- **What it is**: the speaker equivalent of [`ActivityFormModel`](#activityformmodel): the ten editable speaker fields with their rules, shared by the organizer create page and the detail page's inline editor.
- **Depends on**: `System.ComponentModel.DataAnnotations`, [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) for every length constant, and [`AbsoluteUrlAttribute`](group-15-common-ui-framework.md#absoluteurlattribute) plus [`OptionalEmailAttribute`](group-15-common-ui-framework.md#optionalemailattribute) from `MMCA.Common.UI.Validation`.
- **Concept introduced, the framework validation attributes alongside the BCL ones.** The shared-model pattern, with `[AbsoluteUrl]` beside the BCL rules, is the one [`ActivityFormModel`](#activityformmodel) already taught; this model adds a second framework attribute, for the email. `[OptionalEmail]` is the framework's email rule (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Validation/OptionalEmailAttribute.cs`): blank values pass, and a non-blank value, trimmed, must satisfy [`EmailInvariants`](group-02-domain-building-blocks.md#emailinvariants)`.EnsureEmailIsValid`, the same format check the server's email rule and value object run (one `@`, no whitespace, a dot in the domain), so the form and the server give the same verdict and a cleared field is not an error. `[MaxLength]` sits on every field except `Bio` and quotes a DTO constant each time, and `[AbsoluteUrl]` is the framework's own attribute applied to the three social URLs, so a relative address or any scheme other than `http` and `https` (`javascript:`, `data:`) is refused by the form with the same mechanism and the same resource-key error style as everything else. `[Rubric §24, Forms, Validation & UX Safety]` and `[Rubric §26, Front-End Security]` (assesses that user-supplied URLs are constrained before they are rendered as links).
  The `Bio` property is the instructive exception: it carries **no** rule at all. The class doc's reason is that the column is unbounded, so the cap the markup applies (`SpeakerDTO.BioMaxLength`, 4,000 characters) is a UI affordance. The aggregate does have a rule of its own, at a higher number: `SpeakerInvariants` refuses a biography over `SpeakerDTO.BioStorageMaxLength` (8,000 characters), which text typed under the markup's cap does not reach. It still lives on the model because both forms bind it. `[Rubric §4, Domain-Driven Design]`: the UI's typing limit and the aggregate's invariant are two numbers with two names, not one number with two meanings.
- **Walkthrough**
  - Resource-key constants: `FirstNameRequiredKey` and `LastNameRequiredKey`, quoted by the model rule and by the field's `RequiredError` affordance alike.
  - Required identity fields: `FirstName` and `LastName`, each required and capped.
  - Optional profile fields: `Bio` (unruled), `TagLine`, `Email` (format plus cap), `ProfilePicture`, `TwitterHandle`.
  - Social URLs: `LinkedInUrl`, `GitHubUrl`, `WebsiteUrl`, each `[AbsoluteUrl]` plus a cap.
- **Why it's built this way**: the same argument as the activity model, with one addition. A speaker record is edited from three different places in this application (the organizer create page, the organizer detail page, and the speaker's own dashboard), so having a single declaration of the rules is what keeps the first two identical; see the caveat on [`SpeakerDashboard`](#speakerdashboard) for the third.
- **Where it's used**: subclassed by [`SpeakerCreateModel`](#speakercreatemodel) and [`SpeakerEditModel`](#speakereditmodel); bound through the shared `SpeakerFormFields` component by [`SpeakerCreate`](#speakercreate) and [`SpeakerDetail`](#speakerdetail).

---

### SpeakerProfileEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerProfileEditModel.cs` · Level 3 · class (sealed)

- **What it is**: the form model behind the speaker's self-service profile editor on [`SpeakerDashboard`](#speakerdashboard) (BR-214). It carries the six fields a speaker may edit, with the same rules the organizer form applies to them, plus the three operations the page needs: load from the profile, build the update, and detect an unsaved change (class doc).
- **Depends on**: `System.ComponentModel.DataAnnotations`; [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) for every length constant and as the load and update shape; [`AbsoluteUrlAttribute`](group-15-common-ui-framework.md#absoluteurlattribute) from `MMCA.Common.UI.Validation` (applied). Its resource-key messages are resolved by the page's [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator) (doc).
- **Concept introduced, a narrower twin of the shared form model.** The rules are the ones [`SpeakerFormModel`](#speakerformmodel) already declares, and the doc says so: the caps come from `SpeakerDTO` constants and the three links carry the absolute-URL rule. The class is not a subclass of that model, because the speaker edits six fields, not ten: it has no members for the name, email or profile picture, so the dashboard editor cannot bind them. `[MaxLength(SpeakerDTO.XMaxLength, ErrorMessage = "Error.XMaxLength")]` caps `TagLine`, `TwitterHandle` and the three URLs; `[AbsoluteUrl(ErrorMessage = "Error.AbsoluteUrl")]` sits on `LinkedInUrl`, `GitHubUrl` and `WebsiteUrl`. Every `ErrorMessage` is a resource key, not prose (ADR-027): the page builds its validator with its own localizer. `Bio` carries no rule, for the reason given on [`SpeakerFormModel`](#speakerformmodel): the markup's 4,000-character cap is a UI affordance, below the 8,000-character limit the aggregate enforces. `[Rubric §24, Forms, Validation & UX Safety]` (assesses whether a form refuses bad input before submit and names the field): a malformed URL is refused on the client instead of only by the API. `[Rubric §26, Front-End Security]` (assesses that user-supplied URLs are constrained before they are rendered as links): the three social links are the public speaker page's outbound links. `[Rubric §14, Testability]` (assesses whether logic can be exercised without heavy infrastructure): the class has no component base and no injected service, and `SpeakerProfileEditModelTests` in the Conference UI test project covers it without a renderer.
- **Walkthrough**
  - Properties: `Bio`, `TagLine`, `TwitterHandle`, `LinkedInUrl`, `GitHubUrl`, `WebsiteUrl`, all nullable strings.
  - `LoadFrom(SpeakerDTO)`: null-guards, then copies the six editable values off the loaded profile.
  - `ToUpdated(SpeakerDTO)`: returns `speaker with { ... }`, overriding only the six edited values. The doc names what that preserves: every field this form does not edit, including the Top Speaker flag and the row version, round-trips. This is the same `with` shape [`SpeakerEditModel`](#speakereditmodel) uses for the organizer editor.
  - `DiffersFrom(SpeakerDTO)`: true when any of the six fields differs from the loaded profile, through the private static `Differs`, which compares ordinally after mapping null to empty, so a field cleared back to empty matches a value that was never set (doc).
- **Why it's built this way**: holding the editor's fields, the update and the dirty check in a model gives the dashboard editor the organizer form's caps and URL rule through the same DataAnnotations path, keeps the code-behind to wiring, and makes the update and dirty logic testable in isolation.
- **Where it's used**: [`SpeakerDashboard`](#speakerdashboard) holds one readonly instance, wraps it in one validation delegate through [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation)`.For`, seeds it in `StartEditingProfileAsync`, reads `DiffersFrom` for the unsaved-changes signal and posts `ToUpdated`. The markup binds it as the `MudForm` model, with each of the six fields carrying `For` and the shared `Validation` delegate (`SpeakerDashboard.razor`).
- **Caveats / not-in-source**: the rules are declared twice, here and on [`SpeakerFormModel`](#speakerformmodel); a rule added, removed or reworded on one must be mirrored by hand on the other. `SpeakerProfileEditModelTests` pins one part of the pair: `[AbsoluteUrl]` must sit on the three links in both models. The cap numbers cannot diverge, because both quote the same `SpeakerDTO` constants. The markup still applies MudBlazor `MaxLength` / `Counter` from `SpeakerDTO` constants on every field, `Bio` included (`SpeakerDashboard.razor`).

---

### SpeakerUserSearch

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerUserSearch.cs` · Level 4 · class (internal static)

- **What it is**: the candidate lookup behind the speaker-to-user link picker on [`SpeakerDetail`](#speakerdetail). Given typed text, it returns up to ten distinct users whose email, first name or last name contains it.
- **Depends on**: the generic [`IEntityService<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype) closed over [`UserListDTO`](group-24-identity-module.md#userlistdto), the standard paged `users` client rather than a bespoke Identity lookup service, and [`Result<T>`](group-01-result-error-handling.md#result).
- **Concept introduced, fanning out because the server ANDs.** The remark on `FindAsync` states the constraint plainly: the generic paged users endpoint (`GET users/paged`) combines its filter parameters with AND, so one call carrying email, first name and last name would return the empty intersection for any real search term. The method therefore issues three independent calls, each with ONE `contains` filter on `Email`, `FirstName` or `LastName`, awaits them together, and unions the answers. `[Rubric §9, API & Contract Design]` (assesses whether a client can express its intent in the contract it is given): this is a client-side workaround for a server contract with no OR, and writing it down beside the code is what keeps the next reader from "simplifying" it back into one broken call.
  The failure policy is the second idea. `ItemsOf` turns a failed `Result` into an empty list, so a lookup that fails contributes nothing and the picker offers whatever the other two returned; a cancellation returns an empty list outright. No snackbar is raised, because an error surfaced inside an autocomplete popover while a user is still typing is noise, not information. `[Rubric §29, Resilience & Business Continuity]` (assesses partial-failure behavior) and `[Rubric §24, Forms, Validation & UX Safety]`.
  Also worth noting is what this file's existence buys: the class doc says it is kept beside the page rather than inside the code-behind so the page holds only its own edit and link state. It has no component base, no injected service of its own, and takes its collaborator as a parameter, which makes it directly unit-testable without a renderer (`SpeakerUserSearchTests`). `[Rubric §14, Testability]`.
- **Walkthrough**
  - `MaxSuggestions = 10` (`internal const`, which `SpeakerUserSearchTests` reads), applied twice over: as the `pageSize` of each of the three calls and as the final `Take`, so neither one lookup nor the union can flood the popover.
  - `FindAsync`: returns empty for blank input; starts the three tasks without awaiting each in turn via the local `FindByAsync(field)` (page 1, no sort) and joins them with `Task.WhenAll`, so the three round trips overlap; concatenates, then `DistinctBy(u => u.Id)` because a person matching on two fields must appear once.
  - `ItemsOf` is a `static` local function, which is the pattern the analyzer baseline pushes toward: no closure over the enclosing method's state.
- **Why it's built this way**: linking a speaker record to a login is a rare organizer action against a large user set, so the search has to be forgiving about which field the organizer remembers while staying one interaction, not three.
- **Where it's used**: in production code, called only by [`SpeakerDetail`](#speakerdetail)'s `SearchUsersAsync`, which is bound to the `MudAutocomplete`'s `SearchFunc` (`SpeakerDetail.razor`).

---

### OrganizerEventFeedbackService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Feedback` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Feedback/OrganizerFeedbackService.cs` · Level 5 · class (sealed)

- **What it is**: an authenticated HTTP service that reads and deletes **event** feedback answers on
  behalf of an organizer, who sees all answers. It implements
  [IOrganizerEventFeedbackUIService](#iorganizereventfeedbackuiservice).
- **Depends on**: [AuthenticatedServiceBase](group-15-common-ui-framework.md#authenticatedservicebase)
  (its base, supplying the two `SendRequestAsync` dispatch overloads in
  `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs`, one for a
  response with a body and one for a response without, which wrap the authenticated client, the shared static Polly
  `RetryPolicy`, [HttpResultExecutor](group-15-common-ui-framework.md#httpresultexecutor) and
  [ProblemDetailsResultReader](group-08-auth.md#problemdetailsresultreader)),
  [ITokenStorageService](group-15-common-ui-framework.md#itokenstorageservice) (the bearer-token
  source), [PagedReadAll](group-15-common-ui-framework.md#pagedreadall) (the read-every-page loop, `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/PagedReadAll.cs`),
  [PagedCollectionResult<T>](group-01-result-error-handling.md#pagedcollectionresultt) (the paged
  envelope) and [EventQuestionAnswerDTO](group-17-conference-domain.md#eventquestionanswerdto). BCL
  `IHttpClientFactory`, `System.Globalization`.
- **Concept introduced, the authenticated organizer read-service over a token-carrying HttpClient.**
  `[Rubric §18, UI Architecture]` and `[Rubric §11, Security]` assess how UI calls attach auth and
  handle failures. The class derives from
  [AuthenticatedServiceBase](group-15-common-ui-framework.md#authenticatedservicebase) through a primary
  constructor that forwards `IHttpClientFactory` and
  [ITokenStorageService](group-15-common-ui-framework.md#itokenstorageservice) to the base; every request goes through the base's `SendRequestAsync`, which creates the bearer-carrying client itself,
  so the JWT is attached centrally rather than per call and the
  service hands over only a lambda that issues the HTTP verb. The doc comment records the authorization intent: organizers see all answers
  because the server-side specification is null for organizer users, so this client simply requests the
  full answer set and does no filtering of its own. Note the direction of trust: the client is not the
  thing granting the wide view, the server is. The `filters[...]` query grammar it uses is the
  same dynamic-filter contract the Conference REST controllers expose
  ([ADR-034](https://ivanball.github.io/docs/adr/034-generic-entity-query-layer.html)), so the client
  needs no bespoke endpoint for a one-off filter.
- **Walkthrough**
  - `Endpoint`: the `private const string "eventquestionanswers"`
    resource root.
  - `GetAllAnswersAsync(eventId, ct)`: hands a per-page delegate to
    [PagedReadAll](group-15-common-ui-framework.md#pagedreadall)`.ReadAllAsync`, which calls it
    for pages 1, 2, ... until a page comes back empty or the accumulated count reaches the server's
    reported total. If 40 pages pass with the total still unreached, the read fails with the code
    `PagedReadAll.Truncated` instead of returning a partial list. The in-code comment names the reason: a single request would stop silently at the API's page-size clamp and the
    organizer report would aggregate a truncated answer set. Each page calls
    `SendRequestAsync<PagedCollectionResult<EventQuestionAnswerDTO>>` with a lambda that receives
    the client, builds
    `{Endpoint}/paged?filters[EventId].operator=equals&filters[EventId].value={eventId}&pageNumber={pageNumber}&pageSize={PagedReadAll.PageSize}&sortColumn=Id&sortDirection=asc&includeChildren=false`
    with `string.Create(CultureInfo.InvariantCulture, ...)` (culture-invariant so the id
    renders stably; `PageSize` is 500, and the stable `Id` ascending sort keeps
    consecutive pages from skipping or repeating a row), and returns only the GET task. The base
    runs that lambda under `RetryPolicy.ExecuteAsync` inside `HttpResultExecutor.ExecuteAsync` and reads
    the response through `ProblemDetailsResultReader.ReadAsync<T>`. The accumulated list is then `Map`ped to
    `IReadOnlyList<EventQuestionAnswerDTO>`; the first failed page short-circuits the loop and its
    failure comes back unchanged. The nesting order is the point: the reader
    turns any *response* into a [Result](group-01-result-error-handling.md#result), the executor turns the
    *absence* of a response into one, the retry policy sits inside both, and the paging loop sits outside
    all three.
  - `DeleteAnswerAsync(eventId, answerId, ct)`: builds `{Endpoint}/{answerId}?eventId={eventId}`
    (the event id is a required query argument, mirroring the parent-scoped delete shape of
    [IRoomUIService](#iroomuiservice)), and issues the DELETE through the base's body-less
    `SendRequestAsync`, which reads the valueless response through
    `ProblemDetailsResultReader.ReadAsync`. It returns a bare
    `Result`: success is "the server accepted the delete", and a domain refusal comes back as a typed
    failure, not an exception. The method is a plain `Task<Result>` passthrough, not `async`: it returns the base's task directly because it has nothing to do after the call.
- **Why it's built this way**: inheriting the authenticated base means token attachment, the Polly
  retry and the Result conversion live in one shared dispatch method, and the service owns only the URL
  shapes, the HTTP verb and the organizer-sees-all read. Delegating the page loop to the shared
  [PagedReadAll](group-15-common-ui-framework.md#pagedreadall) keeps the organizer feedback page
  simple (it still receives one complete list) without inheriting the silent truncation a single
  oversized request would suffer: per its remarks, the API clamps any requested page size to its own
  maximum.
- **Where it's used**: registered explicitly as
  [IOrganizerEventFeedbackUIService](#iorganizereventfeedbackuiservice) under a comment naming BR-53
  moderation
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`) and injected
  into
  [OrganizerEventFeedback](#organizereventfeedback)
  (`Pages/Feedback/OrganizerEventFeedback.razor.cs`). Its structural twin
  [OrganizerSessionFeedbackService](#organizersessionfeedbackservice) shares the same file and differs only in resource root, filter key and delete scope.
  It is covered by `OrganizerEventFeedbackServiceTests` in the Conference UI test project.
- **Caveats / not-in-source**: the read is bounded by `PagedReadAll`'s runaway guard of 40 pages of
  500 rows, 20,000 answers. An event with more answers than that does not get a truncated report: the
  read fails, and the page shows its load error. The server-side maximum page size is a setting
  (`ApplicationSettings.MaxPageSize`, 500 by default, per the remarks on `PagedReadAll`), so whether a
  deployment lowers it is not determinable from this file.

### OrganizerSessionFeedbackService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Feedback` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Feedback/OrganizerFeedbackService.cs` · Level 5 · class (sealed)

- **What it is**: the organizer-side read-and-moderate service for **session** feedback. It fetches every
  answer captured against one session and deletes an individual answer. It is the structural twin of
  [`OrganizerEventFeedbackService`](#organizereventfeedbackservice) in the same file, keyed on `SessionId`
  and the `sessionquestionanswers` resource, and it implements
  [`IOrganizerSessionFeedbackUIService`](#iorganizersessionfeedbackuiservice).
- **Depends on**: [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase)
  as its base, for its two `SendRequestAsync` dispatch overloads
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs`),
  which create the authenticated client and apply the shared static Polly `RetryPolicy`;
  [`PagedReadAll`](group-15-common-ui-framework.md#pagedreadall) for the read-every-page loop;
  [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor) and
  [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader), reached through that
  base method, for the two halves of the Result conversion;
  [`PagedCollectionResult<T>`](group-01-result-error-handling.md#pagedcollectionresultt) as the paged
  envelope; [`SessionQuestionAnswerDTO`](group-17-conference-domain.md#sessionquestionanswerdto) as the
  row shape; [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice) through the
  base; the `SessionIdentifierType` / `SessionQuestionAnswerIdentifierType` aliases; BCL
  `IHttpClientFactory` and `CultureInfo.InvariantCulture`.
- **Concept introduced, the two-half Result conversion in a hand-rolled HTTP service.** This class does
  not extend the CRUD base, yet it still needs what
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  gives its leaves: every possible outcome turned into a
  [`Result`](group-01-result-error-handling.md#result) instead of an exception. It gets that from the
  authenticated base's `SendRequestAsync`, which wraps each call. Two collaborators split the job inside it, and both
  are required for the signature to be honest.
  [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader) converts a **response**: it
  reads the API's ProblemDetails body and preserves the server's own
  [`ErrorType`](group-01-result-error-handling.md#errortype), so the server's refusal
  to delete another user's answer (BR-52/BR-53, a `Forbidden` error for a non-organizer) arrives as a
  typed failure the page can branch on.
  [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor) converts the **absence** of
  one: a refused connection, a DNS failure, a dropped socket, a client-side timeout, each mapped to a
  transport or timeout failure
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/HttpResultExecutor.cs`). Caller
  cancellation is deliberately excluded and rethrows, because a page owns
  its own cancellation (a disposed component, a superseded fetch) and must not have it reported back as
  an error to render. `[Rubric §29, Resilience, Reliability & Business Continuity]` (assesses whether error handling is a
  factored concern rather than per-call-site improvisation; here it is two reusable helpers wrapped
  around each call). `[Rubric §24, Forms/Validation/UX Safety]` (assesses whether the user is shown a
  meaningful, safe message; a failed `Result` is what lets the feedback page show its own localized
  load or delete error instead of a raw exception).
- **Sibling family**: the file holds two services with the same shape at different resource roots, which
  is why they share a file.

  | Type | What differs |
  |------|--------------|
  | `OrganizerEventFeedbackService` | `eventquestionanswers` root; filters on `EventId`; delete scoped `?eventId=` |
  | `OrganizerSessionFeedbackService` | `sessionquestionanswers` root; filters on `SessionId`; delete scoped `?sessionId=` |

- **Walkthrough**
  - `private const string Endpoint = "sessionquestionanswers"`: the
    resource root, held as a constant rather than passed to a base constructor, because there is no CRUD
    base to pass it to.
  - `GetAllAnswersAsync(sessionId, ct)` hands a per-page delegate
    to [`PagedReadAll`](group-15-common-ui-framework.md#pagedreadall)`.ReadAllAsync`, which
    keeps requesting pages until one is empty or the server's reported total is reached (the in-code comment names the truncation it prevents). Each page calls
    `SendRequestAsync<PagedCollectionResult<SessionQuestionAnswerDTO>>` with a lambda that builds
    `{Endpoint}/paged?filters[SessionId].operator=equals&filters[SessionId].value={sessionId}&pageNumber={pageNumber}&pageSize={PagedReadAll.PageSize}&sortColumn=Id&sortDirection=asc&includeChildren=false`
    with `string.Create(CultureInfo.InvariantCulture, ...)`, so the id never formats under the user's
    locale, and returns only the GET task. The base supplies the bearer-carrying
    client, runs the GET through the inherited Polly `RetryPolicy` inside
    [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor)`.ExecuteAsync`, and reads
    the response into a `Result<PagedCollectionResult<SessionQuestionAnswerDTO>>`. The loop accumulates each page's items, and the method maps
    the accumulated list to the `IReadOnlyList<SessionQuestionAnswerDTO>` the page wants. The
    filter goes to the server, not to memory: the organizer's page never pulls the whole answer table.
  - `DeleteAnswerAsync(sessionId, answerId, ct)` builds
    `{Endpoint}/{answerId}?sessionId={sessionId}` and DELETEs it through the base's body-less
    `SendRequestAsync`, returning the valueless
    [`Result`](group-01-result-error-handling.md#result) the reader produces.
    The parent `sessionId` is not decoration: the API removes a child row by loading the owning
    aggregate, and the endpoint marks the query parameter as required. Like its twin it
    is a plain `Task<Result>` passthrough, not `async`: the base's task is returned
    directly.
- **Why it's built this way**: two small parallel classes are cheaper to read than one generic service
  parameterized over "the parent key", and each one's URL shape stays literal and greppable. The class
  extends the authenticated base rather than the CRUD base because moderation is a two-verb surface, not
  an entity surface: there is no add, no update, and no lookup projection.
- **Where it's used**: registered explicitly (it is not an `IEntityService<,>` implementation, so the
  assembly scan does not see it) as
  [`IOrganizerSessionFeedbackUIService`](#iorganizersessionfeedbackuiservice) at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`, under the
  comment naming BR-53 moderation, and injected
  into
  [`OrganizerSessionFeedback`](#organizersessionfeedback)
  (`Pages/Feedback/OrganizerSessionFeedback.razor.cs`). It is covered by
  `OrganizerSessionFeedbackServiceTests` in the Conference UI test project.
- **Caveats / not-in-source**: the read is bounded:
  [`PagedReadAll`](group-15-common-ui-framework.md#pagedreadall) stops after 40 pages of 500 rows
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/PagedReadAll.cs`). A session with more
  than 20,000 captured answers fails the read with `PagedReadAll.Truncated`, so the page shows its load
  error rather than a partial report.

### SpeakerCreateModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerCreateModel.cs` · Level 5 · class (sealed)

- **What it is**: the organizer create page's binding target, adding only the mapping onto the [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) it posts.
- **Depends on**: [`SpeakerFormModel`](#speakerformmodel) and [`SpeakerDTO`](group-17-conference-domain.md#speakerdto).
- **Concept introduced**: none new beyond [`SpeakerFormModel`](#speakerformmodel), but one detail is worth contrasting. `ToNew` mints the identity client-side with `Id = Guid.NewGuid()`, where [`ActivityCreateModel`](#activitycreatemodel) sends `Id = default` and leaves the int id for the server to assign. That is the identifier-alias strategy of [ADR-048](https://ivanball.github.io/docs/adr/048-primitive-identifier-type-aliases.html) showing through: a speaker is GUID-keyed, so the client can name it before it is stored (the server mints an id only when the request carries the empty GUID). `[Rubric §8, Data Architecture]`.
- **Walkthrough**: `ToNew()` is the only member. It composes `FullName` from the two entered parts, so the DTO's display name matches what the organizer typed (the aggregate computes its own from the same two parts), and copies the eight optional fields straight across.
- **Why it's built this way**: the create page collects exactly the shared field set and nothing else, so the subclass is a mapping and not a second declaration of the form.
- **Where it's used**: [`SpeakerCreate`](#speakercreate) holds one instance and posts `ToNew()`.

---

### SpeakerEditModel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerEditModel.cs` · Level 5 · class (sealed)

- **What it is**: the edit buffer for the inline speaker editor on the organizer detail page: the shared fields plus load-from-record and build-the-update.
- **Depends on**: [`SpeakerFormModel`](#speakerformmodel) and [`SpeakerDTO`](group-17-conference-domain.md#speakerdto).
- **Concept introduced**: the typed edit buffer, as [`ActivityEditModel`](#activityeditmodel) describes it. The speaker variant builds its update as a `with` expression over the loaded record, so it preserves every field it does not edit rather than a hand-picked list.
- **Walkthrough**
  - `LoadFrom(SpeakerDTO)`: null-guards, then copies the ten editable values off the displayed speaker. The doc frames the value plainly: opening the editor becomes one call rather than ten assignments on the page.
  - `ToUpdated(SpeakerDTO)`: returns `speaker with { ... }`, overriding only the ten edited values plus the recomposed `FullName`. Everything else on the loaded record round-trips untouched, and the doc names what that covers: the identity, the `RowVersion` concurrency token ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)), the linked user, and fields this form does not show, such as the Top Speaker flag. Linking and unlinking is its own action on the detail page (see [`SpeakerDetail`](#speakerdetail)), so `LinkedUserId` cannot be bound here and cannot be lost. `[Rubric §24, Forms, Validation & UX Safety]`.
- **Why it's built this way**: an edit form that silently drops a field it does not display is the failure this shape removes. A fresh DTO that copies named fields resets any field added later and not listed; the `with` expression inverts the default, so a new field on [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) is preserved unless this model chooses to edit it.
- **Where it's used**: [`SpeakerDetail`](#speakerdetail) holds one instance, seeds it in its `LoadEditModel` override and returns `ToUpdated` from its `ApplyEdit` override. [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype) calls the first when the editor opens and posts the second when it saves.

---

### SpeakerQr

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerQr.razor.cs` · Level 7 · class (Blazor code-behind)

- **What it is**: the speaker-facing side of their own QR code. It renders one large code, centered in a card, that points at the speaker's PUBLIC profile page, for holding up at the podium or parking on a booth screen.
- **Depends on**: [`IPublicLinkBuilder`](group-15-common-ui-framework.md#ipubliclinkbuilder), [`ISpeakerUIService`](#ispeakeruiservice), [`ClaimNames`](group-24-identity-module.md#claimnames), [`ConferenceRoutePaths`](#conferenceroutepaths)'s `PublicSpeakerDetails(id)` route factory (defined at `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/ConferenceRoutePaths.cs`). Externals: the cascading `Task<AuthenticationState>`, MudBlazor's `BreadcrumbItem` and `Icons`, and the `IStringLocalizer<SpeakerQr>` injected by the template (`SpeakerQr.razor`). The code image itself is the shared `QrCodeImage` component from `MMCA.Common.UI`, configured in markup.
- **Concept introduced, the payload that needs no fetch and the absolute-URL payload rule.** Two ideas keep this one of the smallest complete pages in the group.
  1. **The payload needs no backend call; only the label does.** The speaker's identity comes from the `speaker_id` JWT claim, read through the shared [`ClaimNames`](group-24-identity-module.md#claimnames)`.SpeakerId` constant (defined at `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Authorization/ClaimNames.cs`) rather than a string literal, and the payload string is composed locally, so the code itself depends on nothing but the cascading auth state. The class doc states the consequence: the code renders on the SSR prerender pass as well as on the interactive pass, so the page needs no loading state for it (the prerendered response still waits for the name read below), unlike [`SpeakerDashboard`](#speakerdashboard). The single read is the name beside the code: after the payload is set, `SpeakerService.GetByIdAsync(speakerId, false, CancellationToken.None)` fetches the linked speaker, and a non-blank `FullName` replaces the account name. The code comment gives the reason: the code opens the speaker profile, so the name beside it is that profile's, and the two differ whenever an organizer linked an account to a speaker record. The class doc adds why the read can succeed on a non-public profile: the speaker service's self-read carve-out. A failed read is not an error path; the account name set earlier simply stays. `[Rubric §23, Front-End Performance & Rendering]` (assesses network work per view): the payload costs no fetch, and only the human-readable label costs a call. Nothing gates that call on interactivity, so it runs on the prerender pass and again on the interactive one.
  2. **The payload must be an absolute public URL.** `LinkBuilder.BuildAbsolute(...)` is not decoration. A relative path, or the origin the MAUI head's WebView serves from, would encode into a code that resolves for nobody outside that device (class doc). Building the link through the shared builder is what keeps one page correct on the web head and on the native head at once. `[Rubric §26, Front-End Security]` (assesses that client-composed links point where they claim to) and `[Rubric §22, Responsive & Cross-Browser]` (the same component ships to two very different hosts).
  The name rendered beside the code is deliberate too: the in-code comment says a person scanning should be able to see whose profile they are about to open before they open it. `[Rubric §21, Accessibility]`: the image also carries a localized `AltText`, because a QR code is opaque to a screen reader by construction.
- **Walkthrough**
  - State: three fields only, the breadcrumb list, the nullable `_payload`, and `_displayName`.
  - `OnInitializedAsync`: builds the two-crumb trail, returns early when no auth state is cascaded, seeds the display name from `state.User.Identity?.Name`, then looks for the `ClaimNames.SpeakerId` claim and returns unless it parses as a `Guid`. Only on that path is `_payload` assigned, followed by the profile read that upgrades `_displayName` to the speaker's full name.
  - The null-payload branch is the page's entire error handling: the markup renders an informational alert instead of a card (`SpeakerQr.razor`), with an in-markup comment noting that the nav item is claim-gated but a bookmarked or typed URL still lands here without the claim. `[Rubric §24, Forms, Validation & UX Safety]`: an unreachable state gets a sentence, not an empty screen.
  - The code's own rendering parameters are argued in markup (`SpeakerQr.razor`): `PixelsPerModule="14"` so the code stays readable from a few steps away, and `ErrorCorrection="QrErrorCorrectionLevel.Medium"` so glare on a phone camera does not kill the scan.
- **Why it's built this way**: the public speaker page already carries the same code for whoever is reading it (class doc), behind a `QrCodeButton`; this page exists so the speaker can present that code rather than have to be found first. Deriving everything from the claim means the page cannot show one speaker's code to another.
- **Where it's used**: the `/speaker/qr` route, gated by a bare `[Authorize]` (`SpeakerQr.razor`), so any signed-in user reaches the page and only the claim decides whether a code appears. It links to the same public route [`PublicSpeakerDetail`](#publicspeakerdetail) serves. `SpeakerQrTests` covers it in the Conference UI test project.

---

### SpeakerCreate

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerCreate.razor.cs` · Level 7 · class (Blazor code-behind)

- **What it is**: the speaker-creation form for organizers and content editors (class doc). It binds one [`SpeakerCreateModel`](#speakercreatemodel), validates it, posts one [`SpeakerDTO`](group-17-conference-domain.md#speakerdto), and redirects to the detail page for the record it just made.
- **Depends on**: inherits [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase) through the template's `@inherits` (`SpeakerCreate.razor`), which supplies `Toast`, `Form`, `IsSaving`, `IsDirty`, `SaveResult`, `MarkDirty()` and `SubmitAsync` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreatePageBase.cs`). It injects [`ISpeakerUIService`](#ispeakeruiservice) and uses [`SpeakerCreateModel`](#speakercreatemodel), [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator), [`CreateSubmitOptions`](group-15-common-ui-framework.md#createsubmitoptions), and [`ConferenceRoutePaths`](#conferenceroutepaths). Externals: `NavigationManager`, MudBlazor's `MudForm`, `BreadcrumbItem` and `Icons`, and the `IStringLocalizer<SpeakerCreate>` from the template (`SpeakerCreate.razor`). The markup mounts the shared `UnsavedChangesGuard`, `SpeakerFormFields` and `ErrorSummary` components (`SpeakerCreate.razor`).
- **Concept introduced, the model-validated create page.** The create shape itself (validate, post, snackbar, redirect) is taught by the smaller create pages in this group. This section spells out the bridge between DataAnnotations and MudBlazor that every create page in the module uses; the submit plumbing comes from the shared base class.
  1. **One validation delegate for the whole form.** `OnInitialized` builds `_validate = ModelValidation.For(_model, new DataAnnotationsModelValidator(L))` and the shared field block hands that single `Func<object, string, IEnumerable<string>>` to every control. MudBlazor calls it with the model instance and the member path, and the model's own attributes decide the outcome, so no rule is written twice (in-code comment). The localizer passed into the validator is what turns the resource keys on [`SpeakerFormModel`](#speakerformmodel) into sentences, per [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) (comment). `[Rubric §24, Forms, Validation & UX Safety]` and `[Rubric §27, Internationalization]`.
  2. **Validate before you mutate, in the base.** `CreateSpeakerAsync` is one expression: it hands `SubmitAsync` the service call `ct => SpeakerService.AddAsync(_model.ToNew(), ct)`, the success step, and `new CreateSubmitOptions { Localizer = L }`. The rest is [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase)'s: it ignores a submit with no bound form or one already saving, clears `SaveResult`, awaits `Form.ValidateAsync()` and returns with a warning toast on an invalid form before any service call, then sets `IsSaving` and runs the save with the page token. The page binds the form with `@ref="Form"`. The server validates again; the client pass keeps a round trip off the wire and puts the message beside the field.
  3. **An inline error result alongside the toast.** On failure the base keeps the `Result` in `SaveResult` and, because `ToastOnFailure` defaults to true (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CreateSubmitOptions.cs`), calls `result.NotifyOnFailure(Toast, options.Localizer)` with the page's localizer. The page feeds `SaveResult` to its `ErrorSummary`, so the message reaches both the snackbar and the inline summary and survives a snackbar timing out while the organizer is still reading the form (in-code comment).
  4. **A dirty flag that cannot block its own redirect.** Every field change calls the base's `MarkDirty()` (through the field block's `OnFieldChanged`), the guard reads `IsDirty` through an accessor, and on success the base clears the dirty flag **before** it calls the page's success step, so the navigation in that step is never blocked by the guard. `[Rubric §25, Navigation & Information Architecture]`.
  5. **Cancel on disposal, read through a safe token.** The page declares no token source and no `Dispose`: the token comes from `CancellablePageBase`, the base of [`CreatePageBase`](group-15-common-ui-framework.md#createpagebase), whose page-scoped `CancellationTokenSource` is cancelled and then disposed in the `Dispose(bool)` pattern (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/CancellablePageBase.cs`). Its `PageToken` forwards to the `LifetimeToken()` extension from [`ComponentLifetimeExtensions`](group-15-common-ui-framework.md#componentlifetimeextensions), which returns an already-cancelled token instead of throwing `ObjectDisposedException` once the source is gone, so a save that resumes after the user navigated away stops through the ordinary `OperationCanceledException` path. `SubmitAsync` catches that exception and returns `false` as the expected teardown or InteractiveAuto transition outcome (see [ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html)).
- **Walkthrough**
  - `OnInitialized`: the three-crumb trail (Home, Speakers, Create) with the last crumb disabled, then the validation delegate.
  - `CreateSpeakerAsync`: delegates to `SubmitAsync`; the page's own success step snackbars `Snackbar.Created` and routes to `ConferenceRoutePaths.SpeakerDetails(created.Id)` using the id read back from the response. The base's `finally` always clears `IsSaving`, so a failed save leaves an enabled button rather than one stuck on its saving label.
  - `NavigateToList` is the cancel action, and it goes through the route constants rather than a literal.
- **Why it's built this way**: pushing the rules onto the shared model and the submit pipeline onto the shared base leaves the page holding only what is genuinely page-level: the breadcrumb trail, the service call, the success step, and the navigation.
- **Where it's used**: the `/speakers/create` route, gated by [`HasPagePermissionAttribute`](group-15-common-ui-framework.md#haspagepermissionattribute) with [`ConferencePermissions`](group-17-conference-domain.md#conferencepermissions)`.SpeakersManage` (`SpeakerCreate.razor`), reached from [`SpeakerList`](#speakerlist)'s create button (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerList.razor.cs`) and redirecting to [`SpeakerDetail`](#speakerdetail).

---

### SpeakerCategoryItemsPanel

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerCategoryItemsPanel.razor.cs` · Level 7 · class (Blazor code-behind)

- **What it is**: the "Additional Info" panel of the organizer speaker detail page. It renders a speaker's category items grouped by category as removable chips, and offers the not-yet-assigned items in an add picker.
- **Depends on**: [`ISpeakerCategoryItemUIService`](#ispeakercategoryitemuiservice), [`IToastService`](group-15-common-ui-framework.md#itoastservice), [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) and [`SpeakerCategoryItemDTO`](group-17-conference-domain.md#speakercategoryitemdto), [`CategoryItemInfo`](#categoryiteminfo), the `LifetimeToken()` extension from [`ComponentLifetimeExtensions`](group-15-common-ui-framework.md#componentlifetimeextensions), the `IStringLocalizer<SpeakerDetail>` from the template (the panel reads its wording from the page's resources, not from a pair of its own), and the `CategoryItemIdentifierType`, `ConferenceCategoryIdentifierType` and `SpeakerCategoryItemIdentifierType` aliases.
- **Concept introduced, the container/presentational split with a partial ownership boundary.** The panel is presentational about **data** and self-sufficient about **actions**, and the class doc names the division exactly.
  - The page owns and reloads the speaker, and owns the category-item lookup; both arrive as `[Parameter]`s, and the panel never fetches them. There is no separate category-title lookup: each [`CategoryItemInfo`](#categoryiteminfo) already carries its `CategoryTitle` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Categories/ICategoryItemLookupService.cs`), so one dictionary names both the chip and its group.
  - The panel calls the child-entity service itself and then raises the `Changed` callback, whose handler is the page's `LoadAsync`, inherited from its base (`SpeakerDetail.razor`). So the mutation is local, but the refresh is the page's, and the page stays the single source of truth for what is on screen. `[Rubric §18, UI Architecture & Component Design]` (assesses decomposition and where responsibility sits) and `[Rubric §19, State Management & Data Flow]`.
  - It owns its own `CancellationTokenSource` and its own `IDisposable` implementation, because it makes its own calls. A child component that awaits must cancel on its own disposal; inheriting the parent's token would tie its lifetime to the wrong component. Both service calls read the token through a private `LifetimeToken` property rather than `_cts.Token`: the source is cancelled and then disposed, and reading `Token` off a disposed source throws, whereas the `LifetimeToken()` extension (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/ComponentLifetimeExtensions.cs`) hands back an already-cancelled token, so a late handler stops through its `OperationCanceledException` path.
  The lookup is passed as an `IReadOnlyDictionary` rather than a list, so both label helpers are O(1), and neither renders blank: the item name falls back to the raw item id when the lookup is missing or lacks the item, and the group title falls back to the category id when the resolved title is empty, which is the same never-render-blank rule the other detail pages follow. `[Rubric §24, Forms, Validation & UX Safety]`.
- **Walkthrough**
  - `GetCategoryTitle`: takes the whole group, reads the `CategoryTitle` of the group's first item from the item lookup (every item in a group shares its category), and falls back to `group.Key` in invariant culture when that title is empty. It indexes `CategoryItems!` directly rather than through `TryGetValue`, which is safe because it only ever receives groups built by `GetCategoryItemsGroupedByCategory`, whose items are all known to the lookup.
  - `GetCategoryItemName`: a `TryGetValue` lookup with an invariant-culture item-id fallback.
  - `GetCategoryItemsGroupedByCategory`: returns empty until the lookup arrives, then filters the speaker's items to those the lookup knows and groups them by their category id, which is what produces the per-category chip rows.
  - `GetAvailableCategoryItems`: builds a `HashSet` of the already-assigned item ids and offers the complement, so the picker cannot propose a duplicate.
  - `AddCategoryItemAsync`: no-ops without a selection, calls `AddAsync(Speaker.Id, id, LifetimeToken)`, reports failure through a localized error toast and returns, otherwise clears the selection, toasts success, and awaits `Changed`.
  - `RemoveCategoryItemAsync`: the same shape over `DeleteAsync` with the same `LifetimeToken`, bound to the labelled `MudIconButton` declared inside each chip. The markup declares that button itself rather than using the chip's built-in close affordance, because the built-in one renders an icon-only button with no accessible name; the explicit button carries an `aria-label` naming the item it removes. The chips sit in a plain container, not a `MudChipSet`, so they are not selection toggles.
  - Both handlers swallow `OperationCanceledException` as expected disposal.
- **Why it's built this way**: the panel is a separate component so the picker selection and the two chip actions stay out of the detail page. The add and remove calls live inside the panel and the reload stays with the parent (class doc), so the child never holds a second copy of the speaker.
- **Where it's used**: rendered once by [`SpeakerDetail`](#speakerdetail) (`SpeakerDetail.razor`), fed `Speaker` and `_lookups?.CategoryItems`, with `Changed` bound straight to `LoadAsync`. It is not routable and carries no `@page` directive. `SpeakerCategoryItemsPanelTests` covers it.

---

### SpeakerDetail

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerDetail.razor.cs` · Level 7 · class (Blazor code-behind)

- **What it is**: the speaker console for organizers and content editors (class doc). It loads one speaker with children by route id, inline-edits the profile, shows the answered questions and the speaker's sessions, hosts the category-item panel, links or unlinks a login, and deletes with confirmation.
- **Depends on**: [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype), which it extends over [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) through the template's `@inherits` (`SpeakerDetail.razor`). That base and its own base, [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase), supply the `Id` parameter, `Record`, `Toast`, `NavigationManager`, `Form`, `DeleteDialog`, `IsSaving`, `IsEditing`, `IsDirty`, `PageToken`, `LoadGuard`, the [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate) `LoadState`, and the load, edit, save and delete methods. The page injects [`ISpeakerUIService`](#ispeakeruiservice), [`ISessionUIService`](#isessionuiservice), [`ISpeakerDetailLookupService`](#ispeakerdetaillookupservice) returning [`SpeakerDetailLookups`](#speakerdetaillookups), and the generic [`IEntityService<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype) closed over [`UserListDTO`](group-24-identity-module.md#userlistdto) as `UserService`. It uses [`SpeakerEditModel`](#speakereditmodel), [`SpeakerUserSearch`](#speakerusersearch), [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator), [`ConferenceRoutePaths`](#conferenceroutepaths), and [`ConferencePermissions`](group-17-conference-domain.md#conferencepermissions) in the markup. Externals: MudBlazor's `MudForm`, `MudAutocomplete` and `BreadcrumbItem`, the framework's `DetailLoadStateContent` component, and the `IStringLocalizer<SpeakerDetail>` from the template.
- **Concept introduced, the page as a set of overrides on a script the base owns.** Every organizer detail page in this module runs the same sequence: load by route id, open the editor, validate and save, read the saved record back, confirm and delete. [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype) holds that sequence once, and this page supplies only what is specific to a speaker: `Service`, `Localizer`, `ListPath`, `NameOf` (the full name the delete dialog shows), `LoadEditModel`, `ApplyEdit` and `OnRecordLoadedAsync`. `[Rubric §18, UI Architecture & Component Design]` (assesses decomposition and where responsibility sits) and `[Rubric §15, Best Practices & Code Quality]`. The behaviors that matter on this page:
  1. **The load is guarded and its outcome is a page state.** The base's `LoadAsync` calls `BeginLoad()`, which supersedes the load in flight through a [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard) and puts `LoadState` back to `Loading`, then `CompleteLoad(generation, result)`, which changes nothing for a superseded generation and otherwise records `Loaded`, `NotFound` or `Failed`. A current failed load sets `Record` to null. The markup renders `DetailLoadStateContent` while the state is not `Loaded` or there is no record, with Retry wired to `LoadAsync`, so a not-found or failed route load raises no toast. The page's own follow-up reads take the same generation and re-check `LoadGuard.IsCurrent(generation)` after each await before touching page state. `[Rubric §19, State Management & Data Flow]` (assesses reconciliation of concurrent updates to view state).
  2. **A route change ends everything that belonged to the previous speaker.** Blazor reuses the page when only its id changes. `DetailPageBase` watches the id parameters and, when one changes, closes the editor, supersedes the load and cancels the calls made with the old `PageToken` before the page's own lifecycle methods run (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DetailPageBase.cs`). A late answer for the speaker the reader left cannot come back onto the page.
  3. **Server-side filtering instead of client-side filtering.** `LoadSpeakerSessionsAsync` sends a `SpeakerId` equals filter with `includeChildren: false` and `sortColumn: "StartsAt"`, capped at `MaxSpeakerSessions = 100`, threading the load token through as `cancellationToken`. The remark on the method names the alternative it avoids: pulling the entire session catalog with all child collections and filtering it in memory on `SessionSpeakers`. `[Rubric §12, Performance & Scalability]` (assesses whether work happens where the data lives).
  4. **One composite lookup, cached for the page.** The two display lookups (category items and question texts) arrive in a single `LookupService.GetAllAsync(cancellationToken)` call, and only when `_lookups is null`, so a reload after a link or unlink does not refetch them. A failed lookup is reported and stops the follow-up reads, so the sessions are not fetched either. `[Rubric §23, Front-End Performance & Rendering]`.
  5. **A committed save whose reload failed.** After the update succeeds, the base's `SaveChangesAsync` reads the speaker again. On success it adopts the fresh record, with its new `RowVersion`, and shows `Snackbar.Updated`; on failure [`CommittedWriteReload`](group-15-common-ui-framework.md#committedwritereload) marks the page stale and shows the localized `Snackbar.SavedRefreshFailed` warning instead of reporting the save as failed; and a read that answers not-found puts the page in its not-found state. The editor closes in all three cases, because the write is committed. When the page is stale, the next `StartEditingAsync` reads the record again before the editor opens, so the form and the next save carry the row version the server holds. A failed re-read is reported and the editor stays closed. `[Rubric §24, Forms, Validation & UX Safety]` and `[Rubric §29, Resilience & Business Continuity]`.
  6. **Linking is a separate capability inside the page.** The route needs `SpeakersManage`, but the linked-user cell checks `ConferencePermissions.SpeakersLink` through an `AuthorizeView`. A reader without it (a content editor) sees the linked user id as text, with no link or unlink control (in-markup comment). The API's link endpoints require the same permission. `[Rubric §11, Security]`.
  Failure messages have two forms. The save, the delete, the lookups and the sessions read go through `NotifyOnFailure`, which localizes whatever the `Result` carries; link and unlink show their own fixed localized messages.
- **Walkthrough**
  - `OnInitialized`: breadcrumbs plus the shared validation delegate over `_model`.
  - `OnRecordLoadedAsync`: the page's part of a load, run by the base after it adopted the record. It empties `_speakerSessions` (the list belongs to the previous speaker until this load replaces it), fetches the lookups once, then loads the sessions for `record.Id`.
  - `LoadEditModel` / `ApplyEdit`: one call each, to [`SpeakerEditModel`](#speakereditmodel)'s `LoadFrom` and `ToUpdated`.
  - Inherited edit cycle, bound straight from the markup: `StartEditingAsync` opens the editor, the Cancel button calls `EndEdit` (which clears the dirty flag the `UnsavedChangesGuard` reads), and `SaveChangesAsync` validates the form (an invalid form shows `ErrorMessages.ValidationError`) and posts.
  - Inherited delete: `DeleteRecordAsync` confirms through the shared `DeleteConfirmation` dialog, which is `true` only on confirm (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Forms/DeleteConfirmation.razor`), so a dismissed dialog is not a delete. On success it toasts and returns to `ListPath`.
  - Link and unlink: `SearchUsersAsync` delegates to [`SpeakerUserSearch`](#speakerusersearch), passing the injected `UserService`; `OnUserPickedAsync` calls `LinkUserAsync` with the picked user's `Id` and reloads; `UnlinkUserAsync` is the mirror. Both reload through `LoadAsync` rather than patching local state, which is one reason the guard matters: a link followed quickly by a category chip change starts two loads that can overlap.
  - `GetQuestionText` resolves an answered question's text from the cached lookups with an id fallback.
- **Why it's built this way**: this page composes four services (speakers, sessions, the composite lookup and users) rather than growing one. Delegating the chip panel to [`SpeakerCategoryItemsPanel`](#speakercategoryitemspanel), the candidate search to [`SpeakerUserSearch`](#speakerusersearch), the field rules to [`SpeakerFormModel`](#speakerformmodel), and the load, edit, save and delete script to [`EditableDetailPageBase<TRecord, TIdentifierType>`](group-15-common-ui-framework.md#editabledetailpagebasetrecord-tidentifiertype) is what keeps the code-behind at the overrides, the two follow-up reads and the link actions.
- **Where it's used**: the `/speakers/{Id:guid}` route, gated by [`HasPagePermissionAttribute`](group-15-common-ui-framework.md#haspagepermissionattribute) with `ConferencePermissions.SpeakersManage` (`SpeakerDetail.razor`), reached from [`SpeakerList`](#speakerlist) rows and from [`SpeakerCreate`](#speakercreate)'s success redirect. Session rows link straight to [`SessionDetail`](#sessiondetail) through a `MudLink` built in the markup from `ConferenceRoutePaths.SessionDetails(session.Id)`; there is no code-behind navigation method for it. It edits the aggregate the [`Speaker`](group-17-conference-domain.md#speaker) entity models. `SpeakerDetailTests`, `SpeakerDetailLinkUserTests` and `SpeakerDetailSessionTimesTests` cover it in the Conference UI test project.

---

### SpeakerDashboard

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerDashboard.razor.cs` · Level 9 · class (Blazor code-behind)

- **What it is**: the signed-in speaker's own console. It shows their profile with an inline editor, the sessions they present at the current or next event, the bookmark count per session, their per-session feedback on demand, and a materials panel for each session (class doc and markup).
- **Depends on**: [`ISpeakerUIService`](#ispeakeruiservice), [`ISpeakerDashboardUIService`](#ispeakerdashboarduiservice), [`IEventLookupService`](#ieventlookupservice), `AuthenticationStateProvider`, [`IToastService`](group-15-common-ui-framework.md#itoastservice), `TimeProvider`, [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard), [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate), [`SpeakerProfileEditModel`](#speakerprofileeditmodel), [`ModelValidation`](group-15-common-ui-framework.md#modelvalidation) and [`DataAnnotationsModelValidator`](group-15-common-ui-framework.md#dataannotationsmodelvalidator), [`ErrorMessages`](group-15-common-ui-framework.md#errormessages), [`CommittedWriteReload`](group-15-common-ui-framework.md#committedwritereload), [`SpeakerDTO`](group-17-conference-domain.md#speakerdto), [`SessionDTO`](group-17-conference-domain.md#sessiondto), [`SessionFeedbackDTO`](group-17-conference-domain.md#sessionfeedbackdto), [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector) with [`EventInfo`](#eventinfo), the `LifetimeToken()` extension from [`ComponentLifetimeExtensions`](group-15-common-ui-framework.md#componentlifetimeextensions), the framework's `DetailLoadStateContent` component in the markup (`SpeakerDashboard.razor`), the [`SessionAssetsPanel`](#sessionassetspanel) the markup mounts under each session with `CanManage="true"`, and the `IStringLocalizer<SpeakerDashboard>` from the template.
- **Concept introduced, the claim-scoped self-service page.** Five mechanisms distinguish this from the organizer pages in this unit.
  1. **Identity comes from the token, not the route.** There is no `[Parameter]` id: the speaker is read from the `speaker_id` claim through the shared [`ClaimNames`](group-24-identity-module.md#claimnames)`.SpeakerId` constant (defined at `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Authorization/ClaimNames.cs`), and a missing or unparseable claim sets `_hasSpeakerId = false` with the load state `Loaded`, which renders one informational alert. The claim only decides what this page asks for; the server applies its own rules. The feedback read needs the Organizer role or the matching `speaker_id` claim, the profile update needs the speakers-manage permission or that claim, and the bookmark counts are an anonymous read that counts only publicly visible sessions assigned to the speaker (a privileged reader also gets the hidden ones). `[Rubric §11, Security]` (assesses that a self-service view derives its subject from the authenticated principal) and `[Rubric §26, Front-End Security]`.
  2. **Skip the loads on the prerender pass.** `OnInitializedAsync` returns `RendererInfo.IsInteractive ? LoadAsync() : Task.CompletedTask`, with the comment recording what that saves: without the gate the profile, the sessions and the bookmark counts would load twice per visit, once for SSR prerender and once for the interactive instance. The prerender pass shows the loading skeleton instead. `[Rubric §23, Front-End Performance & Rendering]` and [ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html).
  3. **One batched count call.** `GetSessionBookmarkCountsAsync(_speakerId, sessionIds, token)` returns every count from one grouped query; the comment names the cost it avoids: one cross-service hop per count, HTTP to Conference to gRPC to Engagement. The result is best effort: a failure is ignored with no snackbar so the dashboard still renders, and the counts are applied only when the call succeeded and its load is still current. `[Rubric §12, Performance & Scalability]` and `[Rubric §29, Resilience & Business Continuity]`.
  4. **Its own load guard and load state, because it has no route id.** The page is not a [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase), so it carries a private `LatestLoadGuard _load`, which the comment says supersedes a load still in flight when Retry starts another, and a `DetailLoadState _loadState` that keeps a missing profile and a profile that could not be fetched as separate body states. `LoadAsync` is both the initial load and the Retry action (doc): it begins the guard, resets the state to `Loading`, and returns without touching page state if a newer load has started by the time the authentication state (read once per load: the comment on the `BL0013` suppression records that signing out or switching account navigates away, so the instance never outlives the identity it read) or the profile arrives. A failed profile fetch records `NotFound` or `Failed` and raises no toast; the markup renders `DetailLoadStateContent` for any state but `Loaded`, with Retry wired to `LoadAsync`. The sessions are a secondary load, `LoadSessionsAsync`: the profile is already on screen, so a failed session read keeps its `Snackbar.LoadFailed` toast, and each of its awaits re-checks the generation. `[Rubric §19, State Management & Data Flow]`.
  5. **Handlers read a safe lifetime token.** The page's `_cts` is cancelled and then disposed, and reading `Token` off a disposed source throws `ObjectDisposedException`. A private `LifetimeToken` property forwards to the `LifetimeToken()` extension (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/ComponentLifetimeExtensions.cs`), which returns an already-cancelled token once the source is cancelled, disposed or null, so a call that resumes after the user navigated away stops through its `OperationCanceledException` path instead of throwing. The user-driven calls pass it: the edit-time re-read, the update, the post-save reload and feedback. The load path passes the guard's token instead, and `Dispose` disposes the guard as well.
  A smaller mechanism is the **unsaved-changes signal**. A private `IsDirty` property forwards to `HasUnsavedProfileEdits()`, which is true only while the editor is open and [`SpeakerProfileEditModel`](#speakerprofileeditmodel)`.DiffersFrom(Speaker)` reports a changed field; that method compares ordinally and treats null and empty as equal, so clearing a never-set field is not an edit. The check lives in a method because a property reading `_isEditingProfile` directly trips IDE0032 (comment). Closing the editor, by save or cancel, clears the flag. `[Rubric §24, Forms, Validation & UX Safety]`.
  The profile editor **validates on the client before it posts**. The six fields live on a readonly [`SpeakerProfileEditModel`](#speakerprofileeditmodel), which carries the organizer form's caps and absolute-URL rule. `OnInitializedAsync` wraps it once in a single `Func<object, string, IEnumerable<string>>` delegate through `ModelValidation.For(_profile, new DataAnnotationsModelValidator(L))`, whose localizer resolves the model's resource-key messages (ADR-027); every field in the markup passes that delegate as its MudBlazor `Validation`. `SaveProfileAsync` returns early when there is no profile or no form, awaits `_form.ValidateAsync()`, and on an invalid form shows `Toast.Warning(ErrorMessages.ValidationError)` and posts nothing, so a malformed URL is named on its field instead of coming back as an API refusal. `[Rubric §24, Forms, Validation & UX Safety]`.
  The profile editor also follows the **committed-save rule** [`SpeakerDetail`](#speakerdetail) gets from its base. After the update succeeds, `SaveProfileAsync` re-reads the profile and hands the result to [`CommittedWriteReload`](group-15-common-ui-framework.md#committedwritereload)'s `TryAdopt`: a successful reload is adopted and shows `Snackbar.ProfileUpdated`, a failed one marks the page stale and shows `Snackbar.SavedRefreshFailed`, and the editor closes either way. The next `StartEditingProfileAsync` then opens on a fresh read through `EnsureCurrentAsync` when the page is stale, so its fields and the row version the save posts come from what the server holds. `[Rubric §29, Resilience & Business Continuity]`.
  The read scope is worth stating explicitly, because the class doc does: a speaker is not a privileged reader, so the server returns only publicly visible sessions (accepted-or-unset), which means a submission still under review does not appear here. The empty-state copy names that. `[Rubric §11, Security]`.
  Session reads go through [`ISpeakerDashboardUIService`](#ispeakerdashboarduiservice) rather than the shared sessions service on purpose: the comment records that the dashboard path bypasses the shared sessions output cache, so a just-made speaker assignment shows immediately instead of lagging behind a cached public list.
- **Walkthrough**
  - State: the load guard and load state, the claim flag and id, the full session list and the event-narrowed one, the current event name, and four collections keyed by session id, `_bookmarkCounts`, `_sessionFeedback`, `_expandedSessions` and `_feedbackLoading`, plus the editing and saving flags, the `_profile` model, the `_validateProfile` delegate, the `MudForm` reference, the `_writeReload` tracker and the derived `IsDirty`.
  - `OnInitializedAsync`: breadcrumbs, the validation delegate, then the interactivity gate. `LoadAsync`: the guard, the claim read, the profile load, then `LoadSessionsAsync`. The outer `catch (Exception)` is explained in the justification of its `CA1031` suppression: the authentication state provider is the one collaborator that still reports failure by throwing, so it lands here and sets `Failed` (for the current generation only), while everything else returns a [`Result`](group-01-result-error-handling.md#result).
  - `LoadSessionsAsync`: the session load through the dashboard service ordered by `StartsAt`, the current-event narrowing, and the batched counts.
  - `ResolveCurrentEventAsync`: takes the load's token, is non-critical by design (comment), and returns null on a failed lookup, so the page then shows all of the speaker's sessions rather than none. "Now" is the injected `TimeProvider.GetUtcNow().UtcDateTime`, not the static clock.
  - Profile edit: `StartEditingProfileAsync` seeds the model from the current record with `_profile.LoadFrom(current)`; `CancelEditingProfile` just closes the editor, which also clears `IsDirty`; `SaveProfileAsync` validates first (above), then builds the update with `_profile.ToUpdated(Speaker)`, a `with` expression over the loaded record that overrides only the six edited fields, so the identity, `RowVersion` and every field this form does not edit round-trip unchanged. The comment names the case this protects: the Top Speaker flag is preserved, so an organizer who is also the linked speaker does not reset it by saving a bio. (A plain speaker could not set the flag anyway: the server's `SpeakerUpdateApplier` keeps the stored value for a caller without the speakers-manage permission.) It then posts. A failed update does not always show the fixed message: the comment says a refusal the API stated (an invalid social URL, say) shows the API's own localized message, and only an unexpected fault (a 500, a transport failure, a timeout) falls back to `Snackbar.ProfileUpdateFailed`; the call is `updateResult.ActionErrorMessage(L, L["Snackbar.ProfileUpdateFailed"].Value)` (ADR-027 Decision 9 carve-out). It then re-fetches and leaves edit mode. This is the same `with` shape [`SpeakerEditModel`](#speakereditmodel) uses for the organizer editor.
  - `ToggleFeedbackAsync`: the `HashSet.Add` return value doubles as the toggle, an already-cached session returns immediately, and the fetch sets a per-session loading flag and calls `StateHasChanged()`, so the panel shows a progress bar while the read runs. A session with no answers comes back as a success with two empty lists, which the panel renders as its "No feedback yet." line. A not-found raises no toast and is not cached, so the panel stays empty; the API answers it for an unknown session, not for one without feedback. `[Rubric §23, Front-End Performance & Rendering]`: feedback is fetched per session on first expand, never for the whole list.
- **Why it's built this way**: the dashboard is a page a speaker opens on conference day, so it favors rendering something useful over rendering everything: a failed count load, a failed event lookup, or missing feedback each degrade to a smaller view rather than an error page, and a failed profile fetch is a retryable page state rather than a dead end.
- **Where it's used**: the `/speaker/dashboard` route with a bare `[Authorize]` (`SpeakerDashboard.razor`); the claim, not the role, decides what it can show. Each session row links to its public page and to the live page where polls are prepared. It reads the same aggregate [`SpeakerDetail`](#speakerdetail) edits.
- **Caveats / not-in-source**: the profile editor here does **not** use [`SpeakerFormModel`](#speakerformmodel). It binds [`SpeakerProfileEditModel`](#speakerprofileeditmodel), which declares the same caps and absolute-URL rule a second time for its six fields, so the organizer forms and this third editing surface agree by duplicated declaration rather than by sharing one. The markup also keeps MudBlazor `MaxLength` / `Counter` affordances from `SpeakerDTO` constants on every field.

---

### SpeakerList

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Speakers/SpeakerList.razor.cs` · Level 10 · class (Blazor code-behind)

- **What it is**: the organizer and content-editor browse page for speakers (class doc): server-side paging with a full-name search and avatars, an event filter, a mobile card layout, and delete-with-confirmation.
- **Depends on**: extends [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) closed over [`SpeakerDTO`](group-17-conference-domain.md#speakerdto), and injects [`ISpeakerUIService`](#ispeakeruiservice). The markup is one [`ListPageShell<TItem>`](group-15-common-ui-framework.md#listpageshelltitem) held in `_shell` (`SpeakerList.razor`), which owns the grid, the [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem) card list and the delete dialog; the page exposes the first two to the base through `GridRef` and `MobileListRef`. It also uses [`ListPageActions`](group-15-common-ui-framework.md#listpageactions), [`ErrorMessages`](group-15-common-ui-framework.md#errormessages), [`ConferenceRoutePaths`](#conferenceroutepaths), and [`Result<T>`](group-01-result-error-handling.md#result).
- **Concept introduced, the virtual filter key.** Structurally this is [`ActivityList`](#activitylist): the same overrides over the same base and the same delegation of delete to [`ListPageActions`](group-15-common-ui-framework.md#listpageactions). Neither fetch method waits for the event load itself: both go through base helpers that await the base's `OnBeforeFetchAsync`, which [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) overrides to `WaitForEventsAsync()` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Common/EventFilteredListPageBase.cs`), so `ApplyFilters` always reads the event scope after the event load has finished (comment). One thing genuinely differs from activities, and it is the interesting part.
  `ApplyEventFilter` adds `filters["EventId"]` exactly as it does for activities, but a `Speaker` has **no** `EventId` column: a speaker relates to an event through the EventSpeaker and SessionSpeaker joins. So `EventId` here is a *virtual* filter key. The paged speakers endpoint intercepts it, removes it from the filter dictionary before the generic filter pipeline ever sees it, and resolves the scope through those joins instead (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Speakers/SpeakersController.cs`). The client-side contract is therefore identical for both entities while the server-side resolution is not. `[Rubric §9, API & Contract Design]` (assesses whether a query contract can express a client's intent without leaking the storage shape) and `[Rubric §8, Data Architecture]`: the two junction tables are read server-side (`GetSpeakersByEventFilterHandler` turns them into a speaker-id list) instead of becoming a multi-step client fetch.
  The class doc records this in one sentence at the top of the page, which matters: a reader who assumes `EventId` is a column would look for it on the DTO and find nothing.
- **Walkthrough**
  - `SavePageFilters` / `RestorePageFilters`: persist and restore the search term only.
  - `ReloadActiveLayoutAsync` and `ReloadForEventFilterAsync`: one reload path for both layouts, through the base's `ReloadActiveLayoutAsync(_shell?.MobileList)`, which saves the filters and resets the card list on a phone and otherwise reloads the grid (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.StatePersistence.cs`). `OnSearchChanged` stores the term and reloads.
  - `FetchSpeakersAsync`: the one fetch both layouts use, a thin call to `SpeakerService.GetPagedAsync`. `LoadServerData` passes it to the base's `LoadServerDataAsync` with `ApplyFilters`: the search term as a `contains` filter on `FullName`, then the event filter. `FullName` is not a column either: the aggregate computes it, and the server's `SpeakerEntityQueryService` maps the key to `FirstName + " " + LastName`.
  - `FetchMobilePage`: built by the base's `MobilePageFetcher(FetchSpeakersAsync, ApplyFilters, "FullName")`, which applies the same filters, awaits `OnBeforeFetchAsync`, and sorts by `FullName` ascending (the default direction, `MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.PagedLoad.cs`), because a speaker roster reads alphabetically where a programme reads chronologically (compare [`ActivityList`](#activitylist)).
  - `DeleteSpeakerAsync`: confirm through the shell's `DeleteDialog`, delete, toast, reload, all through the shared helper, seeded with the speaker's full name.
  - The inline error state's Retry needs no page method: the shell receives `LoadFailed` (`SpeakerList.razor`) and, with no `OnRetry` delegate bound, its retry reloads the grid's server data (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Lists/ListPageShell.razor.cs`). `NavigateToCreate` / `NavigateToDetails` use the route constants.
- **Why it's built this way**: the organizer wants "the speakers at this conference", not "the speakers whose row carries this id". Expressing that as an ordinary filter key keeps the page identical to every other event-filtered list, and the one place that knows it is not an ordinary column is the endpoint that can resolve it cheaply.
- **Where it's used**: the `/speakers` route, gated by [`HasPagePermissionAttribute`](group-15-common-ui-framework.md#haspagepermissionattribute) with [`ConferencePermissions`](group-17-conference-domain.md#conferencepermissions)`.SpeakersManage` (`SpeakerList.razor`), linking on to [`SpeakerCreate`](#speakercreate) and [`SpeakerDetail`](#speakerdetail). Its public counterpart is [`PublicSpeakerList`](#publicspeakerlist), which sends the same virtual key but locks the scope to the current or next event for every reader who is not privileged.

### IPartnerUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Partners/IPartnerUIService.cs` · Level 4 · interface

- **What it is**: the UI-service contract for the `partners` REST resource (the community organizations
  and special partners, such as the venue host, that support an event without buying a sponsorship). It is an empty marker interface,
  `public interface IPartnerUIService : IEntityService<PartnerDTO, PartnerIdentifierType>`, that adds no members of its own.
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  (the shared CRUD contract) and [PartnerDTO](group-17-conference-domain.md#partnerdto) (the transported shape, from
  `MMCA.ADC.Conference.Shared.Partners`). `PartnerIdentifierType` is the module id alias.
- **Concept**: the same per-entity marker UI-service interface as
  [IActivityUIService](#iactivityuiservice); see that section for the rubric analysis of interface
  segregation and the assembly-scan registration
  `[Rubric §18, UI Architecture]`, `[Rubric §1, SOLID]`.
- **Walkthrough**: no members. The whole contract is "be an `IEntityService` bound to `PartnerDTO` plus
  `PartnerIdentifierType`, under a name pages can inject."
- **Why it's built this way**: a named per-entity interface, rather than injecting the open generic
  directly, keeps the assembly scan's registration unambiguous and gives Partners its own name to depend
  on even though every member is inherited.
- **Where it's used**: implemented by [PartnerService](#partnerservice); injected into
  [PartnerCreate](#partnercreate) (`Pages/Partners/PartnerCreate.razor.cs`),
  [PartnerDetail](#partnerdetail) (`Pages/Partners/PartnerDetail.razor.cs`),
  [PartnerList](#partnerlist) (`Pages/Partners/PartnerList.razor.cs`), and the landing page
  [ADCHome](#adchome) (`Pages/Home/ADCHome.razor.cs`). The generic client-side entity data-access pattern
  behind it is [ADR-094](https://ivanball.github.io/docs/adr/094-client-entity-data-access.html).

### IQuestionUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Questions/IQuestionUIService.cs` · Level 4 · interface

- **What it is**: the UI-service contract for the `questions` resource, an empty marker over
  [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  bound to [QuestionDTO](group-17-conference-domain.md#questiondto).
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  and [QuestionDTO](group-17-conference-domain.md#questiondto).
- **Concept**: the same marker shape as [IActivityUIService](#iactivityuiservice).
  `[Rubric §18, UI Architecture]`.
- **Walkthrough**: no members.
- **Where it's used**: implemented by [QuestionService](#questionservice); injected into the question
  list, detail and create pages (`Pages/Questions/QuestionList.razor.cs`, `Pages/Questions/QuestionDetail.razor.cs`, `Pages/Questions/QuestionCreate.razor.cs`), into both
  organizer feedback pages, which need the question text to label the answers
  (`Pages/Feedback/OrganizerEventFeedback.razor.cs`, `Pages/Feedback/OrganizerSessionFeedback.razor.cs`), extended by the paged whole-set read
  `QuestionUIServiceExtensions.GetAllForEntityAsync` (`Services/Questions/QuestionUIServiceExtensions.cs`)
  that both feedback pages call (`Pages/Feedback/OrganizerEventFeedback.razor.cs`, `Pages/Feedback/OrganizerSessionFeedback.razor.cs`), and
  composed as the second of the two reads inside [SpeakerDetailLookupService](#speakerdetaillookupservice)
  (`Services/Speakers/SpeakerDetailLookupService.cs`).

### IRoomUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Rooms/IRoomUIService.cs` · Level 4 · interface

- **What it is**: the UI-service contract for the `rooms` resource. It extends the generic CRUD surface
  with a specialized delete that also carries the owning event id, plus a read and a rotate for the
  room's organizer-only check-in code.
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  bound to [RoomDTO](group-17-conference-domain.md#roomdto) and
  [RoomCheckInCodeDTO](group-17-conference-domain.md#roomcheckincodedto), both from the
  `MMCA.ADC.Conference.Shared.Rooms` namespace,
  [Result](group-01-result-error-handling.md#result), and the
  `RoomIdentifierType` / `EventIdentifierType` aliases.
- **Concept**: `[Rubric §9, API & Contract Design]` assesses whether client contracts carry the
  parameters the server actually requires. A room is scoped to an event, so its delete needs the
  `EventIdentifierType` the WebAPI endpoint expects; the generic `DeleteAsync(id)` would omit it. The
  doc comment says the added overload deletes a room "passing the required event ID to the
  API". This is the UI-side counterpart of the parent-scoped delete the join services and the organizer
  feedback services use. The same rule shapes the check-in-code pair: the read takes only the room id,
  while the rotate (a write) also takes the event id.
- **Walkthrough**: three added members.
  - `DeleteAsync(RoomIdentifierType roomId, EventIdentifierType eventId, CancellationToken)`, returning `Task<Result>`. It supplements, rather than replaces, the
    inherited single-argument delete: both overloads are visible on the interface, so an accidental
    call to the id-only one still compiles, and the server is what rejects it.
  - `GetCheckInCodeAsync(roomId, ct)`, returning
    `Task<Result<RoomCheckInCodeDTO>>`; its doc comment says it is organizer only and that the
    code is null when none has been issued yet.
  - `RotateCheckInCodeAsync(roomId, eventId, ct)`, returning
    `Task<Result<RoomCheckInCodeDTO>>`; its doc comment says it issues a new code and that the
    previously printed QR stops working.
  The pair maps onto the GET and POST `{id}/check-in-code` endpoints of
  [RoomCheckInCodesController](group-20-conference-api-grpc.md#roomcheckincodescontroller)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/RoomCheckInCodesController.cs`).
- **Where it's used**: implemented by [RoomService](#roomservice); injected into
  [RoomList](#roomlist) (`Pages/Rooms/RoomList.razor.cs`), [RoomDetail](#roomdetail)
  (`Pages/Rooms/RoomDetail.razor.cs`, which reads the check-in code and rotates it), [RoomCreate](#roomcreate) (`Pages/Rooms/RoomCreate.razor.cs`)
  and into the session pages, which show or offer a session's room
  ([SessionList](#sessionlist) `Pages/Sessions/SessionList.razor.cs`, [SessionCreate](#sessioncreate) `Pages/Sessions/SessionCreate.razor.cs`, [SessionDetail](#sessiondetail) `Pages/Sessions/SessionDetail.razor.cs`, [PublicSessionDetail](#publicsessiondetail) `Pages/Public/Sessions/PublicSessionDetail.razor.cs`),
  plus [SessionLookups](#sessionlookups), the lookup collaborator [SessionDetail](#sessiondetail) constructs (`Pages/Sessions/SessionLookups.cs`).

### ISessionSelectionUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Sessions/Selection/ISessionSelectionUIService.cs` · Level 4 · interface

- **What it is**: the UI-service contract for the organizer's session-selection decision-support
  dashboard: read the dashboard, and start a scoring pass over one event's sessions. It is a bespoke (non-CRUD) interface: it does **not** extend
  [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype),
  because decision support is a pair of computed operations, not an entity surface.
- **Depends on**: [SessionSelectionDashboardDTO](group-17-conference-domain.md#sessionselectiondashboarddto)
  (the dashboard payload) and
  [ScoreEventSessionsResultDTO](group-17-conference-domain.md#scoreeventsessionsresultdto) (the scoring
  outcome), both from `MMCA.ADC.Conference.Shared.Sessions.DecisionSupport`; [Result](group-01-result-error-handling.md#result); the `EventIdentifierType` alias.
- **Concept introduced, the accepted-for-background-processing outcome expressed in one contract.**
  `[Rubric §18, UI Architecture]` assesses whether pages depend on narrow typed contracts instead of raw
  HTTP; the page sees two methods and never a URL. `[Rubric §9, API & Contract Design]` assesses whether a client contract is clear about what it
  covers; decision support lives on its own contract rather than
  swelling [ISessionUIService](#isessionuiservice). The distinctive part is the documented semantics of
  `ScoreSessionsAsync`: the endpoint only schedules the scoring
  pass and answers HTTP 202, which comes back as a **success carrying the `SessionsScored == -1`
  sentinel**. A duplicate trigger is deduplicated server-side rather than refused, so there is no
  "already running" failure to handle; the failure the contract documents is a 404 for an unknown event
  or for the scoring feature switched off. The distinction is written on the contract rather than left in the
  implementation, and it matches the controller, which checks the event before scheduling so an
  unknown id is not told 202 for work that can never happen
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionSelectionController.cs`).
  `[Rubric §6, CQRS & Event-Driven]` assesses read/write separation: `GetDashboardAsync` is a pure
  query and `ScoreSessionsAsync` is a command with an asynchronous completion.
- **Walkthrough**: two members, both scoped by `EventIdentifierType`.
  - `GetDashboardAsync(eventId, ct)`: returns
    `Task<Result<SessionSelectionDashboardDTO>>`.
  - `ScoreSessionsAsync(eventId, ct)`: returns
    `Task<Result<ScoreEventSessionsResultDTO>>` with the 202/404 semantics above.
  The two map one to one onto the two endpoints of
  [SessionSelectionController](group-20-conference-api-grpc.md#sessionselectioncontroller): the
  `GET dashboard/{eventId}` read, which returns category distribution, speaker overlap, locality and AI
  scores in one composite answer, and the `POST score/{eventId}` command.
- **Why it's built this way**: keeping the analytical surface on its own interface matches its
  lifecycle, an organizer-only screen backed by dedicated controller endpoints, and lets the
  implementation extend
  [AuthenticatedServiceBase](group-15-common-ui-framework.md#authenticatedservicebase) rather than the
  CRUD base. Modelling the 202 as a success value rather than a separate method means the page needs no
  second endpoint and no polling contract on the service: polling is a rendering decision, and it lives
  beside the page.
- **Where it's used**: implemented by [SessionSelectionService](#sessionselectionservice), registered
  explicitly (in `DependencyInjection.cs`, explicit because it is not an `IEntityService<,>` and the
  assembly scan would not find it), injected into
  [SessionSelectionDashboard](#sessionselectiondashboard)
  (`Pages/Sessions/Selection/SessionSelectionDashboard.razor.cs`) and taken as a constructor
  argument by [ScorePollSession](#scorepollsession) (`Pages/Sessions/Selection/ScorePollSession.cs`),
  the fire-and-forget polling session whose own doc comment explains that it stays beside the page
  rather than moving onto this contract because every step it takes is a rendering decision.

### ISessionUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Sessions/ISessionUIService.cs` · Level 4 · interface

- **What it is**: the UI-service contract for the `sessions` resource, an empty marker over
  [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  bound to [SessionDTO](group-17-conference-domain.md#sessiondto).
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  and [SessionDTO](group-17-conference-domain.md#sessiondto).
- **Concept**: the same marker shape as [IActivityUIService](#iactivityuiservice).
  `[Rubric §18, UI Architecture]`. Worth pausing on what this contract does *not* carry: the
  speaker dashboard's reads live on a separate contract,
  [ISpeakerDashboardUIService](#ispeakerdashboarduiservice), whose session read bypasses the shared sessions
  output cache so a new speaker assignment shows at once. The reads on this contract keep using that cache for public readers and attendees; a caller in the Organizer or ContentEditor role bypasses it.
- **Walkthrough**: no members.
- **Where it's used**: implemented by [SessionService](#sessionservice); injected into the session list,
  detail and create pages (`Pages/Sessions/SessionList.razor.cs`, `Pages/Sessions/SessionDetail.razor.cs`, `Pages/Sessions/SessionCreate.razor.cs`), the public
  session and speaker pages ([PublicSessionDetail](#publicsessiondetail), [PublicSpeakerDetail](#publicspeakerdetail)), the organizer session-feedback page
  (`Pages/Feedback/OrganizerSessionFeedback.razor.cs`), [SpeakerDetail](#speakerdetail)
  (`Pages/Speakers/SpeakerDetail.razor.cs`) and the offline-first
  [PublicSessionScheduleService](#publicsessionscheduleservice).

### IActivityUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Activities/IActivityUIService.cs` · Level 4 · interface

- **What it is**: the UI-service contract for the `activities` REST resource (the conference's social
  and networking programme). It is an empty marker interface,
  `public interface IActivityUIService : IEntityService<ActivityDTO, ActivityIdentifierType>`, that adds no members of its own.
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  (the shared CRUD contract, from `MMCA.Common.UI.Common.Interfaces`) and
  [ActivityDTO](group-17-conference-domain.md#activitydto) (the transported shape, from
  `MMCA.ADC.Conference.Shared.Activities`).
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
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Interfaces/IEntityService.cs`).
  There is a second, load-bearing reason for the body-less specialization: registration is done by the
  framework's own assembly scan, not by hand. `AddUIModule<ConferenceUIModule>()` scans the Conference UI
  assembly for every `IEntityService<,>` implementation and registers it with a scoped lifetime
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`), so the
  named marker is exactly what a page gets to inject. Every plain-CRUD sibling in this group repeats
  this shape.
- **Walkthrough**: no members. The whole contract is "be an `IEntityService` bound to `ActivityDTO` plus
  `ActivityIdentifierType`, under a name pages can inject". The doc comment states plainly that it "uses generic CRUD".
- **Why it's built this way**: a named per-entity interface (rather than injecting the open generic
  directly) keeps the scan's registration unambiguous, and it lets one entity later grow an extra method
  without disturbing the others, which is exactly what [IEventUIService](#ieventuiservice),
  [IRoomUIService](#iroomuiservice) and [ISpeakerUIService](#ispeakeruiservice) did.
- **Where it's used**: implemented by [ActivityService](#activityservice); injected into the organizer
  activity list, detail and create pages (`Pages/Activities/ActivityList.razor.cs`, `Pages/Activities/ActivityDetail.razor.cs`, `Pages/Activities/ActivityCreate.razor.cs`) and into the
  anonymous [PublicActivityList](#publicactivitylist)
  (`Pages/Public/Activities/PublicActivityList.razor.cs`). Note that the *same* contract serves both audiences:
  the public page adds an `EventId` filter for the current or next published event, and the API itself
  limits a non-privileged caller to published events.

### PrerenderLookupBudget

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Common` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Common/PrerenderLookupBudget.cs` · Level 4 · internal static class (page helper)

- **What it is**: the time budget a page's lookup gets during the server pre-render: the events lookup, and on
  the session list the speakers and rooms lookups too. The class doc states the problem it solves: the lookups are otherwise bounded only by the API client's
  90-second `HttpClient.Timeout` (the Blazor web host takes the resilience handler off `APIClient`) and the
  shared read retry, so during a Conference outage a first visit could wait a minute or more for the server
  to answer the page. The pre-render gives up after `Budget` and renders without the lookup's data; the interactive
  render runs the lookup again.
- **Depends on**: [`Result`](group-01-result-error-handling.md#result) and `Error.Unexpected`,
  and [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor) for its
  `TimeoutErrorCode` constant (`"Http.Timeout"`). Externals: the BCL
  `TimeProvider` (the clock the budget's `CancellationTokenSource` runs on) and `Task.WaitAsync`.
- **Concept introduced, a pre-render that answers fast instead of waiting out a transport timeout.** A
  server pre-render blocks the first byte of the page on every lookup it awaits, so a slow dependency turns
  into a blank browser tab, not a spinner. This helper bounds only that pass: the interactive render, which
  can show a loading state, keeps the full client timeout and retry. `[Rubric §29, Resilience]` assesses
  whether a dependency outage degrades the experience rather than stalling it: here each bounded lookup
  gives up after five seconds and the page renders without it. The timeout is also worded like any other: `TimedOut<T>`
  reuses the HTTP client's own timeout code and text, so the grid's
  error mapping treats a budget expiry and a real client timeout the same way. [ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html)
  is the render-mode policy that makes a pre-render pass exist in the first place.
- **Walkthrough**
  - `Budget`: `TimeSpan.FromSeconds(5)`, a `static readonly` field, so every lookup bounded
    through this helper shares one number.
  - `TimedOut<T>()`: returns `Result.Failure<T>` carrying `Error.Unexpected` with
    `HttpResultExecutor.TimeoutErrorCode`, the text "The request timed out before the server responded."
    and `nameof(PrerenderLookupBudget)` as the source.
  - `RunAsync<T>(bounded, timeProvider, lookup)`: null-guards `lookup`. When
    `bounded` is false it runs the lookup with `CancellationToken.None` and returns its result unchanged. Otherwise it creates a `CancellationTokenSource(Budget, timeProvider)`, passes
    its token to the lookup, and also applies `WaitAsync(budget.Token)` to the returned task,
    because a lookup that shares an in-flight fetch may not observe the token itself. An
    `OperationCanceledException` is caught only when the budget's own source fired (`when
    (budget.IsCancellationRequested)`), so a cancellation from anywhere else still propagates, and
    the caught case answers `TimedOut<T>()`.
- **Why it's built this way**: the budget runs on an injected `TimeProvider` rather than a bare
  `TimeSpan` overload, so a test can advance a fake clock past five seconds instead of sleeping. Passing
  `bounded` as a parameter (rather than reading the render mode inside) keeps the helper independent of any
  component and lets each caller decide what "pre-render" means for it.
- **Where it's used**: three callers.
  [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) passes `!RendererInfo.IsInteractive`
  and `EventLookupService.GetAllAsync`
  (`.../Pages/Common/EventFilteredListPageBase.cs`), and
  [`PublicSessionEventCatalog`](#publicsessioneventcatalog) passes its own `prerendering` flag and an
  `eventService.GetAllAsync(includeChildren: true, ...)` lambda
  (`.../Pages/Public/Sessions/PublicSessionEventCatalog.cs`); it bounds the events read alone, not the
  speaker lookup that runs beside it. Both record the returned `Errors` so a page that fails closed can
  surface the timeout wording. [`SessionList`](#sessionlist) bounds its speakers and rooms lookups the same
  way (`.../Pages/Sessions/SessionList.razor.cs`); a failure there only leaves speaker names out or shows a
  dash for the room.
- **Caveats / not-in-source**: the class is `internal`, so it is not available outside
  `MMCA.ADC.Conference.UI`.

### PartnerService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Partners/PartnerService.cs` · Level 6 · class (sealed)

- **What it is**: the concrete HTTP service for the `partners` resource, a body-less class that inherits
  every CRUD method from the shared base and supplies only the endpoint name.
  It implements [IPartnerUIService](#ipartneruiservice).
- **Depends on**:
  [EntityServiceBase<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  as its base, [ITokenStorageService](group-15-common-ui-framework.md#itokenstorageservice),
  [PartnerDTO](group-17-conference-domain.md#partnerdto),
  and BCL `IHttpClientFactory`.
- **Concept**: the same four-line concrete UI service as [ActivityService](#activityservice): a primary
  constructor forwards `IHttpClientFactory` and
  [ITokenStorageService](group-15-common-ui-framework.md#itokenstorageservice) plus the literal resource
  name `"partners"` to
  [EntityServiceBase<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  closed over `PartnerDTO` and `PartnerIdentifierType`; the class body is
  empty. See [ActivityService](#activityservice) for the Template Method rubric analysis and the two
  base behaviors (the constant `Idempotency-Key` on create and update, the `If-Match` concurrency header on update)
  it inherits for free. `[Rubric §2, Design Patterns]`, `[Rubric §15, Best Practices and Code Quality]`.
- **Walkthrough**: no members. The whole class is the base call carrying the resource root `"partners"`
  and the declaration that it satisfies [IPartnerUIService](#ipartneruiservice).
- **Why it's built this way**: the endpoint name is the only thing that varies for a plain CRUD
  aggregate, so the concrete class carries exactly that and nothing else. `sealed`
  closes the leaf.
- **Where it's used**: never named in DI by hand. Because it is an `IEntityService<,>` implementation in
  the Conference UI assembly, the same assembly scan inside `AddUIModule<ConferenceUIModule>()`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`) registers it
  under its implemented interfaces with a scoped lifetime, which
  is what makes [IPartnerUIService](#ipartneruiservice) resolvable in [PartnerCreate](#partnercreate)
  (`Pages/Partners/PartnerCreate.razor.cs`), [PartnerDetail](#partnerdetail)
  (`Pages/Partners/PartnerDetail.razor.cs`), [PartnerList](#partnerlist)
  (`Pages/Partners/PartnerList.razor.cs`), and [ADCHome](#adchome) (`Pages/Home/ADCHome.razor.cs`).

### QuestionService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Questions/QuestionService.cs` · Level 6 · class (sealed)

- **What it is**: a body-less concrete CRUD service for the `questions` WebAPI resource. It extends
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  over [`QuestionDTO`](group-17-conference-domain.md#questiondto) and `QuestionIdentifierType`, passes the
  resource name to the base constructor, and implements the equally empty
  [`IQuestionUIService`](#iquestionuiservice), inheriting the entire CRUD implementation with no added
  code.
- **Depends on**:
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`QuestionDTO`](group-17-conference-domain.md#questiondto);
  [`IQuestionUIService`](#iquestionuiservice); BCL `IHttpClientFactory`.
- **Concept**: the thin-leaf CRUD service taught at [`ActivityService`](#activityservice), over a
  different resource. `[Rubric §2, Design Patterns]`, `[Rubric §15, Best Practices & Code Quality]`.
- **Walkthrough**: a primary-constructor class whose base call is the only content: `EntityServiceBase<QuestionDTO, QuestionIdentifierType>("questions",
  httpClientFactory, tokenStorageService)`, with an empty body.
- **Why it's built this way**: questions need nothing beyond CRUD in the UI, so an empty subclass is the
  smallest concrete type that still gives DI a binding for
  [`IQuestionUIService`](#iquestionuiservice) and keeps the resource name in exactly one place.
- **Where it's used**: picked up automatically by the assembly scan inside
  `AddUIModule<ConferenceUIModule>()`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`), so no explicit
  `AddScoped` line exists for it. Injected as [`IQuestionUIService`](#iquestionuiservice) into
  [`QuestionList`](#questionlist) (`Pages/Questions/QuestionList.razor.cs`),
  [`QuestionDetail`](#questiondetail) (`Pages/Questions/QuestionDetail.razor.cs`),
  [`QuestionCreate`](#questioncreate) (`Pages/Questions/QuestionCreate.razor.cs`),
  [`OrganizerEventFeedback`](#organizereventfeedback)
  (`Pages/Feedback/OrganizerEventFeedback.razor.cs`) and
  [`OrganizerSessionFeedback`](#organizersessionfeedback)
  (`Pages/Feedback/OrganizerSessionFeedback.razor.cs`), where the question text labels each captured
  answer, and into [`SpeakerDetailLookupService`](#speakerdetaillookupservice).

### RoomService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Rooms/RoomService.cs` · Level 6 · class (sealed)

- **What it is**: the concrete Room CRUD service. It extends
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  over `"rooms"` but **overrides `AddAsync`** to reshape the create payload, adds the parent-scoped
  `DeleteAsync(roomId, eventId)` declared by [`IRoomUIService`](#iroomuiservice), and implements that
  contract's check-in-code read and rotate.
- **Depends on**:
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype),
  its `Endpoint` property and `SendGetAsync`; both `SendRequestAsync` overloads and
  `NewIdempotencyKey()`, inherited from
  [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`RoomDTO`](group-17-conference-domain.md#roomdto) and
  [`RoomCheckInCodeDTO`](group-17-conference-domain.md#roomcheckincodedto);
  [`IRoomUIService`](#iroomuiservice); [`Result`](group-01-result-error-handling.md#result); the
  `RoomIdentifierType` / `EventIdentifierType` aliases; BCL `CultureInfo.InvariantCulture`.
- **Concept**: cross-reference the thin-leaf CRUD pattern at [`ActivityService`](#activityservice) for
  the inherited half. Three things make `RoomService` more than a four-liner.
  1. It **overrides** the base's `virtual AddAsync` because the create
     endpoint's contract record `AddRoomRequest` binds a nullable `RoomIdentifierType? RoomId` property,
     not the DTO's `Id`
     (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/RoomsController.cs`). The override therefore posts an anonymous body that remaps the
     DTO id into `RoomId` alongside the remaining room fields, sending a default
     id as `null` so the handler allocates one instead of treating an explicit `0` as a client-chosen id, while still routing through the base `SendRequestAsync` so it keeps the
     Polly retry and the Result conversion. Like the base `AddAsync`, it
     passes `idempotencyKey: NewIdempotencyKey()`; the comment in
     the method gives the reason: the endpoint is `[Idempotent]`
     and the server allocates the id, so without a key a create is never retried after a lost response
     and a manual retry lands a second room. The override is a plain `Task`-returning method that returns
     the base call's task directly rather than an `async` method that awaits it.
     `[Rubric §9, API & Contract Design]` (assesses whether the client honors the server's request
     contract rather than assuming DTO/request symmetry).
  2. It adds a delete that also sends the owning event's id, which the `DELETE Rooms/{id}` endpoint requires.
  3. It reaches the room's check-in-code sub-resource, served by
     [`RoomCheckInCodesController`](group-20-conference-api-grpc.md#roomcheckincodescontroller)
     (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/RoomCheckInCodesController.cs`).
     The rotate endpoint is also `[Idempotent]`, so the rotate
     call carries a fresh key as well.
- **Walkthrough**
  - `AddAsync(dto, ct)` override: guards a null DTO, then returns
    `SendRequestAsync<RoomDTO>` posting the anonymous object
    `{ RoomId = dto.Id == default ? (RoomIdentifierType?)null : dto.Id, dto.EventId, dto.Name, dto.Sort, dto.Capacity, dto.Floor, dto.Location, dto.AccessibilityInfo }`
    to `Endpoint`, with a new idempotency key.
  - `DeleteAsync(roomId, eventId, ct)`: builds
    `{Endpoint}/{roomId}?eventId={eventId}` with `string.Create(CultureInfo.InvariantCulture, ...)` so
    the ids format culture-stably, and dispatches it through the valueless `SendRequestAsync`, returning the [`Result`](group-01-result-error-handling.md#result) the base produces.
  - `GetCheckInCodeAsync(roomId, ct)`: a `SendGetAsync<RoomCheckInCodeDTO>`
    of `{Endpoint}/{roomId}/check-in-code`, built culture-invariantly.
  - `RotateCheckInCodeAsync(roomId, eventId, ct)`: a body-less
    `PostAsync` (`content: null`) to `{Endpoint}/{roomId}/check-in-code?eventId={eventId}` through `SendRequestAsync<RoomCheckInCodeDTO>`, with a new idempotency key.
- **Why it's built this way**: the create-payload remap keeps the UI honest about the server's
  `AddRoomRequest` shape, the parent-scoped delete and rotate exist because rooms belong to an event and
  those endpoints bind the parent id as a query argument, and every write that the server marks
  `[Idempotent]` carries a key so a retry is replayed instead of re-executed.
- **Where it's used**: registered by the `AddUIModule<ConferenceUIModule>()` entity-service scan
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`) and injected as
  [`IRoomUIService`](#iroomuiservice) into [`RoomList`](#roomlist) (`Pages/Rooms/RoomList.razor.cs`),
  [`RoomDetail`](#roomdetail) (`Pages/Rooms/RoomDetail.razor.cs`, which also reads and rotates the
  check-in code), [`RoomCreate`](#roomcreate) (`Pages/Rooms/RoomCreate.razor.cs`),
  [`SessionList`](#sessionlist) (`Pages/Sessions/SessionList.razor.cs`),
  [`SessionCreate`](#sessioncreate) (`Pages/Sessions/SessionCreate.razor.cs`),
  [`SessionDetail`](#sessiondetail) (`Pages/Sessions/SessionDetail.razor.cs`) and
  [`PublicSessionDetail`](#publicsessiondetail)
  (`Pages/Public/Sessions/PublicSessionDetail.razor.cs`) for room wayfinding, and taken as a
  constructor parameter by [`SessionLookups`](#sessionlookups) (`Pages/Sessions/SessionLookups.cs`).

### QuestionUIServiceExtensions

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Questions/QuestionUIServiceExtensions.cs` · Level 5 · static class (extension methods)

- **What it is**: one extension method on [`IQuestionUIService`](#iquestionuiservice),
  `GetAllForEntityAsync`, that reads **every** question of one owning entity type (for example `"Event"`
  or `"Session"`), in display order, without silent truncation.
- **Depends on**: [`IQuestionUIService`](#iquestionuiservice) (its `GetPagedAsync` read);
  [`PagedReadAll`](group-15-common-ui-framework.md#pagedreadall) for the paging loop;
  [`QuestionDTO`](group-17-conference-domain.md#questiondto),
  [`PagedCollectionResult<T>`](group-01-result-error-handling.md#pagedcollectionresultt),
  [`PaginationMetadata`](group-01-result-error-handling.md#paginationmetadata) and
  [`Result`](group-01-result-error-handling.md#result). No Blazor.
- **Concept**: paging to exhaustion behind a bounded loop is taught at
  [`PagedReadAll`](group-15-common-ui-framework.md#pagedreadall); this type is the question-specific
  adapter onto it. The doc comment states the reason in one line:
  a single page read would truncate in silence because the API clamps the page size, and the shared
  pager fails with `PagedReadAll.TruncatedCode` rather than returning a partial list when its runaway
  guard stops the read.
  `[Rubric §12, Performance & Scalability]` (assesses whether an unbounded read is actually bounded):
  the loop asks for `PagedReadAll.PageSize = 500` rows per request and stops after at most 40 pages
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/PagedReadAll.cs`).
  `[Rubric §19, State Management & Data Flow]` (assesses whether data reaches the screen complete or
  visibly failed): a page failure is passed through unchanged, and a read the guard stops is a named
  `PagedReadAll.Truncated` failure rather than a short list.
- **Walkthrough**
  - `GetAllForEntityAsync(this IQuestionUIService questions, string questionEntity, CancellationToken)` guards the service argument, then builds the single
    server filter `QuestionEntity equals <questionEntity>` with an ordinal comparer.
  - It hands `PagedReadAll.ReadAllAsync` a page-fetch lambda that calls
    `GetPagedAsync(filters, pageNumber, PagedReadAll.PageSize, "Sort", "asc", ...)`, so
    questions come back in their display order rather than insertion order.
  - `GetPagedAsync` answers a rows-plus-total pair, while the pager reads the total off
    [`PaginationMetadata`](group-01-result-error-handling.md#paginationmetadata), so the lambda adapts
    one to the other: on success it wraps `rows.Items` in a
    [`PagedCollectionResult<T>`](group-01-result-error-handling.md#pagedcollectionresultt) whose metadata
    carries `rows.TotalItems`; on failure it forwards `page.Errors`.
- **Why it's built this way**: a feedback report is one of the few screens where a missing row is worse
  than a slow load, and both organizer reports need the same notion of "all questions". Putting the
  adapter on the service interface as an extension keeps that notion in one place, and delegating the
  loop to the shared pager keeps the stop conditions identical to every other read that goes through it. The
  filter-as-operator-plus-value shape is the client data-access contract of
  `Website/docs-src/adr/094-client-entity-data-access.md`: the caller never touches `HttpClient`, only the
  typed `I*UIService`.
- **Where it's used**: [`OrganizerEventFeedback`](#organizereventfeedback)
  (`Pages/Feedback/OrganizerEventFeedback.razor.cs`, with `"Event"`) and
  [`OrganizerSessionFeedback`](#organizersessionfeedback)
  (`Pages/Feedback/OrganizerSessionFeedback.razor.cs`, with `"Session"`).

### SessionSelectionService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Sessions.Selection` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Sessions/Selection/SessionSelectionService.cs` · Level 5 · class (sealed)

- **What it is**: the HTTP service behind the organizer's session-selection decision-support dashboard.
  It reads the dashboard projection for an event and starts an AI scoring run over that event's sessions. It extends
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
- **Concept introduced, retry follows replay safety (not the verb), and 202 is an answer.** This class
  shows that a POST can sit under the same retry policy as a GET once a replay is known to be harmless.
  - `GetDashboardAsync` is a read and goes through the inherited `SendRequestAsync<T>` helper, which creates the request client, runs the call inside the
    shared Polly `RetryPolicy` and reads the body
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs`).
  - `ScoreSessionsAsync` is a POST, and it **also** runs under `RetryPolicy`. The inline comment states why that is safe: the trigger only schedules the pass, and a replay is cheap and
    self-deduplicating because the pass takes a per-event claim and skips sessions scored since the request. The
    server endpoint records the same reasoning on its `[NonIdempotent(...)]` attribute
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionSelectionController.cs`).
    The client mints one idempotency key per click with `NewIdempotencyKey()` and builds the client with
    `CreateRequestClientAsync(...)`, which, per the comment, is what lets the policy resend a POST whose response was lost rather than
    only one that never left the client.
    `[Rubric §29, Resilience & Business Continuity]` (assesses whether retry is applied only where the
    operation can safely be repeated): here the replay safety is argued on both sides of the wire rather
    than assumed from the HTTP verb.
  The second idea is the **202 Accepted** path. Scoring runs in the background, so the endpoint
  answers 202 with no body. A body-less 2xx would look like a failure to
  [`ProblemDetailsResultReader`](group-08-auth.md#problemdetailsresultreader), which is also why this
  method is built by hand on [`HttpResultExecutor`](group-15-common-ui-framework.md#httpresultexecutor)
  rather than through `SendRequestAsync` (as the inline comment says). The status is
  checked **before** the reader is reached and answered with a sentinel
  [`ScoreEventSessionsResultDTO`](group-17-conference-domain.md#scoreeventsessionsresultdto) carrying
  `SessionsScored = -1`. That sentinel is not a magic number left
  for the reader to guess: the page turns it into a polling session rather than a finished-run report.
  `[Rubric §9, API & Contract Design]` (assesses whether an asynchronous operation is represented
  honestly at the boundary rather than being made to look synchronous).
- **Walkthrough**
  - `GetDashboardAsync(eventId, ct)`: expression-bodied, it returns
    the `SendRequestAsync<`[`SessionSelectionDashboardDTO`](group-17-conference-domain.md#sessionselectiondashboarddto)`>`
    task directly. The lambda builds `sessionselection/dashboard/{eventId}` with
    `string.Create(CultureInfo.InvariantCulture, ...)` and returns the `GetAsync` task;
    client creation, retry and body reading all live in the base helper.
  - `ScoreSessionsAsync(eventId, ct)`: also expression-bodied,
    returning the `HttpResultExecutor.ExecuteAsync` task. Inside it creates a client carrying a
    fresh idempotency key, builds `sessionselection/score/{eventId}`, POSTs with no body
    through the retry policy, takes the 202 short-circuit described above, and
    otherwise reads the body with `ProblemDetailsResultReader.ReadAsync`.
- **Why it's built this way**: decision support is a projection plus a long-running job, neither of which
  is CRUD, so the service sits on the authenticated base and spells out both calls. The read reuses the
  base helper because nothing about it is special; the trigger is hand-built only because its 202 has no
  body. Keeping the 202 branch inside the service means the page never sees an HTTP status code, only a
  typed result it can branch on. The typed-service shape is the client data-access contract of
  `Website/docs-src/adr/094-client-entity-data-access.md`.
- **Where it's used**: registered explicitly as
  [`ISessionSelectionUIService`](#isessionselectionuiservice) at
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`, and injected
  into [`SessionSelectionDashboard`](#sessionselectiondashboard)
  (`Pages/Sessions/Selection/SessionSelectionDashboard.razor.cs`), which loads the projection, starts a run and branches on the `SessionsScored == -1` sentinel.
  [`ScorePollSession`](#scorepollsession) then re-reads the dashboard while the run proceeds
  (`Pages/Sessions/Selection/ScorePollSession.cs`). Covered by `SessionSelectionServiceTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Services/SessionSelectionServiceTests.cs`).
- **Caveats / not-in-source**: the retry behavior for a lost response depends on how the shared
  `RetryPolicy` treats a request carrying an idempotency key, which lives in
  [`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase), not here. The
  `-1` sentinel is a convention between this service and its page; it is documented on the interface
  ([`ISessionSelectionUIService`](#isessionselectionuiservice)), not on the DTO.

### SessionService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Sessions/SessionService.cs` · Level 6 · class (sealed)

- **What it is**: a body-less concrete CRUD service for the `sessions` WebAPI resource, extending
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  over [`SessionDTO`](group-17-conference-domain.md#sessiondto) and `SessionIdentifierType`, and
  implementing [`ISessionUIService`](#isessionuiservice).
- **Depends on**:
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`SessionDTO`](group-17-conference-domain.md#sessiondto); [`ISessionUIService`](#isessionuiservice).
- **Concept**: the thin-leaf CRUD service taught at [`ActivityService`](#activityservice), over a
  different resource. `[Rubric §2, Design Patterns]`, `[Rubric §15, Best Practices & Code Quality]`. It is
  worth noticing what this one class carries without knowing it: the base's `GetPagedAsync` builds the
  filter, sort and paging query string, which is exactly the surface
  [`PublicSessionScheduleService`](#publicsessionscheduleservice) composes over for the "My Schedule"
  `Id IN (...)` scope.
- **Walkthrough**: a primary-constructor class, base call only:
  `EntityServiceBase<SessionDTO, SessionIdentifierType>("sessions", httpClientFactory,
  tokenStorageService)`, with an empty body.
- **Why it's built this way**: sessions need nothing beyond generic CRUD from the UI's point of view, so
  the empty subclass is enough to give DI a concrete type behind a named interface. The two session reads
  that *are* special, the speaker's own sessions and the offline-first public schedule, live in their own
  services ([`SpeakerDashboardService`](#speakerdashboardservice) and
  [`PublicSessionScheduleService`](#publicsessionscheduleservice)) rather than as overrides here.
- **Where it's used**: registered by the `AddUIModule<ConferenceUIModule>()` scan
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`), and injected
  as [`ISessionUIService`](#isessionuiservice) into [`SessionList`](#sessionlist)
  (`Pages/Sessions/SessionList.razor.cs`), [`SessionDetail`](#sessiondetail)
  (`Pages/Sessions/SessionDetail.razor.cs`), [`SessionCreate`](#sessioncreate)
  (`Pages/Sessions/SessionCreate.razor.cs`), [`PublicSessionDetail`](#publicsessiondetail)
  (`Pages/Public/Sessions/PublicSessionDetail.razor.cs`), [`PublicSpeakerDetail`](#publicspeakerdetail)
  (`Pages/Public/Speakers/PublicSpeakerDetail.razor.cs`), [`SpeakerDetail`](#speakerdetail)
  (`Pages/Speakers/SpeakerDetail.razor.cs`) and
  [`OrganizerSessionFeedback`](#organizersessionfeedback)
  (`Pages/Feedback/OrganizerSessionFeedback.razor.cs`). It is also consumed service-to-service by
  [`PublicSessionScheduleService`](#publicsessionscheduleservice)
  (`Services/Public/PublicSessionScheduleService.cs`), which is how the public schedule reaches the API.

### ActivityService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Activities/ActivityService.cs` · Level 6 · class (sealed)

- **What it is**: the concrete HTTP service for the `activities` resource, a body-less class that
  inherits every CRUD method from the shared base and supplies only the endpoint name. It implements [`IActivityUIService`](#iactivityuiservice).
- **Depends on**:
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  as its base (from `MMCA.Common.UI.Services.Api`);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice) (from
  `MMCA.Common.UI.Services.Auth.Tokens`);
  [`ActivityDTO`](group-17-conference-domain.md#activitydto); BCL `IHttpClientFactory`.
- **Concept introduced, the four-line concrete UI service (Template Method with a supplied endpoint).**
  The primary constructor forwards `IHttpClientFactory` and
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice) plus the literal
  resource name `"activities"` to
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  closed over [`ActivityDTO`](group-17-conference-domain.md#activitydto) and `ActivityIdentifierType`; the class body is empty. Everything a page calls
  (`GetAllAsync`, `GetPagedAsync`, `GetByIdAsync`, `GetAllForLookupAsync`, `AddAsync`, `UpdateAsync`,
  `DeleteAsync`) lives on the base
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/EntityServiceBase.cs`),
  along with the auth, the Polly retry, the conditional-write header and the Result
  conversion. Two base behaviors are worth knowing here, because the leaf inherits them for free: a
  create or an update attaches a fresh `Idempotency-Key` held constant across retries, and an update also
  sends the DTO's concurrency token as `If-Match` (ADR-035). `[Rubric §2, Design Patterns]` (assesses whether a shared
  algorithm is factored once and specialized by leaves; the base owns the CRUD algorithm and the leaf
  supplies the resource name, a textbook Template Method) and `[Rubric §15, Best Practices & Code Quality]` (assesses
  the cost of one more like-for-like feature; a new plain-CRUD resource costs one tiny class).
- **Walkthrough**: no members. The whole class is the base call carrying the resource root `"activities"`
  and the declaration that it satisfies [`IActivityUIService`](#iactivityuiservice). The doc comment says only that it provides standard CRUD.
- **Why it's built this way**: the endpoint name is the only thing that varies for a plain CRUD
  aggregate, so the concrete class carries exactly that and nothing else. `sealed` closes the leaf: specialization belongs on the interface or in the base, not
  in a subclass of a subclass.
- **Where it's used**: never named in DI by hand. Because it is an `IEntityService<,>` implementation in
  the Conference UI assembly, the assembly scan inside `AddUIModule<ConferenceUIModule>()` registers it
  under its implemented interfaces (`ScanRegistration.ImplementedInterfaces`) with a scoped lifetime
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs` calling
  `MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`), which is what makes
  [`IActivityUIService`](#iactivityuiservice) resolvable in [`ActivityList`](#activitylist)
  (`Pages/Activities/ActivityList.razor.cs`), [`ActivityDetail`](#activitydetail)
  (`Pages/Activities/ActivityDetail.razor.cs`), [`ActivityCreate`](#activitycreate)
  (`Pages/Activities/ActivityCreate.razor.cs`) and [`PublicActivityList`](#publicactivitylist)
  (`Pages/Public/Activities/PublicActivityList.razor.cs`).

### EventFilteredListPageBase<TDto>
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Common` · `MMCA.ADC.Conference.UI/Pages/Common/EventFilteredListPageBase.cs` · Level 9 · class (abstract, generic)

- **What it is**: the base class for Conference list pages whose rows are scoped to a single conference event (seven pages derive from it; the public session, sponsor and activity lists resolve their event themselves). It adds three things on top of the framework's grid base: the event lookup, a persisted `eventId` filter, and the default (current or next) event resolution. A derived page supplies only what differs: how it saves and restores its own filters, and what it reloads when the scope changes.
- **Depends on**: [DataGridListPageBase<TDto>](group-15-common-ui-framework.md#datagridlistpagebasetdto) (its base), [IEventLookupService](#ieventlookupservice) and its [EventInfo](#eventinfo) record (injected), [PrerenderLookupBudget](#prerenderlookupbudget), [CurrentEventSelector](group-17-conference-domain.md#currenteventselector), the framework `Error` type from `MMCA.Common.Shared.Abstractions`, and the `EventIdentifierType` alias. Externals: `Microsoft.AspNetCore.Components` for `[Inject]` and `RendererInfo`, `System.Globalization.CultureInfo`, and an injected `TimeProvider` that is the clock for both the default-event computation and the pre-render lookup budget.
- **Concept introduced: layering an application-vocabulary base on a framework base.** [Rubric §3, Clean Architecture] assesses whether abstractions sit at the layer that owns their vocabulary. The class remark makes the call in one sentence: "conference event" is domain vocabulary, not framework vocabulary, so this does not belong in MMCA.Common alongside the grid plumbing it builds on. The result is a two-layer inheritance chain where each layer owns exactly the concepts of its own repository, so the grid plumbing in [DataGridListPageBase<TDto>](group-15-common-ui-framework.md#datagridlistpagebasetdto) is shared with every application while this class stays in ADC.
  The second idea is **prerender-truthful interactivity**, and it is worth reading in full because it is a non-obvious correctness rule rather than a preference. `CanRenderEventPicker` gates the picker on `RendererInfo.IsInteractive && Events is { Count: > 1 }`, and the remark above it explains: the SSR prerender pass resolves the events server-side and would happily paint a fully formed picker, dropdown and clear button included, into static HTML. Nothing is wired to it until the interactive runtime attaches, which under `InteractiveAuto`'s WebAssembly leg is a whole runtime boot later, and every click landing in that window is swallowed with no feedback, leaving the list silently on the default event the prerender chose. Rendering the picker only once the component is interactive turns "the picker is on screen" into a truthful signal that a choice will be honored, for a reader and for an E2E wait alike. The same pre-render pass also bounds its event lookup through [PrerenderLookupBudget](#prerenderlookupbudget), so a Conference outage answers the first visit in seconds rather than after the client timeout. [Rubric §22, Responsive and Cross-Browser/Device] and [Rubric §24, Forms, Validation and UX Safety] both land on the picker gate, and [ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html) is the render-mode policy it implements.
- **Walkthrough**:
  - **Injected state**: the `IEventLookupService` and the `TimeProvider`, then `Events` (the id-to-`EventInfo` dictionary, `null` when the lookup failed), `SelectedEventId` (`null` meaning "all events"), `EventFilterResolved` (true once the scope is decided, whether restored or computed), `EventsLoadFailed` (so a page that must fail closed can branch rather than silently querying unscoped), `EventsLoadErrors` (the failed lookup's errors, empty otherwise, so such a page can answer its fetch with that failure and let the grid word it with the mapped HTTP text instead of a generic load error), and `EventsLoadTask`, the in-flight load. Every setter is `private`, so the base owns all transitions.
  - **`EventFilterIsUserControlled`**: `virtual`, default `true`. It answers "does the reader pick the event themselves", which is what makes the choice worth persisting and worth restoring. [PublicSpeakerList](#publicspeakerlist) overrides it with a role check rather than a constant, so the same page is user-controlled for a privileged reader and locked to the computed event for everyone else.
  - **`CanRenderEventPicker` and `EventPickerOptions`**: the gate described above, and the ordered option list derived from it. Iterating `EventPickerOptions` instead of `Events` keeps every page's picker on one ordering (`OrderBy(e => e.StartDate)`) and keeps the markup free of the null handling the gate already did.
  - **The three extension points**: `ReloadForEventFilterAsync()` is `abstract`, so a page cannot forget to reload; `SavePageFilters` / `RestorePageFilters` are `virtual` no-ops for page-specific values (search text, status dropdowns); `OnEventsLoadingAsync()` is a `virtual` hook for work that must run *before* the events are fetched, such as resolving whether the reader is privileged.
  - **`SaveFilters` / `RestoreFilters`**: both are `sealed override`, which is the load-bearing detail. The base takes over the framework's two filter hooks, calls the page's hook first, then owns the `eventId` entry itself, so no derived page can accidentally drop the event scope from persisted state. It is saved only when the reader controls the filter and the scope is resolved. The saved value is either the invariant-formatted id or the literal `"all"`, and the comment states why the literal exists: it distinguishes an explicit clear from no saved state, which would apply the default instead. Restore handles the three cases (absent, `"all"`, parseable id) and sets `EventFilterResolved` only in the latter two.
  - **`OnInitializedAsync` and `BeginEventsLoad`**: initialization is a non-async override that starts the load *before any await* and returns `EventsLoadTask` itself, so the caller awaits it with no extra state machine. `BeginEventsLoad()` is exposed separately so a derived page can start the event load, run its own non-event work concurrently, and only then await `EventsLoadTask`.
  - **`LoadEventsAndResolveDefaultAsync`**: the hook, then the lookup run through `PrerenderLookupBudget.RunAsync(!RendererInfo.IsInteractive, TimeProvider, EventLookupService.GetAllAsync)`, so it is bounded only during the pre-render, with the `Result` unwrapped by `TryGetValue` (see the primer on the Result pattern), then `ResolveDefaultEventFilter()`. A failure is non-fatal by design: the picker stays hidden and the default filter stays unset, and the failure is remembered in `EventsLoadFailed` and `EventsLoadErrors`; a success clears both. A pre-render budget expiry arrives here as an ordinary failed lookup carrying the timeout error. The method is documented as callable again, so a retry button heals a transient lookup failure.
  - **`ResolveDefaultEventFilter`**: the precedence rule, stated in its comment and encoded in one condition. A restored id that still exists wins; a dangling one falls back to the computed default; and a page with a locked scope is *always* pinned to the computed current or next event, which is what stops a stale saved id from surviving an override of `EventFilterIsUserControlled`. The computation delegates to `CurrentEventSelector.SelectCurrentOrNext` over `Events.Values` with `TimeProvider.GetUtcNow().UtcDateTime` as "now", the same selector the landing page uses (which first drops unpublished events, a filter this base does not apply), so "which event is current" has one implementation across the module and a test can pin the clock through the injected `TimeProvider`.
  - **`WaitForEventsAsync` and `OnBeforeFetchAsync`**: `WaitForEventsAsync` returns the load task or `Task.CompletedTask`. The base overrides the framework's `OnBeforeFetchAsync` hook (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.PagedLoad.cs`) to return it, so every fetch the framework base runs (the grid loaders and each `MobilePageFetcher` delegate) waits for the event load before its filter callback reads the selected event. The grid's first `ServerData` call can race ahead of initialization completing, which is why the task is kept in the `EventsLoadTask` property rather than a local, and why a derived page that routes its fetches through the framework base need not await it by hand before a fetch.
  - **`ApplyEventFilter`**: adds `EventId` as an `("equals", value)` pair to the outgoing filter dictionary, and only when an event is selected, so "all events" is the absence of a filter rather than a sentinel.
  - **`OnEventFilterChanged`**: bound to the picker's `ValueChanged`. It sets the id, marks the scope resolved, and returns the page's `ReloadForEventFilterAsync()` task (a non-async method). A `null` value clears the scope.
  - **`GetEventName` / `SelectedEventName`**: display helpers that degrade rather than throw, falling back to the raw id and to an empty string respectively when the lookup has nothing.
- **Why it's built this way**: [Rubric §19, State Management and Data Flow] is the through-line. There is one scope variable, one place that decides its default, one place that persists it, one place that reloads on change, and one place that makes every fetch wait for it, and the `sealed override` on the two persistence hooks is what keeps it that way as pages are added. [Rubric §11, Security] shows up in the `EventsLoadFailed` flag: a public reader whose lookup failed must not fall through to an unscoped query, so the flag exists specifically to let such a page fail closed, which [PublicSpeakerList](#publicspeakerlist) does through its `ScopeUnresolvedForPublicReader()` check, answering its fetch with `EventsLoadErrors`. [Rubric §15, Best Practices & Code Quality]: seven list pages share this, and an organizer page's event handling is three overrides plus one `ApplyEventFilter` call.
- **Where it's used**: seven Conference list pages derive from it, each pairing an `@inherits` directive with a partial class: [SponsorList](#sponsorlist) (`MMCA.ADC.Conference.UI/Pages/Sponsors/SponsorList.razor.cs`), [PartnerList](#partnerlist) (`Pages/Partners/PartnerList.razor.cs`), [SpeakerList](#speakerlist) (`Pages/Speakers/SpeakerList.razor.cs`), [RoomList](#roomlist) (`Pages/Rooms/RoomList.razor.cs`), [ActivityList](#activitylist) (`Pages/Activities/ActivityList.razor.cs`), [SessionList](#sessionlist) (`Pages/Sessions/SessionList.razor.cs`), and [PublicSpeakerList](#publicspeakerlist) (`Pages/Public/Speakers/PublicSpeakerList.razor.cs`). The six organizer pages share one shape (`SavePageFilters`/`RestorePageFilters`, `ReloadForEventFilterAsync => ReloadActiveLayoutAsync()`, `ApplyEventFilter(filters)` inside their filter callback) and rely on `OnBeforeFetchAsync` for the wait. [SessionList](#sessionlist) also overrides `OnInitializedAsync`: it calls `BeginEventsLoad()`, loads its speaker and room names beside it, and awaits `WaitForEventsAsync()` last. The public page is the variant that exercises every extension point, overriding `EventFilterIsUserControlled`, `OnEventsLoadingAsync`, still awaiting `WaitForEventsAsync()` itself, and re-calling `LoadEventsAndResolveDefaultAsync()` on retry. Its tests are `EventFilteredListPageBaseTests` and `EventFilteredListPagePrerenderTests` under `MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Common/`.

### ISponsorUIService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Sponsors/ISponsorUIService.cs` · Level 4 · interface

- **What it is**: the UI-service contract for the `sponsors` REST resource, an empty marker over
  [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  bound to [SponsorDTO](group-17-conference-domain.md#sponsordto) and `SponsorIdentifierType`.
- **Depends on**: [IEntityService<TEntityDTO, TIdentifierType>](group-15-common-ui-framework.md#ientityservicetentitydto-tidentifiertype)
  and [SponsorDTO](group-17-conference-domain.md#sponsordto) (from `MMCA.ADC.Conference.Shared.Sponsors`).
- **Concept**: the marker shape taught under [IActivityUIService](#iactivityuiservice); the doc comment repeats the "uses generic CRUD" formula verbatim.
  `[Rubric §15, Best Practices & Code Quality]` is the point worth pausing on: the client data access behind the sponsor admin
  pages, the public sponsor page and the landing page costs one empty interface and one tiny class
  ([SponsorService](#sponsorservice)), because the CRUD algorithm, the auth, the retry and the
  result translation are all inherited. `[Rubric §18, UI Architecture]`.
- **Walkthrough**: no members.
- **Why it's built this way**: sponsor management is plain CRUD from the client's point of view, so the
  contract adds nothing; the named marker exists so the assembly scan inside
  `AddUIModule<ConferenceUIModule>()` can bind a concrete implementation to a name the pages inject
  (`DependencyInjection.cs`).
- **Where it's used**: implemented by [SponsorService](#sponsorservice); injected into
  [SponsorList](#sponsorlist) (`Pages/Sponsors/SponsorList.razor.cs`),
  [SponsorDetail](#sponsordetail) (`Pages/Sponsors/SponsorDetail.razor.cs`),
  [SponsorCreate](#sponsorcreate) (`Pages/Sponsors/SponsorCreate.razor.cs`), the anonymous
  [PublicSponsorList](#publicsponsorlist) (`Pages/Public/Sponsors/PublicSponsorList.razor.cs`) and the
  landing page [ADCHome](#adchome) (`Pages/Home/ADCHome.razor.cs`).

### SponsorService

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Services.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Sponsors/SponsorService.cs` · Level 6 · class (sealed)

- **What it is**: a body-less concrete CRUD service for the `sponsors` WebAPI resource. It extends
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype)
  over [`SponsorDTO`](group-17-conference-domain.md#sponsordto) and `SponsorIdentifierType`, passes the
  resource name to the base constructor, and implements the equally empty
  [`ISponsorUIService`](#isponsoruiservice), inheriting the entire CRUD
  implementation with no added code.
- **Depends on**:
  [`EntityServiceBase<TEntityDTO, TIdentifierType>`](group-15-common-ui-framework.md#entityservicebasetentitydto-tidentifiertype);
  [`ITokenStorageService`](group-15-common-ui-framework.md#itokenstorageservice);
  [`SponsorDTO`](group-17-conference-domain.md#sponsordto);
  [`ISponsorUIService`](#isponsoruiservice); the `SponsorIdentifierType` alias, an `int`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`);
  BCL `IHttpClientFactory`.
- **Concept**: the thin-leaf CRUD service taught at [`ActivityService`](#activityservice), over a
  different resource. `[Rubric §2, Design Patterns]`, `[Rubric §15, Best Practices & Code Quality]` (assesses what a
  new resource costs: here four lines plus an empty interface, with the verbs, retry, auth and error
  translation all inherited).
- **Walkthrough**: a primary-constructor class whose base call is the only content:
  `EntityServiceBase<SponsorDTO, SponsorIdentifierType>("sponsors", httpClientFactory, tokenStorageService)`,
  with an empty body. The base constructor takes only the endpoint, the HTTP client factory and
  the token store, with no UI read cache
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/EntityServiceBase.cs`), so every
  read goes to the API through its `SendGetAsync` helper.
- **Why it's built this way**: sponsors need nothing beyond CRUD in the UI, so an empty subclass is the
  smallest concrete type that still gives DI a binding for
  [`ISponsorUIService`](#isponsoruiservice) and keeps the resource name in exactly one place.
- **Where it's used**: picked up automatically by the assembly scan inside
  `AddUIModule<ConferenceUIModule>()`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/DependencyInjection.cs`), so no
  explicit `AddScoped` line exists for it. Injected as [`ISponsorUIService`](#isponsoruiservice) into
  [`SponsorList`](#sponsorlist) (`Pages/Sponsors/SponsorList.razor.cs`),
  [`SponsorDetail`](#sponsordetail) (`Pages/Sponsors/SponsorDetail.razor.cs`),
  [`SponsorCreate`](#sponsorcreate) (`Pages/Sponsors/SponsorCreate.razor.cs`),
  [`PublicSponsorList`](#publicsponsorlist) (`Pages/Public/Sponsors/PublicSponsorList.razor.cs`) and
  [`ADCHome`](#adchome) (`Pages/Home/ADCHome.razor.cs`).

### OrganizerEventFeedback

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Feedback` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Feedback/OrganizerEventFeedback.razor.cs` · Level 7 · class (Blazor code-behind)

- **What it is**: the organizer's read-and-moderate view of event feedback. It loads every question and
  every answer submitted for one event, groups the answers under their question, averages the rating
  questions, and lets the organizer delete an individual free-text answer after confirming it.
- **Depends on**: [`IOrganizerEventFeedbackUIService`](#iorganizereventfeedbackuiservice),
  [`IQuestionUIService`](#iquestionuiservice) read through the
  [`QuestionUIServiceExtensions`](#questionuiserviceextensions)`.GetAllForEntityAsync` extension,
  [`IEventLookupService`](#ieventlookupservice) returning [`EventInfo`](#eventinfo), and
  [`IToastService`](group-15-common-ui-framework.md#itoastservice); the
  [`QuestionDTO`](group-17-conference-domain.md#questiondto) and
  [`EventQuestionAnswerDTO`](group-17-conference-domain.md#eventquestionanswerdto) shapes;
  [`ConferenceRoutePaths`](#conferenceroutepaths). Externals: Blazor
  `[Parameter]`, MudBlazor (`MudCard`, `MudIconButton`, `BreadcrumbItem`), and from `MMCA.Common.UI` the
  `PageLoadingState`, `DetailLoadStateContent` and `DeleteConfirmation` components (the last held in
  `_deleteAnswerConfirm` and opened through its `ShowAsync`), the
  [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate) enum, and
  [`RatingStars`](group-15-common-ui-framework.md#ratingstars).
- **Concept introduced, the inline page-level error state with a classified Retry.** Like the detail
  pages, this page states a failed load in its body rather than in a toast. It does not derive from
  [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase), so it keeps its own `_loadError`
  string and renders `DetailLoadStateContent` **instead of** the body when the load failed
  (`.../Pages/Feedback/OrganizerEventFeedback.razor`). The distinction is deliberate: a toast
  expires, and a feedback page that silently shows zero responses after a failed fetch reads as "nobody
  answered". A second field, `_loadNotFound`, records whether the error is a missing record
  rather than a failed load: a missing event sets it together with `L["Error.EventNotFound"]`, and the template maps it to `DetailLoadState.NotFound` versus `DetailLoadState.Failed`.
  Only the failed state offers Retry, wired as
  `OnRetry="LoadAsync"`: retrying a fetch can succeed, retrying
  a nonexistent event cannot.
  `[Rubric §19, State Management & Data Flow]` assesses where view state lives and how failure is
  represented: loading, not-found, failed, empty, and populated are distinct rendered states driven by
  `IsLoading`, `_loadError`, `_loadNotFound`, and the two collections.
  `[Rubric §30, Compliance, Privacy & Data Governance]` assesses how data that people supply is governed across its lifecycle:
  answer deletion is the organizer's moderation lever over free-text feedback (BR-53, cited in the type's
  own doc comment), and because the app has no action that restores a deleted answer it sits behind a
  confirmation dialog.
  `[Rubric §23, Front-End Performance & Rendering]`: aggregation happens client-side over one paged
  read of the whole answer set rather than per-question round trips, and a delete re-reads nothing.
- **Concept introduced, loading by route id instead of once per component.** Blazor reuses a page
  instance when a navigation stays on the same route template and only the parameter changes (one
  feedback report straight to another), so `OnInitializedAsync` does not run again. A page that loads
  only there keeps showing the first report under the second report's URL. This page therefore loads in
  `OnParametersSetAsync` and remembers the last id it loaded in the nullable
  `_loadedEventId`: null never equals a route id, so the first render always loads, a new id
  loads again, and a parameter pass with the same id returns `Task.CompletedTask` without a fetch. `[Rubric §25, Navigation & Information Architecture]` assesses whether the URL and what
  the page shows agree: here the route id is the load key, so they do.
- **Walkthrough**
  - The route id arrives already typed as `[Parameter] public EventIdentifierType EventId`, so
    the page passes it straight to the event lookup and feedback calls with no
    string parse step and no separate parsed-id field. The alias names the primitive in one place
    (ADR-048, revisited in ADR-085), but the `{EventId:int}` route constraint repeats it by hand.
  - Every awaited service call takes `LifetimeToken` instead of reading `_cts.Token` directly: reading
    `Token` off a disposed source throws `ObjectDisposedException`, and `Dispose` cancels before it
    disposes, so a load or handler resuming after the user navigated away gets a
    cancelled token and stops through its `OperationCanceledException` path.
  - The synchronous `OnInitialized` only builds breadcrumbs, which do not depend on the
    route id. `OnParametersSetAsync` records the id in `_loadedEventId` and
    returns `LoadAsync()`.
  - `LoadAsync` serves the first load, the load for a changed id, and the Retry action,
    which calls it directly and so is not stopped by the same-id check. It starts by
    resetting `IsLoading`, `_loadError` and `_loadNotFound`. It then resolves the event
    name from the lookup dictionary, flagging a lookup failure as `Error.LoadFailed` and an
    unknown id as not-found, loads **every** event question through
    `QuestionService.GetAllForEntityAsync("Event", ...)`, then loads all answers for the event. That extension filters on `QuestionEntity`, orders by `Sort`, and pages through
    `PagedReadAll` so a form longer than one page is not truncated in silence
    (`.../Services/Questions/QuestionUIServiceExtensions.cs`). The `finally` always clears
    `IsLoading`.
  - Rendering pairs each question with
    `_answers.Where(a => a.QuestionId == question.Id)`. A question whose `QuestionType` is
    `"Rating"` (case-insensitive) parses the answer values to integers, drops the unparseable
    ones, and renders a `RatingStars` at the average with its own `AriaLabel`, plus the average to one
    decimal and the ratings count. Anything else renders each answer as pre-wrapped text
    with a delete icon button carrying an `aria-label` that hands the whole answer to the handler
    (`DeleteAnswerAsync(answer)`). `[Rubric §21, Accessibility]`.
  - `DeleteAnswerAsync` takes the `EventQuestionAnswerDTO` and first asks
    `_deleteAnswerConfirm.ShowAsync(answer.AnswerValue)`, returning untouched when the
    organizer backs out; the dialog is the `DeleteConfirmation` rendered once below the
    cards with its entity type from `L["Answer.EntityName"]`. It then deletes by the route `EventId`
    and `answer.Id` and, on failure, toasts `Snackbar.AnswerDeleteFailed` and stops. On success it drops the
    answer from `_answers` locally and toasts `Snackbar.AnswerDeleted`, and nothing
    more: no re-read follows, because the per-question counts and rating averages are recomputed from
    `_answers` on every render, so the local removal already updates them.
- **Why it's built this way**: the organizer needs one screen that answers "what did attendees say about
  this event", and the aggregate-versus-free-text split follows from the question model itself: ratings
  are only meaningful in aggregate, free text is only meaningful individually (and is the only thing that
  can need moderating).
- **Where it's used**: the `/events/{EventId}/feedback` route
  (Organizer role only), reached from the "view
  feedback" button on [`EventDetail`](#eventdetail), which links through
  `ConferenceRoutePaths.EventFeedbackOrganizer` (`.../Pages/Events/EventDetail.razor`, `.../ConferenceRoutePaths.cs`). The attendee-facing counterpart lives in the Engagement module
  ([`EventFeedback`](group-22-engagement-module.md#eventfeedback)). The reload on a changed id is pinned
  by `NavigatingToAnotherEvent_LoadsThatEventsReport`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Feedback/OrganizerEventFeedbackTests.cs`),
  which also verifies that each id is fetched exactly once.
- **Caveats / not-in-source**: the delete affordance renders only in the non-rating branch, so a rating answer has no moderation button
  on this page. A changed id starts a new load without cancelling one still in flight: both run on the
  same `LifetimeToken` and write the same fields, and nothing in the class orders them.

### OrganizerSessionFeedback

> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Feedback` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Feedback/OrganizerSessionFeedback.razor.cs` · Level 7 · class (Blazor code-behind)

- **What it is**: the session-scoped twin of [`OrganizerEventFeedback`](#organizereventfeedback). Same
  load-group-aggregate-moderate flow, one level down the hierarchy: answers for a single session instead
  of a whole event.
- **Depends on**: [`IOrganizerSessionFeedbackUIService`](#iorganizersessionfeedbackuiservice),
  [`IQuestionUIService`](#iquestionuiservice) read through
  [`QuestionUIServiceExtensions`](#questionuiserviceextensions)`.GetAllForEntityAsync`, and
  [`ISessionUIService`](#isessionuiservice) in place of the event lookup, plus
  [`IToastService`](group-15-common-ui-framework.md#itoastservice) and the `MMCA.Common.UI`
  `DeleteConfirmation` component (`_deleteAnswerConfirm`); the
  [`SessionQuestionAnswerDTO`](group-17-conference-domain.md#sessionquestionanswerdto) and
  [`QuestionDTO`](group-17-conference-domain.md#questiondto) shapes;
  [`ConferenceRoutePaths`](#conferenceroutepaths).
- **Concept introduced**: none new. The page-level error state with its not-found-versus-failed Retry
  split (`_loadNotFound`), the
  rating-versus-text rendering split, the `LifetimeToken` guard, the load keyed on the route
  id, and the confirm-then-remove-locally delete rule are the ones taught in
  [`OrganizerEventFeedback`](#organizereventfeedback).
- **Walkthrough** (only the differences from its twin):
  - The route parameter is typed directly as `[Parameter] public SessionIdentifierType SessionId`, so there is no parse step and no parsed-id field; the id goes straight to the session fetch
    and the feedback calls.
  - `OnInitialized` again only builds breadcrumbs, and `OnParametersSetAsync` compares `SessionId` with `_loadedSessionId` before returning `LoadAsync()`,
    the load that doubles as the Retry action.
  - The title comes from the session itself rather than a lookup dictionary:
    `SessionService.GetByIdAsync(SessionId, false, ...)` with `includeChildren: false`,
    since only `session.Title` is needed.
  - **Failure is classified, not flattened.** The load distinguishes a genuine miss from any other error:
    `sessionResult.IsNotFound()` sets `_loadNotFound`, which chooses
    `L["Error.SessionNotFound"]` and suppresses Retry, while anything else keeps the generic
    `L["Error.LoadFailed"]` with Retry. The event twin
    makes the same split from a dictionary miss rather than from a fetch result.
  - The question filter is `"Session"`, over the same question table that the event page filters on
    `"Event"` (the third `QuestionEntity` value, `"Speaker"`, belongs to neither page).
  - `DeleteAnswerAsync` takes a `SessionQuestionAnswerDTO`, confirms through
    `_deleteAnswerConfirm.ShowAsync(answer.AnswerValue)`, then passes the route session id
    alongside `answer.Id`; on success it removes the answer locally and toasts with no re-read, since the tallies are computed from `_answers` on every render.
  - The template renders the session title as a `MudLink` back to its detail page
    where the event page renders plain text. Both pages end with a back button to their own detail page.
- **Why it's built this way**: session and event feedback are two instances of one questionnaire model,
  so the two pages stay structurally identical rather than sharing a parameterized component. The cost is
  duplication; the benefit is that each page's queries and route contract read literally. The genuinely
  shared part, the paged question read, lives once in the
  [`QuestionUIServiceExtensions`](#questionuiserviceextensions)`.GetAllForEntityAsync` extension over
  `IQuestionUIService` (`.../Services/Questions/QuestionUIServiceExtensions.cs`) rather than being
  duplicated.
- **Where it's used**: the `/sessions/{SessionId}/feedback` route
  (Organizer role only), reached from the Organizer-only "view
  feedback" button on [`SessionDetail`](#sessiondetail) through
  `ConferenceRoutePaths.SessionFeedbackOrganizer`
  (`.../Pages/Sessions/SessionDetail.razor`, `.../ConferenceRoutePaths.cs`). The
  attendee-facing counterpart is [`SessionFeedback`](group-22-engagement-module.md#sessionfeedback). The
  reload on a changed id is pinned by `NavigatingToAnotherSession_LoadsThatSessionsReport`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.UI.Tests/Pages/Feedback/OrganizerSessionFeedbackTests.cs`).

### PublicSponsorList
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sponsors/PublicSponsorList.razor.cs` · Level 9 · class (Blazor code-behind)

- **What it is**: the public sponsor and exhibitor page. It groups the current (or next) event's sponsors by tier, orders them within each tier, and renders them as logo cards. Read-only and anonymous, BR-242 (class doc).
- **Depends on**: [`ISponsorUIService`](#isponsoruiservice) and [`IEventLookupService`](#ieventlookupservice), [`SponsorDTO`](group-17-conference-domain.md#sponsordto) and [`SponsorTier`](group-17-conference-domain.md#sponsortier), [`EventInfo`](#eventinfo) (through the lookup), [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector), and the injected `TimeProvider` that supplies "now" to the selector; MudBlazor and the page's `IStringLocalizer`. Like [`PublicActivityList`](#publicactivitylist) it derives from `ComponentBase` directly.
- **Concept introduced, the deterministic grouped read and the graceful empty state.** Like [`PublicActivityList`](#publicactivitylist), this page is not a data grid: the roster is small and needs a fixed visual hierarchy, so the page fetches one bounded page and shapes it in memory.
  - **Bounded read**: `MaxSponsors = 200` with the reasoning stated on the constant, a conference sells dozens, not thousands. `[Rubric §12, Performance & Scalability]`.
  - **Deterministic order**: sponsors are grouped by tier, tiers ordered ascending because that is package order (Platinum first), and each group ordered by `Sort` then `Name`, so the strip does not depend on insertion order.
  - **Empty state with no dead link**: when the event has no sponsors the page falls back to the sponsorship-packet call to action, and when the event publishes no packet URL that call to action is hidden entirely rather than offering a dead link. `[Rubric §24, Forms, Validation & UX Safety]` and `[Rubric §25, Navigation & Information Architecture]`: a missing value removes an affordance instead of producing a broken one.
  - **The event lookup fails closed; the sponsor fetch fails soft.** A failed event lookup sets `_loadFailed` and returns before any fetch is issued, and the markup hands that flag to `ListNoRecordsContent` with `OnRetry="LoadAsync"`, so the reader gets an error with a retry. The doc on `LoadAsync` states the reason: falling through to a fetch with no event filter would show every edition's sponsors; a *successful* lookup that genuinely finds no current or next event still keeps the unscoped fetch, matching [`PublicSpeakerList`](#publicspeakerlist). A failed sponsor fetch stays non-fatal and leaves the page on its empty state, with the call to action when a packet URL exists. Only `OperationCanceledException` is caught as expected teardown or an InteractiveAuto transition, and the `finally` always clears `_isLoading`. `[Rubric §29, Resilience & Business Continuity]` and `[Rubric §11, Security]` (an audience-scoped read never silently widens).
  - **Only a published event can be featured.** The selector is fed `events.Values.Where(e => e.IsPublished)`: the event lookup is unscoped for staff callers, so it can hold a draft that is live today, and the comment (OBS-7) records why. The server scopes non-privileged callers; this filter closes the same gap for staff.
  - **Disposal-safe token.** Every call passes `LifetimeToken` rather than `_cts.Token`, because reading `Token` off a disposed source throws `ObjectDisposedException`; `Dispose` cancels first, so a late-resuming load gets a cancelled token and stops through the `OperationCanceledException` path.
- **Walkthrough**: `OnInitializedAsync` delegates to `LoadAsync`, which is also the retry target. It resets `_isLoading` and `_loadFailed`, loads the event lookup and stops on the error state when it fails, resolves the current or next event among published events with [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector) passing the three accessors (start date, end date, time zone) explicitly and `TimeProvider.GetUtcNow().UtcDateTime` as the clock, remembers its name and sponsorship packet URL, builds an `EventId equals` filter when an event resolved, fetches one page sorted by `Sort` ascending, and materializes `_tiers` as an ordered list of tier-to-sponsors pairs. `HasSocialLinks` (SP-01) is a static guard that is true when a sponsor has a LinkedIn URL or a Twitter handle, and together with the website URL it decides whether the card's link row renders at all. `TierLabel` localizes each tier name through the page's `IStringLocalizer` with a `Tier.{tier}` key, so the tier enum never reaches the screen untranslated (`[Rubric §27, Internationalization]`). Disposal is the standard cancel-on-disposal pattern over the `CancellationTokenSource`.
- **Why it's built this way**: the sponsor page is a marketing surface with a fixed hierarchy, so it wants deterministic grouping rather than sortable columns, and it must look intentional on an event that has not sold a sponsorship yet.
- **Where it's used**: the `/conference/sponsors` route (matching `ConferenceRoutePaths.PublicSponsors`), reached from the module's navigation item ([`ConferenceUIModule`](#conferenceuimodule)) and the "see all" link on [`ADCHome`](#adchome). The roster it renders is authored by the organizer through the sponsor admin pages in this module.
- **Caveats / not-in-source**: the page relies on the server scoping non-privileged callers to published events (class doc); that scoping is enforced in the Conference API, not here. For staff callers the page adds its own published-only filter.

### PublicActivityList
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Activities/PublicActivityList.razor.cs` · Level 9 · class (Blazor code-behind)

- **What it is**: the public social and networking programme. It lists the current (or next) event's activities (pre-conference party, coffee connect, after-party, closing ceremony) ordered by start time then display order, read-only and anonymous, BR-265 (class doc).
- **Depends on**: [`IActivityUIService`](#iactivityuiservice) and [`IEventLookupService`](#ieventlookupservice), [`ActivityDTO`](group-17-conference-domain.md#activitydto), [`EventInfo`](#eventinfo) (through the lookup), [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector), [`IMapNavigationService`](group-26-device-capability-layer.md#imapnavigationservice), [`IToastService`](group-15-common-ui-framework.md#itoastservice), and the injected `TimeProvider` that supplies "now" to the selector. It derives from `ComponentBase` directly, not from the list-page base.
- **Concept introduced, the bounded, deterministically ordered, single-shot read.** This page is not a data grid, and reading it next to [`PublicEventList`](#publiceventlist) is the clearest way to see when the base class is the wrong tool. An activity programme is a handful of items with a fixed narrative order (chronological), so there is nothing to page, sort or search.
  - **Bounded read**: `MaxActivities = 200` with the reasoning written on the constant, a conference schedules a handful, not thousands. `[Rubric §12, Performance & Scalability]` (assesses that unbounded reads are avoided by design, not by luck).
  - **Deterministic order**: the server is asked for `StartTime` ascending, and the result is re-ordered in memory by `StartTime`, then `SortOrder`, then `Name`. The comment explains the layering: start time is the programme order, sort order breaks ties between activities that start together, and name is the final tiebreak so the list is deterministic rather than dependent on insertion order.
  - **The event lookup fails closed; the activity fetch fails soft.** A failed event lookup sets `_loadFailed` and returns before any fetch is issued, and the markup hands that flag to `ListNoRecordsContent` with `OnRetry="LoadAsync"`, so the reader gets an error with a retry. The doc on `LoadAsync` states the reason: falling through to a fetch with no event filter would list every edition's activities; a *successful* lookup that genuinely finds no current or next event still keeps the unscoped fetch, matching [`PublicSpeakerList`](#publicspeakerlist). The activity page itself stays non-critical: a failed fetch leaves the page on its empty state. Only `OperationCanceledException` is caught as expected teardown or an InteractiveAuto transition, and the `finally` always clears `_isLoading`. `[Rubric §29, Resilience & Business Continuity]` and `[Rubric §11, Security]` (an audience-scoped read never silently widens).
  - **Only a published event can be featured.** The selector is fed `events.Values.Where(e => e.IsPublished)`: the event lookup is unscoped for staff callers, so it can hold a draft that is live today, and the comment (OBS-7) records why the page filters it out. The server already scopes non-privileged callers; this closes the same gap for staff.
  - **Disposal-safe token.** Every call passes `LifetimeToken` instead of reading `_cts.Token` directly, because reading `Token` off a disposed source throws `ObjectDisposedException`; `Dispose` cancels before it disposes, so a load or handler that resumes after the user navigated away gets a cancelled token and exits through the `OperationCanceledException` path.
  - **Culture-aware time rendering**: `FormatTimeRange` formats start and end with `CultureInfo.CurrentCulture` and composes them through a localized `Text.TimeRange` resource, so both the times and the separator follow the viewer's culture. `[Rubric §27, Internationalization]` (assesses that formatting and phrasing are both localized, not just the strings).
  The class doc also draws the domain line that shapes the whole page: activities are not sessions. They carry no room and no speakers, and an activity with its own venue offers the same directions affordance the public event page uses for the conference venue.
- **Walkthrough**
  - `OnInitializedAsync` delegates to `LoadAsync`, which is also the retry target: reset `_isLoading` and `_loadFailed`, load the event lookup and stop on the error state when it fails, resolve the current or next event, among published events only, through [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector)`.SelectCurrentOrNext` with the three accessors (start date, end date, time zone) passed explicitly because the lookup returns [`EventInfo`](#eventinfo) rather than [`EventDTO`](group-17-conference-domain.md#eventdto), and with `TimeProvider.GetUtcNow().UtcDateTime` as the clock, remember its name, build an `EventId equals` filter when one resolved, fetch one bounded page, and materialize the ordered list.
  - `OpenDirectionsAsync`: does nothing for an activity with no venue address, otherwise launches the platform maps app on native heads or a maps site in a browser, labelling the pin with the venue name and falling back to the activity name when the venue is unnamed; a false return raises one warning toast.
  - Disposal is the standard cancel-on-disposal pattern over the `CancellationTokenSource`.
- **Why it's built this way**: a fixed-order programme wants a readable timeline, not sortable columns, and the read is small enough that one bounded call beats the machinery of server paging.
- **Where it's used**: the `/conference/activities` route (the same string as `ConferenceRoutePaths.PublicActivities`), reached from the module's navigation item ([`ConferenceUIModule`](#conferenceuimodule)) and from [`PublicEventDetail`](#publiceventdetail)'s `ViewActivities` action.
- **Caveats / not-in-source**: the page relies on the server scoping non-privileged callers to published events (class doc); that scoping is enforced in the Conference API, not here. For staff callers the page adds its own published-only filter.

### PublicSpeakerDetail
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Speakers/PublicSpeakerDetail.razor.cs` · Level 10 · class (Blazor code-behind)

- **What it is**: the public speaker profile: photo, bio, social links, and the sessions that speaker presents at the conference the reader is allowed to see. Email is deliberately **not** rendered, BR-66 (class doc).
- **Depends on**: inherits [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) (declared in `PublicSpeakerDetail.razor`), which supplies `PageToken` (inherited from [`CancellablePageBase`](group-15-common-ui-framework.md#cancellablepagebase), cancelled on disposal and when the route `Id` changes), the [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard) exposed as `LoadGuard`, the [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate) `LoadState`, `BeginLoad` / `CompleteLoad` and disposal. Injected: [`ISpeakerUIService`](#ispeakeruiservice), [`ISessionUIService`](#isessionuiservice) and [`IEventUIService`](#ieventuiservice), `AuthenticationStateProvider` read directly rather than as a cascading task (the comment on the `BL0013` suppression records why: it is read once per load, and signing out or switching account navigates away, so the instance never outlives the identity it read), [`IToastService`](group-15-common-ui-framework.md#itoastservice), `NavigationManager` and `TimeProvider`. Also [`SpeakerDTO`](group-17-conference-domain.md#speakerdto) and [`SessionDTO`](group-17-conference-domain.md#sessiondto), [`ConferenceReadAudience`](group-17-conference-domain.md#conferencereadaudience), [`CurrentEventDefaults`](group-17-conference-domain.md#currenteventdefaults), and [`ConferenceRoutePaths`](#conferenceroutepaths). The route parameter `Id` is typed `SpeakerIdentifierType` directly, so the page does not string-parse it.
- **Concept introduced, a prerender that fetches once and hands off, a server-side speaker filter, fail-closed audience scoping, clearing stale child data before a reload, and a load state the page body states instead of a toast.**
  1. **Prerender fetches the speaker once and hands it over.** When `!RendererInfo.IsInteractive`, `OnParametersSetAsync` returns `PrerenderSpeakerAsync()`: under InteractiveAuto the interactive instance re-runs the method, so a naive page fetches the speaker and its sessions twice per visit. `PrerenderSpeakerAsync` fetches only the speaker, with `PageToken`, and stores it in the two `[PersistentState]` properties `PrerenderedSpeaker` and `PrerenderedSpeakerId`, so persistent component state carries it to the interactive instance; an abandoned prerender's `OperationCanceledException` is swallowed. The page state stays Loading, so the prerendered markup is the loading skeleton, and the session read stays interactive-only. On the interactive side `TakePrerenderedSpeaker` returns the persisted speaker only when it was fetched for the current route `Id`, and clears both properties either way, so it answers one load at most and never a different id. The interactive path still compares the typed `Id` with `_loadedId` (the comment on that field notes that the load generation, not this id, is authoritative) and hands back the `LoadSpeakerAsync()` task. [ADR-056](https://ivanball.github.io/docs/adr/056-blazor-render-mode-strategy.html) is the render-mode strategy this works within. `[Rubric §23, Front-End Performance & Rendering]` (assesses avoidable duplicate work per view).
  2. **Push the filter to the server.** `LoadSpeakerSessionsAsync` sends a `SpeakerId equals` filter with `includeChildren: false`, sorted by `StartsAt` ascending, capped at `MaxSpeakerSessions = 100`. The alternative, pulling the whole session catalog and filtering it in memory on `SessionSpeakers`, costs a full-catalog read per speaker view (remarks). The page never renders the session children, so it does not ask for them. `[Rubric §12, Performance & Scalability]` and `[Rubric §8, Data Architecture]` (a bounded page size instead of an unbounded read).
  3. **Fail closed on the audience scope.** `ResolveSessionEventScopeAsync` returns an unscoped result for a privileged reader and otherwise resolves the current or next event through [`CurrentEventDefaults`](group-17-conference-domain.md#currenteventdefaults), with `TimeProvider.GetUtcNow().UtcDateTime` as "now"; a failed events lookup returns `(false, null)`, an *unresolved* scope rather than a wide one, and the caller turns that into a load failure. A successful lookup that returns no events is a resolved scope with no event id, so that read goes out without an `EventId` filter. The comment states the leak it prevents: without this scope, a speaker who also presented at past conferences would leak those sessions to attendees. `[Rubric §11, Security]` and `[Rubric §26, Front-End Security]`.
  4. **Clear the previous speaker's sessions up front.** `LoadSpeakerAsync` resets `_speakerSessions` to empty right after `BeginLoad()` and before any await: the session list belongs to the previous speaker until this load replaces it, so a failed scope or fetch for the new speaker cannot leave the old speaker's sessions on screen. `[Rubric §24, Forms, Validation & UX Safety]` (stale data is never shown under the wrong heading).
  5. **The page body states a missing or failed speaker.** `CompleteLoad(generation, result)` moves `LoadState` to Loaded, NotFound or Failed, and only for the current generation; the markup renders `DetailLoadStateContent` for every state but Loaded, with Retry for a failure, so a not-found or failed speaker raises no toast. A transport fault is mapped to `Error.Unexpected("PublicSpeakerDetail.LoadFailed", ...)` and completed the same way; that catch-all is a deliberate `CA1031` suppression, justified inline as the last-resort path that turns any fault into the failed-load body with Retry rather than a broken page. The one toast left is for a session-list failure after the speaker loaded. `[Rubric §24, Forms, Validation & UX Safety]`.
  `[Rubric §30, Compliance, Privacy & Data Governance]` (assesses deliberate handling of personal data): the speaker email exists on the DTO but is never rendered on the public page, and the class doc names the rule. The page is not the only guard: the API's [`SpeakerDTOMapper`](group-18-conference-application.md#speakerdtomapper) nulls `Email` and `LinkedUserId` for every caller but an Organizer.
- **Walkthrough**
  - `OnInitialized` builds the Home / Speakers / Profile breadcrumbs; unlike [`PublicEventDetail`](#publiceventdetail) it is synchronous, because the speaker list is reachable by every audience and the trail does not vary.
  - `HasSocialLinks` collapses the four optional link fields into a single render guard, so the social row is absent rather than empty when a speaker supplied none.
  - `LoadSpeakerAsync`: `BeginLoad()` supersedes the load in flight through `LoadGuard` and puts the page back in Loading, returning the cancellation token and the generation together; empty `_speakerSessions`; take the prerendered speaker, else `GetByIdAsync(Id, true, token)` with the already-typed id; when `CompleteLoad` reports a superseded response or the result carries no speaker, clear `Speaker` only if this generation is still current and return; otherwise set `Speaker`, load the sessions and toast one load failure if that load returned false and the generation is still current. `OperationCanceledException` is swallowed; any other exception completes the load as a failure and clears `Speaker` for the current generation.
  - Session links are plain `MudLink` markup to `ConferenceRoutePaths.PublicSessionDetails(session.Id)`, not a code-behind navigation method; the page keeps only `NavigateToList` for the back action. The page declares no disposal of its own: [`DetailPageBase`](group-15-common-ui-framework.md#detailpagebase) is disposable through [`CancellablePageBase`](group-15-common-ui-framework.md#cancellablepagebase) and disposes `LoadGuard` and the page token source, so the base that owns the load generation also owns cancellation of the in-flight fetch.
- **Why it's built this way**: a public profile is a read-only, cache-friendly page; keeping its fetches narrow (one speaker, fetched once across prerender and interactive render, that speaker's sessions for one event, no children) is what makes it cheap enough to serve to an anonymous crowd, and scoping those sessions to the reader's event keeps the profile consistent with the schedule they can actually browse.
- **Where it's used**: the `/conference/speakers/{Id:guid}` route, reached from [`PublicSpeakerList`](#publicspeakerlist) cards, from the speaker links on [`PublicSessionDetail`](#publicsessiondetail) and [`PublicSessionListView`](#publicsessionlistview), and from the QR code [`SpeakerQr`](#speakerqr) builds. Its markup renders a `QrCodeButton` and a `SharePageButton` for its own link.

### PublicSpeakerList
> MMCA.ADC.Conference.UI · `MMCA.ADC.Conference.UI.Pages.Public.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Speakers/PublicSpeakerList.razor.cs` · Level 10 · class (Blazor code-behind)

- **What it is**: the public speaker directory, rendered as a photo-forward responsive **card grid** with infinite scroll, the same layout on desktop and mobile. Read-only for everyone (BR-43), no emails (BR-66), and for a non-privileged reader the server returns only speakers with a visible session in the listed event, or in any published event when no event filter is applied (BR-239). An Organizer or ContentEditor gets every speaker linked to the chosen event, or every speaker when the filter is cleared.
- **Depends on**: extends [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) closed over [`SpeakerDTO`](group-17-conference-domain.md#speakerdto), which itself extends [`DataGridListPageBase<TDto>`](group-15-common-ui-framework.md#datagridlistpagebasetdto); [`ISpeakerUIService`](#ispeakeruiservice), [`PublicReadAudience`](#publicreadaudience), which applies [`ConferenceReadAudience`](group-17-conference-domain.md#conferencereadaudience)'s privileged roles, [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard) for superseding loads, and [`InfiniteScrollSentinel`](group-15-common-ui-framework.md#infinitescrollsentinel) in the markup. Note what is **absent**: no `MudDataGrid`, no `GridRef` override, no [`MobileInfiniteScrollList<TItem>`](group-15-common-ui-framework.md#mobileinfinitescrolllisttitem).
- **Concept introduced, borrowing a base class's plumbing for a layout it was not written for.** A speaker is a face and a tagline, not a row of columns, so this page throws away the grid and keeps everything else. The class doc explains the trade: paging keeps the page-based model of the base's mobile path (`MobileItems`, `MobileCurrentPage`, `MobileTotalItems`, `MobilePageSize`, declared at `MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.cs`), which already owns the cancellation token, the loading and failure flags, and the saved-state plumbing, and layers infinite scroll on top by **appending** each fetched page to `_loadedSpeakers` through `AppendNewSpeakers` rather than replacing, which is what the base's mobile path does on its own.
  The event-filter half is not hand-rolled either: [`EventFilteredListPageBase<TDto>`](#eventfilteredlistpagebasetdto) owns the events load, the `"all"` sentinel, the picker's gate, options and change handler (the `MudSelect` itself is in this page's markup), and the `EventId` filter, and this page overrides five of its members. `EventFilterIsUserControlled => _isPrivileged` is the audience gate: only privileged readers pick their own event, so only their choice is persisted and restored, and everyone else is recomputed to the current or next event. `OnEventsLoadingAsync` resolves privileged status *before* the events are fetched, because that decides whether a restored choice survives. It returns early, leaving the reader non-privileged, when no authentication state cascades, and otherwise delegates to `PublicReadAudience.IsPrivilegedReaderAsync`, whose catch degrades any non-cancellation failure to the least-privileged audience. `ReloadForEventFilterAsync` and `SavePageFilters` / `RestorePageFilters` fill in the rest. `[Rubric §15, Best Practices & Code Quality]` and `[Rubric §1, SOLID]` (assess reuse of one tested mechanism rather than a parallel implementation); `[Rubric §11, Security]` and `[Rubric §26, Front-End Security]` for the persistence gate.
  Six correctness details make that borrowing safe, and they are the real lesson of this page.
  1. **A load guard supersedes in-flight fetches.** Every reset (search, event filter, breakpoint change, late restore, retry) goes through `LoadSpeakersAsync`, which calls `Begin()` on the page's own [`LatestLoadGuard`](group-15-common-ui-framework.md#latestloadguard) (`_load`) and stores the new generation in `_generation`. Both `LoadSpeakersAsync` and `LoadMoreSpeakersAsync` discard their rows when `_load.IsCurrent(generation)` is false. Without the guard a slow page-1 fetch could append to the list a later query had already cleared. The check also runs *before* the fetch: both callers pass their generation into `FetchCurrentPageAsync(int generation)`, which returns without fetching when a newer reset took over during the `WaitForEventsAsync()` await or the events re-lookup. Its doc gives the reason: the base hands the rows to whichever load entered `LoadMobileDataAsync` last, so a superseded reset that entered after its replacement would take the rows the newest reset needs and leave it painting "No speakers found."; checking with no await between the check and the call keeps the newest generation and the base's newest load the same. The page disposes the guard in its `Dispose(bool)` override. `[Rubric §19, State Management & Data Flow]`.
  2. **The list is cleared before the await, not after.** The comment states why: the grid, and with it the sentinel, is gone while page 1 is in flight, so a stray intersection-observer callback cannot ask for page 2 of the query being replaced. The id set is cleared alongside it. `[Rubric §18, UI Architecture & Component Design]`.
  3. **The page number is committed only on success.** `LoadMoreSpeakersAsync` saves `previousPage`, optimistically advances, and rolls back when `LoadFailed` is set, so the retry button re-requests the same page instead of silently skipping it. `[Rubric §29, Resilience & Business Continuity]`.
  4. **An unscoped query is refused rather than issued.** `ScopeUnresolvedForPublicReader()` is true exactly when a non-privileged reader has no event scope *because the events fetch failed*. `FetchCurrentPageAsync` re-resolves the events first in that state, which heals a transient failure on the retry path. If the scope is still unresolved, the fetch delegate issues no request at all: it answers with a failed `Result` carrying the lookup's own `EventsLoadErrors` instead of falling through to an unscoped query that would show other conferences' speakers. Because the refusal travels the base's ordinary `Result` path, the base words the toast with the mapped HTTP text and sets `LoadFailed`, and this page's markup shows the failed state with Retry; `EventsLoadFailed` is only ever set together with those (never empty) errors. The comment in the method records the invariant and its one deliberate exception: a *successful* fetch that genuinely found no published events keeps the unscoped default, matching [`PublicSessionList`](#publicsessionlist). `[Rubric §11, Security]` and `[Rubric §26, Front-End Security]`.
  5. **Offset paging can repeat a row, so appends are de-duplicated and the end is detected.** `_loadedSpeakerIds` records every id shown, and `AppendNewSpeakers` adds only unseen speakers, lazily, so a repeat inside one page is skipped too (the cards are keyed by id, and a repeat would render two siblings with one key). Paging still advances by page number; `EndReached` is set when an append fetched a short page yet added nothing, and `HasMoreSpeakers` includes `!EndReached`, so the sentinel stops instead of re-requesting empty pages forever while `MobileTotalItems` still counts rows the shifting window skipped. `[Rubric §29, Resilience & Business Continuity]`.
  6. **"No speakers found." is withheld while a reset is still resolving scope.** `_resetInFlight` starts `true`, is set again by every reset, and is cleared in the `finally` only by the reset of the current generation. A reset resolves the event scope, with retries, before the base's loading flag flips, so without it the empty state would flash during that gap. For the same ordering reason `FetchCurrentPageAsync` first awaits `WaitForEventsAsync()`: the viewport subscription can fire a reset right after first render, before initialization's event load has finished. The same flag also covers the server prerender: `LoadSpeakersAsync` returns immediately when `!RendererInfo.IsInteractive`, because the base's state write navigates and throws during prerender, which would bake "Error loading Speakers." into the prerendered HTML; instead the prerender shows the loading state (the base's `IsLoading` is also always true there) and the interactive render loads the cards. The method doc calls this a stopgap until the framework guards that write itself. `[Rubric §24, Forms, Validation & UX Safety]`.
- **Walkthrough**
  - `CardsPerPage = 12` is assigned to the base's `MobilePageSize` in the constructor, with the reasoning on the constant: a multiple of 2, 3 and 4 so a full chunk fills whole rows at every breakpoint. `[Rubric §22, Responsive & Cross-Browser]`.
  - `HasMoreSpeakers` is true while at least one card is loaded, pages remain unfetched and the end has not been detected, and that is when the area below the grid renders: the sentinel, or an inline error with Retry when the last append failed. The markup comment notes that the sentinel's absence *is* the "everything is loaded" signal, for the reader and for the tests.
  - `OnInitializedAsync` awaits the base first, so the default event filter is resolved before the first speaker fetch, then runs `LoadSpeakersAsync`.
  - `FetchCurrentPageAsync` delegates to the base's `LoadMobileDataAsync` with a fixed `FullName` ascending sort; `ApplyFilters` emits `FullName contains` plus the base's `ApplyEventFilter`, which travels as the **virtual** `EventId` filter key that the speakers endpoint resolves through the EventSpeaker and SessionSpeaker joins, since a Speaker row has no `EventId` column (class doc).
  - `OnMobileDataRequestedAsync` is the base's mobile-data hook (declared in `MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Common/DataGridListPageBase.Layout.cs`), invoked on the switch to mobile and when a navigation reloads the active layout on a phone, overridden here to restart the accumulation rather than fetch one replacement page.
  - `RetryLoadAsync`, `OnSearchChanged` (a non-`async` method returning the reset task), `ReloadForEventFilterAsync` and `OnRestoredStateAppliedAsync` all funnel through `LoadSpeakersAsync`, which is the single reset entry point. The last is the late-restore hook: the page has no data grid for the base to reload, so a search or event restored from sessionStorage after first render (a new circuit) reloads the cards here when `needsReload` is true.
  - `Initials` builds the no-photo avatar text with spans, tolerating a blank first or last name; `HasSocialLinks` hides the social row when a speaker supplied none.
- **Why it's built this way**: attendees browse "the speakers at this conference", not a lifetime roster, so the default filter is the primary behavior and the picker is the privileged exception; and a directory of faces reads better as an endless wall of cards than as a pager. The class doc adds one more deliberate omission: category chips are absent because the paged endpoint is called with `includeChildren=false`, so `SpeakerCategoryItems` is empty on this DTO and asking for them would enlarge the payload.
- **Where it's used**: the `/conference/speakers` route (matching `ConferenceRoutePaths.PublicSpeakers`), reached from the module's navigation item ([`ConferenceUIModule`](#conferenceuimodule)); cards navigate to [`PublicSpeakerDetail`](#publicspeakerdetail).
- **Caveats / not-in-source**: the join-based resolution of the virtual `EventId` filter is asserted by the class doc comment; the resolution itself lives in the Conference service (`SpeakersController` takes the key out of the filters, `GetSpeakersByEventFilterHandler` builds the specification). A restored mobile page number is deliberately ignored (class doc), so a reader returning to this page starts at page 1 rather than at the scroll depth they left.


---
[⬅ ADC Conference - API, gRPC Contracts & Service Host](group-20-conference-api-grpc.md)  •  [Index](00-index.md)  •  [ADC Engagement Module (Session Bookmarks) ➡](group-22-engagement-module.md)
