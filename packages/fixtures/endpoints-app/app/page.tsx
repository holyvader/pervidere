import { TripService } from "@/lib/api";

export default async function HomePage() {
  const trips = await TripService.list();
  return (
    <ul>
      {trips.map((t) => (
        <li key={t.id}>
          <a href={`/trips/${t.id}`}>{t.title}</a>
        </li>
      ))}
    </ul>
  );
}
