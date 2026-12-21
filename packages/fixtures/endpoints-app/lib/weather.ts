import { WEATHER_URL } from "./endpoints";

export async function getForecast(city: string) {
  const res = await fetch(`${WEATHER_URL}/forecast?city=${city}`);
  return res.json();
}
