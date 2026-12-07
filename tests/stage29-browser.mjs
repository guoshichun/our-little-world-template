import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { setTimeout } from "node:timers/promises";
import { emailProof } from "./helpers/stage29-mail.mjs";
import { syntheticPdf } from "./helpers/stage30-files.mjs";

const stage = [33, 32, 31, 30].find(value => process.argv.includes(`--stage${value}`)) ?? 29;
const site = `http://127.0.0.1:${({29:39923,30:39933,31:39943,32:39953,33:39963})[stage]}`;
const chromePath = process.env.OLH_STAGE29_CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const parent = await realpath(tmpdir());
const profile = await mkdtemp(join(parent, "olh-stage29-chrome-"));
const chrome = spawn(chromePath, [
  "--headless=new", "--remote-debugging-port=0", "--no-first-run", "--disable-background-networking",
  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", `--user-data-dir=${profile}`, "about:blank",
], { stdio: "ignore", windowsHide: true });
const closed = new Promise(resolve => { chrome.once("close", resolve); chrome.once("error", resolve); });
const nonce = randomBytes(5).toString("hex");
const password = randomBytes(24).toString("base64url") + "!1x";
const aEmail = `ui-${nonce}-a@example.com`;
const bEmail = `ui-${nonce}-b@example.com`;
const label = "Synthetic browser sleep";
const secretLabel = "Synthetic browser unshared";
const results = [];
let socket;

async function eventually(check, purpose) {
  for (let attempt = 0; attempt < 75; attempt++) {
    try { const result = await check(); if (result) return result; } catch { /* Retry while loading. */ }
    await setTimeout(160);
  }
  throw new Error(purpose);
}

