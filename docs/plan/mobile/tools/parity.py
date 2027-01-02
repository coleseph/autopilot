"""Every web feature and where it lands on mobile. Checked against the repo by gen_mobile.py.

row(feature, pages, actions, routes, item, how)
  pages    page.tsx folders under apps/web/src/app ('' is the home page), route groups removed
  actions  'folder:exportedAction' for each server action or POST/GET handler web has
  routes   API route ids the mobile client calls for this feature
  item     the T-9xx that builds it, or 'web-only'
  how      'same', or how the native version differs, or why it stays on web
"""
P = []


def row(feature, pages, actions, routes, item, how="same"):
    P.append(dict(feature=feature, pages=pages, actions=actions, routes=routes.split(), item=item, how=how))


def a(folder, names):
    return [f"{folder}:{n}" for n in names.split()]


row("Sign in and sign up", ["login"], a("auth/login", "GET") + a("auth/invite", "POST") + a("auth/callback", "GET"), "auth.me", "T-910",
    "System browser session with PKCE; new token routes come from T-901")
row("Sign out", [], a("auth/logout", "POST"), "", "T-910", "Revokes this phone's pairing (new route in T-901)")
row("Navigation, More menu, section shells", ["menu", "[section]"], [], "", "T-912", "Tab bar plus More")
row("Today", [""], [], "needsYou.list applications.list interviews.list insights.list", "T-916")
row("Needs you: answer an item", [], a("", "resolveNeedsYouAction"), "needsYou.resolve", "T-916")
row("Jobs feed by profile and lane", ["jobs"], a("jobs", "acceptAction skipAction reportAction saveAction unskipAction"),
    "profiles.list queue.list queue.accept queue.skip queue.shelf queue.save queue.unskip postings.report",
    "T-917")
row("Search all jobs", ["jobs/role/[roleId]"], a("jobs/role", "markRoleAction applyRoleAction"), "jobs.search jobs.searchCounts roles.get roles.apply roles.save roles.hide roles.marked", "T-917",
    "The phone searches and opens a role with its jobs feed; the web screens are T-962 (T-961 part 3 is the API)")
row("Add a company careers page", ["jobs/companies"], a("jobs/companies", "addCompanyPageAction"), "", "web-only",
    "Adding a page stays on web for now; the phone shows the jobs it brings (T-951)")
row("Applications board and table", ["applications"], [], "applications.list applications.ready", "T-918",
    "Board becomes a column pager, table becomes a sortable list")
row("Application detail", ["applications/[applicationId]"],
    a("applications/[applicationId]", "markSentAction undoMarkSentAction"),
    "applications.detail applications.markSent applications.undo_submit", "T-918",
    "T-1021: I sent it myself, and its Undo, on the detail screen")
row("Review, edit, approve, skip", ["review/[applicationId]"],
    a("review/[applicationId]", "editBulletAction approveAction skipAction approveCoverAction downloadResumeAction"),
    "applications.review applications.reviewEdit applications.reviewApprove applications.reviewSkip applications.reviewApproveCover applications.resumeFile",
    "T-919", "Source facts open on tap instead of hover")
row("Press Send in our app", [], a("review/[applicationId]", "sendAction"), "applications.pressOffer applications.sendPress", "T-919",
    "On the review screen: the statements to certify, word for word, and one Send press. Offered only where the cloud's switch is open for the person")
row("Send to an employer in the app, what you shared, withdraw", [],
    a("review/[applicationId]", "sendInAppAction") + a("applications/[applicationId]", "withdrawAction"),
    "applications.send applications.receipt applications.withdraw", "web-only",
    "Web first; the phone gets the same three in the next part of T-969, and these routes open to it then")
row("Copy sheet for manual jobs", ["applications/[applicationId]/copy", "applications/[applicationId]/copy/[fieldId]"],
    a("applications/[applicationId]/copy", "requestFieldCodeAction verifyFieldCodeAction revealFieldAction"),
    "applications.copySheet applications.copySheetField", "T-920")
row("Profiles", ["profiles", "profiles/[profileId]"],
    a("profiles", "createProfileAction duplicateProfileAction archiveProfileAction makeDefaultAction updateProfileAction addTitleAction removeTitleAction"),
    "profiles.list profiles.create profiles.get profiles.update profiles.duplicate profiles.archive profiles.makeDefault profiles.putTitles catalog.titlesSearch",
    "T-921")
