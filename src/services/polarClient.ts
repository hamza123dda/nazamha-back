import { createPolar, webhooks } from "@polar-sh/sdk/2026-10";
import crypto from "crypto";

export interface PolarWebhookHeaders {
  "webhook-id"?: string;
  "webhook-timestamp"?: string;
  "webhook-signature"?: string;
  [key: string]: string | undefined;
}

let mockPolarClient: any = null;

export function setMockPolarClient(mock: any): void {
  mockPolarClient = mock;
}

export function getPolarClient() {
  if (mockPolarClient) {
    return mockPolarClient;
  }

  const accessToken = process.env.POLAR_ACCESS_TOKEN || "";
  const environment = process.env.POLAR_ENVIRONMENT === "sandbox" ? "sandbox" : "production";

  return createPolar({
    accessToken,
    server: environment,
  });
}

/**
 * Validates the raw webhook body using Polar SDK's official validateEvent,
 * with standardwebhooks HMAC SHA-256 verification.
 */
export async function validatePolarWebhook(
  rawBody: Buffer | string,
  headers: PolarWebhookHeaders,
  secretOverride?: string
): Promise<any> {
  const secret = secretOverride || process.env.POLAR_WEBHOOK_SECRET || "";

  if (!secret) {
    throw new Error("POLAR_WEBHOOK_SECRET is not configured");
  }

  const webhookHeaders = {
    "webhook-id": headers["webhook-id"] || headers["Webhook-Id"] || "",
    "webhook-timestamp":
      headers["webhook-timestamp"] || headers["Webhook-Timestamp"] || "",
    "webhook-signature":
      headers["webhook-signature"] || headers["Webhook-Signature"] || "",
  };

  if (
    !webhookHeaders["webhook-id"] ||
    !webhookHeaders["webhook-timestamp"] ||
    !webhookHeaders["webhook-signature"]
  ) {
    throw new webhooks.PolarWebhookVerificationError("Missing required webhook headers");
  }

  try {
    return await webhooks.validateEvent(rawBody, webhookHeaders, secret);
  } catch (err: any) {
    // If the SDK throws PolarWebhookUnknownTypeError, let it bubble or handle unknown event
    if (err instanceof webhooks.PolarWebhookUnknownTypeError) {
      // Re-parse body to still acknowledge receipt of new future event types
      const bodyStr = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
      return JSON.parse(bodyStr);
    }
    throw err;
  }
}

/**
 * Fetch a checkout session from Polar API
 */
export async function fetchPolarCheckout(checkoutId: string): Promise<any | null> {
  if (!checkoutId) return null;
  const client = getPolarClient();
  try {
    const checkout = await client.checkouts.get({ id: checkoutId });
    return checkout;
  } catch (error: any) {
    console.error(`[PolarClient] Error fetching checkout ${checkoutId}:`, error?.message || error);
    return null;
  }
}

/**
 * Fetch a subscription from Polar API
 */
export async function fetchPolarSubscription(subscriptionId: string): Promise<any | null> {
  if (!subscriptionId) return null;
  const client = getPolarClient();
  try {
    const subscription = await client.subscriptions.get({ id: subscriptionId });
    return subscription;
  } catch (error: any) {
    console.error(`[PolarClient] Error fetching subscription ${subscriptionId}:`, error?.message || error);
    return null;
  }
}

/**
 * Utility to generate a valid Standard Webhooks signature header for testing
 */
export function generateTestWebhookHeaders(
  body: string | Buffer,
  secret: string,
  timestampOffsetSec = 0
): { "webhook-id": string; "webhook-timestamp": string; "webhook-signature": string } {
  const webhookId = `msg_${crypto.randomBytes(12).toString("hex")}`;
  const timestamp = Math.floor(Date.now() / 1000) + timestampOffsetSec;
  const bodyStr = typeof body === "string" ? body : body.toString("utf8");

  const toSign = `${webhookId}.${timestamp}.${bodyStr}`;

  // If secret starts with whsec_, decode the base64 part, else use as raw or base64
  let keyBytes: Buffer;
  if (secret.startsWith("whsec_")) {
    keyBytes = Buffer.from(secret.slice(6), "base64");
  } else {
    try {
      keyBytes = Buffer.from(secret, "base64");
    } catch {
      keyBytes = Buffer.from(secret, "utf8");
    }
  }

  const hmac = crypto.createHmac("sha256", keyBytes);
  hmac.update(toSign);
  const signatureBase64 = hmac.digest("base64");

  return {
    "webhook-id": webhookId,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": `v1,${signatureBase64}`,
  };
}
