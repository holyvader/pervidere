/*
 * What a program prints in a terminal, as plain text lines (the Scripts tab's events, a flow's log).
 * Programs redraw: a prompt draws itself again at every key, a spinner twelve times a second. Taken as
 * text only, each drawing would be another copy, so the last lines are kept here with the cursor, and a
 * change to a line already told is told as "drop the last `up` lines, then add this" (schema's addOutput).
 * The screen with its colours is the page's (xterm.js, on the run's own output).
 */

/** Lines a program can still draw over (a terminal's height, with room for a tall one). */
const KEEP_LINES = 100;
// eslint-disable-next-line no-control-regex -- a terminal's control sequences
const PIECES = /\x1b\[([0-?]*)[ -/]*([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[ -/]*[0-~]|[\x00-\x08\x0a-\x1f\x7f]|[^\x00-\x08\x0a-\x1f\x7f]+/g;
/** A sequence that goes on in the next read. */
// eslint-disable-next-line no-control-regex -- as above
const UNFINISHED = /\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?|[PX^_][^\x1b]*\x1b?|[ -/]*)?$/;
/** How a question ends when it's asked with plain text (`Name: `, `Go on? [y/N] `). */
const QUESTION = /[?:>›»❯\])]\s*$/;

export interface Drawn {
  /** The last lines (the one being written too) that `text` takes the place of. */
  up: number;
  text: string;
}

export class ScreenLog {
  private lines = [""];
  private sent = [""];
  private row = 0;
  private col = 0;
  private rest = "";
  private hidden = false;
  /** A full-screen program (an editor, a pager): its screen is no log. */
  private full = false;

  write(data: string): Drawn | undefined {
    let text = this.rest + data;
    const cut = UNFINISHED.exec(text);
    this.rest = cut && cut[0].length < 4000 ? cut[0] : "";
    if (this.rest) text = text.slice(0, -this.rest.length);
    for (const m of text.matchAll(PIECES)) {
      const [piece, args, op] = m;
      if (op !== undefined) this.control(args!, op);
      else if (piece[0] === "\x1b") continue;
      else if (piece === "\r") this.col = 0;
      else if (piece === "\b") this.col = Math.max(0, this.col - 1);
      else if (this.full) continue;
      else if (piece === "\n") this.down();
      else if (piece > "\x1f" || piece[0] === "\t") this.put(piece);
    }
    return this.change();
  }

  /**
   * Whether a program that went quiet waits for the person. `keys`: it reads each key itself (the terminal
   * isn't in line mode), as inquirer and the like do; then a line left open or no cursor is a prompt.
   */
  waits(keys: boolean): boolean {
    if (this.full) return true;
    const line = this.lines[this.row]!;
    return keys ? this.hidden || !!line.trim() : QUESTION.test(line);
  }

  private down() {
    this.row++;
    this.col = 0;
    if (this.row === this.lines.length) this.lines.push("");
  }
  private put(s: string) {
    const line = this.lines[this.row]!;
    this.lines[this.row] = this.col === line.length ? line + s : line.slice(0, this.col).padEnd(this.col) + s + line.slice(this.col + s.length);
    this.col += s.length;
  }
  private control(args: string, op: string) {
    if (args[0] === "?") {
      const on = op === "h";
      if (!on && op !== "l") return;
      for (const mode of args.slice(1).split(";")) {
        if (mode === "25") this.hidden = !on;
        else if (mode === "1049" || mode === "1047" || mode === "47") this.full = on;
      }
      return;
    }
    if (this.full) return;
    const n = Number.parseInt(args, 10) || 0;
    const by = Math.max(1, n);
    const line = this.lines[this.row]!;
    if (op === "A" || op === "F") this.row = Math.max(0, this.row - by);
    else if (op === "B" || op === "E") this.row = Math.min(this.lines.length - 1, this.row + by);
    else if (op === "C") this.col += Math.min(by, 1000);
    else if (op === "D") this.col = Math.max(0, this.col - by);
    else if (op === "G") this.col = Math.min(by, 1000) - 1;
    else if (op === "K") this.lines[this.row] = n === 0 ? line.slice(0, this.col) : n === 1 ? " ".repeat(Math.min(this.col, line.length)) + line.slice(this.col) : "";
    else if (op === "J" && n === 0) {
      this.lines[this.row] = line.slice(0, this.col);
      this.lines.length = this.row + 1;
    } else if (op === "H" || op === "f") {
      // a screen drawn from the top (a dev server that cleared it): a log goes on below what it has
      this.row = this.lines.length - 1;
      if (this.lines[this.row]) this.down();
      this.col = 0;
    }
    if (op === "E" || op === "F") this.col = 0;
  }

  /** What changed since the last time, and the oldest lines let go. */
  private change(): Drawn | undefined {
    const { lines, sent } = this;
    // nothing left on the lines under the cursor: they aren't there
    while (lines.length - 1 > this.row && !lines.at(-1)) lines.pop();
    let same = 0;
    while (same < sent.length && same < lines.length && sent[same] === lines[same]) same++;
    let told: Drawn | undefined;
    const last = sent.length - 1;
    if (same === last && lines[last]?.startsWith(sent[last]!)) told = { up: 0, text: [lines[last].slice(sent[last]!.length), ...lines.slice(last + 1)].join("\n") };
    else if (same === sent.length && lines.length > sent.length) told = { up: 0, text: `\n${lines.slice(same).join("\n")}` };
    else if (same < sent.length) {
      // (lines gone from the end: the one before them is told again, so no line break is left over)
      const from = same === lines.length ? same - 1 : same;
      told = { up: sent.length - from, text: lines.slice(from).join("\n") };
    }
    const old = Math.min(this.row, lines.length - KEEP_LINES);
    if (old > 0) {
      lines.splice(0, old);
      this.row -= old;
    }
    this.sent = [...lines];
    return told;
  }
}
