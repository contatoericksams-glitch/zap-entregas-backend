"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { mountCentral } = require("./central");

const ORIGIN = "https://nave-whatsapp-backend.onrender.com";
const ADMIN = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";

function token() {
  const payload = Buffer.from(JSON.stringify({ session_id: SESSION, sub: ADMIN })).toString("base64url");
  return "aaa." + payload + ".bbb";
}

function query(result) {
  const q = {
    select() { return q; },
    insert() { return q; },
    upsert() { return q; },
    delete() { return q; },
    eq() { return q; },
    limit() { return q; },
    maybeSingle() { return q; },
    abortSignal() { return Promise.resolve(result); },
    then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); },
  };
  return q;
}

async function withServer(run) {
  const audits = [];
  const sessions = [];
  const otpCalls = [];
  const db = {
    from(table) {
      if (table === "app_administrators") return query({ data: [{ user_id: ADMIN }], error: null });
      if (table === "nave_central_login_audit") {
        return {
          insert(row) { audits.push(row); return query({ data: row, error: null }); },
        };
      }
      if (table === "nave_central_sessions") {
        return {
          upsert(row) { sessions.push(row); return query({ data: row, error: null }); },
          delete() { return query({ data: null, error: null }); },
        };
      }
      return query({ data: null, error: null });
    },
    auth: {
      admin: {
        async getUserById(id) {
          return { data: { user: { id, email: "admin@nave.test", email_confirmed_at: "2026-01-01", is_anonymous: false } }, error: null };
        },
      },
    },
    rpc() { return query({ data: true, error: null }); },
  };
  const clientFactory = () => ({
    auth: {
      async signInWithOtp(args) { otpCalls.push(args); return { data: {}, error: null }; },
      async verifyOtp({ token: code }) {
        if (code !== "123456") return { data: {}, error: { status: 401 } };
        return { data: { user: { id: ADMIN, email: "admin@nave.test", email_confirmed_at: "2026-01-01", is_anonymous: false }, session: { access_token: token() } }, error: null };
      },
      async getUser() { return { data: { user: { id: ADMIN, email: "admin@nave.test", email_confirmed_at: "2026-01-01", is_anonymous: false } }, error: null }; },
      async signOut() {},
    },
    rpc() { return query({ data: true, error: null }); },
  });
  const app = express();
  app.use(express.json());
  mountCentral(app, db, {
    NAVE_CENTRAL_ENABLED: "true",
    SUPABASE_URL: "https://auth.nave.test",
    NAVE_SUPABASE_AUTH_HOST: "auth.nave.test",
    SUPABASE_PUBLISHABLE_KEY: "publishable",
  }, { clientFactory });
  const server = app.listen(0);
  const port = server.address().port;
  try { await run({ port, audits, sessions, otpCalls }); }
  finally { server.close(); }
}

async function post(port, path, body, cookie) {
  const response = await fetch("http://127.0.0.1:" + port + path, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  return response;
}

test("Central envia código só para administrador e entra com o código de e-mail", async () => {
  await withServer(async ({ port, audits, sessions, otpCalls }) => {
    const unknown = await post(port, "/central/api/codigo", { email: "outra@nave.test" });
    assert.equal(unknown.status, 202);
    assert.equal(otpCalls.length, 0);

    const sent = await post(port, "/central/api/codigo", { email: "admin@nave.test" });
    assert.equal(sent.status, 202);
    assert.equal(otpCalls.length, 1);
    assert.equal(otpCalls[0].options.shouldCreateUser, false);
    const cookie = sent.headers.getSetCookie().find((item) => item.startsWith("__Host-nave-central-otp="));
    assert.ok(cookie);

    const bad = await post(port, "/central/api/codigo/verificar", { code: "000000" }, cookie.split(";")[0]);
    assert.equal(bad.status, 401);

    const ok = await post(port, "/central/api/codigo/verificar", { code: "123456" }, cookie.split(";")[0]);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).authenticated, true);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].session_id, SESSION);
    assert.ok(ok.headers.getSetCookie().some((item) => item.startsWith("__Host-nave-central=")));
    assert.ok(audits.some((row) => row.outcome === "code_sent"));
    assert.ok(audits.some((row) => row.outcome === "login_ok"));
    assert.equal(audits.some((row) => JSON.stringify(row).includes("admin@nave.test")), false);
  });
});

test("rotas de senha e TOTP da Central ficam desligadas", async () => {
  await withServer(async ({ port }) => {
    assert.equal((await post(port, "/central/api/entrar", { email: "admin@nave.test", password: "x" })).status, 404);
    assert.equal((await post(port, "/central/api/mfa/configurar", { enrollmentCode: "x" })).status, 404);
    const page = await fetch("http://127.0.0.1:" + port + "/central/");
    const html = await page.text();
    assert.match(html, /Enviar código/);
    assert.match(html, /Código recebido no e-mail/);
    assert.doesNotMatch(html, /Configurar autenticador|Código de ativação|Esqueci minha senha/);
  });
});
