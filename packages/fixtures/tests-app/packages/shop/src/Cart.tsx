export function Cart({ items }: { items: string[] }) {
  return <ul>{items.length ? items.map((i) => <li key={i}>{i}</li>) : <li>empty</li>}</ul>;
}
