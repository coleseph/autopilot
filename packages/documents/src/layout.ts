/**
 * Resume layout (T-402): turns a validated TailoredResume plus the owner's header into a flat list
 * of single-column blocks. Both renderers draw only these blocks, so the PDF and the DOCX say the
 * same thing and neither can add content (no tables, images, columns or text boxes exist here).
 */
import type { EvidenceKind, TailoredResume } from '@autopilot/core';

export interface ResumeHeader {
  readonly name: string;
  /** Contact lines (email, phone, city, links) as the owner supplied them for this application. */
  readonly contact: readonly string[];
}

export type BlockKind = 'name' | 'contact' | 'heading' | 'role' | 'period' | 'bullet' | 'text';
export interface Block {
  readonly kind: BlockKind;
  readonly text: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatDate(d: string | null): string | null {
  const m = d === null ? null : /^(\d{4})(?:-(\d{2}))?/.exec(d);
  if (!m?.[1]) return null;
  const month = m[2] === undefined ? undefined : MONTHS[Number(m[2]) - 1];
  return month === undefined ? m[1] : `${month} ${m[1]}`;
}

export function period(h: {
  startDate: string | null;
  endDate: string | null;
  isCurrent: boolean;
}): string | null {
  const from = formatDate(h.startDate);
  const to = h.isCurrent ? 'Present' : formatDate(h.endDate);
  if (from === null) return to;
  return to === null ? from : `${from} - ${to}`;
}

/** Characters both fonts can draw: smart punctuation folds to ASCII, anything else printable stays. */
export function plain(s: string): string {
  return (
    s
      .replace(/[\u2018\u2019\u201a]/g, "'")
      .replace(/[\u201c\u201d\u201e]/g, '"')
      .replace(/[\u2013\u2014\u2212]/g, '-')
      .replace(/\u2026/g, '...')
      .replace(/[\u00a0\u2007\u202f]/g, ' ')
      // eslint-disable-next-line no-control-regex -- strips control characters on purpose
      .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
      .replace(/[^\x20-\x7e\u00a1-\u00ff]/g, '?')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/** A project, a course or volunteering is never printed under "Experience" (T-844). */
const SECTION_HEADING: Readonly<Record<EvidenceKind, string>> = {
  role: 'Experience',
  project: 'Projects',
  education: 'Education',
  volunteer: 'Volunteering and activities',
};

export function layoutResume(header: ResumeHeader, doc: TailoredResume): Block[] {
  const out: Block[] = [{ kind: 'name', text: plain(header.name) }];
  const contact = header.contact.map(plain).filter((c) => c !== '');
  if (contact.length > 0) out.push({ kind: 'contact', text: contact.join(' | ') });
  if (doc.summary && doc.summary.text.trim() !== '') {
    out.push({ kind: 'heading', text: 'Summary' }, { kind: 'text', text: plain(doc.summary.text) });
  }
  const sections = doc.sections.filter((s) => s.bullets.length > 0);
  const kindOf = (s: (typeof sections)[number]): EvidenceKind => s.header.kind ?? 'role';
  // One heading per kind, in the order the document brings them: jobs first, then the best match.
  const kinds = [...new Set(sections.map(kindOf))];
  const ordered = kinds.flatMap((k) => sections.filter((s) => kindOf(s) === k));
  let heading: EvidenceKind | null = null;
  for (const s of ordered) {
    if (kindOf(s) !== heading) {
      heading = kindOf(s);
      out.push({ kind: 'heading', text: SECTION_HEADING[heading] });
    }
    const title = [s.header.title, s.header.employer]
      .filter((x): x is string => x !== null && x !== '')
      .map(plain)
      .join(', ');
    out.push({ kind: 'role', text: title });
    const p = period(s.header);
    if (p !== null) out.push({ kind: 'period', text: p });
    for (const b of s.bullets) out.push({ kind: 'bullet', text: plain(b.text) });
  }
  const skills = doc.skills.map(plain).filter((x) => x !== '');
  if (skills.length > 0) {
    out.push({ kind: 'heading', text: 'Skills' }, { kind: 'text', text: skills.join(', ') });
  }
  return out.filter((b) => b.text !== '');
}

/** The text the artifact must carry, one line per block: what round-trip tests compare against. */
export const sourceText = (blocks: readonly Block[]): string =>
  blocks.map((b) => (b.kind === 'bullet' ? `- ${b.text}` : b.text)).join('\n');
