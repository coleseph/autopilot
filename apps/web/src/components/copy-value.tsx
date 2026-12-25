'use client';

import { Button } from '@autopilot/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { failureText } from '../lib/answers-view.js';
import { CLIPBOARD_NOTE, NOT_MANUAL_TEXT, REVEAL_CLEAR_MS } from '../lib/copy-sheet-view.js';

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

export type RevealOutcome =
  { readonly ok: true; readonly value: string } | { readonly ok: false; readonly reason: string };

interface RevealProps {
  readonly label: string;
  /** The server action that reads the value; called only on a tap. */
  readonly reveal: () => Promise<RevealOutcome>;
  /** Where to send the person when the API wants a fresh check that it is them. */
  readonly stepUpHref: string;
  /** Page-specific text for failure reasons the shared failure copy does not know. */
  readonly messages?: Readonly<Record<string, string>>;
}

function Revealed({
  label,
  value,
  copied,
  onCopied,
  onHide,
}: {
  readonly label: string;
  readonly value: string;
  readonly copied: boolean;
  readonly onCopied: (copied: boolean) => void;
  readonly onHide: () => void;
}) {
  return (
    <>
      <p>
        <output aria-label={label}>{value}</output>
      </p>
      <p>
        <Button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(value).then(() => {
              onCopied(true);
            });
          }}
        >
          Copy {label}
        </Button>{' '}
        <Button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText('').then(() => {
              onCopied(false);
            });
          }}
        >
          Clear clipboard
        </Button>{' '}
        <Button type="button" onClick={onHide}>
          Hide
        </Button>
      </p>
      <p role="status">{copied ? CLIPBOARD_NOTE : ''}</p>
    </>
  );
}

/**
 * A hidden answer shown on a tap (T-732 §4). The value comes back from a server action into this
 * component's state only, so it is never in the page's HTML. It is cleared after two minutes or
 * on "Hide", copied only on a tap, and "Clear clipboard" writes an empty string; browsers cannot
 * clear the clipboard in the background, so the page says so.
 */
export function RevealField({ label, reveal, stepUpHref, messages = {} }: RevealProps) {
  const router = useRouter();
  const [value, setValue] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (value === null) return undefined;
    const t = setTimeout(() => {
      setValue(null);
    }, REVEAL_CLEAR_MS);
    return () => {
      clearTimeout(t);
    };
  }, [value]);

  const show = async () => {
    setPending(true);
    setProblem(null);
    const res = await reveal();
    setPending(false);
    if (res.ok) {
      setValue(res.value);
      return;
    }
    if (res.reason === 'step_up_required' || res.reason === 'enroll_factor') {
      router.push(stepUpHref);
      return;
    }
    const known = messages[res.reason] ?? (res.reason === 'not_manual' ? NOT_MANUAL_TEXT : null);
    setProblem(known ?? failureText(res.reason));
  };

  if (value === null) {
    return (
      <>
        {problem === null ? null : <p role="alert">{problem}</p>}
        <Button type="button" pending={pending} onClick={() => void show()}>
          Show {label}
        </Button>
      </>
    );
  }
  return (
    <Revealed
      label={label}
      value={value}
      copied={copied}
      onCopied={setCopied}
      onHide={() => {
        setValue(null);
      }}
    />
  );
}
