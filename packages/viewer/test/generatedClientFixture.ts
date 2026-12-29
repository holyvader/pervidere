/**
 * A front end whose requests go through a client made by openapi-generator (typescript-fetch): each method
 * hands `{ path, method }` to the runtime's `request`, which sends it with a fetch function given in a
 * configuration object. Written as the generator writes it (two versions of how a path is filled in).
 */
const RUNTIME = `
export const BASE_PATH = "http://localhost".replace(/\\/+$/, "");
export type FetchAPI = WindowOrWorkerGlobalScope['fetch'];
export interface ConfigurationParameters { basePath?: string; fetchApi?: FetchAPI; queryParamsStringify?: (params: any) => string; headers?: Record<string, string>; }
export class Configuration {
  constructor(private configuration: ConfigurationParameters = {}) {}
  get basePath(): string {
    return this.configuration.basePath != null ? this.configuration.basePath : BASE_PATH;
  }
  get fetchApi(): FetchAPI | undefined {
    return this.configuration.fetchApi;
  }
  get queryParamsStringify(): (params: any) => string {
    return this.configuration.queryParamsStringify || querystring;
  }
}
export const DefaultConfig = new Configuration();
export interface RequestOpts { path: string; method: string; headers: Record<string, string>; query?: any; body?: any; }
export class BaseAPI {
  constructor(protected configuration = DefaultConfig) {}
  protected async request(context: RequestOpts, initOverrides?: RequestInit): Promise<Response> {
    const { url, init } = await this.createFetchParams(context, initOverrides);
    const response = await this.fetchApi(url, init);
    if (response && (response.status >= 200 && response.status < 300)) {
      return response;
    }
    throw new ResponseError(response, 'Response returned an error code');
  }
  private async createFetchParams(context: RequestOpts, initOverrides?: RequestInit) {
    let url = this.configuration.basePath + context.path;
    if (context.query !== undefined && Object.keys(context.query).length !== 0) {
      url += '?' + this.configuration.queryParamsStringify(context.query);
    }
    const init: RequestInit = { method: context.method, headers: context.headers, body: context.body, ...initOverrides };
    return { url, init };
  }
  private fetchApi = async (url: string, init: RequestInit) => {
    let response: Response | undefined = undefined;
    try {
      response = await (this.configuration.fetchApi || fetch)(url, init);
    } catch (e) {
      throw new FetchError(e as Error, 'The request failed and the interceptors did not return an alternative response');
    }
    return response;
  }
}
export class ResponseError extends Error { constructor(public response: Response, msg?: string) { super(msg); } }
export class FetchError extends Error { constructor(public cause: Error, msg?: string) { super(msg); } }
export class JSONApiResponse<T> { constructor(public raw: Response, private transformer: (json: any) => T = (json: any) => json) {} async value(): Promise<T> { return this.transformer(await this.raw.json()); } }
export class VoidApiResponse { constructor(public raw: Response) {} async value(): Promise<void> { return undefined; } }
export function querystring(params: any, prefix: string = ''): string {
  return Object.keys(params).map(key => querystringSingleKey(key, params[key], prefix)).filter(part => part.length > 0).join('&');
}
function querystringSingleKey(key: string, value: any, keyPrefix: string = ''): string {
  return \`\${encodeURIComponent(keyPrefix + key)}=\${encodeURIComponent(String(value))}\`;
}
`;

const BOOKING_API = `
import * as runtime from '../runtime';
export interface GetBookingRequest { id: string; currency?: string; }
export interface CancelBookingRequest { id: string; }
export class BookingApi extends runtime.BaseAPI {
  async getBookingRaw(requestParameters: GetBookingRequest, initOverrides?: RequestInit): Promise<runtime.JSONApiResponse<any>> {
    const queryParameters: any = {};
    if (requestParameters['currency'] != null) {
      queryParameters['currency'] = requestParameters['currency'];
    }
    const headerParameters: Record<string, string> = {};
    let urlPath = \`/bookings/{id}\`;
    urlPath = urlPath.replace(\`{\${"id"}}\`, encodeURIComponent(String(requestParameters['id'])));
    const response = await this.request({
      path: urlPath,
      method: 'GET',
      headers: headerParameters,
      query: queryParameters,
    }, initOverrides);
    return new runtime.JSONApiResponse(response);
  }
  async getBooking(requestParameters: GetBookingRequest, initOverrides?: RequestInit): Promise<any> {
    const response = await this.getBookingRaw(requestParameters, initOverrides);
    return await response.value();
  }
  async cancelBookingRaw(requestParameters: CancelBookingRequest, initOverrides?: RequestInit): Promise<runtime.VoidApiResponse> {
    const headerParameters: Record<string, string> = {};
    const response = await this.request({
      path: \`/bookings/{id}/cancel\`.replace(\`{\${"id"}}\`, encodeURIComponent(String(requestParameters.id))),
      method: 'POST',
      headers: headerParameters,
    }, initOverrides);
    return new runtime.VoidApiResponse(response);
  }
  async cancelBooking(requestParameters: CancelBookingRequest, initOverrides?: RequestInit): Promise<void> {
    await this.cancelBookingRaw(requestParameters, initOverrides);
  }
}
`;

