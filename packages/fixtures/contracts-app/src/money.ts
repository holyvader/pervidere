/** Money in grosze (1 PLN = 100), so sums are exact. */
export type Money = number;
export const pln = (amount: number): Money => Math.round(amount * 100);
export const show = (m: Money) => `${(m / 100).toFixed(2)} PLN`;
