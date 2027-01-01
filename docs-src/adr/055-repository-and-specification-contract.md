# ADR-055: Repository plus Specification as the Data-Access Contract

## Status
Accepted (2026-07-25). Revised 2026-08-01 (qualified the "referenced nowhere" claim about `IEntityReader` /
`IEntityQuerier`: an ADC doc comment now names `IEntityQuerier`, though no code depends on either as a type;
the leak rationale now reads non-accepted sessions to non-privileged callers rather than declined sessions).
Revised 2026-08-07 (withdrew that qualification: the ADC file it pointed at no longer exists, so neither
interface has any reference outside its own declaration file; replaced the ADC concrete-specification example,
which named a class that does not exist, with the specifications ADC actually ships). Revised 2026-08-14
(narrowed "every read" on `IEntityQueryService` to the four reads that actually take a specification, and
narrowed the "no reference" claim about `IEntityReader` / `IEntityQuerier` to C# code, since the Helpdesk
staging-script comments named in the same paragraph are references of a kind). Revised 2026-08-18
(**substantive**: `QuerySpecification` gives a specification ordering, includes, paging and tracking;
composition drops `Expression.Invoke` for parameter substitution, retiring the provider-bet trade-off;
`IEntityQuerier` gains specification-first reads and keyset pagination; an optional projector pushes DTO
projection into SQL; and paginated reads become deterministically ordered. Two Trade-offs entries below are
superseded. See the Revision (2026-08-18) at the end; the Decision section's composition bullet was re-stated
against that same revision). Revised 2026-08-19 (marked the two superseded Trade-offs entries in place,
matching how ADR-014 marks its superseded order block). Revised 2026-08-21 (**substantive in consequence, not
in decision**: the narrow interfaces and the composition surface gained their first real consumers. MMCA.ADC
shipped fluent `.And()` composition, specification-first `ListAsync` reads, and twelve `IEntityReader` /
`IEntityQuerier` declarations to production; MMCA.Store has the same narrowing staged on an open pull request.
The Decision's consumption paragraph is restated, the "ISP split is guidance" Trade-offs entry is marked
superseded in place, and two sentences of the Revision (2026-08-18) carry pointer notes. See the Revision
(2026-08-21) at the end). Revised 2026-08-23 (**substantive in consequence, not in decision**: the MMCA.Store
counterpart the Revision (2026-08-21) recorded as staged on an open pull request merged to `main` on
2026-08-22, so the narrow read interfaces now have shipped dependents in both consumer applications. The
Decision's consumption paragraph, the superseded "ISP split is guidance" Trade-offs note, and the Store
paragraph plus the adoption-sample caution in the Revision (2026-08-21) are restated to that reality). Revised
2026-08-31 (**substantive in consequence, not in decision**: `IEntityQuerier` carries five further members
this record described nowhere, two `FirstOrDefaultAsync` overloads, the grouped `CountByAsync` and
`SumByAsync`, and `FindIncludingDeletedAsync`, so the interface is wider again; MMCA.Helpdesk now has a
narrowed `IEntityReader` holder of its own, which retires the "Helpdesk consumes none of this" caution and
makes three of the four repositories narrowed dependents; ADC's narrowing grew to fifteen declarations across
eleven files; MMCA.Store's `AssignParentCategoryHandler` is now `CategoryAssignParentUpdateHandler`. See the
Revision (2026-08-31) at the end). Revised 2026-10-01 (consumer growth: MMCA.Store narrows a fourth holder and
composes fluently at two sites, and the generic pipeline caps unpaginated reads; see the Revision (2026-10-01)
at the end). Revised 2026-10-06 (the And/Or/Not combinators now refuse a shaped `QuerySpecification` with an
`ArgumentException`, so composition is criteria-only by enforcement; ADC's narrowing is restated as forty-four
sites across twenty-seven files, one of them an API controller; see the Revision (2026-10-06) at the end).
Revised 2026-10-21: ADC's narrowing grew to fifty sites across thirty-one files, its raw-queryable allowlist
shrank to seven files with no Identity entry (thirteen across Common and ADC), ADC composes at five fluent
sites including the first production `.Not()`, and the Store specification-taking `CountAsync` caller the
Revision (2026-10-01) recorded no longer exists; see the Revision (2026-10-21) at the end. Revised 2026-10-26:
see the Revision (2026-10-26) at the end. Revised 2026-10-28: ADC's narrowing grew to fifty-three sites across
thirty-four files, MMCA.Store narrows a fifth holder and composes at five fluent sites (ten consumer sites in
all), and the specification-taking `CountAsync` has a MMCA.Store caller again in the storefront product read;
see the Revision (2026-10-28) at the end. Revised 2026-11-23: MMCA.Helpdesk now runs the raw-queryable rule,
so all four repositories opt in; keyset paging and the change feed reach `IEntityQueryService` and an opt-in
controller action; ADC's narrowing is seventy-six sites across forty-two files and the consumers compose at
twelve call lines; the combined allowlist is twelve files, not thirteen; see the Revision (2026-11-23) at the
end. Revised 2026-11-24: the raw-queryable rationale names what the testing package now carries (its own IL
reader for the call-graph rules, still no Roslyn dependency; MMCA.Common 1.318.0), matching
`RawQueryableConventionTestsBase.cs`; reworded in place. Revised 2026-11-30 (v1.324.0): `IReadRepository`
gains `QueryFor(specification)`, the queryable a specification scopes (criteria, soft-delete scope, includes,
tracking; never ordering or `Skip`/`Take`), and `EntityQueryService` starts the list read and a
specification-carrying by-id read from it, so those reads honour the whole specification instead of its
`Criteria` alone; the request's sort and paging win over the specification's; and
`SpecificationEvaluator.ApplyIncludes` is the one split-query heuristic. See the Revision (2026-11-30) at the
end. Revised 2026-12-06: `IEntityQueryService.GetPageByCursorAsync` and `GetChangesSinceAsync` are abstract
members every implementation must supply, not defaults returning a failure; no consumer calls `.Not()`, so the
consumers compose at eleven call lines (twelve operations, all `.And()`); ADC's narrowing is seventy-three
sites across forty-one files; see the Revision (2026-12-06) at the end. Revised 2026-12-08: see the Revision
(2026-12-08) at the end. Revised 2026-12-18: MMCA.Store narrows a sixth holder, the last-active-admin check in
`DeleteUserHandler`; see the Revision (2026-12-18) at the end. Revised 2026-12-24 (MMCA.Common v1.353.0):
`IReadRepository` exposes one raw query, `TableNoTracking`; `GetByIdAsync` with includes has no default for
`asTracking`; and the query service takes its specification inside a request object; see Revision
(2026-12-24).
Revised 2026-12-25 (MMCA.Common v1.356.0): the container no longer registers `IRepository<,>`, so the unit of
work is the only source of a repository; see the Revision (2026-12-25) at the end. Revised 2027-01-01:
MMCA.Store narrows a seventh holder, the stock-history read, and composes a specification in its open-order
check; the live text names where consumers narrow and compose instead of counting them; and the guidance to
prefer a narrow interface is stated as the interface documentation gives it; see the Revision (2027-01-01) at
the end, which follows the Revision (2026-12-26) on reads with includes.

## Context
Every read an application handler performs has to come from somewhere, and the shape of that contract
decides whether the module can still be lifted into its own service later (ADR-007, ADR-008). The
framework already keeps persistence out of Application by reference: the interfaces live in
`Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs` and the EF
implementation in
`Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs`, so no
Application project references EF Core. That is not enough on its own. A repository that hands back
an `IQueryable` re-couples the caller through the back door: the query is composed inside the
handler, translated by whatever provider sits behind the `DbSet`, and there is no way to answer that
same call over a gRPC boundary. The generic query pipeline needs a queryable; a use-case handler does
not.

The other half of the problem is the predicate. Row-scoping (a customer sees only their own orders),
business filters (published events only), and authorization scopes are all "a boolean over an entity"
that must be reusable, unit-testable without a database, composable with other filters, and
translatable to SQL. Written inline as lambdas inside handlers they are none of those things.

Several accepted records already lean on this contract without ever deciding it: ADR-018 depends on
criteria that stay engine-portable, ADR-033 row-scopes collection queries with an ownership
specification, ADR-035 hangs its concurrency-token hook on the write half of the repository, and
ADR-048 supplies the `TIdentifierType` every one of these interfaces is generic over. This record
states the contract itself.

