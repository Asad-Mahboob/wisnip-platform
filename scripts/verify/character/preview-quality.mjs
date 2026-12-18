// Run workspace-e2e.mjs <out> [baseline root] with WISNIP_PREVIEW_CHECK set
// to before, after, playback or layout. PREVIEW_DPR defaults to 1.
// Set WISNIP_PREVIEW_GPU=native to use the system GPU instead of SwiftShader.
// Use a synthetic low initial tier to reproduce suppressed MSAA even with geometry set to high.
import { writeFileSync } from "node:fs";

export async function verifyPreview({ browser, origin, out, documents, cookie, check }) {
  const run = process.env.WISNIP_PREVIEW_CHECK;
  const before = run === "before";
  // An independent executable character. Factories own tessellation through
  // their parameters, unlike the built-in character editor's LOD selector.
  const object = { ...documents[0], kind: "character", name: "Signal bot", dependencies: [],
    parameters: [{ name: "detail", label: "Segments", description: "", type: "number", defaultValue: 64, required: false, constraints: {} }],
    id: "65e0506d-17cc-4fb7-8039-bfa380792b34", revisionId: "ab822448-8e33-4ccc-8f38-05f03c6d5660",
    source: { type: "code", entryPoint: "default", code: { language: "jsx", source: `
      import * as THREE from 'three';
      export default function create({detail}) {
        const root = new THREE.Group();
        const part = (geometry,color,x,y,z) => {
          const mesh = new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({color}));
          mesh.position.set(x,y,z);
          root.add(mesh);
          return mesh;
        };
        const ball = (r,...args) => part(new THREE.SphereGeometry(r,detail,detail/2),...args);
        const ink = 0x162839, shell = 0x79e2cf, amber = 0xffb53f;
        ball(.83,shell,0,.35,0).scale.y=.84;
        ball(.68,ink,0,.38,.4).scale.set(1,.66,.54);
        for(const side of [-1,1]){
          ball(.085,amber,.25*side,.42,.74);
          ball(.145,amber,.83*side,.37,0);
          part(new THREE.CapsuleGeometry(.09,.36,4,detail),shell,.52*side,-.57,0).rotation.z=side*.6;
          ball(.155,ink,.24*side,-1.06,0);
        }
        ball(.46,shell,0,-.6,0);
        part(new THREE.TorusGeometry(.17,.018,8,detail,Math.PI),amber,0,.32,.75).rotation.z=Math.PI;
        part(new THREE.CylinderGeometry(.015,.015,.42,detail),shell,0,1.2,0);
        ball(.08,amber,0,1.4,0);
        part(new THREE.TorusGeometry(.17,.02,8,detail),ink,0,-.6,.444);
        return {root,update(t){root.rotation.y=Math.sin(t)*.4},dispose(){
          for(const m of root.children){m.geometry.dispose();m.material.dispose()}
        }};
      }` } } };
  documents.push(object);
  const results = [];
  for (const [name, resource] of [["character", documents[0]], ["factory", object]]) {
    const page = await browser.newPage({ viewport: { width: 1680, height: 1100 }, deviceScaleFactor: Number(process.env.PREVIEW_DPR || 1) });
    await page.context().addCookies([{ name: "sb-127-auth-token", value: cookie, domain: "127.0.0.1", path: "/" }]);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "hardwareConcurrency", { value: 2 });
      window.probe = { programs: 0, contexts: 0, buffers: 0, textures: 0 };
      const get = HTMLCanvasElement.prototype.getContext;
      const contexts = new WeakSet();
      window.previewContexts = [];
      HTMLCanvasElement.prototype.getContext = function (...args) {
        const result = get.apply(this,args);
        if (args[0] === "webgl2" && result && !contexts.has(result)) {
          contexts.add(result);
          window.previewContexts.push(result);
          window.probe.contexts++;
        }
        return result;
      };
      for (const [method, key] of [["createProgram", "programs"], ["createBuffer", "buffers"], ["createTexture", "textures"]]) {
        const original = WebGL2RenderingContext.prototype[method];
        WebGL2RenderingContext.prototype[method] = function (...args) {
          window.probe[key]++;
          return original.apply(this, args);
        };
      }
      window.draws = { calls: 0, triangles: 0 };
      for (const method of ["drawArrays","drawElements","drawArraysInstanced","drawElementsInstanced"]) {
        const original = WebGL2RenderingContext.prototype[method];
        WebGL2RenderingContext.prototype[method] = function (...args) {
          window.draws.calls++;
          const count = args[method.startsWith("drawArrays") ? 2 : 1];
          if (args[0] === this.TRIANGLES) window.draws.triangles += count / 3 * (method.endsWith("Instanced") ? args.at(-1) : 1);
          return original.apply(this,args);
        };
      }
      window.addEventListener("message", ({data, source}) => {
        if (data?.action === "character-diagnostics") window.detail = data.diagnostics.quality;
        if (data?.type === "wisnip:rendered") window.acks = (window.acks ?? 0) + 1;
        if (data?.type === "wisnip:rendered" && window.framesMeasured && source === document.querySelector('iframe[title="Wisnip production preview"]')?.contentWindow)
          window.framesMeasured.push({ t: performance.now(), cpu: data.renderTimeMs, gpu: data.gpuTimeMs });
        if (data?.type === "wisnip:render") {
          window.draws = { calls: 0, triangles: 0 };
          window.lastRender = data.payload;
        }
      });
    });
    page.on("pageerror", e => check(name + " page error", false, e.message));
    await page.goto(origin + "/admin/resources?resource=" + resource.id);
    await page.getByRole("button", { name: "Visual", exact: true }).click();
    const character = name === "character";
    if (character) {
      await page.getByLabel("Level of detail").selectOption("high");
      await page.getByLabel("Framing").selectOption("face");
      await page.getByText("Character triangles").waitFor();
    }
    // Measure the transformed frame in the parent. The inner canvas reports stage units.
    const iframe = page.locator('iframe[title="Wisnip production preview"]');
    const canvas = page.frameLocator('iframe[title="Wisnip production preview"]').locator("canvas").first();
    await canvas.waitFor();
    await page.waitForTimeout(1700);
    if (!before) check(name + " renders the requested geometry", await canvas.evaluate((_, isCharacter) => {
      const properties = window.lastRender.visuals[0].context.properties;
      return isCharacter ? window.wisnipResourceInput?.inspect?.quality === "high" : properties.parameters.detail === 64;
    }, character));
    if (character && run !== "layout") {
      await page.getByLabel("Framing").selectOption("full");
      await page.waitForTimeout(900);
      await iframe.screenshot({ path: out + "/full.png" });
      await page.getByLabel("Framing").selectOption("face");
      await page.waitForTimeout(800);
    }
    if (run === "layout") {
      await verifyLayout({page, iframe, canvas, character, check, results, out, name});
      await page.close();
      continue;
    }
    const modes = before ? ["before"] : ["adaptive", "standard", "high", "ultra", "adaptive"];
    for (const [index, mode] of modes.entries()) {
      if (!before) await page.getByLabel("Preview resolution").selectOption(mode);
      await page.waitForTimeout(700);
      const box = await iframe.boundingBox();
      const stats = await canvas.evaluate(c => {
        const gl = c.getContext("webgl2");
        const frame = window.lastRender;
        const quality = frame.visuals[0].context.quality;
        window.firstCanvas ??= c;
        window.firstGL ??= gl;
        const debug = gl.getExtension("WEBGL_debug_renderer_info");
        return { renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null,
          ...window.probe, drawing: [gl.drawingBufferWidth, gl.drawingBufferHeight], stage: [c.clientWidth,c.clientHeight],
          sandboxDpr: devicePixelRatio, displayScale: frame.displayScale, quality: quality.level, renderScale: quality.renderScale,
          effectiveRatio: gl.drawingBufferWidth / c.clientWidth, aa: gl.getContextAttributes().antialias, samples: gl.getParameter(gl.SAMPLES),
          sameCanvas: window.firstCanvas === c && window.firstGL === gl };
      });
      const row = {name, mode, dpr: await page.evaluate(() => devicePixelRatio), css: [box.width,box.height], ...stats};
      console.log(JSON.stringify(row));
      if (!before) check(name + " " + mode + " keeps the same WebGL context", stats.sameCanvas);
      if (index === 4) {
        check(name + " uses one live canvas across switches", stats.sameCanvas && await canvas.evaluate(() => document.querySelectorAll("canvas").length === 1));
        break;
      }
      if (character && mode === "ultra") {
        await page.getByLabel("Framing").selectOption("full");
        await page.waitForTimeout(900);
        await iframe.screenshot({path: out + "/full-ultra.png"});
        await page.getByLabel("Framing").selectOption("face");
        await page.waitForTimeout(900);
      }
      await iframe.screenshot({ path: out + "/" + name + "-" + mode + ".png" });
      if (!before) {
        check(name + " measures host DPR", row.dpr === Number(process.env.PREVIEW_DPR || 1));
        const ratio = Math.min([stats.renderScale,1,1.5,2][index] * row.dpr, 4096 / Math.max(...row.css),
          Math.sqrt(8_000_000 / (box.width * box.height)));
        check(name + " " + mode + " resolution and MSAA", stats.aa && stats.drawing.every((v,i) => Math.abs(v - row.css[i]*ratio) <= 2));
      }
      if (before || run === "playback") {
        const slider = page.getByRole("slider", { name: character ? "Timeline position" : "Preview frame" });
        await slider.fill("0");
        const start = page.getByRole("button", { name: character ? "Play" : "Play turntable", exact: true });
        const pause = page.getByRole("button", {name: "Pause", exact: true});
        await start.click();
        await pause.waitFor();
        await page.waitForTimeout(500);
        const frames = await page.evaluate(async () => {
          window.framesMeasured = [];
          const start = performance.now();
          await new Promise(resolve => setTimeout(resolve, 5000));
          const samples = window.framesMeasured.filter(f => f.t - start <= 5000);
          window.framesMeasured = null;
          return samples;
        });
        await pause.click({timeout: 6000});
        const distribution = values => {
          if (!values.length) return null;
          values.sort((a,b) => a-b);
          const at = q => +values[Math.floor(q * values.length)].toFixed(2);
          return { p50: at(.5), p95: at(.95), mean: +(values.reduce((sum,t) => sum+t,0)/values.length).toFixed(2) };
        };
        Object.assign(row, await canvas.evaluate(() => window.draws));
        row.fps = frames.length / 5;
        row.gpuSamples = frames.filter(f => Number.isFinite(f.gpu)).length;
        row.intervalMs = distribution(frames.slice(1).map((f,i) => f.t - frames[i].t));
        row.commitMs = distribution(frames.map(f => f.cpu));
        row.gpuMs = distribution(frames.map(f => f.gpu).filter(Number.isFinite));
        row.pixels = row.drawing[0] * row.drawing[1];
        check(name + " " + mode + " advanced", frames.length >= 2);
        await slider.fill("0");
        await page.waitForTimeout(800);
      }
      results.push(row);
      writeFileSync(out+"/measurements.json", JSON.stringify(results,null,2));
    }
    if (!before) {
      const frame = await iframe.contentFrame().locator("body").elementHandle();
      await iframe.evaluate(el => el.contentWindow.postMessage({type:"wisnip:dispose"}, "*"));
      await page.waitForTimeout(500);
      check(name + " disposal releases WebGL context", await frame.evaluate(() =>
        !window.firstCanvas.isConnected && window.firstGL.isContextLost()));
    }
    await page.close();
  }
}

