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
package anchors are refreshed.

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
  an inline base64 PNG data URI through QRCoder's managed `PngByteQRCode` path (`:74-77`), so it works
  identically on SSR, Server, WASM and MAUI with no per-head registration at all. `Payload` (`:18-20`)
  and `AltText` (`:26-28`) are both `[EditorRequired]`, which is what keeps a generated image from
  shipping without an accessible name; `PixelsPerModule` (default 10, clamped to at least 1 at `:77`),
  `ErrorCorrection` and `Class` cover sizing and styling. A blank payload renders nothing rather than a
  broken image (`:69-72`), and the bitmap is memoized against the three inputs that affect it
  (`:45-65`), so a parent re-render does not re-encode. `QrCodeButton`
  (`Components/Sharing/QrCodeButton.razor`) sits beside it: an icon button (`:10-14`) that opens a dialog
  (`:16-40`) showing a public page URL as a code by rendering `QrCodeImage` (`:28-31`), forwarding `PixelsPerModule` and `ErrorCorrection`
  (`:55-65`, default `Quartile`).
- **The error-correction level is a framework enum, not the generator's.**
  `QrErrorCorrectionLevel` (`Components/Sharing/QrErrorCorrectionLevel.cs:9-22`: `Low`, `Medium` (default),
  `Quartile`, `High`) is mapped onto QRCoder's `ECCLevel` inside the component (`QrCodeImage.razor:80-86`),
  so the package's public surface does not pin consumers to the generator that happens to back it today.
- **Scanning is one contract on the ADR-042 pattern.** `IBarcodeScannerService`
  (`Services/Capabilities/Media/IBarcodeScannerService.cs:16-86`) is four members: `bool IsSupported`
  (`:19`), `Task<bool> EnsureCameraAccessAsync(CancellationToken cancellationToken = default)` (`:26`),
  `Task<string?> ScanAsync(CancellationToken cancellationToken = default)` (`:32`), and the
  default-interface method `ScanContinuouslyAsync(Func<string, CancellationToken, Task<string?>>
  onScanned, CancellationToken)` (`:57-85`). The continuous session hands each decoded payload to
  `onScanned` and waits for it before the next scan; a payload equal to the one just handed over and
  seen again within a few seconds is filtered out by `RepeatScanFilter` (`:37-39`, `:64`, `:75`), and
  the default body loops `ScanAsync` until it returns `null` (`:52-53`, `:67-79`), so an
  implementation without a continuous surface needs no change. The contract is that an implementation
  **never throws** for its own failures: an unsupported head, a denied permission, a user-cancelled
  scan and a cancelled token all return `null` from `ScanAsync`, or simply end a continuous session
  (`:3-8`), and the decoded payload is documented as untrusted input (`:14`). The one exception is the
  caller's own: an exception thrown by `onScanned` ends the session and is rethrown from
  `ScanContinuouslyAsync` after the camera surface closes, unless it is an
  `OperationCanceledException` once the token is cancelled (`:8-11`, `:45-47`, `:81-84`).
  `EnsureCameraAccessAsync` returns `false` when access is denied or unavailable, so a caller can
  explain why scanning did not start, which a `null` cannot (`:21-25`).
  `NullBarcodeScannerService` (`Services/Capabilities/Media/NullBarcodeScannerService.cs:9-21`) reports
  `IsSupported == false` (`:12`), returns `false` from `EnsureCameraAccessAsync` (`:15-16`) and `null`
  from `ScanAsync` (`:19-20`), and keeps the default `ScanContinuouslyAsync`, which therefore ends at
  once; it is TryAdd-registered by `AddDeviceCapabilityDefaults`
  (`Services/Capabilities/DependencyInjection.cs:39`, `TryAddSingleton` at `:80`).
