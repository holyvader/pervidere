export function Row({ label }: { label: string }) {
  return <li>{label}</li>;
}
export function Badge({ user, items = [], mode }: { user?: { name?: string; admin?: boolean }; items?: string[]; mode?: "a" | "b" }) {
  if (!user) return <span>guest</span>;
  const name = user?.name ?? "anon";
  return (
    <div>
      {user.admin && <b>admin</b>}
      {items.length > 0 ? (
        <ul>
          {items.map((i) => (
            <Row label={i} />
          ))}
        </ul>
      ) : (
        <i>empty</i>
      )}
      {mode === "a" || <em>not a</em>}
      <p>{name}</p>
    </div>
  );
}
