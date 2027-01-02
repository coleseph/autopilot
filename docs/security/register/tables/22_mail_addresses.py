# Addresses for employers' replies (T-1014, docs/design/T-1013.md section 4 and 5)
table("mail_addresses", "Inbox", "user", "T-1014", KEEP, U(
    ("way", "S1", "", "application (employers write to it) | forwarding (the person's own rule sends copies to it)"),
    ("domain", "S1", "", "the mail domain it is on; a second one stands in reserve"),
    ("enc_address", "S2", "EN", "the address, sealed with the person's key"),
    ("address_hash", "S2", "H", "keyed hash the gate finds it by"),
    ("mailbox_hash", "S2", "H", "forwarding only: keyed hash of the person's own mailbox, without a tag"),
    ("state", "S1", "", "active | paused | closed"),
    ("replaced_at", "S1", "", "a newer one exists; an application address still accepts mail"), ("closed_at", "S1"),
    ("drop_day", "S1", "", "the UTC day the two counts are for"),
    ("drops_own", "S1", "", "copies dropped that day which the person's own mailbox provably sent"),
    ("drops_other", "S1", "", "every other copy dropped that day; never counts toward a pause")),
    analytics=False,
    note="T-1014: way 1 and way 2 of T-1013. Leaves with the account; only the hash in mail_address_hashes stays.")
table("mail_rule_targets", "Inbox", "user", "T-1014", KEEP, U(
    ("jobs_hash", "S2", "H", "keyed hash of a +jobs address that was put on a form")),
    analytics=False,
    note="T-1014: a forwarded copy is stored only when it is addressed to one of these. Old tags stay, because employers answer to the tag they were given.")
table("mail_address_hashes", "Inbox", "system", "T-1014", "for good: an address is never given twice", [
    ("address_hash", "S2", "H", "keyed hash of an address we gave out; no person, no time")], rls=True,
    note="Written only by app_mail_address_claim, which also makes the mail_addresses row. No application role reads it.")
table("inbound_messages", "Inbox", "user", "T-1014", "18 months", U(
    ("email_event_id", "S1", "", "what the message was; null when it was never sorted"), ("mail_address_id", "S1"),
    ("state", "S1", "", "sorted (nothing of it is left) | waiting (to be sent on, T-1016) | held (until 7 days after the person was told) | deleted (after that)"),
    ("held_reason", "S1", "", "spam | virus | old_address | too_many | one_sender | unhandled"),
    ("object_key", "S1", "", "SES message id under the prefix of its way; null when nothing was kept"),
    ("sender_key", "S2", "H", "keyed hash of the person and the sender, for the limit of one sender; way 1 only"),
    ("forward_after", "S1", "", "a hiring system over that limit waits until then"),
    ("told_at", "S1", "", "when the person was told that the message is held")),
    analytics=False,
    note="No sender, subject or text. The message itself is in the job mail bucket, under its own key.")
table("mail_address_refusals", "Inbox", "global", "T-1014", "with the board", [
    ("board_id", "S0", "", "the board whose form took the plain address after refusing another one"),
    ("way", "S0", "", "application (our mail domain) | forwarding (an address with a tag)"),
    ("domain", "S0", "", "the refused mail domain, so a new one starts afresh; empty for a tag")],
    note="T-1014: the next form of this board starts with the plain address. No person and no time in it.")
