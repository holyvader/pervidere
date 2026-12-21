"use client";

import { TripService } from "@/lib/api";
import { useReviews } from "@/hooks/useReviews";
import { cancelTrip } from "@/app/actions/trips";

export function BookingPanel({ tripId }: { tripId: string }) {
  const reviews = useReviews(tripId);
  async function refresh() {
    await TripService.get(tripId);
  }
  return (
    <section>
      <p>{reviews.data?.length ?? 0} reviews</p>
      <button onClick={() => TripService.book(tripId)}>Book</button>
      <button onClick={refresh}>Refresh</button>
      <form action={() => cancelTrip(tripId)}>
        <button type="submit">Cancel trip</button>
      </form>
    </section>
  );
}
