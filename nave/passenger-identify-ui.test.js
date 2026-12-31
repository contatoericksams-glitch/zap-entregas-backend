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

test("cadastro do passageiro empilha os campos e troca o seletor nativo da selfie", () => {
  const html = fs.readFileSync(path.join(__dirname, "public", "passageiro", "index.html"), "utf8");
  const css = fs.readFileSync(path.join(__dirname, "public", "passageiro", "style.css"), "utf8");
  const app = fs.readFileSync(path.join(__dirname, "public", "passageiro", "app.js"), "utf8");
  assert.match(html, /class="profile-field"/);
  assert.match(html, /Tirar ou escolher selfie/);
  assert.match(html, /Como usamos seus dados/);
  assert.match(html, /accept="image\/\*"/);
  assert.match(html, /capture="user"/);
  assert.doesNotMatch(html, /Escolher ficheiro/);
  assert.match(css, /\.profile-field\{display:block/);
  assert.match(css, /\.profile-check\{display:flex/);
  assert.match(app, /maskCpf/);
  assert.match(app, /Nenhuma foto escolhida/);
});
