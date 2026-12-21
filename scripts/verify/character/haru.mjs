import { readFileSync, writeFileSync } from "node:fs";
const read = file => readFileSync(new URL("../../../content/characters/"+file,import.meta.url),"utf8");

function distribution(values) {
  if (!values.length) return null;
  const sorted=[...values].sort((a,b)=>a-b);
  const percentile=q=>sorted[Math.floor(q*sorted.length)];
  return {count:sorted.length,mean:sorted.reduce((a,b)=>a+b,0)/sorted.length,
    p50:percentile(.5),p95:percentile(.95),max:sorted.at(-1)};
}

function summarize(trials,from,to) {
  const frames=[],intervals=[],gpu=[];
  for(const trial of trials) {
    const inside=([t])=>t>=from&&t<to;
    const sample=trial.frames.filter(inside);
    frames.push(...sample);
    for(let i=1;i<sample.length;i++) intervals.push(sample[i][0]-sample[i-1][0]);
    gpu.push(...trial.gpu.filter(inside).map(([,ms])=>ms));
  }
  return {fps:frames.length*1000/(trials.length*(to-from)),intervalMs:distribution(intervals),
    cpuMs:distribution(frames.map(([,update,render])=>update+render)),gpuMs:distribution(gpu),
    programs:[...new Set(frames.map(f=>f[3]))]};
}

