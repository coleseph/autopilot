/**
 * Inline script shared by all fixture forms: client-side validation and multi-page stepping.
 * Plain ES5-style DOM code, no external requests.
 */
export const CLIENT_SCRIPT = `
(function () {
  var form = document.querySelector('form[data-fixture-form]');
  if (!form) return;
  var refused = new URLSearchParams(location.search).get('refuse-email');
  var EMAIL = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/;
  function inputsOf(w) { return Array.prototype.slice.call(w.querySelectorAll('input,select,textarea')); }
  function valueOf(w, kind) {
    var els = inputsOf(w);
    if (kind === 'file') { var fi = els[0]; return fi && fi.files && fi.files.length ? fi.files[0] : null; }
    if (kind === 'radio' || kind === 'multiselect') { return els.filter(function (e) { return e.checked; }).map(function (e) { return e.value; }); }
    if (kind === 'checkbox' || kind === 'consent') { return els[0].checked ? ['on'] : []; }
    return els[0].value;
  }
  function check(w) {
    var kind = w.getAttribute('data-kind'), v = valueOf(w, kind), msg = '';
    var required = w.hasAttribute('data-required');
    var empty = v === null || v === '' || (Array.isArray(v) && v.length === 0);
    if (empty) { if (required) msg = 'This field is required'; }
    else if (kind === 'email' && !EMAIL.test(v)) msg = 'Enter a valid email address';
    else if (kind === 'email' && refused && v.slice(-refused.length) === refused) msg = 'This email address is not accepted';
    else if (kind === 'url' && !/^https?:\\/\\/\\S+$/.test(v)) msg = 'Enter a valid URL';
    else if (kind === 'number') {
      var n = Number(v), mn = w.getAttribute('data-min'), mx = w.getAttribute('data-max');
      if (!isFinite(n)) msg = 'Enter a number';
      else if (mn !== null && n < Number(mn)) msg = 'Must be at least ' + mn;
      else if (mx !== null && n > Number(mx)) msg = 'Must be at most ' + mx;
    } else if (typeof v === 'string') {
      var ml = w.getAttribute('data-maxlength'), pat = w.getAttribute('data-pattern');
      if (ml && v.length > Number(ml)) msg = 'Must be ' + ml + ' characters or fewer';
      else if (pat && !new RegExp(pat).test(v)) msg = w.getAttribute('data-pattern-message') || 'Invalid format';
    }
    var el = w.querySelector('[data-error-for]'), inp = inputsOf(w)[0];
    if (el) { el.textContent = msg; el.hidden = !msg; }
    if (inp) { if (msg) inp.setAttribute('aria-invalid', 'true'); else inp.removeAttribute('aria-invalid'); }
    return !msg;
  }
  function checkAll(scope) {
    var ok = true;
    Array.prototype.forEach.call(scope.querySelectorAll('[data-field]'), function (w) { if (!check(w)) ok = false; });
    return ok;
  }
  var steps = Array.prototype.slice.call(form.querySelectorAll('[data-step]'));
  var current = 0;
  function show(i) {
    current = i;
    steps.forEach(function (s, idx) { s.hidden = idx !== i; });
    var ind = document.querySelector('[data-step-indicator]');
    if (ind) ind.textContent = 'Step ' + (i + 1) + ' of ' + steps.length;
  }
  if (steps.length > 1) {
    show(0);
    form.addEventListener('click', function (e) {
      var t = e.target;
      if (!(t instanceof Element)) return;
      if (t.closest('[data-step-next]')) { e.preventDefault(); if (checkAll(steps[current])) show(current + 1); }
      else if (t.closest('[data-step-prev]')) { e.preventDefault(); show(current - 1); }
    });
  }
  if (refused) form.addEventListener('focusout', function (e) {
    var w = e.target.closest('[data-kind="email"]');
    if (w) check(w);
  });
  form.addEventListener('submit', function (e) {
    var ok = steps.length > 1 ? steps.map(function (s) { return checkAll(s); }).every(Boolean) : checkAll(form);
    if (!ok) {
      e.preventDefault();
      if (steps.length > 1) { for (var i = 0; i < steps.length; i++) { if (steps[i].querySelector('[data-error-for]:not([hidden])')) { show(i); break; } } }
    }
  });
})();
`;
