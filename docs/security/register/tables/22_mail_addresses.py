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
table("mail_setups", "Inbox", "user", "T-1017", "1 day (it ends in 30 minutes; the code goes when it is shown)", U(
    ("mail_address_id", "S1", "", "the forwarding address this set-up made"),
    ("expires_at", "S1", "", "30 minutes after the set-up started"),
    ("enc_code", "S2", "EN", "Gmail's confirmation code, sealed under a key of its own; null until it arrives and after it is shown"),
    ("wrapped_key", "S2", "K", "the wrapped data key of enc_code; the API alone opens it"),
    ("code_at", "S1", "", "when the code arrived"), ("shown_at", "S1", "", "when the person was shown the code; the code is gone then"),
    ("test_hash", "S1", "", "hash of the one-time mark of the test message; the mark is no secret and proves nothing but that the test came back"),
    ("test_sent_at", "S1", "", "when the test message was sent"), ("test_seen_at", "S1", "", "when the forwarded test message arrived")),
    analytics=False,
    note="T-1017: the one email code we may show (ADR-0043). It never reaches a log or a model.")
table("mail_rule_targets", "Inbox", "user", "T-1014", KEEP, U(
    ("jobs_hash", "S2", "H", "keyed hash of a +jobs address that was put on a form")),
    analytics=False,
    note="T-1014: a forwarded copy is stored only when it is addressed to one of these. Old tags stay, because employers answer to the tag they were given.")
table("mail_address_hashes", "Inbox", "system", "T-1014", "for good: an address is never given twice", [
    ("address_hash", "S2", "H", "keyed hash of an address we gave out; no person"),
    ("closed_at", "S1", "", "when the address closed or its account was gone; the gate says closed for 12 months, then unknown")], rls=True,
    note="Written only by app_mail_address_claim, which also makes the mail_addresses row. No application role reads it.")
table("mail_bounce_asks", "Inbox", "system", "T-1016", "2 days (a bounce is due for 12 hours)", [
    ("id", "S1"), ("created_at", "S1", "", "when the ask was made; the day's limits count from it"),
    ("ses_id", "S1", "", "SES's id of the message that came to a closed address"),
    ("to_address", "S2", "", "our closed address it came to; holds the person's name; cleared when the ask ends or after 12 hours"),
    ("sender_hash", "S2", "", "hex of a keyed hash of our closed address and the envelope host, under a label of its own; the limit of one a day"),
    ("claimed_at", "S1", "", "when the forwarder took it"), ("done_at", "S1", "", "when the bounce was sent")], rls=True,
    note="T-1016 section 8: no sender address is kept. Only app_mail_gate_bounce, app_mail_bounce_next and app_mail_bounce_done touch it.")
table("inbound_messages", "Inbox", "user", "T-1014", "18 months", U(
    ("email_event_id", "S1", "", "what the message was; null when it was never sorted"), ("mail_address_id", "S1"),
    ("state", "S1", "", "sorted (nothing of it is left) | waiting (to be sent on, T-1016) | held (until 7 days after the person was told) | deleted (after that) | forwarded (sent on; its object goes with the next clean-up)"),
    ("held_reason", "S1", "", "spam | virus | old_address | too_many | one_sender | unhandled | rejection (waits for the summary) | refused (the mailbox said no)"),
    ("object_key", "S1", "", "SES message id under the prefix of its way; null when nothing was kept"),
    ("sender_key", "S2", "H", "keyed hash of the person and the sender, for the limit of one sender; way 1 only"),
    ("forward_after", "S1", "", "a hiring system over that limit waits until then"),
    ("told_at", "S1", "", "when the person was told that the message is held"),
    ("told_by", "S1", "", "how they were told: email, or app when the mailbox cannot receive"),
    ("wrapped_key", "S2", "K", "T-1015: the wrapped key of this message's 7-day readable copy; the API alone opens it"),
    ("copy_object", "S1", "", "T-1015: name of the readable copy in the copy bucket; random, names nobody"),
    ("copy_at", "S1", "", "T-1015: when the copy was made; it is readable for 7 days from the message's arrival"),
    ("sender_verified", "S1", "", "T-1016: the sender passed the archive bar (authenticated, a trusted ATS domain)"),
    ("marked_spam", "S1", "", "T-1016: SES's own spam mark; forwarded only from a hiring system"),
    ("form", "S1", "", "T-1016: whole | text, the form the message goes on in")),
    analytics=False,
    note="No sender, subject or text here. The message itself is in the job mail bucket; the 7-day readable copy (way 1 only) is in the copy bucket, under its own key.")
table("mail_forwards", "Inbox", "user", "T-1016", "goes with its message", U(
    ("message_id", "S1", "", "the inbound message this is the sending of"),
    ("tries", "S1", "", "how often we handed it to SES"), ("next_try_at", "S1"), ("lease_until", "S1", "", "a worker has it in hand"),
    ("accepted_at", "S1"), ("delayed_at", "S1"), ("delivered_at", "S1", "", "what SES said about the newest try"),
    ("last_result", "S1", "", "bounced | soft_bounced | complained | rejected_form | rejected_virus | refused_address | no_word"),
    ("released_at", "S1", "", "the person asked for a held message"), ("released_from", "S1", "", "the reason it was held"),
    ("text_wanted_at", "S1", "", "a text version is asked for"), ("text_key", "S1", "", "where the text version lies"))[1:],
    analytics=False,
    note="T-1016: no address, sender, subject or text. Written by the forwarder; the person's own session may set released_at through one function.")
table("mail_destinations", "Inbox", "user", "T-1016", KEEP, U(
    ("mailbox_hash", "S2", "H", "keyed hash of the mailbox we send to; another mailbox starts fresh"),
    ("refusals", "S1", "", "refusals in a row"), ("paused_at", "S1"),
    ("pause_reason", "S1", "", "refused | complaint"))[1:],
    analytics=False,
    note="T-1016: why forwarding stopped for this person, if it did.")
