import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export function useReviews(tripId: string) {
  return useQuery({
    queryKey: ["reviews", tripId],
    queryFn: () => api.get(`/trips/${tripId}/reviews`).then((r) => r.data),
  });
}