const PAYMENT_API = `
import * as runtime from '../runtime';
export class PaymentApi extends runtime.BaseAPI {
  async listPaymentsRaw(initOverrides?: RequestInit): Promise<runtime.JSONApiResponse<any>> {
    const response = await this.request({ path: \`/payments\`, method: 'GET', headers: {}, query: {} }, initOverrides);
    return new runtime.JSONApiResponse(response);
  }
  async listPayments(initOverrides?: RequestInit): Promise<any> {
    const response = await this.listPaymentsRaw(initOverrides);
    return await response.value();
  }
}
`;

const CLIENT = `
import { BookingApi } from './generated/apis/BookingApi';
import { PaymentApi } from './generated/apis/PaymentApi';
import { Configuration, querystring } from './generated/runtime';
import { fetchWithTimeout } from './fetchWithTimeout';

export class CustomerAccountApiService {
  private static async initialize({ token, withoutAuthorization = false }: { token?: string; withoutAuthorization?: boolean }) {
    const configuration = new Configuration({
      basePath: process.env.CUSTOMER_ACCOUNT_API_URL,
      fetchApi: (input, init) => fetchWithTimeout(10000, input, init),
      queryParamsStringify: (params) => querystring(params),
      headers: withoutAuthorization ? {} : { Authorization: \`Bearer \${token}\` },
    });
    return { bookingApi: new BookingApi(configuration), paymentApi: new PaymentApi(configuration) };
  }
  private static async one() {
    return new PaymentApi(new Configuration({ fetchApi: (input, init) => fetchWithTimeout(10000, input, init) }));
  }
  static async getBooking(params: { id: string }, currency?: string) {
    const { bookingApi } = await CustomerAccountApiService.initialize({ token: 'x' });
    return bookingApi.getBooking({ id: params.id, currency });
  }
  static async cancel(id: string) {
    const apis = await this.initialize({});
    return apis.bookingApi.cancelBooking({ id });
  }
  static async payments() {
    const api = await CustomerAccountApiService.one();
    return api.listPayments();
  }
}
`;

const FETCH = `
export class CustomerAccountApiTimeoutError extends Error {}
export async function fetchWithTimeout(timeout: number, input: RequestInfo | URL, init?: RequestInit) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch {
    throw new CustomerAccountApiTimeoutError();
  } finally {
    clearTimeout(timer);
  }
}
`;

export const GENERATED_CLIENT_FILES: Record<string, string> = {
  "package.json": `{ "name": "shop-front", "dependencies": { "react": "19.0.0" } }`,
  "src/services/customer/generated/runtime.ts": RUNTIME,
  "src/services/customer/generated/apis/BookingApi.ts": BOOKING_API,
  "src/services/customer/generated/apis/PaymentApi.ts": PAYMENT_API,
  "src/services/customer/client.ts": CLIENT,
  "src/services/customer/fetchWithTimeout.ts": FETCH,
  "src/services/booking.ts": [
    "import { CustomerAccountApiService } from './customer/client';",
    "export async function fetchBooking(id: string, currency?: string) { return CustomerAccountApiService.getBooking({ id }, currency); }",
    "export async function cancelBooking(id: string) { return CustomerAccountApiService.cancel(id); }",
    "export async function listPayments() { return CustomerAccountApiService.payments(); }",
  ].join("\n"),
  "src/pages/booking.tsx": [
    "import { fetchBooking, cancelBooking, listPayments } from '../services/booking';",
    "export default async function Page(props: { id: string }) {",
    "  const booking = await fetchBooking(props.id);",
    "  return <div>{booking.id}</div>;",
    "}",
    "export async function Cancel(props: { id: string }) { await cancelBooking(props.id); return <div />; }",
    "export async function Payments() { const p = await listPayments(); return <div>{p.length}</div>; }",
  ].join("\n"),
};
