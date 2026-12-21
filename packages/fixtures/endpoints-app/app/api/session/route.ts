import { API_URL } from "@/lib/endpoints";

export async function GET() {
  const res = await fetch(`${API_URL}/me`);
  return Response.json(await res.json());
}
