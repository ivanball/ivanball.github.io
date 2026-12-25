# Navigation Flow

_As of: 2026-12-24._

This document maps the site navigation flow for each actor in the MMCA.ADC application. Each mermaid diagram shows the pages accessible to that actor and the directional navigation links between them.

## Actors

| Actor | Access Level | Identification |
|---|---|---|
| **Anonymous** | Public conference pages only | Not authenticated |
| **Attendee** | Public + profile + feedback + bookmarks + live layer + points and badge + notification inbox | Authenticated, default `Attendee` role |
| **Speaker** | Attendee + speaker dashboard, speaker QR code, live-session moderation and presenter view | Authenticated, account linked to a Speaker (`speaker_id` claim) |
| **ContentEditor** | Attendee + catalog curation (the management pages for sessions, speakers, categories, sponsors, partners and activities, plus session materials), a strict subset of the Organizer's capabilities, plus privileged reads on the public conference pages (unpublished events included) | Authenticated, `ContentEditor` role |
| **Organizer** | Full access: conference CRUD, user management, role administration, push notifications, badge check-in and points overview, ticket roster, invites and insights, feedback analytics, session selection, feature flags, support access log, machine clients | Authenticated, `Organizer` role |

> **Roles & menu:** the role vocabulary is `Organizer`, `ContentEditor` and `Attendee` (the default, `RoleNames`). `Organizer` holds every capability; `ContentEditor` holds the catalog-curation subset and no event-structure, room, question, session-selection or user-administration rights; the role-to-capability map itself is editable on the Role Administration pages. A *Speaker* is an attendee whose account is linked to a Speaker, surfaced via the `speaker_id` claim. The left nav is data-driven from each module's `IUIModule.NavItems` (ADC's three modules, the MAUI head's `DeviceUIModule` and the framework's `NotificationUIModule`): items carry a required role (`Organizer`), claim (`speaker_id`) or permission (a `conference:*:manage` capability on the management entries, `notifications:manage` on the framework's Push Notifications entry) and are hidden when the user lacks it. Three entries ask for the `Organizer` role and a permission together: Feature Flags (`features:manage`), Support access (`users:manage`) and Machine clients (`clients:manage`). The menu has three sections: the public entries (Home, Schedule, Speakers, Activities, Sponsors, Event Info, AI Assistant, plus Device Settings in the MAUI app), *My Account* for signed-in users, and *Administration*, whose groups (Conference Day, Program, Attendees & Access, Partners, Setup, Notifications) are described once in `ConferenceUIModule.NavGroups`. See **Authorization Model** at the end.

---

## 1. Anonymous User

Pages accessible without authentication: home, login, register, the social sign-in completion page, the two password-reset pages, the email-confirmation landing, the sign-in-link landing, and all public conference pages. For an anonymous visitor (and for an attendee) `/conference/events` is a pass-through: it redirects to the current or next event's detail page instead of listing past editions, so that detail page carries no Back button. When no event is published it stays on the page and shows an empty state. `/conference/ai-assistant` (`PublicAiAssistant.razor:1`, `[AllowAnonymous]` at `:3`) shows the schedule MCP server's URL (`Mcp:ServerUrl`) and how to connect an AI client to it; its "AI Assistant" item is the last of the public entries, after Event Info (`ConferenceUIModule.cs:67`, `Order = -5`).

```mermaid
flowchart TD
    subgraph Auth["Authentication"]
        Login["/login<br/>Login"]
        Register["/register<br/>Register"]
        OAuthComplete["/auth/oauth-complete<br/>Social sign-in completion"]
        ForgotPassword["/forgot-password<br/>Request Reset Link"]
        ResetPassword["/reset-password<br/>Set New Password"]
        SignInLink["/auth/sign-in-link<br/>Sign-in link landing, from the email"]
        ConfirmEmail["/confirm-email<br/>Email confirmation, from the email"]
    end

    subgraph Public["Public Conference"]
        PubEvents["/conference/events<br/>Redirects to the current or next event"]
        PubEventDetail["/conference/events/:Id<br/>Event Detail"]
        PubSessions["/conference/sessions<br/>Session List"]
        PubSessionDetail["/conference/sessions/:Id<br/>Session Detail"]
        PubSpeakers["/conference/speakers<br/>Speaker List"]
        PubSpeakerDetail["/conference/speakers/:Id<br/>Speaker Detail"]
        PubSponsors["/conference/sponsors<br/>Sponsors, grouped by tier"]
        PubActivities["/conference/activities<br/>Activity List, filtered by event"]
        PubAiAssistant["/conference/ai-assistant<br/>AI Assistant, connect an AI client to the schedule"]
    end

    Home["/  Home Page"]
    HomePartners["Community Partners band on Home<br/>Community and Special groups, empty groups hidden"]
    PartnerSite["Partner website<br/>external"]

    Home -->|nav menu| PubEvents
    Home -->|nav menu| PubSessions
    Home -->|nav menu| PubSpeakers
    Home -->|nav menu, See all sponsors and exhibitors| PubSponsors
    Home -->|scroll, shown only when announced| HomePartners
    HomePartners -.->|partner logo, new tab| PartnerSite
    Home -->|nav menu| PubActivities
    Home -->|nav menu| PubAiAssistant
    Home -->|auth links| Login
    Home -->|auth links| Register
    Home -->|See what's happening now, while the event is live| Login

    Login -->|on success, to returnUrl or Home| Home
    Login -->|Create Account| Register
    Register -->|on success, to returnUrl or Home| Home
    Login -->|Google, GitHub or Apple, when configured| OAuthComplete
    OAuthComplete -->|signed in, to returnUrl or Home| Home
    OAuthComplete -->|sign-in failed, back to sign in| Login
    ConfirmEmail -->|go to sign in| Login

    Login -->|Forgot your password? link| ForgotPassword
    Register -->|email already registered, address prefilled| Login
    Login -->|existing-account notice, Reset password, address prefilled| ForgotPassword
    ForgotPassword -->|back to sign in| Login
    ForgotPassword -.->|reset link in the email| ResetPassword
    ResetPassword -->|on success| Login

    Login -.->|Email me a sign-in link, then the link in the email| SignInLink
    SignInLink -->|Continue, signed in| MySchedule["My Schedule<br/>sign-in link landing route"]
    SignInLink -->|link not usable, back to sign in| Login

    PubEvents -->|redirect| PubEventDetail
    PubEventDetail -->|view schedule| PubSessions
    PubEventDetail -->|view activities| PubActivities

    PubSessions -->|row click| PubSessionDetail
    PubSessions -->|speaker link| PubSpeakerDetail
    PubSessionDetail -->|back to sessions| PubSessions
    PubSessionDetail -->|speaker link| PubSpeakerDetail

    PubSpeakers -->|card click| PubSpeakerDetail
    PubSpeakerDetail -->|session link| PubSessionDetail
    PubSpeakerDetail -->|back| PubSpeakers
```

---

## 2. Attendee (Authenticated User)

Inherits all anonymous pages. Gains access to profile, feedback submission, session bookmarking, the conference-day live layer, points, the badge page (where an attendee also links a ticket) and the notification inbox. Unauthenticated visitors are redirected to login. *My Account* lists Happening Now, My Schedule (the programme filtered to the attendee's bookmarks, `/conference/sessions?mine=true`), My Points, My Badge, My Profile and the Notification Inbox, in that order. The bell in the app bar also opens the inbox, and while the event is live, opening an event-wide poll raises a toast with a link to Happening Now on whichever page the attendee is on.

```mermaid
flowchart TD
    subgraph Auth["Authentication"]
        Login["/login<br/>Login"]
        Register["/register<br/>Register"]
    end

    subgraph Profile["Identity / Profile"]
        MyProfile["/profile<br/>My Profile"]
        Claims["/profile/claims<br/>User Claims"]
        Devices["/profile/sessions<br/>Signed-in devices, framework page"]
        Inbox["/notifications/inbox<br/>Notification Inbox, framework page"]
    end

    subgraph Public["Public Conference"]
        PubEvents["/conference/events<br/>Redirects to the current or next event"]
        PubEventDetail["/conference/events/:Id<br/>Event Detail"]
        PubSessions["/conference/sessions<br/>Session List"]
        PubSessionDetail["/conference/sessions/:Id<br/>Session Detail"]
        PubSpeakers["/conference/speakers<br/>Speaker List"]
        PubSpeakerDetail["/conference/speakers/:Id<br/>Speaker Detail"]
        PubSponsors["/conference/sponsors<br/>Sponsors, grouped by tier"]
        PubActivities["/conference/activities<br/>Activity List, filtered by event"]
        PubAiAssistant["/conference/ai-assistant<br/>AI Assistant, connect an AI client to the schedule"]
    end

    subgraph Engagement["Engagement / Feedback"]
        EventFeedback["/feedback/event/:EventId<br/>Event Feedback"]
        SessionFeedback["/feedback/session/:SessionId<br/>Session Feedback"]
    end

    subgraph Live["Conference-Day Live Layer"]
        HappeningNow["/happening-now<br/>Happening Now"]
        SessionLive["/conference/sessions/:Id/live<br/>Live Session (Q and A, polls)"]
    end

    subgraph Badge["Badge and Rewards"]
        MyBadge["/my-badge<br/>My Badge, QR credential, linked ticket"]
        MyPoints["/points<br/>My Points, leaderboard opt-in"]
    end

    subgraph QrLanding["Scanned QR Landings, no nav item"]
        SponsorVisit["/engage/sponsors/:SponsorId<br/>Sponsor Visit, confirm to record"]
        RoomCheckIn["/engage/rooms/:RoomId<br/>Room Check-In, confirm to record"]
    end

    Home["/  Home Page"]

    Home -->|nav menu| PubEvents
    Home -->|nav menu| PubSessions
    Home -->|nav menu| PubSpeakers
    Home -->|nav menu| PubSponsors
    Home -->|nav menu| PubActivities
    Home -->|nav menu| PubAiAssistant
    Home -->|nav menu, My Account| MyProfile
    Home -->|nav menu, My Account| HappeningNow
    Home -->|nav menu, My Account| MyPoints
    Home -->|nav menu, My Account| Inbox
    Home -->|hero button, while the event is live| HappeningNow
    Home -->|nav menu, My Account| MyBadge
    Home -->|nav menu, My Account, My Schedule| PubSessions
    MyBadge -->|Link my ticket, enter the barcode| MyBadge
    MyBadge -->|reissue the badge, earlier copies stop scanning| MyBadge
    Home -->|app bar bell| Inbox

    HappeningNow -->|session title| PubSessionDetail
    HappeningNow -->|Live, on a current or upcoming session| SessionLive
    HappeningNow -->|view announcements| Inbox
    PubSessionDetail -->|Live, inside the live window| SessionLive
    SessionLive -->|breadcrumb| HappeningNow

    PrintedQr["Printed QR code<br/>sponsor booth sign or session-room door"]
    PrintedQr -.->|scan, deep link only| SponsorVisit
    PrintedQr -.->|scan, deep link only| RoomCheckIn
    SponsorVisit -->|all sponsors, after the visit is recorded| PubSponsors

    Login -->|on success, to returnUrl or Home| Home
    Register -->|on success, to returnUrl or Home| Home
    Home -->|Logout, nav menu or app bar| Login
    MyProfile -->|manage devices| Devices
    MyProfile -->|delete account| Home
    Claims -->|back to profile| MyProfile

    PubEvents -->|redirect| PubEventDetail
    PubEventDetail -->|view schedule| PubSessions
    PubEventDetail -->|view activities| PubActivities
    PubEventDetail -->|submit feedback| EventFeedback

    PubSessions -->|row click| PubSessionDetail
    PubSessionDetail -->|back to sessions| PubSessions
    PubSessionDetail -->|speaker link| PubSpeakerDetail
    PubSessionDetail -->|submit feedback| SessionFeedback

    PubSpeakers -->|card click| PubSpeakerDetail
    PubSpeakerDetail -->|session link| PubSessionDetail
    PubSpeakerDetail -->|back| PubSpeakers

    EventFeedback -->|submit or cancel| PubEventDetail
    SessionFeedback -->|submit or cancel| PubSessionDetail
```

---

## 3. Speaker

Inherits all attendee pages. Gains access to the speaker dashboard for managing their own profile, viewing their accepted sessions for the current event, adding session materials (files and links), preparing live polls and reviewing feedback, plus a QR code that opens the speaker's public page. The presenter view is reached from the live session page, whose Present button renders for a linked speaker or a holder of `engagement:live:manage` (the Organizer by default).

```mermaid
flowchart TD
    subgraph Auth["Authentication"]
        Login["/login<br/>Login"]
    end

    subgraph Profile["Identity / Profile"]
        MyProfile["/profile<br/>My Profile"]
        Claims["/profile/claims<br/>User Claims"]
    end

    subgraph Speaker["Speaker Area"]
        Dashboard["/speaker/dashboard<br/>Speaker Dashboard"]
        SpeakerQr["/speaker/qr<br/>My Speaker QR, opens my public page"]
        SessionLive["/conference/sessions/:Id/live<br/>Live Session, moderation panel"]
        Presenter["/conference/sessions/:Id/present<br/>Presenter View"]
    end

    subgraph Public["Public Conference"]
        PubEvents["/conference/events<br/>Redirects to the current or next event"]
        PubEventDetail["/conference/events/:Id<br/>Event Detail"]
        PubSessions["/conference/sessions<br/>Session List"]
        PubSessionDetail["/conference/sessions/:Id<br/>Session Detail"]
        PubSpeakers["/conference/speakers<br/>Speaker List"]
        PubSpeakerDetail["/conference/speakers/:Id<br/>Speaker Detail"]
        PubSponsors["/conference/sponsors<br/>Sponsors, grouped by tier"]
        PubActivities["/conference/activities<br/>Activity List, filtered by event"]
        PubAiAssistant["/conference/ai-assistant<br/>AI Assistant, connect an AI client to the schedule"]
    end

    subgraph Engagement["Engagement / Feedback"]
        EventFeedback["/feedback/event/:EventId<br/>Event Feedback"]
        SessionFeedback["/feedback/session/:SessionId<br/>Session Feedback"]
    end

    Home["/  Home Page"]

    Home -->|nav menu| PubEvents
    Home -->|nav menu| PubSessions
    Home -->|nav menu| PubSpeakers
    Home -->|nav menu| PubSponsors
    Home -->|nav menu| PubActivities
    Home -->|nav menu| PubAiAssistant
    Home -->|nav menu, My Account| MyProfile
    Home -->|nav menu, My Account| Dashboard
    Home -->|nav menu, My Account| SpeakerQr

    Dashboard -->|session title| PubSessionDetail
    Dashboard -->|Prepare polls| SessionLive
    SessionLive -->|Present| Presenter

    Login -->|on success, to returnUrl or Home| Home
    Home -->|Logout, nav menu or app bar| Login

    PubEvents -->|redirect| PubEventDetail
    PubEventDetail -->|view schedule| PubSessions
    PubEventDetail -->|submit feedback| EventFeedback

    PubSessions -->|row click| PubSessionDetail
    PubSessionDetail -->|back to sessions| PubSessions
    PubSessionDetail -->|speaker link| PubSpeakerDetail
    PubSessionDetail -->|submit feedback| SessionFeedback

    PubSpeakers -->|card click| PubSpeakerDetail
    PubSpeakerDetail -->|back| PubSpeakers

    EventFeedback -->|submit or cancel| PubEventDetail
    SessionFeedback -->|submit or cancel| PubSessionDetail
```

---

## 4. Organizer

Authenticated users with the `Organizer` role. Inherits all attendee and public pages. Adds CRUD management for every conference entity (events, sessions, speakers, categories, questions, rooms, sponsors, partners, activities), user management, **role administration** (the per-role permission editor), the **support access log** (every read-only view-as grant), the **machine clients** page (credentials that programs sign in with), the **feature flags** page (each Conference and Engagement kill switch with its configured value, stored override and reason; the page asks for the Organizer role and its endpoints for `features:manage`), feedback analytics, the badge **check-in** and attendance pages, the points overview, the **ticket roster** (upload a TicketLeap roster, send ticket-holder invites and open the ticket insights reports), push notifications, and the AI-assisted **Session Selection Dashboard**. Every organizer entry sits in the nav menu's *Administration* section, in six groups: **Conference Day** (Check In, Attendance, Points Overview) and **Program** (Events, Sessions, Speakers, Session Selection) start expanded; **Attendees & Access** (Ticket Roster, Users, Support access, Roles, Machine clients), **Partners** (Sponsors, Partners, Activities), **Setup** (Rooms, Categories, Questions, Feature Flags) and the framework's **Notifications** group (Push Notifications) start collapsed. The conference management pages are gated on their `conference:*:manage` capability rather than the role, which the Organizer holds in full. As a privileged reader the Organizer also gets the full public event grid, unpublished events included, instead of the redirect to the current event. On the web, User Detail also offers a view-as button to a holder of `users:view-as`: it asks for a reason, then reloads the app as that user, read-only, under a banner that ends the view.

```mermaid
flowchart TD
    subgraph Auth["Authentication"]
        Login["/login<br/>Login"]
    end

    subgraph Profile["Identity"]
        MyProfile["/profile<br/>My Profile"]
        Users["/users<br/>User Management"]
        UserDetail["/users/:Id<br/>User Detail"]
        SupportAccess["/users/support-access<br/>Support Access Log"]
        MachineClients["/users/machine-clients<br/>Machine Clients"]
        Roles["/roles<br/>Role Administration"]
        RoleEdit["/roles/:Role<br/>Role Permission Editor"]
    end

    subgraph Notifications["Framework: Push Notifications"]
        PushList["/notifications<br/>Push Notifications"]
        PushSend["/notifications/send<br/>Send Notification"]
    end

    subgraph Public["Public Conference"]
        PubEvents["/conference/events<br/>Public Event List"]
        PubEventDetail["/conference/events/:Id<br/>Public Event Detail"]
        PubSessions["/conference/sessions<br/>Public Session List"]
        PubSessionDetail["/conference/sessions/:Id<br/>Public Session Detail"]
        PubSpeakers["/conference/speakers<br/>Public Speaker List"]
        PubSpeakerDetail["/conference/speakers/:Id<br/>Public Speaker Detail"]
        PubSponsors["/conference/sponsors<br/>Public Sponsors, grouped by tier"]
        PubActivities["/conference/activities<br/>Public Activity List"]
        PubAiAssistant["/conference/ai-assistant<br/>Public AI Assistant"]
    end

    subgraph Engagement["Engagement / Feedback"]
        EventFeedback["/feedback/event/:EventId<br/>Submit Event Feedback"]
        SessionFeedback["/feedback/session/:SessionId<br/>Submit Session Feedback"]
    end

    subgraph EventMgmt["Organizer: Event Management"]
        EventList["/events<br/>Event List"]
        EventCreate["/events/create<br/>Create Event"]
        EventDetail["/events/:Id<br/>Edit Event"]
        AdminEventFB["/events/:EventId/feedback<br/>Event Feedback Analytics"]
    end

    subgraph SessionMgmt["Organizer: Session Management"]
        SessionList["/sessions<br/>Session List"]
        SessionCreate["/sessions/create<br/>Create Session"]
        SessionDetail["/sessions/:Id<br/>Edit Session"]
        AdminSessionFB["/sessions/:SessionId/feedback<br/>Session Feedback Analytics"]
    end

    subgraph SpeakerMgmt["Organizer: Speaker Management"]
        SpeakerList["/speakers<br/>Speaker List"]
        SpeakerCreate["/speakers/create<br/>Create Speaker"]
        SpeakerDetail["/speakers/:Id<br/>Edit Speaker"]
    end

    subgraph RefData["Organizer: Reference Data"]
        CatList["/conferencecategories<br/>Category List"]
        CatCreate["/conferencecategories/create<br/>Create Category"]
        CatDetail["/conferencecategories/:Id<br/>Edit Category"]
        QuestionList["/questions<br/>Question List"]
        QuestionCreate["/questions/create<br/>Create Question"]
        QuestionDetail["/questions/:Id<br/>Edit Question"]
        RoomList["/rooms<br/>Room List"]
        RoomCreate["/rooms/create<br/>Create Room"]
        RoomDetail["/rooms/:Id<br/>Edit Room"]
        FeatureFlags["/feature-flags<br/>Feature Flags"]
    end

    subgraph SponsorMgmt["Organizer: Sponsor Management"]
        SponsorList["/sponsors<br/>Sponsor List"]
        SponsorCreate["/sponsors/create<br/>Create Sponsor"]
        SponsorDetail["/sponsors/:Id<br/>Edit Sponsor"]
    end

    subgraph PartnerMgmt["Organizer: Partner Management"]
        PartnerList["/partners<br/>Partner List"]
        PartnerCreate["/partners/create<br/>Create Partner"]
        PartnerDetail["/partners/:Id<br/>Edit Partner"]
    end

    subgraph ActivityMgmt["Organizer: Activity Management"]
        ActivityList["/activities<br/>Activity List"]
        ActivityCreate["/activities/create<br/>Create Activity"]
        ActivityDetail["/activities/:Id<br/>Edit Activity"]
    end

    subgraph CheckIn["Organizer: Check-In and Rewards"]
        MyBadge["/my-badge<br/>My Badge, QR credential, linked ticket"]
        Scan["/check-in<br/>Scan Badges<br/>camera on MAUI, search on web"]
        Attendance["/organizer/attendance<br/>Attendance Overview"]
        PointsOverview["/organizer/points<br/>Points Overview"]
        TicketRoster["/organizer/tickets<br/>Ticket Roster<br/>upload, dry run, send invites,<br/>link existing accounts"]
        TicketInsights["/organizer/tickets/insights<br/>Ticket Insights<br/>roster and engagement reports"]
    end

    subgraph Decision["Organizer: Session Selection"]
        SessionSelection["/sessions/selection-dashboard<br/>Session Selection Dashboard<br/>status mix, AI scoring"]
    end

    Home["/  Home Page"]

    %% Top-level navigation
    Home -->|nav menu| PubEvents
    Home -->|nav menu| PubSessions
    Home -->|nav menu| PubSpeakers
    Home -->|nav menu| PubSponsors
    Home -->|nav menu| PubActivities
    Home -->|nav menu| PubAiAssistant
    Home -->|nav menu, My Account| MyProfile
    Home -->|Administration, Attendees and Access| Users
    Users -->|email link, or view details on a phone| UserDetail
    UserDetail -->|view as this user, web only| Home
    Home -->|Administration, Attendees and Access| SupportAccess
    Home -->|Administration, Attendees and Access| MachineClients
    Home -->|Administration, Attendees and Access| Roles
    Roles -->|edit role| RoleEdit
    RoleEdit -->|back| Roles
    Home -->|Administration, Notifications| PushList
    PushList -->|Send New Notification| PushSend
    PushSend -->|back, or sent| PushList
    Home -->|nav menu, My Account| MyBadge
    Home -->|Administration, Program| EventList
    Home -->|Administration, Program| SessionList
    Home -->|Administration, Program| SpeakerList
    Home -->|Administration, Setup| CatList
    Home -->|Administration, Setup| QuestionList
    Home -->|Administration, Setup| RoomList
    Home -->|Administration, Setup| FeatureFlags
    Home -->|Administration, Partners| SponsorList
    Home -->|Administration, Partners| PartnerList
    Home -->|Administration, Partners| ActivityList
    Home -->|Administration, Conference Day| Scan
    Home -->|Administration, Conference Day| Attendance
    Home -->|Administration, Conference Day| PointsOverview
    Home -->|Administration, Attendees and Access| TicketRoster
    TicketRoster -->|View insights| TicketInsights
    TicketInsights -->|breadcrumb| TicketRoster
    Home -->|Administration, Program| SessionSelection

    Login -->|on success, to returnUrl or Home| Home
    Home -->|Logout, nav menu or app bar| Login

    %% Public flows
    PubEvents -->|row click| PubEventDetail
    PubEventDetail -->|back, privileged readers only| PubEvents
    PubEventDetail -->|view schedule| PubSessions
    PubEventDetail -->|view activities| PubActivities
    PubEventDetail -->|submit feedback| EventFeedback
    PubSessions -->|row click| PubSessionDetail
    PubSessionDetail -->|back to sessions| PubSessions
    PubSessionDetail -->|speaker link| PubSpeakerDetail
    PubSessionDetail -->|submit feedback| SessionFeedback
    PubSpeakers -->|card click| PubSpeakerDetail
    PubSpeakerDetail -->|back| PubSpeakers
    EventFeedback -->|submit or cancel| PubEventDetail
    SessionFeedback -->|submit or cancel| PubSessionDetail

    %% Event CRUD
    EventList -->|create| EventCreate
    EventList -->|row click| EventDetail
    EventCreate -->|on success| EventDetail
    EventCreate -->|back| EventList
    EventDetail -->|back| EventList
    EventDetail -->|view feedback| AdminEventFB
    AdminEventFB -->|back to event| EventDetail

    %% Session CRUD
    SessionList -->|create| SessionCreate
    SessionList -->|row click| SessionDetail
    SessionCreate -->|on success| SessionDetail
    SessionCreate -->|back| SessionList
    SessionDetail -->|back| SessionList
    SessionDetail -->|view feedback| AdminSessionFB
    AdminSessionFB -->|back to session| SessionDetail

    %% Speaker CRUD
    SpeakerList -->|create| SpeakerCreate
    SpeakerList -->|row click| SpeakerDetail
    SpeakerCreate -->|on success| SpeakerDetail
    SpeakerCreate -->|back| SpeakerList
    SpeakerDetail -->|back| SpeakerList

    %% Cross-entity navigation
    SessionList -->|speaker link| SpeakerDetail
    SessionDetail -->|click speaker| SpeakerDetail
    SpeakerDetail -->|click session| SessionDetail
    SessionSelection -->|click speaker| SpeakerDetail
    SessionSelection -->|click session| SessionDetail

    %% Category CRUD
    CatList -->|create| CatCreate
    CatList -->|row click| CatDetail
    CatCreate -->|on success| CatDetail
    CatCreate -->|back| CatList
    CatDetail -->|back| CatList

    %% Question CRUD
    QuestionList -->|create| QuestionCreate
    QuestionList -->|row click| QuestionDetail
    QuestionCreate -->|on success| QuestionDetail
    QuestionCreate -->|back| QuestionList
    QuestionDetail -->|back| QuestionList

    %% Room CRUD
    RoomList -->|create| RoomCreate
    RoomList -->|row click| RoomDetail
    RoomCreate -->|on success| RoomDetail
    RoomCreate -->|back| RoomList
    RoomDetail -->|back| RoomList

    %% Sponsor CRUD
    SponsorList -->|create| SponsorCreate
    SponsorList -->|row click| SponsorDetail
    SponsorCreate -->|on success| SponsorDetail
    SponsorCreate -->|back| SponsorList
    SponsorDetail -->|back| SponsorList

    %% Partner CRUD
    PartnerList -->|create| PartnerCreate
    PartnerList -->|row click| PartnerDetail
    PartnerCreate -->|on success| PartnerDetail
    PartnerCreate -->|back| PartnerList
    PartnerDetail -->|back| PartnerList

    %% Activity CRUD
    ActivityList -->|create| ActivityCreate
    ActivityList -->|row click| ActivityDetail
    ActivityCreate -->|on success| ActivityDetail
    ActivityCreate -->|back| ActivityList
    ActivityDetail -->|back| ActivityList
```

---

## 5. Functionality Flows (Attendee & Speaker)

The diagrams in sections 1-4 map *which pages* each actor can reach. The diagrams below map *how attendees and speakers accomplish each functionality*, including inline actions (bookmarking, schedule filtering, dashboard editing) that are not separate pages. Pages appear as `route` nodes; edge labels are user actions. Flows in 5.3-5.6 and 5.8 require authentication; 5.7 exists in the MAUI app only and needs no sign-in; 5.9 covers one public route and three that need `conference:activities:manage` (Organizer and ContentEditor by default); 5.10 is Organizer-only.

### 5.1 Account & Identity

```mermaid
flowchart TD
    Visitor(["Visitor"]) -->|Register| Register["/register<br/>Register"]
    Visitor -->|Login| Login["/login<br/>Login"]
    Register -->|submit, back to returnUrl or Home| Home["/<br/>Home, signed in"]
    Login -->|Create Account| Register
    Register -->|email already registered, address prefilled| Login
    Login -->|submit, back to returnUrl or Home| Home
    Login -->|Google, GitHub or Apple| OAuth["/auth/oauth-complete<br/>Social sign-in completion"]
    OAuth -->|signed in, a verified email links a matching speaker| Home
    OAuth -->|sign-in failed| Login
    Login -->|Forgot your password?| ForgotPassword["/forgot-password<br/>Request Reset Link"]
    Login -->|existing-account notice, Reset password, address prefilled| ForgotPassword
    Login -->|Email me a sign-in link, always accepted| LinkSent["Sign-in link sent notice"]
    LinkSent -.->|link in the email| SignInLink["/auth/sign-in-link<br/>Sign-in link landing"]
    Invite(["Ticket-holder invite email"]) -.->|one-tap link, creates the account if needed| SignInLink
    SignInLink -->|Continue, signed in| MySchedule["My Schedule<br/>sign-in link landing route"]
    ForgotPassword -->|submit, always accepted| Sent["Check your email notice"]
    Sent -.->|reset link or pasted token| ResetPassword["/reset-password<br/>Set New Password"]
    ResetPassword -->|submit| Login
    Home -->|My Profile| Profile["/profile<br/>Profile photo, Change Password, Devices and sign-in history, Legal and your data, Delete Account"]
    Profile -->|Change Password| Profile
    Profile -->|Manage devices| Devices["/profile/sessions<br/>Signed-in devices, revoke one at a time"]
    Profile -->|Delete Account, confirmed| Home
    Profile -.->|direct route| Claims["/profile/claims<br/>My Claims, incl. speaker_id"]
    Claims -->|Back to Profile| Profile
    Home -->|Logout| Login
    Register -.->|confirmation email| ConfirmEmail["/confirm-email<br/>Email confirmation"]
    ConfirmEmail -->|go to sign in| Login
```

### 5.2 Discover the Schedule (also available anonymously)

```mermaid
flowchart LR
    Home["/<br/>Home"] -->|Event Info| Events["/conference/events<br/>Event List"]
    Home -->|Schedule| Sessions["/conference/sessions<br/>Session List"]
    Home -->|Speakers| Speakers["/conference/speakers<br/>Speaker List"]
    Events -->|redirect to the current or next event, privileged readers get a grid| EventDetail["/conference/events/:Id<br/>Event Detail: dates, venue, map, WiFi, tickets"]
    EventDetail -->|View Schedule| Sessions
    EventDetail -->|View Activities| Activities["/conference/activities<br/>Activity List"]
    Sessions -->|search title, filter by room - list auto-scoped to the current or next event, privileged readers pick the event| Sessions
    Sessions -->|speaker link| SpeakerDetail
    Sessions -->|row click| SessionDetail["/conference/sessions/:Id<br/>Session Detail: time, room, accessibility, resources, speaker materials"]
    Speakers -->|card click| SpeakerDetail["/conference/speakers/:Id<br/>Speaker Detail: bio, social links, sessions"]
    SessionDetail -->|speaker link| SpeakerDetail
    SpeakerDetail -->|session link| SessionDetail
```

### 5.3 Personal Schedule / Bookmarking

```mermaid
flowchart TD
    Sessions["/conference/sessions<br/>Session List"] -->|star icon on row| Toggle(["Toggle bookmark - eligible, non-service sessions only"])
    SessionDetail["/conference/sessions/:Id<br/>Session Detail"] -->|Add to or Remove from Schedule| Toggle
    Toggle -->|added| Saved["Bookmark saved"]
    Toggle -->|removed| Removed["Bookmark removed"]
    Sessions -->|switch All Sessions to My Schedule| MySchedule["Session List filtered to my starred sessions"]
    Menu["My Account menu"] -->|My Schedule| MySchedule
    MySchedule -->|star icon| Toggle
```

### 5.4 Submit & Manage Feedback

```mermaid
flowchart TD
    EventDetail["/conference/events/:Id<br/>Event Detail"] -->|Submit Feedback| EventFB["/feedback/event/:EventId<br/>Event Feedback Form"]
    SessionDetail["/conference/sessions/:Id<br/>Session Detail"] -->|Submit Feedback| SessionFB["/feedback/session/:SessionId<br/>Session Feedback Form"]
    SessionFB -->|not eligible, e.g. time window or service session| Blocked["Info notice shown, no form"]
    Blocked -->|Back to Session| SessionDetail
    EventFB --> Answer["Answer questions: Rating 1-5, Text, Email. Existing answers pre-filled"]
    SessionFB --> Answer
    Answer -->|Submit, upsert| Done["Saved, back to detail"]
    Answer -->|Submit without a linked ticket or a confirmed email| Refused["Refused, nothing saved"]
    Answer -->|Clear answer| Deleted["Answer removed"]
    Answer -->|Cancel| Back["Return to detail, guards unsaved"]
```

### 5.5 Speaker Dashboard (requires `speaker_id` claim)

```mermaid
flowchart TD
    Home["/<br/>Home"] -->|Speaker Dashboard| Dash["/speaker/dashboard<br/>Speaker Dashboard"]
    Dash -->|account not linked| NotLinked["Info: contact organizer to link account"]
    Dash --> Profile["Profile card: photo, tagline, bio"]
    Profile -->|Edit| EditProfile["Edit bio, tagline, social links"]
    EditProfile -->|Save| Profile
    EditProfile -->|Cancel| Profile
    EditProfile -.->|warning| Overwrite["Edits may be overwritten on next Sessionize refresh"]
    Dash --> MySessions["My Sessions list"]
    MySessions -->|bookmark-count badge| Counts["See attendee bookmark counts"]
    MySessions -->|session materials| Materials["Upload files or add links for the session page"]
    MySessions -->|expand review icon| Feedback["View ratings avg and count, plus text comments"]
    MySessions -->|session title| SessionDetail["/conference/sessions/:Id<br/>Session Detail"]
    MySessions -->|Prepare polls| Live["/conference/sessions/:Id/live<br/>Live Session, moderation panel"]
    Home -->|nav menu, My Account| Qr["/speaker/qr<br/>My Speaker QR, opens my public page"]
    Qr -->|claim missing on a typed or bookmarked URL| QrNotLinked["Info: account is not linked to a Speaker"]
```

### 5.6 Conference-Day Live Layer (ADR-039)

The live layer is the conference-day surface: it appears for any authenticated user. On the live
session page the moderation panel and the Present button render for a holder of
`engagement:live:manage` (the Organizer by default) or for any account linked to a Speaker
(`speaker_id` claim); on Happening Now the Manage tab renders for a holder of that permission only.
The client renders optimistically and the server is the real authority on who may moderate a given
session (BR-236). When live polls are switched off, the Live Polls and Manage tabs are absent, and a
declined or cancelled session's live page says that polls and questions are not available.

```mermaid
flowchart TD
    Home["/<br/>Home"] -->|nav menu, My Account, Happening Now| HN["/happening-now<br/>Happening Now"]
    Home -->|hero button, while the event is live| HN

    HN --> NowNext["Tab: Now and Next, live and upcoming sessions"]
    HN --> Polls["Tab: Live Polls, open event-wide polls with live tallies"]
    HN -.->|engagement live manage permission only| Manage["Tab: Manage, author, open and close polls"]
    HN -->|View announcements| Inbox["/notifications/inbox<br/>Notification Inbox"]

    NowNext -->|Live| Live["/conference/sessions/:Id/live<br/>Live Session"]
    SessionDetail2["/conference/sessions/:Id<br/>Session Detail"] -->|Live, inside the live window| Live
    Live -->|breadcrumb| HN

    Live --> LivePolls["Poll panel: vote, change vote while open"]
    Live --> LiveQA["Q and A panel: submit a question, upvote approved ones"]
    Live -.->|linked speaker or live manage permission| Moderate["Moderation panel: approve, dismiss, mark answered"]

    Dash2["/speaker/dashboard<br/>Speaker Dashboard"] -->|Prepare polls| Live
    Live -.->|Present, linked speaker or live manage permission| Present["/conference/sessions/:Id/present<br/>Presenter View"]
    Present --> PresentPolls["Presenter layout: open poll results and the approved question queue"]
```

### 5.7 Device Settings (MAUI head only)

`/settings/device` ships **only in the MAUI head** (a host-owned page routed via `DeviceUIModule`),
so it can assume native capabilities exist. It is not reachable from the web heads. It needs no sign-in.
The app has two more entry points of its own: home-screen quick actions open Happening Now, My Schedule
and the notification inbox, and links to `/conference/`, `/engage/`, `/happening-now`, `/feedback/`,
`/auth/oauth-complete` and `/auth/sign-in-link` open the installed app.

```mermaid
flowchart TD
    MauiHome["/<br/>Home, MAUI head"] -->|nav menu| Device["/settings/device<br/>Device Settings"]
    Device --> Reminders["Session reminders: local notifications for bookmarked sessions, 5 to 60 minutes ahead"]
    Device --> Biometrics["App lock toggle: biometrics or the screen lock"]
    Device --> Diagnostics["Diagnostics: the in-app log"]
```

### 5.8 Scanned QR Landings (deep link only)

These two pages have no nav item: an attendee arrives by pointing a phone at a printed code. The pages
ask for a signed-in user, and recording asks for more: the server accepts only a verified participant (a
linked ticket or a confirmed email), and the page says so to anyone else. Opening the link records
nothing until the attendee taps the confirm button. Both are safe to rescan. The room link carries a
`code` query value, and an out-of-date code is refused.

```mermaid
flowchart TD
    Booth["Printed QR code on a sponsor booth sign"] -->|scan| SponsorVisit["/engage/sponsors/:SponsorId<br/>Sponsor Visit"]
    Door["Printed QR code on a session-room door"] -->|scan| RoomCheckIn["/engage/rooms/:RoomId<br/>Room Check-In"]

    SponsorVisit -.->|not signed in| Login["/login<br/>Login, then back to the scanned route"]
    RoomCheckIn -.->|not signed in| Login

    SponsorVisit -->|confirm, first scan| VisitRecorded["Visit recorded, points hint shown"]
    SponsorVisit -->|confirm, rescan| VisitRepeat["Info: already visited, with the earlier timestamp"]
    VisitRecorded -->|all sponsors| PubSponsors["/conference/sponsors<br/>Sponsors"]
    VisitRepeat -->|all sponsors| PubSponsors
    SponsorVisit -->|confirm, no linked ticket or confirmed email| NotVerified["Not recorded: link your ticket or confirm your email"]

    RoomCheckIn -->|confirm, first scan| CheckedIn["Check-in recorded for the session in that room"]
    RoomCheckIn -->|confirm, no linked ticket or confirmed email| NotVerified
    RoomCheckIn -->|confirm, rescan, or organizer already scanned at the door| CheckInRepeat["Info: already checked in, one check-in per session"]
```

### 5.9 Activities

`/conference/activities` is the public, unauthenticated companion to the activity CRUD
pages. It lists the activities of the current or next published event and is the only activity route marked
`[AllowAnonymous]`; the three management routes need the `conference:activities:manage`
permission, which the Organizer and ContentEditor roles hold by default.

```mermaid
flowchart TD
    Home["/<br/>Home"] -->|nav menu, Activities| PubActivities["/conference/activities<br/>Activity List"]
    EventDetail["/conference/events/:Id<br/>Event Detail"] -->|View Activities| PubActivities
    PubActivities --> EventChip["Chip: showing the current or next event"]
    PubActivities --> Cards["Activity cards: time range, venue, directions, venue website link"]
    OrgHome["/<br/>Home, Organizer or ContentEditor"] -->|Administration, Partners| Manage["/activities<br/>Activity List, management"]
    Manage -->|create| Create["/activities/create<br/>Create Activity"]
    Manage -->|row click| Edit["/activities/:Id<br/>Edit Activity"]
    Create -->|on success| Edit
    Edit -->|back| Manage
```

### 5.10 Role Administration (Organizer)

`/roles` lists the three known roles (`Organizer`, `ContentEditor`, `Attendee`, the `KnownRoles` list in the
Identity service configuration) and `/roles/{Role}` is the permission editor for one of them: every capability
the modules register is shown as a checkbox, grants compiled into the role by code render ticked and disabled,
and only the editable grants can be toggled. Both pages carry `[Authorize(Roles = "Organizer")]`, and the
"Roles" nav item is gated on the same `Organizer` role, so the menu never offers a link the page would refuse
(`NavItemGuardContractTests` holds the item and the page guard in step); the `roles:manage` capability
authorizes the writes, not the page. Writes go through the Identity service's `Admin/Roles` endpoints (gateway route
`identity-admin-roles`); the `RoleAdministrationTests` E2E workflow pins the list, the editor and the
disabled compiled grants.

```mermaid
flowchart TD
    Home["/<br/>Home, Organizer"] -->|Administration, Attendees and Access| Roles["/roles<br/>Role Administration"]
    Roles -->|edit role| RoleEdit["/roles/:Role<br/>Role Permission Editor"]
    RoleEdit -->|save| RoleEdit
    RoleEdit -->|back| Roles
```

---

## 6. ContentEditor

Authenticated users with the `ContentEditor` role. Inherits all attendee and public pages. Adds the list, create and detail pages of six entities: sessions, speakers, categories, sponsors, partners and activities. Each page checks its own `conference:*:manage` permission, and the role holds those six plus `conference:session-assets:manage` for session materials. The *Administration* section of the menu shows it three groups: **Program** (Sessions, Speakers), **Partners** (Sponsors, Partners, Activities) and **Setup** (Categories). Events, rooms, questions, Session Selection, feedback analytics, users, roles, feature flags, tickets, check-in and push notifications stay closed: those pages answer with the Forbidden page. On Session Detail the "View Feedback" button does not render, because that page needs the Organizer role, and on Speaker Detail the linked account is read-only. As a privileged reader the ContentEditor gets the full public event grid, unpublished events included.

```mermaid
flowchart TD
    Home["/  Home Page"]

    subgraph CeProgram["Administration: Program"]
        CeSessions["/sessions<br/>Session List"]
        CeSessionCreate["/sessions/create<br/>Create Session"]
        CeSessionDetail["/sessions/:Id<br/>Edit Session"]
        CeSpeakers["/speakers<br/>Speaker List"]
        CeSpeakerCreate["/speakers/create<br/>Create Speaker"]
        CeSpeakerDetail["/speakers/:Id<br/>Edit Speaker"]
    end

    subgraph CePartners["Administration: Partners"]
        CeSponsors["/sponsors<br/>Sponsor List, Create, Edit"]
        CePartnerList["/partners<br/>Partner List, Create, Edit"]
        CeActivities["/activities<br/>Activity List, Create, Edit"]
    end

    subgraph CeSetup["Administration: Setup"]
        CeCategories["/conferencecategories<br/>Category List, Create, Edit"]
    end

    PubEvents["/conference/events<br/>Public Event List, all events"]
    PubEventDetail["/conference/events/:Id<br/>Public Event Detail"]

    Home -->|Administration, Program| CeSessions
    Home -->|Administration, Program| CeSpeakers
    Home -->|Administration, Partners| CeSponsors
    Home -->|Administration, Partners| CePartnerList
    Home -->|Administration, Partners| CeActivities
    Home -->|Administration, Setup| CeCategories
    Home -->|nav menu, Event Info| PubEvents
    PubEvents -->|row click| PubEventDetail
    PubEventDetail -->|back| PubEvents

    CeSessions -->|create| CeSessionCreate
    CeSessions -->|row click| CeSessionDetail
    CeSessionCreate -->|on success| CeSessionDetail
    CeSessionDetail -->|back| CeSessions
    CeSpeakers -->|create| CeSpeakerCreate
    CeSpeakers -->|row click| CeSpeakerDetail
    CeSpeakerCreate -->|on success| CeSpeakerDetail
    CeSpeakerDetail -->|back| CeSpeakers

    CeSessions -->|speaker link| CeSpeakerDetail
    CeSessionDetail -->|click speaker| CeSpeakerDetail
    CeSpeakerDetail -->|click session| CeSessionDetail
```

---

## Route Contract

This table lists every routable page ADC itself ships, one row per route, with the access it requires. A CI architecture test in MMCA.ADC compares it with the `@page` routes and their authorization attributes, so a route or guard change lands together with its row here. Framework-owned routes are listed in the Framework-Owned Routes section instead. Every parameterized route is typed (`:int` for the integer-keyed aggregates, `:guid` for speakers, whose identifier is a `Guid`), so a malformed id answers with the not-found page before the page loads; `/roles/{Role}` stays untyped because its parameter is a role name, not an id.

| Route | Page | Access |
|---|---|---|
| `/activities` | ActivityList | Permission: conference:activities:manage |
| `/activities/create` | ActivityCreate | Permission: conference:activities:manage |
| `/activities/{Id:int}` | ActivityDetail | Permission: conference:activities:manage |
| `/check-in` | - | Organizer |
| `/conference/activities` | - | Anonymous |
| `/conference/ai-assistant` | PublicAiAssistant | Anonymous |
| `/conference/events` | - | Anonymous |
| `/conference/events/{Id:int}` | - | Anonymous |
| `/conference/sessions` | PublicSessionList | Anonymous |
| `/conference/sessions/{Id:int}` | - | Anonymous |
| `/conference/sessions/{Id:int}/live` | - | Authenticated |
| `/conference/sessions/{Id:int}/present` | - | Authenticated |
| `/conference/speakers` | - | Anonymous |
| `/conference/speakers/{Id:guid}` | - | Anonymous |
| `/conference/sponsors` | - | Anonymous |
| `/conferencecategories` | - | Permission: conference:categories:manage |
| `/conferencecategories/create` | - | Permission: conference:categories:manage |
| `/conferencecategories/{Id:int}` | - | Permission: conference:categories:manage |
| `/engage/rooms/{RoomId:int}` | - | Authenticated |
| `/engage/sponsors/{SponsorId:int}` | - | Authenticated |
| `/events` | EventList | Permission: conference:events:manage |
| `/events/create` | - | Permission: conference:events:manage |
| `/events/{EventId:int}/feedback` | - | Organizer |
| `/events/{Id:int}` | - | Permission: conference:events:manage |
| `/feature-flags` | FeatureFlagList | Organizer |
| `/feedback/event/{EventId:int}` | - | Authenticated |
| `/feedback/session/{SessionId:int}` | - | Authenticated |
| `/happening-now` | - | Authenticated |
| `/my-badge` | - | Authenticated |
| `/organizer/attendance` | - | Organizer |
| `/organizer/points` | - | Organizer |
| `/organizer/tickets` | TicketRoster | Organizer |
| `/organizer/tickets/insights` | TicketInsights | Organizer |
| `/partners` | PartnerList | Permission: conference:partners:manage |
| `/partners/create` | PartnerCreate | Permission: conference:partners:manage |
| `/partners/{Id:int}` | PartnerDetail | Permission: conference:partners:manage |
| `/points` | - | Authenticated |
| `/profile` | - | Authenticated |
| `/profile/claims` | - | Authenticated |
| `/questions` | - | Permission: conference:questions:manage |
| `/questions/create` | - | Permission: conference:questions:manage |
| `/questions/{Id:int}` | - | Permission: conference:questions:manage |
| `/roles` | RoleList | Organizer |
| `/roles/{Role}` | RoleEdit | Organizer |
| `/rooms` | - | Permission: conference:rooms:manage |
| `/rooms/create` | - | Permission: conference:rooms:manage |
| `/rooms/{Id:int}` | - | Permission: conference:rooms:manage |
| `/sessions` | - | Permission: conference:sessions:manage |
| `/sessions/create` | - | Permission: conference:sessions:manage |
| `/sessions/selection-dashboard` | - | Permission: conference:session-selection:manage |
| `/sessions/{Id:int}` | - | Permission: conference:sessions:manage |
| `/sessions/{SessionId:int}/feedback` | - | Organizer |
| `/settings/device` | DeviceSettings | Anonymous |
| `/speaker/dashboard` | - | Authenticated |
| `/speaker/qr` | - | Authenticated |
| `/speakers` | - | Permission: conference:speakers:manage |
| `/speakers/create` | - | Permission: conference:speakers:manage |
| `/speakers/{Id:guid}` | SpeakerDetail | Permission: conference:speakers:manage |
| `/sponsors` | - | Permission: conference:sponsors:manage |
| `/sponsors/create` | - | Permission: conference:sponsors:manage |
| `/sponsors/{Id:int}` | - | Permission: conference:sponsors:manage |
| `/users` | UserList | Organizer |
| `/users/machine-clients` | MachineClients | Organizer |
| `/users/support-access` | SupportAccess | Organizer |
| `/users/{Id:int}` | UserDetail | Organizer |

## Navigation Patterns

### Authentication Redirects
- Unauthenticated users accessing protected pages are redirected to `/login?returnUrl=...` via the `RedirectToLogin` component (plain `/login` when the target is Home).
- Successful login returns to that `returnUrl` (sanitized to a local path) or to Home (`/`) when there is none, with a full page reload; a social sign-in completes on `/auth/oauth-complete` and returns the same way. Successful registration returns the same way: `/register` carries the `returnUrl` it was opened with, and falls back to Home.
- Logout (from NavMenu or the MainLayout app bar) redirects to `/login` with a full page reload; the Profile page has no logout of its own, and its Delete Account action signs the user out and returns to Home.
- A signed-in user whose accepted Terms of Use version is behind sees the `TermsAcceptanceGate` (contributed by the Identity UI module as a layout component); declining signs out to `/login`.
- The "Forgot your password?" link on `/login` opens `/forgot-password`. The emailed reset link opens `/reset-password` with the email and token in the URL **fragment** (`#`), which the browser never sends to a server, so the single-use token stays out of ingress access logs, request telemetry and the `Referer` header; the page reads them from `location.hash` and scrubs it, and both fields stay editable so a recipient can paste the token by hand instead, and a successful reset returns to `/login`.
- When registration is refused because the address already has an account, `/register` opens `/login` with the address prefilled. The address travels in navigation history state, never the URL. `/login` then shows a notice ("You already have an account with {email}. Sign in, or reset your password.") with a Reset password button that opens `/forgot-password` with the address prefilled the same way.
- "Email me a sign-in link" on `/login` sends a one-time link to the typed address and always reports it as sent. The emailed link, and the ticket-holder invite an organizer sends from `/organizer/tickets`, open `/auth/sign-in-link` with the address and token in the URL **fragment**. The page redeems only on a tap of Continue (a new account first sees a Terms and Privacy line), stores the token pair and lands on My Schedule. On Android and iOS the same `/auth/sign-in-link` path is an app link, so the link opens the installed app.
- "Sign out everywhere" on `/profile/sessions` revokes every sign-in and lands on `/login`.

### Authorization Model
- **Roles:** three roles, `Organizer`, `ContentEditor` and `Attendee` (the default for new registrations). `Organizer` holds every capability and is the only role that opens the pages guarded by role; `ContentEditor` holds the catalog-curation subset of the Organizer's capabilities, which opens the management pages for sessions, speakers, categories, sponsors, partners and activities (section 6), and, like the Organizer, is a privileged reader on the public pages: `/conference/events` shows it the full grid (unpublished events included) instead of redirecting, and the public session and speaker lists offer it an event picker when there is more than one event; there is no separate "Admin" role. The role-to-capability map is editable at `/roles/{Role}`.
- **Speaker:** not a role, but an attendee whose account is linked to a Speaker, surfaced as the `speaker_id` JWT claim (linked automatically when a new account's **verified** email matches the speaker's recorded email, as with a social sign-in or a ticket invite, or linked manually by an organizer; a password registration under a speaker's address links nothing).
- **In-page rights, not route rights:** the live layer gates *panels*, not routes. `/conference/sessions/{Id}/live` is one page for everyone authenticated; the moderation panel and the Present button render when the caller holds `engagement:live:manage` (the Organizer by default) or the `speaker_id` claim (any linked speaker, not only this session's presenter), and the server re-checks the per-session right on every moderation call (BR-236), so the client-side gate is convenience, not security. On `/happening-now` the Manage tab renders for a holder of `engagement:live:manage` only.
- **Menu-driven visibility:** the left nav is built from each module's `IUIModule.NavItems`. Items declare a required role (`Organizer`), claim (`speaker_id`) or permission (the conference management entries declare their `conference:*:manage` capability and the framework's "Push Notifications" item declares `notifications:manage`, each read from the `permission` claim the Identity host mints); the menu hides what the current user can't use. Every item is no looser than the guard of the page it opens (`NavItemGuardContractTests`): the conference management pages carry `[HasPagePermission(ConferencePermissions.X)]` and their entries the same `RequiredPermission`, so a ContentEditor sees exactly Sessions, Speakers, Sponsors, Partners, Activities and Categories, while the check-in, points, roster, user and role entries stay gated on the `Organizer` role their pages require. Feature Flags, Support access and Machine clients ask for that role and for the permission their endpoints check (`features:manage`, `users:manage`, `clients:manage`). The public entries (Home, Schedule, Speakers, Activities, Sponsors, Event Info, AI Assistant) render for everyone; "Happening Now", "My Schedule", "My Points", "My Badge", the speaker's "Speaker Dashboard" and "Speaker QR", "My Profile" and the framework's "Notification Inbox" sit in the *User* section, rendered under the "My Account" label for signed-in users only, ordered by `NavItem.Order`. The Administration groups, their icons, which start expanded (Conference Day and Program) and their order are described once in `ConferenceUIModule.NavGroups`, which also places the framework's Notifications group last. Sessions, Speakers, Sponsors and Activities each appear twice under two different items: a public one (`/conference/...`, no requirement) and a management one with its own icon under an Administration group. The speaker QR item declares `RequiredClaim: "speaker_id"`, so it is hidden from an attendee whose account is not linked to a Speaker; the page itself carries only `[Authorize]` and answers a typed or bookmarked URL with an explanatory alert rather than an empty card.
- **Page guards (`@attribute [Authorize…]`):**
  - *Organizer role required* (`[Authorize(Roles = RoleNames.Organizer)]` or `"Organizer"`): `/events/{EventId}/feedback`, `/sessions/{SessionId}/feedback`, `/feature-flags`, `/check-in`, `/organizer/attendance`, `/organizer/points`, `/organizer/tickets`, `/organizer/tickets/insights`, `/users`, `/users/{Id}`, `/users/support-access`, `/users/machine-clients`, `/roles` and `/roles/{Role}`. The API behind each page except the two feedback ones checks a permission as well (defense in depth), so the role opens the page and the permission authorizes the call: `features:manage`, `engagement:checkin:manage`, `engagement:points:view-overview`, `engagement:tickets:manage`, `identity:users:read` for the user list, `users:manage` for the `Admin/ViewAsGrants` read, `clients:manage` for `Admin/MachineClients` and `roles:manage` for the `Admin/Roles` endpoints. The feedback pages read answers that the API returns in full to an Organizer only. `IdentityRouteAuthorizationTests` pins the user and role administration pages and `EngagementRouteAuthorizationTests` the Engagement ones.
  - *Permission required* (`[HasPagePermission(ConferencePermissions.X)]`): the list, create and detail pages of `/events`, `/sessions`, `/speakers`, `/conferencecategories`, `/questions`, `/rooms`, `/sponsors`, `/partners` and `/activities`, plus `/sessions/selection-dashboard`. Each names its own `conference:*:manage` permission (see the Route Contract), and the API checks the same permission on the writes. The Organizer holds them all; the ContentEditor holds six (section 6). `ManagementRouteAuthorizationTests` pins every one of these pages, together with the three Organizer-role pages of the Conference UI.
  - The shared `Routes.razor` renders the Forbidden page for an authenticated caller without the role or permission. The inherited `RegisteredUser_AdminPages_ShouldBeForbidden` E2E fact pins this for the 13 management routes listed in ADC's `AdminPaths`: `/events`, `/sessions`, `/speakers`, `/conferencecategories`, `/questions`, `/rooms`, `/users`, `/sponsors`, `/partners`, `/check-in`, `/organizer/attendance`, `/organizer/points` and `/sessions/selection-dashboard`.
  - *Authentication only:* `/profile`, `/profile/claims`, `/speaker/dashboard`, `/speaker/qr`, `/my-badge`, `/points`, the two scanned engagement landings (`/engage/sponsors/{SponsorId}`, `/engage/rooms/{RoomId}`), both attendee feedback forms, and the conference-day live pages (`/happening-now`, `/conference/sessions/{Id}/live`, `/conference/sessions/{Id}/present`). `/speakers/{Id}` is not in this list: SpeakerDetail is the editor reached from the management grids and carries `[HasPagePermission(ConferencePermissions.SpeakersManage)]` like the other speaker management pages (pinned by name in `ManagementRouteAuthorizationTests`); a linked speaker edits their own bio on `/speaker/dashboard`.
  - *Public (`[AllowAnonymous]`):* all `/conference/*` read pages including `/conference/activities` (the public activity list, showing the current or next published event), except the two live-layer routes above, plus Home, `/login`, `/register`, `/confirm-email`, `/auth/oauth-complete`, `/auth/sign-in-link`, `/forbidden`, `/not-found` and the two password-reset pages (`/forgot-password`, `/reset-password`), which ship in the framework UI package and are reachable only by an unauthenticated visitor's own action (the "Forgot your password?" link on `/login` or the link in the reset email).
  - *MAUI head only:* `/settings/device` is registered by `DeviceUIModule` and exists in no web head.
- **Deep-link-only routes:** `/engage/sponsors/{SponsorId}` and `/engage/rooms/{RoomId}` contribute no nav item and appear in no menu. An attendee reaches them only by scanning a printed QR code (a sponsor booth sign, a session-room door), and both carry a plain `[Authorize]`, so the scan of an unauthenticated visitor lands on `/login` first. Opening either page records nothing: the attendee confirms with a tap, the server then accepts only a verified participant (a linked ticket or a confirmed email), and a room link also needs its current `code` query value. Both are idempotent: a rescan reports the existing visit or check-in as information rather than as an error, and an organizer having already scanned the attendee at the door yields the same one check-in.
- **Feature-gated surfaces:** the badge and check-in pages (`/my-badge`, `/check-in`, `/organizer/attendance`), the points pages (`/points`, `/organizer/points`) and the ticket surfaces (`/organizer/tickets`, `/organizer/tickets/insights` and the "Link my ticket" entry on `/my-badge`) call APIs behind the `Engagement.CheckIn`, `Engagement.Points` and `Engagement.Tickets` flags. The scanned landings need `Engagement.SponsorVisits` or `Engagement.RoomCheckIn` on top of `Engagement.CheckIn`, and polls, session questions and bookmarks sit behind `Engagement.LivePolls`, `Engagement.SessionQA` and `Engagement.SessionBookmarks`. With a flag off the controller returns **404** rather than 403 (ADR-031), and the route itself is not removed. What the page shows differs: `/my-badge` and `/organizer/points` render their empty state, the ticket roster says the feature is off, the ticket panel on `/my-badge` disappears, `/happening-now` drops its poll tabs, and `/points` and `/organizer/attendance` show a load error with Retry.
- **One route, two input surfaces:** `/check-in` renders the camera scan card only where the barcode-scanner capability reports itself supported (the MAUI head on Android and iOS, [ADR-071](../adr/071-barcode-scanning-and-qr-display.md)). The manual attendee-search panel is always rendered, so on the web and Windows heads that search *is* the check-in surface rather than a degraded fallback. The page adapts; it does not branch on platform.

### Framework-Owned Routes
Some routes come from the `MMCA.Common.UI` package rather than from an ADC module; the web head routes that assembly alongside its own (`MMCA.ADC.UI.Web/Program.cs:155-158`). The two password-reset pages are covered above; the others:
- **`/` (home):** the framework page (`MMCA.Common.UI/Pages/Home.razor:1`). No ADC page declares `@page "/"`, so the Route Contract table leaves it out. ADC supplies the page's content through `IHomePageContent` (`MMCA.ADC.UI.Web/Program.cs:79`).
- **`/login` and `/register`:** anonymous framework pages (`MMCA.Common.UI/Pages/Auth/Login.razor:1`, `[AllowAnonymous]` at `:25`; `Register.razor:1`, `:21`).
- **`/profile/sessions` (active refresh sessions):** the framework page (`MMCA.Common.UI/Pages/Auth/Sessions.razor:1`) gets its "Signed-in devices" nav link from the account block of the framework `NavMenu` (`MMCA.Common.UI/Layout/NavMenu.razor:89-92`), which renders below 1024px only; the link shows only to the role named in `Layout:SessionsNavRequiredRole` (read at `NavMenu.razor.cs:118-119`). ADC sets that to `Organizer` in the web host and the MAUI head (`MMCA.ADC.UI.Web/appsettings.json:36`, `MMCA.ADC.UI/appsettings.json:17`), and the WebAssembly client receives it from the web host through `/client-config`, so Attendees, Speakers and ContentEditors see no such link. The setting gates the menu entry only: the page stays reachable for any signed-in account (`NavMenu.razor:84-88`), and every account reaches it from the "Manage devices" button on the Profile page's "Devices and sign-in history" card (`Profile.razor:97-101`). That split is deliberate. The page lists the caller's own sign-ins and revokes them one device at a time, so it is account self-service that every signed-in account keeps; the menu link is kept to Organizers only to hold the attendee menu to the conference surfaces (ADC commit `48691548`).
- **`/confirm-email` (email confirmation landing):** an anonymous framework page (`MMCA.Common.UI/Pages/Auth/ConfirmEmail.razor:1`, `[AllowAnonymous]` at `:3`), the same page MMCA.Store serves. ADC serves it instead of a copy of its own (ADC commit `379bedba`), and the local AppHost points the confirmation link at it (`WithUiLinks`, `MMCA.ADC.AppHost/Program.cs:480`). It has no nav item: a visitor reaches it only from the link in the confirmation email.
- **`/auth/oauth-complete` (social sign-in completion):** an anonymous framework page (`MMCA.Common.UI/Pages/Auth/OAuthComplete.razor:1`, `[AllowAnonymous]` at `:13`) that finishes a Google, GitHub or Apple sign-in started from `/login` and returns to the sanitized `returnUrl` or Home (`:111`). It has no nav item.
- **`/auth/sign-in-link` (sign-in link landing):** an anonymous framework page (`MMCA.Common.UI/Pages/Auth/SignInLinks/SignInLink.razor:1`) that reads the address and the token from the URL fragment and redeems them only on a tap of Continue (`RedeemAsync`, `SignInLink.razor.cs:239-257`), then lands on the configured `SignIn:SignInLinkLandingPath`, which ADC points at My Schedule (`MMCA.ADC.UI.Web/appsettings.json:53`). It has no nav item: a visitor reaches it only from a sign-in link or a ticket-holder invite email.
- **Notification pages:** ADC enables the framework notification UI (`AddNotificationUI()`, `MMCA.ADC.UI.Web/Program.cs:94-95`), so it serves `/notifications/inbox` and `/notifications/inbox/{Id:int}` (any signed-in caller, `NotificationInbox.razor:1-2`, `:7`) with a "Notification Inbox" item in the *User* section, and `/notifications` plus `/notifications/send` (the `notifications:manage` permission, `NotificationList.razor:9`, `NotificationSend.razor:10`) with a "Push Notifications" item in the *Admin* section's "Notifications" group (`NotificationUIModule.cs:19-20`). Happening Now links to the inbox from its "View announcements" button.
- **`/forbidden` and `/not-found`:** anonymous framework pages (`Forbidden.razor:1`, `NotFound.razor:1`); the shared router renders them for an authenticated caller without the page's role or permission and for an unknown or malformed route.
- **`/profile/two-factor`:** the framework's two-factor page (`TwoFactorAccount.razor:1`) is in the package, but ADC never calls `AddTwoFactorUI()`, so the router answers it with the not-found page.
- **`/Error`:** the framework's anonymous server-error page (`MMCA.Common.UI.Web/Components/Pages/Error.razor:1`, `:3`), in the web head only.
- **`/users/{Id:int}` (user detail):** an ADC page rather than a framework one (`UserDetail.razor:1`, `[Authorize(Roles = "Organizer")]` at `:2`), listed here because the roster it is reached from comes from the framework's shared `UserAdminList` (`UserList.razor:8`). The detail route is typed `{Id:int}` and is reached by the email link in a `/users` row, or by the view-details button on a phone card.
- **`/users/machine-clients` (machine clients):** an ADC page (`MachineClients.razor:1`, `[Authorize(Roles = RoleNames.Organizer)]` at `:2`) that renders the framework's `MachineClientAdmin` component (`:11`; [ADR-140](../adr/140-machine-clients-oauth-client-credentials.md)): the list of client credentials that programs sign in with at `auth/token`, the create form, rotate, promote and revoke, with a new secret shown once. It reads the Identity service's `Admin/MachineClients` endpoints, which require `clients:manage`. Its "Machine clients" item sits in Administration > Attendees and Access after Roles and requires both the `Organizer` role and `clients:manage` (`IdentityUIModule.cs:44`, `Order = 5`), so the entry never opens a list whose read is refused. The feature is switched off in the Identity service's base settings (`MachineClients:Enabled` false in `appsettings.json`, on only in `appsettings.Development.json` and the AppHost), so outside local development those endpoints answer 404 and the page shows the framework's "not enabled" notice in place of the create form and the list (`MachineClientAdmin.razor:7-13`). The page guard is the Organizer role, like the user list beside it, so its Route Contract row reads `Organizer`.
- **`/users/support-access` (support access log):** an ADC page (`SupportAccess.razor:1`, `[Authorize(Roles = RoleNames.Organizer)]` at `:2`) that renders the framework's `SupportAccessLog` component (`:10`; MMCA.Common v1.280.0, [ADR-137](../adr/137-read-only-view-as-support-access.md)), listing every read-only view-as grant (who viewed whom, why, when, and how it ended) through the Identity service's `Admin/ViewAsGrants` endpoint, which requires `users:manage`. Its "Support access" item sits in Administration > Attendees and Access right after Users and requires both the `Organizer` role and `users:manage` (`IdentityUIModule.cs:39`, `Order = 3`), so the entry never opens a log whose read is refused. The page guard is the Organizer role, like the user list beside it, so its Route Contract row reads `Organizer`.

### CRUD Pattern (Organizer)
All conference entity management follows the same navigation pattern, for the Organizer and for the six entities a ContentEditor manages:
```
List ──row click──► Detail ──back──► List
 │                    ▲
 └──create──► Create ─┘ (on success)
              │
              └──back──► List
```

### Cross-Entity Links (Organizer)
- **Session List** and **Session Detail** link to Speaker Detail for each assigned speaker.
- **Speaker Detail** links to Session Detail for assigned sessions.
- **Event Detail** and **Session Detail** link to their feedback analytics pages, which link back to the detail page. Those pages need the Organizer role.
- **Session Selection Dashboard** links to Speaker Detail and Session Detail for each analyzed speaker/session.

### Public → Engagement Flow
- **Public Event Detail** and **Public Session Detail** show a "Submit Feedback" button (visible to authenticated users only) that navigates to the corresponding feedback form. On a session it is also hidden for a service session and for a session whose status is anything but Accepted (a session with no status keeps it).
- Feedback forms navigate back to the originating public detail page on submit and on cancel.

