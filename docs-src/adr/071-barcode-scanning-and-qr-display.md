# ADR-071: Device Capability Pattern for Barcode Scanning and QR Display

## Status
Accepted (2026-08-12). Amended 2026-08-13: the composition-time string trade-off below was resolved
in v1.147.0 by a deferred-resolution overload; see the updated trade-off entry. Amended 2026-08-14:
source citations re-anchored, and the registration path corrected. Revised 2026-08-31: the
backward-compatible `UseCommonBarcodeScanner(string, string)` overload and the paired
`MauiBarcodeScannerService(string, string)` constructor were removed in the v1.173.0
collapse-dual-paths wave, so the deferred-resolution delegates are now the only registration path;
citations re-anchored and the ZXing pin updated. Revised 2026-10-21: the QRCoder pin is 1.8.1
(bumped in v1.249.0), and the package and check-in page anchors are refreshed. Revised 2026-10-26:
anchors refreshed after `Directory.Packages.props` and `CheckInScan.razor` moved; versions and
behavior unchanged. Revised 2026-10-28: anchors refreshed for `QrErrorCorrectionLevel`,
`IBarcodeScannerService` and `NullBarcodeScannerService`; behavior unchanged. Revised 2026-11-23:
the framework now requests the camera permission itself through a third contract member,
`EnsureCameraAccessAsync`, reversing the head-owned permission sub-decision; the QRCoder pin is
1.9.0, and the scanner and package anchors are refreshed. Revised 2026-12-06: the scanner contract
gained the `ScanContinuouslyAsync` session (one modal page per session, outcome text over the camera,
adopted by ADC's check-in page), the never-throws contract now rethrows the caller's own callback
exception, and the scanner, package and check-in anchors are refreshed. Revised 2026-12-08: the MAUI
continuous session is recorded as applying the same `RepeatScanFilter` as the default body, and the
package anchors are refreshed. Revised 2026-12-18: `MMCA.Common.UI` is recorded as multi-targeting
`net10.0` and `net11.0`, the licensing rationale no longer cites a live MassTransit pin, and the
package anchors are refreshed. Revised 2027-01-01: the QRCoder version is no longer restated in the
packaging paragraph (the pin moved to 1.10.0), and the payloads `QrCodeImage` encodes are recorded as
web page URLs, a two-factor provisioning URI and badge credentials.

## Context
ADC's badge check-in feature ([ADR-072](072-qr-badge-check-in-and-points.md)) needs two things that
look like one thing: an attendee's device has to **show** a QR code, and an organizer's device has to
**read** one. They are not the same kind of capability. Rendering a QR is pure managed computation
that every head can do, including WebAssembly. Reading one needs a camera, a permission grant, a
preview surface and a decode loop, none of which exist on a browser head that this workspace targets.

[ADR-042](042-device-capability-abstraction.md) already decided the shape for the second half: one
small interface per capability in `MMCA.Common.UI`, a safe fallback TryAdd-registered by
`AddDeviceCapabilityDefaults`, and a native override registered by the MAUI head after `AddUIShared`.
It did not decide anything about the first half, and it left two questions open that this feature is
the first to hit. Scanning is the first capability whose null fallback is not decoration: a head
without a camera cannot simply hide the affordance, because the underlying task (check an attendee in)
still has to be completable. And a camera is the first capability whose mere availability costs
something outside the code, since Android `CAMERA` and iOS `NSCameraUsageDescription` are declarations
an app store reviewer reads.

Two constraints bound the implementation. `MMCA.Common.UI` is a Razor class library that
builds for `net10.0` and `net11.0` ([ADR-141](141-two-framework-lines-from-one-tree.md)) and must stay
WebAssembly-compatible on both, so a QR generator that reaches for `System.Drawing` or a native imaging
asset is not available to it. And the pair is not conference-specific: a loyalty or
ticket-redemption flow in MMCA.Store would want the identical two halves, so building them inside ADC
would be the app-local duplication ADR-042 exists to prevent.

## Decision
**Split the feature by what it actually depends on: QR display ships as a shared component, barcode
scanning ships as an ADR-042 capability whose native half is opt-in per head.**

- **Display is a component, not a capability.** `QrCodeImage`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Sharing/QrCodeImage.razor`) renders a payload as
  an inline base64 PNG data URI through QRCoder's managed `PngByteQRCode` path, so it works
  identically on SSR, Server, WASM and MAUI with no per-head registration at all. `Payload`
  and `AltText` are both `[EditorRequired]`, which is what keeps a generated image from
  shipping without an accessible name; `PixelsPerModule` (default 10, clamped to at least 1),
  `ErrorCorrection` and `Class` cover sizing and styling. A blank payload renders nothing rather than a
  broken image, and the bitmap is memoized against the three inputs that affect it, so a parent re-render does not re-encode. `QrCodeButton`
  (`Components/Sharing/QrCodeButton.razor`) sits beside it: an icon button that opens a dialog showing a public page URL as a code by rendering `QrCodeImage`, forwarding `PixelsPerModule` and `ErrorCorrection`
  (default `Quartile`).
- **The error-correction level is a framework enum, not the generator's.**
  `QrErrorCorrectionLevel` (`Components/Sharing/QrErrorCorrectionLevel.cs`: `Low`, `Medium` (default), `Quartile`, `High`) is mapped onto QRCoder's `ECCLevel` inside the component (`QrCodeImage.razor`),
  so the package's public surface does not pin consumers to the generator that happens to back it today.
- **Scanning is one contract on the ADR-042 pattern.** `IBarcodeScannerService`
  (`Services/Capabilities/Media/IBarcodeScannerService.cs`) is four members: `bool IsSupported`, `Task<bool> EnsureCameraAccessAsync(CancellationToken cancellationToken = default)`,
  `Task<string?> ScanAsync(CancellationToken cancellationToken = default)`, and the
  default-interface method `ScanContinuouslyAsync(Func<string, CancellationToken, Task<string?>>
  onScanned, CancellationToken)`. The continuous session hands each decoded payload to
  `onScanned` and waits for it before the next scan; a payload equal to the one just handed over and
  seen again within a few seconds is filtered out by `RepeatScanFilter`, and
  the default body loops `ScanAsync` until it returns `null`, so an
  implementation without a continuous surface needs no change. The contract is that an implementation
  **never throws** for its own failures: an unsupported head, a denied permission, a user-cancelled
  scan and a cancelled token all return `null` from `ScanAsync`, or simply end a continuous session, and the decoded payload is documented as untrusted input. The one exception is the
  caller's own: an exception thrown by `onScanned` ends the session and is rethrown from
  `ScanContinuouslyAsync` after the camera surface closes, unless it is an
  `OperationCanceledException` once the token is cancelled.
  `EnsureCameraAccessAsync` returns `false` when access is denied or unavailable, so a caller can
  explain why scanning did not start, which a `null` cannot.
  `NullBarcodeScannerService` (`Services/Capabilities/Media/NullBarcodeScannerService.cs`) reports
  `IsSupported == false`, returns `false` from `EnsureCameraAccessAsync` and `null`
  from `ScanAsync`, and keeps the default `ScanContinuouslyAsync`, which therefore ends at
  once; it is TryAdd-registered by `AddDeviceCapabilityDefaults`
  (`Services/Capabilities/DependencyInjection.cs`, `TryAddSingleton`).
- **The native implementation is opt-in and deliberately NOT folded into `UseMauiDeviceCapabilities`.**
  A head asks for the camera by name:
  `UseCommonBarcodeScanner(Func<string> cancelText, Func<string> cameraDescription)` on
  `MauiAppBuilder` (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs`) is the one
  registration path; it is where ZXing's `UseBarcodeReader()` runs and where
  `MauiBarcodeScannerService` is plain-`AddSingleton`ed over the TryAdd default. Both
  delegates are resolved per scan (once per continuous session) rather than captured at composition, so the scan surface follows
  the in-app language. `UseMauiDeviceCapabilities` does not call it, and the
  reason sits on the opt-in method's own doc comment: a head that never scans should ship
  neither the camera handler nor a camera permission declaration.
