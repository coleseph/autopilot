/** "just now", "5 min ago", "3 h ago", "2 d ago": how old cached data is, for the old-data banner. */
export function formatAge(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes.toString()} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours.toString()} h ago`;
  return `${Math.floor(hours / 24).toString()} d ago`;
}
