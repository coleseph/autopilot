/** The other pages of our own fixture: the site's last page, a sign-in page and one that moves on. */
export const CONFIRMATION = `<!doctype html><html><body><h1>Application received</h1>
<p>Thank you.</p></body></html>`;

export const SIGN_IN = `<!doctype html><html><body><h2>Step 1</h2>
<form><label for="e">Email</label><input id="e" name="first_name">
<label for="p">Password</label><input id="p" type="password" name="pw">
<button type="submit">Sign in</button></form></body></html>`;

export const MOVES_ON = `<!doctype html><html><body><form>
<section id="s1"><h2>Step 1</h2>
<fieldset><legend>Authorized?</legend>
<label><input type="radio" name="work_auth" value="y"> Yes</label>
<label><input type="radio" name="work_auth" value="n"> No</label></fieldset>
<label for="fn">First name</label><input id="fn" name="first_name"></section>
<section id="s2" hidden><h2>Step 2</h2><label for="ph">Phone</label><input id="ph" name="phone"></section>
</form><script>
document.querySelectorAll('[name=work_auth]').forEach((r) => r.addEventListener('change', () => {
  document.getElementById('s1').remove(); document.getElementById('s2').hidden = false;
}));
</script></body></html>`;

/** After the first answer the page puts a new field where the next one stood (no ids, by position). */
export const INSERTS = `<!doctype html><html><body><form>
<h2>Step 1</h2>
<div><label>First name <input name="first_name"></label></div>
<div id="slot"><label>Phone <input name="phone"></label></div>
</form><script>
document.querySelector('[name=first_name]').addEventListener('input', () => {
  const extra = document.createElement('div');
  extra.innerHTML = '<label>Passport number <input name="extra"></label>';
  document.querySelector('form').insertBefore(extra, document.getElementById('slot'));
}, { once: true });
</script></body></html>`;
