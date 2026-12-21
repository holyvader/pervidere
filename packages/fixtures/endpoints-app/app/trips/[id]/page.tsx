import { TripService } from "@/lib/api";
import { TripHeader } from "@/components/TripHeader";
import { BookingPanel } from "@/components/BookingPanel";

export default async function TripPage({ params }: { params: { id: string } }) {
  const trip = await TripService.get(params.id);
  return (
    <main>
      <TripHeader trip={trip} />
      <BookingPanel tripId={trip.id} />
    </main>
  );
}
