import * as T from "three";

// Haru — Custom Sculpt. The original control points are in a 1.735 m bind space.
export default function sculpt({ document: d, quality, position, index, add, own }) {
  const scale = d.body.height / 1.735;
  const detail = n => Math.max(4, Math.round(n * ({ low: .35, medium: .65, high: 1 })[quality]));
  const ramp = own(new T.DataTexture(new Uint8Array([105,190,255]),3,1,T.RedFormat));
  ramp.minFilter = ramp.magFilter = T.NearestFilter;
  ramp.needsUpdate = true;
  const mat = color => own(new T.MeshToonMaterial({color, gradientMap:ramp}));
  const skin=mat("#f2c9af"), hair=mat(d.hair.color), hair2=mat(d.hair.highlight), shirt=mat(d.outfit.top.color);
  const seam=mat("#b7c4cf"), pants=mat(d.outfit.bottom.color), dark=mat("#222b39"), shoe=mat("#584039");
  const white=mat("#fff9ef"), iris=mat(d.face.iris), black=mat("#171d28"), lip=mat("#a96f67");
  // The collar and tie are open patches, visible from both sides.
  dark.side=shirt.side=T.DoubleSide;
  const root=new T.Group(), head=new T.Group();
  function mesh(g,m,p=root) {
    const o=new T.Mesh(g,m);
    p.add(o);
    return o;
  }
  function ell(m,x,y,z,a,b,c,p=root) {
    const o=mesh(new T.SphereGeometry(1,detail(32),detail(20)),m,p);
    o.position.set(x,y,z);
    o.scale.set(a,b,c);
    return o;
  }
  function surface(v,idx,m,p) {
    const g=new T.BufferGeometry();
    g.setAttribute("position",new T.Float32BufferAttribute(v,3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return mesh(g,m,p);
  }
  function grid(v,n,k,m,p,reverse=false) {
    const idx=[];
    for(let j=0;j<k;j++) for(let i=0;i<n;i++) {
      const a=j*(n+1)+i,b=a+n+1;
      if(reverse) idx.push(a,a+1,b,b,a+1,b+1);
      else idx.push(a,b,a+1,b,b+1,a+1);
    }
    return surface(v,idx,m,p);
  }
  function loft(rings,m,p=root,n=40,steps=48) {
    n=detail(n);
    steps=detail(steps);
    const curves=[0,1,2,3,4].map(k=>new T.SplineCurve(rings.map((r,i)=>new T.Vector2(i/(rings.length-1),r[k]))));
    const v=[];
    for(let j=0;j<=steps;j++){
      const [y,x,z,rx,rz]=curves.map(c=>c.getPoint(j/steps).y);
      for(let i=0;i<=n;i++){
        const a=i/n*Math.PI*2;
        v.push(x+Math.cos(a)*Math.max(.0001,rx),y,z+Math.sin(a)*Math.max(.0001,rz));
      }
    }
    return grid(v,n,steps,m,p);
  }
  function line(points,r,m,p=root) {
    return mesh(new T.TubeGeometry(new T.CatmullRomCurve3(points.map(a=>new T.Vector3(...a))),detail(24),r,detail(8),false),m,p);
  }
  const patch=(points,m)=>surface(points.flat(),[0,1,2,0,2,3],m,root);

  // Bake each piece into bind space. Blend across the knee, elbow and torso seams.
  // These opaque toon surfaces use positions and normals only. Combine by
  // material within one bind space, leaving morphs and moving pieces separate.
  function combine(pieces, skinned) {
    const groups=new Map();
    for(const o of pieces) {
      if(!groups.has(o.material)) groups.set(o.material,[]);
      groups.get(o.material).push(o.geometry);
    }
    for(const [material,parts] of groups){
      const g=own(new T.BufferGeometry());
      const count=parts.reduce((sum,p)=>sum+p.attributes.position.count,0);
      for(const key of skinned ? ["position","normal","skinIndex","skinWeight"] : ["position","normal"]){
        const size=parts[0].attributes[key].itemSize;
        const array=key==="skinIndex"?new Uint16Array(count*size):new Float32Array(count*size);
        let offset=0;
        for(const part of parts){
          const a=part.attributes[key].array;
          array.set(a,offset);
          offset+=a.length;
        }
        g.setAttribute(key,new T.BufferAttribute(array,size));
      }
      const indices=[];
      let offset=0;
      for(const part of parts){
        for(const i of part.index.array) indices.push(i+offset);
        offset+=part.attributes.position.count;
      }
      g.setIndex(indices);
      if(skinned) add(new T.SkinnedMesh(g,material));
      else head.add(new T.Mesh(g,material));
    }
  }
  const bodyPieces=[];
  function bind(names) {
    const ids=names.map(index), heights=names.map(n=>position(n).y);
    for(const o of [...root.children]) {
      o.updateMatrix();
      const g=o.geometry.applyMatrix4(o.matrix).scale(scale,scale,scale);
      const indices=[], weights=[], pos=g.attributes.position;
      for(let i=0;i<pos.count;i++){
        const y=pos.getY(i);
        if (names[0].endsWith("UpperArm") && y>1.19*scale) {
          const shoulder=T.MathUtils.smoothstep(y,1.19*scale,1.32*scale);
          indices.push(ids[0],index("chest"),0,0);
          weights.push(1-shoulder,shoulder,0,0);
          continue;
        }
        let j=0;
        while(j+2<ids.length && y<heights[j+1]-.055) j++;
        const t=j+1<ids.length ? 1-T.MathUtils.smoothstep(y,heights[j+1]-.055,heights[j+1]+.055) : 0;
        indices.push(ids[j],ids[j+1]??0,0,0);
        weights.push(1-t,t,0,0);
      }
      g.setAttribute("skinIndex",new T.Uint16BufferAttribute(indices,4));
      g.setAttribute("skinWeight",new T.Float32BufferAttribute(weights,4));
      o.removeFromParent();
      bodyPieces.push(o);
    }
  }
  for(const s of [-1,1]){
    const x=s*.091, side=s>0?"left":"right";
    ell(dark,x,.035,.045,.073,.028,.133);
    ell(shoe,x,.069,.045,.069,.052,.127);
    ell(shoe,x,.105,-.018,.064,.064,.07);
    bind([side+"Foot"]);
    loft([[.12,x,0,.056,.059],[.23,x,0,.061,.065],[.47,x,.005,.067,.073],[.65,x,-.005,.075,.083],[.83,s*.078,0,.086,.095],[.91,s*.07,0,.083,.087]],pants);
    line([[x,.17,.058],[x,.45,.073],[x,.67,.078],[s*.078,.83,.092]],.0018,seam);
    bind(["hips",side+"UpperLeg",side+"LowerLeg"]);
  }
  loft([[.82,0,0,.13,.085],[.91,0,0,.155,.097],[.98,0,0,.14,.085]],pants);
  bind(["hips"]);
  loft([[.94,0,0,.14,.086],[1.02,0,0,.139,.084],[1.13,0,0,.155,.095],[1.25,0,0,.184,.104],[1.32,0,0,.184,.09],[1.37,0,0,.105,.067],[1.39,0,0,.057,.052]],shirt);
  bind(["chest","spine","hips"]);
  for(const s of [-1,1]){
    const side=s>0?"left":"right";
    loft([[.82,s*.242,.012,.037,.037],[.88,s*.235,.005,.043,.042],[1.03,s*.216,0,.049,.05],[1.16,s*.197,0,.056,.058],[1.28,s*.17,0,.066,.069],[1.32,s*.156,0,.052,.057]],shirt);
    loft([[.80,s*.245,.012,.034,.033],[.85,s*.24,.008,.039,.039],[.88,s*.235,.005,.04,.04]],shirt);
    bind([side+"UpperArm",side+"LowerArm",side+"Hand"]);
    ell(skin,s*.25,.758,.013,.035,.064,.025);
    for(let i=0;i<4;i++) ell(skin,s*.25+(i-1.5)*.014,.704+Math.abs(i-1.5)*.006,.016,.0085,.038,.010);
    ell(skin,s*.218,.752,.025,.012,.035,.012).rotation.z=s*-.35;
    bind([side+"Hand"]);
  }
  loft([[1.34,0,0,.052,.049],[1.44,0,0,.052,.05],[1.49,0,0,.061,.057]],skin);
  bind(["head","neck","chest"]);
  for(const s of [-1,1]) patch([[0,1.38,.071],[s*.062,1.41,.052],[s*.099,1.32,.085],[s*.036,1.31,.108]],shirt);
  patch([[-.022,1.35,.111],[.022,1.35,.111],[.035,1.15,.109],[0,1.12,.11]],dark);
  patch([[-.022,1.35,.112],[0,1.12,.111],[-.035,1.15,.11],[-.022,1.35,.112]],dark);
  for(let i=0;i<4;i++) ell(seam,0,1.08-i*.032,.089,.006,.006,.003);
  bind(["chest","spine","hips"]);

  combine(bodyPieces,true);
  bodyPieces.length=0;
  head.position.set(0,1.44*scale,0).sub(position("head"));
  head.scale.setScalar(scale);
  loft([[0,0,.025,.012,.016],[.025,0,.024,.052,.053],[.065,0,.012,.088,.078],[.115,0,0,.108,.095],[.18,0,-.005,.112,.099],[.235,0,-.009,.092,.084],[.27,0,-.012,.045,.05],[.28,0,-.012,.001,.001]],skin,head,64,64);
  const eyes=[];
  for(const s of [-1,1]){
    ell(skin,s*.108,.116,-.005,.022,.041,.019,head);
    ell(lip,s*.117,.116,.008,.009,.023,.006,head);
    const x=s*.048, lid=new T.Group(), pupil=new T.Group();
    head.add(lid);
    lid.position.y=.137;
    lid.add(pupil);
    ell(white,x,0,.087,.036,.023,.013,lid).rotation.y=s*.22;
    ell(iris,x,-.001,.099,.018,.021,.007,pupil);
    ell(black,x,-.001,.105,.009,.015,.004,pupil);
    ell(white,x-.006,.007,.109,.005,.006,.002,pupil);
    // Lower the lash independently so it stays visible when the eyes close.
    const lash=line([[x-.034,.006,.09],[x-.019,.021,.099],[x+.012,.023,.099],[x+.034,.01,.09]],.003,black,head);
    const rim=lash.geometry.attributes.position;
    const closed=new T.Float32BufferAttribute(new Float32Array(rim.count*3),3);
    closed.name="closed";
    for(let i=0;i<rim.count;i++) {
      const u=(rim.getX(i)-x)/.034;
      closed.setXYZ(i,0,-.025+.019*u*u,.013);
    }
    lash.geometry.morphTargetsRelative=true;
    lash.geometry.morphAttributes.position=[closed];
    lash.updateMorphTargets();
    const brow=line([[x-.032,.18,.088],[x,.185,.098],[x+.029,.181,.088]],.0035,hair,head);
    eyes.push({s,lid,pupil,brow,lash});
  }
  ell(skin,0,.104,.099,.014,.025,.018,head);
  const mouth=line([[-.018,.064,.083],[0,.061,.092],[.018,.065,.083]],.002,lip,head);
  const opening=ell(black,0,.058,.091,.014,.009,.002,head);
  const g=mouth.geometry, pos=g.attributes.position;
  g.morphTargetsRelative=true;
  g.morphAttributes.position=["smile","frown"].map((name,i)=>{
    const delta=new T.Float32BufferAttribute(new Float32Array(pos.count*3),3);
    delta.name=name;
    for(let j=0;j<pos.count;j++) delta.setY(j,(i?-1:1)*.014*(pos.getX(j)/.018)**2);
    return delta;
  });
  mouth.updateMorphTargets();

  const hv=[], N=detail(64), M=detail(28);
  for(let j=0;j<=M;j++) for(let i=0;i<=N;i++){
    const a=i/N*Math.PI*2, front=Math.max(0,Math.sin(a));
    const end=1.98-.94*Math.pow(front,5), t=.002+(end-.002)*j/M;
    hv.push(.119*Math.sin(t)*Math.cos(a),.157+.137*Math.cos(t),-.012+.113*Math.sin(t)*Math.sin(a));
  }
  grid(hv,N,M,hair,head,true).material.side=T.DoubleSide;
  function lock(points,width,depth,m){
    const c=new T.CatmullRomCurve3(points.map(p=>new T.Vector3(...p)));
    const v=[],n=detail(12),k=detail(28);
    for(let j=0;j<=k;j++){
      const t=j/k, pos=c.getPoint(t), tangent=c.getTangent(t);
      const side=new T.Vector3().crossVectors(tangent,new T.Vector3(0,0,1)).normalize();
      const normal=new T.Vector3().crossVectors(side,tangent).normalize();
      const f=Math.max(.012,Math.pow(1-t,.65)*(.55+.45*Math.sin(Math.PI*t)));
      for(let i=0;i<=n;i++){
        const a=i/n*2*Math.PI;
        const q=pos.clone().addScaledVector(side,Math.cos(a)*width*f).addScaledVector(normal,Math.sin(a)*depth*f);
        v.push(q.x,q.y,q.z);
      }
    }
    grid(v,n,k,m,head);
  }
  for(let i=0;i<9;i++){
    const x=-.10+i*.024;
    lock([[x*.48,.275,.025],[x*.85-.018,.25,.083],[x+.012,.213,.107],[x+.028,.165+Math.abs(x)*.35,.105]],.027,.016,i%3===0?hair2:hair);
  }
  for(const s of [-1,1]) for(let i=0;i<3;i++)
    lock([[s*(.045+i*.017),.265,-.035],[s*.107,.218,.015-i*.027],[s*.12,.15,.022-i*.027],[s*(.103+i*.004),.083+i*.013,.005-i*.025]],.026,.017,i===1?hair2:hair);
  const fixed=head.children.filter(o=>o.isMesh && !o.morphTargetInfluences && o!==opening && !eyes.some(e=>e.brow===o));
  for(const o of fixed){
    o.updateMatrix();
    o.geometry.applyMatrix4(o.matrix);
    o.removeFromParent();
  }
  combine(fixed,false);
  add(head,"head");
  return {update({face:f}){
    for(const {s,lid,pupil,brow,lash} of eyes){
      const blink=(s>0?f.blinkLeft:f.blinkRight)??0;
      lid.scale.y=Math.max(.035,(1-blink)*(1+.35*(f.eyeWide??0)-.65*(f.eyeSquint??0)));
      lid.visible=blink<.9;
      lash.position.y=.137;
      lash.morphTargetInfluences[0]=1-lid.scale.y;
      pupil.position.set(.008*f.gazeX,.005*f.gazeY,0);
      brow.position.y=.014*((f.browUp??0)-(f.browDown??0));
    }
    const open=f.mouthOpen??0;
    opening.visible=open>.01;
    opening.scale.y=.011*open;
    mouth.scale.x=1+.4*(f.mouthWide??0)-.5*(f.mouthRound??0);
    opening.scale.x=.014*mouth.scale.x;
    mouth.position.y=-.009*open;
  }};
}