try {
  await eventually(async () => (await fetch(site + "/login", { signal: AbortSignal.timeout(2000) })).status === 200, "Local Next server unavailable");
  const info = await eventually(() => readFile(join(profile, "DevToolsActivePort"), "utf8"), "could not start local Chrome");
  const [port, path] = info.trim().split(/\r?\n/);
  socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let sequence = 0;
  const pending = new Map();
  socket.addEventListener("message", event => {
    const reply = JSON.parse(event.data);
    const resolve = pending.get(reply.id);
    if (resolve) resolve(reply);
  });

  function send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timeout = globalThis.setTimeout(() => {
        pending.delete(id);
        reject(new Error(method + " timed out"));
      }, 8000);
      pending.set(id, reply => {
        clearTimeout(timeout);
        pending.delete(id);
        if (reply.error) reject(new Error(method + " failed"));
        else resolve(reply.result);
      });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  async function tab(width, height) {
    const { browserContextId } = await send("Target.createBrowserContext");
    const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const call = (method, params) => send(method, params, sessionId);
    await call("Page.enable");
    await call("Network.enable");
    await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
    const js = async expression => {
      const { result, exceptionDetails } = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (exceptionDetails) throw new Error("Browser DOM operation failed");
      return result.value;
    };
    return { browserContextId, call, js, go: path => call("Page.navigate", { url: site + path }) };
  }

  const text = (page, phrase) => page.js(`document.body?.innerText.includes(${JSON.stringify(phrase)})`);
  const textWait = (page, phrase) => eventually(() => text(page, phrase), "expected page text missing: " + phrase);
  const pathWait = (page, path) => eventually(() => page.js(`location.pathname === ${JSON.stringify(path)} && document.readyState === "complete"`), "navigation did not finish: " + path);

  async function submit(page, label, fields = {}) {
    const ready = `[...document.querySelectorAll("button")].find(b => b.textContent.trim() === ${JSON.stringify(label)} && !b.disabled && Object.keys(b).some(k => k.startsWith("__reactFiber$")))`;
    await eventually(() => page.js(`!!(${ready})`), "form unavailable: " + label);
    await page.js(`(() => {
      const button = ${ready};
      const details = button.closest("details"); if (details) details.open = true;
      for (const [name, value] of Object.entries(${JSON.stringify(fields)})) button.form.elements.namedItem(name).value = value;
      button.click();
    })()`);
  }

  async function login(page, email, secret = password) {
    await page.go("/login");
    await pathWait(page, "/login");
    await submit(page, "登录", { email, password: secret });
    await pathWait(page, stage >= 32 ? "/" : "/records");
  }

  async function signup(page, email) {
    await page.go("/auth/signup");
    await pathWait(page, "/auth/signup");
    await submit(page, "发送确认邮件", { email, password, confirmation: password });
    await textWait(page, "你会收到确认邮件");
    const proof = await emailProof(email, "signup", stage);
    await page.go("/auth/confirm?type=signup&token_hash=" + proof);
    await textWait(page, "确认注册邮箱");
    assert.equal(await page.js("location.search"), "");
    await submit(page, "确认邮箱");
    await pathWait(page, "/login");
    await login(page, email);
  }

  if (stage >= 32) {
    const { productFlow } = await import("./helpers/stage32-product-flow.mjs");
    await productFlow({ stage, tab, site, aEmail, bEmail, password, signup, login, submit, text, textWait, pathWait, eventually, results });
    if (stage === 33) {
      const page = await tab(390, 844);
      const email = `ui-${nonce}-invite@example.com`;
      const credential = process.env.OLH_ATTACHMENT_STORAGE_KEY;
      assert.ok(credential, "local Auth invite fixture credential");
      const response = await fetch("http://127.0.0.1:39961/auth/v1/invite", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
        headers: { apikey: credential, Authorization: `Bearer ${credential}`, "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      assert.equal(response.status, 200, "local Auth Admin invite");
      await response.body?.cancel();
      await page.go("/auth/confirm?type=invite&token_hash=" + await emailProof(email, "invite", stage));
      await pathWait(page, "/auth/set-password");
      assert.equal(await page.js("location.search"), "");
      await submit(page, "设置密码", { password, confirmation: password });
      await textWait(page, "密码已设置");
      await login(page, email);
      await textWait(page, "健康总览");
      results.push("Local Auth invite reaches Mailpit, hides the proof in the browser URL, creates the password and allows sign-in.");
    }
  } else {
  const desktop = await tab(1280, 900);
  const mobile = await tab(390, 844);
  await desktop.go("/records");
  await pathWait(desktop, "/login");
  results.push("anonymous private page redirects to login");
  await signup(desktop, aEmail);
  await signup(mobile, bEmail);
  results.push("two browser signups, Mailpit verification, independent logins");

  for (const [page, name] of [[desktop, "Synthetic Profile A"], [mobile, "Synthetic Profile B"]]) {
    await page.go("/profile");
    await pathWait(page, "/profile");
    await submit(page, "更新档案", { displayName: name });
    await textWait(page, name);
  }
  assert.equal(await text(mobile, "Synthetic Profile A"), false);
  results.push("each browser edits only its own profile");

  await desktop.go("/pairing");
  await pathWait(desktop, "/pairing");
  await submit(desktop, "创建 24 小时邀请码", { email: bEmail });
  const code = await eventually(() => desktop.js('document.querySelector("input.invitation-code")?.value'), "invite code absent after creating invitation");
  assert.ok(/^[a-f0-9]{64}$/.test(code), "invitation code has the expected format");
  assert.equal(await desktop.js("location.search"), "");
  await mobile.go("/pairing");
  await pathWait(mobile, "/pairing");
  await submit(mobile, "接受邀请", { code });
  await textWait(mobile, "已配对");
  results.push("one-time code survives action re-render and B accepts on mobile viewport");

  await desktop.go("/records?kind=sleep");
  await textWait(desktop, "添加睡眠记录");
  await submit(desktop, "保存私有记录", { kind: "sleep", date: "2026-11-24", title: secretLabel, notes: "synthetic control" });
  await textWait(desktop, secretLabel);
  await submit(desktop, "保存私有记录", { kind: "sleep", date: "2026-11-25", title: label, notes: "synthetic test record" });
  await textWait(desktop, label);

  async function withRecord(page, action, heading = label) {
    return page.js(`(() => {
      const root = [...document.querySelectorAll("article")].find(x => x.querySelector("h2").textContent === ${JSON.stringify(heading)});
      if (!root) throw Error("record absent");
      return (${action})(root);
    })()`);
  }

  async function uploadFile(name, mime, bytes, heading = label) {
    await withRecord(desktop, `root => {
      const file = new File([Uint8Array.from(atob(${JSON.stringify(bytes.toString("base64"))}), x=>x.charCodeAt(0))],
        ${JSON.stringify(name)}, {type:${JSON.stringify(mime)}});
      const input = root.querySelector('input[type=file]');
      const transfer = new DataTransfer(); transfer.items.add(file); input.files = transfer.files;
      input.form.requestSubmit();
    }`, heading);
    await textWait(desktop, name);
  }

  async function fileAction(page, file, action, heading = label) {
    await eventually(() => withRecord(page, `root => {
      const row = [...root.querySelectorAll(".attachment-row")].find(li=>li.querySelector("strong")?.textContent === ${JSON.stringify(file)});
      const button = [...(row?.querySelectorAll("button") ?? [])].find(b=>b.textContent.trim()===${JSON.stringify(action)} && !b.disabled);
      if (!button) return false;
      button.click(); return true;
    }`, heading), "attachment action unavailable: " + action);
  }

  const imageName = "synthetic-browser.png";
  const pdfName = "synthetic-browser.pdf";
  let imageBytes;
  if (stage >= 30) {
    const { default: sharp } = await import("sharp");
    imageBytes = await sharp({ create: { width: 80, height: 60, channels: 3, background: "#2c7065" } }).png().toBuffer();
    await uploadFile(imageName, "image/png", imageBytes);
    await uploadFile(pdfName, "application/pdf", syntheticPdf());
    await desktop.go("/profile");
    await textWait(desktop, "健康档案附件");
    await textWait(desktop, pdfName);
    await desktop.go("/records?kind=sleep");
    await textWait(desktop, imageName);
    results.push("desktop uploads synthetic image/PDF and profile lists both files");
  }

  await mobile.go("/records");
  await textWait(mobile, "暂无可查看的记录");
  await desktop.js(`(() => { const article = [...document.querySelectorAll("article")].find(x => x.querySelector("h2").textContent === ${JSON.stringify(label)}); [...article.querySelectorAll("button")].find(x => x.textContent.trim() === "只分享这条记录").click(); })()`);
  await textWait(desktop, "已授权给配对方");
  await mobile.go("/records?kind=sleep");
  await textWait(mobile, label);
  assert.equal(await text(mobile, secretLabel), false);
  assert.equal(await text(mobile, "编辑记录"), false);
  assert.equal(await text(mobile, "配对方授权 · 只读"), true);
  assert.equal(await mobile.js("document.documentElement.scrollWidth <= window.innerWidth"), true);
  results.push("single sleep record shared, neighboring record hidden and recipient view read-only");
  if (stage >= 30) {
    await textWait(mobile, imageName);
    await fileAction(mobile, imageName, "预览");
    await eventually(() => withRecord(mobile, 'root => root.querySelector(".attachment-preview img")?.naturalWidth === 80'), "image preview did not decode");
    await fileAction(desktop, pdfName, "预览");
    await eventually(() => withRecord(desktop, `root => {
      const canvas = root.querySelector("canvas");
      if (!canvas || canvas.hidden) return false;
      const pixel = canvas.getContext("2d").getImageData(50, 100, 1, 1).data;
      return pixel[2] > pixel[0] && pixel[3] === 255;
    }`), "controlled PDF preview did not render nonblank pixels");
    assert.equal(await text(mobile, "上传附件"), false);
    assert.equal(await text(mobile, "删除附件"), false);
    assert.equal(await mobile.js("document.documentElement.scrollWidth <= window.innerWidth"), true);
    const evidence = process.env.OLH_CHROME_EVIDENCE_DIR;
    if (evidence && stage === 30) {
      for (const [page, name] of [[desktop, "stage30-desktop.png"], [mobile, "stage30-mobile.png"]]) {
        const { data } = await page.call("Page.captureScreenshot", { format: "png" });
        await writeFile(join(evidence, name), Buffer.from(data, "base64"));
      }
    }
    const downloads = join(profile, "downloads");
    await mkdir(downloads);
    await send("Browser.setDownloadBehavior", { behavior: "allow", browserContextId: mobile.browserContextId, downloadPath: downloads });
    await fileAction(mobile, imageName, "下载");
    const file = await eventually(async () => (await readdir(downloads)).find(name => name === imageName), "download file unavailable");
    assert.ok((await readFile(join(downloads, file))).equals(imageBytes), "downloaded browser bytes match");
    results.push("mobile receiver previews image, downloads exact bytes; desktop renders PDF and receiver has no write controls");
  }
  await submit(desktop, "撤销这条授权");
  await eventually(async () => !await text(desktop, "已授权给配对方"), "revoke action not reflected");
  await mobile.go("/records");
  await textWait(mobile, "暂无可查看的记录");
  results.push("fresh browser request removes revoked record");
  if (stage >= 30) {
    await fileAction(desktop, imageName, "删除附件");
    await fileAction(desktop, imageName, "确认删除附件");
    await eventually(async () => !await text(desktop, imageName), "deleted attachment remains visible");
    await textWait(desktop, pdfName);
    results.push("desktop delete confirmation removes only the selected attachment");
  }
  if (stage === 31) {
    const sleepTitle = "Synthetic integrated night";
    const sleepRecord = { title:sleepTitle, zone:"America/New_York", start:"2026-03-07T23:00", end:"2026-03-08T07:00",
      category:"night", asleep:"420", notes:"Synthetic DST sleep" };
    await desktop.go("/sleep?period=month&date=2026-03-08");
    await pathWait(desktop,"/sleep");
    await submit(desktop,"保存手动睡眠",{...sleepRecord,end:"2026-03-08T02:30",asleep:""});
    await textWait(desktop,"该本地时间在时区跳时期间不存在");
    await submit(desktop,"保存手动睡眠",sleepRecord);
    await textWait(desktop,sleepTitle);
    await textWait(desktop,"手动填写");
    await eventually(() => desktop.js('document.querySelector(".sleep-chart")?.children.length===31'), "month trend missing");
    await desktop.go("/sleep?period=week&date=2026-03-08");
    await textWait(desktop,sleepTitle);
    await eventually(() => desktop.js('document.querySelector(".sleep-chart")?.children.length===7'), "week trend missing");
    await desktop.go("/sleep?period=day&date=2026-03-08");
    await textWait(desktop,"GMT-04:00");
    await textWait(desktop,"GMT-05:00");
    await eventually(() => desktop.js('document.querySelector(".sleep-chart")?.children.length===1'), "day trend missing");
    await submit(desktop,"保存修改",{...sleepRecord,asleep:"390"});
    await textWait(desktop,"6 小时 30 分钟");
    results.push("structured manual sleep rejects DST gap, shows actual offsets, edits duration and renders day/week/month");

    await uploadFile("synthetic-sleep-attachment.png","image/png",imageBytes,sleepTitle);
    await mobile.go("/sleep?period=day&date=2026-03-08");
    await textWait(mobile,"所选日期没有详细睡眠记录");
    await submit(desktop,"只分享这条记录");
    await textWait(desktop,"已授权给配对方");
    await mobile.go("/sleep?period=day&date=2026-03-08");
    await textWait(mobile,sleepTitle);
    await fileAction(mobile,"synthetic-sleep-attachment.png","预览",sleepTitle);
    await eventually(() => withRecord(mobile,'root => root.querySelector(".attachment-preview img")?.naturalWidth === 80',sleepTitle),
      "sleep attachment mobile preview missing");
    assert.equal(await text(mobile,"编辑睡眠记录"),false);
    assert.equal(await text(mobile,"上传附件"),false);
    assert.equal(await mobile.js("document.documentElement.scrollWidth <= window.innerWidth"),true);
    const evidence = process.env.OLH_CHROME_EVIDENCE_DIR;
    if (evidence) {
      await desktop.go("/sleep?period=week&date=2026-03-08");
      await eventually(() => desktop.js('document.querySelector(".sleep-chart")?.children.length===7'), "weekly evidence view missing");
      await withRecord(mobile,'root => root.querySelector(".attachment-row")?.scrollIntoView({block:"center"})',sleepTitle);
      for (const [page,name] of [[desktop,"stage31-desktop.png"],[mobile,"stage31-mobile.png"]]) {
        const {data} = await page.call("Page.captureScreenshot",{format:"png"});
        await writeFile(join(evidence,name),Buffer.from(data,"base64"));
      }
    }
    await submit(desktop,"撤销这条授权");
    await eventually(async () => !await text(desktop,"已授权给配对方"),"sleep revoke update missing");
    await mobile.go("/sleep?period=day&date=2026-03-08");
    await textWait(mobile,"所选日期没有详细睡眠记录");
    await submit(desktop,"确认删除睡眠记录");
    await textWait(desktop,"所选日期没有详细睡眠记录");
    results.push("sleep attachment preview inherits sharing, then disappears after revoke and parent delete");
  }
  await submit(desktop, "退出登录");
  await pathWait(desktop, "/login");
  const { cookies } = await desktop.call("Network.getCookies", { urls: [site] });
  assert.ok(cookies.every(cookie => !cookie.name.startsWith("olh-auth-token")));
  await desktop.go("/profile");
  await pathWait(desktop, "/login");
  await mobile.go("/profile");
  await textWait(mobile, "Synthetic Profile B");
  await submit(mobile, "退出登录");
  await pathWait(mobile, "/login");
  results.push("A logout clears A cookies, B session remains active until B logs out");

  await mobile.go("/auth/recovery");
  await submit(mobile, "发送重设邮件", { email: bEmail });
  await textWait(mobile, "你会收到一封邮件");
  await mobile.go("/auth/confirm?type=recovery&token_hash=" + await emailProof(bEmail, "recovery", stage));
  await pathWait(mobile, "/auth/set-password");
  assert.equal(await mobile.js("location.search"), "");
  const resetPassword = password + "X";
  await submit(mobile, "设置密码", { password: resetPassword, confirmation: resetPassword });
  await textWait(mobile, "密码已设置");
  await login(mobile, bEmail, resetPassword);
  await mobile.go("/profile");
  await textWait(mobile, "Synthetic Profile B");
  await submit(mobile, "退出登录");
  await pathWait(mobile, "/login");
  results.push("existing recovery page and real local mail reset the password without changing the account");
  }
  console.log(JSON.stringify({ status: "PASS", checks: results.length, results }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ status: "FAIL", completed: results, reason: error.message }, null, 2));
  process.exitCode = 1;
} finally {
  socket?.close();
  chrome.kill();
  await closed;
  const resolved = await realpath(profile);
  if (dirname(resolved) === parent && resolved.startsWith(join(parent, "olh-stage29-chrome-"))) {
    await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
  }
}
