import{G as e,I as t,Nt as n,O as r,Pt as i,W as a,Y as o,ft as s,gt as c,x as l}from"./vendor-three-rucwKEMj.js";import{dt as u,f as d,h as f,p}from"./sahne-OEVhCfgr.js";import{t as m}from"./adimlar-fO9UvZS4.js";var h=e=>`
{
  float inER = step(-36.3, P.x) * step(P.x, -23.7) * step(abs(P.y), 7.3) * step(-4.9, P.z) * step(P.z, 2.75);
  if (inER > 0.5) {
    vec4 s1 = triTex(tAux, P, tw, 0.83);
    vec4 s2 = triTex(tAux, P.yxz * 1.7 + vec3(3.1, 1.7, 0.4), tw, 1.0);
    float vert = 1.0 - abs(N.z);
    float up = smoothstep(0.55, 0.95, N.z);

    // roughness breakup at two scales, polished scratch lines
    wrough += (s1.b - 0.5) * uErW0.x + (s2.b - 0.5) * uErW0.x * 0.5;
    wrough -= smoothstep(0.55, 0.9, s1.a) * uErW0.y;

    // glove prints at hand height above the platform (-0.6) and the tank top (-3.5)
    float hand = max(mrs(P.z, -0.25, 0.1, 0.0, 1.0) * mrs(P.z, 1.15, 1.5, 1.0, 0.0),
                     mrs(P.z, -3.1, -2.8, 0.0, 1.0) * mrs(P.z, -2.0, -1.7, 1.0, 0.0));
    float fp = smoothstep(0.35, 0.75, s2.g) * hand * vert * smoothstep(0.42, 0.62, fbm2(P * 3.0)) * uErW0.z;
    wcol *= 1.0 - fp * 0.3;
    wrough = mix(wrough, 0.14, fp * 0.8);

    // runs: the leak scan stretched down vertical faces
    vec4 lk = triTex(tAux, P * vec3(1.0, 1.0, 0.38) + vec3(0.0, 0.0, 0.2), tw, 0.9);
    float run = smoothstep(0.3, 0.8, lk.r) * vert * smoothstep(0.44, 0.62, fbm2(P * vec3(2.0, 2.0, 0.25))) * uErW0.w;
    wcol = mix(wcol, wcol * vec3(0.24, 0.2, 0.15), run);
    wrough = mix(wrough, 0.16, run * 0.85);

    // dust on upward faces, pale and matte
    float du = up * smoothstep(0.4, 0.72, fbm3(P * 1.7) + (s1.b - 0.5) * 0.5) * uErW1.x * (1.0 - fp);
    wcol = mix(wcol, vec3(0.2, 0.185, 0.16), du * 0.5);
    wrough = mix(wrough, 0.95, du * 0.85);

    // worn edges: bare dark steel
    float ew = smoothstep(0.55, 0.85, edgeM * (0.45 + 0.9 * s2.a)) * uErW1.y;
    wcol = mix(wcol, vec3(0.085, 0.08, 0.075), ew);
    wmet = mix(wmet, 0.75, ew);
    wrough = mix(wrough, 0.36, ew);

    // kick zone: darker band at the foot of everything that stands on a floor
    float kick = max(mrs(P.z, -0.58, -0.25, 1.0, 0.0) * step(-0.63, P.z), mrs(P.z, -3.48, -3.05, 1.0, 0.0) * step(-3.53, P.z)) * vert;
    kick *= mix(0.6, 1.0, fbm2(P * 4.0));
    wcol *= 1.0 - kick * 0.55 * uErW1.z;
${e?`
    // floor plates: dark pools and smears, glossy so the lamps glint in them
    float pool = smoothstep(0.6, 0.68, fbm3(P * vec3(0.9, 0.9, 1.0)) + (lk.r - 0.5) * 0.3);
    float smear = smoothstep(0.52, 0.75, fbm3(P * vec3(0.6, 2.5, 1.0))) * smoothstep(0.4, 0.6, s1.b);
    float spill = max(pool, smear * 0.7) * uErW1.w;
    wcol = mix(wcol, wcol * vec3(0.12, 0.11, 0.1), spill);
    wrough = mix(wrough, 0.16, pool * uErW1.w);
    wcol *= mix(0.62, 0.8, fbm2(P * 0.7));`:``}
    // tank top under the platform: oily dark plate, as in the Blender frames (not the clean light-grey paint)
    float tt = up * (1.0 - smoothstep(-3.45, -3.3, P.z));
    wcol *= mix(1.0, mix(0.3, 0.5, fbm2(P * 1.3)), tt);
    wrough = mix(wrough, mix(0.55, 0.85, s1.b), tt);
    // the film's steps: oil weeping from housing 2's cover joint (z 0.483) down the skin it shows the cameras, and the
    // stain it feeds in the drip tray; both grow with uErLeak (er/look.ts ER_ADIM) and are gone by the approval step
    if (uErLeak.x > 0.0) {
      vec2 fq = P.xy - vec2(-27.185, -4.32);
      float fr = length(fq), fa = atan(fq.y, fq.x), dn = 0.483 - P.z;
      float skin = smoothstep(0.06, 0.07, fr) * (1.0 - smoothstep(0.092, 0.097, fr));
      float face = 1.0 - smoothstep(0.35, 0.8, abs(fa + 2.1));
      float streak = smoothstep(0.42, 0.62, fbm2(vec3(fa * 7.0, 1.3, 0.7)));
      float len = uErLeak.x * mix(0.03, 0.2, streak);
      float lrun = streak * smoothstep(-0.004, 0.002, dn) * (1.0 - smoothstep(len * 0.6, len + 1e-4, dn));
      float joint = (1.0 - smoothstep(0.003, 0.012, abs(dn))) * smoothstep(0.0, 0.4, uErLeak.x);
      float wet = skin * face * max(lrun, joint) * (1.0 - up * 0.5);
      wcol = mix(wcol, wcol * vec3(0.26, 0.21, 0.15), wet);
      wrough = mix(wrough, 0.07, wet);
    }
    if (uErLeak.y > 0.0) {
      float tray = up * (1.0 - smoothstep(0.004, 0.01, abs(P.z + 0.0105)))
        * step(-27.5, P.x) * step(P.x, -27.1) * step(-4.42, P.y) * step(P.y, -4.21);
      float td = length((P.xy - vec2(-27.175, -4.31)) * vec2(0.85, 1.25)) + (fbm2(P * 22.0) - 0.5) * 0.025;
      float tr = 0.11 * uErLeak.y;
      float st = tray * (1.0 - smoothstep(tr * 0.7, tr + 1e-4, td));
      wcol = mix(wcol, wcol * vec3(0.16, 0.14, 0.11), st);
      wrough = mix(wrough, 0.05, st);
    }
    wrough = clamp(wrough, 0.05, 1.0);
  }
}
`,g=[[`float lum3(vec3 c) {`,`
vec3 pisDx, pisDy;
float pisPf;
float pisW(float sp, float f) { return clamp(sp / max(f, 1e-6) - 1.0, 0.0, 1.0); }
float pisO(vec3 q, float sp, float f, int c) {
  float w = pisW(sp, f);
  return w > 0.0 ? mix(0.5, textureLod(tNoise3, q, 0.0)[c], w) : 0.5;
}
float vnoiseL(vec3 x, float f) { return pisO(x * 0.015625, 1.0, f, 0); }
float fbm2L(vec3 p, float f) { return (pisO(p * 0.015625, 1.0, f, 0) + 0.5 * pisO(p * 0.0317 + 0.37, 0.4929, f, 1)) / 1.5; }
float fbm3L(vec3 p, float f) { return (pisO(p * 0.015625, 1.0, f, 0) + 0.55 * pisO(p * 0.0317 + 0.37, 0.4929, f, 1) + 0.3 * pisO(p * 0.0641 + 0.71, 0.2438, f, 2)) / 1.85; }
float fbm4L(vec3 p, float f) { return (pisO(p * 0.015625, 1.0, f, 0) + 0.6 * pisO(p * 0.0317 + 0.37, 0.4929, f, 1) + 0.36 * pisO(p * 0.0641 + 0.71, 0.2438, f, 2) + 0.22 * pisO(p * 0.1289 + 0.13, 0.1212, f, 3)) / 2.18; }
// the same fbm with explicit LOD (no mips on the noise: identical values), legal inside a branch
float fbm2Z(vec3 p) { return (textureLod(tNoise3, p * 0.015625, 0.0).r + 0.5 * textureLod(tNoise3, p * 0.0317 + 0.37, 0.0).g) / 1.5; }
// triTex with the shared derivatives (mipmapped 2D maps inside a branch)
vec4 triTexG(sampler2D t, vec3 p, vec3 w, float size) {
  vec3 gx = pisDx / size, gy = pisDy / size;
  return textureGrad(t, p.yz / size, gx.yz, gy.yz) * w.x + textureGrad(t, p.xz / size, gx.xz, gy.xz) * w.y + textureGrad(t, p.xy / size, gx.xy, gy.xy) * w.z;
}
float lum3(vec3 c) {`],[`  vec3 P = vSP;
`,`  vec3 P = vSP;
  pisDx = dFdx(vSP); pisDy = dFdy(vSP); pisPf = max(length(pisDx), length(pisDy));
`],[`vec3 dpx = dFdx(viewPos), dpy = dFdy(viewPos);`,`vec3 dpx = mat3(viewMatrix) * vec3(pisDx.x, pisDx.z, -pisDx.y), dpy = mat3(viewMatrix) * vec3(pisDy.x, pisDy.z, -pisDy.y);`],[`float chip = smoothstep(0.62, 0.9, edgeM * (0.55 + 0.9 * fbm4(P * 14.0 * sc))) * min(1.0, uP1.x * 1.2);`,`float chip = edgeM < 0.4275 ? 0.0 : smoothstep(0.62, 0.9, edgeM * (0.55 + 0.9 * fbm4L(P * 14.0 * sc, pisPf * 14.0 * sc))) * min(1.0, uP1.x * 1.2);`],[`fbm3(P * vec3(13.5, 13.5, 0.5))`,`fbm3L(P * vec3(13.5, 13.5, 0.5), pisPf * 13.5)`],[`    vec3 rc = triTex(tRust, P, tw, 0.9).rgb * vec3(0.42, 0.36, 0.30);
    wcol = mix(wcol, rc, clamp(rs, 0.0, 1.0));`,`    if (rs > 0.0) wcol = mix(wcol, triTexG(tRust, P, tw, 0.9).rgb * vec3(0.42, 0.36, 0.30), clamp(rs, 0.0, 1.0));`],[`fbm3(P * vec3(10.0, 10.0, 0.5))`,`fbm3L(P * vec3(10.0, 10.0, 0.5), pisPf * 10.0)`],[`float dustM = smoothstep(0.55, 0.95, N.z) * smoothstep(0.4, 0.7, fbm3(P * 1.5)) * uP2.y;`,`float dustM = N.z <= 0.55 ? 0.0 : smoothstep(0.55, 0.95, N.z) * smoothstep(0.4, 0.7, fbm3(P * 1.5)) * uP2.y;`],[`float wk = band * mix(0.2, 0.85, smoothstep(0.35, 0.6, fbm3(P * vec3(1.2, 7.5, 3.0)))) * step(0.6, N.z);`,`float wk = band * step(0.6, N.z) == 0.0 ? 0.0 : band * mix(0.2, 0.85, smoothstep(0.35, 0.6, fbm3(P * vec3(1.2, 7.5, 3.0)))) * step(0.6, N.z);`],[`wh += (fbm2(P * 70.0 * sc * (uP4.x > 0.5 ? 0.6 : 1.0)) - 0.5)`,`wh += (fbm2L(P * 70.0 * sc * (uP4.x > 0.5 ? 0.6 : 1.0), pisPf * 70.0 * sc * (uP4.x > 0.5 ? 0.6 : 1.0)) - 0.5)`],[`smoothstep(0.3, 0.7, fbm2(P * 40.0 * sc))`,`smoothstep(0.3, 0.7, fbm2L(P * 40.0 * sc, pisPf * 40.0 * sc))`],[`fbm3(P * 6.0 * sc)`,`fbm3L(P * 6.0 * sc, pisPf * 6.0 * sc)`],[`fbm3(P * vec3(24.0, 24.0, 3.0))`,`fbm3L(P * vec3(24.0, 24.0, 3.0), pisPf * 24.0)`],[`vnoise(P * 600.0)`,`vnoiseL(P * 600.0, pisPf * 600.0)`],[`vnoise(P * 22.0)`,`vnoiseL(P * 22.0, pisPf * 22.0)`],[`vnoise(P * 300.0)`,`vnoiseL(P * 300.0, pisPf * 300.0)`],[`float twr = smoothstep(0.9, 0.99, N.z) * smoothstep(0.3, 0.7, fbm2(P * 2.0)) * uP1.x;`,`float twr = N.z <= 0.9 ? 0.0 : smoothstep(0.9, 0.99, N.z) * smoothstep(0.3, 0.7, fbm2(P * 2.0)) * uP1.x;`],[`float n2 = fbm3(P * 30.0);`,`float n2 = fbm3L(P * 30.0, pisPf * 30.0);`]],_=[[`  float tmix = smoothstep(0.38, 0.62, fbm2(P * 0.09));
`,`  float tmix = 0.0;
`],[`  if (uF.x > 0.5) {
    td = triTex2(`,`  if (uF.x > 0.5) {
    tmix = smoothstep(0.38, 0.62, fbm2Z(P * 0.09));
    td = triTex2(`]],v=[[`float lum3(vec3 c) {`,`float fbm2Z(vec3 p) { return (textureLod(tNoise3, p * 0.015625, 0.0).r + 0.5 * textureLod(tNoise3, p * 0.0317 + 0.37, 0.0).g) / 1.5; }
float lum3(vec3 c) {`]],y=[[`    float fp = smoothstep(0.35, 0.75, s2.g) * hand * vert * smoothstep(0.42, 0.62, fbm2(P * 3.0)) * uErW0.z;`,`    float fp = smoothstep(0.35, 0.75, s2.g) * hand * vert * uErW0.z;
    if (fp > 0.0) fp *= smoothstep(0.42, 0.62, fbm2Z(P * 3.0));`],[`    float run = smoothstep(0.3, 0.8, lk.r) * vert * smoothstep(0.44, 0.62, fbm2(P * vec3(2.0, 2.0, 0.25))) * uErW0.w;`,`    float run = smoothstep(0.3, 0.8, lk.r) * vert * uErW0.w;
    if (run > 0.0) run *= smoothstep(0.44, 0.62, fbm2Z(P * vec3(2.0, 2.0, 0.25)));`],[`    float du = up * smoothstep(0.4, 0.72, fbm3(P * 1.7) + (s1.b - 0.5) * 0.5) * uErW1.x * (1.0 - fp);`,`    float du = up * uErW1.x * (1.0 - fp);
    if (du > 0.0) du *= smoothstep(0.4, 0.72, fbm3(P * 1.7) + (s1.b - 0.5) * 0.5);`],[`    kick *= mix(0.6, 1.0, fbm2(P * 4.0));`,`    if (kick > 0.0) kick *= mix(0.6, 1.0, fbm2Z(P * 4.0));`],[`    float smear = smoothstep(0.52, 0.75, fbm3(P * vec3(0.6, 2.5, 1.0))) * smoothstep(0.4, 0.6, s1.b);`,`    float smear = smoothstep(0.4, 0.6, s1.b);
    if (smear > 0.0) smear *= smoothstep(0.52, 0.75, fbm3(P * vec3(0.6, 2.5, 1.0)));`],[`    wcol *= mix(1.0, mix(0.3, 0.5, fbm2(P * 1.3)), tt);`,`    if (tt > 0.0) wcol *= mix(1.0, mix(0.3, 0.5, fbm2Z(P * 1.3)), tt);`]];function b(e,t){let n=[];return t.forEach(([t,r],i)=>{let a=e.indexOf(t);a<0||e.indexOf(t,a+1)>=0||(e=e.slice(0,a)+r+e.slice(a+t.length),n.push(i))}),[e,n]}var x=new URLSearchParams(typeof location<`u`?location.search:``),S=(e,t)=>x.get(e)===null?t:+x.get(e),C=new i(S(`lr`,.5),S(`ls`,.12),S(`lf`,1),S(`lo`,.85)),w=new i(S(`ld`,.9),S(`le`,.8),S(`lk`,1),S(`lp`,1)),T=`/kod-gercek/tex/`,E=[`leak017a`,`fingerprints004`,`surfaceimperfections013`,`scratches003`],D={value:null},O=null;function k(e){return new Promise(t=>{let n=new Image;n.src=e,n.decode().then(()=>t(n),()=>t(null))})}function A(){return O??=(async()=>{let t=1024,n=new Uint8Array(t*t*4).fill(128),r=document.createElement(`canvas`);r.width=r.height=t;let i=r.getContext(`2d`,{willReadFrequently:!0}),o=await Promise.all(E.map(e=>k(T+e+`.jpg`)));for(let[e,r]of o.entries()){if(await new Promise(e=>setTimeout(e,0)),!r)continue;i.drawImage(r,0,0,t,t);let a=i.getImageData(0,0,t,t).data;for(let r=0;r<t*t;r++)n[r*4+e]=a[r*4]*54+a[r*4+1]*183+a[r*4+2]*19>>8}let u=new l(n,t,t,s);u.wrapS=u.wrapT=c,u.generateMipmaps=!0,u.minFilter=e,u.magFilter=a,u.anisotropy=8,u.needsUpdate=!0,D.value=u})(),O}var j={env:S(`env`,.045),probe:S(`probe`,1.5),haze:S(`haze`,5e-4),grade:{exposure:S(`ev`,1.5),sat:S(`sat`,.72),contrast:S(`kon`,1.22),lift:0,bloom:.045,ao:1,vignette:.24},wb:[1.05,1,.92]},M=new n(S(`fe`,.3),S(`be`,.5),S(`bb`,.4)),N=e=>`
{
  float bil = 1.0 - smoothstep(-3.05, -2.3, vSP.z);
  float inER2 = step(-36.3, vSP.x) * step(vSP.x, -23.7) * step(abs(vSP.y), 7.3);
  radiance *= mix(1.0, ${e?`uErEnv.x`:`1.0`} * mix(1.0, uErEnv.y, bil), inER2);
  iblIrradiance *= mix(1.0, mix(1.0, uErEnv.z, bil), inER2);
}`,P=e=>`
if (uErScrA[${e}].w > 0.0) {
  vec3 sL = uErScrA[${e}].xyz - vSP, sAx = uErScrB[${e}].xyz - uErScrA[${e}].xyz;
  float sD = length(sAx), sl = max(length(sL), 0.01), sAl = -dot(sL, sAx) / max(sD, 1e-4);
  if (sD > 1e-3 && sAl > 1e-3) {
    float sPerp = length(-sL - sAx * (sAl / sD)) * sD / sAl, sSig = max(uErScrB[${e}].w, 0.003);
    float sM = exp(-0.5 * sPerp * sPerp / (sSig * sSig)) * min(sD * sD / (sl * sl), 4.0);
    if (sM > 0.002) {
      IncidentLight sLi;
      sLi.direction = normalize((viewMatrix * vec4(sL.x, sL.z, -sL.y, 0.0)).xyz);
      sLi.color = uErScrC[${e}] * (uErScrA[${e}].w * sM);
      sLi.visible = true;
      RE_Direct(sLi, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
    }
  }
}`,F=[`a`,`b`].filter(e=>u.has(e)).join(``);function I(e,t){let n=[];return u.has(`a`)&&n.push(...g,...y),u.has(`b`)&&t!==`chequer`&&n.push(...u.has(`a`)?[]:v,..._),b(e,n)[0]}var L={uErW0:{value:C},uErW1:{value:w},uErEnv:{value:M},...m},R=new WeakSet;function z(e,t=7,n=1){e.traverse(e=>{let t=e;if(t.isMesh)for(let e of Array.isArray(t.material)?t.material:[t.material]){if(R.has(e))continue;R.add(e);let t=e.customProgramCacheKey(),r=t.startsWith(`w-`)?t.slice(2).replace(`-cut`,``):``;if(!r||r===`hull`||r===`glass`)continue;let i=r===`chequer`||r===`walkway`,a=i||e.name===`yol_boya`||e.name===`M_tank_top`,o=e.name===`M_ic_yapi_gri`&&n<1?`if (vSP.x > -36.3 && vSP.x < -23.7) wcol *= ${n.toFixed(3)};\n  `:``,s=e.onBeforeCompile;e.onBeforeCompile=(t,n)=>{if(s.call(e,t,n),Object.assign(t.uniforms,L),t.uniforms.cWear&&t.uniforms.cWear.value.setRGB(.06,.055,.05),e.name===`etiket_alu`&&t.uniforms.uP0){let e=t.uniforms.uP0.value;e.x=S(`ear`,.62),e.z=S(`eam`,.35)}e.name===`alu_kaplama`&&t.uniforms.uP0&&(t.uniforms.uP0.value.x=S(`alu`,.5)),e.name===`alu`&&t.uniforms.uP0&&(t.uniforms.uP0.value.x=.58),e.name===`perde_krem`&&t.uniforms.uP1&&(t.uniforms.uP1.value.y=S(`pg`,.18)),t.uniforms.tAux=D,t.fragmentShader=t.fragmentShader.replace(`uniform vec4 uF;`,`uniform vec4 uF;
uniform vec4 uErW0;
uniform vec4 uErW1;
uniform vec3 uErEnv;
uniform vec4 uErScrA[2];
uniform vec4 uErScrB[2];
uniform vec3 uErScrC[2];
uniform vec2 uErLeak;`).replace(`diffuseColor.rgb = wcol;`,h(i)+`
  `+o+`diffuseColor.rgb = wcol;`).replace(`#include <lights_fragment_maps>`,`#include <lights_fragment_maps>
`+N(a)+P(0)+P(1)),F&&(t.fragmentShader=I(t.fragmentShader,r))};let c=t+(a?`-erw`:`-er`)+(o?`-d`:``)+(F?`-boya`+F:``);e.customProgramCacheKey=()=>c,e.needsUpdate=!0}});let r=p(`lamba`);r.emissiveIntensity=t}d({ibre:{color:f(18,18,18),rough:.5,grime:0,rvar:.05,peel:.2},led_yesil_2:{kind:`emit`,color:f(10,10,10),emissive:[.2,1,.3],emissiveIntensity:6}});var B=class{group=new t;moving=new Set;started=!1;needles=[];lamp=null;lampOn=6;m=new o;r=new o;constructor(e,t){t.traverse(e=>{let t=e;if(!t.isMesh)return;let n=t;if(n.isInstancedMesh&&t.userData.mat===`ibre`){let e=Array.from({length:n.count},(e,t)=>{let r=new o;return n.getMatrixAt(t,r),r});this.needles.push({im:n,base:e,ph:e.map(e=>(e.elements[12]*7.3+e.elements[13]*3.1+e.elements[14]*5.7)%6.283)}),n.instanceMatrix.setUsage(r),this.moving.add(n)}t.userData.mat===`led_yesil_2`&&(this.lamp=t.material,this.lampOn=this.lamp.emissiveIntensity,this.moving.add(t))})}update(e,t){this.started=!0;for(let t of this.needles){for(let n=0;n<t.base.length;n++){let r=t.ph[n],i=.012*Math.sin(e*2*Math.PI*12.5+r)+.008*Math.sin(e*2*Math.PI*7.1+r*1.7)+.05*Math.sin(e*.9+r)*Math.sin(e*.31+r*.5);this.m.multiplyMatrices(t.base[n],this.r.makeRotationZ(i)),t.im.setMatrixAt(n,this.m)}t.im.instanceMatrix.needsUpdate=!0}if(this.lamp){let t=(e+.3)%1;this.lamp.emissiveIntensity=t<.35?this.lampOn:this.lampOn*.04}}};export{w as a,P as i,M as n,A as o,j as r,z as s,B as t};