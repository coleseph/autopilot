// Maestro (GraalJS) script: fails the flow when the fake API recorded a violation.
var response = http.get(CONTROL + '/violations');
var found = JSON.parse(response.body);
if (found.length > 0) {
  var lines = [];
  for (var i = 0; i < found.length; i++) {
    lines.push(
      found[i].kind + ' on ' + (found[i].contract || found[i].method + ' ' + found[i].path),
    );
  }
  throw new Error('fake API recorded ' + found.length + ' violation(s): ' + lines.join('; '));
}
