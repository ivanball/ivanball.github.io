# MMCA Business Workflow Analysis

_As of: 2026-12-28._

**Authorization notation.** Endpoints state a capability with `[HasPermission(...)]`, never a role
name. Each module grants its whole capability set to the Admin role in compiled code
(`CatalogPermissionGrants.cs`, `SalesPermissionGrants.cs`, `IdentityPermissionGrants.cs`),
so "Admin" in the tables below means "a caller holding the named permission", which by default is
an Admin. `[Authorize]` with no policy is the plain authenticated gate.

## Workflow List Summary

| # | Workflow | Entry Point | Module |
|---|---------|-------------|--------|
| 1 | User Registration | `POST /auth/register` | Identity |
| 2 | User Login | `POST /auth/login` | Identity |
| 3 | Token Refresh | `POST /auth/refresh` | Identity |
| 4 | Token Revocation | `POST /auth/revoke` | Identity |
| 5 | Change Password | `PUT /auth/password` | Identity |
| 6 | Change Customer Name | `PUT /customers/{id}/name` | Identity |
| 7 | Change Customer Address | `PUT /customers/{id}/address` | Identity |
| 8 | Change Customer Email | `PUT /customers/{id}/email` | Identity |
| 9 | Create Customer | `POST /customers` | Identity |
| 10 | Delete Customer | `DELETE /customers/{id}` | Identity |
| 11 | Create Category | `POST /categories` | Catalog |
| 12 | Rename Category | `PUT /categories/{id}/name` | Catalog |
| 13 | Assign Parent Category | `PUT /categories/{id}/parentcategory` | Catalog |
| 14 | Delete Category | `DELETE /categories/{id}` | Catalog |
| 15 | Create Product | `POST /products` | Catalog |
| 16 | Rename Product | `PUT /products/{id}/name` | Catalog |
| 17 | Change Product Description | `PUT /products/{id}/description` | Catalog |
| 18 | Change Product Brand | `PUT /products/{id}/brand` | Catalog |
| 19 | Assign Category to Product | `PUT /products/{id}/category` | Catalog |
| 20 | Delete Product | `DELETE /products/{id}` | Catalog |
| 21 | Add Product Variant | `POST /products/{id}/productvariants` | Catalog |
| 22 | Remove Product Variant | `DELETE /products/{id}/productvariants/{variantId}` | Catalog |
| 23 | Change Variant SKU | `PUT /products/{id}/productvariants/{variantId}/sku` | Catalog |
| 24 | Change Variant Price | `PUT /products/{id}/productvariants/{variantId}/price` | Catalog |
| 25 | Add Item to Cart | `POST /shoppingcarts/{id}/shoppingcartitems` | Sales |
| 26 | Change Cart Item Quantity | `PUT /shoppingcarts/{id}/shoppingcartitems/{variantId}/quantity` | Sales |
| 27 | Remove Cart Item | `DELETE /shoppingcarts/{id}/shoppingcartitems/{variantId}` | Sales |
| 28 | Clear Cart | `PUT /shoppingcarts/{id}/clear` | Sales |
| 29 | Checkout (Cart to Order) | `PUT /shoppingcarts/{id}/checkout` | Sales |
| 30 | Create Stripe Checkout Session | `POST /orders/{id}/checkout` | Sales |
| 31 | Stripe Payment Webhook | `POST /payments/webhook` | Sales |
| 32 | Manual Admin Payment | `PUT /orders/{id}/pay` | Sales |
| 33 | Deliver Order | `PUT /orders/{id}/deliver` | Sales |
| 34 | Cancel Order | `PUT /orders/{id}/cancel` | Sales |
| 35 | Increase Inventory | `PUT /inventoryitems/{id}/increaseinventory` | Sales |
| 36 | Decrease Inventory | `PUT /inventoryitems/{id}/decreaseinventory` | Sales |
| 37 | Set Inventory | `PUT /inventoryitems/{id}/setinventory` | Sales |
| 38 | Bulk Set Inventory | `PUT /inventoryitems/bulk-setinventory` | Sales |
| 39 | Verify Payment (webhook backstop) | `PUT /orders/{id}/verify-payment` | Sales |
| 40 | Upload Product Image | `POST /products/{productId}/images` | Catalog |
| 41 | Delete Product Image | `DELETE /products/{productId}/images/{imageId}` | Catalog |
| 42 | Reorder Product Images | `PUT /products/{productId}/images/order` | Catalog |
| 43 | Read Product Image | `GET /products/{productId}/images/{imageId}` | Catalog |
| 44 | Change UI Preferences | `PUT /auth/preferences` | Identity |
| 45 | Export Personal Data | `GET /users/{userId}/export` | Identity |
| 46 | Erase User Account | `DELETE /users/{userId}` | Identity |
| 47 | Ship Order | `PUT /orders/{id}/ship` | Sales |
| 48 | Correct Shipment | `PUT /orders/{id}/shipment` | Sales |
| 49 | Submit Product Review | `POST /reviews/by-product/{productId}` | Catalog |
| 50 | Revise Product Review | `PUT /reviews/{id}` | Catalog |
| 51 | Withdraw Product Review | `DELETE /reviews/{id}` | Catalog |
| 52 | Hide Product Review | `PUT /reviews/{id}/hide` | Catalog |
| 53 | Unhide Product Review | `PUT /reviews/{id}/unhide` | Catalog |
| 54 | Set Variant Discount | `PUT /products/{id}/productvariants/{variantId}/discount` | Catalog |
| 55 | Clear Variant Discount | `DELETE /products/{id}/productvariants/{variantId}/discount` | Catalog |
| 56 | Discount All Variants | `PUT /products/{id}/discount` | Catalog |
| 57 | Forgot Password | `POST /auth/forgot-password` | Identity |
| 58 | Reset Password | `POST /auth/reset-password` | Identity |
| 59 | Send Email Confirmation | `POST /auth/send-email-confirmation` | Identity |
| 60 | Confirm Email | `POST /auth/confirm-email` | Identity |
| 61 | Revoke One Session | `POST /auth/revoke/{sessionId}` | Identity |
| 62 | Link User to Customer | `PUT /users/{userId}/customer-link` | Identity |
| 63 | Lock User | `POST /admin/users/{userId}/lock` | Identity |
| 64 | Unlock User | `POST /admin/users/{userId}/unlock` | Identity |
| 65 | Change User Role | `PUT /admin/users/{userId}/roles` | Identity |
| 66 | Edit Role Permissions | `PUT /admin/roles/{role}/permissions` | Identity |
| 67 | Quote Bag (subtotal, shipping, tax) | `POST /orders/quote` | Sales |
| 68 | Guest Checkout | `POST /orders/guest` | Sales |
| 69 | Guest Order Payment | `POST /orders/guest/{id}/checkout` | Sales |
| 70 | Claim Guest Order | `POST /orders/guest/{id}/claim` | Sales |
| 71 | Expire Unpaid Order | `Sales.ExpireUnpaidOrder` internal command (no HTTP surface) | Sales |
| 72 | Cancel Guest Order | `POST /orders/guest/{id}/cancel` | Sales |
| 73 | Request Guest Order Link | `POST /orders/guest/lookup` | Sales |
| 74 | Browse Storefront Products | `GET /products/storefront` | Catalog |
| 75 | Best Sellers | `GET /orders/best-sellers` | Sales |
| 76 | Sign Out This Device | `POST /auth/revoke/current` | Identity |
| 77 | End Session by Refresh Token | `POST /auth/session/end` | Identity |
| 78 | Name the Current Device | `PUT /auth/sessions/current/device` | Identity |
| 79 | Start Two-Factor Enrollment | `POST /auth/two-factor/enrollment` | Identity |
| 80 | Confirm Two-Factor Enrollment | `POST /auth/two-factor/enrollment/confirm` | Identity |
| 81 | Regenerate Recovery Codes | `POST /auth/two-factor/recovery-codes` | Identity |
| 82 | Turn Off Two-Factor | `POST /auth/two-factor/disable` | Identity |
| 83 | Record Refund or Dispute | `POST /payments/webhook` (`charge.refunded`, `charge.dispute.created`, `charge.dispute.closed`) | Sales |
| 84 | Create Inventory Item | `POST /inventoryitems` | Sales |
| 85 | View Guest Order | `GET /orders/guest/{id}` | Sales |
| 86 | Erase Guest Orders | `POST /orders/guest/anonymize` | Sales |
| 87 | Create Shipping Label | `Sales.CreateShippingLabel` internal command (no HTTP surface) | Sales |
| 88 | Send Order Paid Email | `Sales.SendOrderPaidEmail` internal command (no HTTP surface) | Sales |
| 89 | Send Order Shipped Email | `Sales.SendOrderShippedEmail` internal command (no HTTP surface) | Sales |
| 90 | Send Order Payment Failed Email | `Sales.SendOrderPaymentFailedEmail` internal command (no HTTP surface) | Sales |
| 91 | Send Order Delivered Email | `Sales.SendOrderDeliveredEmail` internal command (no HTTP surface) | Sales |
| 92 | Send Order Cancelled Email | `Sales.SendOrderCancelledEmail` internal command (no HTTP surface) | Sales |
| 93 | Send Guest Order Link Email | `Sales.SendGuestOrderLink` internal command (no HTTP surface) | Sales |
| 94 | Read Sales Audit History | `GET /admin/sales/audithistory/{entity}/{key}` | Sales |
| 95 | Reconcile Payments | `PaymentReconciliationService` background sweep (no HTTP surface) | Sales |
| 96 | Read Identity Audit History | `GET /admin/identity/audithistory/{entity}/{key}` | Identity |
| 97 | Earn Review Entitlement | `Sales.OrderFulfilled.v1` integration event (no HTTP surface) | Catalog |
| 98 | Anonymize Erased Customer's Reviews | `Identity.CustomerErased.v1` integration event (no HTTP surface) | Catalog |
| 99 | Put Product on Sale | `PUT /products/{id}/put-on-sale` | Catalog |
| 100 | Withdraw Product from Sale | `PUT /products/{id}/withdraw` | Catalog |
| 101 | Set Low-Stock Level | `PUT /inventoryitems/{id}/lowstocklevel` | Sales |
| 102 | Read Stock History | `GET /inventoryitems/{id}/movements` | Sales |
| 103 | Cancel Refunded Order | `PUT /orders/{id}/cancel-refunded` | Sales |
| 104 | Orders to Pack | `GET /orders/to-pack` | Sales |
| 105 | Sales Figures | `GET /orders/sales-figures`, `GET /orders/sales-figures/export` | Sales |
| 106 | Take Unsellable Products out of Carts | `Catalog.ProductWithdrawn.v1`, and `Catalog.ProductVariantChanged.v1` with the `Deleted` state (no HTTP surface) | Sales |
| 107 | Publish Stock Availability | `Sales.PublishStockAvailability` internal command and the daily `stock-availability-publish` job (no HTTP surface) | Sales |
| 108 | Record Stock Availability | `Sales.StockAvailabilityChanged.v1` integration event (no HTTP surface) | Catalog |
| 109 | Email Staff Alerts | hourly `staff-alerts` job (no HTTP surface) | Sales |

---

## 1. Identity Module Workflows

### 1.1 User Registration

**Entry Point:** `POST /auth/register`, `AuthController.RegisterAsync()`, AllowAnonymous, `auth-ip`
rate-limit policy, `[NonIdempotent]` (a replay would hand back tokens minted for an earlier call)

**Execution Path:**

```
AuthController.RegisterAsync()  (201 Created)
  -> AuthenticationService.RegisterAsync()   [AuthenticationServiceBase<User> in MMCA.Common]
    -> validate request, registration rate limit (ADR-029: 10 per IP per hour, 429 past it)
    -> EmailExistsAsync() -> Conflict when taken
    -> PasswordHasher.HashPassword() (PBKDF2-HMAC-SHA512, 210,000 iterations, per-user salt)
    -> CreateUser() -> User.Create() factory (default role Customer)
    -> Repository.AddAsync() + UnitOfWork.SaveChangesAsync()
    -> [Domain Event] UserRegisteredHandler (own DI scope, one transaction)
      -> Customer.Create() + User.LinkCustomer(customerId)
    -> [Domain Event] UserRegisteredEmailConfirmationHandler
      -> schedules Identity.SendEmailConfirmation (internal command, ADR-114)
    -> OnUserRegisteredAsync(): untracked re-fetch so the first token carries customer_id
    -> count this registration against the caller's IP
    -> IssueTokensCoreAsync(): access token + a new refresh session row
```

**Business Steps:**

1. Validate registration input (email, password, first name, last name, optional address)
2. Check email is not already registered
3. Hash password with PBKDF2-HMAC-SHA512 (210,000 iterations, per-user salt; `PasswordHasher.cs`)
4. Create User aggregate (IsActive=true, Role="Customer")
5. Persist user: triggers `UserRegistered` domain event
6. `UserRegisteredHandler` creates the Customer profile and links it to the User
7. `UserRegisteredEmailConfirmationHandler` schedules the confirmation email (1.10)
8. Issue an access token (15 min) and a refresh token (7 days, `RefreshTokenExpirationDays`) stored as
   its own refresh-session row ([ADR-097](../adr/097-multi-device-refresh-sessions.md))
9. Return the authentication response with tokens

**Decision Points:**

- Email already exists -> Conflict error
- `UserRegisteredHandler` skips an Admin account (no Customer profile) and creates the Customer for
  any other. Self-registration always creates the Customer role
- A Customer profile with the registering address already exists (typically created by an admin) ->
  the account is deliberately left UNLINKED, because registration does not prove ownership of the
  address; an admin links it through `PUT /users/{userId}/customer-link` (1.11, `UserRegisteredHandler.cs`)

**State Changes:**

- Creates `User` (Active) and one refresh session
- Creates `Customer` (linked via User.CustomerId) unless the address collides

**Domain Events:** `UserRegistered` -> `UserRegisteredHandler` creates the linked `Customer`, which raises `CustomerChanged` with the `Added` state

---

### 1.2 User Login

**Entry Point:** `POST /auth/login`, `AuthControllerBase.LoginAsync()` (MMCA.Common, inherited by
`AuthController`), AllowAnonymous, `auth-ip` rate-limit policy, `[NonIdempotent]`

**Execution Path:**

```
AuthController.LoginAsync()
  -> AuthenticationServiceBase.LoginAsync()
    -> validate request
    -> loginProtection.CheckLockoutAsync()   (ADR-029 exponential-backoff lockout)
    -> FindUntrackedByEmailAsync()            (soft-deleted accounts excluded)
    -> PasswordHasher.VerifyPassword()        (constant-time; failed attempt counted on a miss)
    -> ValidateLoginCandidateAsync()          (Store gate: deactivated account rejected)
    -> CheckEmailConfirmed()                  (inert while RequireConfirmedEmail is false)
    -> ChallengeSecondFactorCountingFailuresAsync()  (only for an account with two-factor on)
    -> tracked re-fetch by id
    -> ResetFailedAttemptsAsync()
    -> IssueTokensCoreAsync()                 (access token + new refresh session row)
    -> RehashPasswordIfNeededAsync()          (best effort, after the tokens are issued)
```

**Business Steps:**

1. Check the lockout state for the address, both from the caller's network and for the account as a
   whole
2. Look up user by email (untracked)
3. Verify password against stored hash+salt
4. Verify user is active (checked AFTER the password, so only the account owner learns it is
   deactivated)
5. When the account has two-factor authentication on (1.12), verify the authenticator or recovery
   code sent with the request
6. Issue new access + refresh tokens; the refresh token lives in its own session row, not on the
   user. An account keeps at most 10 live sessions (`RefreshSessions:MaxActiveSessionsPerUser`); a
   new sign-in past that revokes the oldest
7. Upgrade the stored hash when the hasher reports `NeedsRehash` (the `User` implements
   `IPasswordRehashableUser`); a rehash failure never fails a sign-in that already succeeded
   (`AuthenticationServiceBase.Login.cs`)
8. Return tokens

**Decision Points:**

- Locked out -> refused before any lookup (429 `Auth.TooManyAttempts`)
- Email not found -> Unauthorized (failed attempt counted, same answer as a wrong password)
- Password mismatch -> Unauthorized (failed attempt counted)
- User deactivated -> Unauthorized
- Two-factor on and no code sent -> Unauthorized (`Authentication.TwoFactorRequired`); wrong code ->
  Unauthorized (`Authentication.TwoFactorInvalid`, failed attempt counted)

**State Changes:** a new refresh session row; the password hash when a rehash is due; the
failed-attempt counter reset

---

### 1.3 Token Refresh

**Entry Point:** `POST /auth/refresh`, AllowAnonymous, `[NonIdempotent]`

**Execution Path:**

```
AuthControllerBase.RefreshAsync()
  -> AuthenticationServiceBase.RefreshTokenAsync()
    -> read claims from the expired access token (signature validated, lifetime skipped)
    -> fetch User from the sub claim
    -> ValidateRefreshCandidateAsync()   (Store gate: deactivated account rejected)
    -> session issuer resolves the presented refresh token, with reuse detection, and rotates it
```

**Decision Points:**

- Invalid/expired refresh token -> Unauthorized
- A refresh token that was already rotated is presented again -> treated as reuse:
  Unauthorized, and every live session on the account is revoked
  ([ADR-050](../adr/050-jwt-refresh-token-rotation.md)). The next two cases are the exceptions
- A refresh token a concurrent request rotated less than `RefreshSessions:ReuseGraceSeconds` (10
  seconds by default) ago -> 409 Conflict (`Auth.RefreshSuperseded`) with nothing revoked; the client
  retries with the winner's token rather than signing out
- A refresh token rotated up to `RefreshSessions:LostResponseRecoveryMinutes` (120 in Store) ago whose
  successor was never used -> the successor is rotated in its place and the refresh succeeds, so a
  client that never received the earlier response stays signed in
- User deactivated -> Unauthorized

**State Changes:** the refresh session is rotated (the presented token retired, a successor issued)

---

### 1.4 Token and Session Revocation

| Workflow | Endpoint | Auth | Notes |
|----------|----------|------|-------|
| Revoke all my sessions | `POST /auth/revoke` | Authenticated | Signs the account out on every device (the endpoint has no body to name one device); `[NonIdempotent]`: every call must reach the session store |
| Sign out this device | `POST /auth/revoke/current` | Authenticated | Ends only the session the access token names (its `sid` claim); a token without one ends every session. A session that is already gone still answers 204; `[NonIdempotent]` |
| End session by refresh token | `POST /auth/session/end` | AllowAnonymous | Ends the one live session whose refresh token is in the body, for a client with no usable access token; an unknown or ended token still answers 204; `[NonIdempotent]` |
| List my sessions | `GET /auth/my-sessions` | Authenticated | One row per signed-in device ([ADR-097](../adr/097-multi-device-refresh-sessions.md)); the Profile page links to it ("Manage devices") |
| Revoke one session | `POST /auth/revoke/{sessionId}` | Authenticated | Signs one device out; ownership is checked by the session store, so another account's session id answers 404 exactly as an unknown one does; an already-revoked session also answers 404 (`Auth.SessionAlreadyRevoked`) |
| Name the current device | `PUT /auth/sessions/current/device` | Authenticated | Stores the client's device details on the current session, shown in the session list; 404 (`Auth.SessionNotFound`) when that session is not live |
| List my sign-ins | `GET /auth/my-sign-ins` | Authenticated | The account's latest sign-ins, ended ones included, newest first, at most 50 |