- **The native implementation is opt-in and deliberately NOT folded into `UseMauiDeviceCapabilities`.**
  A head asks for the camera by name:
  `UseCommonBarcodeScanner(Func<string> cancelText, Func<string> cameraDescription)` on
  `MauiAppBuilder` (`MMCA.Common.UI.Maui/HostingDependencyInjection.cs:114-125`) is the one
  registration path; it is where ZXing's `UseBarcodeReader()` (`:121`) runs and where
  `MauiBarcodeScannerService` is plain-`AddSingleton`ed over the TryAdd default (`:122-123`). Both
  delegates are resolved per scan (once per continuous session) rather than captured at composition, so the scan surface follows
  the in-app language (`:98-105`). `UseMauiDeviceCapabilities` (`:40-53`) does not call it, and the
  reason sits on the opt-in method's own doc comment (`:95-97`): a head that never scans should ship
  neither the camera handler nor a camera permission declaration.
- **The scan is a modal page whose session ends exactly once.** `MauiBarcodeScannerService`
  (`Capabilities/Media/MauiBarcodeScannerService.cs:26`) marshals to the main thread (`:89-90`), then inside
  `ScanOnMainThreadAsync` (`:165-191`) pushes a `BarcodeScanPage` modally (`:180`), awaits the next
  decode, and in a `finally` ends the session and pops the page (`:186-190`). The page holds one
  `_ended` `TaskCompletionSource<string?>` (`Capabilities/Media/BarcodeScanPage.cs:28-29`) that every exit
  path completes through `Cancel()`, and `TrySetResult` makes only the first call count (`:142-151`):
  the cancel button (`:176`), the hardware back gesture (`:154-160`), `OnDisappearing` (`:163-167`),
  the caller's `CancellationToken`, bridged to the same `Cancel()` (`MauiBarcodeScannerService.cs:183`),
  and the service closing the page. Each decode wait gets its own `TaskCompletionSource`
  (`BarcodeScanPage.cs:38`, `:117`) and yields one payload, or `null` once the session has ended
  (`:110-122`, `:169-174`). A continuous session (`MauiBarcodeScannerService.cs:117-143`) keeps one modal
  page open for the whole session rather than one per code (`RunSessionOnMainThreadAsync`,
  `:198-242`, push at `:215`, `Cancel` and the single pop at `:239-240`): each new payload goes to
  `onScanned` on the main thread, the text it returns is shown and announced over the camera view
  (`BarcodeScanPage.cs:129-139`), and detection holds for `OutcomeDwell`, 1500 ms
  (`MauiBarcodeScannerService.cs:151`, `:230`), so the operator reads the outcome before the camera
  looks again. The session applies the same `RepeatScanFilter` as the default body (`:219`, checked
  before the callback at `:222`), and a skipped repeat also waits `OutcomeDwell` (`:228-230`), so a
  code held in view is not decoded at the camera's frame rate. A callback exception is captured and rethrown only after the page is popped (`:142`).
  Only 2D formats are read (`BarcodeScanPage.cs:54`), because the affordance is a QR/DataMatrix scan
  and admitting the 1D formats multiplies false positives on a shaky handheld frame (`:52-53`).
- **The head declares the permission; the framework requests it.** The head still declares the
  platform permission (Android `CAMERA`, iOS `NSCameraUsageDescription`;
  `HostingDependencyInjection.cs:107-108`). `MauiBarcodeScannerService.ScanAsync` first calls
  `EnsureCameraAccessAsync` and returns `null` when it is `false` (`MauiBarcodeScannerService.cs:78-83`),
  and `ScanContinuouslyAsync` returns at once in the same case (`:123-126`), so no page opens on a
  camera view that would stay black (`:10-13`). `EnsureCameraAccessAsync`
  (`:58-75`) marshals the request to the main thread (`:67`) and treats the throw from a head that never
  declared the permission as `false` (`:70-74`); the request itself, `RequestCameraAsync`, is
  `Permissions.CheckStatusAsync<Permissions.Camera>` followed, when not granted, by
  `Permissions.RequestAsync<Permissions.Camera>` (`:153-163`). A denial and an undeclared permission
  therefore both read as `null` with no page shown, while a caller that wants to say why scanning did
  not start calls `EnsureCameraAccessAsync` first, as ADC's check-in page does
  (`CheckInScan.razor.cs:214`) before it opens a continuous session with `ScanContinuouslyAsync`
  (`:220`).
