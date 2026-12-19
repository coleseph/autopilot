// ruleid: autopilot.ats-submit-fetch
await fetch('https://boards-api.greenhouse.io/v1/boards/x/jobs/1/applications', { method: 'POST' });
// ruleid: autopilot.ats-submit-fetch
await fetch('https://jobs.lever.co/acme/1/apply');
// ok: autopilot.ats-submit-fetch
await fetch('https://boards-api.greenhouse.io/v1/boards/x/jobs');
// ok: autopilot.ats-submit-fetch
await fetch('https://example.com/apply');