All of them come from `AuthControllerBase` in MMCA.Common and are inherited unchanged by `AuthController`.

---

### 1.5 Change Password

**Entry Point:** `PUT /auth/password`, Requires Authorization (`UserAccountAuthControllerBase`)

**Execution Path:**

```
AuthController.ChangePasswordAsync()
  -> ChangePasswordHandler (workflow in ChangePasswordHandlerBase, MMCA.Common)
    -> account with no stored credential -> Unauthorized
    -> loginProtection.CheckLockoutAsync("password-change:{userId}")   (ADR-029)
    -> Verify current password (a miss counts a failed attempt)
    -> ResetFailedAttemptsAsync()
    -> Hash new password
    -> User.ChangePassword() (raises no domain event)
    -> revoke every live refresh session on the account
    -> SaveChangesAsync()
```

**Decision Points:** Current password incorrect -> Unauthorized (`ChangePasswordHandlerBase.cs`).
Repeated misses lock the change-password path out through the same exponential backoff as sign-in,
on a per-account counter kept separate from the sign-in counter, so the endpoint is not an
unthrottled password oracle for a session holder and a lockout here does not block sign-in.

---

### 1.6 Customer Profile Management

| Workflow | Endpoint | Domain Method | Event |
|----------|----------|---------------|-------|
| Change Name | `PUT /customers/{id}/name` | `Customer.ChangeName()` | `CustomerChanged` (`Updated`) |
| Change Address | `PUT /customers/{id}/address` | `Customer.ChangeAddress()` | `CustomerChanged` (`Updated`) |
| Change Email | `PUT /customers/{id}/email` | `Customer.ChangeEmail()` | `CustomerChanged` (`Updated`) |

All three are owner-or-admin (`OwnerOrAdminFilter`) and conditional: `[SupportsIfMatch]` makes the
`If-Match` header mandatory, 412 on a stale token, 428 when absent
([ADR-035](../adr/035-optimistic-concurrency.md)). Email change refuses an address already held by
another user account or another customer profile (400 `Identity.Customer.EmailInUse`), and a caller
without `identity:customers:manage` (the owner path) may only set the contact address to the sign-in
email of the user linked to that customer (400 `Identity.Customer.EmailMustMatchLogin`);
`CustomerChangeEmailUpdateHandler` holds both checks. The event is raised only when the value changed
(for the name, a case-only edit is stored without one).

### 1.7 Customer CRUD (Admin)

| Workflow | Endpoint | Auth | Notes |
|----------|----------|------|-------|
| Create Customer | `POST /customers` | `identity:customers:manage` | Idempotent via `[Idempotent]` attribute |
| Delete Customer | `DELETE /customers/{id}` | `identity:customers:manage` | Soft delete (IsDeleted=true), raises `CustomerChanged` with the `Deleted` state |
| Get Customer | `GET /customers/{id}` | Authenticated | Owner or admin |
| List Customers | `GET /customers` | `identity:customers:manage` | All customers |
| List Customers (paged) | `GET /customers/paged` | `identity:customers:manage` | Paged |
| Customer Lookup | `GET /customers/lookup` | `identity:customers:manage` | Id/name pairs for pickers |
| Export Customers | `GET /customers/export` | `identity:customers:manage` | CSV streamed to the response body; unscoped by design (`AllowUnscopedExport`) |

The controller is `[Authorize]` plus `OwnerOrAdminFilter`, with the collection reads, the export and
the create/delete actions individually raised to `[HasPermission(IdentityPermissions.CustomersManage)]`.

### 1.8 UI Preferences

| Workflow | Endpoint | Auth | Notes |
|----------|----------|------|-------|
| Read preferences | `GET /auth/preferences` | Authenticated | Stored UI culture/theme, read at login so the choice follows the account across devices |
| Change preferences | `PUT /auth/preferences` | Authenticated | Persists culture ([ADR-027](../adr/027-multi-locale-i18n.md)) and theme ([ADR-028](../adr/028-dark-theme-mode.md)); an omitted field keeps its stored value, and an unsupported culture or a theme other than `light` or `dark` is a 400 |

### 1.9 Data Subject Rights (GDPR/CCPA)

Both endpoints authorize the account owner **or** an Admin, enforced in the handlers rather than by a
controller-wide policy ([ADR-005](../adr/005-soft-delete-vs-erasure.md)).

| Workflow | Endpoint | Auth | Notes |
|----------|----------|------|-------|
| Export personal data | `GET /users/{userId}/export` | Owner or Admin | Portable JSON file of the personal data held for the user (access/portability): the account and customer profile plus a Sales and a Catalog section, each marked unavailable rather than failing the export when its service cannot answer. Behind the `Privacy.DataExport` feature flag; every export is written to the audit trail |
| Erase account | `DELETE /users/{userId}` | Owner or Admin | Deletes the account and irreversibly anonymizes its personal data; distinct from the soft-delete used for ordinary lifecycle. The last active Admin account is refused (409 `User.LastAdmin`), and so is a customer with an open order (409 `User.OpenOrder`, below) |

The export controller is the framework's `DataExportControllerBase`; the erasure is
`UsersController.DeleteAsync` over `DeleteUserCommand` (`ITransactional`, `IUserOwnedRequest`). In one
transaction the erasure soft-deletes and anonymizes the user and the linked customer, and revokes and
anonymizes the account's refresh sessions. Anonymizing the customer raises `CustomerErased`, which Sales
and Catalog consume to clear their own copies. After the save, a deleted-user marker is written (best effort)
so that the access tokens already issued are refused.

**Open orders come first:** the delivery details are needed to ship what was paid for, so before anything
is erased the handler asks Sales, through `ICustomerOpenOrderService`, whether the customer has an open
order: a payment in progress (`PaymentInitiated`), or a `Paid` order that was not refunded in full and
has no lost dispute (`DeliveryDetailsNeededSpecification.cs`). If so the call answers 409
`User.OpenOrder`; if Sales gives no answer it answers 503 `User.OrdersNotChecked`. Either way nothing is
erased, and the rule is the same for the owner and for an Admin (`DeleteUserHandler.cs`). The profile page
shows the reason (`DeleteAccountButton.razor.cs`).

### 1.10 Password Reset and Email Confirmation

All four actions are AllowAnonymous, `[Idempotent]` and throttled by the `auth-ip` policy. They come
from the framework bases `PasswordResetAuthControllerBase` and `EmailConfirmationControllerBase`;
Store's `PasswordResetController` and `EmailConfirmationController` only bind the Store commands.

| Workflow | Endpoint | Handler | Notes |
|----------|----------|---------|-------|
| Forgot password | `POST /auth/forgot-password` | `ForgotPasswordHandler` | The request only schedules `Identity.ForgotPassword` (internal command, ADR-114) and answers 202, so the answer is the same whether or not the address has an account. The command issues the single-use reset token (30 minutes, at most 3 requests per address per hour) and sends the email through `IEmailSender` |
| Reset password | `POST /auth/reset-password` | `ResetPasswordHandler` | Redeems the token, revokes every live refresh session on the account, stores the new hash, then lifts the account-wide lockout; one generic rejection error (401 `Auth.InvalidResetToken`) |
| Send email confirmation | `POST /auth/send-email-confirmation` | `SendEmailConfirmationHandler` | Schedules `Identity.SendEmailConfirmation` and answers 202; the command sends a new link (valid 24 hours) unless the address is unknown or already confirmed |
| Confirm email | `POST /auth/confirm-email` | `ConfirmEmailHandler` | Marks the address confirmed, raises `UserEmailConfirmed`. Besides the token, an account with a password needs proof of ownership: a session of that account, its current password, or a new password. A new password replaces the old one, revokes every live session and turns two-factor off |

Email confirmation is send-only by default: `RequireConfirmedEmail` is `false` in the Identity service
settings, so `IsEmailConfirmed` is recorded and does not gate sign-in. A deployment can turn the gate on
(the `requireConfirmedEmail` parameter of `infra/main.bicep`).

### 1.11 User and Role Administration

| Workflow | Endpoint | Auth | Notes |
|----------|----------|------|-------|
| List users (paged) | `GET /admin/users/paged` | `users:manage` | Generic paged entity path over `UserDTO`, page size capped at 100 (`AdminUsersController.cs`) |
| Get user | `GET /admin/users/{userId}` | `users:manage` | |
| List a user's sessions | `GET /admin/users/{userId}/sessions` | `users:manage` | |
| List a user's sign-ins | `GET /admin/users/{userId}/sign-ins` | `users:manage` | Latest sign-ins, ended ones included, at most 50 |
| Lock user | `POST /admin/users/{userId}/lock` | `users:manage` | `User.Deactivate()` (raises `UserDeactivated`) and revokes every live refresh session; `[NonIdempotent]` so a replay re-evaluates state; locking a locked account succeeds and repeats the revocation |
| Unlock user | `POST /admin/users/{userId}/unlock` | `users:manage` | `User.Reactivate()` (raises `UserReactivated`); `[NonIdempotent]`; 409 when the account is not locked |
| Remove a lost second factor | `POST /admin/users/{userId}/two-factor/remove` | `users:manage` | Removes the account's second factor after the caller writes down how the person was identified (10 to 500 characters), records it on the audit trail, ends every session and emails the person (`TwoFactorRemovalService.cs` over the framework's `TwoFactorRemovalServiceBase<User>`); `[NonIdempotent]`; 409 when the account has no second factor |
| Change role | `PUT /admin/users/{userId}/roles` | `users:manage` | Exactly one role (400 `User.Role.ExactlyOne` otherwise); `User.ChangeRole()` raises `UserRoleChanged`; live sessions stay, and the next token refresh carries the new role; assigning the role the account already holds is a no-op success |
| List roles | `GET /admin/roles` | `roles:manage` | Compiled plus stored grants per role |
| Permission catalog | `GET /admin/roles/catalog` | `roles:manage` | Every role, and every permission the compiled grants of the three modules give to a role: the closed list a stored grant may name |
| Get role | `GET /admin/roles/{role}` | `roles:manage` | |
| Edit role permissions | `PUT /admin/roles/{role}/permissions` | `roles:manage` | Replaces the STORED grants only; refuses `roles:manage` itself and any permission outside the catalog (400), and adding a permission the caller does not hold (403) |
| Link user to customer | `PUT /users/{userId}/customer-link` | `identity:users:manage` | Manual counterpart to the registration link: both records must carry the same address, neither may be linked already (`LinkUserCustomerHandler`): 400 on different addresses, 409 on an existing link |
| Read audit history | `GET /admin/identity/audithistory/{entity}/{key}` | `audit:view` | Recorded changes of one `User` or `Customer`, paged, newest first by default; Catalog and Sales have the same endpoint for their own entities |

The user surface is the framework's `UsersAdminControllerBase` and the role surface is
`RolesAdminControllerBase` ([ADR-116](../adr/116-identity-completions-opt-in.md),
[ADR-020](../adr/020-permission-based-authorization.md)). "Locked" maps onto the existing
`User.IsActive` flag (`UserAdministrationService.cs`), so it takes effect through the sign-in and
refresh gates in 1.2 and 1.3. The framework's `UserAdministrationServiceBase` makes it bite immediately:
it writes the soft-deleted user marker and revokes the sessions (`UserAdministrationServiceBase.cs`).
It also refuses, with 403, a lock, unlock or role change on the caller's own account or beyond the
permissions the caller holds (`UserAdministrationRules.cs`). If the marker cannot be written, the
lock and the session revocation stand and the call answers 503
(`UserAdministration.LockMarkerNotWritten`). Locking again succeeds without saving
anything, and writes the marker and revokes the sessions once more, so the retry repairs it.

The base also maps `POST /admin/users/{userId}/view-as` (read-only support access,
[ADR-137](../adr/137-read-only-view-as-support-access.md)). Store does not use it: no role is granted
`users:view-as`, so the call answers 403.

### 1.12 Two-Factor Authentication

`TwoFactorController` binds the Store commands to the framework's `TwoFactorControllerBase`
([ADR-116](../adr/116-identity-completions-opt-in.md)). Every action works on the caller's own account
and is plain `[Authorize]`, never a permission. The factor is optional by default: no role is required to hold one
(`Authorization:MultiFactor:RequiredForRoles` is empty in the service settings; a deployment can list roles
through the `mfaRequiredRoles` parameter of `infra/main.bicep`).

| Workflow | Endpoint | Auth | Notes |
|----------|----------|------|-------|
| Read status | `GET /auth/two-factor` | Authenticated | Whether the factor is on, and how many recovery codes remain |
| Start enrollment | `POST /auth/two-factor/enrollment` | Authenticated, signed in within the last 10 minutes | Stores a fresh secret and returns it as a key and a provisioning URI for an authenticator app; 409 when the factor is already on |
| Confirm enrollment | `POST /auth/two-factor/enrollment/confirm` | Authenticated, signed in within the last 10 minutes | Verifies a 6-digit code, turns the factor on, returns 10 single-use recovery codes and ends every session on the account; 409 when no enrollment is in progress |
| Regenerate recovery codes | `POST /auth/two-factor/recovery-codes` | Authenticated | Takes an authenticator or recovery code and replaces the whole set of recovery codes |
| Turn off | `POST /auth/two-factor/disable` | Authenticated | Takes an authenticator or recovery code, clears the factor and ends every session on the account |

The four mutations are `[NonIdempotent]`. An older sign-in is refused the two enrollment actions with 403
(`Authentication.TwoFactorRecentSignInRequired`). A wrong code answers 401
(`Authentication.TwoFactorInvalid`) and counts toward a per-account lockout kept separate from the
sign-in counter, and an accepted code cannot be used twice. None of these actions raises a domain event.

---

## 2. Catalog Module Workflows

### 2.1 Category Management

#### Create Category

Every mutation on `CategoriesController` requires `catalog:categories:manage`, stated once at the
controller level; `[PublicCachedReads]` makes the reads anonymous and output-cached.

**Entry Point:** `POST /categories`, `catalog:categories:manage`, `[Idempotent]`

```
CategoriesController.CreateAsync()
  -> CreateCategoryHandler
    -> CategoryCreateRequestValidator (name: required, max 255)
    -> a named parent must exist and not be soft-deleted -> 404 otherwise
    -> Category.Create(id, name, parentCategoryId?) -> raises CategoryChanged (Added)
    -> Repository.AddAsync() + SaveChangesAsync()
  -> evicts the catalog:categories and catalog:products output-cache tags
```

**Response:** 201 Created with `CategoryDTO`

#### Rename Category

**Entry Point:** `PUT /categories/{id}/name`, `catalog:categories:manage`, mandatory `If-Match`

```
CategoriesController.RenameAsync()
  -> RenameCategoryHandler
    -> Validate name (max 255)
    -> Fetch category -> category.Rename(name)
    -> The name is always written (a case-only edit is stored)
    -> Raises CategoryChanged (Updated) only when the name differs case-insensitively
    -> Cache invalidation + evicts the catalog:categories and catalog:products output-cache tags
```

#### Assign Parent Category

**Entry Point:** `PUT /categories/{id}/parentcategory`, `catalog:categories:manage`, mandatory `If-Match`

Sets or clears `ParentCategoryId` to establish hierarchy. No domain event raised. Two refusals:
a parent that does not exist or is soft-deleted (404), and a parent that is this category itself or
whose ancestor chain leads back to it
(`Category.CircularReference`; `CategoryAssignParentUpdateHandler` walks at most 32 ancestors and
refuses on exhaustion). Evicts the `catalog:categories` and `catalog:products` output-cache tags.

#### Delete Category

**Entry Point:** `DELETE /categories/{id}`, `catalog:categories:manage`

Soft delete (`IsDeleted=true`). Refused while products are assigned (`Category.HasProducts`) or child
categories hang beneath it (`Category.HasChildCategories`; `Category.cs`); the delete handler eager-loads both for the check.
Raises `CategoryChanged` with the `Deleted` state and evicts the `catalog:categories` and
`catalog:products` output-cache tags.

#### Query Endpoints

| Endpoint | Auth | Notes |
|----------|------|-------|
| `GET /categories` | AllowAnonymous | Returns all categories (capped at MaxPageSize) |
| `GET /categories/paged` | AllowAnonymous | Paginated with filters, sorting, field projection |
| `GET /categories/lookup` | AllowAnonymous | Returns ID + name pairs for dropdowns |
| `GET /categories/{id}` | AllowAnonymous | Single category with optional FK/children includes |
| `GET /categories/export` | `catalog:categories:manage` | CSV export of every category; unscoped by design (`CategoryManagementController.cs`) |
| `GET /categories/manage`, `/manage/paged`, `/manage/lookup`, `/manage/{id}` | `catalog:categories:manage` | The staff reads: the same shapes, with every product counted and embedded whatever its status, never output-cached (`CategoryManagementController.cs`) |

The anonymous reads are output-cached under the `CategoriesCache` policy. The products they embed and
count are the ones on sale only (`ShopCategoryQueryService.cs`), for every caller.

---

### 2.2 Product Management

#### Create Product

**Entry Point:** `POST /products`, `catalog:products:manage`, `[Idempotent]`

```
ProductsController.CreateAsync()
  -> CreateProductHandler
    -> Validate: name (required, max 100), description (max 4000), brand (max 100, not whitespace-only if provided)
    -> a named category must exist and not be soft-deleted -> 404 otherwise
    -> Product.Create() factory -> status Draft, raises ProductChanged (Added)
    -> Repository.AddAsync() + SaveChangesAsync()
  -> evicts the catalog:products and catalog:categories output-cache tags
```

**Response:** 201 Created with `ProductDTO`, located at the staff read (`GET /products/manage/{id}`),
because the shop does not show a draft

#### Put on Sale / Withdraw from Sale

A product is a `Draft`, `OnSale` or `Withdrawn` (`ProductStatus`), and shoppers see and buy only what is
on sale.

```
 (create) --> Draft --PutOnSale--> OnSale --Withdraw--> Withdrawn
                                      ^                     |
                                      +------PutOnSale------+
```

