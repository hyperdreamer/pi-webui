#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "vite";
import { WebSocket } from "ws";

// This probe mounts production components without starting the API or session daemon.
const chromium = process.argv[2] ?? "chromium";
const output = process.argv[3] ?? await mkdtemp(join(tmpdir(), "pi-chat-images-results-"));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), "pi-chat-images-browser-"));
const result = { passed: false, checks: [], geometry: {}, diagnostics: [] };
const svg = (width, height) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#dbeafe"/><rect x="10" y="10" width="${width - 20}" height="${height - 20}" rx="8" fill="none" stroke="#2563eb" stroke-width="6"/><text x="20" y="70" font-size="48">${width} × ${height}</text></svg>`).toString("base64");
const cases = { wide: [3000, 1000], tall: [1000, 3000], small: [32, 24], dimensions: [3000, 1000] };
const messages = [{ role: "assistant", parts: [
  { type: "text", text: Object.keys(cases).map((name) => {
    const src = `__chat-images__/${name}.svg`;
    return `![${name}](${src})`;
  }).join("\n\n") },
  { type: "image", mimeType: "image/svg+xml", data: svg(1000, 3000) },
] }];
const fixture = `<!doctype html><html><head><meta charset="utf-8"><title>Responsive chat images</title><link rel="icon" href="data:,">
<style>html,body{margin:0;height:100%;overflow:hidden;background:#eee}#frame{margin:16px}chat-view{width:100%;height:100%;--pi-text:#18212c;--pi-surface:#fff;--pi-bg:#f6f8fa;--pi-border:#a0a8b4;--pi-border-muted:#d0d7de;--pi-accent:#2563eb}</style></head>
<body><div id="frame"></div><script type="module">
import { ChatView } from '/src/components/ChatView.ts';
const view = new ChatView();
view.messages = ${JSON.stringify(messages)};
view.messageEnd = view.messages.length;
view.messageTotal = view.messages.length;
document.querySelector('#frame').append(view);
await view.updateComplete;
const children = [...view.shadowRoot.querySelectorAll('formatted-text')];
await Promise.all(children.map(child => child.updateComplete));
const images = [...children.flatMap(child => [...child.shadowRoot.querySelectorAll('img')]), ...view.shadowRoot.querySelectorAll('.chat-image')];
const dimensionImage = images.find(image => image.alt === 'dimensions');
dimensionImage.setAttribute('width', '12000');
dimensionImage.setAttribute('height', '12000');
await Promise.all(images.map(async image => { try { await image.decode(); } catch { throw new Error('Cannot decode ' + image.alt + ' from ' + image.getAttribute('src')); } }));
window.view = view;
window.image = name => images.find(image => image.alt === name);
window.dialog = () => view.shadowRoot.querySelector('dialog.image-zoom');
window.frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
window.geometry = async (width, height) => { Object.assign(document.querySelector('#frame').style, {width:width+'px',height:height+'px'}); await window.frames(); };
window.metrics = name => {
  const image = window.image(name), rect = image.getBoundingClientRect(), chat = view.shadowRoot.querySelector('.chat'), wrap = view.shadowRoot.querySelector('.chat-wrap');
  const owner = image.getRootNode() === view.shadowRoot ? image.closest('article') : image.getRootNode().host;
  return { width:rect.width, height:rect.height, naturalWidth:image.naturalWidth, naturalHeight:image.naturalHeight, ownerWidth:owner.clientWidth, chatHeight:wrap.clientHeight, chatWidth:chat.clientWidth, scrollWidth:chat.scrollWidth };
};
await window.geometry(1100, 900);
window.ready = true;
</script></body></html>`;