## Decision
Data access is **repository plus specification**: interface-segregated read interfaces for the
operations, expression-tree specifications for the predicates, and a build-failing fitness rule that
keeps the raw `IQueryable` surfaces out of Application code.

- **The read contract is split by responsibility.** `IEntityReader<TEntity, TIdentifierType>`
  (`Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IEntityReader.cs`)
  carries single-entity lookups: `GetByIdAsync` (`IEntityReader.cs`, always tracked; with
  includes and an `asTracking` argument that has no default), `GetByIdsAsync`, and the two
  `ExistsAsync` overloads.
  `IEntityQuerier<TEntity, TIdentifierType>` (`IRepository.cs`) carries collection work:
  `GetAllAsync`, `GetProjectedAsync`, `GetAllForLookupAsync`, and `CountAsync`.
  It also carries the reads that keep a single row or an aggregate in the database rather than
  folding it in memory: `FirstOrDefaultAsync` over a predicate or over a specification,
  which honors the specification's ordering so "first" is deterministic; the grouped
  `CountByAsync` and `SumByAsync`, which are how an Application layer that
  references no EF Core asks for a `GROUP BY` instead of projecting every row out and grouping
  client-side; and `FindIncludingDeletedAsync`, which returns the active and the
  soft-deleted matches as two collections from one read.
  `IReadRepository` composes exactly those two, and `IRepository` composes read plus
  write. The interface documentation says to prefer a focused sub-interface over the composite when a
  handler needs only its members, and it draws no line between new and existing code.
- **One raw queryable, on the composite only.** `TableNoTracking` is declared on `IReadRepository`
  (`IRepository.cs`) and implemented as an untracked EF `DbSet` expression
  (`EFReadRepository.cs`). The only other queryable there, `QueryFor` (`IRepository.cs`), is
  scoped by a specification. Both are deliberately absent from
  `IEntityReader` and `IEntityQuerier`, so a handler that declares the narrow dependency cannot reach
  a queryable at all.
- **Application code must not touch that queryable, and a fitness rule fails the build.**
  `RawQueryableConventionTestsBase.ApplicationLayer_DoesNotUseRawQueryableSurfaces`
  (`Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/RawQueryableConventionTestsBase.cs`)
  scans the `.cs` files of each mapped module's Application project for
  `.TableNoTracking` member access. The stated reason is the
  extraction promise: a raw-queryable handler is EF-coupled and its query shape cannot move behind a
  gRPC boundary.