- **The scan is a modal page whose session ends exactly once.** `MauiBarcodeScannerService`
  (`Capabilities/Media/MauiBarcodeScannerService.cs`) marshals to the main thread, then inside
  `ScanOnMainThreadAsync` pushes a `BarcodeScanPage` modally, awaits the next
  decode, and in a `finally` ends the session and pops the page. The page holds one
  `_ended` `TaskCompletionSource<string?>` (`Capabilities/Media/BarcodeScanPage.cs`) that every exit
  path completes through `Cancel()`, and `TrySetResult` makes only the first call count:
  the cancel button, the hardware back gesture, `OnDisappearing`,
  the caller's `CancellationToken`, bridged to the same `Cancel()` (`MauiBarcodeScannerService.cs`),
  and the service closing the page. Each decode wait gets its own `TaskCompletionSource`
  (`BarcodeScanPage.cs`) and yields one payload, or `null` once the session has ended. A continuous session (`MauiBarcodeScannerService.cs`) keeps one modal
  page open for the whole session rather than one per code (`RunSessionOnMainThreadAsync`, push, `Cancel` and the single pop): each new payload goes to
  `onScanned` on the main thread, the text it returns is shown and announced over the camera view
  (`BarcodeScanPage.cs`), and detection holds for `OutcomeDwell`, 1500 ms
  (`MauiBarcodeScannerService.cs`), so the operator reads the outcome before the camera
  looks again. The session applies the same `RepeatScanFilter` as the default body (checked
  before the callback), and a skipped repeat also waits `OutcomeDwell`, so a
  code held in view is not decoded at the camera's frame rate. A callback exception is captured and rethrown only after the page is popped.
  Only 2D formats are read (`BarcodeScanPage.cs`), because the affordance is a QR/DataMatrix scan
  and admitting the 1D formats multiplies false positives on a shaky handheld frame.
