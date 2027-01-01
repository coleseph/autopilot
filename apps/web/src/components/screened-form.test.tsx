/** T-741 D11: the shell of a screened form renders its fields and no message before a press. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NOTE_IDLE } from '../lib/experience-notes-view.js';
import { ScreenedForm } from './screened-form.js';

describe('ScreenedForm', () => {
  it('renders its children in a form with a quiet live region', () => {
    const html = renderToStaticMarkup(
      <ScreenedForm action={() => Promise.resolve(NOTE_IDLE)}>
        <textarea name="text" />
      </ScreenedForm>,
    );
    expect(html).toContain('<textarea name="text">');
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('about my work');
  });

  it('posts as a real form before hydration: a server action gives method POST, never a GET', () => {
    // What React's client gives a server action: a marker that the form renders as a POST form.
    const formAction = () => ({
      name: '$ACTION_ID_probe',
      method: 'POST',
      encType: 'multipart/form-data',
      action: '',
      data: null,
    });
    const bound = Object.assign(() => Promise.resolve(NOTE_IDLE), { $$FORM_ACTION: formAction });
    const serverAction = Object.assign(() => Promise.resolve(NOTE_IDLE), {
      $$FORM_ACTION: formAction,
      bind: () => bound,
    });
    const html = renderToStaticMarkup(
      <ScreenedForm action={serverAction}>
        <textarea name="text" />
      </ScreenedForm>,
    );
    const open = /<form[^>]*>/u.exec(html)?.[0] ?? '';
    expect(open).toContain('method="POST"');
    expect(open).not.toMatch(/method="get"/iu);
  });
});