- **Predicates are `Specification` expression trees.** `ISpecification<TEntity, TIdentifierType>`
  (`Source/Core/MMCA.Common.Domain/Interfaces/ISpecification.cs`) exposes a single `Criteria`
  expression for LINQ-to-DB translation plus `IsSatisfiedBy` for in-memory evaluation; the abstract base caches the compiled delegate
  (`Source/Core/MMCA.Common.Domain/Specifications/Specification.cs`). A concrete
  specification is a constructor argument plus one expression, for example
  `OrdersByCustomerSpecification`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Specifications/OrdersByCustomerSpecification.cs`). A business filter that takes no argument is smaller still, one overridden `Criteria`, as in
  ADC's `PublishedEventSpecification`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/Specifications/PublishedEventSpecification.cs`), the only class in that module's `Events/Specifications` directory. Row-scoping is not
  hand-written per entity at all: the generic `OwnedByUserSpecification<TEntity, TIdentifierType>`
  filters on the `CreatedBy` audit field once in the framework
  (`Source/Core/MMCA.Common.Domain/Specifications/OwnedByUserSpecification.cs`) and is
  closed over the entity type at the call site, which is how ADC scopes an attendee to their own
  answers
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Questions/QuestionAnswersControllerBase.cs`, inside the `GetReadSpecificationAsync` override, resolved through
  `OwnershipHelper.GetOwnershipSpecification`).
- **Specifications compose.** `AndSpecification` (`Specification.cs`), `OrSpecification`,
  and `NotSpecification` each expose a `Criteria` that delegates to the internal
  `SpecificationComposer`. `Combine` rebinds the right operand's parameter onto the
  left's with an `ExpressionVisitor`, `ParameterReplacer.Replace` (`ParameterReplacer.cs`), and
  joins the two bodies with `AndAlso` or `OrElse` (`Specification.cs`); `Negate`
  wraps the inner body in `Expression.Not` and keeps the inner lambda's own parameter.
  No `Expression.Invoke` is involved, so the composed result is a single expression tree any provider
  can translate, and each combinator caches it in a per-instance lazy field (with `??=`). Composition is **criteria-only, and enforced as
  such**: every combinator constructor passes its operands through `SpecificationComposer.RejectShaped`,
  which throws `ArgumentException` when an
  operand is a `QuerySpecification` carrying ordering, includes, paging, tracking or soft-delete scope
  (`HasShape`), because the composed specification could not forward that shape and would
  drop it silently. An unshaped `QuerySpecification` composes like any other, and the check applies
  equally to the fluent `.And()` / `.Or()` / `.Not()`, which construct the same classes.
  `InlineSpecification` wraps a predicate that was assembled dynamically and has
  no hand-written class. Composition is used in production: ADC's paged session read ANDs the
  public-session specification with the speaker-scoped one rather than substituting, because dropping
  the public filter would leak non-accepted sessions to non-privileged callers
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionsController.cs`, rationale). Every composing call site writes the fluent form. In MMCA.ADC
  every one is an `.And()`: for example
  `publicSpecification.And(...)` (`SessionsController.cs`), the others in
  `SpeakersController.cs`, the MCP reader
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Mcp/ConferenceMcpReader.cs`, which chains two), `PublicConferenceVisibility.cs` and
  `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UserListEntityQueryService.cs`.
  No consumer calls `.Not()`: the Identity user-list read builds its filter as an
  `InlineSpecification` (`UserListEntityQueryService.cs`), so `Not` has no production caller.
  MMCA.Store composes in two review reads
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ReviewsController.cs`, `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Reviews/DomainEventHandlers/ProductReviewChangedHandler.cs`),
  in the check for a customer's open orders, which passes the composed specification to `AnyAsync`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Erasure/CustomerOpenOrderService.cs`, `HasOpenOrderAsync`),
  and in the `.And()` calls that fold optional `InlineSpecification` filters into the criteria of
  the storefront product specification, a `QuerySpecification` that composes them inside its own
  `BuildCriteria` and exposes the result as its `Criteria`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/UseCases/Storefront/StorefrontProductsSpecification.cs`, with the class and `BuildCriteria`). MMCA.Helpdesk
  composes nowhere. No consumer calls `.Or()` or `.Not()`, and the hand-built
  `new AndSpecification<...>(a, b)` construction appears in no consumer.
- **The specification enters the same query pipeline, not a parallel one.** `IEntityQueryService`
  takes an optional `ISpecification<TEntity, TIdentifierType>` on four reads: `GetAllAsync` and
  `GetByIdAsync` carry it in their request object
  (`Source/Core/MMCA.Common.Application/Interfaces/Mapping/EntityListRequest.cs`, `Source/Core/MMCA.Common.Application/Interfaces/Mapping/EntityByIdRequest.cs`), and the keyset
  `GetPageByCursorAsync`
  (`Source/Core/MMCA.Common.Application/Interfaces/Mapping/IEntityQueryService.cs`) and the change feed `GetChangesSinceAsync` take it as an
  argument. Those two are abstract interface members
  with no default body (the interface closes), so a direct implementer of
  `IEntityQueryService` must supply both, while a subclass of `EntityQueryService` inherits its
  public virtual implementations. The
  other two reads on the interface take a raw predicate rather than a specification,
  `GetAllForLookupAsync` and `ExistsAsync`.
  The list read and a by-id read that carries a specification start from `IReadRepository.QueryFor`
  through `BaseQuery`
  (`Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs`), so the specification's criteria, soft-delete scope, includes and tracking all
  apply beside the dynamic filters, sorting and paging (Revision 2026-11-30).
  Keyset paging reaches the HTTP layer through the same service: `GetPageByCursorAsync`
  (`Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.Keyset.cs`, a public virtual
  implementation of the interface member) delegates to the repository's `GetPageByCursorAsync`,
  the change feed reads through that same repository member, and `EntityControllerBase`
  exposes an opt-in `GET cursor` action
  (`Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`, calling the
  query service) that exists only on a controller carrying `[SupportsCursorPaging]`, and a
  separate opt-in `GET changes` action (calling the query service) that exists
  only on a controller carrying `[SupportsChangeFeed]`.
  MMCA.Helpdesk's ticket controller opts in
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.API/Controllers/TicketsController.cs`)
  and MMCA.ADC's bookmarks controller reads the change feed
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/BookmarksController.cs`);
  MMCA.Store Source uses neither. Cross-source predicates are produced the same way:
  `CrossSourceSpecification.BuildAsync`
  (`Source/Core/MMCA.Common.Application/Specifications/CrossSourceSpecification.cs`) resolves the
  principal keys with `GetProjectedAsync` and returns an `InlineSpecification` of
  `FK IN (keys)` ANDed with the local predicate.

Enforcement of the queryable ban is **opt-in per repository, by subclassing the base**, and all
four repositories opt in. MMCA.Common scans its own framework Application project
(`Tests/Architecture/MMCA.Common.Architecture.Tests/Cqrs/RawQueryableConventionTests.cs`).
MMCA.ADC scans the Application projects its architecture map declares, Identity, Conference,
Engagement and the thin Notification module
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/AdcArchitectureMap.cs`), through the
base's default directory scan: its subclass overrides only `Map` and `AllowedFiles`
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/RawQueryableConventionTests.cs`). MMCA.Store scans its Catalog/Sales/Identity Application projects
(`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/RawQueryableConventionTests.cs`),
and MMCA.Helpdesk scans the Application project its map declares
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Cqrs/RawQueryableConventionTests.cs`, `Map`). Store adopted on the 2026-07-28 drift wave with an **empty** `AllowedFiles`
(`MMCA.Store/.../RawQueryableConventionTests.cs`): its Application layer had zero raw-queryable
uses at adoption. Helpdesk does not override `AllowedFiles` at all, deliberately: an entry there
would name the seed's own files and cover nothing in a module an adopter scaffolds
(`MMCA.Helpdesk/.../RawQueryableConventionTests.cs`). So
only MMCA.Common and MMCA.ADC have exemptions to ratchet down. The
rule also ships with a documented exemption list, `AllowedFiles`
(`RawQueryableConventionTestsBase.cs`), used as an adoption ratchet: MMCA.Common
exempts five files, the generic query pipeline itself (`EntityQueryService.cs`, whose `BaseQuery`
starts from `TableNoTracking` when no specification is supplied, at
`EntityQueryService.cs`) plus four
Notifications handlers
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Cqrs/RawQueryableConventionTests.cs`
for `EntityQueryService.cs`, for the handlers), and MMCA.ADC exempts six,
the Engagement live layer, the bookmarks projection and the Notification GDPR export
(`MMCA.ADC/.../RawQueryableConventionTests.cs`); no Identity file remains on its list. The
ratchet only tightens: an entry that names no scanned file, or only files with no raw-queryable use
left, fails the rule as stale (`RawQueryableConventionTestsBase.cs`, message).

The interface split is shipped and, since 2026-08-21, consumed. In MMCA.ADC the
locals and parameters typed to `IEntityReader` or `IEntityQuerier` sit in the Conference and Engagement
Application projects, plus one API controller local
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionSelectionController.cs`):
helper parameters narrowed to
`IEntityReader` where the helper only looks up or checks existence (for example
`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/Validation/SessionRoomScheduling.cs`)
or to `IEntityQuerier` where it projects or counts (for example
`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Users/IntegrationEventHandlers/UserRegisteredHandler.cs`),
and locals typed to the querier where a visibility helper reads through the unit of work
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Common/PublicConferenceVisibility.cs`). MMCA.Store ships the same narrowing at some of its
read-only holders, while others keep the composite `IReadRepository`. The narrowed ones are
two by-id/existence service fields
(`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Customers/CustomerService.cs`, `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs`, assigned from `GetReadRepository`),
a handler parameter narrowed to `IEntityReader`
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Categories/UseCases/AssignParentCategory/CategoryAssignParentUpdateHandler.cs`),
a querier parameter on the customer-provisioning handler's `LogCollisionAsync` helper
(`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/DomainEventHandlers/UserRegisteredHandler.cs`),
a querier local in the storefront product read, which counts and lists through the same
`QuerySpecification`
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/UseCases/Storefront/GetStorefrontProductsHandler.cs`, assigned from `GetReadRepository`),
a querier local in the stock-history read, which passes one specification to `CountAsync` and to the
projecting `ListAsync`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Inventory/UseCases/Movements/GetStockMovementsHandler.cs`),
and a querier local in the account-deletion handler's last-active-admin check, which counts the other
active admins by predicate
(`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`, `CountAsync`);
`ProductVariantService`
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/ProductVariantService.cs`)
deliberately stays on `IReadRepository` because it calls members of both halves. MMCA.Helpdesk
narrows in the reference app's by-id query handler, whose local is typed to
`IEntityReader<Ticket, TicketIdentifierType>` and assigned from `GetReadRepository`
(`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Application/Tickets/UseCases/GetById/GetTicketByIdHandler.cs`, with the reason written next to it), so the seed teaches the narrowing rather than only
describing it in the comments its template staging script carries
(`MMCA.Helpdesk/build/templates/stage.ps1`).

The wiring has one door, and that is deliberate. `IUnitOfWork` hands out only the
composites (`IRepository` at
`Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IUnitOfWork.cs`, `IReadRepository`), and the container registers no repository type at all, only
`IRepositoryFactory` and `IUnitOfWork`
(`Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), because only the unit of work knows the
data source of an entity. Every narrowed holder is
assigned from `IUnitOfWork.GetReadRepository<,>()` (or `GetRepository<,>()` where the same handler
also writes) and narrows by an implicit reference conversion at the assignment, because
`IReadRepository` derives from both narrow interfaces (`IRepository.cs`). Nothing
constructor-injects a repository or one of its narrow interfaces, and nothing can: the unit of work is
where an entity's physical data source resolves to the right context and where the repository
instance is cached for the scope, so a repository resolved straight from the container would
bypass both. The ISP split is therefore a declared dependency shape in all three consumer applications, at
the read-only call sites that are narrowed, with the unit of work as the only source of a repository
(`IRepository.cs`).

## Rationale
- **A narrow interface is the enforcement, not a style preference.** A handler that asks for
  `IEntityReader` cannot reach `TableNoTracking`, because the member is not on the interface. The
  fitness rule is the backstop for code that still takes the composite.
- **Method calls are transportable, queryables are not.** `GetByIdAsync`, `GetProjectedAsync`, and
  `CountAsync` each map onto a request/response message; a composed `IQueryable` only means anything
  to the provider that will translate it, which is precisely why the rule exists
  (`RawQueryableConventionTestsBase.cs`).
- **One expression tree serves both the database and the unit test.** `Criteria` is translated to SQL
  in a query and compiled in memory by `IsSatisfiedBy` (`Specification.cs`), so an
  authorization predicate can be asserted in a domain test with no database at all.
- **Composability keeps filters additive.** ANDing an authorization scope onto a business filter is a
  single-expression construction (`SessionsController.cs`) instead of a second hand-written query path,
  which is what makes "never substitute the public filter" a cheap rule to follow.
- **A textual scan was chosen deliberately over IL analysis.** Plain reflection cannot see member
  usage inside method bodies, the testing package carries no Roslyn dependency on purpose, and this
  rule does not use the IL reader the call-graph rules use, so it is an honest line scan with its
  limits written down
  (`RawQueryableConventionTestsBase.cs`).
- **The ratchet beats a big-bang cleanup.** Recording existing raw-queryable files in `AllowedFiles`
  makes new code clean immediately while the list shrinks over time, the same adoption
  posture used elsewhere in the fitness suite (ADR-015).

## Trade-offs
- **The ISP split is guidance, not yet a wired dependency.** *(Superseded by the Revision
  (2026-08-21) below: the split has real dependents shipped in both MMCA.ADC and MMCA.Store, obtained
  from the unchanged `IUnitOfWork` accessors by implicit conversion, so no change to how the
  repository is obtained was needed after all; kept as the record of the trade-off as originally
  accepted.)* Because the only accessors return the
  composites (`IUnitOfWork.cs`), depending on `IEntityReader` today means changing how the
  repository is obtained. Until that happens, the split buys documentation and future optionality
  rather than a compiler-enforced narrowing.
