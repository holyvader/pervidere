import { APP_ID } from "@pervidere/schema/legacy";
import type { SecretBackend } from "@pervidere/schema/plugins";

export const KEYCHAIN_SERVICE = `${APP_ID}.plugins`;

export interface SecretStore {
  readonly backend: SecretBackend;
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
}

/** Bun.secrets' shape (bun-types). */
export interface BunSecretsApi {
  get(o: { service: string; name: string }): Promise<string | null>;
  set(o: { service: string; name: string; value: string; allowUnrestrictedAccess?: boolean }): Promise<void>;
  delete(o: { service: string; name: string }): Promise<boolean>;
}
