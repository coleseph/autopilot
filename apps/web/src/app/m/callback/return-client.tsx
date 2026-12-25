'use client';

/**
 * "Return to the app" (T-902). The code and state are only in this page's fragment: nothing here
 * sends them to a server or shows them. The one link points at this same URL, and a tap on it lets
 * the phone hand it to the app.
 */
import { Button, Card } from '@autopilot/ui';
import { useEffect, useState } from 'react';

export function ReturnToApp() {
  const [href, setHref] = useState<string | null>(null);
  useEffect(() => {
    if (window.location.hash.length > 1) setHref(window.location.href);
  }, []);
  return (
    <Card>
      <h1>Return to the app</h1>
      {href === null ? (
        <p>Go back to the Autopilot app on your phone.</p>
      ) : (
        <>
          <p>You are done here. Go back to the Autopilot app to continue.</p>
          <Button asChild>
            <a href={href} rel="noreferrer">
              Return to the app
            </a>
          </Button>
        </>
      )}
    </Card>
  );
}
