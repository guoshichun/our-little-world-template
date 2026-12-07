import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { expect, test } from "@playwright/test";
import { emailProof } from "./helpers/stage29-mail.mjs";
import { productFlow } from "./helpers/stage32-product-flow.mjs";

const site = "http://127.0.0.1:39983";
const api = "http://127.0.0.1:39981";
const nonce = process.env.OLH_STAGE34_FIXTURE_ID;
const password = process.env.OLH_STAGE34_FIXTURE_PASSWORD;
const stage = 34;

async function eventually(check, message) {
  for (let attempt = 0; attempt < 75; attempt++) {
    try {
      const value = await check();
      if (value) return value;
    } catch { /* Navigation can destroy the old document while the assertion polls. */ }
    await setTimeout(160);
  }
  throw new Error(message);
}

const pathWait = (view, path) => expect.poll(() => new URL(view.page.url()).pathname).toBe(path);
const text = (view, value) => view.js(`document.body.innerText.includes(${JSON.stringify(value)})`);
const textWait = (view, value) => expect.poll(() => text(view, value)).toBe(true);

async function submit(view, label, fields = {}) {
  const button = view.page.getByRole("button", { name: label, exact: true, includeHidden: true }).first();
  await eventually(() => button.evaluate(button =>
    !button.disabled && Object.keys(button).some(key => key.startsWith("__reactFiber$")), undefined, { timeout: 400 }),
  `Form unavailable: ${label}`);
  await button.evaluate((control, values) => {
    const details = control.closest("details");
    if (details) details.open = true;
    for (const [name, value] of Object.entries(values)) control.form.elements.namedItem(name).value = value;
  }, fields);
  await button.click();
}

async function login(view, email, secret = password) {
  await view.go("/login");
  await submit(view, "登录", { email, password: secret });
  await pathWait(view, "/");
}

async function followMail(view, email, kind) {
  const proof = await emailProof(email, kind, stage);
  try {
    await view.go(`/auth/confirm?type=${kind}&token_hash=${proof}`);
  } catch { throw new Error(`Local Auth ${kind} callback did not complete.`); }
  assert.equal(await view.js("location.search"), "");
}

async function signup(view, email) {
  await view.go("/login");
  await view.page.getByRole("link", { name: "注册独立账号" }).click();
  await pathWait(view, "/auth/signup");
  await submit(view, "发送确认邮件", { email, password, confirmation: password });
  await textWait(view, "你会收到确认邮件");
  await followMail(view, email, "signup");
  await submit(view, "确认邮箱");
  await pathWait(view, "/login");
  await login(view, email);
}

async function verifyDownload(view, expectedName, expectedBytes) {
  const [download] = await Promise.all([
    view.page.waitForEvent("download", { timeout: 8000 }),
    view.page.getByRole("button", { name: "下载", exact: true }).click(),
  ]);
  assert.equal(download.suggestedFilename(), expectedName);
  assert.deepEqual(await readFile(await download.path()), expectedBytes, "browser download matches uploaded attachment");
}

test("two accounts, confirmation, recovery, pairing, sleep, and private attachment permissions", async ({ browser }, info) => {
  assert.match(nonce ?? "", /^[0-9a-f]{12}$/);
  assert.ok(password?.length >= 24, "only prepared synthetic fixtures can run");
  const contexts = [];
  const pageErrors = [];
  async function tab(width, height) {
    const context = await browser.newContext({
      viewport: { width, height },
      hasTouch: width < 500,
      // isMobile isn't supported by WebKit on every desktop host.
      ...(info.project.name === "chrome" ? { isMobile: width < 500 } : {}),
    });
    contexts.push(context);
    await context.route("**/*", route => new URL(route.request().url()).origin === site ? route.continue() : route.abort());
    const page = await context.newPage();
    page.on("pageerror", error => pageErrors.push({
      route: new URL(page.url()).pathname,
      name: error.name,
      message: error.message,
    }));
    return {
      page, js: expression => page.evaluate(expression), go: path => page.goto(site + path),
      async call(method, params) {
        if (method === "Network.getCookies") return { cookies: await context.cookies(params.urls) };
        if (method === "Page.captureScreenshot") return { data: (await page.screenshot()).toString("base64") };
        throw new Error("Unexpected browser adapter method");
      },
    };
  }
  const results = [];
  const email = role => `audit-${nonce}-${info.project.name}-${role}@example.com`;
  try {
    await productFlow({ stage, tab, site, aEmail: email("a"), bEmail: email("b"), password,
      signup, login, submit, text, textWait, pathWait, eventually, results, verifyDownload,
      evidenceLabel: `stage34-${info.project.name}` });

    const credential = process.env.OLH_ATTACHMENT_STORAGE_KEY;
    assert.ok(credential, "local admin invite fixture");
    const response = await fetch(api + "/auth/v1/invite", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
      headers: { apikey: credential, Authorization: `Bearer ${credential}`, "Content-Type": "application/json" },
      body: JSON.stringify({ email: email("invite") }),
    });
    assert.equal(response.status, 200, "local Auth Admin invite");
    await response.body?.cancel();
    const view = await tab(390, 844);
    await followMail(view, email("invite"), "invite");
    await pathWait(view, "/auth/set-password");
    await submit(view, "设置密码", { password, confirmation: password });
    await textWait(view, "密码已设置");
    await login(view, email("invite"));
    await textWait(view, "健康总览");
    results.push("Supabase Auth Admin invitation is delivered and its recipient can create a password and sign in.");
    assert.deepEqual(pageErrors, [], "no uncaught browser errors");
    console.log(JSON.stringify({ engine: info.project.name, results }));
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
});
