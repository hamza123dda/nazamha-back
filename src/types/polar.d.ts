declare module "@polar-sh/sdk/2026-10" {
  export interface PolarClientOptions {
    accessToken?: string;
    server?: "production" | "sandbox";
    [key: string]: any;
  }

  export function createPolar(options?: PolarClientOptions): any;
  export function createPolarCore(options?: any): any;

  export namespace webhooks {
    export class PolarWebhookError extends Error {}
    export class PolarWebhookVerificationError extends PolarWebhookError {}
    export class PolarWebhookUnknownTypeError extends PolarWebhookError {
      eventType: string;
      constructor(eventType: string);
    }
    export function validateEvent(
      body: string | Buffer | Uint8Array,
      headers: Record<string, string>,
      secret: string
    ): Promise<any>;
  }

  export const errors: any;
  export const models: any;
}