async function verifyLayout({page, iframe, canvas, character, check, results, out, name}) {
  const dpr = await page.evaluate(() => devicePixelRatio);
  const mode = page.getByLabel("Preview resolution");
  const slider = page.getByRole("slider", {name: character ? "Timeline position" : "Preview frame"});
  const cdp = await page.context().newCDPSession(page);
  const button = label => page.getByRole("button", { name: label, exact: true }).first();
  const settle = () => page.waitForTimeout(650);
  let detail = "high";
  async function measure(layout) {
    await settle();
    await iframe.waitFor();
    const box = await iframe.boundingBox();
    const metrics = await canvas.evaluate(c => {
      const gl = c.getContext("webgl2");
      const ctx = window.lastRender.visuals[0].context;
      return { ...window.probe, buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
        samples: gl.getParameter(gl.SAMPLES), scale: ctx.quality.renderScale, mode: ctx.viewport.previewResolution.mode,
        lod: window.wisnipResourceInput?.inspect?.quality ?? ctx.properties.parameters?.detail };
    });
    const css = [box.width, box.height];
    const ratio = Math.min(({adaptive:metrics.scale,standard:1,high:1.5,ultra:2})[metrics.mode]*dpr,
      4096/Math.max(...css), Math.sqrt(8e6/(css[0]*css[1])));
    const row = { name, dpr, layout, detail, css, ...metrics };
    results.push(row);
    writeFileSync(out + "/layout.json", JSON.stringify(results,null,2));
    check([name,detail,layout,metrics.mode].join(" "), metrics.samples > 0 &&
      metrics.lod === (character ? detail : detail === "low" ? 8 : 64) &&
      metrics.mode === await mode.inputValue() && css.every((n,i)=>Math.abs(n*ratio-metrics.buffer[i]) < 2),
      JSON.stringify(row));
  }
  check(name+" defaults to Standard",await mode.inputValue()==="standard");
  await measure("visual");
  await page.setViewportSize({width:1320,height:850});
  await measure("window");
  await button("Open AI assistant").click();
  await measure("assistant");
  const splitter = page.getByRole("separator",{name:"Resize AI assistant"});
  await splitter.press("ArrowLeft");
  await splitter.press("ArrowLeft");
  await measure("resized");
  await button("Close AI assistant").click();
  await button("Split").click();
  await measure("split");
  await button("Visual").click();
  await mode.selectOption("ultra");
  await button("Fullscreen").click();
  await page.waitForFunction(()=>!!document.fullscreenElement);
  await measure("fullscreen");
  await page.evaluate(()=>document.exitFullscreen());
  await page.setViewportSize({width:1360,height:900});
  await mode.selectOption("standard");
  await settle();
  detail = "low";
  if (character) await page.getByLabel("Level of detail").selectOption("low");
  else await page.locator("textarea:visible").last().fill('{"detail":8}');
  await page.waitForTimeout(600);
  await canvas.waitFor();
  await canvas.evaluate(async () => {
    const deadline = performance.now() + 15000;
    while (performance.now() < deadline) {
      const props = window.lastRender?.visuals[0]?.context.properties;
      if (window.wisnipResourceInput?.inspect?.quality === "low" || props?.parameters?.detail === 8) return;
      await new Promise(r=>setTimeout(r,100));
    }
    throw new Error("Low detail never applied");
  });
  await slider.fill(character ? "0.5" : "15");
  await settle();
  const position = await slider.inputValue();
  await iframe.scrollIntoViewIfNeeded();
  const unrotated = await iframe.screenshot({path: out+"/"+name+"-rest.png"});
  // Wait for hit testing to return to the canvas after leaving fullscreen.
  await canvas.hover();
  await canvas.evaluate(c => c.addEventListener("pointermove", e => {
    if (e.buttons === 1) window.dragReceived = true;
  }));
  const area = await iframe.boundingBox();
  const x=area.x+area.width/2, y=area.y+area.height/2;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x+42,y+9,{steps:4});
  await page.mouse.up();
  await settle();
  const initial = await iframe.screenshot({path: out+"/"+name+"-drag.png"});
  const dragged = await canvas.evaluate(() => !!window.dragReceived);
  check(name+" orbit changed the shot", dragged && !initial.equals(unrotated), JSON.stringify({dragged, area, bytes:initial.length}));
  const context = await canvas.evaluateHandle(c=>c.getContext("webgl2"));
  const counts = await canvas.evaluate(()=>window.probe);
  const memory = async () => {
    await cdp.send("HeapProfiler.collectGarbage");
    return (await cdp.send("Runtime.getHeapUsage")).usedSize;
  };
  const heapBefore = await memory();
  for (let cycle=0;cycle<2;cycle++) {
    for (const value of ["adaptive","high","ultra","standard"]) {
      await mode.selectOption(value);
      await measure("cycle"+cycle);
    }
  }
  const heapAfter = await memory();
  check(name+" same camera and paused playhead",initial.equals(await iframe.screenshot()) && position===await slider.inputValue());
  check(name+" WebGL allocations stay stable",await canvas.evaluate((c,{context,counts}) =>
    c.getContext("webgl2") === context && Object.keys(counts).every(k=>counts[k]===window.probe[k]),{context,counts}),
    JSON.stringify({heapBefore,heapAfter,counts}));
  if (character) {
    for (const level of ["medium", "high", "low", "high", "low"]) {
      await page.getByLabel("Level of detail").selectOption(level);
      await page.waitForFunction(level => window.detail === level, level);
      await settle();
      check("LOD "+level+" preserves time and releases previous contexts", position === await slider.inputValue() &&
        await canvas.evaluate(c => window.previewContexts.every(gl => gl.canvas === c || gl.isContextLost())));
    }
    check("LOD round trip preserves orbit",initial.equals(await iframe.screenshot()));
  }
  await button(character ? "Play" : "Play turntable").click();
  await button("Pause").waitFor();
  await mode.selectOption("high");
  await settle();
  if (character) {
    await page.getByLabel("Level of detail").selectOption("high");
    await page.waitForFunction(() => window.detail === "high");
    await settle();
  }
  check(name+" play continues through switch",await button("Pause").isVisible() && position!==await slider.inputValue());
  await button("Pause").click();
  await slider.fill(character ? "0.3" : "9");
  await settle();
  check(name+" seek responds", Number(await slider.inputValue()) === (character ? 0.3 : 9));
  await button(character ? "Play" : "Play turntable").click();
  await button("Pause").waitFor();
  let released = false;
  page.on("console", msg => { if (msg.text() === "preview contexts released") released = true; });
  await canvas.evaluate(() => window.addEventListener("pagehide", () => {
    if (window.previewContexts.length && window.previewContexts.every(gl => gl.isContextLost()))
      console.log("preview contexts released");
  }));
  const frame = await (await iframe.elementHandle()).contentFrame();
  // React may remove the element before Chromium signals frame detachment.
  const detached = page.waitForEvent("framedetached", f => f === frame);
  await page.locator('a[href="/admin/productions"]').first().click();
  await page.waitForURL(/admin\/productions/);
  await detached;
  await settle();
  const acks = await page.evaluate(() => window.acks);
  await settle();
  check(name+" all contexts lost on navigation", released);
  check(name+" render acknowledgements stop", !!acks && acks === await page.evaluate(() => window.acks));
  check(name+" leaving workspace detaches sandbox",frame.isDetached());
}
