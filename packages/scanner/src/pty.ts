/*
 * A shell in a pseudo-terminal, through Bun's own (`Bun.spawn({ terminal })`): no native module to
 * build or ship. Used in-process by the app's server (Bun) and by terminalHost.ts for the dev server
 * (Vite runs on Node, which has none).
 */

export interface PtyOptions {
  command: string[];
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
}
export interface Pty {
  pid: number;
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
}

/** What a pseudo-terminal tells. */
export interface PtyEvents {
  data: (text: string) => void;
  exit: (code: number | null) => void;
  /** Nothing was printed for a moment. `keys`: the program reads each key itself, not whole lines. */
  quiet?: (keys: boolean) => void;
}

/** Long enough that a spinner (80 ms a frame) or a prompt being drawn isn't quiet. */
const QUIET_MS = 300;
/** termios' ICANON (line mode) in the local flags. */
const LINE_MODE = process.platform === "linux" ? 0x2 : 0x100;

export function openPty(o: PtyOptions, on: PtyEvents): Pty {
  // (a character can come in two reads)
  const decoder = new TextDecoder();
  let last = 0;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  const child = Bun.spawn(o.command, {
    cwd: o.cwd,
    env: o.env,
    terminal: { cols: o.cols, rows: o.rows, name: "xterm-256color", data: (_, d) => {
        last = Date.now();
        clearTimeout(quiet);
        if (on.quiet) quiet = setTimeout(() => child.terminal && !child.terminal.closed && on.quiet!(!(child.terminal.localFlags & LINE_MODE)), QUIET_MS);
        on.data(decoder.decode(d, { stream: true }));
      },
    },
  });
  void child.exited.then((code) => {
    // its last words are read before its end is told: until none came for a moment (what it left running may print on)
    const ended = Date.now();
    const done = () => {
      if (Date.now() - last < 30 && Date.now() - ended < 1000) return void setTimeout(done, 30);
      clearTimeout(quiet);
      on.exit(child.signalCode ? null : code);
      child.terminal?.close();
    };
    setTimeout(done, 30);
  });
  return {
    pid: child.pid,
    write: (data) => void (child.terminal && !child.terminal.closed && child.terminal.write(data)),
    resize: (cols, rows) => void (child.terminal && !child.terminal.closed && child.terminal.resize(cols, rows)),
  };
}
