/*
 * On a Mac the windows the app draws have no title bar of the system's (it is white or grey, never the
 * theme's): the red, yellow and green buttons stand in the app's own bar, and the window is moved by it.
 * Pure, no `require("electron")`: how such a window is made, and what its page is told. The page's side
 * is viewer components/titleBar.css (and loading/index.html). Tested in test/titleBar.test.ts.
 */

/** The bar the buttons stand in, px high: the top bar (Toolbar.tsx), and the strip over the live preview's window. */
const BAR = { app: 38, preview: 32 };
/** The buttons are 14 px high, and this far from the window's left edge. */
const LIGHT = 14;
const LEFT = 12;
/** On the page's <body> while the buttons are over it (not in full screen: they go); its value is the bar. */
const MARK = "data-window-buttons";

/** The window's options: none off the Mac, where the system's bar stays. */
const titleBarOptions = (bar, platform) => (platform === "darwin" ? { titleBarStyle: "hidden", trafficLightPosition: { x: LEFT, y: (BAR[bar] - LIGHT) / 2 } } : {});

/** The one expression the page is told with. */
const markScript = (bar, over) => `document.body && document.body.${over ? `setAttribute("${MARK}", "${bar}")` : `removeAttribute("${MARK}")`}`;

/** Keeps the page told: on every page the window loads (`isOurs`: the app's own only), and in and out of full screen. */
function followTitleBar(win, bar, platform, isOurs) {
  if (platform !== "darwin") return;
  const wc = win.webContents;
  const tell = () => {
    if (!win.isDestroyed() && isOurs(wc.getURL())) wc.executeJavaScript(markScript(bar, !win.isFullScreen())).catch(() => {});
  };
  wc.on("dom-ready", tell);
  win.on("enter-full-screen", tell);
  win.on("leave-full-screen", tell);
}

module.exports = { BAR, MARK, titleBarOptions, markScript, followTitleBar };
