import axios from "axios";
import { API_URL } from "./endpoints";

export const api = axios.create({ baseURL: API_URL });

export interface Trip { id: string; city: string; title: string }

export class TripService {
  static async get(id: string): Promise<Trip> {
    const { data } = await api.get(`/trips/${id}`);
    return data;
  }
  static async list(): Promise<Trip[]> {
    const { data } = await api.get("/trips");
    return data;
  }
  static async book(id: string) {
    return api.post(`/trips/${id}/bookings`);
  }
}
