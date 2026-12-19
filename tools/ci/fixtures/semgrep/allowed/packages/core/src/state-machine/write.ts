await db.update(applications).set({ state: 'submitted' });
