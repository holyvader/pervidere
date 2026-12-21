import { getForecast } from "@/lib/weather";
import type { Trip } from "@/lib/api";

export async function TripHeader({ trip }: { trip: Trip }) {
  const forecast = await getForecast(trip.city);
  return (
    <header>
      <h1>{trip.title}</h1>
      <p>{forecast.summary}</p>
    </header>
  );
}
