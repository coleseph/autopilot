/** Links between an organisation's pages. */
export function OrgTabs({ orgId, current }: { orgId: string; current: 'members' | 'invitations' }) {
  const tab = (key: 'members' | 'invitations', label: string) => (
    <a href={`/orgs/${orgId}/${key}`} {...(current === key ? { 'aria-current': 'page' } : {})}>
      {label}
    </a>
  );
  return (
    <nav aria-label="Organisation" className="ap-cluster">
      {tab('members', 'Members')}
      {tab('invitations', 'Invitations')}
    </nav>
  );
}