- **The queryable ban is textual, so it is both over- and under-inclusive.** It skips only whole-line
  `//` comments, so a match inside a string literal or a trailing comment is a false positive, and it
  cannot see through variable indirection or an interface alias that re-exposes a queryable
  (`RawQueryableConventionTestsBase.cs`).
- **Coverage is partial by construction.** *(Superseded by the Revision (2026-11-23) below:
  MMCA.Helpdesk now ships a subclass, so all four repositories run the rule; kept as the record of
  the trade-off as originally accepted.)* Three of the four repositories run the rule; MMCA.Helpdesk
  currently does not, so its Application layer relies on review alone.
- **The exemptions are real coupling, not paperwork.** The eleven allowlisted files across
  MMCA.Common and MMCA.ADC are EF-coupled on purpose (aggregations and projections the focused
  surface cannot express); each is intra-module or framework-owned, but every one of them would need
  rework if its module moved behind a transport boundary.
- **`Expression.Invoke` composition is a provider bet.** *(Superseded by the Revision (2026-08-18) below: the
  combinators now rebind parameters via `ParameterReplacer` and no code in `Specification.cs` calls
  `Expression.Invoke`, which its doc comments name only to say it is not used (`Specification.cs`); kept as
  the record of the trade-off as originally accepted.)* The And/Or/Not combinators embed each operand with
  `Expression.Invoke` in `Specification.cs`, which the SQL Server provider translates; the cross-source helper
  deliberately avoids it and rebinds parameters instead so the combined predicate stays translatable on every
  provider (`CrossSourceSpecification.cs`). Composed specifications are therefore not automatically portable
  to every engine.
- **A specification carries only a predicate.** *(Superseded by the Revision (2026-08-18) below:
  `QuerySpecification` now also carries ordering, includes, paging and tracking; `ISpecification`
  itself is unchanged.)* `ISpecification` exposes `Criteria` and nothing else
  (`ISpecification.cs`), so includes, ordering, paging, and projection stay parameters of the
  repository and query-service methods. This is a smaller specification pattern than the variants
  that also own eager-load and sort state.

## Related
ADR-007 and ADR-008 (the extraction promise the queryable ban exists to protect), ADR-015 (the
fitness-function machinery that runs this rule and its per-repo maps), ADR-014 (the handlers that
consume this contract), ADR-018 (engine portability of a specification's criteria, and the
`SpecificationsDoNotNavigateToOtherEntities` guard on it), ADR-033 (the ownership specification that
row-scopes collection queries through this contract), ADR-034 (the HTTP query contract one layer
above: dynamic filters and paging arrive from the request, the specification is applied beneath
them), ADR-035 (the concurrency-token hooks on the write half of the repository), ADR-006 (the
per-service database each repository instance resolves to), ADR-048 (the identifier aliases that
supply `TIdentifierType`, and [ADR-085](085-identifier-type-aliases-revisited.md), whose migration
blast radius includes every generic surface named here), ADR-001 (the Mapperly mappers the optional
projector reuses as an expression rather than as a method call).

## Revision (2026-08-18)
Five changes, four of them widening the contract and one of them fixing a correctness defect. The
decision this record states is unchanged: data access is still repository plus specification, the raw
queryables still live on the composite only, and the fitness rule still fails the build on `.Table` in
Application code. What the specification can now carry, and what the querier can now be asked, both
grew.

### 1. A specification can carry more than a predicate
`QuerySpecification<TEntity, TIdentifierType>`
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/QuerySpecification.cs`) extends
`Specification` with the query state the last Trade-offs entry above says a specification deliberately
does not hold: `OrderBy` as an ordered `IReadOnlyList<OrderExpression>`, `IncludePaths`, `Skip` / `Take`, `AsTracking` (defaulting false) and
`IgnoreQueryFilters` (defaulting false and dropping only the named `SoftDelete` filter, not the
ADR-073 tenant filter). Subclasses populate it through protected builders rather than by assignment:
`AddOrderBy<TKey>(keySelector, descending = false)`, `AddInclude(path)` (ignoring
blanks and duplicates), `ApplyPaging(skip, take)` (both floored at zero), `WithTracking()` and `WithSoftDeleted()`. `OrderExpression` is a top-level
`record (LambdaExpression KeySelector, bool Descending)`.

**That entry is therefore superseded, not corrected**: the smaller predicate-only shape remains
available as `Specification`, and a caller who wants the richer one derives from `QuerySpecification`.
`ISpecification` itself is unchanged, which is what keeps the two shapes interchangeable everywhere a
predicate is all that is consumed.

### 2. Composition no longer bets on `Expression.Invoke`
The Trade-offs entry titled "`Expression.Invoke` composition is a provider bet" is **retired**. The
combinators now do what `CrossSourceSpecification` was already doing by hand: an
`ExpressionVisitor` rebinds one operand's parameter onto the other's.
`ParameterReplacer` (`.../Domain/Specifications/ParameterReplacer.cs`, static entry `Replace`, with a `ReferenceEquals` short-circuit) is driven by `SpecificationComposer`
(`Specification.cs`), whose `Combine` rebinds `right.Parameters[0]` onto
`left.Parameters[0]` and joins the bodies with `AndAlso` or `OrElse`, and whose `Negate`
wraps the inner body in `Expression.Not` keeping its own parameter. `Expression.Invoke` no longer
appears in the file, so a composed specification is now translatable on every provider rather than
only the ones that inline an invocation, and the divergence between the combinators and the
cross-source helper is closed.

The composed criteria is built **once per specification instance**, through a lazy field
(`_criteria ??= ...` in `AndSpecification` at `Specification.cs`, `OrSpecification`, `NotSpecification`). It is not a shared or global cache: two separately
constructed `AndSpecification`s over the same operands each build their own tree.

Composition also gained a fluent form. `SpecificationExtensions`
(`.../Domain/Specifications/SpecificationExtensions.cs`) declares `And`, `Or` and
`Not` as **extension members on `ISpecification<TEntity, TIdentifierType>`**, written with a
C# extension block (`extension<TEntity, TIdentifierType>(ISpecification<...> specification)`), not as instance methods on `Specification`. `spec.And(other).Not()` therefore reads as a
chain while the abstract base stays untouched, and the existing explicit
`new AndSpecification<...>(a, b)` construction the Decision above cites keeps working unchanged.
*(As of the Revision (2026-08-21) below, the three consumer call sites all use the fluent form; the
explicit construction remains supported but has no caller.)*

### 3. The querier answers specification-first reads
`IEntityQuerier` (`IRepository.cs`) gains four members that take an `ISpecification` rather than a
raw predicate or a bag of query parameters: `CountAsync` (ordering and paging deliberately
ignored), `ListAsync`, a projecting `ListAsync<TResult>(specification, select, ...)`, and `AnyAsync`, implemented on `EFReadRepository` and forwarded by
`EFReadRepositoryDecorator`. Alongside them, `IEntityQueryService`
widened from the abstract `Specification<TEntity, TIdentifierType>?` to the interface
`ISpecification<TEntity, TIdentifierType>?` on all four of the members that take one
(`IEntityQueryService.cs`), which is what lets a `QuerySpecification`, a
composed one, or an `InlineSpecification` be passed to the same reads.

The narrow-interface observation in the Trade-offs is unchanged in kind and sharper in consequence:
`IUnitOfWork` still hands out only the composites, so these members arrive on an interface nothing
depends on by name. What changed is that `IEntityQuerier` is now the only place several of these
reads exist, so the ISP split has moved from documentation toward being the shape a handler would
actually want. *(That prediction landed: the Revision (2026-08-21) below records the first
dependents by name, and the projecting `ListAsync` is among the members they call.)*

### 4. Projection can be pushed into SQL
An optional `IEntityDTOProjector<TEntity, TEntityDTO, TIdentifierType>`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Mapping/IEntityDTOProjector.cs`) exposes one
member, `IQueryable<TEntityDTO> ProjectTo(IQueryable<TEntity> source)`, and is auto-registered
by the Application assembly scan (`.../Application/DependencyInjection.cs`). When one is
registered, the read takes a server-side path, `ExecuteProjectedAsync`
(`.../Application/Services/Query/IEntityQueryPipeline.cs`, implemented at
`EntityQueryPipeline.cs`), which applies the projection **last**, after criteria, dynamic filters,
sorting and paging, so the database returns only the DTO's columns instead of whole
entities that are mapped in memory afterwards.