- **Supported means Android or iOS.** `IsSupported` gates on `DeviceInfo.Current.Platform` (`:53-55`);
  Windows and Mac Catalyst heads keep the null behavior even after opting in.

Packaging follows ADR-042 exactly: `QRCoder` 1.9.0 is a `MMCA.Common.UI` dependency and
`ZXing.Net.Maui.Controls` 0.10.4 (MIT) a `MMCA.Common.UI.Maui` one, both pinned in
`MMCA.Common/Directory.Packages.props` (`:286`, `:323`), and the MAUI package keeps its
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
  continuous session, when the modal page is built (`Capabilities/Media/MauiBarcodeScannerService.cs:87-90`,
  `:132`, the single session page at `:213`), so a head that switches culture at runtime under
  [ADR-027](027-multi-locale-i18n.md) gets the cancel button, page title and semantic description in
  the language that is current when the scan or session starts rather than the one that was current
  at startup; a language switch during a continuous session does not reach the open page. The price is on the caller: a head passes the resource lookups
  themselves (`() => localizer["Cancel"]`) and has to keep them cheap and side-effect free, because
  they run on the main thread inside the scan path.
- **`QrCodeImage` has no error surface.** There is no `try`/`catch` around the encode, so a payload too
  large for the chosen version and error-correction combination propagates out of `OnParametersSet`
  rather than degrading to a message. The intended payloads are short opaque tokens, so the failure mode
  is a programming error rather than a data condition, but the component does not say so at runtime.
- **A null fallback still masks a missing registration.** This is ADR-042's recorded trade-off, and here
  it is functional rather than decorative: a MAUI head that forgets `UseCommonBarcodeScanner` gets the
  same behavior as a browser head. The mitigation is on the consumer, which is why ADC's check-in page
  shows its scan card only when `IsSupported` is true (`CheckInScan.razor:79-103`, `ScannerAvailable`
  at `CheckInScan.razor.cs:46`) and always renders a manual attendee search beside it on every head
  (`CheckInScan.razor:123-128`, ADR-072), so the task stays completable when the scanner is absent.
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
No decision or rationale changed. The package pin citations are re-anchored to
`MMCA.Common/Directory.Packages.props:191` (QRCoder 1.8.0) and `:225` (ZXing.Net.Maui.Controls 0.10.4).
The 2D-only reason now quotes the source comment (`BarcodeScanPage.cs:34-35`: the affordance is a
QR/DataMatrix scan, and 1D formats multiply false positives on a shaky handheld frame). The
null-fallback trade-off is corrected to describe what ADC's check-in page does: it hides the scan card
behind `ScannerAvailable => Scanner.IsSupported` (`CheckInScan.razor:69-93`,
`CheckInScan.razor.cs:41`) and renders the manual search on every head (`CheckInScan.razor:113-118`),
rather than substituting the manual path for the scanner.

## Revision (2026-10-06)
No decision, rationale or behavior changed; versions are unchanged (QRCoder 1.8.0,
ZXing.Net.Maui.Controls 0.10.4).
- The package pins recorded in the 2026-10-01 revision now sit at
  `MMCA.Common/Directory.Packages.props:187` (QRCoder) and `:221` (ZXing.Net.Maui.Controls), and
  `ScannerAvailable => Scanner.IsSupported` at `CheckInScan.razor.cs:46`.
- Anchors in the live sections were re-verified against current source and re-anchored
  (`QrCodeImage.razor`, `Directory.Packages.props`, `CheckInScan.razor.cs`).

## Revision (2026-10-21)
Re-verified against current source. No decision, rationale or behavior changed; the QRCoder version
moved and the package and check-in page anchors drifted.
1. The Packaging paragraph now records `QRCoder` 1.8.1
   (`MMCA.Common/Directory.Packages.props:194`), bumped from 1.8.0 in v1.249.0. It is still a
   managed, MIT-licensed `MMCA.Common.UI` dependency, so the WebAssembly reasoning is unchanged.
