/**
 * lib/security/agent-key.ts
 * Long-lived device credential for a shop's print agent.
 *
 * Format: `pq_agent_<agentId>.<secret>` — the agentId (a uuid, generated
 * client-side before insert) lets the server look up the exact
 * shop_agents row directly.
 *
 * Storage: 192-bit high-entropy secrets use fast constant-time SHA-256 hashes
 * (`sha256:<64-hex>`) to eliminate per-poll CPU overhead, while still
 * verifying legacy `$2a$`/`$2b$`/`$2y$` bcrypt hashes until owners re-issue keys.
 */

import crypto from "crypto";
import bcrypt from "bcryptjs";

const SHA256_PREFIX = "sha256:";

export function generateAgentId(): string {
  return crypto.randomUUID();
}

export function generateAgentKey(agentId: string): string {
  const secret = crypto.randomBytes(24).toString("hex");
  return `pq_agent_${agentId}.${secret}`;
}

export function parseAgentKey(key: string): { agentId: string; secret: string } | null {
  const match = key.match(
    /^pq_agent_([0-9a-f-]{36})\.([0-9a-f]{48})$/i
  );
  if (!match) return null;
  return { agentId: match[1], secret: match[2] };
}

export async function hashAgentSecret(secret: string): Promise<string> {
  const digest = crypto.createHash("sha256").update(secret, "utf8").digest("hex");
  return `${SHA256_PREFIX}${digest}`;
}

export async function verifyAgentSecret(secret: string, hash: string): Promise<boolean> {
  if (!hash) return false;

  if (hash.startsWith(SHA256_PREFIX)) {
    const expectedHex = hash.slice(SHA256_PREFIX.length);
    if (!/^[0-9a-f]{64}$/i.test(expectedHex)) return false;
    const actualBuf = crypto.createHash("sha256").update(secret, "utf8").digest();
    const expectedBuf = Buffer.from(expectedHex, "hex");
    if (actualBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  }

  // Legacy bcrypt hash support until existing print agents rotate keys cleanly
  return bcrypt.compare(secret, hash);
}
