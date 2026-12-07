import { createHash } from "node:crypto";

// SHA-256 fingerprints of retired Supabase project refs. The checker compares
// the bare ref, the `<ref>.supabase.co` host, and the https origin. Entries
// are deduped. The identifiers themselves are not stored.
const retiredFingerprints = new Set([
  "10540b891a5a8f9aeef7eb23bcb73d0422e1f4f708a9f45304431aecd3f219c6",
  "265afc9471f195d5181712288eb626df4442fb5da01e350cdcf6961bc7713f9f",
  "3366c5faab2d13881828a4fc40fc3bea5d42c78380a8a5c1b2822affcb4b96a8",
  "001a46ee5ff288dd482afeb23bbf3c40a2ac749828340c0f9797f134972b4c41",
  "34295e30626dbbb51d107726495e02df9c04873b8cf03aba2089499554b5303f",
  "770e5c8e323cfb90bffbbb5b0c1833061cb6f11605ea62d3423899bfc52fb246",
  "5707c7bd5001c0ffeba1aeb5b76aef58a9b9a997f4f1a8f863edb100e7123f3f",
  "d112df579398b27f3d1e3f79be6ebe969150c8b1d7a85d30c4fb5ac44671b85a",
  "d0e835eab0ce1e2dbabad2826384ebbc245936416e83d6d694da35274ab32e40",
]);

function fingerprint(value) {
  return createHash("sha256").update(value).digest("hex");
}

function pieces(value) {
  const raw = String(value).trim().toLowerCase();
  const found = new Set([raw]);
  for (const part of raw.split(/[^a-z0-9.]+/)) {
    if (/^[a-z0-9]{20}$/.test(part)) found.add(part);
    if (part.endsWith(".supabase.co")) {
      found.add(part);
      const label = part.slice(0, -".supabase.co".length);
      if (/^[a-z0-9]{20}$/.test(label)) found.add(label);
    }
  }
  try {
    const url = new URL(raw);
    found.add(url.origin);
    found.add(url.hostname);
    const label = url.hostname.split(".")[0];
    if (/^[a-z0-9]{20}$/.test(label) && url.hostname === `${label}.supabase.co`) found.add(label);
  } catch { /* The value is not a URL. */ }
  return found;
}

/** @param {string} value */
export function identifierIsRetired(value) {
  if (!value) return false;
  for (const piece of pieces(value)) {
    if (retiredFingerprints.has(fingerprint(piece))) return true;
  }
  return false;
}

/** @param {NodeJS.ProcessEnv} env */
export function assertNoRetiredIdentifier(env) {
  for (const value of Object.values(env)) {
    if (value && identifierIsRetired(value)) {
      throw new Error("Our Little Health deployment: an original deployment identifier cannot be used.");
    }
  }
}

export { retiredFingerprints };
