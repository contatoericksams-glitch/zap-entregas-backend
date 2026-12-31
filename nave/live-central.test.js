"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("Central abre em Motoristas ao vivo com 30 vagas e coluna de corridas", () => {
  const html = fs.readFileSync(path.join(__dirname, "central.html"), "utf8");
  const app = fs.readFileSync(path.join(__dirname, "central-app.js"), "utf8");
  const api = fs.readFileSync(path.join(__dirname, "central.js"), "utf8");
  const css = fs.readFileSync(path.join(__dirname, "central-live.css"), "utf8");
  assert.match(html, /data-tab="ao-vivo"/);
  assert.match(app, /tab=data\.temporary\?"inscricoes":"ao-vivo"/);
  assert.match(app, /Vaga disponível/);
  assert.match(app, /vagas preenchidas/);
  assert.match(app, /Em análise/);
  assert.match(app, /Corridas/);
  assert.match(api, /roster_size/);
  assert.match(api, /ao-vivo\/corridas/);
  assert.match(css, /live-rides-card/);
  assert.match(css, /live-map/);
  assert.match(app, /tile\.openstreetmap\.org/);
  assert.doesNotMatch(app, /15%/);
});