| Workflow | Endpoint | Rule | Event |
|----------|----------|------|-------|
| Put on sale | `PUT /products/{id}/put-on-sale` | From `Draft` or `Withdrawn`, and the product needs at least one active variant (`Product.Status.AlreadyOnSale`, `Product.Status.NoVariants`) | None |
| Withdraw | `PUT /products/{id}/withdraw` | From `OnSale` only (`Product.Status.NotOnSale`) | `ProductWithdrawn` integration event with the ids of the active variants |

Both live on `ProductAttributesController` under `catalog:products:manage`, are `[Idempotent]`, need
`If-Match`, answer 204 and evict the `catalog:products` and `catalog:categories` output-cache tags. A
withdrawn product keeps its variants, stock record, reviews and past orders.

**Out of the open carts:** Sales' `ProductWithdrawnHandler` removes the event's variants from every active
cart, in batches of 100 carts (`UnsellableCartLines.cs`). A repeated delivery finds nothing left to
remove. A bag kept on a signed-out shopper's device is corrected at its next quote (3.6).

#### Update Operations

| Workflow | Endpoint | Validation | Event |
|----------|----------|-----------|-------|
| Rename | `PUT /products/{id}/name` | Max 100, required | `ProductChanged` (`Updated`) plus the `ProductInfoChanged` integration event (`Updated`) |
| Change Description | `PUT /products/{id}/description` | Max 4000, nullable | None |
| Change Brand | `PUT /products/{id}/brand` | Max 100, nullable, not whitespace-only | None |
| Assign Category | `PUT /products/{id}/category` | Nullable FK; a named category must exist and not be soft-deleted (404) | None |

The four attribute edits live on `ProductAttributesController` (same `/products` prefix), which
requires `catalog:products:manage` at the controller level; each is conditional on a mandatory
`If-Match` header and evicts the `catalog:products` and `catalog:categories` output-cache tags.

#### Delete Product

**Entry Point:** `DELETE /products/{id}`, `catalog:products:manage`. Soft delete, raises `ProductChanged` with the `Deleted` state plus the `ProductInfoChanged` integration event (`Deleted`); a product that was on sale also raises `ProductWithdrawn`, so it leaves the open carts. The product's variants and images are soft-deleted with it, and a child that refuses its own delete fails the whole product delete rather than leaving an active row under a deleted product. The stored image data is deleted in the same save, and the `catalog:product-images` output-cache tag is evicted along with `catalog:products` and `catalog:categories`.

#### Query Endpoints

| Endpoint | Auth | Notes |
|----------|------|-------|
| `GET /products` | AllowAnonymous | Returns all products (capped at MaxPageSize) |
| `GET /products/paged` | AllowAnonymous | Paginated with filters, sorting, field projection |
| `GET /products/lookup` | AllowAnonymous | Returns ID + name pairs for dropdowns |
| `GET /products/storefront` | AllowAnonymous | One page of the public shop: `search`, `categoryId`, `onSale`, `sort`, `pageNumber`, `pageSize` (default 12, capped at MaxPageSize); returns the paged products with category, variants and images plus the `X-Pagination` header (`ProductsController.cs`) |
| `GET /products/variant-lookup` | AllowAnonymous | Returns `ProductVariantCartInfoDTO` rows: the variant detail the cart UI needs without a per-variant round trip. Leaves drafts out; a withdrawn product's variant is still named, with `IsOnSale` false, so an old order can name it |
| `GET /products/{id}` | AllowAnonymous | Single product with optional FK/children includes |
| `GET /products/export` | `catalog:products:manage` | CSV export of every product whatever its status (`ProductManagementController.cs`) |
| `GET /products/manage`, `/manage/paged`, `/manage/lookup`, `/manage/{id}` | `catalog:products:manage` | The staff reads: the same shapes over every product, drafts and withdrawn ones included, filterable by status and never output-cached (`ProductManagementController.cs`) |
| `GET /products/manage/variant-lookup` | `catalog:products:manage` | The variant lookup with drafts included |

Every anonymous product read returns only products on sale (`OnSaleProductsSpecification.cs`), whoever
calls it, an admin included: the answer is output-cached and shared. A draft or withdrawn product asked
for by id is a 404. Each variant carries `IsInStock` and each product an `IsInStock` that is true while any
variant can be bought (2.3).

The anonymous reads ride the `ProductsCache` output-cache policy, whose TTL is 60 seconds rather than
the 5 minutes the other Catalog policies use: a variant's effective price moves on the clock when a
discount window opens or closes, with no mutation to evict on
([ADR-040](../adr/040-authenticated-output-caching-for-public-reads.md)).

**Storefront page:** `GetStorefrontProductsHandler` runs `StorefrontProductsSpecification`. The
search matches the product name OR its description (a contains match, joined only when a term is
given), the category and on-sale filters join only when asked for, and on-sale keeps a product with
at least one variant whose discount is in force now (`StorefrontProductsSpecification.cs`).
The six orderings are typed members of `StorefrontProductSort` rather than client-chosen column names
(`StorefrontProductSort.cs`): `NameAsc` (the default), `NameDesc`, `Newest`, `PriceAsc`,
`PriceDesc` and `TopRated`. The two price orderings sort by the lowest price any variant sells at
right now, the effective price after a discount in force, restated as a translatable expression at
the caller's clock, with a product that has no variants last in both directions; `TopRated` sorts
by average rating and then review count; every ordering ends on name and id so a page boundary is
stable (`StorefrontProductsSpecification.cs`).

---

### 2.3 Product Variant Management

#### Add Product Variant

**Entry Point:** `POST /products/{id}/productvariants`, `catalog:product-variants:manage`, `[Idempotent]`

```
ProductVariantsController.CreateAsync()
  -> AddVariantHandler   (AddVariantCommand: ITransactional)
    -> AddVariantCommandValidator: SKU (optional, max 50), Price (required, not negative; zero allowed;
       no more decimal places than its currency has)
    -> IProductVariantService.SkuExistsAsync() -> global SKU uniqueness check on the SKU as stored
       (trimmed, blank stored as no SKU)
    -> Fetch Product
    -> product.AddProductVariant(variantId, sku, price)
      -> ProductVariant.Create() validates price not negative
      -> Raises no Catalog domain event
    -> SaveChangesAsync()
    -> schedules Catalog.PublishProductVariantChanged (internal command, ADR-114) with the
       database-generated variant id; the transactional pipeline commits that row with the variant
```

**Response:** 201 Created with `ProductVariantDTO`, located at the parent product's staff read
(`GET /products/manage/{id}`); evicts the `catalog:products` and `catalog:categories` output-cache tags.

**Cross-Module:** SKU uniqueness checked via `IProductVariantService`, among variants that are not deleted. The `ProductVariantChanged`
(`Added`) integration event goes out when the scheduled internal command runs, so consumers always
see the real variant id (`AddVariantHandler.cs`).

#### Change Variant SKU

**Entry Point:** `PUT /products/{id}/productvariants/{variantId}/sku`, `catalog:product-variants:manage`, mandatory `If-Match`

SKU uniqueness verified globally (excluding current variant). The body also carries the variant's row version, a second concurrency token beside the header. Raises the `ProductVariantChanged` integration event with the `Updated` state if changed.

#### Change Variant Price

**Entry Point:** `PUT /products/{id}/productvariants/{variantId}/price`, `catalog:product-variants:manage`, mandatory `If-Match`

Price must not be negative (zero is allowed) nor have more decimal places than its currency has. The body also carries the variant's row version. Raises the `ProductVariantChanged` integration event with the `Updated` state if changed. The price edited here is
the LIST price. A variant that carries a discount re-validates it against the new price and the
change is refused when the pair would be inconsistent (a special price no longer below the list
price, or a percentage leaving nothing), so the discount is cleared first. A discount whose window
has already ended prices nothing and does not take part; one that is active or scheduled does.

#### Set Variant Discount

**Entry Point:** `PUT /products/{id}/productvariants/{variantId}/discount`, `catalog:pricing:manage`, mandatory `If-Match`

```
ProductVariantsController.SetDiscountAsync()
  -> SetProductVariantDiscountCommand (If-Match product ETag + VariantRowVersion in the body)
    -> VariantDiscountRules validates kind, percentage, special price, window order, label
    -> ProductVariantSetDiscountRequest.ToDiscount()
      -> VariantDiscount.CreatePercentage() / CreateSpecialPrice() -> Result<VariantDiscount>
    -> product.SetProductVariantDiscount(variantId, discount)
      -> ProductVariant.SetDiscount() runs VariantDiscount.ApplyTo(Price) first
      -> Publishes ProductVariantChanged (Updated) with the LIST price
    -> SaveChangesAsync()
  -> Evicts the catalog:products and catalog:categories output-cache tags
```

