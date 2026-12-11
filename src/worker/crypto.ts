const encode = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const decode = (value: string) =>
  Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
    c.charCodeAt(0),
  );
const bytes = (value: string) => new TextEncoder().encode(value);

export const randomToken = () =>
  encode(crypto.getRandomValues(new Uint8Array(32)));
export const digest = async (value: string) =>
  encode(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes(value))));
export async function sign(secret: string, purpose: string, value: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    bytes(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return encode(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, bytes(purpose + "\0" + value)),
    ),
  );
}

export async function equal(a: string, b: string) {
  const [left, right] = await Promise.all([digest(a), digest(b)]);
  let difference = 0;
  for (let i = 0; i < left.length; i++)
    difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return difference === 0;
}

async function topicKey(secret: string) {
  const material = await sign(secret, "ntfy-topic-key", "v1");
  return crypto.subtle.importKey("raw", decode(material), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function sealTopic(secret: string, value: string) {
  if (!value) return "";
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await topicKey(secret),
    bytes(value),
  );
  return `${encode(iv)}.${encode(new Uint8Array(cipher))}`;
}

export async function openTopic(secret: string, value: string) {
  if (!value) return "";
  const [iv, data] = value.split(".");
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: decode(iv) },
    await topicKey(secret),
    decode(data),
  );
  return new TextDecoder().decode(plain);
}
