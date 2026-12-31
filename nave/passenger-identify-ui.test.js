"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("formulário de identificação some depois do e-mail confirmado", () => {
  const html = fs.readFileSync(path.join(__dirname, "public", "passageiro", "index.html"), "utf8");
  const app = fs.readFileSync(path.join(__dirname, "public", "passageiro", "app.js"), "utf8");
  assert.match(html, /id="account-identify"/);
  assert.match(html, /id="account-signed"/);
  assert.match(app, /account-identify"\)\.hidden=true/);
  assert.match(app, /sessionStorage/);
  assert.match(app, /showSignedOut/);
});
