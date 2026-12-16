export function fee(n: number) {
  return n > 50 ? 0 : 5;
}
export function audit(msg: string) {
  return msg.length;
}
