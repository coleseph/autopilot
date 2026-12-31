type Tab = 'jobs' | 'members' | 'invitations' | 'verification';

/** Links between an organisation's pages. */
export function OrgTabs({ orgId, current }: { orgId: string; current: Tab }) {
  const tab = (key: Tab, label: string) => (
    <a href={`/orgs/${orgId}/${key}`} {...(current === key ? { 'aria-current': 'page' } : {})}>
      {label}
    </a>
  );
  return (
    <nav aria-label="Organisation" className="ap-cluster">
      {tab('jobs', 'Jobs')}
      {tab('members', 'Members')}
      {tab('invitations', 'Invitations')}
      {tab('verification', 'Verify your company')}
    </nav>
  );
}
