// Maestro (GraalJS) script: fails the flow unless the fake API recorded exactly COUNT calls of the
// CONTRACT route (for example `insights.dismiss`, 1).
var response = http.get(CONTROL + '/calls');
var calls = JSON.parse(response.body);
var seen = 0;
for (var i = 0; i < calls.length; i++) {
  if (calls[i].contract === CONTRACT) seen++;
}
if (seen !== parseInt(COUNT, 10)) {
  throw new Error(
    'expected ' + COUNT + ' call(s) of ' + CONTRACT + ', the fake API recorded ' + seen,
  );
}