- **The head declares the permission; the framework requests it.** The head still declares the
  platform permission (Android `CAMERA`, iOS `NSCameraUsageDescription`; `HostingDependencyInjection.cs`). `MauiBarcodeScannerService.ScanAsync` first calls
  `EnsureCameraAccessAsync` and returns `null` when it is `false` (`MauiBarcodeScannerService.cs`),
  and `ScanContinuouslyAsync` returns at once in the same case, so no page opens on a
  camera view that would stay black. `EnsureCameraAccessAsync` marshals the request to the main thread and treats the throw from a head that never
  declared the permission as `false`; the request itself, `RequestCameraAsync`, is
  `Permissions.CheckStatusAsync<Permissions.Camera>` followed, when not granted, by
  `Permissions.RequestAsync<Permissions.Camera>`. A denial and an undeclared permission
  therefore both read as `null` with no page shown, while a caller that wants to say why scanning did
  not start calls `EnsureCameraAccessAsync` first, as ADC's check-in page does
  (`CheckInScan.razor.cs`) before it opens a continuous session with `ScanContinuouslyAsync`.
- **Supported means Android or iOS.** `IsSupported` gates on `DeviceInfo.Current.Platform`;
  Windows and Mac Catalyst heads keep the null behavior even after opting in.

Packaging follows ADR-042 exactly: `QRCoder` is a `MMCA.Common.UI` dependency and
`ZXing.Net.Maui.Controls` 0.10.4 (MIT) a `MMCA.Common.UI.Maui` one, both pinned in
`MMCA.Common/Directory.Packages.props`, and the MAUI package keeps its
windows-job build and pack.

## Rationale
- **Rendering a QR is not a device concern, so making it one would have been ceremony.** As a capability
  it would have needed an interface, a null fallback and a native override for something four heads all
  do the same way, and the null fallback would have meant a head that renders no badge at all. As a
  component it is one tag with no registration, which is why the web fallback in ADC's check-in flow
  costs nothing.
- **Managed-only is a hard requirement, not a preference.** QRCoder's `PngByteQRCode` path needs no
  native imaging asset, which is what lets the component ride into the WebAssembly head that
  `MMCA.Common.UI` must keep supporting.
