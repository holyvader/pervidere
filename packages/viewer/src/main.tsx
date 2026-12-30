import { syncStorage } from "./lib/storage.ts";

// The desktop app's stored settings first (they live on its server, lib/storage.ts). Stores read their
// settings as their module loads, so everything else is behind this import: nothing but storage.ts
// may be imported above (contract IDE-130, test/startOrder.test.ts).
await syncStorage();
await import("./start.tsx");
