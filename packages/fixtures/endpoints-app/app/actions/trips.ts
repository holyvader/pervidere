"use server";

import { API_URL } from "@/lib/endpoints";

export async function cancelTrip(tripId: string) {
  await fetch(`${API_URL}/trips/${encodeURIComponent(tripId)}`, { method: "DELETE" });
}
