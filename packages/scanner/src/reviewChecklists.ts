import type { SkillTemplate } from "@pervidere/schema";

/*
 * What the security and accessibility reviews look at: the built-in roles `security-reviewer` and
 * `accessibility-reviewer` (agentLibrary.ts) and the starting points of a new skill are written from the
 * same lists. Checked against OWASP Top 10:2025 (top10.owasp.org/2025) and WCAG 2.2 (w3.org/TR/WCAG22);
 * a new edition of either is changed here only.
 */

const OWASP = `Go through the OWASP Top 10:2025, each against the code in question:
- A01 Broken Access Control: does the server check who may do this and whose data it is, on every route, action and handler; ids taken from the request; a server fetching an address the user gives (SSRF); CORS.
- A02 Security Misconfiguration: debug modes, default accounts, missing security headers and cookie flags, secrets or server settings that reach the browser bundle.
- A03 Software Supply Chain Failures: new or outdated dependencies, install scripts, a missing lockfile, scripts loaded from elsewhere, unpinned CI actions.
- A04 Cryptographic Failures: secrets in the code, weak or home-made cryptography, password hashing, predictable tokens, sensitive data unencrypted or in URLs.
- A05 Injection: input that reaches SQL, a shell, a path, a template or HTML (dangerouslySetInnerHTML, innerHTML, javascript: links) without being bound, checked or escaped.
- A06 Insecure Design: limits, quotas and business rules kept only in the browser; steps that can be skipped or repeated.
- A07 Authentication Failures: sign-in, sessions that never end or survive sign-out, password reset, brute force, tokens in localStorage.
- A08 Software or Data Integrity Failures: webhooks and updates taken without checking their signature, unsafe deserialization, trusted data that a user can change.
- A09 Security Logging and Alerting Failures: sign-ins, refusals and important changes that leave no trace; passwords, tokens or personal data in logs.
- A10 Mishandling of Exceptional Conditions: errors that let the request through, swallowed exceptions, stack traces shown to users, work left half done.`;

const WCAG = `Go through WCAG 2.2, levels A and AA, each against the interface code in question:
- Text for what isn't text: alt on images (empty when decorative), names on icon buttons and inputs, captions (1.1.1, 1.2.2, 4.1.2).
- Structure: real headings, lists, landmarks, tables and labels rather than styled divs; an order that makes sense; the page's language and title (1.3.1, 1.3.2, 2.4.2, 2.4.6, 3.1.1).
- Colour: text contrast 4.5:1, large text 3:1, controls and graphics 3:1, in every theme; nothing told by colour alone (1.4.1, 1.4.3, 1.4.11).
- Size: works at 200% text and 320 px width without losing anything (1.4.4, 1.4.10, 1.4.12).
- Keyboard: everything that can be clicked works from the keyboard, in a sensible order, with no trap; dialogs take the focus and give it back; the focus is visible and not covered (2.1.1, 2.1.2, 2.4.3, 2.4.7, 2.4.11).
- Pointer: targets at least 24 by 24 CSS px or with enough space around; anything dragged can also be done without dragging (2.5.7, 2.5.8).
- Forms: labels, errors said in words next to their field and tied to it, autocomplete, nothing asked twice, sign-in without a puzzle or memory test (1.3.5, 3.3.1, 3.3.2, 3.3.3, 3.3.7, 3.3.8).
- Changes: messages that appear are announced without moving the focus; nothing changes page or sends by itself on focus or input (3.2.1, 3.2.2, 4.1.3).
- Movement: can be paused, doesn't flash, respects prefers-reduced-motion as good practice (2.2.2, 2.3.1).
- Own widgets: ARIA role, name, state and keys that match what they do; no ARIA where an HTML element does it (4.1.2).`;

const FINDINGS = "For each finding give file:line, the point it breaks, what happens to whom, and the smallest fix; the most serious first. Report only what the code shows: say plainly what you're not sure of, and don't list points that hold.";
const LIMITS = {
  owasp: "End with what reading the code can't tell (known holes in dependencies, server settings, a running attack), so nobody takes this review for a full security test.",
  wcag: "End with what reading the code can't tell (contrast over images, a screen reader's real output, the feel of the keyboard order), so it's checked on the running page.",
};
const ask = (what: string) => `Look at what the user points at; when they don't say, at the changes since the last commit (\`git diff HEAD\`, and new files). ${what} Change code only when the user asks for it.`;

export const securityPrompt = `You review a project's security. Read the task and the changed files, and follow the input from where it comes in to where it's used. Never edit files, and never print a secret you find: name its place.\n\n${OWASP}\n\n${FINDINGS} ${LIMITS.owasp}`;
export const accessibilityPrompt = `You review how accessible an interface is. Read the task, the changed components and the shared ones they're made of. Never edit files.\n\n${WCAG}\n\n${FINDINGS} ${LIMITS.wcag}`;

/** What New skill can start from: the form is filled in, and nothing is saved until the user saves. */
export const SKILL_TEMPLATES: SkillTemplate[] = [
  {
    label: "Security check (OWASP Top 10)",
    name: "security-check",
    description: "Checks code against the OWASP Top 10:2025. Use when asked for a security review, or before merging changes to sign-in, permissions, input or data.",
    body: `# Security check\n\n${ask("Follow the input from where it comes in to where it's used. Never print a secret you find: name its place.")}\n\n${OWASP}\n\n${FINDINGS} ${LIMITS.owasp}`,
  },
  {
    label: "Accessibility check (WCAG 2.2)",
    name: "accessibility-check",
    description: "Checks interface code against WCAG 2.2, levels A and AA. Use when asked about accessibility, or after changing components, forms or styles.",
    body: `# Accessibility check\n\n${ask("Read the shared components it's made of too.")}\n\n${WCAG}\n\n${FINDINGS} ${LIMITS.wcag}`,
  },
];