class Cdp {
  sequence = 0;
  pending = new Map();
  constructor(socket) {
    this.socket = socket;
    socket.on("message", (data) => {
      const message = JSON.parse(String(data));
      if (message.method === "Runtime.exceptionThrown") {
        result.diagnostics.push(JSON.stringify(message.params.exceptionDetails));
      }
      if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
        result.diagnostics.push(message.params.entry.text);
      }
      const request = this.pending.get(message.id);
      if (request === undefined) return;
      this.pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) request.reject(new Error(JSON.stringify(message.error)));
      else request.resolve(message.result);
    });
    socket.on("close", () => {
      for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(new Error("CDP connection closed")); }
      this.pending.clear();
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP deadline for ${method}`)); }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  async evaluate(expression) {
    const response = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, this.sessionId);
    if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails));
    return response.result.value;
  }
  async waitFor(expression) {
    return this.evaluate(`(async () => { const deadline = performance.now() + 10000; while (!(${expression})) { if (performance.now() >= deadline) throw new Error('Browser condition deadline'); await new Promise(requestAnimationFrame); } return true; })()`);
  }
}

let server, browser, socket;
try {
  server = await createServer({
    cacheDir: join(profile, "vite-cache"),
    server: { host: "127.0.0.1", port: 0, open: false },
    plugins: [{ name: "chat-image-fixture", configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const imageName = request.url?.match(/^\/__chat-images__\/([a-z]+)\.svg$/u)?.[1];
        if (imageName && Object.hasOwn(cases, imageName)) {
          response.setHeader("Content-Type", "image/svg+xml");
          response.end(Buffer.from(svg(...cases[imageName]), "base64"));
          return;
        }
        if (request.url !== "/__chat-images__") return next();
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.end(fixture);
      });
    } }],
  });
  await server.listen();
  const address = server.httpServer.address();
  assert(address && typeof address === "object");
  const stderr = [];
  let spawnError;
  browser = spawn(chromium, ["--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  browser.stderr.on("data", (data) => stderr.push(String(data)));
  browser.on("error", (error) => { spawnError = error; });
  let endpoint;
  const deadline = performance.now() + 15000;
  while (!endpoint) {
    if (spawnError) throw spawnError;
    if (browser.exitCode !== null) throw new Error(`Chromium exited\n${stderr.join("")}`);
    try { endpoint = await readFile(join(profile, "DevToolsActivePort"), "utf8"); } catch {
      assert(performance.now() < deadline, "Chromium debugging endpoint deadline");
      await delay(20);
    }
  }
  const [port, path] = endpoint.trim().split("\n");
  socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { handshakeTimeout: 10000 });
  await once(socket, "open");
  const cdp = new Cdp(socket);
  result.browser = await cdp.send("Browser.getVersion");
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  cdp.sessionId = sessionId;
  await cdp.send("Page.enable", {}, sessionId);
  await cdp.send("Runtime.enable", {}, sessionId);
  await cdp.send("Log.enable", {}, sessionId);
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${address.port}/__chat-images__` }, sessionId);
  await cdp.waitFor("window.ready === true");
  const measure = (name) => cdp.evaluate(`window.metrics(${JSON.stringify(name)})`);
  function assertContained(metrics, name) {
    assert(metrics.width > 0 && metrics.height > 0, `${name} is visible`);
    assert(metrics.width <= metrics.ownerWidth + 1, `${name} exceeds its message width`);
    assert(metrics.height <= metrics.chatHeight * .7 + 1, `${name} exceeds its chat height limit`);
    assert(metrics.scrollWidth <= metrics.chatWidth + 1, `${name} adds horizontal transcript overflow`);
    assert(Math.abs(metrics.width / metrics.height - metrics.naturalWidth / metrics.naturalHeight) < .015, `${name} changed aspect ratio`);
  }
  for (const name of [...Object.keys(cases), "attached image"]) {
    const metrics = await measure(name);
    assertContained(metrics, name);
    result.geometry[name] = metrics;
  }
  assert(result.geometry.tall.height > 500, "Large panes must allow previews beyond the former 320px cap");
  assert.equal(result.geometry.small.width, 32, "Small images must retain their natural size");
  assert.equal(result.geometry.small.height, 24);
  result.checks.push("wide, portrait, small, explicit-dimension and attached images preserve aspect ratio and fit the chat pane");
  const screenshot = await cdp.send("Page.captureScreenshot", { format: "png" }, sessionId);
  await writeFile(join(output, "previews.png"), Buffer.from(screenshot.data, "base64"));

  await cdp.evaluate("window.geometry(1100, 260)");
  result.geometry.short = await measure("tall");
  assertContained(result.geometry.short, "short pane");
  assert(result.geometry.short.height < result.geometry.tall.height, "Changing pane height must resize previews");
  // Falsify the geometry assertion by removing the actual size container. With
  // no container, cqh falls back to the browser viewport and violates this cap.
  await cdp.evaluate("window.view.shadowRoot.querySelector('.chat-wrap').style.containerType = 'normal'; window.frames()");
  const uncontained = await measure("tall");
  assert(uncontained.height > uncontained.chatHeight * .7 + 1, "Geometry negative control did not expose loss of the pane container");
  await cdp.evaluate("window.view.shadowRoot.querySelector('.chat-wrap').style.removeProperty('container-type'); window.frames()");
  assertContained(await measure("tall"), "restored short pane");
  result.checks.push("pane-height changes resize previews and a removed-container negative control exposes overflow");

  await cdp.evaluate("window.geometry(400, 600)");
  for (const name of Object.keys(cases)) assertContained(await measure(name), `narrow ${name}`);
  result.checks.push("pane-width changes resize previews without transcript overflow");
  const key = async (name, code, keyCode) => {
    const text = name === "Enter" ? "\r" : name === " " ? " " : undefined;
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code, windowsVirtualKeyCode: keyCode, ...(text === undefined ? {} : { text, unmodifiedText: text }) }, sessionId);
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code, windowsVirtualKeyCode: keyCode }, sessionId);
  };
  const focusImage = async (name) => {
    await cdp.evaluate(`{ const image = window.image(${JSON.stringify(name)}); window.imageOpener = image.closest('button') || image; window.imageOpener.focus(); }`);
  };
  const click = async (expression) => {
    const point = await cdp.evaluate(`(() => { const target = ${expression}; if (!target) throw new Error(${JSON.stringify(`Missing click target for ${expression}`)}); target.scrollIntoView({block:'center'}); const r = target.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point }, sessionId);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point }, sessionId);
  };
  const assertViewerFits = async () => {
    await cdp.evaluate("window.dialog().querySelector('img').decode()");
    const metrics = await cdp.evaluate("(() => { const d = window.dialog().getBoundingClientRect(), i = window.dialog().querySelector('img').getBoundingClientRect(); return {left:d.left,top:d.top,right:d.right,bottom:d.bottom,width:innerWidth,height:innerHeight,imageWidth:i.width,imageHeight:i.height}; })()");
    assert(metrics.imageWidth > 0 && metrics.imageHeight > 0, "Viewer image must be visible");
    assert(metrics.left >= -1 && metrics.top >= -1 && metrics.right <= metrics.width + 1 && metrics.bottom <= metrics.height + 1, "Image dialog exceeds the viewport");
    return metrics;
  };
  await focusImage("wide");
  result.focus = await cdp.evaluate("({pageFocused:document.hasFocus(),tag:window.imageOpener.tagName,buttonFocused:window.imageOpener.getRootNode().activeElement===window.imageOpener,callback:typeof window.image('wide').getRootNode().host.onImageOpen})");
  await cdp.evaluate("window.keyEvents=[]; window.imageOpener.addEventListener('keydown',e=>window.keyEvents.push({type:e.type,key:e.key})); window.imageOpener.addEventListener('click',e=>window.keyEvents.push({type:e.type,trusted:e.isTrusted}))");
  await key("Enter", "Enter", 13);
  result.keyboard = await cdp.evaluate("window.keyEvents");
  await cdp.waitFor("window.dialog().open");
  await assertViewerFits();
  await click("window.dialog().querySelector('[aria-label=\"Show actual image size\"]')");
  await cdp.waitFor("window.dialog().querySelector('.actual-size') !== null");
  const actual = await cdp.evaluate("(() => { const i = window.dialog().querySelector('img'), v = window.dialog().querySelector('.image-zoom-viewport'); v.scrollTo(500,400); return {width:i.getBoundingClientRect().width,height:i.getBoundingClientRect().height,left:v.scrollLeft,top:v.scrollTop}; })()");
  assert.equal(actual.width, 3000);
  assert.equal(actual.height, 1000);
  assert(actual.left > 0 && actual.top > 0, "Actual-size image must be scrollable in both directions");
  await assertViewerFits();
  await click("window.dialog().querySelector('[aria-label=\"Fit image to window\"]')");
  await cdp.waitFor("window.dialog().querySelector('.actual-size') === null");
  await assertViewerFits();
  result.checks.push("Enter opens the shared viewer and Actual size / Fit to window preserve a scrollable bounded dialog");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 700, deviceScaleFactor: 1, mobile: false }, sessionId);
  await cdp.evaluate("window.geometry(358, 600)");
  result.geometry.mobileViewer = await assertViewerFits();
  await key("Escape", "Escape", 27);
  await cdp.waitFor("!window.dialog().open");
  assert.equal(await cdp.evaluate("window.imageOpener.getRootNode().activeElement === window.imageOpener"), true, "Escape must restore focus to the image button");
  await focusImage("wide");
  await key(" ", "Space", 32);
  await cdp.waitFor("window.dialog().open");
  const mobileShot = await cdp.send("Page.captureScreenshot", { format: "png" }, sessionId);
  await writeFile(join(output, "mobile-viewer.png"), Buffer.from(mobileShot.data, "base64"));
  await click("window.dialog().querySelector('[aria-label=\"Close image\"]')");
  await cdp.waitFor("!window.dialog().open");
  await click("window.image('wide').closest('button')");
  await cdp.waitFor("window.dialog().open");
  // Click the guaranteed backdrop corner instead of the center of the document.
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, x: 1, y: 1 }, sessionId);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, x: 1, y: 1 }, sessionId);
  await cdp.waitFor("!window.dialog().open");
  await focusImage("attached image");
  await key("Enter", "Enter", 13);
  await cdp.waitFor("window.dialog().open");
  await assertViewerFits();
  result.checks.push("mobile resize, real Enter/Space, Escape focus restoration, close button, backdrop and attached-image enlargement");
  assert.deepEqual(result.diagnostics, [], "Browser errors occurred during verification");
  result.passed = true;
} catch (error) {
  result.diagnostics.push(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
} finally {
  socket?.terminate();
  if (browser && browser.exitCode === null && browser.signalCode === null) {
    const exited = once(browser, "exit");
    browser.kill("SIGTERM");
    const stopped = await Promise.race([exited.then(() => true), delay(2000).then(() => false)]);
    if (!stopped) { browser.kill("SIGKILL"); await Promise.race([exited, delay(2000)]); }
  }
  await server?.close();
  await rm(profile, { recursive: true, force: true });
  await writeFile(join(output, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify({ ...result, output }, null, 2));
}
