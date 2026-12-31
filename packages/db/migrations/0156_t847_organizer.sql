-- T-847 part 4 (expand): the keyed hash of the first invitation's ORGANIZER. Later invitations may
-- move or cancel the item only when they come from an authenticated sender and name the same one.
ALTER TABLE "interview_invitations" ADD COLUMN "organizer_hash" text;--> statement-breakpoint
COMMENT ON COLUMN "interview_invitations"."organizer_hash" IS 'class=S1 flags=';
