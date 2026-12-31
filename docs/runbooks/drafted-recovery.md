# Applications left in `drafted` (T-956 part 6)

A drafted application is moved on by a workflow: `application.draft` right after the draft is
written, `application.prepare_answers` after the person answers a question or on the day a deferred
application waits for. If that run ends in an error, or its `workflow.prepare_answers` outbox row
goes dead, the application would stay `drafted` with nothing running. Two alarms tell you, and one
scheduled job repairs it.

## The job

`applications.drafted_recovery` runs every 10 minutes in the general worker service
(`apps/workers/src/draft/recovery.ts`). It lists applications of any user that have been `drafted`
for 30 minutes (measured from the later of the last change and the deferred day) and have no
pending `workflow.draft` or `workflow.prepare_answers` row. The listing is the definer function
`app_stuck_drafted_applications` (migration `t956_drafted_recovery`); it returns user and application ids only.

For each application, under that user's own scope:

| Try | What the job does                                                                              |
| --- | ---------------------------------------------------------------------------------------------- |
| 1   | queues `workflow.prepare_answers`                                                              |
| 2   | 30 minutes later, queues it again                                                              |
| 3   | 30 minutes later, queues it with `unprepared`: the application goes to the person's review     |
| -   | 30 minutes later, still drafted: needs_you (`draft_failed`) with the item `preparation_failed` |

The job never places an application and never chooses a lane; the workflow it queues does. The
person's "done" on the item returns the application to `drafted`, queues a preparation, and the
count starts again. The tries are counted from the job's own outbox rows (key: the event that last
put the application into `drafted`, then `recover`, then the try number). Delivered outbox rows are
kept for 7 days, so the count holds for the two hours it needs.

## Alarm `drafted-stuck`

One log line `applications.drafted_stuck` per application and run, with the application id and the
outcome (`queued`, `queued_unprepared`, `raised`). The alarm fires at the first line in 5 minutes.

1. One or two lines with `queued` that do not come back: a run failed once and the retry placed
   the application. Nothing to do.
2. `queued_unprepared` or `raised`: the placement keeps failing for that application. Find the
   failed runs by the application id in the worker logs (`scheduler.run`, the workflow's error) and
   fix the cause. The person already has the application in review or on their list.
3. Many lines at once: the placement fails for everyone (a database or policy error). Fix that
   first; the job repairs the applications on its next runs. If `workflow.prepare_answers` rows are
   dead (`outbox.dead`), there is no need to requeue them by hand: a dead row does not count as
   pending, so the job queues a fresh one.

## Alarm `draft-prepare-failed`

One log line `draft.prepare_failed` (application id and error name) each time the answers of an
application could not be prepared after three attempts. The workflow went on and placed the
application in the person's review with the reason "We could not check this application safely.",
so nobody is stuck. Look for the error name in the worker logs; a burst means the answer
preparation is broken for a hiring system or for everyone.
