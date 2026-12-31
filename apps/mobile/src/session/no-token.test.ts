/**
 * T-910 part 2, test 3 (acceptance 2): after a sign-in, a refresh and a sign-out, the access
 * token appears nowhere outside the transport's closure, and the refresh token only under its own
 * vault key. Part 2 has no screens yet, so the rendered tree, navigation state and file system
 * scans join this test with the screens (T-910 part 3 and T-911).
 */
import { callRoute, filesGet } from '@autopilot/contracts';
import { FILE_ID } from '@autopilot/app-client/testing';
import { signedIn } from './testing/setup';

describe('T-910 test 3: no token anywhere', () => {
  it('keeps tokens out of logs, console, views, errors and other vault fields (T-910 AC 2)', async () => {
    const consoleOut: string[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      jest.spyOn(console, m).mockImplementation((...args: unknown[]) => {
        consoleOut.push(args.map(String).join(' '));
      }),
    );
    const views: unknown[] = [];
    const errors: string[] = [];
    try {
      const r = await signedIn();
      r.session.subscribe((v) => views.push(v));
      views.push(r.session.view());
      r.api.expireAccess();
      const opts = await r.session.transport.options();
      await callRoute(filesGet, { params: { id: FILE_ID } }, opts);
      r.api.answerCalls(500);
      await callRoute(filesGet, { params: { id: FILE_ID } }, opts).catch((e: unknown) =>
        errors.push(e instanceof Error ? `${e.name} ${e.message} ${String(e.stack)}` : String(e)),
      );
      r.api.answerCalls(null);
      await r.session.signOut();
      views.push(r.session.view());

      const access = r.api.issued.access;
      const refresh = r.api.issued.refresh;
      expect(access.length).toBeGreaterThanOrEqual(2);
      expect(refresh.length).toBeGreaterThanOrEqual(2);
      const places: Record<string, string> = {
        logger: r.ports.logged.join('\n'),
        console: consoleOut.join('\n'),
        views: JSON.stringify(views),
        errors: errors.join('\n'),
        vaultOtherFields: JSON.stringify(
          r.ports.vault.writes.map((w) =>
            Object.entries(w).filter(([key]) => key !== 'refreshToken'),
          ),
        ),
        opened: JSON.stringify(r.ports.browser.opened),
        // Every URL the phone sent a request to (tokens travel only in headers and bodies).
        requestUrls: r.api.sent.map((s) => s.url).join('\n'),
        sessionObject: JSON.stringify(r.session),
      };
      for (const [where, text] of Object.entries(places)) {
        for (const t of [...access, ...refresh])
          expect({ where, leaked: text.includes(t) }).toEqual({ where, leaked: false });
        expect({ where, jwt: /eyJ[\w-]+\.[\w-]+/u.test(text) }).toEqual({ where, jwt: false });
        expect({ where, mrt: text.includes('ap_mrt_') }).toEqual({ where, mrt: false });
      }
      // The refresh token is under its own key, and only the current one is held.
      expect(r.ports.vault.writes.map((w) => w.refreshToken)).toEqual(
        expect.arrayContaining([refresh[0], refresh[1]]),
      );
      expect(r.ports.vault.peek()).toBeNull();
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});
