import { pln } from "./money.ts";
import { confirm } from "./orders/order.ts";
import { PayButton } from "./ui/PayButton.tsx";

const order = confirm({ id: "ORD-7", items: [{ name: "Lamp", price: pln(250) }], status: "draft" });

export const App = () => <PayButton order={order} />;