2. Anchors re-verified against current source: `Directory.Packages.props:194` (QRCoder 1.8.1) and
   `:228` (ZXing.Net.Maui.Controls 0.10.4, version unchanged); `CheckInScan.razor:76-100` (the
   `@if (ScannerAvailable)` scan card) and `CheckInScan.razor:120-125` (the always-rendered manual
   fallback ending in `AttendeeSearchPanel`); `CheckInScan.razor.cs:46` (`ScannerAvailable`, unmoved).

## Revision (2026-10-26)
Re-verified against current source. No decision, rationale or behavior changed, and both versions are
unchanged (QRCoder 1.8.1, ZXing.Net.Maui.Controls 0.10.4); only the package and check-in page anchors
drifted.
1. Anchors re-verified against current source: `MMCA.Common/Directory.Packages.props:250` (QRCoder
   1.8.1) and `:284` (ZXing.Net.Maui.Controls 0.10.4); `CheckInScan.razor:78-102` (the
   `@if (ScannerAvailable)` scan card) and `CheckInScan.razor:122-127` (the always-rendered manual
   fallback, outside any `@if`, ending in `AttendeeSearchPanel` at `:127`);
   `CheckInScan.razor.cs:46` (`ScannerAvailable => Scanner.IsSupported`, unmoved).

## Revision (2026-10-28)
Re-verified against current source. No decision, rationale or behavior changed; the enum values, the
two-member scanner contract and the null fallback are as recorded, and only their citations drifted.
1. Anchors re-verified against current source: `Components/Sharing/QrErrorCorrectionLevel.cs:9-22`
   (`Low` `:12`, `Medium` `:15`, `Quartile` `:18`, `High` `:21`; `Medium` is the default set at
   `QrCodeImage.razor:39`); `Services/Capabilities/Media/IBarcodeScannerService.cs:12-22`
   (`IsSupported` `:15`, `ScanAsync` `:21`, never-throws contract in the doc comment at `:3-11`, the
   untrusted-payload note at `:10`); `Services/Capabilities/Media/NullBarcodeScannerService.cs:9-17`
   (`IsSupported => false` at `:12`, the `null` result at `:15-16`).

## Revision (2026-11-23)
Re-verified against current source. The headline split (QR display as a shared component, scanning as
an opt-in ADR-042 capability), the never-throws contract, the modal page and the 2D-only formats are
unchanged; the permission sub-decision is reversed and the scanner contract grew a member.
1. The Decision bullet "Permission stays with the head, not the framework" is replaced. The framework
   now requests the camera permission: `MauiBarcodeScannerService.ScanAsync` calls
   `EnsureCameraAccessAsync` and returns `null` on `false` (`MauiBarcodeScannerService.cs:78-81`), and
   `RequestCameraAsync` calls `Permissions.CheckStatusAsync<Permissions.Camera>` then
   `Permissions.RequestAsync<Permissions.Camera>` (`:99-109`) on the main thread (`:65`), treating the
   throw from an undeclared permission as `false` (`:67-72`). A denial now returns `null` with no page
   shown instead of a preview that never decodes (`:8-11`). The head still declares the platform
   permission (`HostingDependencyInjection.cs:97-98`). ADC's check-in page calls the new member before
   it scans (`CheckInScan.razor.cs:210`).
2. `IBarcodeScannerService` is three members, not two: `EnsureCameraAccessAsync` (`:22`) joins
   `IsSupported` (`:15`) and `ScanAsync` (`:28`), and `NullBarcodeScannerService` returns `false` from
   it (`NullBarcodeScannerService.cs:15-16`).
3. The Packaging paragraph records `QRCoder` 1.9.0 (`MMCA.Common/Directory.Packages.props:324`),
   moved from 1.8.1. Its license is not restated, because the 1.9.0 license is not checked here.