Replaces any discount already on the variant. Returns 204; 400 on a broken invariant, 404 on an
unknown product or variant, 412 on a stale ETag, 428 when `If-Match` is missing
([ADR-035](../adr/035-optimistic-concurrency.md) two-token rule: the header carries the product's
ETag, the body carries the variant's row version). The window is picked as whole days, last day
included, and read in the store's time zone (`Store:TimeZoneId`).

#### Clear Variant Discount

**Entry Point:** `DELETE /products/{id}/productvariants/{variantId}/discount`, `catalog:pricing:manage`, mandatory `If-Match`

Returns the variant to its list price, which was never rewritten, so there is nothing to restore.
Clearing a variant that carries no discount changes nothing, so clearing twice is safe. Publishes
`ProductVariantChanged` (Updated) and evicts the `catalog:products` and `catalog:categories` tags. The body carries only the
variant's row version; the status codes match the set action.

#### Discount All Variants

**Entry Point:** `PUT /products/{id}/discount`, `catalog:pricing:manage`, mandatory `If-Match`

```
ProductsController.SetDiscountAsync()
  -> SetProductDiscountCommand (If-Match product ETag)
    -> ProductSetDiscountRequest.ToDiscount() -> Result<VariantDiscount>
    -> product.SetDiscountOnAllVariants(discount)
      -> A product with NO active variant is refused first: Product.NoActiveVariants (400)
      -> ApplyTo() is checked against EVERY active variant's list price FIRST
      -> All-or-nothing: one refusal leaves the product exactly as it was
      -> Publishes one ProductVariantChanged (Updated) per variant, each with its LIST price
    -> SaveChangesAsync()
  -> Evicts the catalog:products and catalog:categories output-cache tags
```

A product whose variants are priced differently either takes the promotion whole or is left
untouched, so a half-discounted catalog page is not reachable. A product with nothing to discount,
because it has no variants yet or every one is soft-deleted, is a 400 rather than a write that
succeeds over an empty set.

#### Remove Product Variant

**Entry Point:** `DELETE /products/{id}/productvariants/{variantId}`, `catalog:product-variants:manage`

Soft delete on variant. Raises the `ProductVariantChanged` integration event with the `Deleted` state and evicts the `catalog:products` and `catalog:categories` output-cache tags. Sales takes the variant out of every active cart (`RemovedVariantCartHandler.cs`).

#### Record Stock Availability

**Entry Point:** the `Sales.StockAvailabilityChanged.v1` integration event, consumed by
`StockAvailabilityChangedHandler`. No HTTP surface.

Stock lives in Sales, and Catalog keeps one answer per variant: whether it can be bought
(`ProductVariant.IsInStock`), never a quantity. Null means Sales has not reported yet, and the shop shows
the variant as available. Each entry carries a version, and one that is not newer than the stored
`StockVersion` is ignored, so late and repeated deliveries do no harm; an unknown variant is skipped. The
`catalog:products` and `catalog:categories` output-cache tags are evicted only when something a shopper
sees changed. The flag is a display hint: the atomic decrement at checkout decides (3.2).

### 2.4 Product Image Management

Behind the `CatalogFeatures.ProductImages` feature gate ([ADR-031](../adr/031-feature-flag-management.md)).
Image binaries live as rows in the Catalog database (`ProductImageData`), not in managed blob storage:
[ADR-045](../adr/045-managed-file-storage-and-avatars.md) is the MMCA.ADC avatar amendment and is not
adopted here, which is why the output cache below exists. Mutations require
`catalog:product-images:manage` (stated at the controller level); retrieval is anonymous and
output-cached for 300 seconds to keep repeated BLOB reads off the database.

| Workflow | Endpoint | Auth | Notes |
|----------|----------|------|-------|
| Read image by id | `GET /products/{productId}/images/{imageId}` | Anonymous | 300s response cache plus the `ProductImagesCache` output-cache policy |
| Upload image | `POST /products/{productId}/images` | `catalog:product-images:manage` | `[Idempotent]`; 201 Created with `ProductImageDTO` and a Location header; 6 MB request limit covering the 5 MB domain constraint plus multipart overhead; JPEG, PNG, GIF or WebP only (checked on the bytes, and stored as the type they prove), at most 10 images per product; `UploadProductImageCommand` is `ITransactional` |
| Delete image by id | `DELETE /products/{productId}/images/{imageId}` | `catalog:product-images:manage` | Soft-deletes the image row and deletes its stored data |
| Reorder images | `PUT /products/{productId}/images/order` | `catalog:product-images:manage` | Mandatory `If-Match`; reassigns display order from the supplied id list, which must name every active image once, the first id becoming the primary image (order 0); `ReorderProductImagesCommand` is `ITransactional` |

Each mutation raises `ProductImageChanged` (`Added`, `Deleted` or `Updated`) on the product and
evicts the `catalog:products` and `catalog:categories` output-cache tags so the next read reflects
the change; an upload or a delete also evicts `catalog:product-images`.

---

### 2.5 Product Reviews

#### Earn the Entitlement (OrderFulfilled -> VerifiedPurchase)

**Entry Point:** the `Sales.OrderFulfilled.v1` integration event, consumed by
`OrderFulfilledHandler` in its own DI scope. No HTTP surface: nothing else in the system creates a
verified purchase.

```
Sales: order.MarkAsDelivered()
  -> raises OrderDelivered (in-process) AND, for a customer's order only, OrderFulfilled
     (integration, line snapshot); a guest order has no account to hold a verified purchase
  -> stamps the delivery date in Order.FulfilledPublishedOn in the same unit of work
  -> outbox row commits with the order write, then ships to the broker

Sales: order.ClaimForCustomer() on a guest order already delivered
  -> raises the same OrderFulfilled for the claiming customer, with the original delivery date

Catalog: OrderFulfilledHandler
  -> resolve the event's variant ids to product ids in ONE projection
     (query filters ignored, so a retired variant on a product still on sale still entitles)
  -> de-duplicate: two sizes of the same shirt are one entitlement
  -> re-read the owning products through the filtered reader: a delisted (soft-deleted) product
     is logged and skipped, so it stays unreviewable
  -> read the order's existing entitlement rows, soft-deleted ones included (first idempotency guard)
  -> VerifiedPurchase.Create() for each missing product, one SaveChangesAsync
```

**Idempotency:** twice over. The existing-rows read means a redelivered event inserts nothing, and the
unique `(OrderId, ProductId)` index (over non-deleted rows) is the backstop for two deliveries racing. Deliveries are
at-least-once, so both halves are load-bearing. A variant that does not resolve is logged and skipped
rather than thrown, because a redelivery would fail on it identically forever and take the customer's
other entitlements down with it.

#### Submit Review

**Entry Point:** `POST /reviews/by-product/{productId}`, authenticated customer, `[Idempotent]`

```
ReviewsController.SubmitAsync()
  -> resolve the caller: customer_id claim (fail closed with 403 when absent, admins not exempt)
  -> reviewer display name read from the token's name claim, never from the body
  -> SubmitReviewHandler
    -> VerifiedPurchase for (customer, product)?  no -> Review.NotVerifiedPurchase
    -> existing review by this customer for this product?  yes -> Review.AlreadyReviewed
    -> entitling order = lowest matching OrderId (the earliest entitlement)
    -> ProductReview.Create() -> validates rating 1..5, title <= 120, body <= 2000
       -> raises ProductReviewChanged (Added), status Published
    -> AddAsync + SaveChangesAsync
  -> evict the catalog:products and catalog:categories output-cache tags

  (then, after commit)
  -> ProductReviewChangedHandler [own DI scope]
    -> recompute AVG/COUNT over the product's published, non-deleted reviews
    -> Product.UpdateRatingSummary(), written only when the summary actually differs
    -> a lost concurrency race on the product is retried in a fresh scope, three attempts in all,
       then abandoned with a warning (the next review event recomputes it)
```

**Response:** 200 OK with `ProductReviewDTO`

#### Revise / Withdraw Review

**Entry Point:** `PUT /reviews/{id}` and `DELETE /reviews/{id}`, owner or Admin

Ownership is checked in the controller and a non-owner is answered **404, not 403**, so the existence
of another customer's review id cannot be probed for; a non-Admin caller with no `customer_id` claim gets
403. The revise path is conditional
([ADR-035](../adr/035-optimistic-concurrency.md)): the `If-Match` header is mandatory and an edit
decided against a stale view answers 412. The delete is unconditional (soft delete; a delete has no
field to lose to a concurrent edit). The owner cannot withdraw a review a moderator hid (400
`Review.HiddenByModerator`); an Admin can. Both raise `ProductReviewChanged`, so the rating summary is
recomputed either way. The frozen `ReviewerName` is deliberately not revisable.

#### Hide / Unhide Review (Moderation)

**Entry Point:** `PUT /reviews/{id}/hide`, `PUT /reviews/{id}/unhide`, `catalog:reviews:moderate`

Both are idempotent at the aggregate (a review already in the target status succeeds without raising a
second event) and conditional on the same `If-Match` terms, so two moderators working from the same
stale list cannot silently overwrite each other. A hidden review leaves the public list and drops out
of the product's rating summary; the moderation list still shows it.

#### Erasure

`CustomerErasedHandler` consumes Identity's `CustomerErased.v1` and anonymizes every review that
customer wrote, hidden and soft-deleted rows included: name, title and body cleared, star rating kept
([ADR-005](../adr/005-soft-delete-vs-erasure.md)). Only rows that still carry personal data are
loaded, so a redelivery finds nothing to do and churns no audit fields. Because the handler runs off
a broker message with no output-cache handle, it publishes `OutputCacheEvictionRequested` for the
`catalog:products` tag, which every replica consumes to drop the cached review list; the cache TTL
is the backstop for a message that never lands.

#### Query Endpoints

| Endpoint | Auth | Notes |
|----------|------|-------|
| `GET /reviews/by-product/{productId}/paged` | Anonymous | Published reviews only, and an empty page for a product that is not on sale (its reviews stay stored), whoever asks, newest first; served in the public review shape (no customer or order id and no reviewer name), and a `sortColumn` outside that shape is a 400; output-cached under the shared `ProductsCache` policy, which caches regardless of auth state (a role-varying response would be served to the wrong caller) |
| `GET /reviews/by-product/{productId}/mine` | Authenticated customer | `HasPurchased` and `CanReview` as separate booleans, plus the caller's own review; the pair is what lets the UI tell "never bought it" apart from "already had their say" |
| `GET /reviews/paged` | `catalog:reviews:moderate` | Every review whatever its status, filterable and sortable; never cached |

The `/reviews` prefix is served by three controllers: `ReviewsController` (public list, submit,
revise, withdraw), `ReviewEligibilityController` (`/mine`) and `ReviewModerationController`
(moderation list, hide, unhide). Page sizes are capped server-side at 100. Every mutation evicts the
`catalog:products` and `catalog:categories` output-cache tags (a category read can embed its
products), because a review moves the stars the product reads carry.

---

## 3. Sales Module Workflows

### 3.1 Shopping Cart

#### Add Item to Cart

The server cart belongs to a signed-in customer (the cart id IS the customer id). A shopper who has
not signed in keeps a device cart instead (4.1) and checks out through 3.5.

**Entry Point:** `POST /shoppingcarts/{customerId}/shoppingcartitems`, Authenticated (owner or admin via `OwnerOrAdminFilter`), `[Idempotent]`, 201 Created

```
ShoppingCartsController.CreateShoppingCartItemAsync()
  -> AddItemCommandValidator (pipeline): quantity > 0, and the resulting line at most
     Sales:MaxQuantityPerLine (10) units
  -> AddItemHandler
    -> IProductVariantService.GetUnitPricesAsync() [cross-module: Catalog], which answers only for
       variants of products on sale
    -> Fetch ShoppingCart by CustomerId
    -> If no cart exists -> ShoppingCart.Create(customerId) -> ShoppingCartChanged (Added)
    -> If cart is CheckedOut -> shoppingCart.Reactivate() (clears items, resets to Active)
    -> shoppingCart.AddShoppingCartItem(variantId, quantity)
      -> If item already in cart -> IncreaseQuantity -> ShoppingCartItemChanged (Updated)
      -> If new item -> ShoppingCartItem.Create() -> ShoppingCartItemChanged (Added)
    -> repository.TouchConcurrencyToken(cart)   (a line write still bumps the cart rowversion)
    -> SaveChangesAsync()
    -> lost a race (the (cart, variant) unique index, or a concurrent checkout moved the
       rowversion) -> run the upsert again in a fresh scope, up to three attempts in all
```

**Decision Points:**

- Product variant doesn't exist or its product is not on sale -> Validation error
  `ShoppingCart.InvalidProductVariant`. Stock is not checked here: the storefront disables the add for a
  sold-out variant, and the quote (3.6) says which lines are short
- Quantity not positive -> Validation error from the request validator (the domain invariant backs it up)
- The line would pass 10 units, counting what the cart already holds -> Validation error
  `ShoppingCartItem.Quantity.TooMany` (`AddItemCommandValidator.cs`, `CustomerOrderLimitsSettings.cs`)
- Cart checked out -> auto-reactivated (all old items cleared)
- A concurrent add of the same variant, or a checkout that committed in between -> the add runs
  again on a fresh read: the twin line's quantity grows, or the checked-out cart is reactivated; losing
  all three attempts surfaces as the shared 409

#### Change Item Quantity

**Entry Point:** `PUT /shoppingcarts/{id}/shoppingcartitems/{variantId}/quantity`

Validates cart is Active, item exists, quantity > 0 and at most 10 (`ChangeItemQuantityCommandValidator.cs`). Raises `ShoppingCartItemChanged` with the `Updated` state, carrying the old and new quantity. Losing a race with a concurrent checkout is not retried here: it answers 409 (`ChangeItemQuantityHandler.cs`).

#### Remove Item

**Entry Point:** `DELETE /shoppingcarts/{id}/shoppingcartitems/{variantId}`

Validates cart is Active. Soft-deletes item. Raises `ShoppingCartItemChanged` with the `Deleted` state.

#### Clear Cart

**Entry Point:** `PUT /shoppingcarts/{id}/clear`

Validates cart is Active. Soft-deletes all items. Raises `ShoppingCartChanged` with the `Updated` state (`ShoppingCart.cs`).

#### Cart Query Endpoints

| Endpoint | Auth | Notes |
|----------|------|-------|
| `GET /shoppingcarts/{id}` | Authenticated + OwnerOrAdmin | The customer's cart with optional children (items). Returns an empty DTO (not 404) when no cart exists yet (lazy cart pattern) |
| `GET /shoppingcarts` | Authenticated | Row-scoped by the ownership specification: a customer sees only their own cart, an admin sees every cart ([ADR-033](../adr/033-resource-ownership-authorization.md)) |
| `GET /shoppingcarts/paged` | Authenticated | Paged, same row-scoping |
| `GET /shoppingcarts/lookup` | `sales:shopping-carts:manage` | Id/name pairs for pickers |
| `GET /shoppingcarts/export` | Authenticated | CSV export under the same row-scoping as the list; only an admin exports unscoped |

Ownership on the collection reads is enforced **in the query**, not against a route value: there is no
owner parameter to compare, so the specification narrows the rows before they are read. The
collection reads also fail closed on a non-admin caller whose `customer_id` claim cannot be resolved
(`RequireResolvableOwner`), rather than reading an unscoped specification.

#### Shopping Cart Status State Machine

```
Active --(MarkAsCheckedOut)--> CheckedOut
  ^     (soft-deletes the items)   |
  +----(Reactivate on AddItem)-----+
        (clears any item left)
```

---

### 3.2 Checkout (Cart to Order): Primary Business Workflow

**Entry Point:** `PUT /shoppingcarts/{customerId}/checkout`, authenticated (owner or admin via
`OwnerOrAdminFilter`), `[Idempotent]`. The optional body is a
`CheckoutDeliveryRequest` (shipping address, billing address, phone); an empty body `{}` still checks
out, with no addresses and no shipping label, which is how the admin cart page checks a cart out on a
customer's behalf (`ShoppingCartsController.cs`). `CheckOutCommand` is **deliberately NOT
`ITransactional`** (`CheckOutCommand.cs`): the handler opens its own transaction around the write
phase only, so the cross-service reads never hold database locks.

```
ShoppingCartsController.CheckOutAsync()
  -> CheckOutCommandValidator (pipeline): delivery rules, at most 10 units per line, and at most
     3 open unpaid orders for the customer
  -> CheckOutHandler
    -> Fetch ShoppingCart with items (NON-tracking snapshot: only names the variants to price)
    -> CheckoutDeliveryMapper.ToDomain(delivery)       (Address invariants; missing billing = shipping)
    -> CheckOutPreflight.ResolveAsync()                [OUTSIDE the transaction, once per checkout]
         -> IProductVariantService.GetUnitPricesAsync(ids)   [cross-module: Catalog]
              each entry is effective price + list price + promotion label (VariantUnitPrice),
              translated into Sales' own OrderLinePricing at the module boundary
         -> reject any variant missing from the price map (deleted, or its product taken off sale,
            between add and checkout)
         -> ICustomerService.GetContactInfoByIdAsync()       [cross-module: Identity, best effort]
    -> CheckOutPreflight.QuoteChargesAsync()            [OUTSIDE the transaction]
         -> OrderChargesCalculator: subtotal, shipping, and sales tax when a ship-to is known
    -> OrderPlacement.PlaceAsync() -> ExecuteInTransactionAsync(WriteAsync):  <-- one retriable transaction
         -> re-read the cart (tracking) and the InventoryItems (non-tracking snapshot)
         -> CheckOutDomainService.Execute():
              1. Validate cart not empty
              2. Validate inventory exists for all items
              3. Fail-fast sufficiency check per item against the point-in-time snapshot
                 (NOT the oversell guard: that is the atomic decrement below)
              4. Build order items (variant + pricing triple + quantity)
              5. Order.Create(customerId, items, customerName, delivery) -> raises OrderChanged (Added)
              6. shoppingCart.MarkAsCheckedOut() -> raises ShoppingCartCheckedOut
         -> OrderQuoteApplier.Apply(order, quote)     -> order.ApplyCharges(shipping, tax)
         -> IPaymentService.EnsureChargeable(order.Total)   (below the provider minimum -> refused)
         -> orderRepository.AddAsync(order)
         -> order.StartPaymentWindow(now)              (the instant the payment deadline counts from)
         -> unitOfWork.SaveChangesAsync()              <-- order insert + cart transition, first, so the
                                                           stock history can name the order
         -> IInventoryAllocationService.DecrementAsync(orderId, decrements)
              atomic conditional UPDATE per variant (ExecuteUpdateAsync); a row that no longer has
              enough stock matches zero rows and fails the Result, rolling the transaction back,
              the order included
              -> one StockMovement (Sale) per variant, and Sales.PublishStockAvailability scheduled
                 for each variant that sold out
         -> PlacedOrderFinalizer.FinalizeAsync(order)
              -> schedules CreateShippingLabelInternalCommand for 5 minutes from now, the label's retry
                 (only when the order has a shipping address)
              -> CheckOutDeadlineScheduler.ArmAsync()  -> schedules Sales.ExpireUnpaidOrder
                 for UnpaidOrderExpiry:Minutes (30) from now, in the SAME transaction
    -> ShippingLabelIssuer.TryIssueAsync(order)              [after commit]
         -> IShippingLabelProvider.CreateLabelAsync() + order.AttachShippingLabel()
            (only when the order has a shipping address; a label failure is logged, never fatal)
    -> Return OrderDTO
```

**Business Steps:**

1. Validate cart exists and has items, and validate the delivery addresses before any cross-service
   call is spent
2. Fetch current pricing from Catalog module, and reject variants that are no longer sold; resolve the
   customer's display name (best effort: an unreachable Identity leaves it null)
3. Quote the charges: shipping is a flat `Shipping:FlatRate` (5.99) waived once the merchandise
   subtotal reaches `Shipping:FreeShippingThreshold` (50) (`ShippingSettings.cs`); sales tax
   is calculated by Stripe Tax only when `Tax:Enabled` is on and a ship-to address is known, and is
   zero otherwise (`TaxSettings.cs`, `OrderChargesCalculator.cs`)
4. Fail-fast inventory sufficiency check against the loaded snapshot
5. Create Order aggregate with OrderLines. Each line freezes the effective price it is charged, the
   list price that price was struck from and the active promotion's label, so the order can say what
   it saved without asking Catalog again. Only the effective price is money owed: the line total and
   the order subtotal follow from it alone. `OrderLine.Savings` and `Order.TotalSavings` are computed
   from the frozen pair on read and never stored
   ([ADR-112](../adr/112-catalog-owned-effective-pricing.md))
6. Apply the quoted shipping and tax: `Order.Total = Subtotal + ShippingCost + TaxAmount`, the amount
   the payment session asks for and a payment has to match (`Order.Checkout.cs`)
7. Transition cart to CheckedOut status
8. Commit the write phase in one explicit transaction: the order insert, the cart transition, the atomic
   inventory decrements with their stock history, the shipping-label retry row and the payment-deadline row
9. After the commit, request the shipping label; when that fails, the retry row issues it later
   (`OrderPlacement.cs`)

**Decision Points:**

- Cart empty -> Validation error
- A cart line above 10 units -> `ShoppingCartItem.Quantity.TooMany`; three open unpaid orders already
  -> `Checkout.OpenOrders.TooMany` until one is paid, cancelled or expired
  (`CheckOutCommandValidator.cs`, `CustomerOrderLimitsSettings.cs`)
- Shipping address present but invalid -> the Address invariant errors, before any pricing
- Product variant no longer exists in Catalog or its product is not on sale -> `ProductVariant.NotFound`,
  naming the offending variant
- Bag changed between the quote and the order (the subtotals differ) -> `Order.Charges.BagChanged`
  Conflict, so the shopper reviews the bag (`OrderQuoteApplier.cs`)
- Total below what the payment provider can charge (including a zero total) -> refused before
  anything is written (`OrderPlacement.cs`)
- Tax enabled and the tax calculation fails -> the checkout stops rather than charging a guessed tax
- Insufficient inventory at snapshot time -> Invariant error (fail-fast)
- Insufficient inventory at commit time -> the conditional UPDATE matches no row, the transaction rolls back
- Inventory record missing -> NotFound (specific missing variant ID reported)
- Commit itself fails -> surfaced as non-retriable `TransactionCommitAmbiguousException`
  ([ADR-107](../adr/107-transaction-execution-contract.md)). The `[Idempotent]` filter stores only a
  2xx answer, so a client retry runs the checkout again: the caller has to check first whether the
  order exists (`OrderPlacement.cs`)

**State Changes:**

- Creates `Order` (status: PendingPayment) with `OrderLine` children, the frozen customer name,
  shipping and billing addresses, phone, `ShippingCost`, `TaxAmount`, `TaxCalculationId` and, when
  there is a ship-to, a `ShippingLabel`
- Decrements `InventoryItem.AvailableQuantity` for each item, and writes one `StockMovement` of kind
  `Sale` naming the order
- `ShoppingCart.Status` -> CheckedOut, with its items soft-deleted (`ShoppingCart.cs`)
- `Order.PaymentWindowStartedOn` stamped
- One `Sales.ExpireUnpaidOrder` internal-command row and, when there is a ship-to, one
  `Sales.CreateShippingLabel` row (3.3)

**Domain Events:** `OrderChanged` (`Added`), `ShoppingCartCheckedOut`.

> **No stock event on the checkout path.** The decrement runs as `ExecuteUpdateAsync`, which
> bypasses the save pipeline (and therefore the audit interceptor and domain-event dispatch) by design:
> that is what makes it a single atomic statement and the real oversell guard. The cancellation
> restore (3.3) returns stock the same way, through `IInventoryAllocationService.IncrementAsync`. The
> stock history and the availability announcement are written by the allocation service itself.
> The admin adjustment endpoints in 3.4 go through the aggregate, and a quantity change raises no
> event there either.

---

### 3.3 Order Lifecycle

#### Order Status State Machine

```
                  InitiatePayment                     MarkAsPaid
 PendingPayment ------------------> PaymentInitiated -------------> Paid -----Ship-----> Shipped
       |                              |          ^                   |                     |
       |         MarkAsPaymentFailed  |          | InitiatePayment   | MarkAsDelivered     | MarkAsDelivered
       |                              v          | (retry)           | (no carrier leg)    |
       |                          PaymentFailed -+                   v                     |
       |                              |                          Delivered <---------------+
       |  MarkAsCancelled             |  MarkAsCancelled
       +-----------------> Cancelled <+  (PaymentInitiated cancels the same way)
                               ^
                               +--- CancelRefunded (admin), from Paid, once refunded in full

 MarkAsPaidManually (admin) reaches Paid from PendingPayment, PaymentInitiated or PaymentFailed.
 MarkAsPaid (webhook, verify-payment, reconciliation sweep, a resumed checkout, or a manual payment
 that finds the Stripe session already paid) reaches Paid from PaymentInitiated only.
```

Each edge is the state class's `CanMark*` guard under `Sales.Domain/Orders/States/`
(`PaymentInitiatedState.cs`, `PaidState.cs`, `ShippedState.cs`).

**Terminal States:** Cancelled, Delivered

**Payment holds:** Ship, and Paid -> Delivered, are refused while a dispute on the payment is open or
lost, or once the payment is fully refunded (`Order.Fulfilment.cs`, `OrderRules.cs`). Shipped -> Delivered is never held, because it only records where the parcel is.

The Cancelled edges are taken by a customer or admin cancel, by the order's own payment deadline
(`Sales.ExpireUnpaidOrder`, below), by the reconciliation sweep, and by an admin closing a paid order that
was refunded in full (Cancel Refunded Order, below); all four land in the same `OrderCancelled`
compensation.

`Shipped` is an optional stop, not a mandatory one: a fulfilment with no tracking to record still goes
Paid -> Delivered directly, which is why Paid keeps both of those edges. The ordinary cancel is refused
from Shipped exactly as it is from Paid. `UpdateShipment` is a self-transition on Shipped. The enum's
numeric values are persisted and travel on the `user_sales_export` gRPC contract, so `Shipped` is
appended LAST in `OrderStatus` even though it sits mid-lifecycle.

#### Create Stripe Checkout Session

**Entry Point:** `POST /orders/{id}/checkout`, Authenticated (owner or admin, ownership validated in
the controller with a 404 for a non-owner and a 403 for a caller with no usable customer claim, `OrdersController.cs`), `[Idempotent]`. A guest order reaches the same use case
through `POST /orders/guest/{id}/checkout` (3.5).

```
OrdersController.CreateCheckoutSessionAsync()
  -> CreateCheckoutSessionHandler   (CreateCheckoutSessionCommand: IHasTimeout, 45 s)
    -> validator: success/cancel URIs must sit on CheckoutRedirectSettings.AllowedRedirectOrigins
       and carry no URL fragment
    -> Fetch Order with OrderLines
    -> order.CanInitiatePayment()   (status gate BEFORE any provider call)
      PendingPayment / PaymentFailed -> new session:
        -> placed more than UnpaidOrderExpiry:MaxHoldMinutes (240) ago -> Order.PaymentHold.Expired
        -> IPaymentService.EnsureChargeable(order.Total)
        -> IPaymentService.CreateCheckoutSessionAsync(..., CheckoutSessionCharges.ForOrder(order, email))
          -> StripePaymentService: separate line items for the merchandise, shipping and sales tax,
             converted to the smallest currency unit and checked to add up to the order total;
             pre-filled payer email (guest ContactEmail, else the token's email claim);
             orderId in the session and payment-intent metadata; ExpiresAt set on the session
        -> order.InitiatePayment(sessionId) -> status PaymentInitiated, raises OrderPaymentInitiated
        -> SaveChangesAsync(); a save lost to a concurrent checkout expires the session just opened
           and answers 409 Order.CheckoutSession.SaveConflict
      PaymentInitiated -> resume the session it is waiting on:
        -> IPaymentService.GetCheckoutSessionStatusAsync(order.StripeSessionId)
          paid for exactly this order (PaymentProof) -> order.MarkAsPaid(), no new session
          expired                                   -> retired via MarkAsPaymentFailed, then a new session
          still open                                -> hand back the SAME checkout page
          taken but unsettled                       -> tell the customer to wait, open nothing
      Paid / Shipped / Delivered / Cancelled -> refused, no provider call
    -> Return sessionId + checkoutUri + CheckoutSessionOutcome (Redirect; AlreadyPaid and
       PaymentPending carry no checkoutUri)
```

**External Interaction:** Stripe API: creates (or reads) the hosted checkout session. A
PaymentInitiated order never re-runs `InitiatePayment`, because the webhook finds the order BY the
stored session id and a second session would orphan the first one's confirmation
(`CreateCheckoutSessionHandler.cs`). The session's own expiry is counted from
its creation and clamped to 31 to 1440 minutes (`StripePaymentService.cs`).

#### Stripe Payment Webhook

**Entry Point:** `POST /payments/webhook`, AllowAnonymous, `[NonIdempotent]` (Stripe sends no
`Idempotency-Key`; replay protection is the signature plus the order's own state),
`[RequestSizeLimit(1_000_000)]`. `ProcessPaymentWebhookCommand` is
**deliberately NOT `ITransactional`** (`ProcessPaymentWebhookCommand.cs`): each branch performs one
atomic `SaveChangesAsync`, and the event handlers run post-commit with no transaction held. The Gateway
exempts `/Payments` from its edge rate limiter; the Sales service meters it itself, 60 anonymous
requests per minute per client address as the service sees it (`RateLimiting:HubPathPrefixes` in the Sales `appsettings.json`, `RateLimitingSettings.cs`).

```
PaymentsController.HandleWebhookAsync()
  -> read the raw body (signature verification needs the unmodified payload)
  -> ProcessPaymentWebhookHandler
    -> IPaymentService.ParseWebhookEvent() (Stripe signature verification)
    -> Route by event type:

      checkout.session.completed:
        -> Find Order by StripeSessionId
           no match, event under 1 hour old -> 503 (Stripe redelivers)
           no match, older -> success, logged for payment review
        -> Already Paid / Shipped / Delivered -> success; a DIFFERENT payment intent is logged
           for payment review as a second charge
        -> Already Cancelled / PaymentFailed -> success, logged for payment review
        -> PaymentProof.IsPaymentForOrder(): Stripe reports the session paid, for exactly the
           order's total in its currency; a different amount is acknowledged and logged for
           payment review
        -> re-read the session from Stripe: it must report the same payment too; a failed read
           asks for a redelivery (503)
        -> order.MarkAsPaid(paymentIntentId, paidOn) -> status Paid, PaidOn stamped, raises OrderPaid

      checkout.session.expired:
        -> Find Order by StripeSessionId
        -> Already PaymentFailed / Cancelled -> success; already Paid -> success, anomaly logged
        -> order.MarkAsPaymentFailed() -> status PaymentFailed, raises OrderPaymentFailed

      payment_intent.payment_failed:
        -> logged only: the session is still open and the customer can submit another card

      charge.refunded / charge.dispute.created / charge.dispute.closed:
        -> recorded on the order (Refunds and Disputes, below)

      Other events: ignored (returns success)
```

**Idempotency:** Already-transitioned orders return success without modification.

**Controller behavior:** Returns 400 only when the event was never ACCEPTED (no body, no signature
header, signature verification failed, no signing secret configured, or an unparseable payload; `PaymentsController.cs`), logged at Critical so the misconfiguration surfaces before Stripe
disables the endpoint (at most one full line per error code per minute on each replica, `WebhookRejectionLogGate.cs`). Every handled outcome past acceptance returns
200, because a retry would fail identically forever. A failed save still surfaces as an error status (409
for a database conflict), so Stripe redelivers, and these outcomes answer 503 for the same reason (`PaymentsController.cs`):

- `Order.PaymentEvent.SessionNotConfirmed`: the completed session could not be re-read from Stripe
  (`ProcessPaymentWebhookHandler.cs`)
- `Order.PaymentEvent.NotYetKnown`: a completed session, a refund or a dispute, less than an hour old,
  that no order carries yet (`ProcessPaymentWebhookHandler.cs`)

**Payment review:** all sales are final and no code issues a refund, so a payment the store cannot match
to its order waits for a person. Every such log line opens with the phrase "Payment needs review"
(`PaymentReview.cs`): a payment for an order already Cancelled or PaymentFailed, a second charge on a paid
order, an amount or currency that is not the order's, a paid session no order carries, and a signed event
that Stripe's own session contradicts. The lines come from the webhook and from every other path that
records a payment (`OrderPaymentRecorder.cs`). The `store-alert-payment-review` rule in `infra/main.bicep`
looks for the phrase every 15 minutes and alerts on the first line; the operator compares the order with
Stripe and refunds there.

**Receipt email:** `OrderPaidHandler` schedules `SendOrderPaidEmailInternalCommand` (ADR-114, `OrderPaidHandler.cs`) rather than sending inline, so an SMTP outage retries instead of losing the
receipt. The command handler re-reads the order and its lines and sends to the customer's Identity
contact, or to the guest's `ContactEmail`. A discounted line prints a struck "Was" amount above the
price charged with the label (HTML-encoded) beneath it, and the order gets a "You saved" total; each
appears only when there is a saving to show. Delivery is at-least-once by decision: a host dying
after the SMTP call re-sends.

#### Refunds and Disputes

**Entry Point:** `POST /payments/webhook` with `charge.refunded`, `charge.dispute.created` or
`charge.dispute.closed`. Store has no endpoint that issues a refund or answers a dispute: both are
made at Stripe, and Store records what Stripe reports. A paid order refunded in full is then closed by
hand (Cancel Refunded Order, below).

```
ProcessPaymentWebhookHandler
  -> Find Order by StripePaymentIntentId
     no match, event under 1 hour old -> 503 (Stripe redelivers)
     no match, older (or no payment intent) -> 200, logged for an operator
  -> charge.refunded          -> order.RecordRefund(refundedTotal, fullyRefunded)
                                 keeps the highest total reported; a refund in another currency is
                                 logged and acknowledged, not recorded
  -> charge.dispute.created   -> order.RecordDisputeOpened()        DisputeStatus -> Open
  -> charge.dispute.closed    -> order.RecordDisputeClosed(lost)    DisputeStatus -> Won or Lost
  -> SaveChangesAsync(); a real change raises OrderChanged (Updated)
```

The webhook never moves the order's status. An open or lost dispute, and a full refund, hold the order from
shipping and from being delivered straight from Paid; a won dispute releases the hold, a lost one keeps
it. A partial refund holds nothing. Every method is idempotent, and a late "opened" event does not
reopen a closed dispute (`Order.Payment.cs`, `ProcessPaymentWebhookHandler.cs`). The
staff order grid and the order page show the dispute and refund as chips beside the status
(`OrderPaymentHoldChips`; the guest order page does not), and the
admin's ship and deliver buttons are disabled with the reason while a hold applies
(`OrderSummaryPanel.razor`).

#### Manual Admin Payment

**Entry Point:** `PUT /orders/{id}/pay`, `sales:orders:manage`, mandatory `If-Match`, no body

Validates status allows manual payment (PendingPayment, PaymentInitiated, or PaymentFailed). A PaymentInitiated order's live Stripe session is retired first: if Stripe reports it already paid, the order is marked paid with the real payment intent, and if the session cannot be expired and Stripe does not report it paid or expired, the override is refused with `Order.Pay.SessionStillPayable` (`PayOrderHandler.cs`). Otherwise sets `StripePaymentIntentId = "manual-admin-override"`, status -> Paid, `PaidOn` stamped. Publishes `OrderPaid`. 204 on success, 412 on a stale token, 428 when the header is absent.

#### Verify Payment (webhook backstop)

**Entry Point:** `PUT /orders/{id}/verify-payment`, owner or Admin (ownership validated in the
controller). `VerifyPaymentCommand` is `IFeatureGated` on `Sales.PaymentVerification`
(`SalesFeatures.cs`), a permanent kill switch over the live Stripe call, and `IHasTimeout` with a
20-second budget.

Polls Stripe directly for the order's checkout session instead of waiting on a webhook, for the case
where webhook delivery failed or is delayed. If Stripe reports the session paid for exactly the order
total (`PaymentProof`), the order is marked Paid exactly as the webhook would have marked it; if the
order is already Paid or is not in a verifiable state, the call succeeds without changes. This is the
reconciliation half of [ADR-054](../adr/054-saga-compensation-and-reconciliation.md): the webhook is
the fast path, this is the backstop that keeps a paid customer from sitting in `PaymentInitiated`
forever.

#### Expire Unpaid Order (payment deadline)

**Entry Point:** the `Sales.ExpireUnpaidOrder` internal command (`ExpireUnpaidOrderInternalCommand`),
scheduled per order by checkout (3.2) and re-armed by `OrderPaymentFailedSagaHandler` on every failed
payment. No HTTP surface.

```
ExpireUnpaidOrderInternalCommandHandler
  -> load the order; gone, or in any status other than PendingPayment or PaymentFailed
     (paid, cancelled, or PaymentInitiated, which the reconciliation sweep below resolves)
     -> success (Debug log, nothing to do)
  -> re-derive the due instant from Order.PaymentWindowStartedOn (not from the schedule time),
     so an older deadline left behind by a re-arm runs as a no-op (Order.Cancellation.cs)
  -> still unpaid and past the window -> order.MarkAsCancelled(PaymentExpired) -> raises OrderCancelled
       -> OrderCancelledSagaHandler returns the stock checkout committed
       -> OrderCancelledHandler schedules the "your unpaid order expired" email
  -> a concurrency conflict (a webhook moved the order first) -> success: the concurrent writer wins
```

The window is `UnpaidOrderExpiry:Minutes` (30, `Enabled: true` in the Sales service settings).
`PaymentReconciliationService` keeps the same window under `PaymentReconciliation:StuckAgeMinutes`
(the host refuses to start when the two differ) and is the backstop for a deadline that was never
written. Every 10 minutes, in batches of 50 and under a distributed lock, it reconciles
`PaymentInitiated` orders against Stripe (paid -> `MarkAsPaid`, expired -> `MarkAsPaymentFailed`) and
expires stranded `PendingPayment` and `PaymentFailed` orders with the same `PaymentExpired` reason
(`PaymentReconciliationService.cs`). It also cancels any order still unpaid past
`UnpaidOrderExpiry:MaxHoldMinutes` (240): a `PaymentInitiated` one has its Stripe session retired
first; it is marked paid instead when that session turns out paid, and left for a later cycle while the
payment is settling
(`PaymentReconciliationService.cs`).

**Payment-failed path:** `OrderPaymentFailedSagaHandler` schedules
`SendOrderPaymentFailedEmailInternalCommand` (the "you can retry" notice) and re-arms the deadline
from now, so a failed payment hands the customer the whole retry window again
(`OrderPaymentFailedSagaHandler.cs`). The email is skipped when the order has left
`PaymentFailed` by the time it runs (`SendOrderPaymentFailedEmailInternalCommandHandler.cs`).

#### Ship Order

**Entry Point:** `PUT /orders/{id}/ship`, `sales:orders:manage`, mandatory `If-Match`

The three fulfilment transitions (ship, shipment, deliver) and the cancel of a refunded order live on
`OrderFulfillmentController`, which shares the `/orders` route prefix with `OrdersController`.

```
OrderFulfillmentController.ShipAsync()
  -> ShipOrderHandler
    -> Shipment.Create(carrier, trackingNumber, shippedOn, estimatedDeliveryOn?, trackingUrl?)
       -> shippedOn is the server's clock, never in the request; tracking number required, max 100
       -> estimated delivery cannot precede the ship date (same day allowed)
       -> a caller-supplied https tracking URL is accepted ONLY for carrier Other
    -> order.Ship(shipment)
       -> validates status is Paid  (Shipped/Delivered/Cancelled refuse)
       -> refuses a held payment: Order.Fulfilment.Disputed or Order.Fulfilment.Refunded
       -> sets Shipment, status -> Shipped, raises OrderShipped
    -> SaveChangesAsync()

  (then, after commit)
  -> OrderShippedHandler [own DI scope]
    -> schedules SendOrderShippedEmailInternalCommand (order id only, ADR-114)
  -> SendOrderShippedEmailInternalCommandHandler
    -> re-reads the order and its shipment, so a correction made before the send goes out corrected
    -> recipient: ICustomerService.GetContactInfoByIdAsync(), or the guest's ContactEmail
    -> IEmailSender: carrier, tracking number, tracking link, dates
    -> a missing order, customer or shipment completes the row with a log line; an SMTP fault
       fails the row and is retried
```

The mock shipping label printed at checkout (3.2) is separate from this shipment: it is issued by
`MockShippingLabelProvider` and shown only in the admin order view.

The tracking link is **computed** from the carrier's own template plus the tracking number for UPS,
FedEx, USPS and DHL, so the URL is written down in exactly one place and the client renders whatever
arrives rather than rebuilding a carrier URL of its own. Only `Carrier.Other` carries a stored URL.

**Response:** 204 No Content. 412 when the `If-Match` token is stale, 428 when the header is absent.

#### Correct Shipment

**Entry Point:** `PUT /orders/{id}/shipment`, `sales:orders:manage`, mandatory `If-Match`

Same request body as `ship`, because the shipment is a value object and a correction replaces it whole
rather than patching a field, except the original ship date, which is kept
(`UpdateShipmentHandler.cs`). Allowed from Shipped only; the status does not move, and `OrderShipped`
is raised again on purpose so a customer who was told the wrong tracking number gets the right one
(the notification is a re-send, not a duplicate). Kept as a separate endpoint from `ship` deliberately:
`ship` must refuse an already-shipped order and this one must refuse an order that never shipped, so
folding them together would make "silently re-ship" indistinguishable from "fix the tracking number".

#### Deliver Order

**Entry Point:** `PUT /orders/{id}/deliver`, `sales:orders:manage`, mandatory `If-Match`

Validates status is Paid **or** Shipped, and refuses a held payment when the order goes straight from
Paid. Status -> Delivered, `FulfilledPublishedOn` stamped with the delivery instant in the same unit of work. Raises the in-process `OrderDelivered` and, for a customer's order, the
`OrderFulfilled` integration event carrying the delivered line snapshot, which Catalog turns into the
verified-purchase entitlements behind product reviews (Section 2.5). A guest order raises
`OrderDelivered` only, since it has no account to hold an entitlement
(`Order.Fulfilment.cs`); its `OrderFulfilled` is raised if it is later claimed (3.5). The snapshot travels on the event because the
consumer lives in another service and cannot query back ([ADR-006](../adr/006-database-per-service.md)),
which is also why callers load `OrderLines` with the aggregate.

**Delivery email:** `OrderDeliveredHandler` schedules `SendOrderDeliveredEmailInternalCommand`
(ADR-114, order id only) after the commit; a scheduling failure is logged, not thrown, because the
order is already Delivered (`OrderDeliveredHandler.cs`). The handler tells the order's
recipient (the customer through `ICustomerService`, or a guest's `ContactEmail`, `OrderRecipient`)
that the order arrived (`SendOrderDeliveredEmailInternalCommandHandler.cs`).

The admin order grid searches tracking numbers: the filter name `ShipmentTrackingNumber` maps to the
scalar column the owned shipment flattens onto, so it is one server-side CONTAINS rather than a client
scan.

#### Cancel Order

**Entry Point:** `PUT /orders/{id}/cancel`, Owner or Admin (ownership validated in the controller),
mandatory `If-Match`, no body

```
OrdersController.CancelAsync()
  -> CancelOrderHandler   (rules in OrderCancellation, shared with the guest cancel, 3.5)
    -> Fetch Order; refuse a stale If-Match token first (OrderConcurrency.EnsureCurrent)
    -> leaving PaymentInitiated: retire the live Stripe checkout session inline
       (PaymentSessionRetirement); a session Stripe reports PAID refuses the cancellation
       (Order.Cancel.PaymentAlreadyCompleted); an unreachable Stripe does not stop it
    -> order.MarkAsCancelled()
      -> Validates status is PendingPayment, PaymentInitiated, or PaymentFailed
      -> Status -> Cancelled, publishes OrderCancelled
    -> SaveChangesAsync()          <-- cancellation commits here; no inventory work inline

  (then, after commit)
  -> OrderCancelledSagaHandler  [ADR-054 compensating action, own DI scope]
    -> unitOfWork.ExecuteInTransactionAsync(RestoreAsync):    <-- one transaction
      -> Skip if order.InventoryRestored is already set (idempotent under redelivery)
      -> validate the restore against a non-tracking inventory snapshot (soft-deleted rows included)
      -> order.MarkInventoryRestored() + SaveChangesAsync (the order rowversion takes the row first)
      -> IInventoryAllocationService.IncrementAsync(orderId, ...): atomic relative UPDATE per line,
         one StockMovement (OrderCancelled) per variant, and the availability announcement for a
         variant that is back in stock
      -> the marker, the stock increases and their history commit together
  -> OrderCancelledHandler      [notification, independent of the saga]
    -> schedules SendOrderCancelledEmailInternalCommand(orderId, reason)   (ADR-114)
    -> SendOrderCancelledEmailInternalCommandHandler
      -> recipient: OrderRecipient (the customer, or the guest's ContactEmail)
      -> Requested: "Order Cancelled"; PaymentExpired: "Your unpaid order expired";
         Refunded: "Order Refunded and Cancelled"
```

**Cancellation email:** every cancellation path raises the same `OrderCancelled`, which carries an
`OrderCancellationReason`: `Requested` for a customer, guest or admin cancel, `PaymentExpired` for
the payment deadline and the reconciliation sweep, `Refunded` for a paid order closed after a full refund (`OrderCancellationReason.cs`, `Order.Cancellation.cs`). The reason rides the event and the internal command row only; no column stores it.
`OrderCancelledHandler` schedules the notice beside the inventory saga, neither depending on the
other (`OrderCancelledHandler.cs`), and the send picks the wording from the reason, so an
order the shopper never cancelled is described as an expired unpaid order whose items were released
(`SendOrderCancelledEmailInternalCommandHandler.cs`).

**Inventory Impact:** All reserved inventory is restored on cancellation, by a **compensating handler
that runs after** the cancellation transaction, not inside it ([ADR-054](../adr/054-saga-compensation-and-reconciliation.md)).
`Order.InventoryRestored` is the idempotency marker, committed in the same transaction as the
restoration, so an at-least-once redelivery cannot double-restore; the order's rowversion token makes
two concurrent deliveries mutually exclusive. The same saga runs whatever cancelled the order: a
customer or admin here, a guest from the private link (3.5), the payment deadline, the
reconciliation sweep, or an admin closing a refunded order. Splitting compensation out of `CancelOrderHandler` is what lets further actions
(the cancellation email above is one) be added as new handlers rather than edits. The one compensating
step that stays inline is retiring the payment session, because it has to answer "has this already been paid?" BEFORE the cancellation commits.

#### Cancel Refunded Order

**Entry Point:** `PUT /orders/{id}/cancel-refunded`, `sales:orders:manage`, `[Idempotent]`, mandatory
`If-Match`, no body

```
OrderFulfillmentController
  -> CancelRefundedOrderHandler
    -> order.CancelRefunded()
      -> status is Paid                     else Order.CancelRefunded.NotPaid
      -> the payment was refunded in full   else Order.CancelRefunded.NotFullyRefunded
      -> Status -> Cancelled, raises OrderCancelled (reason Refunded)
    -> SaveChangesAsync()
```

Staff refund at Stripe first; the webhook records the refund, and this call then closes the order. It
makes no Stripe call. The saga above returns the stock and the customer is told by email. A partial refund
does not qualify, a dispute does not block it, and a shipped or delivered order cannot be closed this way.
The order page shows "Cancel refunded order", with a confirmation, only while the order qualifies
(`OrderSummaryPanel.razor`).

#### Staff Alerts

**Entry Point:** the `staff-alerts` scheduled job (`StaffAlertsJob.cs`), every hour on the hour. No HTTP
surface.

| Alert | What it reports | Repeats |
|-------|-----------------|---------|
| Orders waiting to ship (`OverdueOrderAlert.cs`) | Paid orders that have waited `StaffAlerts:UnshippedWorkingDays` (2) working days since `PaidOn`, unless a dispute or a refund holds them | Once per order (`Order.OverdueAlertSentOn`) |
| Low stock (`LowStockAlert.cs`) | Items at or below their low-stock level (3.4) | Once, until the stock goes above the level or the level changes |

A working day is Monday to Friday in the store's time zone (`Store:TimeZoneId`, `America/New_York`);
public holidays count as working days (`WorkingTime.cs`). Each alert is one plain-text email per run listing everything
found, with links to the storefront's staff pages. It names order numbers and products, never a customer.
The email goes out first and the rows are marked after it, so a failure in between can repeat an email but
never lose one. `StaffAlerts:Enabled` is off by default and on in production, where the recipient is the
address the operations alerts use (`infra/main.bicep`); enabled with no recipient, the job logs a warning
and sends nothing.

#### Internal Commands

Work that has to survive a restart runs as a stored internal command
([ADR-114](../adr/114-internal-commands-durable-job-queue.md)): a row in the Sales
database, run by the framework processor and retried with backoff up to 8 attempts
(`InternalCommands:MaxAttempts` in the Sales `appsettings.json`). None has an HTTP surface, and each
row carries ids and enum values only, never a name, an email address or a token.

| Command | Scheduled by | What it does |
|---------|--------------|--------------|
| `Sales.CreateShippingLabel` | Checkout and guest checkout, due 5 minutes later (`PlacedOrderFinalizer.cs`) | Issues the label when the attempt right after the commit did not; nothing to do when the order has a label, has no ship-to or is cancelled. A provider failure fails the row, which is retried (`ShippingLabelIssuer.cs`) |
| `Sales.ExpireUnpaidOrder` | Checkout, and every failed payment | Cancels the order when its payment window has passed (above) |
| `Sales.SendOrderPaidEmail` | `OrderPaidHandler` | The receipt, with the lines, savings and total |
| `Sales.SendOrderShippedEmail` | `OrderShippedHandler`, on ship and on a corrected shipment | Carrier, tracking number, link and dates |
| `Sales.SendOrderPaymentFailedEmail` | `OrderPaymentFailedSagaHandler` | The "you can retry" notice, only while the order is still `PaymentFailed` |
| `Sales.SendOrderDeliveredEmail` | `OrderDeliveredHandler` | Tells the recipient the order arrived |
| `Sales.SendOrderCancelledEmail` | `OrderCancelledHandler` | The cancellation notice, worded by the reason |
| `Sales.SendGuestOrderLink` | The find-my-order request (3.5) | Emails a new private link and retires the earlier ones |
| `Sales.PublishStockAvailability` | `StockAvailabilityAnnouncer`, together with the stock change, when a variant sells out or comes back, and when a stock record is created or restored | Publishes `StockAvailabilityChanged` with the variants' current availability (3.4) |

Every order email goes to the address `OrderRecipient` resolves: the customer's through
`ICustomerService`, or a guest order's `ContactEmail` (`OrderRecipient.cs`).

#### Read Sales Audit History

**Entry Point:** `GET /admin/sales/audithistory/{entity}/{key}`, `audit:view`

Returns one page of the recorded field changes of one `Order`, `ShoppingCart` or `InventoryItem`,
newest first by default; any other entity name is refused (`AuditHistoryController.cs`). Each change is
recorded in the same transaction as the write it describes and kept for 90 days
(`AuditTrail:RetentionDays` in the Sales `appsettings.json`). The order page shows it to a viewer who
holds the permission (`OrderDetail.razor`).

#### Order Query Endpoints

| Endpoint | Auth | Notes |
|----------|------|-------|
| `GET /orders` | Authenticated | Customers see only own orders (OrdersByCustomerSpecification); admins see all. Newest first, capped at the maximum page size |
| `GET /orders/paged` | Authenticated | Paginated with same ownership filter |
| `GET /orders/{id}` | Authenticated | Single order with optional includes; the `ETag` header is the token the `If-Match` writes above need |
| `GET /orders/lookup` | `sales:orders:manage` | Id/name pairs for pickers |
| `GET /orders/export` | Authenticated | CSV export under the same ownership specification; only an admin exports unscoped (`AllowUnscopedExport`) |
| `GET /orders/to-pack` | `sales:orders:manage` | The packing list, below |
| `GET /orders/sales-figures`, `GET /orders/sales-figures/export` | `sales:reports:view` | The sales figures as JSON or CSV, below |

**Filters:** beside the usual column filters, the list and the export take `PlacedFrom` and `PlacedTo`, the
first and last day an order was placed, as `yyyy-MM-dd` days in the store's time zone
(`OrderPlacedDayFilters.cs`); a value that is not such a day is a 400 `Order.PlacedDate.Invalid`. A customer
name filter matches the name frozen on the order.

The query endpoints fail closed on a non-admin caller whose `customer_id` claim cannot be resolved
(`RequireResolvableOwner`), so a claim-less Customer token reads nothing rather than every order
([ADR-033](../adr/033-resource-ownership-authorization.md)). A guest order (null `CustomerId`) is
never returned to a customer by these endpoints; it is read through its private link (3.5).

#### Orders to Pack

**Entry Point:** `GET /orders/to-pack`, `sales:orders:manage`

One page (25 by default, 100 at most) of the orders that can ship: `Paid`, not refunded in full, and with
no open or lost dispute, the oldest payment first (`OrdersToPackSpecification.cs`). Each row carries the
order number, when it was paid, the customer name, the unit count, the shipping address, and its lines
with product name, SKU and quantity, named from Sales' own copies on the inventory record
(`GetOrdersToPackHandler.cs`). Shipping happens on the order page.

#### Sales Figures

**Entry Point:** `GET /orders/sales-figures?from=&to=`, and `/orders/sales-figures/export` for the same
figures as CSV; both `sales:reports:view`, a permission of its own

- **Period:** two days in the store's time zone, both included; the last 30 days when none is given, 366
  days at most (`SalesPeriod.cs`)
- **What counts:** an order that is Paid, Shipped or Delivered and was not refunded in full, on the day it
  was paid (`SoldOrder.cs`)
- **By day:** orders and money taken, every day of the period listed. The money is the order total,
  shipping and tax included, less what was refunded, taken off the day the order was paid
- **By product variant:** units and money at the price charged, before shipping, tax and partial refunds,
  so the two sets of amounts do not add up to each other
- **Refusals:** a period out of range, reversed or too long is a 400 (`Order.SalesFigures.Period.*`);
  sales in more than one currency are a 409 (`Order.SalesFigures.MixedCurrencies`)

The figures carry product names and amounts only, never a customer (`SalesFiguresDTO.cs`).

---

### 3.4 Inventory Management

| Workflow | Endpoint | Auth | Behavior |
|----------|----------|------|----------|
| Create | `POST /inventoryitems` | `sales:inventory:manage`, `[Idempotent]` | Starts a variant's stock record and its history (`Opening`), 201. 409 `Inventory.AlreadyExists` when a live record exists, a soft-deleted one is restored with the given quantity, 400 for a variant Catalog does not know (`CreateInventoryItemHandler.cs`) |
| Increase | `PUT /inventoryitems/{id}/increaseinventory` | `sales:inventory:manage` | Adds quantity, validates > 0; recorded as goods received, with an optional reason; mandatory `If-Match`, because a relative adjustment must not stack on a version the caller never saw |
| Decrease | `PUT /inventoryitems/{id}/decreaseinventory` | `sales:inventory:manage` | Subtracts, validates sufficient stock; a correction, so it needs a reason; mandatory `If-Match` |
| Set | `PUT /inventoryitems/{id}/setinventory` | `sales:inventory:manage` | Absolute set of an existing record (404 when there is none); a correction, so it needs a reason; mandatory `If-Match` |
| Low-stock level | `PUT /inventoryitems/{id}/lowstocklevel` | `sales:inventory:manage`, `[Idempotent]` | Sets the quantity at which staff are alerted, or clears it (null, no alert); not negative; mandatory `If-Match`, 204 |
| History | `GET /inventoryitems/{id}/movements` | `sales:inventory:manage` | The record's stock history, newest first, 20 a page by default and 100 at most (`StockMovementsController.cs`) |
| Bulk set | `PUT /inventoryitems/bulk-setinventory` | `sales:inventory:manage` | Sets up to 500 existing records in one save, under one reason for the whole batch. Each entry carries its own `rowVersion` (400 when missing), a repeated variant id is also 400, a variant with no live record answers 404, and one stale entry fails the whole batch with 409; returns a `BulkSetInventoryResultDTO` with the number updated (`BulkSetInventoryHandler.cs`, `BulkSetInventoryRequestValidator.cs`) |
| List | `GET /inventoryitems` | `sales:inventory:manage` | All inventory items |
| List (paged) | `GET /inventoryitems/paged` | `sales:inventory:manage` | Paged inventory items |
| Get By ID | `GET /inventoryitems/{id}` | `sales:inventory:manage` | Single inventory item |
| Lookup | `GET /inventoryitems/lookup` | `sales:inventory:manage` | Id/name pairs, inherited from `EntityControllerBase` |
| Export | `GET /inventoryitems/export` | `sales:inventory:manage` | CSV export, inherited; unscoped by design (`AllowUnscopedExport`) |

All mutation operations validate that the product variant exists through `IProductVariantService`
(`ExistsAsync` per item, `GetExistingIdsAsync` for the bulk set). `IncreaseInventory` and
`DecreaseInventory` both route through `SetInventory` (`InventoryItem.cs`). A
quantity change raises no domain event: `InventoryItemChanged` marks only that a record was created,
deleted or restored (`InventoryItemChanged.cs`). A new variant needs no manual step: Sales creates its
zero-stock record when `ProductVariantChanged` arrives (`ProductVariantChangedHandler.cs`).

Both controllers are `[HasPermission(SalesPermissions.InventoryManage)]`; there is no anonymous
inventory read. What a shopper learns about stock is the availability flag below and the shortages of a
quote (3.6).

#### Stock History

Every change of a quantity writes one `StockMovement`: the kind, the change, the quantity after it, the
reason, the order, and who and when. A movement is permanent: it cannot be edited, and its delete is always
refused (`StockMovement.Permanent`). Setting a quantity to what it already is records nothing.

| Kind | Written by | Reason | Order |
|------|------------|--------|-------|
| `Opening` | A created or restored stock record | None | None |
| `GoodsReceived` | An increase | Optional | None |
| `Correction` | A decrease, a set or a bulk set | Required, at most 200 characters (`StockMovement.Reason.Required`, `StockMovement.Reason.TooLong`) | None |
| `Sale` | Checkout and guest checkout (3.2, 3.5) | None | The order |
| `OrderCancelled` | The cancellation saga (3.3) | None | The order |

The checkout and cancellation lines are written by `InventoryAllocationService` in the transaction that
moves the stock.

#### Low Stock

An item is low (`IsLowStock`) while its quantity is at or below its low-stock level; an item with no level
is never low. The list filters on it, and the hourly job emails staff (3.3, Staff Alerts).

#### Publish Stock Availability

Sales tells Catalog whether a variant can be bought, never how many are left. When a stock change crosses
zero in either direction, and when a record is created or restored, `StockAvailabilityAnnouncer` schedules
`Sales.PublishStockAvailability` with that change; the command publishes `StockAvailabilityChanged` with
the current state and a version per variant. A failure to schedule is logged and does not fail the stock
change. The `stock-availability-publish` job sends every variant once a day (07:00 UTC, 200 variants per
event), which repairs anything missed (`PublishAllStockAvailabilityJob.cs`).

---

### 3.5 Guest Checkout

A shopper who has not signed in can buy without an account. The order keeps the guest's name, email,
phone and addresses itself (`Order.CustomerId` is null, `Order.IsGuest` is true), and a private
access token is the guest's only credential for it. Every action but the claim and the erasure is anonymous; the token
travels in the `GuestOrderHeaders.AccessToken` request header, and every refusal (wrong token, a
customer's order, an order already claimed, an order that does not exist) answers the same NotFound,
so the endpoints cannot be used to learn which order numbers exist (`GetGuestOrderHandler.cs`).

| Workflow | Endpoint | Auth | Notes |
|----------|----------|------|-------|
| Place guest order | `POST /orders/guest` | AllowAnonymous, `[Idempotent]`, `auth-ip` rate limit | 201 with the order and its access token (`GuestCheckoutResponse`) |
| View guest order | `GET /orders/guest/{id}` | AllowAnonymous + access token | The order with its lines, and the row version its cancel sends back as `If-Match`; 404 for every refusal |
| Pay for guest order | `POST /orders/guest/{id}/checkout` | AllowAnonymous + access token, `[Idempotent]` | Checks the token, then runs the same `CreateCheckoutSessionCommand` as 3.3 |
| Claim into an account | `POST /orders/guest/{id}/claim` | Authenticated + access token, `[NonIdempotent]` | Moves the order into the caller's account; 403 when the account has no customer profile, 404 when the account's email is not the order's contact email |
| Cancel guest order | `POST /orders/guest/{id}/cancel` | AllowAnonymous + access token, mandatory `If-Match`, `[NonIdempotent]` | `GuestCancelOrderCommand` checks the token, then applies the same rules as a customer's cancel (`OrderCancellation`, 3.3); 204, and every refusal (a stale token and a status that can no longer be cancelled included) answers 404, except a race lost at the save, which is 412. A missing `If-Match` is 428 and a malformed one 400 (`GuestOrdersController.cs`) |
| Request a new link | `POST /orders/guest/lookup` | AllowAnonymous, `[Idempotent]`, `auth-ip` rate limit | Order number and checkout email; 202 with no body whether or not an order matched, 400 only for malformed input (`GuestOrdersController.cs`) |
| Erase guest orders | `POST /orders/guest/anonymize` | `users:manage`, `[NonIdempotent]` | Clears the name, contact email, phone and both addresses of every unclaimed guest order placed with one email, and returns the number cleared; 409 `Order.GuestErasure.OpenOrder`, with nothing changed, while one of them still has to ship (`GuestOrderErasureController.cs`) |

**Place guest order:**

```
GuestOrdersController.PlaceOrderAsync()
  -> GuestCheckOutCommandValidator (pipeline): at most 50 lines, 10 units per variant, and 3 open
     unpaid guest orders for the email
  -> GuestCheckOutHandler   (GuestCheckOutCommand: NOT ITransactional)
    -> CheckoutDeliveryMapper.ToDomain(request.Delivery)   (shipping address REQUIRED for a guest)
    -> CheckOutPreflight.ResolvePricesAsync(variantIds)    [OUTSIDE the transaction]
    -> CheckOutPreflight.QuoteChargesAsync(lines, prices, shipTo)
    -> mint the access token: GuestOrderLinks.NewAccessToken(), 32 random bytes, base64url (256 bits)
    -> unitOfWork.ExecuteInTransactionAsync(WriteAsync):
         -> inventory snapshot for existence + fail-fast sufficiency
         -> CheckOutDomainService.ExecuteForGuest() -> Order.CreateForGuest()
              (guest name, contact email and token validated; only the token's SHA-256 hash is kept)
         -> OrderQuoteApplier.Apply() + IPaymentService.EnsureChargeable()
         -> AddAsync, StartPaymentWindow, SaveChangesAsync, then the atomic inventory decrements
            with their stock history
         -> PlacedOrderFinalizer: recount the email's open orders inside the transaction
              (Order.GuestOpenOrders.TooMany rolls it back), then label retry + payment deadline (3.2)
    -> ShippingLabelIssuer.TryIssueAsync(order)            [after commit, as in 3.2]
    -> GuestOrderPlacedNotifier.NotifyAsync(order, token)   [after commit, best effort]
         -> "Order Received" email with the private link
            <storefront origin>/orders/guest/{id}#t=<token>
    -> Return order + token
```

The lines come from the shopper's device cart (`GuestCheckoutRequest.Lines`), not from a server cart.
The plaintext token exists only in the first checkout response and in the order-received email (an
`[Idempotent]` replay of the request carries no token, `GuestCheckoutCreatedResult.cs`): the order
stores `GuestAccessTokenHash`, an upper-hex SHA-256 compared in constant time (`Order.GuestAccess.cs`), so
a database read cannot open anyone's order. That is also why the email is sent inline rather than as
an internal command, whose row would put the plaintext back at rest (`GuestOrderPlacedNotifier.cs`).
The token sits in the URL FRAGMENT, which the browser never sends to a server, so it stays out of
request logs and Referer headers.

**Limits:** the validator's caps are `GuestCheckOutCommandValidator.cs`, with the open-order
limit in `CheckoutRedirectSettings.cs`. At most 3 guest emails an hour (order-received and new-link
together) go to one address (`CheckoutRedirectSettings.cs`); past that the order is still placed, and
the email is skipped. The limit is not enforced while its counter store is unavailable.

**Claim:** `ClaimGuestOrderHandler` checks the token against the stored hash and the account's email
against the order's contact email (`ClaimGuestOrderHandler.cs`), then
`Order.ClaimForCustomer(customerId)` sets `CustomerId`, clears `GuestAccessTokenHash` (the account,
not the link, is the credential from then on) and raises `OrderChanged` (`Updated`). Claiming an order
that was already delivered also raises `OrderFulfilled`, so its review entitlements are written then
(`Order.GuestAccess.cs`). The guest order page offers the claim to a signed-in shopper, and
right after registering from the order's own details.

**Cancel:** the guest order page offers Cancel while the order is unpaid (PendingPayment,
PaymentInitiated or PaymentFailed) and no successful Stripe return is being confirmed, after a confirmation (`GuestOrderDetail.razor.cs`, `GuestOrderDetail.Lifecycle.razor.cs`). The handler loads the order, checks the token, then
applies the customer's cancel rules: the live Stripe session is retired, the
cancellation saga returns the stock, and the cancellation email goes to `ContactEmail` (3.3).

**Request a new link (find my order):**

```
GuestOrdersController.RequestLinkAsync()
  -> RequestGuestOrderLinkHandler
    -> load the order; no match unless it is an UNCLAIMED guest order whose ContactEmail equals
       the given email (trimmed, case-insensitive; Order.IsGuestOrderFor)
    -> on a match: schedule SendGuestOrderLinkInternalCommand(orderId)   (ADR-114), unless the
       address has had its 3 guest emails this hour
    -> every outcome (match, wrong email, customer's or claimed order, unknown number, the hourly
       limit, a scheduling failure) -> Result.Success -> 202
  -> SendGuestOrderLinkInternalCommandHandler
    -> still a guest order with a contact email and a storefront origin configured, else
       success with a log line and NO token change
    -> mint a new token, Order.ReplaceGuestAccessToken() (raises OrderChanged, Updated)
    -> email "Your order link" with the new private link to the order's own ContactEmail
    -> THEN SaveChangesAsync: only after a successful send is the new hash saved
```

The handler answers the same success whatever it found, so the endpoint cannot be used to learn which
orders exist or who placed them, and the link only ever goes to the address already on the order
(`RequestGuestOrderLinkHandler.cs`). The internal command carries the order id only:
the token is minted inside the handler, so no row ever holds a plaintext token. The send runs before
the save, so a transport fault fails the row with nothing saved and the link the guest already holds
keeps working; a save conflict after the send fails the row too, and the retry mints and sends a
fresh token (`SendGuestOrderLinkInternalCommandHandler.cs`). Saving the new hash
retires every earlier link (`Order.GuestAccess.cs`). Both guest emails build the link the same way
(`GuestOrderLinks.cs`).

**Erase guest orders:** `AnonymizeGuestOrdersHandler` answers an erasure request for someone who bought
without an account. It finds every unclaimed guest order with the email, soft-deleted ones included, and
clears the personal fields; the order, its lines and its totals stay. A repeat finds nothing left and
returns zero (`AnonymizeGuestOrdersHandler.cs`). The whole request is refused while any of those orders has
a payment in progress or is paid and still to ship, by the rule an account deletion follows (1.9);
soft-deleted orders do not count toward it. No page calls it: an operator uses the API.

**The device bag through guest checkout:** placing a guest order does not empty the browser bag.
Checkout remembers the order id and the lines it was placed with (`Checkout.razor.cs`, `GuestCartStore.cs`); once the guest order page sees the order paid, or the Stripe success
return lands on an order that is neither Cancelled nor PaymentFailed, exactly those quantities are
subtracted from the bag, clamped at zero, so anything added since survives
(`GuestOrderDetail.Lifecycle.razor.cs`, `GuestCartStore.cs`). A shopper who abandons
the Stripe page comes back to the bag they left. The sign-in merge settles the same memory first
(4.1, `CartStateService.cs`).

**Downstream differences for a guest order:** the payment, shipping, payment-failed, delivered and
cancelled emails go to `ContactEmail` (`OrderRecipient.cs`), the payment confirmation points the
guest at the earlier order-received email rather than repeating the link, and delivery raises no
`OrderFulfilled`, so a guest purchase earns no review entitlement until the order is claimed, before or
after delivery.

---

### 3.6 Quote and Best Sellers

| Workflow | Endpoint | Auth | Notes |
|----------|----------|------|-------|
| Quote a bag | `POST /orders/quote` | AllowAnonymous, `[NonIdempotent]`, `quote-ip` rate limit (120 a minute per client address as the service sees it, `QuoteRateLimiting.cs`) | Up to 50 lines plus an optional ship-to; returns `OrderQuoteDTO` (subtotal, shipping, tax or null, total, free-shipping threshold, amount to free shipping, `UnavailableVariantIds`, `Shortages`). Writes and reserves nothing |
| Best sellers | `GET /orders/best-sellers?count=8` | AllowAnonymous, the same `quote-ip` limit | Variant ids and unit counts only, most units first; `count` 1 to 24; output-cached for 5 minutes (`BestSellersController.cs`) |

`GetOrderQuoteHandler` prices the bag from the same `GetUnitPricesAsync` and
`OrderChargesCalculator` checkout uses, so the figures the cart drawer and checkout page show are the
ones charged; tax is asked for only when an address comes with the request, because each calculation
is a call to the tax provider.

A line checkout would refuse does not fail the quote, which says what is wrong with it instead:

- `UnavailableVariantIds`: the variants the store does not sell (deleted, draft or withdrawn). They are
  left out of every figure
- `Shortages`: each variant the bag asks for more of than there is, with the quantity available, zero when
  it has no stock record. Its line still counts in full in the figures

The bag and the checkout page show both beside the line and block checkout until the bag is fixed (4.1).
The answer is a reading at that moment: checkout prices the bag and takes the stock again.

`GetBestSellingVariantsHandler` counts units on orders that were
actually paid for (Paid, Shipped or Delivered) in the last 90 days (`GetBestSellingVariantsHandler.cs`); the storefront home page resolves the variants to products through the catalog and leaves out the ones not on sale (`ShopBestSellers.cs`).

---

## 4. UI Workflows

### 4.1 Customer Shopping Experience (UI-Side)

The storefront is branded C.A.S.A Boutique. The UI provides a complete shopping experience through
the CartDrawer component, the checkout page and Blazor pages, for signed-in customers and for
shoppers who never sign in. The web head is an installable web app: it serves
`manifest.webmanifest` and maps the framework service worker (`MapCommonServiceWorker()`, an offline
page; [ADR-136](../adr/136-installable-web-app-service-worker.md)).

#### Home Page

- `/`, `StoreHome`: hero, the four category tiles, the material banner and promo row, a Best Sellers
  row fed by `GET /orders/best-sellers` (3.6), the gifts feature and the shopping perks. Tiles resolve
  to real catalog categories by name, and a category that does not exist yet or has no products
  hides its tile. The Special Offers banner opens `/catalog?sale=true` and renders only while the
  storefront query with `onSale` returns at least one product (`StoreHome.razor`, `StoreHome.razor.cs`)
- Info pages `/shipping`, `/returns`, `/contact`, `/privacy`, `/terms` (one `StoreInfo` page) and
  `/about`, written as the store's live copy; the contact page's support email line renders only when
  the support email setting is set (`StoreInfo.razor`)
- The Store footer on every page links the shop, find my order (`/orders/find`) and the five
  information pages (`StoreFooterLinks.razor`)
- The shop search sits in the app bar for every visitor (a public app bar component, `CatalogUIModule.cs`) and sends the term to `/catalog?q=`

#### Cart Drawer (Sole Cart Interface)

The CartDrawer is the only cart UI: there is no dedicated cart page. It is a 380px right-side temporary drawer accessible from any page via the bag icon in the top app bar.

**Features:**
- View cart items with photo, product name, variant (size), unit price and line total
- Quantity +/- controls per item (when cart is Active)
- Remove individual items (when cart is Active) at once, with an Undo in the toast that puts the
  same variant back at the same quantity (`CartDrawer.razor.cs`)
- Clear all items, after a confirmation (`CartDrawer.razor.cs`)
- Subtotal plus a free-shipping line ("X away from free shipping" or "You get free shipping") from the
  server quote (`POST /orders/quote`)
- Stock beside each line, from the same quote: "Out of stock", "Only N left" or "No longer available".
  While any line is in one of those states, Checkout & Pay is disabled with the reason above it
  (`CartDrawer.razor`, `QuoteStockExtensions.cs`)
- A line the store no longer sells is taken out of a signed-out shopper's bag, and a toast names it
  (`CartStateService.Quote.cs`)
- Checkout & Pay, which navigates to `/checkout`
- "Checked Out" chip display when cart is not Active
- Read-only quantity display when cart is CheckedOut
- "Continue Shopping" navigation to catalog
- Empty cart state: the C.A.S.A figure, "Your bag is empty" and a Shop button that closes the
  drawer on its way to the catalog (`ShopInvite`)

**State Management:** `ICartStateService` manages cart state centrally: all cart operations go
through this service, which refreshes the cart DTO and its quote after each mutation and notifies
subscribers via the `OnChange` event. Cart items are enriched with product names, SKUs and images
from the Catalog API. A shopper who has not signed in shops against `GuestCartStore`: variant ids and
quantities only, kept on the device (`localStorage` on the web heads, app preferences on MAUI), with
nothing priced or personal stored. When the shopper signs in, the device cart moves into the server
cart (`MergeGuestCartAsync`) on whichever surface first loads the cart. A guest order the bag was
placed as is settled first: its lines are subtracted when the order is paid, shipped or delivered,
or can no longer be read (claimed into an account, or its link replaced); the order is forgotten and
the bag kept whole when it was cancelled; and both stay while it is unpaid
(`CartStateService.cs`). The bag icon (`CartButton`) is a public app bar component, so the
same button serves a signed-out shopper and a customer (`SalesUIModule.cs`).

#### Checkout Page

- `/checkout`: every shopper confirms the ship-to address (US-only: state list, ZIP or ZIP+4; the
  form stores "United States" unless the saved profile address carries another country text) plus an optional phone. No billing address is asked for: the order
  bills to where it ships, and the card's billing details are taken on Stripe's page
  (`Checkout.razor.cs`); the summary shows the quote, with sales tax once the address is complete
- The summary marks a short or unavailable line as the drawer does, and the order cannot be placed until
  the bag is fixed: a line nobody can buy has its own Remove button, and "Change your bag" opens the
  drawer. After a refused order the page prices the bag again, so it shows what changed
  (`Checkout.Stock.cs`)
- A signed-in customer's saved profile address pre-fills the form; the cart becomes the order through
  `PUT /shoppingcarts/{id}/checkout`, then the Stripe session opens
- A signed-out shopper can sign in (returning to `/checkout`), or continue as a guest
  with a name and an email: the device cart becomes a guest order (`POST /orders/guest`), the private
  token is remembered on the device, the device cart is kept with the order and its lines remembered
  (3.5), and the guest goes on to pay; if the payment session cannot be opened the guest lands on the
  order page instead
- `OrphanOrderRecovery` (a content-header component) detects an order left in `PendingPayment` or
  `PaymentInitiated` after the shopper backed out of Stripe Checkout and offers to resume the payment
  or cancel the order
- `/checkout/return`: where Stripe returns a payment started in the installed app. Inside the app it
  hands over to the order page; in a browser it shows the outcome with a link that opens the app and
  one to the same order on the website (`CheckoutReturn.razor`)

#### Catalog Browse & Product Detail

- `/catalog`, Product grid on `GET /products/storefront` (2.2) with a search over name and description (`?q=`), a category filter (`?category=`), an On sale toggle (`?sale=true`), and six sorts (name A to Z and Z to A, newest, price low to high and high to low by the lowest effective variant price, top rated; `?sort=`), all kept in the URL; a filtered search with no result offers Clear filters and up to four best sellers (`CatalogBrowse.Filters.razor.cs`); quick "Add to Cart" per variant (a single-variant product adds directly, a multi-variant product opens a variant menu; shown to signed-out shoppers too), and a star rating with review count on each card that has reviews (read off the product's denormalized `RatingSummary`, so a grid costs no per-card aggregate query)
- `/catalog/{id}`, Product detail with breadcrumbs ending in the product's category and then the product's own name (`CatalogProductDetail.razor.cs`), the product name as heading, variant (size) buttons, one price, a quantity selector, "Add to Cart", "Buy Now" (adds the variant and opens `/checkout`), info sections (materials, care, shipping, returns) and a reviews section (anchor `#reviews`) listing published reviews with the review editor for an eligible signed-in customer
- A discounted variant reads as a sale on both pages: the card shows a sale badge and an effective-price range, the product page shows the selected size's effective price beside the struck-through list price, and the pair carries a "Was X, now Y" sentence for assistive tech. The numbers are server-resolved, so a browser clock never decides whether a promotion is running
- A sold-out product stays in the shop: its card and its page carry an "Out of stock" chip, a sold-out variant is marked in the variant choice, and "Add to Cart" and "Buy Now" are disabled for it. The product page opens on the first variant in stock

#### Order Management

- `/orders`, for a customer a list of order cards (order number, status chip, date placed, item count and total, each opening the order) with a search box and Show more paging; for an admin a MudDataGrid (a card list on a phone) listing orders with ID, customer, total, status chips (Shipped included), item count, where the search box also matches tracking numbers, with the date placed and four filters (status, customer name, placed from and placed to, the days in store time) that stay in the page address (`OrderListFilters.razor`). The page picks the view by role (`OrderList.razor`, `OrderList.razor.cs`, `CustomerOrderList.razor`). The profile page links to it ("My orders", `Profile.razor`)
- `/orders/{id}`, Two-column layout: order summary (status, date placed, total, payment/shipping/delivery actions, and the carrier, tracking number and tracking link once the order ships) + order lines. Once the Stripe return confirms payment, a thank-you block above the summary restates the order number and date, says where the receipt went and what happens next (`OrderDetail.razor`, `OrderConfirmation.razor`). A customer's Cancel asks for confirmation first (`OrderSummaryPanel.razor.cs`). The delivery panel shows the shipping label to an admin only. The admin ship and correct-tracking actions open one `ShipOrderDialog`, which serves both endpoints; a disputed or fully refunded payment shows as a chip beside the status and disables ship and deliver with the reason (3.3), and a Paid order refunded in full offers "Cancel refunded order". A viewer holding `audit:view` also gets the order's change history
- `/orders/guest/{id}`, the guest order page opened from the private link (token in the `#t=` fragment): order number and items with photos, addresses, status, date, tracking and the full totals, pay now (or a short wait while a Stripe return is confirmed), a thank-you block once paid, Cancel order while unpaid (after a confirmation, `POST /orders/guest/{id}/cancel`), and, while the order is unclaimed, a panel that adds THIS order to an account (`POST /orders/guest/{id}/claim`): in one step for a signed-in shopper, or after registering with the order's own details. A link that does not open the order offers find my order (`GuestOrderDetail.razor`)
- `/orders/find`, find my order: the order number and the checkout email; the page always shows the same "check your email" confirmation, because `POST /orders/guest/lookup` answers 202 whatever it matched (3.5, `FindGuestOrder.razor.cs`)
- A discounted order line reads the same way the storefront does: the struck list price beside the price charged, a chip carrying the promotion label, and a "Was X, now Y" sentence for assistive tech since the two bare numbers are hidden from it. The order adds a "you saved" row when its total savings are above zero. Every number is the one frozen at checkout, so an order page never re-prices against a promotion that has since ended

### 4.2 Admin UI Workflows

| Page | Route | Purpose |
|------|-------|---------|
| Categories | `/categories` | MudDataGrid: CRUD, search, pagination |
| Category Create | `/categories/create` | Form: name, parent category select |
| Category Detail | `/categories/{id}` | View/edit mode, parent link, product list |
| Products | `/products` | MudDataGrid: name, brand, category, variants, status, with a status filter; drafts and withdrawn products included |
| Product Create | `/products/create` | Form: name, description, brand, category; the product starts as a draft |
| Product Detail | `/products/{id}` | View/edit product, its status with "Put on sale" (disabled while it has no variant) or "Withdraw from sale" (after a confirmation), inline variant editor (add/edit/delete); the variants table adds a Discount column showing the badge and effective price against the struck-through list price, per-row Discount and Clear discount actions opening an inline dialog, and a "Discount all variants" button that applies one discount across the whole product; a photo gallery (add, delete, up to 10); the product's change history for a viewer holding `audit:view` |
| Reviews | `/reviews` | MudDataGrid: every review whatever its status, search, hide/unhide moderation |
| Inventory | `/inventory` | MudDataGrid: product name, SKU, quantity, and In Stock, Low stock or Out of Stock, with a "Low stock only" switch |
| Inventory Create | `/inventory/create` | Initialize new inventory item |
| Inventory Detail | `/inventory/{id}` | Increase, decrease or set the quantity, the last two with a reason; the low-stock level; the stock history |
| Orders to Pack | `/orders/to-pack` | The paid orders that can ship, oldest payment first, with lines and address (3.3); a row opens the order |
| Sales Figures | `/sales-figures` | Orders, units and money between two days, by product and by day, with a CSV export (3.3) |
| Shopping Carts | `/shoppingcarts` | MudDataGrid: customer, items count, status |
| Cart Detail | `/shoppingcarts/{id}` | Admin cart view with add/remove/clear/checkout; checkout on the customer's behalf sends an empty body, so the order carries no addresses and no label |
| Customers | `/customers` | MudDataGrid: name, email, delete |
| Customer Create | `/customers/create` | Customer creation form |
| Customer Detail | `/customers/{id}` | Customer view/edit |
| Users | `/users` | The framework `UserAdminList`: roster, deactivate/reactivate (lock/unlock) and role actions |
| User Detail | `/users/{id}` | Read-only view of one account plus the same two operator actions (deactivate/reactivate, change role) |
| Roles | `/roles` | The framework `RoleAdminList`: every role with its permission grants |
| Role Edit | `/roles/{role}` | The framework `RoleAdminEdit`: edit the stored permission grants of one role |

### 4.3 User Profile & Auth

| Page | Route | Purpose |
|------|-------|---------|
| Login | `/login` | Email/password form, link to register (framework page) |
| Forgot / Reset Password | `/forgot-password`, `/reset-password` | Ask for the reset email, then choose a new password (framework pages, 1.10) |
| Confirm Email | `/confirm-email` | Lands from the confirmation email (framework page, 1.10) |
| Register | `/register` | Name, email, password, optional address (framework page) |
| Profile | `/profile` | "My orders" link, edit name and address (the state is a picker over the US postal regions by USPS code, the same list checkout uses, `Profile.razor`), change password, "Manage devices" link to the session list, and the "Your data" card (data-subject rights, 1.9), which shows why an account with an open order cannot be deleted yet. An account with no customer profile sees a notice in place of the name and address, and keeps the password card |
| Two-factor | `/profile/two-factor` | Turn two-factor authentication on or off and manage recovery codes (framework page, 1.12) |
| Signed-in devices | `/profile/sessions` | The account's sessions, each of which can be ended (framework page, 1.4) |

### 4.4 Navigation Structure

**Sidebar Navigation** (role-based, dynamically populated from `IUIModule` registrations; Home comes
from the framework `NavMenu`):

**Customer:**
- Home (`/`)
- Shop (`/catalog`)
- My Orders (`/orders`)
- My Profile (`/profile`)
- Two-factor authentication (`/profile/two-factor`)

**Admin:**
- Home (`/`)
- Shop (`/catalog`)
- Categories (`/categories`)
- Products (`/products`)
- Reviews (`/reviews`)
- Inventory (`/inventory`)
- Shopping Carts (`/shoppingcarts`)
- Orders (`/orders`)
- Orders to Pack (`/orders/to-pack`)
- Sales Figures (`/sales-figures`)
- Customers (`/customers`)
- User accounts (`/users`)
- Roles (`/roles`)
- My Profile (`/profile`)
- Two-factor authentication (`/profile/two-factor`)

**Top App Bar:**
- For every visitor, signed in or not (the modules' `PublicAppBarComponentTypes`, rendered by the
  framework, also in the mobile quick-actions row): the shop search
  (`StoreSearchBox`, `CatalogUIModule.cs`) and the shopping bag icon with badge opening the
  CartDrawer (`CartButton`, `SalesUIModule.cs`), which reads the device cart for a signed-out
  shopper and the server cart for a customer
- Language switcher and light/dark theme toggle (every visitor)
- User name display (authenticated)
- Logout button (authenticated)
- Login / Register buttons (anonymous)

---

## 5. Cross-Module Interactions

| From -> To | Interface | Methods Used | Context |
|-----------|-----------|-------------|---------|
| Sales -> Catalog | `IProductVariantService` | `ExistsAsync()` | Inventory adjustment guard; true for a draft or withdrawn product's variant too, so stock can be entered before the product is on sale |
| Sales -> Catalog | `IProductVariantService` | `GetUnitPricesAsync()` | Cart item validation, and checkout, guest checkout and quote pricing: effective price, list price and promotion label, for variants of products on sale only |
| Sales -> Catalog | `IProductVariantService` | `GetExistingIdsAsync()`, `GetCatalogInfoAsync()` | Bulk inventory set (existence plus the denormalized SKU / product labels); the denormalized labels on inventory create; seeding |
| Sales -> Catalog | `IProductVariantService` | `GetIdBySkuAsync()` | Seed data inventory setup |
| Catalog (internal) | `IProductVariantService` | `SkuExistsAsync()` | SKU uniqueness on add / change SKU |
| Sales -> Identity | `ICustomerService` | `GetContactInfoByIdAsync()` | Customer display name frozen at checkout (best effort); recipient of the order paid / shipped / payment-failed / delivered / cancelled emails |
| Identity -> Sales | `IUserSalesExportService` | `GetUserSalesExportAsync()` | Orders section of the data-subject export |
| Identity -> Catalog | `IUserCatalogExportService` | `GetUserCatalogExportAsync()` | Product-reviews section of the same export |
| Identity -> Sales | `ICustomerOpenOrderService` | `HasOpenOrderAsync()` | Whether an account can be erased (1.9) |
| Identity (event) | Domain Event | `UserRegisteredHandler`, `UserRegisteredEmailConfirmationHandler` | Auto-creates and links the Customer on registration; schedules the confirmation email |

In the extracted service hosts these interfaces resolve to typed gRPC clients from the `*.Contracts`
projects, which `Replace` any in-process implementation, with a Polly retry and circuit-breaker
pipeline. Only the Identity client can send a service token: a call with no user token to forward (the
order-email internal commands) carries the HS256 token that Identity's `InternalCaller` policy accepts
(`MMCA.Store.Identity.Contracts/DependencyInjection.cs`).

Both export edges are **best-effort**: an unreachable peer degrades that one section rather than
failing the export, so neither carries a startup wait. The open-order question is the opposite: without an
answer the erasure is refused, because it could clear the address of a paid order. Sales answers it only
for the caller's own customer or for a holder of `sales:orders:manage` (`CustomerOpenOrderGrpcService.cs`).

Asynchronously, six integration events cross the boundary through the outbox and the broker. Each is
the consumer's trigger to update data IT owns, never a prompt to query back into the
publisher ([ADR-006](../adr/006-database-per-service.md)):

| Event | Publisher -> Consumer | What the consumer does |
|-------|-----------------------|------------------------|
| `Catalog.ProductVariantChanged.v1` | Catalog -> Sales | Creates the zero-stock inventory record; refreshes the denormalized SKU / product sort labels; on `Deleted`, takes the variant out of the active carts |
| `Catalog.ProductInfoChanged.v1` | Catalog -> Sales | Fans a product rename or delete out to those same labels |
| `Catalog.ProductWithdrawn.v1` | Catalog -> Sales | Takes the product's variants out of the active carts; raised when a product is withdrawn, or deleted while on sale (2.2) |
| `Sales.StockAvailabilityChanged.v1` | Sales -> Catalog | Records whether each variant can be bought, by version (2.3) |
| `Sales.OrderFulfilled.v1` | Sales -> Catalog | Writes one `VerifiedPurchase` per delivered product (Section 2.5); raised when a customer's order is delivered, or when a delivered guest order is claimed |
| `Identity.CustomerErased.v1` | Identity -> Sales and Catalog | Sales clears the customer name, contact email, phone and both addresses on the customer's orders (`Orders/DomainEventHandlers/CustomerErasedHandler.cs`); Catalog anonymizes the customer's reviews, keeping the ratings |

**Module dependency:** `SalesModule` declares `Dependencies => ["Catalog", "Identity"]` with
`RequiresDependencies = true` (`SalesModule.cs`), so in a combined host both peers register and
seed first. A disabled module registers nothing, so a host that disables Catalog or Identity has to name
it in `Modules:Sales:RemoteDependencies`, or it refuses to start, and has to register its gRPC client.

---

## 6. External Interactions

| System | Purpose | Integration Point |
|--------|---------|-------------------|
| **Stripe** | Payment processing | `StripePaymentService`: creates and reads hosted checkout sessions (merchandise, shipping and tax as separate lines, payer email pre-filled), expires sessions on cancel, parses and verifies webhooks (checkout, payment failure, refund and dispute events); `StripeWebhookRegistrationService` registers the endpoint for those six event types (`StripeWebhookRegistrationService.cs`) |
| **Stripe Tax** | Sales tax | `StripeTaxCalculator` (`ITaxCalculator`): tax on the merchandise and shipping from the ship-to address, tax-exclusive prices; not called while `Tax:Enabled` is off, which is the default (`StripeTaxCalculator.cs`) |
| **Shipping label provider** | Label at order placement | `MockShippingLabelProvider` (`IShippingLabelProvider`): an invented `CASA-{order}-{random}` label number and a `MOCK...` tracking number, no network call (`MockShippingLabelProvider.cs`) |
| **SQL Server** | Primary persistence | Via EF Core + Aspire container orchestration, one database per service (`Store_Catalog`, `Store_Sales`, `Store_Identity`) |
| **SQLite / PostgreSQL / Cosmos DB** | Alternative persistence | Engines the framework supports through its `IDbContextFactory` strategy; every Store database is SQL Server |
| **SMTP** | Transactional email | `IEmailSender` (`SmtpEmailSender` from MMCA.Common), driven by the Identity password-reset and email-confirmation flows, the Sales internal-command handlers `SendOrderPaidEmailInternalCommandHandler`, `SendOrderShippedEmailInternalCommandHandler`, `SendOrderPaymentFailedEmailInternalCommandHandler`, `SendOrderDeliveredEmailInternalCommandHandler`, `SendOrderCancelledEmailInternalCommandHandler` and `SendGuestOrderLinkInternalCommandHandler`, the inline `GuestOrderPlacedNotifier`, and the hourly staff alerts (`StaffAlertMailer`) |
| **Message broker** | Cross-service integration events | The framework's own broker transports: RabbitMQ locally (or the Azure Service Bus emulator with `STORE_BROKER=servicebus`) and Azure Service Bus in production, fed by the per-service outbox |

---

## 7. Cross-Cutting Concerns Participating in Workflows

| Concern | Implementation | Impact |
|---------|---------------|--------|
| **Transactions** | `ITransactional` marker -> `TransactionalCommandDecorator` wraps in DB transaction; handlers that call another service first open their own via `ExecuteInTransactionAsync` around the write phase only ([ADR-107](../adr/107-transaction-execution-contract.md)) | Marker: add variant, upload image, reorder images, erase user account. Explicit: cart checkout, guest checkout, order-cancelled saga, customer creation on registration. Neither: the webhook and verify-payment (one atomic `SaveChangesAsync` each) |
| **Cache Invalidation** | Output-cache tags: `[EvictOutputCache]` on the Catalog controllers evicts the products, categories and product-image tags after a write. No Store command is `ICacheInvalidating`, and no Store host turns on the framework's query cache (`AddQueryCaching()`) | Catalog writes; the best-sellers ranking has no eviction and expires after 5 minutes |
| **Internal Commands** | `IInternalCommandScheduler` writes a durable row run by the framework processor with backoff ([ADR-114](../adr/114-internal-commands-durable-job-queue.md)) | Order paid / shipped / payment-failed / delivered / cancelled emails, the replacement guest order link, `Sales.ExpireUnpaidOrder`, `Sales.CreateShippingLabel`, `Sales.PublishStockAvailability`, `Catalog.PublishProductVariantChanged`, `Identity.SendEmailConfirmation`, `Identity.ForgotPassword` |
| **Scheduled Jobs** | `IScheduledJob` classes run by the Sales host's scheduler on a cron expression | `staff-alerts` (hourly), `stock-availability-publish` (daily, 07:00 UTC), `fill-missing-paid-on` (hourly; gives a paid order without a paid time the time it was placed) |
| **Idempotency** | `[Idempotent]` attribute -> `IdempotencyFilter` stores a successful (2xx) response by `Idempotency-Key` header for 24h with per-key locking (`IdempotencyFilter.cs`); `[NonIdempotent("reason")]` marks the deliberate exceptions | Create (POST) endpoints, putting a product on sale and withdrawing it, the inventory adjustments and the low-stock level (not the bulk set), cancelling a refunded order, cart checkout, guest checkout and payment, the guest link request, forgot/reset password, email confirmation; not login, register, refresh, revoke, the two-factor actions, the webhook, the quote, the guest claim, cancel and erasure, or user lock/unlock |
| **Authorization** | `[HasPermission(...)]` capabilities granted to roles in compiled code plus stored grants ([ADR-020](../adr/020-permission-based-authorization.md)); `OwnerOrAdminFilter` on cart/customer endpoints and in-controller ownership checks (404 for a non-owner) on order endpoints; ownership specifications on collection reads ([ADR-033](../adr/033-resource-ownership-authorization.md)) | Customers access only own data |
| **Optimistic Concurrency** | `[SupportsIfMatch]`: mandatory `If-Match`, 412 on a stale token (the guest cancel answers 404 instead), 428 when absent ([ADR-035](../adr/035-optimistic-concurrency.md)) | Every conditional PUT, the discount DELETE and the guest cancel; a bulk inventory set carries its row versions in the body |
| **Feature Flags** | `[FeatureGate]` on controllers, `IFeatureGated` on commands ([ADR-031](../adr/031-feature-flag-management.md)) | Product images (`CatalogFeatures.ProductImages`), verify payment (`Sales.PaymentVerification`) |
| **Rate Limiting** | Service-side global limiter: 300 req/min per authenticated user, fixed window (`RateLimitingSettings.cs`), with its anonymous window switched off on the deployed services (`RateLimiting:AnonymousPermitLimit` is 0) because the Gateway meters that traffic; `auth-ip` policy 30 req/min per client address as the service sees it (`RateLimitingSettings.cs`) on register, login, password reset, email confirmation, guest checkout and the guest link request; `quote-ip` policy 120 req/min, keyed the same way, on the quote and best sellers; Gateway edge limiter 120 req/min per IP with `/Payments` bypassed (Gateway `appsettings.json`) | All API endpoints |
| **Exception Handling** | Registered handler chain: OperationCanceled -> DbUpdate -> Validation -> UnavailableDependency -> Global (`MMCA.Common.API/DependencyInjection.cs`; the gRPC package puts its handler in front of the catch-all, `MMCA.Common.Grpc/DependencyInjection.cs`) | Maps errors to HTTP status codes |
| **Timeouts** | `IHasTimeout` -> `TimeoutCommandDecorator` | Create checkout session (45 s), verify payment (20 s) |
| **Profiling** | `ProfilingCommandDecorator` / `ProfilingQueryDecorator` via MiniProfiler | All handlers when `UseMiniProfiler=true` |
| **API Versioning** | Header-based via `api-version` header, all controllers declare `[ApiVersion("1.0")]`; `GET /serviceinfo` (Catalog) serves a deprecated v1.0 and a v2.0 shape from `ServiceInfoControllerBase` | All endpoints |

---

## 8. End-to-End Customer Journey

```
1. Register          POST /auth/register        -> User + Customer created, tokens issued
2. Browse Catalog    GET /products/storefront    -> Search, filter and sort products with variants and prices
3. Add to Cart       POST /shoppingcarts/{id}/shoppingcartitems  -> Cart created/updated
4. Adjust Cart       PUT/DELETE cart items        -> Modify quantities or remove items
                     POST /orders/quote           -> Subtotal, shipping, distance to free shipping
5. Checkout          PUT /shoppingcarts/{id}/checkout  -> Order created with addresses, shipping,
                                                    tax and label; inventory reserved; payment
                                                    deadline armed
6. Pay               POST /orders/{id}/checkout   -> Stripe session created, redirect to payment
7. Payment Complete  POST /payments/webhook        -> Stripe confirms, order marked Paid, receipt queued
8. Shipment          PUT /orders/{id}/ship         -> Admin records carrier + tracking, customer emailed
9. Delivery          PUT /orders/{id}/deliver      -> Admin marks as Delivered, customer emailed,
                                                     OrderFulfilled published
10. Entitlement      (broker)                      -> Catalog writes one VerifiedPurchase per product
11. Review           POST /reviews/by-product/{id} -> Customer rates the product they received
```

**Guest Journey:**

```
1. Browse + Add      device cart (GuestCartStore)  -> No account, nothing priced stored
2. Quote             POST /orders/quote            -> Totals, then tax once the address is complete
3. Place order       POST /orders/guest            -> Guest order + private token; order-received
                                                     email with the private link
4. Pay               POST /orders/guest/{id}/checkout -> Stripe session (token in a header)
5. Payment Complete  POST /payments/webhook        -> Order marked Paid, receipt to ContactEmail
6. Follow the order  GET /orders/guest/{id}        -> Status, tracking and totals from the link;
                                                     once paid, the ordered lines leave the bag
7. Optional claim    POST /orders/guest/{id}/claim -> After registering, the order joins the account
8. Lost the link     POST /orders/guest/lookup     -> 202 match or not; on a match a new link is emailed
                                                     and every earlier link stops working
```

**Alternative Flows:**

- Refund or dispute at Stripe -> recorded on the order; an open or lost dispute, or a full refund, holds shipping
- Full refund at Stripe of an order not shipped -> Admin closes it with `PUT /orders/{id}/cancel-refunded` -> Status `Cancelled` -> inventory restored -> "Order Refunded and Cancelled" email
- Payment that matches no order, or the wrong one -> logged as "Payment needs review", an alert is raised, and a person settles it at Stripe
- Product withdrawn while in a cart -> the lines leave the active carts; a signed-out shopper's bag drops them at its next quote
- Item sold out while in a bag -> the quote reports the shortage, and checkout waits until the shopper changes the bag
- Payment fails -> Order status `PaymentFailed` -> retry notice emailed, payment window restarted -> customer can retry (create new Stripe session)
- Payment never lands -> `Sales.ExpireUnpaidOrder` (or the reconciliation sweep) cancels the order after 30 minutes -> inventory restored -> "your unpaid order expired" email
- Cancel order (customer after a confirmation, guest from the private link, or admin) -> Status `Cancelled` (from PendingPayment, PaymentInitiated, or PaymentFailed) -> live Stripe session expired -> inventory restored -> cancellation email
- Cart reactivation -> Checked-out cart auto-reactivated on next add-item (all old items cleared)
- Manual payment -> Admin bypasses Stripe, sets `StripePaymentIntentId = "manual-admin-override"` (or the real intent when Stripe already has the payment)
- Admin checkout on behalf -> Admin checks a customer's cart out from `/shoppingcarts/{id}` with an empty body (no addresses, no label, no tax)

---

## 9. Potentially Missing or Incomplete Workflows

| Observation | Evidence | Recommendation |
|-------------|----------|----------------|
| **No refund issued by Store** | Nothing in Store issues a refund: one made at Stripe is recorded on the order, a full one holds fulfilment, and an admin then closes the order (3.3). A second charge on an already-paid order raises the payment review alert (`OrderPaymentRecorder.cs`) and is refunded at Stripe by hand. All sales are final, so this is a decision, not a gap | None; recorded so the absence is not mistaken for a gap |
| **No order editing** | Once checkout completes, order lines cannot be modified | Confirm if this is intentional or if order amendment is planned |
| **No email when a signed-in customer places an order** | Email exists for guest order placement (`GuestOrderPlacedNotifier`), payment, shipment, payment failure, delivery (`OrderDeliveredHandler`) and cancellation (`OrderCancelledHandler`, worded by `OrderCancellationReason`), for customers and guests alike; a customer's order gets nothing on `OrderChanged` (`Added`). The absence is a deliberate owner decision: the payment receipt is what confirms a customer's order | None; recorded so the absence is not mistaken for a gap |
| **No full-text search** | The storefront search is a contains match over the product name or description (`StorefrontProductsSpecification.cs`); there is no full-text, fuzzy or ranked search | Consider full-text search for larger catalogs |
| **Inventory not checked during cart add** | `AddItemHandler` checks that the variant is on sale, not that it is in stock. The shop disables the add for a sold-out variant, and the quote reports each short line before checkout (3.6), which has the final say | None, unless the API itself should refuse the add |
| **No customer cancellation after payment** | A customer can cancel from PendingPayment, PaymentInitiated, or PaymentFailed only. After payment, staff refund at Stripe and then close the order (3.3) | None while all sales are final |
| **No partial fulfillment** | Orders ship and are delivered as a whole: `Shipped` applies to the order, not to individual lines, and an order carries one `Shipment` value object | A second parcel means turning the shipment into a collection; clarify whether split shipments are a real business case first |
| **No refund compensation handler** | [ADR-054](../adr/054-saga-compensation-and-reconciliation.md) makes refunds a natural further saga handler alongside `OrderCancelledSagaHandler` and `OrderPaymentFailedSagaHandler`, but none exists: a recorded refund starts nothing, and the stock returns when an admin closes the refunded order, through `OrderCancelledSagaHandler` | Add only if a full refund should close the order by itself |
| **Shipping labels are mock only** | `MockShippingLabelProvider` is the only `IShippingLabelProvider`; the label is invented and is not linked to the `Shipment` an admin records later | Wire a real carrier provider behind the same interface when label purchase is in scope |
| **Sales tax off by default** | `TaxSettings.Enabled` defaults to false and the Sales service settings declare no `Tax` section, so every order carries zero tax until Stripe Tax is activated on the account | An owner decision plus a setting; no code change |

---

*This document is derived from source code analysis. All workflows, decisions, and behaviors described above are confirmed implementations traceable to the referenced source files. Last updated: 2026-12-28.*