The guard has **three** conditions, not two (`EntityQueryService.cs`): a projector must be registered, the
read must not be tracking, and `NavigationMetadata.UnsupportedIncludes` must be empty, that last set being the
navigations requiring manual batch loading because they cross a data source (`INavigationMetadata.cs`). Miss
any one and the read falls back to materialize-then-map, which is exactly today's behavior, so this is a pure
opt-in optimization with no change in results. The call site is `EntityQueryService.cs`, reached by both list
overloads. The reference implementation is `PushNotificationDTOProjector`
(`.../Application/Notifications/PushNotifications/DTOs/PushNotificationDTOProjector.cs`, registered at
`.../Notifications/DependencyInjection.cs`), which wraps the existing Mapperly mapper's projection form
(`PushNotificationDTOProjection`) rather than hand-writing a `Select`, so ADR-001's generated mapper is reused
as an expression tree instead of as a method call.

### 5. Keyset pagination, and deterministic ordering
`GetPageByCursorAsync` is declared on `IEntityQuerier` alone (`IRepository.cs`, inherited by
`IReadRepository`, implemented at `EFReadRepository.cs` and forwarded at
`EFReadRepositoryDecorator.cs`):

```csharp
Task<Result<KeysetCollectionResult<TEntity>>> GetPageByCursorAsync(
    KeysetPageRequest request,
    ISpecification<TEntity, TIdentifierType>? specification = null,
    CancellationToken cancellationToken = default);
```

It is deliberately **not** on `IEntityQueryService`, so keyset paging is a repository-level capability
today and the ADR-034 HTTP query contract still offers offset paging only. `KeysetPageRequest` and
`KeysetCollectionResult<T>` live in
`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/KeysetPagination.cs`; the
request clamps `PageSize` into `[1, 1000]` in both the constructor and the init accessor and carries `SortColumn` / `Descending` / `Cursor`,
and the result extends `CollectionResult<T>` with a single `NextCursor` and deliberately no
total count and no page number, which is the point of keyset paging.

The cursor is opaque but versioned: `KeysetCursor` encodes base64url over
`v1|{hasSortValue}|{sortValue}|{id}` with `Version` and each of the two value segments
itself base64url-encoded (`Encode`), so the explicit null flag is what distinguishes a
missing sort value from an empty one. `TryDecode` rejects bad base64, a wrong version, a
wrong segment count, or a flag that is not `0`/`1`, and **failures are `Result` values, never
exceptions**: an unusable cursor returns `Error.Validation("Error.InvalidCursor", ...)`
(`EFReadRepository.cs`) and an unknown sort column returns `Error.InvalidEntityField`, both `ErrorType.Validation` and both therefore mapping to a 400 through the ADR-013
edge. One escape remains: `KeysetQueryBuilder.Compare` throws `NotSupportedException` for a sort
column whose type has neither a relational operator nor `IComparable<T>`
(`.../Repositories/KeysetQueryBuilder.cs`), which is a programming error rather than bad input,
but it is an exception on a `Result`-returning path and is recorded as such.

**Paged reads are now deterministically ordered, which was a defect.** A page without a total ordering
can repeat or skip rows between pages, and nothing previously guaranteed one.
`EntityQueryPipeline` declares `PaginationTieBreakProperty = "Id"` and passes it on all three
execution paths, the projected one included, but **only when the read is
paginated** (`PageNumber.HasValue && PageSize.HasValue`). `QueryFieldService.ApplySorting`
then appends `", Id ascending"` to a caller-supplied sort unless the caller already sorted by `Id`
(`BuildOrdering`), and falls back to `Id ascending` alone when there is no valid
sort column and no default sort. An **unpaginated** read still gets no ordering at all,
deliberately (`EntityQueryPipeline.cs`): sorting a full result set the caller did not ask to
sort is a cost with no correctness benefit. The keyset builder enforces the same discipline
independently, ordering by `(sortKey, Id)` with the tie-break always ascending or by `Id` alone when
there is no sort key (`KeysetQueryBuilder.cs`).

### What this revision costs
- **The contract is materially wider.** `IEntityQuerier` gained five members and `ISpecification` has
  a second, richer implementation shape. *(As of the Revision (2026-08-31) below, five further
  members have landed on the same interface, so it carries ten more than the shape the Decision
  originally described.)* Every one of them is public API on a lockstep-released
  package family (ADR-016), so the surface consumers inherit is larger and the ISP split is
  correspondingly less narrow than the Rationale above describes.
- **`QuerySpecification` reintroduces the coupling the predicate-only shape avoided.** Ordering,
  includes and paging inside a specification means a specification now encodes query intent, not just
  a domain predicate, so the same object is less obviously reusable in a domain unit test through
  `IsSatisfiedBy`.
- **`IgnoreQueryFilters` is a sharp edge.** `WithSoftDeleted()` drops the named `SoftDelete` filter
  (`QuerySpecification.cs`), which is exactly the invariant ADR-005 relies on. It is scoped to that
  one named filter rather than being EF's blanket `IgnoreQueryFilters`, but it is still a specification
  able to turn off soft-delete for the reads that use it.
- **Projection pushdown succeeds or falls back silently.** Nothing tells a caller which path ran, so a
  projector that stops being registered, or a read that quietly acquires a cross-source include, loses
  the optimization with no signal beyond query latency.
- **Keyset paging stops at the repository.** With no `IEntityQueryService` or controller surface, the
  generic HTTP query contract cannot offer it, so a caller wanting stable deep paging today writes a
  bespoke endpoint, which is the shape ADR-034 exists to avoid.

## Revision (2026-08-21)
Nothing in the contract changed; its consumers did. This revision records the first real adoption of
the two surfaces this record had honestly flagged as unconsumed: the narrow read interfaces and the
composition members.

**MMCA.ADC shipped the adoption to production** (merged and deployed 2026-08-21). Three kinds of
change, none of them behavioral:

