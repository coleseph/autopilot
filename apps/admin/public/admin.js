// Hardware-key ceremony in the browser (design T-512 section 5). No dependencies: base64url <-> bytes by hand.
(() => {
  const b64uToBytes = (s) => {
    const p = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
    return Uint8Array.from(atob(p), (c) => c.charCodeAt(0));
  };
  const bytesToB64u = (buf) =>
    btoa(String.fromCharCode(...new Uint8Array(buf)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  const csrf =
    document.querySelector('meta[name=csrf]')?.content ?? document.body.dataset.csrf ?? '';
  const say = (msg, bad) => {
    const el = document.getElementById('status');
    if (el) {
      el.textContent = msg;
      el.className = bad ? 'err' : 'note';
    }
  };
  const post = async (path, body) => {
    const res = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: JSON.stringify(body ?? {}),
    });
    if (!res.ok) throw new Error(String(res.status));
    return res.json();
  };
  const cred = (c) => ({
    id: c.id,
    rawId: bytesToB64u(c.rawId),
    type: c.type,
    clientExtensionResults: c.getClientExtensionResults(),
    response: c.response.attestationObject
      ? {
          clientDataJSON: bytesToB64u(c.response.clientDataJSON),
          attestationObject: bytesToB64u(c.response.attestationObject),
          transports: c.response.getTransports ? c.response.getTransports() : [],
        }
      : {
          clientDataJSON: bytesToB64u(c.response.clientDataJSON),
          authenticatorData: bytesToB64u(c.response.authenticatorData),
          signature: bytesToB64u(c.response.signature),
          userHandle: c.response.userHandle ? bytesToB64u(c.response.userHandle) : undefined,
        },
  });
  const go = (to) => {
    window.location.assign(to);
  };
  document.getElementById('register')?.addEventListener('click', async () => {
    try {
      const code = document.getElementById('code').value.trim();
      say('Touch your security key when it lights up.');
      const { options } = await post('/mfa/register/options', { code });
      options.challenge = b64uToBytes(options.challenge);
      options.user.id = b64uToBytes(options.user.id);
      (options.excludeCredentials ?? []).forEach((c) => {
        c.id = b64uToBytes(c.id);
      });
      const made = await navigator.credentials.create({ publicKey: options });
      await post('/mfa/register/verify', { response: cred(made) });
      go('/');
    } catch (e) {
      say('That did not work. Check the code and use a company security key.', true);
    }
  });
  document.getElementById('assert')?.addEventListener('click', async () => {
    try {
      say('Touch your security key when it lights up.');
      const { options } = await post('/mfa/assert/options');
      options.challenge = b64uToBytes(options.challenge);
      (options.allowCredentials ?? []).forEach((c) => {
        c.id = b64uToBytes(c.id);
      });
      const got = await navigator.credentials.get({ publicKey: options });
      await post('/mfa/assert/verify', { response: cred(got) });
      go('/');
    } catch (e) {
      say('Sign-in with the security key failed.', true);
    }
  });
  document.querySelectorAll('.approve-bg').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const id = btn.dataset.id;
        say('Touch your security key when it lights up.');
        const { options } = await post('/breakglass/' + id + '/approve/options');
        options.challenge = b64uToBytes(options.challenge);
        (options.allowCredentials ?? []).forEach((c) => {
          c.id = b64uToBytes(c.id);
        });
        const got = await navigator.credentials.get({ publicKey: options });
        await post('/breakglass/' + id + '/approve/verify', { response: cred(got) });
        go('/breakglass');
      } catch (e) {
        say('Approval failed. The request may have expired, or you may be its requester.', true);
      }
    });
  });
  document.querySelectorAll('.issue-bg').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const id = btn.dataset.id;
        say('Touch your security key when it lights up.');
        const { options } = await post('/breakglass/' + id + '/issue/options');
        options.challenge = b64uToBytes(options.challenge);
        (options.allowCredentials ?? []).forEach((c) => {
          c.id = b64uToBytes(c.id);
        });
        const got = await navigator.credentials.get({ publicKey: options });
        const { credentials: c } = await post('/breakglass/' + id + '/issue/verify', {
          response: cred(got),
        });
        const out = document.getElementById('creds');
        out.textContent = [
          'export AWS_ACCESS_KEY_ID=' + c.accessKeyId,
          'export AWS_SECRET_ACCESS_KEY=' + c.secretAccessKey,
          'export AWS_SESSION_TOKEN=' + c.sessionToken,
          'export AWS_REGION=' + c.region,
          c.bastionInstanceId ? '# bastion: ' + c.bastionInstanceId : '',
        ]
          .filter(Boolean)
          .join('\n');
        out.hidden = false;
        btn.remove();
        say('Shown once. It ends at ' + new Date(c.expiresAt).toISOString() + '. Copy it now.');
      } catch (e) {
        say(
          'Collecting access failed. The request may have expired or already been collected.',
          true,
        );
      }
    });
  });
  // The terms register (T-953): confirming an entry and giving or taking the confirmer grant each need
  // a fresh key touch. The server names the acting person from the session; the body names only the action.
  const stepUp = async (prefix, body) => {
    say('Touch your security key when it lights up.');
    const { options } = await post(prefix + '/options', body);
    options.challenge = b64uToBytes(options.challenge);
    (options.allowCredentials ?? []).forEach((c) => {
      c.id = b64uToBytes(c.id);
    });
    const got = await navigator.credentials.get({ publicKey: options });
    return post(prefix + '/verify', { ...body, response: cred(got) });
  };
  const termsStep = async (prefix, body) => {
    await stepUp(prefix, body);
    go('/terms');
  };
  document.querySelectorAll('.terms-confirm').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const box = btn.closest('.terms-form');
      try {
        await termsStep('/terms/confirm', {
          system: box.dataset.system,
          employer: box.dataset.employer || null,
          entryHash: box.dataset.hash,
          capacity: box.querySelector('.terms-capacity').value,
          evidence: box.querySelector('.terms-evidence').value,
        });
      } catch (e) {
        say(
          'The confirmation was refused. The register may have changed, or this entry is already confirmed.',
          true,
        );
      }
    });
  });
  // Held employer jobs (T-968): the reason lists differ, so each decision has its own button and list.
  document.querySelectorAll('.held-decide').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const box = btn.closest('.held-form');
      try {
        await stepUp('/job-checks/decide', {
          jobId: box.dataset.job,
          revision: Number(box.dataset.revision),
          decision: box.dataset.decision,
          reason: box.querySelector('select').value,
        });
        go('/job-checks');
      } catch (e) {
        say(
          e.message === '409'
            ? 'This job changed since you opened the page. Reload it and read it again.'
            : 'That decision was refused.',
          true,
        );
      }
    });
  });
  // T-754: the same key touch for an entry of the fill register ("we fill, the person sends").
  document.querySelectorAll('.fill-terms-confirm').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const box = btn.closest('.fill-terms-form');
      try {
        await termsStep('/terms/fill/confirm', {
          system: box.dataset.system,
          entryHash: box.dataset.hash,
          capacity: box.querySelector('.terms-capacity').value,
          evidence: box.querySelector('.terms-evidence').value,
        });
      } catch (e) {
        say(
          'The confirmation was refused. The register may have changed, or this entry is already confirmed.',
          true,
        );
      }
    });
  });
  document.querySelectorAll('.terms-grant').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await termsStep('/terms/grant', {
          target: btn.dataset.target,
          on: btn.dataset.on === 'true',
        });
      } catch (e) {
        say('That change was refused.', true);
      }
    });
  });
  // Invitation codes (T-991): a code is shown once, here, and is in no page the server renders.
  document.querySelector('.invite-create')?.addEventListener('click', async () => {
    try {
      const made = await stepUp('/invites/create', {});
      const out = document.getElementById('invite-code');
      out.textContent = made.code;
      out.hidden = false;
      say('Shown once. It works until ' + made.expiresAt.slice(0, 10) + '. Copy it now.');
    } catch (e) {
      say('No code was made.', true);
    }
  });
  document.querySelectorAll('.invite-cancel').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await stepUp('/invites/cancel', { id: btn.dataset.id });
        go('/invites');
      } catch (e) {
        say('That code was not cancelled. It may be used already.', true);
      }
    });
  });
})();