4. The display bullet now names `QrCodeButton` (`Components/Sharing/QrCodeButton.razor:28-31`), the
   shared icon button whose dialog renders `QrCodeImage` for a public page URL.
5. Anchors re-verified against current source: `IBarcodeScannerService.cs:12-29` (doc comment `:3-11`,
   untrusted-payload note `:10`); `NullBarcodeScannerService.cs:9-21` (`:12`, `:15-16`, `:19-20`);
   `Services/Capabilities/DependencyInjection.cs:79` (`TryAddSingleton`, inside
   `AddDeviceCapabilityDefaults` at `:38`); `MauiBarcodeScannerService.cs:24` (class, unmoved),
   `:51-53` (`IsSupported`, unmoved), `:85-88` (per-scan delegate invocation), `:87-89` (main-thread
   marshal), `:111-136` (`ScanOnMainThreadAsync`), `:126` (`PushModalAsync`), `:129` (token bridged to
   `Cancel`), `:132-135` (`PopModalAsync` in `finally`); `Directory.Packages.props:361`
   (ZXing.Net.Maui.Controls 0.10.4, version unchanged).

## Revision (2026-12-06)
Re-verified against current source. The headline split (QR display as a shared component, scanning as
an opt-in ADR-042 capability), the framework-requested permission, the 2D-only formats and both
package versions (QRCoder 1.9.0, ZXing.Net.Maui.Controls 0.10.4) are unchanged; the scanner contract
grew a continuous session, the never-throws contract gained one carve-out, and most anchors moved.
1. `IBarcodeScannerService` is four members, not three: the default-interface method
   `ScanContinuouslyAsync` (`IBarcodeScannerService.cs:57-85`) joins `IsSupported` (`:19`),
   `EnsureCameraAccessAsync` (`:26`) and `ScanAsync` (`:32`). Its default loops `ScanAsync` until
   `null` and skips a payload repeated within a few seconds through `RepeatScanFilter` (`:64`, `:75`).
2. The never-throws statement is qualified: an exception thrown by the caller's own `onScanned`
   callback ends the session and is rethrown after the camera surface closes, except an
   `OperationCanceledException` once the token is cancelled (`IBarcodeScannerService.cs:8-11`,
   `:45-47`; `MauiBarcodeScannerService.cs:113-114`, `:142`).
3. The modal-page bullet is rewritten. `BarcodeScanPage` now holds one `_ended`
   `TaskCompletionSource` that every exit path completes through `Cancel()`, first call only
   (`BarcodeScanPage.cs:28-29`, `:142-151`), plus a per-decode `TaskCompletionSource` (`:38`, `:117`).
   `MauiBarcodeScannerService.ScanContinuouslyAsync` (`MauiBarcodeScannerService.cs:117-143`) keeps one
   page open for a whole session (`RunSessionOnMainThreadAsync`, `:198-242`), shows the callback's
   outcome text over the camera (`BarcodeScanPage.cs:129-139`) and holds detection for `OutcomeDwell`,
   1500 ms (`MauiBarcodeScannerService.cs:151`).
4. ADC's check-in page now opens a continuous session (`CheckInScan.razor.cs:220`) after
   `EnsureCameraAccessAsync` (`:214`), rather than calling `ScanAsync` per code.
