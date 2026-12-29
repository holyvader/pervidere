import type { SkillDef } from "@pervidere/schema";
import { CONNECT_SKILL } from "./connectSkill.ts";

/*
 * The app's own skill that writes a project's contracts (Bart, 2026-12-27). It is used by the Contracts
 * view's "Write contracts" (contractsDraft.ts) and, as `/write-contracts`, in a conversation with any
 * assistant. A skill of the project's or the user's with the same name takes its place in both.
 */

export const CONTRACT_SKILL_NAME = "write-contracts";

/** The format as the parser reads it (schema/src/contracts.ts); told to a skill of the user's own too. */
export const CONTRACT_FORMAT = `## The format

A contract is a Markdown file in a \`.contracts\` folder inside the folder it is about: \`src/payments/.contracts/processing.md\` is about \`src/payments\`, \`.contracts/rules.md\` about the whole project.

\`\`\`
# Processing a payment
tags: payments

One or two sentences: what this part does, and for whom.

## Requires
PAY-1 the order is confirmed

## Ensures
PAY-2 what is left to pay goes down by exactly the amount charged
  how: the amount is taken off when the provider confirms, not when the customer clicks
  because: a declined card used to leave orders marked as paid
  tickets: SHOP-214, #45

## Always
PAY-3 refunds never add up to more than was paid

## Assumes
PAY-A1 the provider treats a repeated payment number as the same payment
  because: the provider's documentation says so

## Scenario PAY-4 The customer clicks Pay twice
Given an order with 250 PLN left to pay
When the customer pays twice
Then the customer is charged once

## Rules
PAY-R1 the rest of the app uses only the payment service
  outside uses only: payment-service.ts
PAY-R2 no interface code here
  never imports: src/ui, react
PAY-R3 one file talks to the provider
  only provider-client.ts imports: @acme/pay
\`\`\`

- Only these headings are read: Requires (true before), Ensures (true afterwards), Always (true at every moment), Assumes (taken on trust), Rules (how the code is built), Scenario. Leave out the ones with nothing under them.
- Every line starts with an ID: capitals, a dash, a number (\`PAY-1\`), rules with an R (\`PAY-R1\`), assumptions with an A (\`PAY-A1\`). An ID is used once in the whole project, also across the contracts that are there already.
- Under any line, indented: \`how:\` (how it works, when the line alone doesn't tell), \`because:\` (why it is so; an assumption needs one) and \`tickets:\` (where it was decided: \`SHOP-214\`, \`#45\` or a web address, with commas). A long one goes on in the next line, indented.
- \`tags:\` under the title puts the contract in a group in the app, whatever folder it is in; under a line, indented, that line too. One or two that a person would look for (payments, security, reports), the ones the other contracts use when they fit.
- Reasons and tickets are better kept in a file of their own beside the contract, \`why/<the contract's name>.md\`: assistants read the rules every time and the reasons only when they need them, so a reason there may be as long as it takes. Each starts with the line it is about, as it reads now: \`## PAY-2 what is left to pay goes down by exactly the amount charged\`, then why, then \`tickets: SHOP-214\`. When a line changes, look at its reason again and put the new wording in its heading. \`how:\` and what an assumption rests on stay under the line.
- A term or a flow that several lines need is explained in a file of its own, \`concepts/<name>.md\` in the same \`.contracts\` folder.
- A test proves a line when the test's name starts with the line's ID. A rule is proved by its import check, one of the three above, indented under it. Paths are from the contract's folder or the project's root; packages by their name.
- Rules of a folder hold in the folders inside it too: don't write them again there.`;

const BODY = `# Write contracts

A contract says, in words the people who own the product would use, what a part of the app must do and how it must be built. Write the ones this project needs, from what its code shows.

## Find what matters

1. Read the README, the package.json files and any AGENTS.md or CLAUDE.md, then the folders. Read the contracts that are there: they stand, and you add only what they don't say.
2. Pick the folders with a job of their own: money, permissions, data that can be lost, states that follow each other, a boundary other code should respect. A folder of helpers, generated code or plain layout needs no contract. A small project may need one or two, a large one rarely more than eight to begin with.
3. For each, read its code and its tests: the checks before something happens, what is changed afterwards, the errors, the names of the tests, the comments that say why. Look in the git history, if you have it, for the commits that brought these rules: their messages, tickets and pull requests say why. Look at who imports it and what it imports.

## Write only what is true

- One promise a line, short, in business words, in the language the project's own documents use: "a payment can be processed only if the order is confirmed", not "processPayment validates order.status".
- Every line must come from something you read. What you suspect but can't see isn't a line. What the code relies on and can't check itself goes under Assumes, with the reason.
- Say what must hold, not how the code does it today: no function names, no line that breaks with every refactoring.
- The contracts are also where people and assistants look up how the product works and why. Write \`because:\` where the reason isn't plain from the line, and \`tickets:\` where one decided it. Only a reason and a ticket you read somewhere: a commit, a comment, a document, the user's words. A guess that sounds right is worse than no reason.
- A scenario only for a case that is easy to get wrong: the same click twice, a failure halfway, a missing answer.
- A rule only with an import check, and only one the code follows now, or breaks in a place or two that look like mistakes.
- Three to twelve lines a contract. A few that matter beat a list that nobody reads.

${CONTRACT_FORMAT}

Never change a contract that is there, or any code or test, unless the user asks for that. End by saying which lines no test proves yet.`;

export const CONTRACT_SKILL: SkillDef = {
  name: CONTRACT_SKILL_NAME,
  title: "Write contracts",
  description: "Writes a project's contracts: what each part must do, in business words, from its code and tests. Use when asked to write, generate or add contracts.",
  source: "builtin",
  file: "",
  body: BODY,
};
/** The skills the app brings, for every assistant. */
export const BUILTIN_SKILLS: readonly SkillDef[] = [CONTRACT_SKILL, CONNECT_SKILL];