row("Profile targets and preferences", ["profiles/[profileId]/preferences"], [], "preferences.get preferences.put", "T-921")
row("Profile answer overrides", ["profiles/[profileId]/answers"], [], "profiles.putOverride profiles.deleteOverride profiles.resolved", "T-921")
row("Experience bank", ["experience"],
    a("experience", "addItemAction saveItemAction deleteItemAction addFactAction saveFactAction setFactFlagAction deleteFactAction"),
    "experience.get experience.itemCreate experience.itemUpdate experience.itemDelete experience.factCreate experience.factUpdate experience.factDelete experience.factSource experience.screen",
    "T-922")
row("Resume import", [], a("experience", "importResumeAction"),
    "files.createUpload files.complete files.get experience.importsCreate experience.importsGet", "T-922", "System document picker")
row("First resume from confirmed facts", ["experience/resume"], a("experience/resume", "downloadFirstResumeAction"),
    "experience.resumeGet experience.resumeFile", "T-922",
    "Planned (T-741): the phone shows the lines and hands the file to the share sheet; the web page comes in T-741 part 3")
row("Start without a resume: the note and its lines", ["experience/start"],
    a("experience/start", "startNoteAction answerNoteAction deleteNoteAction confirmNoteAction"),
    "experience.notesCreate experience.notesCurrent experience.notesAnswer experience.notesConfirm experience.notesDelete", "T-922",
    "Planned (T-741): the phone note screen comes after the web pages of part 3")
row("Answers bank", ["answers"], a("answers", "saveAnswerAction"), "answers.list answers.put", "T-923")
row("Self-identification", ["answers/self-id", "answers/self-id/[intentKey]"],
    a("answers", "saveSelfIdAction requestRevealCodeAction verifyRevealCodeAction revealSelfIdAction"),
    "selfId.status selfId.get selfId.put", "T-923")
row("Voice profile: samples and banned phrases", ["answers/voice"], a("answers", "saveBannedAction saveSamplesAction deleteSamplesAction"),
    "voice.get voice.putBannedPhrases voice.putSamples voice.deleteSamples", "T-923")
row("Onboarding", ["onboarding"], a("onboarding", "recordStepAction saveStartAction onboardingImportAction onboardingFactAction"), "onboarding.get onboarding.recordStep", "T-925")
row("Inbox status, mode, activity, undo, disconnect", ["inbox"], a("inbox", "modeAction undoAction disconnectAction"),
    "inbox.gmail_status inbox.gmail_mode_put inbox.gmail_activity inbox.gmail_undo inbox.gmail_disconnect", "T-926")
row("Connect Gmail", [], a("inbox", "connectAction") + a("inbox/callback", "GET"),
    "inbox.gmail_connect_start inbox.gmail_connect_complete", "T-926", "Google consent in the system browser")
row("Interview queue", ["interviews"], a("interviews", "interviewAction"),
    "interviews.list interviews.schedule interviews.link interviews.kind interviews.thankYou interviews.dismiss", "T-927")
row("Prep pack and stories", ["interviews/[itemId]", "interviews/[itemId]/prep"], a("interviews/[itemId]/prep", "regenerateAction editStoryAction hideStoryAction"),
    "interviews.prepPack interviews.prepPackRegenerate stories.edit stories.hide", "T-927")
row("Introduce yourself", ["interviews/introduce"], a("interviews/introduce", "requestIntro editIntro deleteIntro dismissIntro"),
    "introAnswers.list introAnswers.request introAnswers.edit introAnswers.delete introAnswers.dismiss", "web-only",
    "Web first (T-846); the phone gets it with the mock interview (T-848)")
row("Events: list, page, register, book, waitlist, cancel, calendar file", ["events", "events/[eventId]"],
    a("events", "registerAction cancelAction slotAction") + a("events/[eventId]/calendar.ics", "GET"),
    "events.list events.get events.register events.cancel events.calendar events.slots events.book events.unbook events.waitlistJoin events.waitlistLeave events.waitlistTake", "web-only",
    "Web first (T-837 parts 2 and 3); the phone screens come with T-842")
