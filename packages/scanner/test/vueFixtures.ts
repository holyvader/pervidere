/** Vue and Nuxt apps: golden snapshots, vue.test.ts and the viewer's vue test. */
export const VUE_PROJECTS: Record<string, Record<string, string>> = {
  vue: {
    "package.json": `{ "name": "v", "dependencies": { "vue": "3", "vue-router": "4", "pinia": "3" } }`,
    "src/main.ts": `import { createApp } from "vue";\nimport { router } from "./router";\nimport App from "./App.vue";\nimport BaseIcon from "./ui/BaseIcon.vue";\ncreateApp(App).component("BaseIcon", BaseIcon).use(router).mount("#app");\n`,
    "src/router.ts": `import { createRouter, createWebHistory, type RouteRecordRaw } from "vue-router";
import Home from "./pages/Home.vue";
import { signedIn } from "./guards";
const Users = () => import("./pages/Users.vue");
const routes: RouteRecordRaw[] = [
  { path: "/", name: "home", component: Home },
  { path: "/users", component: Users, children: [{ path: "", component: () => import("./pages/UserList.vue") }, { path: ":id(\\\\d+)", name: "user", component: () => import("./pages/User.vue"), beforeEnter: signedIn }] },
  { path: "/old", redirect: "/" },
  { path: "/:pathMatch(.*)*", component: () => import("./pages/Lost.vue") },
];
export const router = createRouter({ history: createWebHistory(), routes });
`,
    "src/guards.ts": `export const signedIn = () => true;\n`,
    "src/api.ts": `export const api = {\n  users: () => fetch("/api/users"),\n  remove: (id: number) => fetch(\`/api/users/\${id}\`, { method: "DELETE" }),\n};\nexport const label = (n: string) => n;\n`,
    "src/stores/cart.ts": `import { defineStore } from "pinia";
export const useCartStore = defineStore("cart", () => {
  const total = 0;
  async function load() { await fetch("/api/cart"); }
  const clear = () => fetch("/api/cart", { method: "DELETE" });
  return { total, load, clear };
});
`,
    "src/stores/prefs.ts": `import { defineStore } from "pinia";\nexport const usePrefsStore = defineStore("prefs", { state: () => ({ dark: false }), getters: { mode: (s) => s.dark }, actions: { async save() { await fetch("/api/prefs", { method: "PUT" }); } } });\n`,
    "src/App.vue": `<script setup lang="ts">\nimport AppShell from "./ui/AppShell.vue";\n</script>\n\n<template>\n  <AppShell title="Shop">\n    <template #header><BaseIcon name="x" /></template>\n    <RouterView />\n  </AppShell>\n</template>\n`,
    "src/ui/AppShell.vue": `<script setup lang="ts">\ndefineProps<{ title: string }>();\n</script>\n<template>\n  <header><slot name="header" />{{ title }}</header>\n  <main><slot /></main>\n</template>\n`,
    "src/ui/BaseIcon.vue": `<script>\nexport default { name: "BaseIcon", props: { name: { type: String, required: true }, size: { type: [String, Number], default: "md" } } };\n</script>\n<template><i :class="name" /></template>\n`,
    "src/ui/user-card.vue": `<template><article><slot /></article></template>\n<style scoped>article { color: red; }</style>\n`,
    "src/pages/Home.vue": `<template>\n  <h1>Home</h1>\n  <router-link :to="{ name: 'user', params: { id: 1 } }">One</router-link>\n  <RouterLink to="/users">All</RouterLink>\n</template>\n`,
    "src/pages/Users.vue": `<template><section><router-view /></section></template>\n`,
    "src/pages/UserList.vue": `<template>
  <p v-if="busy">Loading</p>
  <p v-else-if="!users.length">None</p>
  <ul v-else>
    <UserCard v-for="(user, i) in users" :key="user.id" :class="i" @click="pick(user)">
      {{ label(user.name) }}
      <button @click.stop="() => api.remove(user.id)">x</button>
    </UserCard>
  </ul>
  <component :is="Extra" />
</template>

<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { api, label } from "../api";
import { useCartStore } from "../stores/cart";
import UserCard from "../ui/user-card.vue";
import Extra from "../ui/BaseIcon.vue";

interface User { id: number; name: string }
const props = withDefaults(defineProps<{ busy?: boolean; page: number }>(), { busy: false });
const emit = defineEmits<{ picked: [user: User] }>();
const users = ref<User[]>([]);
const router = useRouter();
const cart = useCartStore();

async function load() {
  users.value = (await api.users()) as never;
  cart.load();
}
function pick(user: User) {
  cart.clear();
  emit("picked", user);
  router.push({ name: "user", params: { id: user.id } });
}
onMounted(load);
</script>
`,
    "src/pages/User.vue": `<script lang="ts">
import { defineComponent } from "vue";
import { api } from "../api";
import UserCard from "../ui/user-card.vue";
export default defineComponent({
  components: { Card: UserCard },
  props: ["id"],
  emits: ["gone"],
  data() { return { open: false }; },
  computed: { heading(): string { return "x"; } },
  created() { this.load(); },
  methods: {
    load() { return api.users(); },
    remove() { api.remove(1); this.$router.push("/users"); },
  },
});
</script>
<template><Card v-if="open" @click="remove">{{ heading }}</Card></template>
`,
    "src/pages/Lost.vue": `<template><p>Lost</p></template>\n`,
  },
  nuxt: {
    "package.json": `{ "name": "n", "dependencies": { "nuxt": "4" } }`,
    "nuxt.config.ts": `export default defineNuxtConfig({});\n`,
    "app/app.vue": `<template><NuxtLayout><NuxtPage /></NuxtLayout></template>\n`,
    "app/layouts/default.vue": `<template><main><slot /></main></template>\n`,
    "app/components/base/Button.vue": `<template><button><slot /></button></template>\n`,
    "app/components/user/list/UserListItem.vue": `<template><li /></template>\n`,
    "app/composables/useUsers.ts": `export const useUsers = () => useFetch("/api/users");\n`,
    "app/utils/money.ts": `export function money(n: number) { return n + "€"; }\n`,
    "app/pages/index.vue": `<script setup lang="ts">\nconst { data } = useUsers();\n</script>\n<template><BaseButton>{{ money(1) }}</BaseButton><LazyUserListItem v-for="u in data" /><NuxtLink to="/users/1">One</NuxtLink></template>\n`,
    "app/pages/users.vue": `<template><NuxtPage /></template>\n`,
    "app/pages/users/index.vue": `<template><p /></template>\n`,
    "app/pages/users/[id].vue": `<template><p /></template>\n`,
    "app/pages/[[lang]]/about.vue": `<template><p /></template>\n`,
    "app/pages/docs/[...slug].vue": `<template><p /></template>\n`,
    "server/api/users/index.get.ts": `import { prisma } from "../../db";\nexport default defineEventHandler(async () => prisma.user.findMany({ select: { id: true } }));\n`,
    "server/api/users/[id].delete.ts": `export default defineEventHandler(async (event) => { return event; });\n`,
    "server/db.ts": `import { PrismaClient } from "@prisma/client";\nexport const prisma = new PrismaClient();\n`,
    "prisma/schema.prisma": `model User {\n  id Int @id\n  name String\n}\n`,
  },
};
