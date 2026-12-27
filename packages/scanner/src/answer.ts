/* What a route answers, for both servers. */

export type Answer = { status: number; body: unknown };

export const err = (status: number, code: string, error: string): Answer => ({ status, body: { error, code } });

export const isAnswer = (x: unknown): x is Answer => !!x && typeof x === "object" && "status" in x;
