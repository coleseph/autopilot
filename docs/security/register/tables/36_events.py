# Events: fairs, information sessions, panels, coffee chats, meet-ups (T-835 design, T-837 part 1)
EVENT_KEEP = "life of the host organisation; removed with it, by hand"
table("events", "Events", "system", "T-837", EVENT_KEEP, [
    ("id", "S1"), ("host_org_id", "S1", "", "null when Autopilot hosts"),
    ("kind", "S0", "", "fair | info_session | panel | coffee_chats | meetup"),
    ("place", "S0", "", "online | in_person | both"), ("access", "S0", "", "open | school_email | invitation"),
    ("status", "S1", "", "draft | checking | published | live | ended | reported | held | cancelled; written only by event_transition"),
    ("title", "S1", "U", "written by the host; public once published"), ("text", "S1", "U", "plain text, at most 20,000 characters; public once published"),
    ("address", "S1", "U", "in-person events only; public once published"),
    ("time_zone", "S0"), ("starts_at", "S0"), ("ends_at", "S0"), ("capacity", "S0"),
    ("slot_minutes", "S0"), ("buffer_minutes", "S0"),
    ("booking_opens_at", "S0"), ("round2_opens_at", "S0"), ("open_to_all_at", "S0"),
    ("listed", "S0"), ("is_test", "S0"), ("created_by", "S1"), ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="RLS: the host and the organisations taking part; candidates read published events only; status only through event_transition.")
table("event_orgs", "Events", "system", "T-837", "with the event", [
    ("event_id", "S1"), ("org_id", "S1"), ("role", "S1", "", "co_host | employer"),
    ("state", "S1", "", "invited | accepted | declined | withdrawn | paused"),
    ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="RLS: the organisation's own rows; candidates read the accepted rows of published events.")
table("event_booths", "Events", "system", "T-837", "with the event", [
    ("id", "S1"), ("event_id", "S1"), ("org_id", "S1"), ("text", "S1", "U", "written by the employer; public once the event is published"),
    ("table_number", "S1"), ("queue_state", "S1", "", "closed | open | paused"), ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="RLS: the organisation's own rows; candidates read booths of published events.")
table("event_booth_jobs", "Events", "system", "T-837", "with the event", [
    ("booth_id", "S1"), ("job_id", "S0", "", "a listed job; no foreign key across the T-965 wall"), ("created_at", "S1")],
    rls=True, note="RLS: through the booth's organisation; candidates read those of published events.")
table("event_sessions", "Events", "system", "T-837", "with the event", [
    ("id", "S1"), ("event_id", "S1"), ("type", "S0", "", "talk | panel | table"),
    ("title", "S1", "U", "written by the host"), ("starts_at", "S0"), ("ends_at", "S0"),
    ("room", "S1", "U"), ("capacity", "S0"), ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="RLS: the host and participating organisations; candidates read those of published events.")
table("event_registrations", "Events", "user", "T-837", "12 months after it was made, for the met list", [
    ("id", "S1"), ("event_id", "S1"), ("user_id", "S1", "", "RLS key"),
    ("state", "S1", "", "registered | waitlisted | cancelled"), ("checked_in_at", "S1"),
    ("code_ref", "S1", "", "random reference behind the QR code; not a name"),
    ("device_check", "S1", "", "result of the device test, at most 1 KB"),
    ("reminders_sent", "S1", "", "which of week | day | hour went out"),
    ("created_at", "S1"), ("updated_at", "S1")],
    analytics=False, note="Writes only through definers (T-837 part 2); the employer role holds no grant.")
table("event_slots", "Events", "system", "T-837", "90 days after the event ends", [
    ("id", "S1"), ("event_id", "S1"), ("booth_id", "S1"), ("mentor_id", "S1", "", "event_mentors comes with T-839"),
    ("rep_id", "S1"), ("starts_at", "S1"), ("state", "S1", "", "open | booked | offered | closed | failed"),
    ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="No role holds a grant: audited definers only (T-837 part 3).")
table("event_bookings", "Events", "user", "T-837", "90 days after the event ends", [
    ("id", "S1"), ("event_id", "S1"), ("slot_id", "S1"), ("user_id", "S1", "", "RLS key"),
    ("starts_at", "S1"), ("state", "S1", "", "booked | cancelled | done | missed"),
    ("joined_to", "S1", "", "the first row of a longer talk"),
    ("first_name", "S2", "U", "typed by the student for a mentor chat only"),
    ("intro", "S2", "U", "typed by the student for a mentor chat only"),
    ("created_at", "S1"), ("updated_at", "S1")],
    analytics=False, note="Writes only through the booking definer (T-837 part 3); the employer role holds no grant.")
table("event_waitlist", "Events", "user", "T-837", "90 days after the event ends", [
    ("id", "S1"), ("event_id", "S1"), ("target_kind", "S1", "", "event | slot | mentor_slot | seat"),
    ("target_id", "S1"), ("user_id", "S1", "", "RLS key"), ("seq", "S1", "", "the order places are offered in"),
    ("state", "S1", "", "waiting | offered | taken | passed | left | expired"),
    ("offer_ends_at", "S1"), ("created_at", "S1"), ("updated_at", "S1")],
    analytics=False, note="Writes only through the waitlist definers (T-837 part 3b); the employer role holds no grant.")
