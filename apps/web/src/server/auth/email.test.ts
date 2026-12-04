import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EmailConfig } from "next-auth/providers";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { emailProviders } from "./config.ts";
import {
  MagicLinkSendFailed,
  MailSinkRefused,
  magicLinkProvider,
  mailTransport,
  sendMagicLink,
  writeToSink,
} from "./email.ts";

// Requirements 1.3 and 1.11 (design §3 "Sign-in screens"): magic links go out through
// Resend's REST API, a failure surfaces as a thrown error (Auth.js then shows EmailSignin),
// and nothing secret reaches the error or the logs. Resend is replaced by a real HTTP server
// on 127.0.0.1 that answers with scripted statuses; sendMagicLink itself is the real code.

const EMAIL = "Writer.Person@Example.com";
const TOKEN = "f3c1d2e4a5b6c7d8e9f00112233445566778899aabbccddeeff0011223344556";
const API_KEY = "re_test_key_0123456789abcdef";
const FROM = "Inkwise <hello@mail.inkwise.io>";
const URL_ = `http://localhost:3000/api/auth/callback/resend?token=${TOKEN}&email=${encodeURIComponent(EMAIL)}`;

interface Received {
  method: string | undefined;
  path: string | undefined;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
}

let server: Server;
let endpoint: string;
let script: number[] = [];
let received: Received[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
    req.on("end", () => {
      received.push({
        method: req.method,
        path: req.url,
        headers: req.headers,
        body: JSON.parse(raw) as Record<string, unknown>,
      });
      const status = script.shift() ?? 500;
      res.writeHead(status, { "content-type": "application/json" });
      // Resend's error bodies echo the request; the error we throw must not.
      res.end(
        status < 300
          ? JSON.stringify({ id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" })
          : JSON.stringify({ name: "internal_server_error", message: `failed for ${EMAIL}` }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/emails`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

afterEach(() => {
  script = [];
  received = [];
});

function params() {
  return {
    identifier: EMAIL,
    url: URL_,
    token: TOKEN,
    expires: new Date(Date.now() + 15 * 60 * 1000),
    provider: { apiKey: API_KEY, from: FROM },
  };
}

function capture() {
  const lines: string[] = [];
  return { lines, sink: (line: string) => void lines.push(line) };
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

describe("sendMagicLink", () => {
  it("posts the link to Resend once on success, with the bearer key and the idempotency key", async () => {
    script = [200];
    const log = capture();
    await sendMagicLink(params(), { endpoint, retryDelayMs: 0, logSink: log.sink });

    expect(received).toHaveLength(1);
    const [req] = received;
    expect(req!.method).toBe("POST");
    expect(req!.path).toBe("/emails");
    expect(req!.headers.authorization).toBe(`Bearer ${API_KEY}`);
    expect(req!.headers["idempotency-key"]).toBe(`magic-link/${sha256(TOKEN)}`);
    expect(req!.headers["content-type"]).toBe("application/json");
    expect(req!.body.from).toBe(FROM);
    expect(req!.body.to).toBe(EMAIL);
    expect(typeof req!.body.subject).toBe("string");
    expect(req!.body.text).toContain(URL_);
    expect(req!.body.text).toContain("15 minutes");
    // The HTML escapes the URL's `&` and carries no tracking pixel or remote image.
    expect(req!.body.html).toContain(URL_.replaceAll("&", "&amp;"));
    expect(req!.body.html).toContain("15 minutes");
    expect(req!.body.html).not.toMatch(/<img/i);

    expect(log.lines.map((l) => JSON.parse(l) as Record<string, unknown>)).toEqual([
      { severity: "INFO", msg: "sign_in", code: "magic_link_sent", http_status: 200 },
    ]);
  });

  it("retries once after a 500 and succeeds on the 200", async () => {
    script = [500, 200];
    await sendMagicLink(params(), { endpoint, retryDelayMs: 0, logSink: () => {} });
    expect(received).toHaveLength(2);
  });

  it("retries once after a 429", async () => {
    script = [429, 200];
    await sendMagicLink(params(), { endpoint, retryDelayMs: 0, logSink: () => {} });
    expect(received).toHaveLength(2);
  });

  it("repeats the same idempotency key and body on the retry", async () => {
    script = [503, 200];
    await sendMagicLink(params(), { endpoint, retryDelayMs: 0, logSink: () => {} });
    expect(received).toHaveLength(2);
    expect(received[1]!.headers["idempotency-key"]).toBe(received[0]!.headers["idempotency-key"]);
    expect(received[1]!.headers["idempotency-key"]).toBe(`magic-link/${sha256(TOKEN)}`);
    expect(received[1]!.body).toEqual(received[0]!.body);
  });

  it("throws after two 500s, and neither the error nor the logs hold the email, token or key", async () => {
    script = [500, 500];
    const log = capture();
    const err = await sendMagicLink(params(), {
      endpoint,
      retryDelayMs: 0,
      logSink: log.sink,
    }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(received).toHaveLength(2);
    expect(err).toBeInstanceOf(MagicLinkSendFailed);
    expect((err as MagicLinkSendFailed).code).toBe("resend_500");

    const dumped = [
      String(err),
      (err as Error).message,
      (err as Error).stack ?? "",
      JSON.stringify(err),
      JSON.stringify((err as Error).cause ?? null),
      ...log.lines,
    ].join("\n");
    for (const secret of [EMAIL, EMAIL.toLowerCase(), TOKEN, API_KEY, sha256(TOKEN)]) {
      expect(dumped).not.toContain(secret);
    }
    expect(log.lines.map((l) => JSON.parse(l) as Record<string, unknown>)).toEqual([
      { severity: "ERROR", msg: "sign_in", code: "magic_link_retry", http_status: 500 },
      { severity: "ERROR", msg: "sign_in", code: "magic_link_failed", http_status: 500 },
    ]);
  });

  it("does not retry a 4xx other than 429", async () => {
    script = [422, 200];
    await expect(
      sendMagicLink(params(), { endpoint, retryDelayMs: 0, logSink: () => {} }),
    ).rejects.toMatchObject({ code: "resend_422" });
    expect(received).toHaveLength(1);
  });

  it("throws without calling Resend when no API key is configured", async () => {
    script = [200];
    const p = { ...params(), provider: { from: FROM } };
    await expect(
      sendMagicLink(p, { endpoint, retryDelayMs: 0, logSink: () => {} }),
    ).rejects.toMatchObject({ code: "missing_key" });
    expect(received).toHaveLength(0);
  });
});

describe("mailTransport", () => {
  it("is resend when AUTH_EMAIL_TRANSPORT is unset or resend", () => {
    expect(mailTransport({ INKWISE_ENV: "production" })).toBe("resend");
    expect(mailTransport({ INKWISE_ENV: "staging", AUTH_EMAIL_TRANSPORT: "resend" })).toBe("resend");
    expect(mailTransport({})).toBe("resend");
  });

  it.each(["local", "test"])("allows the sink on INKWISE_ENV=%s", (env) => {
    expect(mailTransport({ INKWISE_ENV: env, AUTH_EMAIL_TRANSPORT: "sink" })).toBe("sink");
  });

  it.each(["staging", "production", undefined])("refuses the sink on INKWISE_ENV=%s", (env) => {
    expect(() => mailTransport({ INKWISE_ENV: env, AUTH_EMAIL_TRANSPORT: "sink" })).toThrow(
      MailSinkRefused,
    );
  });

  it("refuses an unknown transport", () => {
    expect(() => mailTransport({ INKWISE_ENV: "local", AUTH_EMAIL_TRANSPORT: "smtp" })).toThrow(
      MailSinkRefused,
    );
  });

  it.each(["staging", "production"])(
    "makes the Auth.js config refuse to start with the sink on %s",
    (env) => {
      expect(() => emailProviders({ INKWISE_ENV: env, AUTH_EMAIL_TRANSPORT: "sink" })).toThrow(
        MailSinkRefused,
      );
    },
  );
});

describe("the Resend provider", () => {
  it("is wired into the config with a 15-minute link, the configured sender and key", () => {
    const [provider] = emailProviders({
      INKWISE_ENV: "staging",
      AUTH_EMAIL_FROM: FROM,
      AUTH_RESEND_KEY: API_KEY,
    }) as unknown as [EmailConfig & { options: Partial<EmailConfig> }];
    expect(provider.id).toBe("resend");
    expect(provider.type).toBe("email");
    expect(provider.options.maxAge).toBe(15 * 60);
    expect(provider.options.from).toBe(FROM);
    expect(provider.options.apiKey).toBe(API_KEY);
    expect(typeof provider.options.sendVerificationRequest).toBe("function");
  });

  it("builds without an API key, so next build needs none", () => {
    expect(() => magicLinkProvider({})).not.toThrow();
  });
});

describe("the mail sink", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "inkwise-mail-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("writes { to, url } to <sha256(lower-cased email)>.json", async () => {
    const nested = join(dir, "e2e", ".mail");
    await writeToSink(params(), nested);
    const files = await readdir(nested);
    expect(files).toEqual([`${sha256(EMAIL.toLowerCase())}.json`]);
    const body = JSON.parse(await readFile(join(nested, files[0]!), "utf8")) as Record<string, unknown>;
    expect(body.to).toBe(EMAIL.toLowerCase());
    expect(body.url).toBe(URL_);
  });

  it("is the send function when the transport is sink, and never calls Resend", async () => {
    script = [200];
    const sinkDir = join(dir, "via-provider");
    const provider = magicLinkProvider(
      { INKWISE_ENV: "test", AUTH_EMAIL_TRANSPORT: "sink" },
      { sinkDir },
    ) as unknown as { options: Pick<EmailConfig, "sendVerificationRequest"> };
    await provider.options.sendVerificationRequest(
      params() as unknown as Parameters<EmailConfig["sendVerificationRequest"]>[0],
    );
    expect(await readdir(sinkDir)).toEqual([`${sha256(EMAIL.toLowerCase())}.json`]);
    expect(received).toHaveLength(0);
  });
});