- **`null` beats an exception when cancellation is the normal case.** A scan is a user-cancellable
  operation: the attendee walks away, the organizer taps back, the code never decodes. Modelling those as
  exceptions would make the ordinary path expensive and force every caller into a `try`. The contract of
  ADR-042's fallbacks (never throw, report capability through `IsSupported`) already said this, and
  scanning is where it pays.
- **Opting in by name keeps a permission declaration honest.** Folding the camera into
  `UseMauiDeviceCapabilities` would have handed every MAUI head an app-store-visible camera permission
  for a feature it may not have. The one extra line in a head's `MauiProgram` is the whole price of that.
- **Common, not ADC, because nothing here is about conferences.** ADR-042 established that reusable
  infrastructure belongs to the framework and app-specific behavior stays in the app. A QR display
  component and a barcode reader are the former by construction: ADC's check-in feature supplies only the
  payload format and the verification, both of which stay in ADC (ADR-072).
- **ZXing.Net.MAUI is MIT and is the maintained option.** Licensing is a decided axis in this workspace:
  ADR-016 keeps the pattern of holding a dependency below the major where its license turns commercial
  (MassTransit v8 was the last instance, and none applies today), and
  [ADR-118](118-message-transport-library-policy.md) records the removal of MassTransit and the ban on
  it. A permissive license on a package that ships inside a published framework package is not
  negotiable. The alternative,
  hand-writing a camera preview and decoder per platform, is a large amount of code to own for a feature
  measured in one screen.

## Trade-offs
- **The scan page's text is the caller's delegate, not a string (resolved in v1.147.0).**
  `cancelText` and `cameraDescription` arrive as `Func<string>` and are invoked once per scan, or once per
  continuous session, when the modal page is built (`Capabilities/Media/MauiBarcodeScannerService.cs`, the single session page), so a head that switches culture at runtime under
  [ADR-027](027-multi-locale-i18n.md) gets the cancel button, page title and semantic description in
  the language that is current when the scan or session starts rather than the one that was current
  at startup; a language switch during a continuous session does not reach the open page. The price is on the caller: a head passes the resource lookups
  themselves (`() => localizer["Cancel"]`) and has to keep them cheap and side-effect free, because
  they run on the main thread inside the scan path.
