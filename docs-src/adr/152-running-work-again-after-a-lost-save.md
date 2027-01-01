# ADR-152: Running Work Again After a Lost Save

## Status
Accepted (2026-12-28). Released in MMCA.Common v1.359.0 (`MMCA.Common/CHANGELOG.md`, `MMCA.Common/UPGRADING.md`).
Revised 2027-01-01: the Store uses gain the cart cleanup after a variant can no longer be bought, and the log line and
`OnRetry` are stated as covering a lost attempt only while attempts remain.

## Context
Two writers can meet on one row or on one unique value, and the database lets one of them through. Who should hear
about it depends on what the loser was doing.

- **A person edited what they saw.** Their token no longer matches, and the edit must come back to them: 412 under
  `If-Match` ([ADR-035](035-optimistic-concurrency.md)).
- **The work never depended on what a person saw.** A rating summary computed from the reviews, an item added to a
  basket from two tabs, the next free number of a range. Nobody has to choose anything; the right answer is to read
  again and decide again.

For the second kind, an application had to write the loop itself, and the loop is easy to get wrong. The unit of work
still holds the old values after a refused save, so saving once more refuses once more or writes a decision made on
what is no longer true. A new scope opened by hand loses the tenant and the user of the caller. The retry inside
`ExecuteInTransactionAsync` ([ADR-107](107-transaction-execution-contract.md)) does not help: it answers a broken
connection, not a lost race.

## Decision
A handler asks for the retry where it is right, and the framework runs it.

1. **One call.** `IConflictRetry.RunAsync(attempt, options, cancellationToken)`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/IConflictRetry.cs`) runs the whole unit of
   work: read, decide, save. `AddInfrastructure` registers it as a singleton
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Persistence.cs`), so an event handler can
   take it too.
2. **Every further attempt has a fresh scope** with the caller's tenant, correlation id and signed-in user
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Concurrency/ConflictRetry.cs`). The first attempt has one as
   well, unless the handler names its own scope in `ConflictRetryOptions.CallerScope`.
3. **Three attempts by default**, the first included, with no wait between them: the writer that won has already
   saved. `ConflictRetryOptions.MaxAttempts` changes the number for one call.
4. **Only a conflict runs again.** A moved row version always counts (`IConcurrencyConflictDetector`). A refused unique
   value counts only with `RetryUniqueViolations`, because a duplicate is usually the answer ("this address is taken")
   and not a race. It is for work that first looks whether the row is there, or takes the next free number.
5. **Everything else is final.** What the attempt returns is the answer, a failed `Result` included. Any other
   exception comes out at once. The last conflict comes out as it is, so the API answers 409.
6. **Not inside an open transaction.** The next attempt has a scope of its own, which would not be part of it, so the
   call throws `InvalidOperationException`. A transaction starts inside the attempt.
7. **Tests run the real thing.** `ConflictRetryStandIn`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Support/ConflictRetryStandIn.cs`) runs the framework's own retry
   over the scopes a handler test hands it.

MMCA.ADC uses it where a hand-made session, question or room takes the next id of its range (`CreateSessionHandler`,
`CreateQuestionHandler`, `AddRoomHandler`). MMCA.Store uses it to add an item to a cart (`AddItemHandler`), to
recompute a product's rating (`ProductReviewChangedHandler`), and to take variants that can no longer be bought out of
the active carts, one call per batch of carts (`UnsellableCartLines`). MMCA.Helpdesk has no such case.

## Rationale
The handler knows whether a lost save is a question for a person or not; the pipeline cannot know. So the choice is a
call in the handler and not a decorator or a setting. The parts that are easy to get wrong (the fresh scope, the
identity it carries, what counts as a conflict, when to stop) are the same everywhere, so they are written once.

## Trade-offs
- **Everything inside the attempt runs again.** An email, a payment or a call to another module stays outside it, and
  every service the attempt uses comes from the provider it is given. Nothing checks this.
- **A stale `If-Match` is not a case for it.** Read again without the token, the work would overwrite the edit the
  token protects.
- **No pause.** When many callers want one row at the same moment, all losers start again at once. Work with such a row
  pauses inside the attempt.
- **The open transaction is seen in a request or in the scope the handler names.** Elsewhere there is no scope to ask,
  so a background caller that opened a transaction has to know the rule.
- **A run that wins on the second attempt is not counted as a conflict.** The `persistence.concurrency.conflict`
  counter ([ADR-035](035-optimistic-concurrency.md)) counts answers over HTTP. The retry writes one Information line
  per lost attempt while attempts remain, and calls `OnRetry` for the same attempts, for a count or a log line of the
  application's own. A conflict on the last allowed attempt gets neither: its exception comes out. A caller that
  cancels still gets both for the attempt just lost, and then `OperationCanceledException` instead of another attempt.

## Alternatives rejected
- **Each application keeps its own loop** (weighed 2026-12-28). MMCA.ADC and MMCA.Store each had one, with different
  rules for the scope and the number of attempts.
- **An option for a pause between attempts** (weighed 2026-12-28). One application needs it, for one row that many
  write at once, and has it inside its attempt. Revisit when a second application has such a row.

## Revision (2027-01-01)
Re-verified against current source. The decision, the defaults and what counts as a conflict are unchanged. The list of
uses in MMCA.Store and the trade-off about counting are corrected.

1. **A third use in MMCA.Store.** `UnsellableCartLines.RemoveAsync`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/ShoppingCarts/IntegrationEventHandlers/UnsellableCartLines.cs`)
   takes variants that can no longer be bought out of the active carts. Each batch of carts is one `RunAsync` call with
   the default options. Two integration event handlers call it: `ProductWithdrawnHandler` and
   `RemovedVariantCartHandler`.
2. **A conflict on the last allowed attempt is not logged.** `ConflictRetry.RunAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Concurrency/ConflictRetry.cs`) writes its Information line and
   calls `ConflictRetryOptions.OnRetry` only while attempts remain. Three lost attempts under the default give two lines,
   and `MaxAttempts` of 1 gives none. Cancellation is checked after both, so a cancelled run still reports the attempt it
   lost.

## Related
[ADR-035](035-optimistic-concurrency.md) (the row version a save is checked against),
[ADR-107](107-transaction-execution-contract.md) (the retry of a broken connection, and why a commit is never
retried), [ADR-073](073-multi-tenancy-model.md) (the tenant a scope runs in),
[ADR-013](013-result-pattern.md) (a failed result is an answer),
[ADR-017](017-request-idempotency.md) (the same request sent twice, which is not a conflict).
