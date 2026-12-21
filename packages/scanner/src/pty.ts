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

export function openPty(o: PtyOptions, onData: (text: string) => void, onExit: (code: number | null) => void): Pty {
  // (a character can come in two reads)
  const decoder = new TextDecoder();
  const child = Bun.spawn(o.command, {
    cwd: o.cwd,
    env: o.env,
    terminal: { cols: o.cols, rows: o.rows, name: "xterm-256color", data: (_, d) => onData(decoder.decode(d, { stream: true })) },
  });
  void child.exited.then((code) => {
    // (its last words are read before its end is told)
    setTimeout(() => {
      onExit(child.signalCode ? null : code);
      child.terminal?.close();
    }, 30);
  });
  return {
    pid: child.pid,
    write: (data) => void (child.terminal && !child.terminal.closed && child.terminal.write(data)),
    resize: (cols, rows) => void (child.terminal && !child.terminal.closed && child.terminal.resize(cols, rows)),
  };
}