export async function verifyHaru({browser,origin,out,documents,cookie,check,studio}) {
  const native = JSON.parse(read("haru.resource.json"));
  const custom = JSON.parse(read("haru-custom.resource.json"));
  const {resourceId, revisionId} = custom.dependencies[0];
  const sculpt = { ...custom, name:"Haru sculpt", id:resourceId, revisionId, kind:"module", parameters:[], dependencies:[],
    source:{type:"code",entryPoint:"default",code:{language:"javascript",source:read("haru-sculpt.js")}} };
  documents.push(native,custom,sculpt);
  writeFileSync(out+"/haru-sculpt.resource.json",JSON.stringify(sculpt,null,2));
  const page = await browser.newPage({viewport:{width:1680,height:1100}});
  await page.context().addCookies([{name:"sb-127-auth-token",value:cookie,domain:"127.0.0.1",path:"/"}]);
  const profile=process.env.WISNIP_HARU_PROFILE==="1";
  await page.addInitScript(profile=>{
    if(profile){
      window.shaderCounts={compileShader:0,linkProgram:0};
      for(const method of Object.keys(window.shaderCounts)){
        const original=WebGL2RenderingContext.prototype[method];
        WebGL2RenderingContext.prototype[method]=function(...args){
          window.shaderCounts[method]++;
          return original.apply(this,args);
        };
      }
    }
    window.samples=[];
    window.contexts=new Set();
    const get=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(...args){
      const gl=get.apply(this,args);
      if(args[0]==="webgl2"&&gl) window.contexts.add(gl);
      return gl;
    };
    addEventListener("message",e=>{
      if(e.data?.type==="wisnip:rendered"&&Number.isFinite(e.data.gpuTimeMs))
        window.timings?.push(profile ? [performance.now(),e.data.gpuTimeMs] : e.data.gpuTimeMs);
    });
    window.addEventListener("message",({data})=>{
      if(data?.action==="character-diagnostics") window.samples.push({...data.diagnostics,time:data.time,clock:performance.now()});
    });
  },profile);
  page.setDefaultTimeout(15000);
  page.on("pageerror",e=>check("page error",false,e.message));
  page.on("console",m=>{if(m.type()==="error") console.log(m.text().slice(0,300));});
  const btn = name=>page.getByRole("button",{name,exact:true});
  const iframe=page.locator('iframe[title="Wisnip production preview"]').first();
  const canvas=page.frameLocator('iframe[title="Wisnip production preview"]').first().locator("canvas").first();
  const slider=page.getByLabel("Timeline position");
  const settle=()=>page.waitForTimeout(550);
  async function shot(name){
    await settle();
    return iframe.screenshot({path:out+"/"+name+".png"});
  }
  const metrics={};
  const cdp=await page.context().newCDPSession(page);
  const heap=async()=>{
    await cdp.send("HeapProfiler.collectGarbage");
    return (await cdp.send("Runtime.getHeapUsage")).usedSize;
  };
  const mean=values=>values.length?values.reduce((a,b)=>a+b,0)/values.length:null;
  const select=(name,value)=>page.getByRole("combobox",{name,exact:true}).selectOption(value);
  try {
    for(const [label,resource] of [["native",native],["custom",custom]]){
      await cdp.send("Network.setCacheDisabled",{cacheDisabled:true});
      const start=performance.now();
      await page.goto(origin+"/admin/resources?resource="+resource.id);
      await btn("Visual").click();
      await page.getByLabel("Level of detail").selectOption("high");
      await page.waitForFunction(()=>window.samples.at(-1)?.quality==="high");
      const m=metrics[label]={loadMs:performance.now()-start,first:await page.evaluate(()=>window.samples[0])};
      const capture=name=>shot(label+"-"+name);
      await select("Gaze","");
      await page.getByLabel("Framing").selectOption("full");
      const clip=page.getByRole("combobox",{name:"Clip"});
      if(profile){
        await clip.selectOption("idle");
        await page.getByLabel("Preview resolution").selectOption("standard");
        m.trials=[];
        // Each level occurs first, second and third once. Change context every trial.
        for(const order of [["low","medium","high"],["medium","high","low"],["high","low","medium"]]){
          for(const quality of order){
            await slider.fill("0");
            const before=await canvas.evaluate(()=>({...window.shaderCounts}));
            await page.getByLabel("Level of detail").selectOption(quality);
            await page.waitForFunction(q=>window.samples.at(-1)?.quality===q,quality);
            await settle();
            const state=()=>canvas.evaluate(c=>{
              const gl=c.getContext("webgl2"), ext=gl.getExtension("WEBGL_debug_renderer_info");
              return {...window.shaderCounts,width:gl.drawingBufferWidth,height:gl.drawingBufferHeight,
                msaa:gl.getParameter(gl.SAMPLES),renderer:ext&&gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)};
            });
            const ready=await state();
            await page.evaluate(()=>{window.samples=[];window.timings=[];});
            await btn("Play").click();
            await page.waitForFunction(()=>window.samples.length>0);
            await page.waitForTimeout(2050);
            const warm=await state();
            await page.waitForTimeout(5100);
            const end=await state();
            await btn("Pause").click();
            const trial=await page.evaluate(()=>{
              const start=window.samples[0].clock;
              return {
                // Milliseconds relative to first diagnostic, browser submission costs and program count.
                frames:window.samples.map(s=>[s.clock-start,s.updateMs,s.renderMs,s.programs]),
                gpu:window.timings.map(([t,ms])=>[t-start,ms]),
                last:window.samples.at(-1)
              };
            });
            const row={quality,before,ready,warm,end,...trial};
            m.trials.push(row);
            const stable=warm.linkProgram===end.linkProgram && warm.compileShader===end.compileShader;
            check(label+" "+quality+" steady playback",stable && trial.frames.at(-1)[0]>=7000 &&
              trial.last.renderedCalls===(label==="native"?11:26) && trial.last.quality===quality &&
              ready.width===583 && ready.height===729 && ready.msaa===4);
            writeFileSync(out+"/profile.json",JSON.stringify(metrics));
          }
        }
        m.summary={};
        for(const quality of ["low","medium","high"]){
          const trials=m.trials.filter(row=>row.quality===quality);
          m.summary[quality]={warmup:summarize(trials,0,2000),steady:summarize(trials,2000,7000),
            runs:trials.map(t=>summarize([t],2000,7000))};
        }
        writeFileSync(out+"/profile.json",JSON.stringify(metrics));
        continue;
      }
      await clip.selectOption("look-around");
      await slider.fill("0.8");
      await shot(label+"-look");
      const stats=await page.evaluate(()=>window.samples.at(-1));
      check(label+" renders in character workspace",stats.renderedTriangles>1000,JSON.stringify(stats));
      m.initialHigh=stats;
      await btn("¾").click();
      const seen=[await capture("turned")];
      for(const [action,t] of [["idle",.22],["walk",.22],...(label==="custom"?[["seated",.8]]:[]),["wave",1],["hand-on-chest",1]]){
        await clip.selectOption(action);
        await slider.fill(String(t));
        const a=await capture(action);
        if(action==="wave"){
          await slider.fill("1.3");
          check(label+" wave advances",!a.equals(await capture("wave-later")));
        }
        check(label+" "+action+" distinct rendered pose",seen.every(b=>!a.equals(b)));
        seen.push(a);
      }
      await clip.selectOption("walk");
      await slider.fill("0.22");
      check(label+" seeking reproduces walk",seen[2].equals(await capture("seek")));
      await select("Gaze","camera");
      const gaze=await capture("gaze");
      check(label+" responds to gaze",!seen[2].equals(gaze));
      await clip.selectOption("wave");
      await slider.fill("1");
      await settle();
      await clip.selectOption("walk");
      await slider.fill("0.22");
      check(label+" gaze survives seek",gaze.equals(await capture("gaze-replay")));
      await select("Gaze","");
      await page.getByRole("navigation",{name:"Character hierarchy"}).getByRole("button",{name:"leftLowerArm",exact:true}).click();
      await page.getByRole("slider",{name:"X (bend)"}).fill("-90");
      check(label+" manual pose",!seen[2].equals(await capture("posed")));
      await btn("Reset pose").click();
      check(label+" reset pose",seen[2].equals(await capture("reset")));
      await btn("Front").click();
      await page.getByLabel("Framing").selectOption("face");
      await clip.selectOption("");
      await slider.fill("0.6");
      const blink=await capture("blink");
      await slider.fill("0.8");
      const neutral=await capture("neutral");
      check(label+" blink",!neutral.equals(blink));
      await page.getByRole("navigation",{name:"Character hierarchy"}).getByRole("button",{name:"friendly · custom",exact:true}).click();
      const friendly=await capture("friendly");
      check(label+" expression changes the face",!neutral.equals(friendly));
      await page.getByRole("textbox",{name:"Dialogue test line"}).fill("A bright new morning");
      await slider.fill("0.9");
      const speaking=await capture("speech");
      await page.getByRole("textbox",{name:"Dialogue test line"}).fill("");
      check(label+" dialogue changes same-time face",!speaking.equals(await capture("silent")));
      await select("Expression","");
      await page.getByLabel("Framing").selectOption("full");
      await clip.selectOption("idle");
      await slider.fill("0.8");
      const original=await capture("standard");
      const ctx=await canvas.evaluateHandle(c=>c.getContext("webgl2"));
      m.buffers={};
      for(const mode of ["adaptive","high","ultra","standard"]){
        await page.getByLabel("Preview resolution").selectOption(mode);
        await settle();
        m.buffers[mode]=await canvas.evaluate(c=>[c.width,c.height]);
      }
      check(label+" resolution round trip",original.equals(await capture("standard-again")) &&
        await canvas.evaluate((c,gl)=>c.getContext("webgl2")===gl,ctx) && m.buffers.ultra[0]>m.buffers.standard[0]);
      await btn("Fullscreen").click();
      await page.waitForFunction(()=>!!document.fullscreenElement);
      await capture("fullscreen");
      const full=await canvas.evaluate(c=>c.width);
      await page.evaluate(()=>document.exitFullscreen());
      await page.setViewportSize({width:1250,height:820});
      await capture("resized");
      const smaller=await canvas.evaluate(c=>c.width);
      check(label+" fullscreen and resize",full>m.buffers.standard[0] && smaller<m.buffers.standard[0]);
      await page.setViewportSize({width:1680,height:1100});
      await settle();
      await clip.selectOption("look-around");
      m.heapBefore=await heap();
      // Optional second pass swaps the order of Low and High to expose warmup bias.
      const reverse=process.env.WISNIP_HARU_REVERSE==="1";
      if(reverse){
        await page.getByLabel("Level of detail").selectOption("low");
        await page.waitForFunction(()=>window.samples.at(-1)?.quality==="low");
        await settle();
      }
      for(const quality of reverse?["high","medium","low"]:["low","medium","high"]){
        const switchStart=performance.now();
        await page.getByLabel("Level of detail").selectOption(quality);
        await page.waitForFunction(q=>window.samples.at(-1)?.quality===q,quality);
        const switchMs=performance.now()-switchStart;
        await slider.fill("0.8");
        await capture(quality);
        await slider.fill("0");
        await settle();
        await clip.selectOption("idle");
        await btn("Play").click();
        await page.waitForTimeout(800);
        await page.evaluate(()=>{window.samples=[]; window.timings=[];});
        await page.waitForTimeout(5000);
        const {samples,timings}=await page.evaluate(()=>({samples:window.samples,timings:window.timings}));
        if(await btn("Pause").isVisible()) await btn("Pause").click();
        const intervals=samples.slice(1).map((v,i)=>v.clock-samples[i].clock).sort((a,b)=>a-b);
        m[quality]={switchMs,meanUpdateMs:mean(samples.map(v=>v.updateMs)),meanRenderMs:mean(samples.map(v=>v.renderMs)),gpuMs:mean(timings),gpuSamples:timings.length,...samples.at(-1),fps:samples.length/5,p50:intervals[Math.floor(intervals.length*.5)],p95:intervals[Math.floor(intervals.length*.95)]};
        const paused=await slider.inputValue();
        await settle();
        check(label+" "+quality+" playback",samples.length>2&&paused===await slider.inputValue(),JSON.stringify(m[quality]));
        await clip.selectOption("look-around");
        await settle();
      }
      if(reverse){
        await page.getByLabel("Level of detail").selectOption("high");
        await page.waitForFunction(()=>window.samples.at(-1)?.quality==="high");
        await settle();
      }
      const pixels=await canvas.evaluate(c=>{
        const gl=c.getContext("webgl2");
        const ext=gl.getExtension("WEBGL_debug_renderer_info");
        return [gl.drawingBufferWidth, gl.drawingBufferHeight,ext&&gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)];
      });
      m.buffer=pixels;
      m.heapAfter=await heap();
      for (let i=0;i<2;i++) {
        for (const q of ["low","high"]) {
          await page.getByLabel("Level of detail").selectOption(q);
          await page.waitForFunction(q=>window.samples.at(-1)?.quality===q,q);
          await settle();
        }
      }
      m.heapRepeated=await heap();
      await slider.fill("0");
      await btn("Play").click();
      await page.waitForFunction(()=>Number(document.querySelector('[aria-label="Timeline position"]').value)>.1);
      await clip.selectOption("idle");
      await page.getByLabel("Preview resolution").selectOption("high");
      await page.getByLabel("Level of detail").selectOption("medium");
      await page.waitForFunction(()=>window.samples.at(-1)?.quality==="medium");
      const playingAt=await slider.inputValue();
      await settle();
      check(label+" keeps playing across live switches",await btn("Pause").isVisible()&&playingAt!==await slider.inputValue());
      await btn("Pause").click();
      await page.getByLabel("Level of detail").selectOption("high");
      await page.getByLabel("Preview resolution").selectOption("standard");
      await settle();
      m.contexts=await canvas.evaluate(()=>Array.from(window.contexts,gl=>gl.isContextLost()));
      check(label+" only current context live",m.contexts.length>=3&&m.contexts.filter(lost=>!lost).length===1);
      const handle=await canvas.elementHandle();
      await iframe.evaluate(el=>el.contentWindow.postMessage({type:"wisnip:dispose"},"*"));
      await settle();
      m.heapDisposed=await heap();
      check(label+" disposal",await handle.evaluate(c=>!c.isConnected&&Array.from(window.contexts).every(gl=>gl.isContextLost())));
      check(label+" LOD changes topology",m.low.triangles<m.medium.triangles&&m.medium.triangles<m.high.triangles);
      writeFileSync(out+"/metrics.json",JSON.stringify(metrics,null,2));
    }
    if(profile) return;
    await page.goto(origin+"/admin/studio?id="+studio);
    await btn("Resource Library").click();
    await page.getByLabel("Resource category").selectOption("character");
    await page.getByLabel("Saved resource",{exact:true}).selectOption(custom.id);
    await page.getByLabel("Saved resource revision").selectOption(custom.revisionId);
    await btn("Add visual").click();
    await page.getByLabel("Production resource reference").waitFor();
    await canvas.waitFor();
    await page.waitForTimeout(1600);
    await shot("studio");
    check("Studio inserted custom Haru", (await page.getByLabel("Production resource reference").innerText()).includes(custom.name));
  } catch(error) {
    console.log((await page.locator("body").innerText()).slice(-1600));
    await page.screenshot({path:out+"/failure.png"});
    throw error;
  } finally { await page.close(); }
}
