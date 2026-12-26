/** The top of every signed-in page: the product name and a sign-out button (POST only). */
export function EmployerHeader({ email }: { email: string }) {
  return (
    <header className="ap-cluster">
      <a href="/">Autopilot for employers</a>
      <span>{email}</span>
      <form method="post" action="/auth/logout">
        <button type="submit">Sign out</button>
      </form>
    </header>
  );
}
