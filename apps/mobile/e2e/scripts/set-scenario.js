// Maestro (GraalJS) script: selects the fake API scenario on the control port.
var response = http.post(CONTROL + '/scenario', {
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: SCENARIO }),
});
if (!response.ok) throw new Error('could not select scenario ' + SCENARIO);
