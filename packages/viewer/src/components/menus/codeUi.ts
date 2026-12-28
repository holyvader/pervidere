import { type CodeUi, codeUi } from "../../lib/codeUi.ts";
import { breakMenu } from "../contracts/contractsMenu.tsx";
import { codeStripMenu } from "../coverage/coverageMenus.tsx";
import { debugHover } from "../debug/valueTreeDom.ts";
import { failureMenu, gutterMenu } from "../tests/testsMenu.tsx";

// the blame menus load on first use: they reach dialogs, the Git log and Claude, which import the editor's modules
const blame = () => import("../blame/blameMenus.tsx");

/** The editor's menus and value card, handed to lib/codeUi.ts (App imports this file). */
Object.assign(codeUi, {
  coverageStrip: codeStripMenu,
  testMarker: gutterMenu,
  testFailure: failureMenu,
  contractBreak: breakMenu,
  blameBlock: async (p) => (await blame()).blockMenu(p),
  lineNumber: async (p) => (await blame()).lineNumberMenu(p),
  debugHover,
} satisfies CodeUi);