- **`QrCodeImage` has no error surface.** There is no `try`/`catch` around the encode, so a payload too
  large for the chosen version and error-correction combination propagates out of `OnParametersSet`
  rather than degrading to a message. The intended payloads are short (an absolute web page URL, the
  two-factor provisioning URI, or ADC's opaque badge credential), so the failure mode
  is a programming error rather than a data condition, but the component does not say so at runtime.
- **A null fallback still masks a missing registration.** This is ADR-042's recorded trade-off, and here
  it is functional rather than decorative: a MAUI head that forgets `UseCommonBarcodeScanner` gets the
  same behavior as a browser head. The mitigation is on the consumer, which is why ADC's check-in page
  shows its scan card only when `IsSupported` is true (`CheckInScan.razor`, `ScannerAvailable`
  at `CheckInScan.razor.cs`) and always renders a manual attendee search beside it on every head
  (`CheckInScan.razor`, ADR-072), so the task stays completable when the scanner is absent.
- **Opt-in means the platform matrix is not uniform.** A Windows or Mac Catalyst MAUI head that calls
  `UseCommonBarcodeScanner` still reports `IsSupported == false`, so "registered" and "usable" are two
  different questions a caller has to ask separately.
- **A generator dependency now ships to the browser.** `QRCoder` is a `MMCA.Common.UI` dependency, so it
  rides down to every WebAssembly client whether or not that client ever renders a code. It is a small
  managed assembly and trimming applies, but the cost is not zero and it is paid by heads that do not use
  the feature.
- **The decoded payload is input, and the contract can only say so.** Nothing in the framework validates
  what a camera decodes. The security of a scan therefore lives entirely in the consumer's verification
  step, which is exactly why ADR-072's credential is server-verified rather than self-describing.

## Revision (2026-10-01)
No decision or rationale changed. The package pins are QRCoder 1.8.0 and ZXing.Net.Maui.Controls 0.10.4
(`MMCA.Common/Directory.Packages.props`). The 2D-only reason now quotes the source comment
(`BarcodeScanPage.cs`: the affordance is a QR/DataMatrix scan, and 1D formats multiply false positives on a
shaky handheld frame). The null-fallback trade-off is corrected to describe what ADC's check-in page does: it
hides the scan card behind `ScannerAvailable => Scanner.IsSupported` (`CheckInScan.razor`,
`CheckInScan.razor.cs`) and renders the manual search on every head (`CheckInScan.razor`), rather than
substituting the manual path for the scanner.

## Revision (2026-10-06)
No decision, rationale or behavior changed; versions are unchanged (QRCoder 1.8.0,
ZXing.Net.Maui.Controls 0.10.4).
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. No decision, rationale or behavior changed; the QRCoder version moved.
1. The Packaging paragraph now records `QRCoder` 1.8.1
   (`MMCA.Common/Directory.Packages.props`), bumped from 1.8.0 in v1.249.0. It is still a
   managed, MIT-licensed `MMCA.Common.UI` dependency, so the WebAssembly reasoning is unchanged.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. No decision, rationale or behavior changed, and both versions are
unchanged (QRCoder 1.8.1, ZXing.Net.Maui.Controls 0.10.4).
1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. No decision, rationale or behavior changed; the enum values, the
two-member scanner contract and the null fallback are as recorded.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The headline split (QR display as a shared component, scanning as
an opt-in ADR-042 capability), the never-throws contract, the modal page and the 2D-only formats are
unchanged; the permission sub-decision is reversed and the scanner contract grew a member.
1. The Decision bullet "Permission stays with the head, not the framework" is replaced. The framework
   now requests the camera permission: `MauiBarcodeScannerService.ScanAsync` calls
   `EnsureCameraAccessAsync` and returns `null` on `false` (`MauiBarcodeScannerService.cs`), and
   `RequestCameraAsync` calls `Permissions.CheckStatusAsync<Permissions.Camera>` then
   `Permissions.RequestAsync<Permissions.Camera>` on the main thread, treating the
   throw from an undeclared permission as `false`. A denial now returns `null` with no page
   shown instead of a preview that never decodes. The head still declares the platform
   permission (`HostingDependencyInjection.cs`). ADC's check-in page calls the new member before
   it scans (`CheckInScan.razor.cs`).
2. `IBarcodeScannerService` is three members, not two: `EnsureCameraAccessAsync` joins
   `IsSupported` and `ScanAsync`, and `NullBarcodeScannerService` returns `false` from
   it (`NullBarcodeScannerService.cs`).
3. The Packaging paragraph records `QRCoder` 1.9.0 (`MMCA.Common/Directory.Packages.props`),
   moved from 1.8.1. Its license is not restated, because the 1.9.0 license is not checked here.
4. The display bullet now names `QrCodeButton` (`Components/Sharing/QrCodeButton.razor`), the
   shared icon button whose dialog renders `QrCodeImage` for a public page URL.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The headline split (QR display as a shared component, scanning as an
opt-in ADR-042 capability), the framework-requested permission, the 2D-only formats and both package versions
(QRCoder 1.9.0, ZXing.Net.Maui.Controls 0.10.4) are unchanged; the scanner contract grew a continuous session,
the never-throws contract gained one carve-out.
1. `IBarcodeScannerService` is four members, not three: the default-interface method
   `ScanContinuouslyAsync` (`IBarcodeScannerService.cs`) joins `IsSupported`,
   `EnsureCameraAccessAsync` and `ScanAsync`. Its default loops `ScanAsync` until
   `null` and skips a payload repeated within a few seconds through `RepeatScanFilter`.
2. The never-throws statement is qualified: an exception thrown by the caller's own `onScanned`
   callback ends the session and is rethrown after the camera surface closes, except an
   `OperationCanceledException` once the token is cancelled (`IBarcodeScannerService.cs`; `MauiBarcodeScannerService.cs`).
3. The modal-page bullet is rewritten. `BarcodeScanPage` now holds one `_ended`
   `TaskCompletionSource` that every exit path completes through `Cancel()`, first call only
   (`BarcodeScanPage.cs`), plus a per-decode `TaskCompletionSource`.
   `MauiBarcodeScannerService.ScanContinuouslyAsync` (`MauiBarcodeScannerService.cs`) keeps one
   page open for a whole session (`RunSessionOnMainThreadAsync`), shows the callback's
   outcome text over the camera (`BarcodeScanPage.cs`) and holds detection for `OutcomeDwell`,
   1500 ms (`MauiBarcodeScannerService.cs`).
4. ADC's check-in page now opens a continuous session (`CheckInScan.razor.cs`) after
   `EnsureCameraAccessAsync`, rather than calling `ScanAsync` per code.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. No decision or rationale changed, and both package versions are unchanged
(QRCoder 1.9.0, ZXing.Net.Maui.Controls 0.10.4); the MAUI continuous-session bullet gains the repeat filter it
already applies.
1. The modal-page bullet now records that `RunSessionOnMainThreadAsync` builds the same
   `RepeatScanFilter` as the default-interface body (`MauiBarcodeScannerService.cs`), checks
   `IsRepeat` before `HandleDecodeAsync`, and holds `OutcomeDwell` after a skipped repeat
   too. `MMCA.Common.UI.csproj` shares the internal type with the MAUI package.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. No decision changed, and both package versions are unchanged (QRCoder
1.9.0, ZXing.Net.Maui.Controls 0.10.4); the Context's target-framework statement and the licensing example in
the Rationale are corrected.
1. The Context now states that `MMCA.Common.UI` builds for `net10.0` and `net11.0`. The project sets
   no target framework of its own (`MMCA.Common.UI.csproj`) and is on neither exception list
   (`MMCA.Common/build/Frameworks.props`), so it takes `MmcaNetVersions` through
   `MMCA.Common/Directory.Build.props` (ADR-141). The WebAssembly constraint is unchanged
   (`MMCA.Common.UI.csproj`).
2. The ZXing rationale no longer says that ADR-016 pins MassTransit to v8. MassTransit is banned by
   `MassTransit_MustNotBeReferenced` (`DependencyVersionTestsBase.cs`, ADR-118), and ADR-016 keeps
   the license-boundary pattern with no current instance. The licensing argument for ZXing is
   unaffected.
3. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. No decision or rationale changed, and ZXing.Net.Maui.Controls stays at
0.10.4; the QRCoder version moved and the payload description in the Trade-offs is corrected.
1. The Packaging paragraph no longer restates the QRCoder version, which
   `MMCA.Common/Directory.Packages.props` owns. The pin is 1.10.0 as of this date, moved from 1.9.0 in
   v1.351.0. It is still a `MMCA.Common.UI` dependency, and `QrCodeImage` still encodes through the managed
   `PngByteQRCode` path.
2. The no-error-surface trade-off no longer calls every payload an opaque token. `QrCodeButton`
   (`Components/Sharing/QrCodeButton.razor`) and ADC's speaker page (`SpeakerQr.razor.cs`) encode absolute web
   page URLs, `TwoFactorEnrollmentPanel` (`Pages/Auth/TwoFactor/TwoFactorEnrollmentPanel.razor`) encodes
   `Setup.ProvisioningUri`, and only ADC's badge page (`MyBadge.razor.cs`, `BadgePayload.Format`) encodes a
   bare opaque credential (the URL on ADC's room page, `ConferenceRoutePaths.RoomCheckInLink`, carries a
   check-in code in its query). `Encode` still has no `try`/`catch`, so the trade-off itself stands.

## Related
[ADR-042](042-device-capability-abstraction.md) (the capability pattern this extends: contract in
`MMCA.Common.UI`, native implementation in `MMCA.Common.UI.Maui`, override after `AddUIShared`),
[ADR-072](072-qr-badge-check-in-and-points.md) (the ADC feature that motivated both halves and owns the
payload format and its verification), [ADR-027](027-multi-locale-i18n.md) (the culture model the
per-scan text delegates follow), [ADR-016](016-lockstep-versioning-masstransit-pin.md)
(lockstep release and the licensing posture behind the ZXing choice),
[ADR-045](045-managed-file-storage-and-avatars.md) (the previous capability addition, and the same
treatment of untrusted device input).
