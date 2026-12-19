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
  const slug = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '');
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
