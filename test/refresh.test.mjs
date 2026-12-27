import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ROOT, readJson, writeJson } from "../scripts/catalog-lib.mjs";

test("refresh preserves token-billed estimates and verification metadata", (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "refresh-test-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  for (const dir of ["catalog", "scripts"]) {
    fs.cpSync(path.join(ROOT, dir), path.join(temp, dir), { recursive: true });
  }
  const imageFile = path.join(temp, "catalog/image.json");
  const before = readJson(imageFile);
  const models = before.image.models;
  const tokenProviders = Object.values(models).map(model => model.providers?.fal)
    .filter(provider => provider?.price_unit === "tokens");
  assert(tokenProviders.length >= 2);
  // Preserve even prior stale acknowledgements; a token unit quote is not a verification.
  for (const provider of tokenProviders) provider.price_stale_ack = "fixture";
  const flat = models["nano-banana-pro"].providers.fal;
  const flatPrice = flat.unit_price_usd + 0.01;
  flat.price_stale_ack = "fixture";
  flat.price_last_verified = "2000-01-01";
  writeJson(imageFile, before);

  const prices = [
    ...tokenProviders.map(provider => ({ endpoint_id: provider.id, unit_price: 1, unit: "unit" })),
    { endpoint_id: flat.id, unit_price: flatPrice, unit: "image" },
  ];
  const mock = path.join(temp, "mock-fetch.mjs");
  fs.writeFileSync(mock, `
    globalThis.fetch = async (url) => {
      const parsed = new URL(url);
      if (parsed.hostname === "api.fal.ai" && parsed.pathname === "/v1/models") {
        return new Response(JSON.stringify({ models: [], next_cursor: null }));
      }
      if (parsed.hostname === "api.fal.ai" && parsed.pathname === "/v1/models/pricing") {
        return new Response(JSON.stringify({ prices: ${JSON.stringify(prices)} }));
      }
      if (parsed.hostname === "api.muapi.ai" || parsed.hostname === "docs.kie.ai") {
        return new Response("{}");
      }
      throw new Error("Unexpected request: " + url);
    };
  `);
  const result = spawnSync(process.execPath, ["--import", mock, "scripts/refresh.mjs"], {
    cwd: temp,
    env: { ...process.env, FAL_KEY: "mock", MUAPI_KEY: "mock", MUAPI_MODELS_URL: "https://api.muapi.ai/api/v1/models" },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  const after = readJson(imageFile).image.models;
  const afterById = new Map(Object.values(after).map(model => model.providers?.fal)
    .filter(Boolean).map(provider => [provider.id, provider]));
  for (const provider of tokenProviders) {
    assert.deepEqual(afterById.get(provider.id), provider, provider.id);
  }
  const updated = afterById.get(flat.id);
  assert.equal(updated.unit_price_usd, flatPrice);
  assert.notEqual(updated.price_last_verified, flat.price_last_verified);
  assert.equal(Object.hasOwn(updated, "price_stale_ack"), false);
});
