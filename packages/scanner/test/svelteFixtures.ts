/** A SvelteKit app: golden snapshot, svelte.test.ts and the viewer's svelte test. */
export const SVELTE_FILES: Record<string, string> = {
  "package.json": `{ "name": "sk", "devDependencies": { "svelte": "5", "@sveltejs/kit": "2" } }`,
  "svelte.config.js": `export default {};\n`,
  "src/lib/server/db.ts": `import { PrismaClient } from "@prisma/client";\nexport const prisma = new PrismaClient();\n`,
  "prisma/schema.prisma": `model Item {\n  id Int @id\n  name String\n}\n`,
  "src/lib/api.ts": `export const remove = (id: number) => fetch(\`/api/items/\${id}\`, { method: "DELETE" });\nexport const label = (s: string) => s;\n`,
  "src/lib/Card.svelte": `<script lang="ts">
  import type { Snippet } from "svelte";
  interface Props { title: string; wide?: boolean; header?: Snippet; children: Snippet }
  let { title, wide = false, header, children }: Props = $props();
</script>

<article class:wide>
  {#if header}{@render header()}{:else}<h2>{title}</h2>{/if}
  {@render children()}
</article>
`,
  "src/lib/Old.svelte": `<script>\n  export let size = "md";\n  export let name;\n</script>\n<div><slot name="icon" /><slot /></div>\n`,
  "src/routes/+layout.svelte": `<script lang="ts">\n  let { children } = $props();\n</script>\n<nav><a href="/items">Items</a></nav>\n{@render children()}\n`,
  "src/routes/+layout.server.ts": `export async function load() { return { me: await fetch("https://id.example.com/me") }; }\n`,
  "src/routes/+error.svelte": `<p>!</p>\n`,
  "src/routes/+page.svelte": `<h1>Home</h1>\n`,
  "src/routes/(shop)/items/+page.svelte": `<script module lang="ts">
  export const prerender = false;
</script>

<script lang="ts">
  import { onMount } from "svelte";
  import { goto } from "$app/navigation";
  import Card from "$lib/Card.svelte";
  import Old from "$lib/Old.svelte";
  import { label, remove } from "$lib/api";
  let { data }: { data: { items: { id: number; name: string }[] } } = $props();
  let open = $state(false);
  async function refresh() { await fetch("/api/items"); }
  function drop(id: number) { remove(id); goto("/items/" + id); }
  onMount(refresh);
</script>

{#each data.items as { id, name }, i (id)}
  <Card title={label(name)}>
    {#snippet header()}<b>{name}</b>{/snippet}
    <button onclick={() => drop(id)}>x</button>
    <a href="/items/{id}">more</a>
  </Card>
{:else}
  <p>None</p>
{/each}
{#await refresh()}
  <i>…</i>
{:then}
  <Old name="x"><b slot="icon" /></Old>
{/await}
`,
  "src/routes/(shop)/items/+page.server.ts": `import { prisma } from "$lib/server/db";
export const load = async () => ({ items: await prisma.item.findMany({ select: { id: true, name: true } }) });
export const actions = {
  add: async () => { await prisma.item.create({ data: { name: "x" } }); },
};
`,
  "src/routes/(shop)/items/[id=integer]/+page.svelte": `<p>One</p>\n`,
  "src/routes/api/items/+server.ts": `import { prisma } from "$lib/server/db";\nexport async function GET() { return Response.json(await prisma.item.findMany()); }\n`,
  "src/routes/api/items/[id]/+server.ts": `export async function DELETE() { return new Response(); }\n`,
};
