/**
 * Blog export for the portfolio site (T-606, consumed by T-605). A pure function from an approved
 * blog draft to a Markdown file with front matter. Posts are exported as drafts: publishing the
 * site is its own approved action.
 */
export interface BlogExportInput {
  readonly title: string;
  readonly body: string;
  readonly date: Date;
}

/** URL-safe file name from the title, with a fixed fallback. */
export function blogSlug(title: string): string {
  // One pass: keep [a-z0-9] runs, join them with single dashes. No dash is ever leading or trailing.
  const words: string[] = [];
  let current = '';
  for (const ch of title.toLowerCase().normalize('NFKD')) {
    if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) current += ch;
    else if (current !== '') {
      words.push(current);
      current = '';
    }
  }
  if (current !== '') words.push(current);
  let slug = words.join('-').slice(0, 80);
  while (slug.endsWith('-')) slug = slug.slice(0, -1);
  return slug === '' ? 'post' : slug;
}

export function exportBlogMarkdown(post: BlogExportInput): { path: string; content: string } {
  const day = post.date.toISOString().slice(0, 10);
  // JSON strings are valid YAML scalars, so a title can never break out of the front matter.
  const front = [
    '---',
    `title: ${JSON.stringify(post.title)}`,
    `date: ${day}`,
    'draft: true',
    '---',
  ];
  return {
    path: `posts/${day}-${blogSlug(post.title)}.md`,
    content: `${front.join('\n')}\n\n${post.body.trim()}\n`,
  };
}