row("Practice sessions", ["interviews/practice", "interviews/practice/[sessionId]"],
    a("interviews/practice", "startPractice typeInstead setVoiceConsent answerPractice deletePractice") + a("interviews/practice/[sessionId]/voice", "POST"),
    "practice.create practice.answer practice.get practice.delete practice.queue practice.voiceStatus practice.voiceConsent files.createUpload files.complete files.get",
    "T-928", "Native recorder; the phone uploads directly to the presigned URL")
row("Insights", ["insights"], a("insights", "acceptAction dismissAction"), "insights.list insights.accept insights.dismiss", "T-929")
row("Agents", ["agents"], a("agents", "requestCodeAction approveDraftAction rejectDraftAction executeDraftAction"),
    "agents.listActions agents.approveAction agents.rejectAction agents.executeAction", "T-930")
row("Contacts", ["contacts"], a("contacts", "addContactAction markSuppressedAction"),
    "contacts.list contacts.add contacts.markSuppressed", "T-930")
row("Settings hub", ["settings"], [], "", "T-931")
row("Security: sessions and devices", ["settings/security"],
    a("settings/security", "requestCodeAction revokeSessionAction revokeOthersAction revokeDeviceAction"),
    "auth.sessions_list auth.sessions_revoke auth.sessions_revoke_others auth.devices_list auth.devices_revoke", "T-931")
row("Support access", ["settings/support"], a("settings/support", "requestCodeAction createGrantAction revokeGrantAction"),
    "support.grants_create support.grants_list support.grants_revoke support.activity", "T-931")
row("Export and delete my data", ["settings/data"],
    a("settings/data", "requestCodeAction exportAction downloadAction deleteAction cancelDeletionAction"),
    "privacy.requestExport privacy.exportStatus privacy.downloadExport privacy.requestDeletion privacy.cancelDeletion privacy.deletionStatus", "T-932")
row("Billing", ["settings/billing"], a("settings/billing", "checkoutAction requestCodeAction portalAction"),
    "billing.get billing.checkout billing.portal", "T-933", "Stripe pages open in the system browser, US storefronts only")
row("Notification preferences", ["settings/notifications"], a("settings/notifications", "savePrefsAction"),
    "notifications.getPrefs notifications.setPrefs", "T-935")
row("Push on this device", [], a("settings/notifications", "subscribePushAction unsubscribePushAction"),
    "notifications.registerNativePush notifications.removeNativePush", "T-935",
    "APNs and FCM through new routes in T-934 instead of Web Push")
row("Pair the browser extension", ["extension/pair"], a("extension/pair", "requestPairCodeAction approvePairAction declinePairAction"), "",
    "web-only", "Opened by the desktop extension in its own browser; phones have no extension. The phone lists and revokes paired browsers (T-931)")
row("Email unsubscribe", ["u/[token]"], a("u/[token]", "unsubscribeAction") + a("u/[token]/one-click", "POST GET"), "",
    "web-only", "Must work without signing in, from any mail app")
row("Outreach opt-out", ["optout"], a("optout", "optOutAction"), "", "web-only", "For recipients who have no account")
row("Send approval: status and stop", ["settings/sending"],
    a("settings/sending", "sendCodeAction saveSendApprovalAction stopSendingAction reviewFirstAction"),
    "sendApproval.get sendApproval.withdraw", "T-931",
    "The phone shows whether automatic sending is on and one Stop button. Turning it on, widening and narrowing stay on the web until the full page lands, which needs step-up in the app")
row("Let employers find me", ["settings/visibility"],
    a("settings/visibility", "saveVisibilityAction renewVisibilityAction stopVisibilityAction"),
    "visibility.get visibility.put visibility.renew visibility.withdraw visibility.blockSuggestions", "T-931",
    "Web first (T-975 part 4a). The phone needs the visibility routes opened to the phone audience, then the same screen")
row("AI consent", ["settings/privacy"], [], "aiConsent.get aiConsent.put aiConsent.withdraw", "T-924",
    "The phone's Privacy and AI screen: the answer, the disclosure, Allow AI or Not now, and Turn AI off. Its first-run step is T-925")
