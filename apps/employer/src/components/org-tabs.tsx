type Tab = 'members' | 'invitations' | 'verification' | 'linked-jobs';

/** Links between an organisation's pages. */
export function OrgTabs({ orgId, current }: { orgId: string; current: Tab }) {
  const tab = (key: Tab, label: string) => (
    <a href={`/orgs/${orgId}/${key}`} {...(current === key ? { 'aria-current': 'page' } : {})}>
      {label}
    </a>
  );
  return (
    <nav aria-label="Organisation" className="ap-cluster">
      {tab('members', 'Members')}
      {tab('invitations', 'Invitations')}
      {tab('verification', 'Verify your company')}
      {tab('linked-jobs', 'Linked jobs')}
    </nav>
  );
}