- **Fluent composition replaced hand-built combinators.** The workspace's three composing call sites
  now write `a.And(b)`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionsController.cs`, `.../Speakers/SpeakersController.cs`, `.../MMCA.ADC.Conference.Application/Common/PublicConferenceVisibility.cs`), so the
  `SpecificationExtensions` members from the Revision (2026-08-18) have production callers and
  `new AndSpecification<...>(a, b)` no longer appears in any consumer.
- **Two reads pass the specification instead of unwrapping it.** `PublicConferenceVisibility`
  previously handed `specification.Criteria` to `GetProjectedAsync`; both sites now call the
  projecting specification-first `ListAsync(specification, select, ...)`
  (`PublicConferenceVisibility.cs`). For a plain specification the two are equivalent
  reads (untracked, soft-delete-filtered), which is what made the substitution safe.
- **Twelve read-only declarations across eight files narrowed** from `IRepository<,>` to
  `IEntityReader<,>` (by-id and existence helpers) or `IEntityQuerier<,>` (projection and count
  helpers, and the visibility helper's locals), each still assigned from the unit of work. Helpers
  that also write kept the composite, correctly. *(The count has since grown: the Revision
  (2026-08-31) below records fifteen declarations across eleven files.)*

**MMCA.Store ships the counterpart** *(merged to `main` on 2026-08-22, after this revision was written;
restated here as of 2026-08-23, and updated 2026-08-31 after the category handler was renamed)*: three
read-only holders narrowed (`CustomerService.cs`, `CategoryAssignParentUpdateHandler.cs`,
`UserRegisteredHandler.cs`), and `ProductVariantService` deliberately left on `IReadRepository`
(`ProductVariantService.cs`) because it calls `ExistsAsync` (a reader member) and `GetProjectedAsync` (a
querier member) from the same field. That refusal is the split working as designed: a holder that genuinely
needs both halves says so by keeping the composite. Both applications also state the convention in their
CLAUDE.md files, so new read-only code is pointed at the narrow interfaces by guidance as well as by example.

### What this revision does not claim
- **The registration surface is untouched, deliberately.** No DI registration was added for the
  narrow interfaces and none should be: a container-resolved `IEntityQuerier` would bypass the unit
  of work's data-source resolution and its per-scope repository cache
  (`Source/Core/MMCA.Common.Infrastructure/Persistence/UnitOfWork.cs`). The implicit
  conversion from `GetReadRepository<,>()` is the supported acquisition path.
- **Half the composition surface still has no caller.** `Or` and `Not`, the specification-taking
  `CountAsync` and `AnyAsync`, and `GetPageByCursorAsync` have zero application callers in any of
  the four repositories: the only references are the interface declaration and the profiling
  decorator's forward. The "untested by usage" caution above still applies to the members nothing
  calls. *(Restated 2026-08-31: the adoption sample is no longer two applications. MMCA.Helpdesk
  narrows one holder of its own, so three of the four repositories have a narrowed dependent; the
  members listed here still have none.)*

## Revision (2026-08-31)
Again nothing in the decision changed. Two things did: the querier grew a second time, and the
reference application joined the two production apps as a consumer of the narrow read interfaces.

### The querier carries five more members
`IEntityQuerier` (`IRepository.cs`) now also declares, beyond the collection members the Decision
above names and the four specification-first reads from the Revision (2026-08-18):

- `FirstOrDefaultAsync(where, includes, asTracking, ignoreQueryFilters, ...)` and
  `FirstOrDefaultAsync(specification, ...)`. The point of both is that the database returns
  one row: without them a caller reaches for `GetAllAsync` plus an in-memory `FirstOrDefault`, which
  materializes the whole matching set to keep one entity. The predicate overload applies no ordering,
  so "first" is whatever the provider returns first; the specification overload honors the
  specification's ordering, which is what makes the choice among several matches deterministic.
- `CountByAsync<TKey>(keySelector, where, ...)` and
  `SumByAsync<TKey>(keySelector, sumSelector, where, ...)`, a `GROUP BY` and a
  `GROUP BY` with `SUM`, each returning one entry per key that has at least one row. These exist
  because the Application layer references no EF Core and therefore has no `IQueryable` to group: the
  alternative is projecting every matching row out of the database and folding it client-side, so
  these members are how only the aggregate crosses the wire.
- `FindIncludingDeletedAsync(...)`, which returns the active and the soft-deleted matches as
  two separate collections from one read, rather than making a caller drop the `SoftDelete` filter and
  re-partition the result itself.

The widening cost recorded in "What this revision costs" above applies unchanged and doubled: these
are public API on a lockstep-released package family (ADR-016), the surface every consumer inherits
whether or not it calls them, and `IEntityQuerier` is correspondingly less narrow than the Rationale's
"a narrow interface is the enforcement" argument implies. What has not changed is the enforcement
itself: none of the five hands back an `IQueryable`, so a handler holding the narrow interface still
cannot reach a raw queryable.

### MMCA.Helpdesk narrows too
The reference application now declares a narrow holder of its own. `GetTicketByIdHandler` types its
local to `IEntityReader<Ticket, TicketIdentifierType>` and assigns it from
`unitOfWork.GetReadRepository<Ticket, TicketIdentifierType>()`
(`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Application/Tickets/UseCases/GetById/GetTicketByIdHandler.cs`),
with the reasoning written beside it: the read repository rather than the write surface,
and the reader rather than the composite, because a by-id lookup is all the handler does. That is the
same acquisition path both production applications use, so the seed now demonstrates the narrowing
instead of only describing it, which matters more here than in either app: this tree is also the
`mmca-app` template source, so an adopter's scaffolded query handler starts narrowed.

Three of the four repositories therefore have a narrowed dependent. Coverage of the queryable fitness
rule is unrelated and unchanged: MMCA.Helpdesk still ships no
`RawQueryableConventionTests` subclass, so the Trade-offs entry above stands as written.

### The consumer anchors moved
MMCA.ADC's narrowing grew from twelve declarations across eight Application files to fifteen across
eleven, the new ones being Engagement's vote, upvote, badge, check-in and leaderboard paths plus
Conference's room and session update handlers; `SessionRoomScheduling.cs` and the four
`PublicConferenceVisibility` locals are where the Revision (2026-08-21) left them. MMCA.Store still
ships exactly three narrowed holders, but `AssignParentCategoryHandler` is now
`CategoryAssignParentUpdateHandler`, so the file this record cited no longer exists under that name.
Neither change touches the contract; both are recorded so the citations above resolve.

## Revision (2026-10-01)
No decision or rationale changed; the consumers grew again. MMCA.ADC now declares `IEntityReader` / `IEntityQuerier` at forty read-only sites across twenty-three Application files (new ones include the Conference decision-support handlers, `SessionAssetAccessService` and the Engagement live-poll handlers), and its raw-queryable allowlist holds nine files, adding the Identity `UserAdministrationService.cs` (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/RawQueryableConventionTests.cs`), so MMCA.Common and MMCA.ADC together exempt fifteen. MMCA.Store narrows a fourth holder, `AuthenticationService.cs`, and contributes two fluent `.And()` call sites (`ReviewsController.cs`, `ProductReviewChangedHandler.cs`), so the workspace has five composing call sites and still no hand-built `AndSpecification`, `OrSpecification` or `NotSpecification` construction. The "zero application callers" note in the Revision (2026-08-21) no longer holds for two of its members: MMCA.Store calls the specification-taking `CountAsync` (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/Administration/UserAdministrationService.cs`) and `AnyAsync` (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Reviews/UseCases/Submit/SubmitReviewHandler.cs`, `.../Reviews/UseCases/Eligibility/GetReviewEligibilityHandler.cs`); `Or`, `Not` and `GetPageByCursorAsync` still have no caller in MMCA.ADC, MMCA.Store or MMCA.Helpdesk Source. The generic query pipeline also caps every unpaginated read at `MaxUnboundedResultLimit` (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryPipeline.cs`), which the Revision (2026-08-18) does not describe.

## Revision (2026-10-06)
No decision changed; one enforcement rule landed and the consumer count moved.

- **Composition is now criteria-only by enforcement.** `SpecificationComposer.RejectShaped`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/Specification.cs`, with
  `HasShape`) runs in every combinator constructor and
  throws `ArgumentException` for a `QuerySpecification` operand that carries ordering, includes,
  paging, tracking or soft-delete scope. The Revision (2026-08-18) statement that an explicit
  `new AndSpecification<...>(a, b)` "keeps working unchanged" therefore holds only for unshaped
  operands; the same applies to the fluent `.And()` / `.Or()` / `.Not()`. The Decision's composition
  bullet now states the rule.
- **ADC's narrowing is restated.** The Revision (2026-10-01) count of forty sites across twenty-three
  Application files is now forty-four across twenty-seven files, and one of them is no longer an
  Application file: an API controller local at `SessionSelectionController.cs`. The Decision
  paragraph is restated to that.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The decision, the read-interface split, the composition rules
and the fitness rule are unchanged; the consumer counts, the allowlists and one caller note moved.

1. **ADC's narrowing is restated.** `IEntityReader<` / `IEntityQuerier<` now appear fifty times across
   thirty-one files under `MMCA.ADC/Source`: thirty Application files plus the API controller local, still at
   `SessionSelectionController.cs`. The Decision paragraph is restated to that.
2. **ADC's raw-queryable allowlist shrank to seven files.** `AllowedFiles`
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/RawQueryableConventionTests.cs`, entries) holds the four Engagement live-layer builders and handlers, the two bookmark
   aggregations and the Notification GDPR export. The Identity user-list projection and
   `UserAdministrationService.cs` are no longer on it. MMCA.Common still exempts six
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Cqrs/RawQueryableConventionTests.cs`),
   so the two repositories exempt thirteen, not fifteen; the Decision and the Trade-offs entry are
   restated.
