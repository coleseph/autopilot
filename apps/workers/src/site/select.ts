/**
 * Choosing what goes on the site (T-605 AC 1: only facts the user marks public). Pure: it takes the
 * experience bank view and returns the site's roles and projects. A fact appears only if it is
 * public and not marked never-use; a role header (title, employer, dates) appears only with at
 * least one public fact under it; a project appears only if the user marked the project itself
 * public. Facts a project merely references are not pulled in.
 */
import type { BankView, BankViewItem } from '@autopilot/db';
import type { SiteInput } from './model.js';

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

function part(date: string | null, precision: 'year' | 'month' | null): string | null {
  if (date === null) return null;
  const [y, m] = date.split('-');
  if (y === undefined || !/^\d{4}$/.test(y)) return null;
  if (precision === 'month' && m !== undefined) {
    const name = MONTHS[Number(m) - 1];
    if (name !== undefined) return `${name} ${y}`;
  }
  return y;
}

export function formatPeriod(item: BankViewItem): string | undefined {
  const start = part(item.startDate, item.startPrecision);
  const end = item.isCurrent ? 'Present' : part(item.endDate, item.endPrecision);
  if (start === null && end === null) return undefined;
  return [start ?? '', end ?? ''].filter((s) => s !== '').join(' to ');
}

export function selectPublicContent(bank: BankView): Pick<SiteInput, 'roles' | 'projects'> {
  const publicFacts = bank.facts.filter((f) => f.isPublic && !f.neverUse && f.text.trim() !== '');
  const roles = bank.items
    .filter((i) => i.kind === 'role')
    .map((item) => ({ item, facts: publicFacts.filter((f) => f.itemId === item.id) }))
    .filter(({ facts }) => facts.length > 0)
    .map(({ item, facts }) => ({
      title: item.title,
      ...(item.employer ? { employer: item.employer } : {}),
      ...(formatPeriod(item) === undefined ? {} : { period: formatPeriod(item) as string }),
      highlights: facts.slice(0, 12).map((f) => f.text.trim()),
    }));
  const projects = bank.projects
    .filter((p) => p.isPublic)
    .map((p) => ({
      name: p.name,
      ...(p.description ? { description: p.description } : {}),
      ...(p.url ? { url: p.url } : {}),
    }));
  return { roles, projects };
}
