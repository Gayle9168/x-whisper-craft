// HMAC helpers shared between the publisher and the n8n webhook contract.
import { createHmac, timingSafeEqual } from "crypto";

export function signPayload(secret: string, postId: string, text: string): string {
  return createHmac("sha256", secret).update(`${postId}.${text}`).digest("hex");
}

export function verifySignature(
  secret: string,
  postId: string,
  text: string,
  signature: string,
): boolean {
  const expected = signPayload(secret, postId, text);
  const a = Buffer.from(signature, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