3. **ADC composes at five sites, and `Not` has its first production caller.** Four fluent `.And()`
   calls (`SessionsController.cs`, `SpeakersController.cs`, `PublicConferenceVisibility.cs`, `UserListEntityQueryService.cs`) and one `.Not()`
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UserListEntityQueryService.cs`).
   With Store's two (`ReviewsController.cs`, `ProductReviewChangedHandler.cs`) the
   consumers have seven composing call sites, and consumer Source (MMCA.ADC, MMCA.Store,
   MMCA.Helpdesk) still holds no hand-built `AndSpecification`, `OrSpecification` or
   `NotSpecification` construction (the only Source constructions are the fluent extension bodies, `MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/SpecificationExtensions.cs`). The Revision (2026-10-01) statement that
   `Not` has no caller no longer holds; `Or` and `GetPageByCursorAsync` still have none in MMCA.ADC,
   MMCA.Store or MMCA.Helpdesk Source.
4. **The specification-taking `CountAsync` has no caller again.** The Revision (2026-10-01) cited a
   MMCA.Store call at `UserAdministrationService.cs`; MMCA.Store Source now has no `CountAsync`
   call at all, and every `CountAsync` call in MMCA.ADC Source passes a predicate (for example
   `GetUserBookmarksHandler.cs`, whose argument is a lambda assigned). The
   specification-taking `AnyAsync` callers are unchanged (`SubmitReviewHandler.cs`, `GetReviewEligibilityHandler.cs`).
5. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The decision, the read-interface split, the composition rules, the fitness
rule and every consumer count are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision, the read-interface split, the composition rules
and the fitness rule are unchanged; the consumer counts moved, and the "every consumer count is
unchanged" statement in the Revision (2026-10-26) no longer describes current source. The counts
below are the current ones.

1. **ADC's narrowing is restated.** `IEntityReader<` / `IEntityQuerier<` now appear fifty-three times across
   thirty-four files under `MMCA.ADC/Source`: thirty-three Application files plus the API controller local,
   still at `SessionSelectionController.cs`. The Decision paragraph is restated.
2. **MMCA.Store narrows a fifth holder.** The storefront product read types its local to
   `IEntityQuerier<Product, ProductIdentifierType>`
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/UseCases/Storefront/GetStorefrontProductsHandler.cs`, assigned from `GetReadRepository`). The other four holders are where the Revision
   (2026-10-26) left them. The Decision paragraph is restated to five.
3. **MMCA.Store composes at five fluent sites.** Beyond the two review reads
   (`ReviewsController.cs`, `ProductReviewChangedHandler.cs`), `StorefrontProductsSpecification`
   (`StorefrontProductsSpecification.cs`, a `QuerySpecification`) folds optional
   `InlineSpecification` filters into its criteria with `.And()`, inside
   `BuildCriteria`, and assigns the composed `Criteria` to itself,
   so the composition stays criteria-only and the shaped specification is never an operand. ADC still
   composes at five (`SessionsController.cs`, `SpeakersController.cs`, `PublicConferenceVisibility.cs`, `UserListEntityQueryService.cs`, and the `.Not()`), so the consumers have ten composing call sites, and consumer Source (MMCA.ADC, MMCA.Store,
   MMCA.Helpdesk) still holds no hand-built `AndSpecification`, `OrSpecification` or
   `NotSpecification` construction. The Decision bullet is restated.
4. **The specification-taking `CountAsync` has a caller again.** The Revision (2026-10-21) statement
   that MMCA.Store Source has no `CountAsync` call no longer holds: the storefront product read calls
   `products.CountAsync(specification, cancellationToken)` with the shaped `QuerySpecification`
   (`GetStorefrontProductsHandler.cs`, ordering and paging ignored by contract as the comment there says) and then the specification-first `ListAsync(specification, ...)`. The
   specification-taking `AnyAsync` callers are unchanged (`SubmitReviewHandler.cs`, `GetReviewEligibilityHandler.cs`).
5. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The decision, the read-interface split, the composition rules
and the fitness rule's behavior are unchanged; the rule's coverage, the query-service surface, the
consumer counts and the allowlist total moved.

1. **All four repositories run the raw-queryable rule.** MMCA.Helpdesk ships a subclass
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Cqrs/RawQueryableConventionTests.cs`, `Map = new HelpdeskArchitectureMap()`) and deliberately leaves `AllowedFiles` empty. The Decision's enforcement paragraph is restated, and the "Coverage is partial by
   construction" Trade-offs entry is marked superseded in place. The Revision (2026-08-31)
   statement that Helpdesk "still ships no `RawQueryableConventionTests` subclass" no longer holds.
2. **ADC appends nothing by hand.** The ADC subclass overrides only `Map` and `AllowedFiles`
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/RawQueryableConventionTests.cs`); the Notification Application project is scanned because the map declares it
   (`AdcArchitectureMap.cs`). The Decision paragraph is corrected.
3. **The allowlists total twelve, not thirteen.** MMCA.Common exempts six
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Cqrs/RawQueryableConventionTests.cs`) and MMCA.ADC six
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/RawQueryableConventionTests.cs`). The Trade-offs entry is restated.
4. **Keyset paging and the change feed reach the query service and the HTTP layer.**
   `IEntityQueryService` declares `GetPageByCursorAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Mapping/IEntityQueryService.cs`) and `GetChangesSinceAsync`;
   `EntityQueryService` implements the first at `EntityQueryService.cs` over
   `Repository.GetPageByCursorAsync` and reads the change feed through the same member. `EntityControllerBase` exposes an opt-in `GET cursor` action
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/EntityControllerBase.cs`, calling the query service) on any controller carrying `[SupportsCursorPaging]`, and a
   change-feed action gated on `SupportsChangeFeedAttribute` (calling the query service). MMCA.Helpdesk's `TicketsController` opts in to cursor paging (`TicketsController.cs`)
   and MMCA.ADC's `BookmarksController` calls `GetChangesSinceAsync` (`BookmarksController.cs`).
   The Revision (2026-08-18) statements that keyset paging is "deliberately not on
   `IEntityQueryService`", that the HTTP query contract offers offset paging only, and its cost
   entry "Keyset paging stops at the repository" no longer describe current source; nor does the
   earlier "no caller" note for `GetPageByCursorAsync`, which now holds only for direct repository
   calls from consumer Source. The query-service bullet in the Decision is restated to six
   specification-taking reads and two predicate-taking ones.
5. **ADC's narrowing is restated.** `IEntityReader<` / `IEntityQuerier<` appear seventy-six times
   across forty-two files under `MMCA.ADC/Source`: forty-one Application files plus the API
   controller local, now at `SessionSelectionController.cs`. The largest new contributors are
   the Engagement ticket insights handlers (`GetEngagementInsightsHandler.cs`, ten;
   `GetRosterInsightsHandler.cs`, five) and the Conference `GetSessionSelectionDashboardHandler.cs`
   (five).
6. **The consumers compose at twelve call lines.** MMCA.ADC has seven lines and eight operations,
   seven `.And()` (`SessionsController.cs`, `SpeakersController.cs`, `ConferenceMcpReader.cs` and the latter chaining two, `PublicConferenceVisibility.cs`, `UserListEntityQueryService.cs`) and the `.Not()` at
   `UserListEntityQueryService.cs`; MMCA.Store's five are unchanged in shape
   (`ReviewsController.cs`, `ProductReviewChangedHandler.cs`, `StorefrontProductsSpecification.cs`). Consumer Source still holds no `.Or()`
   call and no hand-built `AndSpecification`, `OrSpecification` or `NotSpecification`
   construction. The Decision bullet is restated.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-11-30)
MMCA.Common v1.324.0 (`MMCA.Common/CHANGELOG.md`). The ISP split, the raw-queryable
rule and the specification types are unchanged. The read contract gains one member, and the query
service now hands a specification to the repository whole instead of taking its predicate out of it.

1. **`IReadRepository.QueryFor(specification)`.** The new member returns the queryable a specification
   scopes: its criteria, its soft-delete scope (`WithSoftDeleted` drops only the named soft-delete
   filter, so the tenant filter stays), its includes and its tracking, deliberately without its
   ordering or `Skip`/`Take`, which belong to the caller composing on top
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs`). `EFReadRepository` implements it over the same base query its
   other specification reads use (`.../Persistence/Repositories/EFReadRepository.cs`), and the delegating decorator forwards it (`EFReadRepositoryDecorator.cs`).
   `ListAsync(specification)` remains the call that applies the whole shape.
