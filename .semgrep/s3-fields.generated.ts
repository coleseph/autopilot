// ruleid: autopilot.s3-field-in-route
app.get('/users/:ssn', handler);
// ruleid: autopilot.s3-field-in-route
app.post('/profile/date_of_birth', handler);
// ruleid: autopilot.s3-field-in-route
const searchQuery = z.object({ ethnicity: z.string() });
// ok: autopilot.s3-field-in-route
app.get('/jobs/:id', handler);
// ok: autopilot.s3-field-in-route
app.get('/message/:id', handler);
// ok: autopilot.s3-field-in-route
const searchQuery2 = z.object({ title: z.string() });
// ruleid: autopilot.s3-field-logged
logger.info('profile', profile.ssn);
// ruleid: autopilot.s3-field-logged
console.log({ disability: d });
// ok: autopilot.s3-field-logged
logger.info('profile', profile.id);