row("Saved searches", ["jobs/saved"],
    a("jobs/saved", "createSavedSearchAction pauseSavedSearchAction deleteSavedSearchAction"), "savedSearches.list savedSearches.create savedSearches.patch savedSearches.delete", "T-917",
    "Save a search with its filters, name it, hear about new matches in the app, by email or by push, at once, daily or weekly. Web first; the phone follows with the routes")
row("Current employer", ["settings/employer"],
    a("settings/employer", "requestEmployerCodeAction saveEmployerAction"), "currentEmployer.get currentEmployer.patch currentEmployer.put", "T-931",
    "Asked once before the first automatic send: never apply there, as usual, I have left, or no employer now. Loosening an exclusion needs step-up (the put)")
row("Phone pairing and step-up pages", ["m/callback", "m/pair", "m/step-up"],
    a("m", "openHandoffAction approvePairAction declineAction passkeyStepUpAction codeStepUpAction completeStepUpAction codeVerifyStepUpAction"),
    "", "web-only", "The phone opens these in the system browser, where the signed-in person approves it or passes a step-up check")
row("Phone Gmail connect pages", ["m/gmail-refused", "m/gmail-return"], a("m/gmail-start", "GET"),
    "inbox.gmail_flow_begin inbox.gmail_callback_stash", "web-only",
    "The app opens the start link in the system browser; the web callback hands Google's answer to the API (T-926)")
row("App link files", [], a(".well-known/apple-app-site-association", "GET") + a(".well-known/assetlinks.json", "GET"), "",
    "web-only", "Files the phone's operating system reads to open links in the app")
row("Keep what you said before signing in", ["keep"], a("keep", "keepAction discardAction pickTitleAction"), "", "web-only",
    "What a browser's visitor said is kept in that browser (T-869); the chat in the app starts signed in (T-873)")
row("Browser error beacon", [], a("beacon/error", "POST"), "", "web-only", "Web crash reports; the phone reports through T-936")
row("End-to-end test page", ["e2e-throw"], [], "", "web-only", "Test fixture that throws on purpose")
row("Health checks", [], a("healthz", "GET") + a("readyz", "GET"), "", "web-only", "Server probes, not a feature")

# API routes web calls that the app does not, each with the reason.
WEB_ONLY_ROUTES = {
    "auth.sign_in": "web session cookie flow; the app uses T-901's routes",
    "auth.callback": "web session cookie flow",
    "auth.invite": "web cookie for the sign-in that follows; the app signs in through that web page",
    "auth.extension_pair": "desktop extension pairing",
    "auth.step_up_challenge": "runs on the web step-up page the app opens (T-902)",
    "auth.step_up_verify": "runs on the web step-up page the app opens (T-902)",
    "notifications.subscribePush": "Web Push; replaced by T-934's device-token route",
    "notifications.unsubscribePush": "Web Push; replaced by T-934's device-token route",
    "notifications.vapidKey": "Web Push only",
    "notify.unsubscribe": "public email link",
    "outreach.optOut": "public recipient page",
    "start.get": "the website for a visitor without an account (T-863); the chat in the app is T-873",
    "start.facts": "the website for a visitor without an account (T-863); the chat in the app is T-873",
    "start.messages": "the website for a visitor without an account (T-866); the chat in the app is T-873",
    "start.clear": "the website for a visitor without an account (T-863); the chat in the app is T-873",
    "guestOffer.get": "keeping what a browser's visitor said is done in that browser (T-869); the chat in the app is T-873",
    "guestOffer.claim": "keeping what a browser's visitor said is done in that browser (T-869); the chat in the app is T-873",
    "guestOffer.discard": "keeping what a browser's visitor said is done in that browser (T-869); the chat in the app is T-873",
    "companyPages.list": "adding a company page stays on web for now; the phone can open it from More later (T-951)",
    "companyPages.create": "adding a company page stays on web for now (T-951)",
    "sendApproval.grant": "the phone shows status and the stop button only; granting and widening wait for its full page (T-955)",
    "sendApproval.narrow": "the phone shows status and the stop button only; the full page comes later (T-955)",
    "auth.mobile_pair_start": "web page where the signed-in person approves a phone; the phone side is T-901's routes",
    "auth.mobile_step_up_complete": "web page where the signed-in person completes a phone's step-up check",
}