2. **List and by-id reads honour the whole specification.** `EntityQueryService` used to pass only the
   specification's `Criteria` into the query parameters (the Decision sentence marked above), so a
   `WithSoftDeleted()` scope, includes and tracking were silently lost on the list read and on a by-id
   read that carried a specification. Both now start from `QueryFor` through one helper,
   `ListBaseQuery`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs`, called on the list path and in `BuildQueryAsync`); a
   caller that asks for tracking when the specification did not gets a tracked view of the same scope. `EntityQueryParameters.Criteria` is still declared
   (`.../Services/Query/EntityQueryParameters.cs`) but the framework no longer sets it.
3. **Precedence on the list read: the request wins.** The request's sort and paging apply when supplied;
   the specification's ordering is only the default for a request that names no sort, its own
   `Skip`/`Take` never pages a list read, and `TotalCount` counts the filtered set before the page
   (`EntityQueryService.cs`). The HTTP-facing half of this rule is recorded in ADR-034's Revision
   (2026-11-30).
4. **One split-query heuristic.** `SpecificationEvaluator.ApplyIncludes` switches a query to split
   mode when any include path crosses a collection navigation, and is now the single home of that rule
   (`.../Persistence/Repositories/SpecificationEvaluator.cs`): `EFReadRepository.ApplyIncludes`
   and `EFQueryableExecutor.Include`, which the query pipeline calls per navigation, both delegate to it
   (`EFReadRepository.cs`; `.../Persistence/EFQueryableExecutor.cs`), and
   `EntityQueryPipeline` no longer forces split mode itself. The specification path and the
   navigation-metadata path cannot choose differently for the same include.
5. **Consumer impact.** Every custom `IReadRepository` implementation and every mock a list or by-id
   read reaches implements or sets up `QueryFor`; MMCA.ADC's two in-memory test repositories do
   (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.Application.Tests/Helpers/TestSupport.cs`, `MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.Application.Tests/Helpers/TestSupport.cs`).
   A consumer list endpoint that passes a specification with `OrderBy` and no request sort now returns
   rows in that order.
6. Marked in place: the Decision sentence on passing `Criteria`. The dated Revisions keep their wording.

## Revision (2026-12-06)
Re-verified against current source. The ISP split, the raw-queryable rule, the specification types,
`QueryFor` and the single registration surface are unchanged. Five statements in the live sections
had drifted from source and are corrected in place; the rest is re-anchoring.

1. **Keyset paging and the change feed are required members.** `IEntityQueryService.GetPageByCursorAsync`
   and `GetChangesSinceAsync` are abstract members with no default body
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Mapping/IEntityQueryService.cs`; the interface closes), so no implementation falls back to an unexpected
   failure: a direct implementer must supply both. `EntityQueryService` implements them as public
   virtual members (`.../Services/Query/EntityQueryService.cs`), which a subclass such as
   ADC's `UserListEntityQueryService` inherits
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UserListEntityQueryService.cs`).
   The opt-in `GET changes` action carries its own attribute, `[SupportsChangeFeed]`
   (`.../Controllers/EntityControllerBase.cs`), separate from the cursor action's
   `[SupportsCursorPaging]`.
2. **No consumer calls `Not`.** MMCA.ADC composes at six call lines carrying seven `.And()` operations,
   and the Identity user-list read builds its filter as an `InlineSpecification`
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UserListEntityQueryService.cs`). With MMCA.Store's five, the consumers compose at eleven call lines (twelve operations),
   none of them `.Or()` or `.Not()`; MMCA.Helpdesk Source has none.
3. **ADC's narrowing count.** `IEntityReader<` / `IEntityQuerier<` appear seventy-three times across
   forty-one files of `MMCA.ADC/Source`, forty Application files plus the API controller local
   (`.../Controllers/Sessions/SessionSelectionController.cs`).
4. **The query pipeline's raw-queryable use.** The only `Table` / `TableNoTracking` use left in
   `EntityQueryService.cs`, the reason it stays on MMCA.Common's allowlist, is the no-specification
   fallback inside `ListBaseQuery` (`EntityQueryService.cs`). The Decision's path for the file is
   corrected to `Services/Query/EntityQueryService.cs`.
5. **`Expression.Invoke`.** No code in `Specification.cs` calls it; its doc comments name it only to say
   it is not used (`MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/Specification.cs`). The superseded Trade-offs note now says so.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The ISP split, the raw-queryable rule, the specification types,
`QueryFor` and the single registration surface are unchanged: the container still registers only the
open generic `IRepository<,>`, and `IUnitOfWork` still hands out only the composites. Only the
registration's line moved, because the `IUniqueConstraintViolationDetector` and
`IConcurrencyConflictDetector` registrations now sit above it
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`).

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The ISP split, the raw-queryable rule, the specification types,
`QueryFor` and the single registration surface are unchanged. One consumer count moved: MMCA.Store's
narrowed holders.

1. **MMCA.Store narrows a sixth holder.** `IsLastActiveAdminAsync` types its local to
   `IEntityQuerier<User, UserIdentifierType>`, assigned from `GetReadRepository` on the same line
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`),
   and counts the other active admins with the predicate-taking `CountAsync`. The Decision
   paragraph is restated to six; the five holders counted in the Revision (2026-10-28) all remain.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-24)
The contract is unchanged: repository plus specification, split interfaces, no raw queryable in Application
code. MMCA.Common v1.353.0 removes the second ways to do the same read and makes tracking a visible choice.

1. **One raw query, never tracked.** `Table`, `TableNoTrackingSingleQuery` and `TableNoTrackingSplitQuery`
   are gone from `IReadRepository`. No production code used the last two; a caller that wants a split query
   calls `IQueryableExecutor.AsSplitQuery` on `TableNoTracking`. `Table` was the way to change rows without
   saying so: code that changes what it reads now loads it through a member that takes `asTracking`. The
   fitness rule matches the one remaining name.
2. **Tracking has no default where it can be missed.** `GetByIdAsync(id)` tracks, while the overload with
   includes did not unless asked, so adding an include to a load silently stopped its changes from being
   stored. That overload
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IEntityReader.cs`)
   now requires the argument. The other members keep their untracked default.
3. **The query service takes the specification in its request.** `GetAllAsync` and `GetByIdAsync` read it
   from `EntityListRequest` and `EntityByIdRequest`
   ([ADR-034](034-generic-entity-query-layer.md), Revision 2026-12-24). The service has no `asTracking` of
   its own; a specification asks with `WithTracking`. `GetEntityByIdAsync` and `DTOMapper` left the
   interface, and `INavigationMetadata` is gone because the `NavigationMetadata` class was its only
   implementation.
4. **The exemptions shrink.** `MarkNotificationReadHandler` reads through the repository and left Common's
   list, so five files remain there and eleven across Common and ADC. ADC's narrowing is seventy-five sites
   across forty-two files, still with one outside its Application projects.

## Revision (2026-12-25)
The contract is unchanged. MMCA.Common v1.356.0 removes the open generic `IRepository<,>` registration the
earlier Revisions record
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`): it handed out a repository outside
the unit of work. A handler takes `IUnitOfWork` and calls `GetRepository<TEntity, TIdentifierType>()`. The compiler
does not see a constructor that still takes `IRepository<,>`; it fails when the service is resolved
(`MMCA.Common/UPGRADING.md`).

## Revision (2026-12-26)
The contract is unchanged. The interfaces now say what a read with includes is (MMCA.Common v1.358.0): every list among the
includes is read by a statement of its own, so another writer can commit between two of them and the parts of one
result can be of different moments. A rule that must not see such a mix reads through `GetProjectedAsync` with the
lists in the projection, which is one statement
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs`).

## Revision (2027-01-01)
Re-verified against current source. The ISP split, the raw-queryable rule, the specification types,
`QueryFor` and the unit of work as the only source of a repository are unchanged. MMCA.Store's use of the
contract grew, and one sentence on the interface documentation is corrected.

1. **MMCA.Store narrows a seventh holder.** `GetStockMovementsHandler` types its local to
   `IEntityQuerier<StockMovement, StockMovementIdentifierType>`, assigned from `GetReadRepository`, and
   passes one specification to `CountAsync` and to the projecting `ListAsync`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Inventory/UseCases/Movements/GetStockMovementsHandler.cs`).
   The six holders counted in the Revision (2026-12-18) all remain.
2. **MMCA.Store composes in the Sales module too.** `CustomerOpenOrderService.HasOpenOrderAsync` joins
   `OrdersByCustomerSpecification` and `DeliveryDetailsNeededSpecification` with `.And()` and passes the
   result to `AnyAsync`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Erasure/CustomerOpenOrderService.cs`).
   Consumer Source still has no `.Or()` or `.Not()` call and no hand-built combinator.
3. **The live text no longer totals the consumer call sites.** The Decision names where each application narrows
   and composes, and says that MMCA.Store narrows some of its read-only holders while others keep
   `IReadRepository`. The counts in the dated Revisions stay as the record of their dates.
4. **The guidance on the narrow interfaces is stated as written.** The documentation of `IEntityReader`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IEntityReader.cs`),
   `IEntityQuerier` and `IReadRepository` (`IRepository.cs` in the same folder) points a handler that needs
   only one half at that half. The Decision no longer says that existing code is left on the composite.
