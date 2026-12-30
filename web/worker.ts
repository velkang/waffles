import { Keypair, PublicKey } from "@solana/web3.js";
import { mockTokenTransaction } from "./src/raise/mock-tokens";

interface Env {
  ASSETS: Fetcher;
  MEDIA: R2Bucket;
  UPLOAD_LIMIT: RateLimit;
  GENESIS_HASH: string;
  /** Can only mint mock tokens. A JSON list of the key’s bytes. */
  MOCK_MINT_KEY: string;
}
const MAX_IMAGE = 5 * 1024 * 1024;
const MAX_JSON = 100_000;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
async function limitUploads(request: Request, env: Env) {
  const key = request.headers.get("CF-Connecting-IP") ?? "local";
  if (!(await env.UPLOAD_LIMIT.limit({ key })).success)
    throw new HttpError(429, "Too many requests. Try again in a minute.");
}
async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > MAX_JSON) throw new HttpError(413, "Request is too large");
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {}
  throw new HttpError(400, "Expected a JSON object");
}

const signatures: Record<string, (bytes: Uint8Array) => boolean> = {
  "image/png": (b) => b.slice(0, 8).join(",") === "137,80,78,71,13,10,26,10",
  "image/jpeg": (b) => b[0] === 255 && b[1] === 216 && b[2] === 255,
  "image/webp": (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP",
  "image/gif": (b) => /^GIF8[79]a$/.test(ascii(b, 0, 6)),
};
const ascii = (bytes: Uint8Array, from: number, to: number) =>
  new TextDecoder().decode(bytes.slice(from, to));
async function store(
  env: Env,
  request: Request,
  folder: "images" | "metadata",
  body: Uint8Array | string,
  contentType: string,
) {
  const name = `${folder}/${crypto.randomUUID()}`;
  await env.MEDIA.put(name, body, { httpMetadata: { contentType } });
  return json({ url: `${new URL(request.url).origin}/v1/assets/${name}` }, 201);
}
async function uploadImage(request: Request, env: Env) {
  await limitUploads(request, env);
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_IMAGE + 10_000)
    throw new HttpError(413, "Choose an image up to 5 MB");
  const file = (await request.formData()).get("file");
  if (!(file instanceof File) || file.size > MAX_IMAGE || file.size < 12)
    throw new HttpError(400, "Choose an image up to 5 MB");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!signatures[file.type]?.(bytes))
    throw new HttpError(400, "Image contents do not match the declared format");
  return store(env, request, "images", bytes, file.type);
}
async function saveMetadata(request: Request, env: Env) {
  await limitUploads(request, env);
  const data = await readJson(request);
  const text = (field: string, max: number, required = true) => {
    const value = data[field];
    if (
      typeof value !== "string" ||
      value.length > max ||
      (required && !value.trim())
    )
      throw new HttpError(400, `Check the ${field} field`);
    return value.trim();
  };
  const metadata = {
    name: text("name", 32),
    symbol: text("symbol", 10),
    description: text("description", 280),
    image: text("image", 300, false),
  };
  return store(
    env,
    request,
    "metadata",
    JSON.stringify(metadata),
    "application/json",
  );
}
async function asset(name: string, env: Env) {
  const object = /^(images|metadata)\/[a-zA-Z0-9-]+$/.test(name)
    ? await env.MEDIA.get(name)
    : null;
  if (!object) throw new HttpError(404, "Not found");
  const headers = new Headers({
    "Cache-Control": "public, max-age=31536000, immutable",
    "Access-Control-Allow-Origin": "*",
    "X-Content-Type-Options": "nosniff",
    ETag: object.httpEtag,
  });
  object.writeHttpMetadata(headers);
  return new Response(object.body, { headers });
}
const DRAWS_SHOWN = 30;
/** Published draws, newest first. Only the raffle script can add them. */
async function draws(env: Env) {
  const names: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.MEDIA.list({ prefix: "raffle/", cursor });
    names.push(...page.objects.map(({ key }) => key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  // Week numbers all have the same length, so names sort by week.
  const files = await Promise.all(
    names
      .sort()
      .slice(-DRAWS_SHOWN)
      .reverse()
      .map(async (name) => (await env.MEDIA.get(name))?.text()),
  );
  return new Response(`{"draws":[${files.filter(Boolean).join(",")}]}`, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function mockMinter(env: Env) {
  try {
    return Keypair.fromSecretKey(
      Uint8Array.from(JSON.parse(env.MOCK_MINT_KEY) as number[]),
    );
  } catch {
    // The original error could quote part of the key, so it isn't logged.
    throw new HttpError(503, "Mock tokens aren’t available right now.");
  }
}
/** Approve one wallet's mock tokens. The wallet pays and sends it. */
async function approveMockTokens(request: Request, env: Env) {
  await limitUploads(request, env);
  const data = await readJson(request);
  const address = (field: string) => {
    try {
      return new PublicKey(String(data[field]));
    } catch {
      throw new HttpError(400, `Check the ${field} field`);
    }
  };
  // A blockhash is 32 bytes written the same way as an address.
  const [owner, mint, blockhash] = ["owner", "mint", "blockhash"].map(address);
  const authority = mockMinter(env);
  const transaction = mockTokenTransaction(
    owner,
    mint,
    authority.publicKey,
    blockhash.toBase58(),
  );
  transaction.partialSign(authority);
  const signed = transaction.signatures.find(({ publicKey }) =>
    publicKey.equals(authority.publicKey),
  );
  return json({ signature: [...signed!.signature!] });
}

async function route(request: Request, env: Env) {
  const { pathname } = new URL(request.url);
  if (request.method === "GET") {
    if (pathname === "/v1/config")
      return json({
        network: "devnet",
        genesisHash: env.GENESIS_HASH,
        configured: true,
        upgradeAuthority: null,
      });
    if (pathname === "/v1/raffle/draws") return draws(env);
    if (pathname.startsWith("/v1/assets/"))
      return asset(pathname.slice("/v1/assets/".length), env);
  }
  if (request.method === "POST") {
    if (pathname === "/v1/uploads") return uploadImage(request, env);
    if (pathname === "/v1/metadata") return saveMetadata(request, env);
    if (pathname === "/v1/mock-tokens") return approveMockTokens(request, env);
  }
  if (pathname.startsWith("/v1/")) throw new HttpError(404, "Not found");
  return env.ASSETS.fetch(request);
}
export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (error) {
      if (error instanceof HttpError)
        return json({ error: error.message }, error.status);
      console.error("Request failed", error);
      return json({ error: "Something went wrong. Try again." }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
