import {
  AdditiveBlending, BackSide, BoxGeometry, BufferGeometry, CanvasTexture, Color, DataTexture, EquirectangularReflectionMapping,
  Float32BufferAttribute, Mesh, NearestFilter, NoColorSpace, PMREMGenerator, Points, RGBAFormat, ShaderChunk,
  ShaderMaterial, SRGBColorSpace, TextureLoader, Vector3
} from './vendor/campus-three.js';

const periods = ['day', 'dusk', 'night'];
const clip = (x,lo=0,hi=1)=>Math.min(hi,Math.max(lo,x));
const ease = t=>t*t*(3-2*t);
const uniform = value=>({value});
const toWeb = ([x,y,z])=>new Vector3(x,z,-y);
const valuesAt = (a,b,c,w)=>a*w.x+b*w.y+c*w.z;
function palette(hex) {return hex.map(h=>new Color(h));}
function blendColor(out, [a,b,c], w) {
  return out.setRGB(valuesAt(a.r,b.r,c.r,w),valuesAt(a.g,b.g,c.g,w),valuesAt(a.b,b.b,c.b,w));
}

// One full-resolution set of skies for the backdrop, three small prefiltered copies for glass and polished tiles.
async function prepareSky(scene,renderer,day,weights) {
  const load=new TextureLoader();
  const images=[day,...await Promise.all(['dusk','night'].map(key=>load.loadAsync('./assets/'+key+'.jpg')))];
  const envCreator=new PMREMGenerator(renderer);
  const reflections=images.map(image=>{
    image.colorSpace=SRGBColorSpace;
    const small=document.createElement('canvas');small.width=512;small.height=256;
    small.getContext('2d').drawImage(image.image,0,0,512,256);
    const texture=new CanvasTexture(small);
    texture.colorSpace=SRGBColorSpace;texture.mapping=EquirectangularReflectionMapping;
    const result=envCreator.fromEquirectangular(texture);
    texture.dispose();return result.texture;
  });
  envCreator.dispose();
  scene.background=null;scene.environment=reflections[0];scene.environmentIntensity=1;
  const sky=new Mesh(new BoxGeometry(1,1,1),new ShaderMaterial({
    uniforms:{w:weights,day:uniform(images[0]),dusk:uniform(images[1]),night:uniform(images[2])},
    depthWrite:false,depthTest:false,side:BackSide,
    vertexShader:`varying vec3 vSky;
      void main(){vSky=position;vec4 p=projectionMatrix*vec4(mat3(viewMatrix)*position,1.);gl_Position=p.xyww;}`,
    fragmentShader:`uniform sampler2D day,dusk,night;uniform vec3 w;varying vec3 vSky;
      #include <common>
      void main(){
        vec2 st=equirectUv(normalize(vSky));
        vec3 radiance=texture2D(day,st).rgb*(3.25*w.x)+texture2D(dusk,st).rgb*(1.15*w.y)+texture2D(night,st).rgb*(.83*w.z);
        gl_FragColor=vec4(radiance,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  }));
  sky.renderOrder=-100;sky.frustumCulled=false;scene.add(sky);
  return reflections;
}

function preparePublicLights(data,scene,night) {
  const sources=[],axes=[],tints=[],positions=[];
  for(const {kind,pos,aim,power,range} of data) {
    const p=toWeb(pos),axis=toWeb(aim).sub(p).normalize();
    sources.push(p.x,p.y,p.z,range);
    axes.push(axis.x,axis.y,axis.z,kind==='field'?.31:kind==='sign'?.27:.12);
    const rgb=kind==='field'?[.83,.91,1]:[1,.72,.43];
    tints.push(...rgb,power*(kind==='field'?.11:.115));
    positions.push(...p.toArray());
  }
  const geom=new BufferGeometry();
  geom.setAttribute('position',new Float32BufferAttribute(positions,3));
  geom.setAttribute('lampColor',new Float32BufferAttribute(tints.filter((v,i)=>i%4!==3),3));
  const bulbs=new Points(geom,new ShaderMaterial({
    uniforms:{illumination:night},transparent:true,blending:AdditiveBlending,depthWrite:false,
    vertexShader:`attribute vec3 lampColor;varying vec3 vColor; uniform float illumination;void main(){
      vColor=lampColor*illumination;vec4 p=modelViewMatrix*vec4(position,1.);gl_Position=projectionMatrix*p;
      gl_PointSize=clamp(155./max(-p.z,1.),2.,24.);
    }`,fragmentShader:`varying vec3 vColor;void main(){float r=length(gl_PointCoord-.5)*2.;if(r>=1.)discard;
      float core=exp(-r*r*16.)+exp(-r*r*3.)*.18;gl_FragColor=vec4(vColor*1.65,core);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`
  }));
  scene.add(bulbs);
  return {sources,axes,tints,count:data.length};
}

function shadeCampus(material,reflections,weights,pub,lamps,receivePublicLight) {
  if(!material.isMeshStandardMaterial)return;
  const base=material.onBeforeCompile;
  material.customProgramCacheKey=()=>"v12-campus-light-"+(receivePublicLight?"local":"backdrop");
  material.onBeforeCompile=function(shader,renderer) {
    base.call(this,shader,renderer);
    Object.assign(shader.uniforms,{periodMix:weights,publicStrength:pub,
      duskEnv:uniform(reflections[1]),nightEnv:uniform(reflections[2]),
      lampPos:uniform(new Float32Array(lamps.sources)),lampAim:uniform(new Float32Array(lamps.axes)),
      lampTint:uniform(new Float32Array(lamps.tints))});
    shader.vertexShader='varying vec3 campusWorld;\n'+shader.vertexShader.replace('#include <worldpos_vertex>',
      '#include <worldpos_vertex>\ncampusWorld=(modelMatrix*vec4(transformed,1.)).xyz;');
    const environment=ShaderChunk.envmap_physical_pars_fragment.replaceAll('textureCubeUV( envMap,',
      'campusRadiance(');
    shader.fragmentShader=shader.fragmentShader.replace('#include <envmap_physical_pars_fragment>',`
      varying vec3 campusWorld;uniform vec3 periodMix;uniform float publicStrength;
      uniform vec4 lampPos[${lamps.count}],lampAim[${lamps.count}],lampTint[${lamps.count}];
      #ifdef ENVMAP_TYPE_CUBE_UV
      uniform sampler2D duskEnv,nightEnv;
      vec4 campusRadiance(vec3 ray,float roughness){
        vec4 light=vec4(0.);
        if(periodMix.x>.0001)light+=textureCubeUV(envMap,ray,roughness)*(periodMix.x*1.36);
        if(periodMix.y>.0001)light+=textureCubeUV(duskEnv,ray,roughness)*(periodMix.y*.98);
        if(periodMix.z>.0001)light+=textureCubeUV(nightEnv,ray,roughness)*(periodMix.z*.78);
        return light;
      }
      #endif
      ${environment}`)
      .replace('#include <opaque_fragment>',`
        if(${receivePublicLight ? "publicStrength>.0001" : "false"}){
          vec3 N=normalize(normal*mat3(viewMatrix)), directLamp=vec3(0.);
          for(int l=0;l<${lamps.count};l++){
            vec3 delta=lampPos[l].xyz-campusWorld;
            float d2=dot(delta,delta), range2=lampPos[l].w*lampPos[l].w;
            if(d2<range2){
              vec3 L=delta*inversesqrt(max(d2,.001));
              float falloff=1.-d2/range2;
              float beam=smoothstep(lampAim[l].w,.88,dot(-L,lampAim[l].xyz));
              float diffuseTerm=max(0.,dot(N,L));
              directLamp+=lampTint[l].rgb*(lampTint[l].w*falloff*falloff*beam*diffuseTerm/max(d2,1.));
            }
          }
          outgoingLight+=diffuseColor.rgb*directLamp*publicStrength;
        }
        #include <opaque_fragment>`);
  };
  material.needsUpdate=true;
}

// Interior light is added over the measured glass rectangles. Existing opaque frames still occlude these faces.
function buildWindowOverlay(scene,panes,weights,pub) {
  const ranks=[...new Set(panes.map(p=>p[7]).filter(r=>r>=0))].sort((a,b)=>a-b);
  const ids=new Map(ranks.map((r,i)=>[r,i]));
  const width=ranks.length+1,bytes=new Uint8Array(width*4),levels=new Float32Array(ranks.length);
  const map=new DataTexture(bytes,width,1,RGBAFormat); map.minFilter=map.magFilter=NearestFilter;map.colorSpace=NoColorSpace;
  const pos=[],uv=[],info=[],index=[];
  for(const [x,y,z,w,h,nx,ny,rank] of panes){
    const idx=pos.length/3,id=rank===-1?ranks.length:ids.get(rank);
    for(const [u,v] of [[0,0],[1,0],[1,1],[0,1]]) {
      const d=(u-.5)*w*.995;
      pos.push(x+nx*.009-ny*d,z+(v-.5)*h*.989,-y-ny*.009-nx*d);
      uv.push(u,v);info.push((id+.5)/width,rank);
    }
    index.push(idx,idx+1,idx+2,idx,idx+2,idx+3);
  }
  const g=new BufferGeometry();g.setAttribute('position',new Float32BufferAttribute(pos,3));
  g.setAttribute('uv',new Float32BufferAttribute(uv,2));
  g.setAttribute('room',new Float32BufferAttribute(info,2));g.setIndex(index);
  const pane=new Mesh(g,new ShaderMaterial({uniforms:{lampData:uniform(map),periodMix:weights,publicStrength:pub},
    depthWrite:false,transparent:true,blending:AdditiveBlending,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1,
    vertexShader:`attribute vec2 room;varying vec2 vRoom,vUv;
      void main(){vRoom=room;vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`uniform sampler2D lampData;uniform vec3 periodMix;uniform float publicStrength;varying vec2 vRoom,vUv;
      void main(){
        float level=vRoom.y<0.?publicStrength:texture2D(lampData,vec2(vRoom.x,.5)).r;
        if(level<.002)discard;
        vec2 edges=min(vUv,1.-vUv);
        float penumbra=smoothstep(0.,.06,min(edges.x,edges.y));
        float depth=mix(.48,1.,smoothstep(.08,.88,vUv.y))*mix(.60,1.,penumbra);
        float tone=fract(sin((vRoom.y+1.)*851.7)*49.38);
        vec3 tint=mix(vec3(1.,.59,.27),vec3(1.,.86,.64),tone);
        float apparent=vRoom.y<0.? .36:dot(periodMix,vec3(.075,.45,.64));
        gl_FragColor=vec4(tint*apparent*level*depth,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`}));
  // Quad winding faces out in web coordinates.
  pane.renderOrder=1;
  scene.add(pane);
  let target=.5, sweptLevel=.5;
  levels.forEach((v,i)=>{levels[i]=ranks[i]<target?1:0;bytes[i*4]=Math.round(levels[i]*255);});
  map.needsUpdate=true;
  return {
    set(value){target=value/100;},
    tick(delta){
      let changed=false;
      const distance=target-sweptLevel;
      sweptLevel+=Math.sign(distance)*Math.min(Math.abs(distance),delta*1.25);
      const step=1-Math.exp(-delta*4.7);
      for(let i=0;i<ranks.length;i++){
        const goal=sweptLevel>ranks[i]?1:0;
        const next=levels[i]+(goal-levels[i])*step;
        levels[i]=Math.abs(goal-next)<.001?goal:next;
        const byte=Math.round(levels[i]*255);
        if(bytes[i*4]!==byte){bytes[i*4]=byte;changed=true;}
      }
      if(changed)map.needsUpdate=true;
      return changed;
    }
  };
}

export async function createLighting({scene,renderer,sun,hemi,model,soil,daySky,dirty}) {
  const weights=uniform(new Vector3(1,0,0)),pub=uniform(0);
  const [env,response]=await Promise.all([prepareSky(scene,renderer,daySky,weights),fetch('./assets/lighting-map.json')]);
  if(!response.ok)throw Error('照明资料未能载入');
  const data=await response.json();
  const lamps=preparePublicLights(data.lights,scene,pub);
  const windows=buildWindowOverlay(scene,data.panes,weights,pub);
  const mats=new Set([soil.material]);
  model.traverse(obj=>{if(obj.isMesh)for(const m of [].concat(obj.material))mats.add(m);});
  for(const m of mats)shadeCampus(m,env,weights,pub,lamps,m!==soil.material);

  const directions=[new Vector3(-198,296,-184).normalize(),new Vector3(-.91,.164,-.38).normalize()];
  const sunColors=palette([0xffead2,0xffb477,0xffb477]),skyColors=palette([0xe2ecff,0x9da9e8,0x9ab7fb]);
  const groundColors=palette([0xa4a081,0xb98573,0x48526a]),fogColors=palette([0xd8e2db,0xbb8880,0x17213b]);
  const section=document.querySelector('#stage');
  let motion=null,last=null,active='day',lastShadow=0;
  function updateSun(now,force) {
    const w=weights.value;
    hemi.intensity=valuesAt(.73,.44,.135,w);blendColor(hemi.color,skyColors,w);blendColor(hemi.groundColor,groundColors,w);
    blendColor(sun.color,sunColors,w);sun.intensity=valuesAt(2.45,1.60,0,w);
    blendColor(scene.fog.color,fogColors,w);scene.fog.density=valuesAt(.00038,.00068,.0009,w);
    sun.position.copy(directions[0]).lerp(directions[1],1.-w.x).normalize().multiplyScalar(416);
    pub.value=valuesAt(0,.44,1,w);
    // Drop the direct term at night; retain the existing shadow map while rotating the camera.
    if(force||now-lastShadow>86){renderer.shadowMap.needsUpdate=true;lastShadow=now;}
  }
  const timeButtons=[...document.querySelectorAll('[data-period]')],windowButtons=[...document.querySelectorAll('[data-windows]')];
  const range=document.querySelector('#window-level'),output=document.querySelector('#window-output');
  function setPeriod(key){
    if(!periods.includes(key))return;
    active=key;
    const at=periods.indexOf(key),to=new Vector3(+(at===0),+(at===1),+(at===2));
    motion={start:performance.now(),from:weights.value.clone(),to};
    section.dataset.periodTarget=key;
    timeButtons.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.period===key)));
    dirty();
  }
  function setWindow(value){
    value=Math.round(clip(Number(value),0,100));
    windows.set(value);
    range.value=String(value);output.value=value+'%';section.dataset.windows=String(value);
    windowButtons.forEach(b=>b.setAttribute('aria-pressed',String(+b.dataset.windows===value)));
    dirty();
  }
  timeButtons.forEach(b=>b.addEventListener('click',()=>setPeriod(b.dataset.period)));
  windowButtons.forEach(b=>b.addEventListener('click',()=>setWindow(+b.dataset.windows)));
  range.addEventListener('input',()=>setWindow(+range.value));
  setWindow(+range.value);section.dataset.period='day';section.dataset.periodTarget='day';
  updateSun(0,true);
  return {
    tick(now){
      const delta=last===null ? .016 : clip((now-last)/1000,0,.25);
      last=now;
      let changed=windows.tick(delta);
      if(motion){
        const t=clip((now-motion.start)/1700);
        weights.value.lerpVectors(motion.from,motion.to,ease(t));
        updateSun(now,t===1);
        if(t===1){motion=null;section.dataset.period=active;}
        changed=true;
      }
      return changed;
    }
  };
}
