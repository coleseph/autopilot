// ruleid: autopilot.applications-state-write
await db.update(applications).set({ state: 'submitted' }).where(eq(applications.id, id));
// ruleid: autopilot.applications-state-write
await db.insert(applications).values({ userId, state: 'draft' });
// ruleid: autopilot.applications-state-write
await db.execute(`update applications set state = 'submitted' where id = 1`);
// ok: autopilot.applications-state-write
await db.update(applications).set({ notes: 'hello' }).where(eq(applications.id, id));
// ok: autopilot.applications-state-write
await db.update(jobs).set({ state: 'closed' });
