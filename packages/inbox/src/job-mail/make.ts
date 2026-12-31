/** What a new address looks like (T-1013 section 4.1). Pure, apart from the random bytes passed in. */
import type { Way } from './address.js';

/** 32 characters, so one byte gives one without bias. No `0`, `o`, `1` or `l`: people read these out. */
const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
const APPLICATION_RANDOM = 8;
const FORWARDING_RANDOM = 26;
/** The part before the @ holds 64 characters at most, and a shorter one is easier to read. */
const NAME_MAX = 40;

/** Letters that no Unicode rule takes apart into a plain letter and a mark. */
const PLAIN: Readonly<Record<string, string>> = {
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ø: 'o',
  ð: 'd',
  đ: 'd',
  þ: 'th',
  ł: 'l',
  ı: 'i',
};

/** "José María Núñez" is `jose.maria.nunez`; a name without a plain letter is `mail`. */
function nameInPlainLetters(name: string): string {
  const words = name
    .toLowerCase()
    .replace(/[ßæœøðđþłı]/gu, (c) => PLAIN[c] ?? '')
    .normalize('NFKD')
    .replace(/[\p{M}'’]/gu, '')
    .split(/[^a-z]+/u)
    .filter((w) => w !== '');
  let out = '';
  for (const word of words) {
    const next = out === '' ? word.slice(0, NAME_MAX) : `${out}.${word}`;
    if (next.length > NAME_MAX) break;
    out = next;
  }
  return out === '' ? 'mail' : out;
}

/**
 * The part before the @. An application address is read by people, so it starts with the name on the
 * application. A forwarding address is a secret between us and one mail rule: 130 random bits.
 */
export function newLocalPart(
  way: Way,
  name: string,
  randomBytes: (size: number) => Uint8Array,
): string {
  const size = way === 'application' ? APPLICATION_RANDOM : FORWARDING_RANDOM;
  const random = [...randomBytes(size)].map((b) => ALPHABET.charAt(b % ALPHABET.length)).join('');
  return way === 'application' ? `${nameInPlainLetters(name)}.${random}` : `f-${random}`;
}

/** The person's own address with the tag `jobs`, as ADR-0005 puts it on forms; a tag of theirs goes. */
export function jobsAddress(accountEmail: string): string {
  const at = accountEmail.lastIndexOf('@');
  const local = accountEmail.slice(0, at).split('+')[0] ?? '';
  return `${local}+jobs${accountEmail.slice(at)}`;
}
