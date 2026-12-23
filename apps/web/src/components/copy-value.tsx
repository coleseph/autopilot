'use client';

import { Button } from '@autopilot/ui';
import { useEffect, useState } from 'react';
import { CLIPBOARD_NOTE, REVEAL_CLEAR_MS } from '../lib/copy-sheet-view.js';

interface CopyProps {
  readonly label: string;
  readonly value: string;
}

/** Copies one answer on a tap only (never on load), then says where it went. */
export function CopyButton({ label, value }: CopyProps) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <Button
        type="button"
        onClick={() => {
          void navigator.clipboard.writeText(value).then(() => {
            setCopied(true);
          });
        }}
      >
        Copy {label}
      </Button>
      <span role="status">{copied ? ' Copied.' : ''}</span>
    </>
  );
}

/**
 * A shown sensitive answer (T-732 §4): held in component state only, cleared after two minutes or
 * when the page is left, copied only on a tap, with a "Clear clipboard" that writes an empty
 * string. Browsers cannot clear the clipboard in the background, so the page says so.
 */
export function RevealedValue({ label, value }: CopyProps) {
  const [shown, setShown] = useState<string | null>(value);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => {
      setShown(null);
    }, REVEAL_CLEAR_MS);
    return () => {
      clearTimeout(t);
    };
  }, []);
  if (shown === null) {
    return <p>Hidden again. Show it once more if you still need it.</p>;
  }
  return (
    <>
      <p>
        <output aria-label={label}>{shown}</output>
      </p>
      <p>
        <Button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(shown).then(() => {
              setCopied(true);
            });
          }}
        >
          Copy {label}
        </Button>{' '}
        <Button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText('').then(() => {
              setCopied(false);
            });
          }}
        >
          Clear clipboard
        </Button>{' '}
        <Button
          type="button"
          onClick={() => {
            setShown(null);
          }}
        >
          Hide
        </Button>
      </p>
      <p role="status">{copied ? CLIPBOARD_NOTE : ''}</p>
    </>
  );
}
