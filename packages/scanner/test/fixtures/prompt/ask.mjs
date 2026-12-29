/* Asks as inquirer does (raw keys, the question erased and drawn again at every key, no cursor in a list), without the package. */
import { emitKeypressEvents } from "node:readline";

const { stdin, stdout } = process;
emitKeypressEvents(stdin);
let drawn = 0;
const draw = (text) => {
  stdout.write(`${`\x1b[2K${"\x1b[1A\x1b[2K".repeat(Math.max(0, drawn - 1))}`}\x1b[G${text}`);
  drawn = text.split("\n").length;
};
const ask = (onKey) =>
  new Promise((done) => {
    drawn = 0;
    stdin.setRawMode(true);
    stdin.resume();
    const key = (s, k) => {
      if (k.ctrl && k.name === "c") process.exit(130);
      const answer = onKey(s, k);
      if (answer === undefined) return;
      stdin.off("keypress", key);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write("\n\x1b[?25h");
      done(answer);
    };
    stdin.on("keypress", key);
    onKey("", {});
  });

let name = "";
await ask((s, k) => {
  if (k.name === "return") return draw(`\x1b[32m✔\x1b[39m Project name? \x1b[36m${name}\x1b[39m`), name;
  if (k.name === "backspace") name = name.slice(0, -1);
  else if (s) name += s;
  draw(`\x1b[34m?\x1b[39m \x1b[1mProject name?\x1b[22m ${name}`);
});
const kits = ["react", "vue", "svelte"];
let at = 0;
const kit = await ask((_, k) => {
  if (k.name === "return") return draw(`\x1b[32m✔\x1b[39m Framework? \x1b[36m${kits[at]}\x1b[39m`), kits[at];
  if (k.name === "down") at = Math.min(at + 1, kits.length - 1);
  if (k.name === "up") at = Math.max(at - 1, 0);
  draw(`\x1b[34m?\x1b[39m \x1b[1mFramework?\x1b[22m\n${kits.map((c, i) => (i === at ? `\x1b[36m❯ ${c}\x1b[39m` : `  ${c}`)).join("\n")}\n\n↑↓ navigate • ⏎ select\x1b[?25l`);
});
console.log(`made ${name} with ${kit}`);