5. Anchors re-verified against current source: `QrCodeImage.razor:45-65` (memoization fields and
   `OnParametersSet`); `IBarcodeScannerService.cs:16-86` (doc comment `:3-15`, untrusted-payload note
   `:14`); `Services/Capabilities/DependencyInjection.cs:80` (`TryAddSingleton`, inside
   `AddDeviceCapabilityDefaults` at `:39`); `HostingDependencyInjection.cs:114-125`
   (`UseCommonBarcodeScanner`), `:121` (`UseBarcodeReader`), `:122-123` (`AddSingleton`), `:98-105`
   (per-scan delegates), `:95-97` (not-folded reason), `:40-53` (`UseMauiDeviceCapabilities`);
   `MauiBarcodeScannerService.cs:26` (class), `:53-55` (`IsSupported`), `:58-75`
   (`EnsureCameraAccessAsync`, main thread `:67`), `:78-83` (`ScanAsync` permission check), `:87-90`
   (per-scan delegate invocation and main-thread marshal), `:153-163` (`RequestCameraAsync`),
   `:165-191` (`ScanOnMainThreadAsync`), `:180` (`PushModalAsync`), `:183` (token bridged to
   `Cancel`), `:186-190` (`Cancel` and `PopModalAsync` in `finally`); `BarcodeScanPage.cs:54`
   (2D-only, reason `:52-53`); `MMCA.Common/Directory.Packages.props:278` (QRCoder 1.9.0) and `:315`
   (ZXing.Net.Maui.Controls 0.10.4); `CheckInScan.razor:79-103` (the `@if (ScannerAvailable)` scan
   card) and `:123-128` (the always-rendered manual fallback ending in `AttendeeSearchPanel` at
   `:128`); `CheckInScan.razor.cs:46` (`ScannerAvailable`, unmoved).

## Revision (2026-12-08)
Re-verified against current source. No decision or rationale changed, and both package versions are
unchanged (QRCoder 1.9.0, ZXing.Net.Maui.Controls 0.10.4); the MAUI continuous-session bullet gains
the repeat filter it already applies, and the package anchors moved.
1. The modal-page bullet now records that `RunSessionOnMainThreadAsync` builds the same
   `RepeatScanFilter` as the default-interface body (`MauiBarcodeScannerService.cs:219`), checks
   `IsRepeat` before `HandleDecodeAsync` (`:222-223`), and holds `OutcomeDwell` after a skipped repeat
   too (`:228-230`). `MMCA.Common.UI.csproj:23-25` shares the internal type with the MAUI package.
2. Anchors re-verified against current source: `MMCA.Common/Directory.Packages.props:280` (QRCoder
   1.9.0) and `:317` (ZXing.Net.Maui.Controls 0.10.4).

## Revision (2026-12-18)
Re-verified against current source. No decision changed, and both package versions are unchanged
(QRCoder 1.9.0, ZXing.Net.Maui.Controls 0.10.4); the Context's target-framework statement and the
licensing example in the Rationale are corrected, and the package anchors moved.
1. The Context now states that `MMCA.Common.UI` builds for `net10.0` and `net11.0`. The project sets
   no target framework of its own (`MMCA.Common.UI.csproj:2-7`) and is on neither exception list
   (`MMCA.Common/build/Frameworks.props:27`, `:33`), so it takes `MmcaNetVersions` (`:23`) through
   `MMCA.Common/Directory.Build.props:6-8` (ADR-141). The WebAssembly constraint is unchanged
   (`MMCA.Common.UI.csproj:10`, `:52-53`).
2. The ZXing rationale no longer says that ADR-016 pins MassTransit to v8. MassTransit is banned by
   `MassTransit_MustNotBeReferenced` (`DependencyVersionTestsBase.cs:13`, ADR-118), and ADR-016 keeps
   the license-boundary pattern with no current instance. The licensing argument for ZXing is
   unaffected.
3. Anchors re-verified against current source: `MMCA.Common/Directory.Packages.props:286` (QRCoder
   1.9.0) and `:323` (ZXing.Net.Maui.Controls 0.10.4).

## Related
[ADR-042](042-device-capability-abstraction.md) (the capability pattern this extends: contract in
`MMCA.Common.UI`, native implementation in `MMCA.Common.UI.Maui`, override after `AddUIShared`),
[ADR-072](072-qr-badge-check-in-and-points.md) (the ADC feature that motivated both halves and owns the
payload format and its verification), [ADR-027](027-multi-locale-i18n.md) (the culture model the
per-scan text delegates follow), [ADR-016](016-lockstep-versioning-masstransit-pin.md)
(lockstep release and the licensing posture behind the ZXing choice),
[ADR-045](045-managed-file-storage-and-avatars.md) (the previous capability addition, and the same
treatment of untrusted device input).
