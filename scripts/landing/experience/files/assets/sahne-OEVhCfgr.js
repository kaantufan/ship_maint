import{$ as e,At as t,B as n,C as r,Ct as i,Dt as a,Ft as o,I as s,K as c,L as l,Mt as u,N as d,Nt as f,Pt as p,Q as m,T as h,W as g,X as _,Y as v,Z as y,_ as b,b as x,bt as S,dt as C,et as w,ft as T,gt as E,h as D,ht as O,it as k,jt as ee,kt as te,l as ne,m as A,n as re,o as ie,q as ae,r as oe,s as se,tt as ce,vt as le,w as ue,x as de,yt as fe,z as pe}from"./vendor-three-rucwKEMj.js";import{a as me,i as he,u as ge}from"./yeni-fnwHQbDW.js";function _e(){let e=new Uint8Array(1048576),t=new x(e,64,64,64);t.format=T,t.type=te,t.minFilter=t.magFilter=g,t.wrapS=t.wrapT=t.wrapR=E,t.unpackAlignment=1;let n=globalThis.requestIdleCallback,r=()=>{ve(64,e),t.needsUpdate=!0};return n?n(r,{timeout:1e3}):setTimeout(r,0),t}function ve(e,t){let n=e*e*e*4,r=new Float32Array(n),i=new Float32Array(n),a=1234567;for(let e=0;e<n;e++)a=a*1664525+0x3c6ef35f>>>0,r[e]=a/4294967296;for(let t of[4,4*e,4*e*e]){let a=t*e;for(let o=0;o<n;o++){let n=o-o%a+o%t,s=(o-n)/t|0;i[o]=r[n+(s+e-1)%e*t]+2*r[o]+r[n+(s+1)%e*t]}[r,i]=[i,r]}for(let e=0;e<n;e++)t[e]=Math.max(0,Math.min(255,Math.round((.5+(r[e]/64-.5)*3.2)*255)))}var ye=`
uniform highp sampler3D tNoise3;
float vnoise(vec3 x) { return texture(tNoise3, x * 0.015625).r; }
vec4 vnoise4(vec3 x) { return texture(tNoise3, x * 0.015625); }
float n_hash(vec3 p) { p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
// Blender-like fBm in 0..1 (scale = features per metre); fixed octave counts keep the compiled code small
float fbm2(vec3 p) { return (texture(tNoise3, p * 0.015625).r + 0.5 * texture(tNoise3, p * 0.0317 + 0.37).g) / 1.5; }
float fbm3(vec3 p) { return (texture(tNoise3, p * 0.015625).r + 0.55 * texture(tNoise3, p * 0.0317 + 0.37).g + 0.3 * texture(tNoise3, p * 0.0641 + 0.71).b) / 1.85; }
float fbm4(vec3 p) { return (texture(tNoise3, p * 0.015625).r + 0.6 * texture(tNoise3, p * 0.0317 + 0.37).g + 0.36 * texture(tNoise3, p * 0.0641 + 0.71).b + 0.22 * texture(tNoise3, p * 0.1289 + 0.13).a) / 2.18; }
float mr(float v, float a, float b, float c, float d) { return mix(c, d, clamp((v - a) / (b - a), 0.0, 1.0)); }
float mrs(float v, float a, float b, float c, float d) { return mix(c, d, smoothstep(0.0, 1.0, clamp((v - a) / (b - a), 0.0, 1.0))); }
float lum3(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`,be=`
vec3 triW(vec3 n) { vec3 w = pow(abs(n), vec3(4.0)); return w / (w.x + w.y + w.z + 1e-5); }
vec4 triTex(sampler2D t, vec3 p, vec3 w, float size) {
  return texture(t, p.yz / size) * w.x + texture(t, p.xz / size) * w.y + texture(t, p.xy / size) * w.z;
}
// two scales mixed by a soft noise: no visible repeat over the 90 m hull
vec4 triTex2(sampler2D t, vec3 p, vec3 w, float size, float m) {
  vec3 q = p.yxz * vec3(1.0, 1.0, 1.0) + vec3(3.7, 1.3, 5.1);
  vec4 a = triTex(t, p, w, size);
  vec4 b = texture(t, q.xz / (size * 0.61)) * w.x + texture(t, q.yz / (size * 0.61)) * w.y + texture(t, q.yx / (size * 0.61)) * w.z;
  return mix(a, b, m);
}
// tangent-space (OpenGL) normal map, box-projected, whiteout blend -> ship-space normal
vec3 triNormal(sampler2D t, vec3 p, vec3 n, vec3 w, float size, float strength) {
  vec3 tx = texture(t, p.yz / size).xyz * 2.0 - 1.0;
  vec3 ty = texture(t, p.xz / size).xyz * 2.0 - 1.0;
  vec3 tz = texture(t, p.xy / size).xyz * 2.0 - 1.0;
  tx.xy *= strength; ty.xy *= strength; tz.xy *= strength;
  tx = vec3(tx.xy + n.yz, abs(tx.z) * n.x);
  ty = vec3(ty.xy + n.xz, abs(ty.z) * n.y);
  tz = vec3(tz.xy + n.xy, abs(tz.z) * n.z);
  return normalize(tx.zxy * w.x + ty.xzy * w.y + tz.xyz * w.z);
}
`,xe=e=>{let t=new URLSearchParams(e).get(`pis`);return t===`1`||t===`isik`||t===`geo`||t===`parcaisik`?`yukle`:t===`ayir`||t===`kaynak`?t:null},Se=typeof location<`u`?new URLSearchParams(location.search).get(`pis`):null,Ce=typeof location<`u`?xe(location.search):null,we=Se===`geo`||Se===`isik`,Te=Se===`isik`,Ee=Se===`parcaisik`,De=typeof location<`u`?(e=>{let t=new URLSearchParams(e).get(`boya`)??``;return new Set((t===`1`?`abc`:t).split(``).filter(e=>`abc`.includes(e)))})(location.search):new Set,j=e=>typeof e==`number`&&Number.isFinite(e);function Oe(e){if(!e||typeof e!=`object`)return null;let t=e;if(t.surum!==1||!Array.isArray(t.atlaslar)||!t.atlaslar.length)return null;for(let e of t.atlaslar){if(!e||!M(e.ad)||!M(e.glb)||!(e.nrm===null||M(e.nrm))||!j(e.ucgen)||!Array.isArray(e.kaynak)||!e.kaynak.length||!e.kaynak.every(e=>e&&M(e.ad)&&j(e.ucgen)&&e.ucgen>0&&[e.xAlt,e.xUst].every(e=>e===void 0||j(e)))||!e.malzeme||typeof e.malzeme!=`object`||!Object.keys(e.malzeme).length)return null;for(let t of Object.values(e.malzeme))if(!t||!M(t.kaynak)||typeof t.ad!=`string`||!e.kaynak.some(e=>e.ad===t.kaynak)||!(t.satir===null||Array.isArray(t.satir)&&t.satir.length===36&&t.satir.every(j)))return null;if(e.isik!==void 0&&!(e.isik&&M(e.isik.png)&&j(e.isik.aralik)&&e.isik.aralik>0&&e.isik.aralik<=256)||e.maske!==void 0&&!(e.maske&&M(e.maske.png)))return null}return t}function ke(e,t,n,r=2e-4){let i=-1;for(let a=0;a<t;a++){let t=!0;for(let i=0;i<36&&t;i++)i!==3&&i!==7&&i!==11&&!(Math.abs(e[36*a+i]-n[i])<=r)&&(t=!1);if(t){if(i<0)i=a;else for(let t=0;t<36;t++)if(e[36*a+t]!==e[36*i+t])return-2}}return i}var M=e=>typeof e==`string`&&e.length>0&&!e.includes(`..`),Ae=e=>!!e&&typeof e==`object`&&M(e.png)&&(e.ktx2===void 0||M(e.ktx2));function je(e){if(!e||typeof e!=`object`)return null;let t=e;if(t.surum!==1||!Array.isArray(t.dugumler)||!t.dugumler.length)return null;for(let e of t.dugumler)if(!e||!M(e.ad)||!M(e.glb)||!Array.isArray(e.yerine)||!e.yerine.every(M)||!Ae(e.albedo)||!Ae(e.orm)||!Ae(e.normal)||!Ae(e.isik)||!(typeof e.isikAralik==`number`&&e.isikAralik>0&&e.isikAralik<=256)||e.kes!==void 0&&typeof e.kes!=`boolean`||e.kesim!==void 0&&!(e.kesim&&M(e.kesim.ad)&&[e.kesim.xAlt,e.kesim.xUst].every(e=>e===void 0||Number.isFinite(e))))return null;return t}var N=Math.PI*2,P=class{v=[];e=[];f=[];crease=48;addV(e,t,n,r=0){return this.v.push(e,t,n),this.e.push(r),this.v.length/3-1}face(...e){this.f.push(e)}merge(e,t){let n=this.v.length/3,r=new f;for(let n=0;n<e.v.length;n+=3)r.set(e.v[n],e.v[n+1],e.v[n+2]),t&&r.applyMatrix4(t),this.v.push(r.x,r.y,r.z);this.e.push(...e.e);for(let t of e.f)this.f.push(t.map(e=>e+n));return this}transform(e){let t=new f;for(let n=0;n<this.v.length;n+=3)t.set(this.v[n],this.v[n+1],this.v[n+2]).applyMatrix4(e),this.v[n]=t.x,this.v[n+1]=t.y,this.v[n+2]=t.z;return this}flip(){for(let e of this.f)e.reverse();return this}};function Me(e,t,n=48,r){let i=new P;i.crease=n,e.forEach((e,t)=>i.addV(e[0],e[1],e[2],r?r[t]:0));for(let e of t)i.f.push([...e]);return i}var Ne=new f,Pe=new f,F=new f,I=class{a=new Float32Array(1024);length=0;room(e){if(this.length+e<=this.a.length)return;let t=new Float32Array(Math.max(this.a.length*2,this.length+e));t.set(this.a.subarray(0,this.length)),this.a=t}push3(e,t,n){this.room(3);let r=this.a,i=this.length;r[i]=e,r[i+1]=t,r[i+2]=n,this.length=i+3}push1(e){this.room(1),this.a[this.length++]=e}arr(){return this.a.slice(0,this.length)}},Fe=()=>({pos:new I,nrm:new I,edg:new I}),Ie=e=>{for(;;){let t=e.next();if(t.done)return t.value}};function*Le(e,t,n){let r=e.edg.length,i=e.pos.a,a=e.nrm.a,o=e.edg.a,s=new Uint32Array(i.buffer,0,r*3),c=new Uint32Array(a.buffer,0,r*3),l=new Uint32Array(o.buffer,0,r),u=1<<Math.ceil(Math.log2(r*2+2)),d=new Int32Array(u).fill(-1),f=new Uint32Array(r),p=new Uint32Array(r),m=(e,t)=>s[e*3]===s[t*3]&&s[e*3+1]===s[t*3+1]&&s[e*3+2]===s[t*3+2]&&c[e*3]===c[t*3]&&c[e*3+1]===c[t*3+1]&&c[e*3+2]===c[t*3+2]&&l[e]===l[t],h=0;for(let e=0;e<r;e++){(e&65535)==65535&&(yield);let t=0x811c9dc5;for(let n=0;n<3;n++)t=Math.imul(t^s[e*3+n],16777619),t=Math.imul(t^c[e*3+n],16777619);t=Math.imul(t^l[e],16777619);for(let n=(t^t>>>15)&u-1;;n=n+1&u-1){let t=d[n];if(t<0){d[n]=h,f[h]=e,p[e]=h++;break}if(m(f[t],e)){p[e]=t;break}}}let g=new Float32Array(h*3),_=new Float32Array(h*3),v=new Float32Array(h);for(let e=0;e<h;e++){let t=f[e];g[e*3]=i[t*3],g[e*3+1]=i[t*3+1],g[e*3+2]=i[t*3+2],_[e*3]=a[t*3],_[e*3+1]=a[t*3+1],_[e*3+2]=a[t*3+2],v[e]=o[t]}t.setAttribute(`position`,new A(g,3)),t.setAttribute(`normal`,new A(_,3)),t.setAttribute(`edge`,new A(v,1)),n&&t.setAttribute(`cutEn`,new A(new Float32Array(h).fill(1),1)),t.setIndex(new A(h<=65536?Uint16Array.from(p):p,1))}function*Re(e,t,n){let r=e.v.length/3,i=new Float64Array(e.v.length),a=new f;for(let n=0;n<r;n++)a.set(e.v[n*3],e.v[n*3+1],e.v[n*3+2]),t&&a.applyMatrix4(t),i[n*3]=a.x,i[n*3+1]=a.y,i[n*3+2]=a.z;let o=e.f.length,s=new Float64Array(o*3),c=new Float64Array(o);for(let t=0;t<o;t++){(t&4095)==4095&&(yield);let n=e.f[t],r=0,a=0,o=0;for(let e=0;e<n.length;e++){let t=n[e]*3,s=n[(e+1)%n.length]*3;r+=(i[t+1]-i[s+1])*(i[t+2]+i[s+2]),a+=(i[t+2]-i[s+2])*(i[t]+i[s]),o+=(i[t]-i[s])*(i[t+1]+i[s+1])}let l=Math.hypot(r,a,o);c[t]=l/2,l>1e-14&&(r/=l,a/=l,o/=l),s[t*3]=r,s[t*3+1]=a,s[t*3+2]=o}let l=Array.from({length:r},()=>[]);for(let t=0;t<o;t++)for(let n of e.f[t])l[n].push(t);let u=Math.cos(e.crease*Math.PI/180),d=e.crease>0,p=(e,t,n)=>{let r=s[t*3],i=s[t*3+1],a=s[t*3+2];if(!d)return n.set(r,i,a);let o=0,f=0,p=0;for(let t of l[e]){let e=s[t*3],n=s[t*3+1],l=s[t*3+2];if(r*e+i*n+a*l>=u){let r=Math.max(c[t],1e-9);o+=e*r,f+=n*r,p+=l*r}}let m=Math.hypot(o,f,p);return m>1e-14?n.set(o/m,f/m,p/m):n.set(r,i,a)},m=new f,h=new f,g=new f;for(let t=0;t<o;t++){(t&4095)==4095&&(yield);let r=e.f[t];if(r.length<3||c[t]<1e-12)continue;let a;a=r.length===3?[[0,1,2]]:r.length===4?[[0,1,2],[0,2,3]]:ze(i,r,s[t*3],s[t*3+1],s[t*3+2]);for(let[o,s,c]of a){let a=r[o],l=r[s],u=r[c];p(a,t,m),p(l,t,h),p(u,t,g),n.pos.push3(i[a*3],i[a*3+1],i[a*3+2]),n.pos.push3(i[l*3],i[l*3+1],i[l*3+2]),n.pos.push3(i[u*3],i[u*3+1],i[u*3+2]),n.nrm.push3(m.x,m.y,m.z),n.nrm.push3(h.x,h.y,h.z),n.nrm.push3(g.x,g.y,g.z),n.edg.push3(e.e[a],e.e[l],e.e[u])}}}function ze(e,t,n,r,a){let o=Math.abs(n),s=Math.abs(r),c=Math.abs(a),l=t.map(t=>{let i=e[t*3],l=e[t*3+1],d=e[t*3+2];return c>=o&&c>=s?new u(i,a>=0?l:-l):o>=s?new u(l,n>=0?d:-d):new u(d,r>=0?i:-i)}),d=i.triangulateShape(l,[]),f=i.area(l);return d.map(e=>f>=0?e:[e[0],e[2],e[1]])}var Be=(e=0,t=0,n=0)=>new v().makeTranslation(e,t,n),Ve=e=>new v().makeRotationX(e),He=e=>new v().makeRotationY(e),Ue=e=>new v().makeRotationZ(e),We=(e,t=e,n=e)=>new v().makeScale(e,t,n);function Ge(...e){let t=new v;for(let n of e)t.multiply(n);return t}var L=e=>new f(e[0],e[1],e[2]);function R(e,t=[0,0,1],n){let r=L(t).normalize(),i;i=n?L(n):(Math.abs(r.z)<.95?new f(0,0,1):new f(1,0,0)).clone().cross(r),i.sub(r.clone().multiplyScalar(i.dot(r))).normalize();let a=r.clone().cross(i),o=new v().makeBasis(i,a,r);return o.setPosition(e[0],e[1],e[2]),o}function Ke(e,t,n=4,r=!0){let i=[],a=e.length,o=e[0].length,s=e=>o===3?new f(e[0],e[1],e[2]):new f(e[0],e[1],0),c=e=>o===3?[e.x,e.y,e.z]:[e.x,e.y];r||i.push([...e[0]]);let l=+!r,u=r?a:a-1;for(let r=l;r<u;r++){let o=s(e[(r-1+a)%a]),l=s(e[r]),u=s(e[(r+1)%a]),d=Array.isArray(t)?t[r]:t,f=o.clone().sub(l),p=u.clone().sub(l),m=f.length(),h=p.length();if(d<=0||m<1e-9||h<1e-9){i.push(c(l));continue}f.normalize(),p.normalize();let g=Math.acos(Math.max(-1,Math.min(1,f.dot(p))));if(g>Math.PI-1e-4||g<1e-4){i.push(c(l));continue}let _=d/Math.tan(g/2);_=Math.min(_,m*.5,h*.5),d=_*Math.tan(g/2);let v=l.clone().add(f.clone().multiplyScalar(_)),y=l.clone().add(p.clone().multiplyScalar(_)),b=f.clone().add(p).normalize(),x=l.clone().add(b.multiplyScalar(d/Math.sin(g/2))),S=v.clone().sub(x),C=y.clone().sub(x),w=Math.acos(Math.max(-1,Math.min(1,S.clone().normalize().dot(C.clone().normalize()))));for(let e=0;e<=n;e++){let t=e/n,r=w>1e-6?Math.sin((1-t)*w)/Math.sin(w):1-t,a=w>1e-6?Math.sin(t*w)/Math.sin(w):t;i.push(c(x.clone().add(S.clone().multiplyScalar(r)).add(C.clone().multiplyScalar(a))))}}return r||i.push([...e[a-1]]),i}var qe=(e,t,n=8)=>Ke(e,t,n,!1);function Je(e,t,n,r=4){let i=[[e/2,-t/2],[e/2,t/2],[-e/2,t/2],[-e/2,-t/2]];return n>0?Ke(i,n,r):i}function Ye(e,t=24,n=0,r=0){return Array.from({length:t},(i,a)=>[n+e*Math.cos(N*a/t),r+e*Math.sin(N*a/t)])}function Xe(e,t,n=0,r=3){if(n<=0)return[[-e/2,-t/2],[e/2,-t/2],[e/2,t/2],[-e/2,t/2]];let i=[];for(let[a,o,s]of[[e/2-n,-t/2+n,-90],[e/2-n,t/2-n,0],[-e/2+n,t/2-n,90],[-e/2+n,-t/2+n,180]])for(let e=0;e<=r;e++){let t=(s+90*e/r)*Math.PI/180;i.push([a+n*Math.cos(t),o+n*Math.sin(t)])}return i}var z=e=>e.reduce((t,n,r)=>{let i=e[(r+1)%e.length];return t+n[0]*i[1]-i[0]*n[1]},0);function Ze(e,t){let n=z(e)>0?1:-1,r=e.length;return e.map((i,a)=>{let o=e[(a-1+r)%r],s=e[(a+1)%r],c=i[0]-o[0],l=i[1]-o[1],u=s[0]-i[0],d=s[1]-i[1],f=Math.hypot(c,l)||1,p=Math.hypot(u,d)||1;c/=f,l/=f,u/=p,d/=p;let m=-l*n,h=c*n,g=-d*n,_=u*n,v=m+g,y=h+_,b=Math.hypot(v,y)||1;v/=b,y/=b;let x=Math.max(.3,v*m+y*h);return[i[0]+v*t/x,i[1]+y*t/x]})}function Qe(e,t,n,r=.004){if(V&&r>1e-6){let i=$e(e,t,n,r);return B.set(i,{tur:`box`,r:0,seg:0,bev:r,yap:i=>$e(e,t,n,i.bev??r)}),i}return $e(e,t,n,r)}function $e(e,t,n,r){let i=e/2,a=t/2,o=n/2,s=new P;s.crease=50;let c=Math.min(r,i*.45,a*.45,o*.45);if(c<=1e-6){[[-i,-a,-o],[i,-a,-o],[i,a,-o],[-i,a,-o],[-i,-a,o],[i,-a,o],[i,a,o],[-i,a,o]].forEach(e=>s.addV(e[0],e[1],e[2],0));for(let e of[[0,3,2,1],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]])s.face(...e);return s.crease=30,s}let l=i-c,u=a-c,d=o-c,f=(e,t)=>[-e,-t,t,e],p=new Map,m=(e,t,n)=>{let r=Math.max(-l,Math.min(l,e)),i=Math.max(-u,Math.min(u,t)),a=Math.max(-d,Math.min(d,n)),o=e-r,f=t-i,m=n-a,h=Math.hypot(o,f,m),g=e,_=t,v=n,y=0;h>1e-9&&(o/=h,f/=h,m/=h,g=r+o*c,_=i+f*c,v=a+m*c),+(Math.abs(o)>1e-6)+ +(Math.abs(f)>1e-6)+ +(Math.abs(m)>1e-6)>=2&&(y=1);let b=`${g.toFixed(6)},${_.toFixed(6)},${v.toFixed(6)}`,x=p.get(b);return x===void 0&&(x=s.addV(g,_,v,y),p.set(b,x)),x},h=[[0,0,0,f(a,u),f(o,d),(e,t)=>[i,e,t]],[0,0,0,f(o,d),f(a,u),(e,t)=>[-i,t,e]],[0,0,0,f(o,d),f(i,l),(e,t)=>[t,a,e]],[0,0,0,f(i,l),f(o,d),(e,t)=>[e,-a,t]],[0,0,0,f(i,l),f(a,u),(e,t)=>[e,t,o]],[0,0,0,f(a,u),f(i,l),(e,t)=>[t,e,-o]]];for(let[,,,e,t,n]of h){let r=e.map(e=>t.map(t=>{let r=n(e,t);return m(r[0],r[1],r[2])}));for(let e=0;e<3;e++)for(let t=0;t<3;t++){let n=[r[e][t],r[e+1][t],r[e+1][t+1],r[e][t+1]],i=[...new Set(n)];i.length>=3&&s.face(...i.length===4?n:i)}}return s}var et=1,B=new WeakMap,V=null;function*tt(e,t){try{for(;;){V=e;let n;try{n=t.next()}finally{V=null}if(n.done)return n.value;yield}}finally{t.return(void 0)}}function H(e){if(et===1||e<=8)return e;let t=e%4==0?4:e%2==0?2:1;return Math.max(8,t*Math.round(e*et/t))}function*nt(e,t){try{for(;;){et=e;let n;try{n=t.next()}finally{et=1}if(n.done)return n.value;yield}}finally{t.return(void 0)}}function rt(e,t=32,n=!0,r=0,i=40){if(t=H(t),V){let a=it(e,t,n,r,i);return B.set(a,{tur:`lathe`,r:Math.max(...e.map(e=>e[0])),seg:t,cizgi:e,yap:a=>it(a.cizgi??e,a.seg??t,n,r,i)}),a}return it(e,t,n,r,i)}function it(e,t,n,r,i){let a=new P;a.crease=i;let o=[],s=e.length;for(let n=0;n<s;n++){let[i,c]=e[n],l=0;if(n>0&&n<s-1){let t=e[n-1],r=e[n+1],a=i-t[0],o=c-t[1],s=r[0]-i,u=r[1]-c,d=Math.hypot(a,o),f=Math.hypot(s,u);if(d>1e-9&&f>1e-9){let e=(a*s+o*u)/(d*f);l=Math.min(1,Math.max(0,(.985-e)*4)),Math.min(d,f)<.02&&(l=Math.max(l,.6))}}i<1e-7?o.push([a.addV(0,0,c,0)]):o.push(Array.from({length:t},(e,n)=>a.addV(i*Math.cos(r+N*n/t),i*Math.sin(r+N*n/t),c,l)))}for(let e=0;e<s-1;e++){let n=o[e],r=o[e+1];if(n.length!==1||r.length!==1)for(let e=0;e<t;e++){let i=(e+1)%t;n.length===1?a.face(n[0],r[e],r[i]):r.length===1?a.face(n[e],r[0],n[i]):a.face(n[e],r[e],r[i],n[i])}}return n&&o[0].length>1&&a.face(...o[0]),n&&o[s-1].length>1&&a.face(...[...o[s-1]].reverse()),at(a),a}function at(e){let t=e.v.length/3,n=0,r=0,i=0;for(let a=0;a<t;a++)n+=e.v[a*3],r+=e.v[a*3+1],i+=e.v[a*3+2];n/=t,r/=t,i/=t;let a=0;for(let t of e.f){if(t.length<3)continue;let o=t[0]*3,s=t[1]*3,c=t[2]*3;Ne.set(e.v[s]-e.v[o],e.v[s+1]-e.v[o+1],e.v[s+2]-e.v[o+2]),Pe.set(e.v[c]-e.v[o],e.v[c+1]-e.v[o+1],e.v[c+2]-e.v[o+2]),F.crossVectors(Ne,Pe),a+=F.x*(e.v[o]-n)+F.y*(e.v[o+1]-r)+F.z*(e.v[o+2]-i)}a<0&&e.flip()}var ot=(e,t,n=3)=>Ke(e,t,n,!1);function st(e,t,n=.003,r=3,i=0){return n=Math.min(n,e*.45,t*.45),ot([[0,i],[e,i],[e,i+t],[0,i+t]],n,r)}function ct(e,t,n=0,r=2,i=0){let a=e.map(e=>[e[0],e[1]]);z(a)<0&&(a=a.reverse());let o=new P;o.crease=50,n=Math.min(n,t*.45);let s=[];if(n>0){for(let e=0;e<=r;e++){let t=Math.PI/2*(e/r);s.push([n*(1-Math.sin(t)),i+n*(1-Math.cos(t)),e===r?.3:1])}for(let e=0;e<=r;e++){let a=Math.PI/2*(e/r);s.push([n*(1-Math.cos(a)),i+t-n+n*Math.sin(a),e===0?.3:1])}}else s.push([0,i,1],[0,i+t,1]);let c=s.map(([e,t,n])=>(e>0?Ze(a,e):a).map(e=>o.addV(e[0],e[1],t,n))),l=a.length;for(let e=0;e<c.length-1;e++)for(let t=0;t<l;t++){let n=(t+1)%l;o.face(c[e][t],c[e][n],c[e+1][n],c[e+1][t])}return o.face(...[...c[0]].reverse()),o.face(...c[c.length-1]),o}function lt(e,t,n=32,r=12){if(n=H(n),r=H(r),V){let i=ut(e,t,n,r);return B.set(i,{tur:`torus`,r:e+t,seg:n,yap:i=>ut(e,t,i.seg??n,r)}),i}return ut(e,t,n,r)}function ut(e,t,n,r){let i=new P;i.crease=60;let a=[];for(let o=0;o<n;o++){let s=N*o/n,c=Math.cos(s),l=Math.sin(s);a.push(Array.from({length:r},(n,a)=>{let o=N*a/r;return i.addV((e+t*Math.cos(o))*c,(e+t*Math.cos(o))*l,t*Math.sin(o),0)}))}for(let e=0;e<n;e++){let t=a[e],o=a[(e+1)%n];for(let e=0;e<r;e++){let n=(e+1)%r;i.face(t[e],o[e],o[n],t[n])}}return i}function U(e,t={}){if(V&&!t.prof){let n=dt(e,t);return B.set(n,{tur:`sweep`,r:t.r??.01,seg:H(t.seg??16),cizgi:e,yap:n=>dt(n.cizgi??e,{...t,seg:n.seg??t.seg})}),n}return dt(e,t)}function dt(e,t){let n=t.r??.01,r=t.seg??16,i=t.caps??!0,a=t.closed??!1,o=t.prof??Ye(n,H(r)),s=e.map(e=>L(e)),c=s.length,l=[];for(let e=0;e<c;e++){let t;t=a?s[(e+1)%c].clone().sub(s[(e-1+c)%c]):e===0?s[1].clone().sub(s[0]):e===c-1?s[c-1].clone().sub(s[c-2]):s[e].clone().sub(s[e-1]).normalize().add(s[e+1].clone().sub(s[e]).normalize()),t.lengthSq()<1e-18&&(t=l[e-1]?.clone()??new f(1,0,0)),l.push(t.normalize())}let u=t.up?L(t.up):Math.abs(l[0].z)<.9?new f(0,0,1):new f(1,0,0),d=u.clone().sub(l[0].clone().multiplyScalar(u.dot(l[0]))).normalize(),p=new P;p.crease=t.crease??60;let m=[],h=new f;for(let e=0;e<c;e++){if(e>0){let t=d.clone().sub(l[e].clone().multiplyScalar(d.dot(l[e])));t.lengthSq()>1e-12&&(d=t.normalize())}let t=1;if(!a&&e>0&&e<c-1){let n=s[e].clone().sub(s[e-1]).normalize();t=1/Math.max(.5,n.dot(l[e]))}let n=l[e].clone().cross(d);m.push(o.map(([r,i])=>{if(h.copy(s[e]).add(d.clone().multiplyScalar(r)).add(n.clone().multiplyScalar(i)),t!==1){let n=s[e].clone().sub(s[e-1]).normalize(),r=h.clone().sub(s[e]),i=n.clone().sub(l[e].clone().multiplyScalar(n.dot(l[e])));if(i.lengthSq()>1e-12){i.normalize();let e=r.dot(i);h.add(i.multiplyScalar(e*(t-1)))}}return p.addV(h.x,h.y,h.z,0)}))}let g=o.length,_=a?c:c-1;for(let e=0;e<_;e++){let t=m[e],n=m[(e+1)%c];for(let e=0;e<g;e++){let r=(e+1)%g;p.face(t[e],t[r],n[r],n[e])}}if(i&&!a){for(let e of m[0])p.e[e]=1;for(let e of m[c-1])p.e[e]=1;p.face(...[...m[0]].reverse()),p.face(...m[c-1])}return ft(p,s[0],l[0],m[0]),p}function ft(e,t,n,r){if(e.f.length===0)return;let i=e.f[0],a=i[0]*3,o=i[1]*3,s=i[2]*3;Ne.set(e.v[o]-e.v[a],e.v[o+1]-e.v[a+1],e.v[o+2]-e.v[a+2]),Pe.set(e.v[s]-e.v[a],e.v[s+1]-e.v[a+1],e.v[s+2]-e.v[a+2]),F.crossVectors(Ne,Pe);let c=new f(e.v[a]-t.x,e.v[a+1]-t.y,e.v[a+2]-t.z);c.sub(n.clone().multiplyScalar(c.dot(n))),F.dot(c)<0&&e.flip()}function pt(e,t,n=.25){let r=e/Math.sqrt(3),i=Array.from({length:6},(e,t)=>[r*Math.cos(N*t/6+Math.PI/6),r*Math.sin(N*t/6+Math.PI/6)]),a=new P;a.crease=25;let o=t*n,s=Ze(i,o),c=i.map(e=>a.addV(e[0],e[1],0,1)),l=i.map(e=>a.addV(e[0],e[1],t-o,1)),u=s.map(e=>a.addV(e[0],e[1],t,1));for(let e=0;e<6;e++){let t=(e+1)%6;a.face(c[e],c[t],l[t],l[e]),a.face(l[e],l[t],u[t],u[e])}return a.face(...[...c].reverse()),a.face(...u),a}function mt(e,t,n,r=.01,i=.012,a,o,s=.006){let c=a??Math.min(e,t)*.1,l=ct(Je(e,t,c,4),n,r,2);for(let e=0;e<l.v.length;e+=3){let t=1-i*(l.v[e+2]/n);l.v[e]*=t,l.v[e+1]*=t,l.v[e+2]-=n/2}if(o!==void 0){let r=1-o/n*i,a=Je(e+s,t+s,c+s/2,4).map(([e,t])=>[e*r,t*r,o-n/2]);l.merge(U(a,{prof:Je(s*1.2,s*.7,s*.3,2),closed:!0,caps:!1}))}return l}function ht(e,t,n,r,a,o,s=!0){let c=L(n),l=L(r).normalize(),d=L(a).normalize(),f=l.clone().cross(d);s&&c.add(f.clone().multiplyScalar(o/2));let p=z(e)>0?[...e]:[...e].reverse(),m=t.map(e=>z(e)<0?[...e]:[...e].reverse()),h=p.map(e=>new u(e[0],e[1])),g=m.map(e=>e.map(e=>new u(e[0],e[1]))),_=i.triangulateShape(h,g),v=[...p,...m.flat()],y=new P;y.crease=30;let b=v.map(e=>c.clone().add(l.clone().multiplyScalar(e[0])).add(d.clone().multiplyScalar(e[1]))),x=b.length;b.forEach(e=>y.addV(e.x,e.y,e.z,1)),b.forEach(e=>{let t=e.clone().sub(f.clone().multiplyScalar(o));y.addV(t.x,t.y,t.z,1)});for(let[e,t,n]of _)(v[t][0]-v[e][0])*(v[n][1]-v[e][1])-(v[t][1]-v[e][1])*(v[n][0]-v[e][0])<0&&([e,n]=[n,e]),y.face(e,t,n),y.face(x+n,x+t,x+e);let S=0;for(let e of[p,...m]){let t=e.length;for(let e=0;e<t;e++){let n=S+e,r=S+(e+1)%t;y.face(r,n,x+n,x+r)}S+=t}return Math.max(...v.map(e=>Math.abs(e[0])))-Math.min(...v.map(e=>Math.abs(e[0])))>1.5&&y.e.fill(0),y}function gt(e,t,n=.005,r=160,i=8){if(i=H(i),V){let a=_t(e,t,n,r,i);return B.set(a,{tur:`weld`,r:n,seg:i,perM:r,yap:a=>_t(e,t,n,a.perM??r,i)}),a}return _t(e,t,n,r,i)}function _t(e,t,n,r,i){let a=L(t).sub(L(e)),o=a.length(),s=Math.max(4,Math.floor(o*r)),c=R(e,a.toArray()),l=new P;l.crease=70;let u=[],d=new f;for(let e=0;e<=s;e++){let t=e/s,r=n*(.85+.15*Math.abs(Math.sin(t*s*.5*Math.PI)));u.push(Array.from({length:i},(e,n)=>(d.set(r*Math.cos(N*n/i),r*Math.sin(N*n/i),o*t).applyMatrix4(c),l.addV(d.x,d.y,d.z,.5))))}for(let e=0;e<s;e++)for(let t=0;t<i;t++){let n=(t+1)%i;l.face(u[e][t],u[e][n],u[e+1][n],u[e+1][t])}return l.face(...[...u[0]].reverse()),l.face(...u[s]),at(l),l}var vt=e=>e.slice(1).reduce((t,n,r)=>t+L(n).distanceTo(L(e[r])),0);function yt(e,t){for(let n=0;n<e.length-1;n++){let r=L(e[n]),i=L(e[n+1]),a=r.distanceTo(i);if(t<=a||n===e.length-2){let e=a>1e-9?i.clone().sub(r).normalize():new f(1,0,0);return[r.add(e.clone().multiplyScalar(Math.min(t,a))),e]}t-=a}let n=L(e[e.length-2]),r=L(e[e.length-1]);return[r,r.clone().sub(n).normalize()]}function bt(e=1){let t=e>>>0,n=()=>{t|=0,t=t+0x6d2b79f5|0;let e=Math.imul(t^t>>>15,1|t);return e=e+Math.imul(e^e>>>7,61|e)^e,((e^e>>>14)>>>0)/4294967296};return{next:n,uniform:(e,t)=>e+(t-e)*n(),int:(e,t)=>e+Math.floor((t-e+1)*n()),choice:e=>e[Math.floor(n()*e.length)]}}var xt=class{name;cut;buckets=new Map;inst=new Map;labels=[];offset=null;constructor(e=`acc`,t=!1){this.name=e,this.cut=t}bucket(e){let t=this.buckets.get(e);return t||(t=Fe(),this.buckets.set(e,t)),t}put(e,t,n){Ie(this.putAdim(e,t,n))}*putAdim(e,t,n){let r=this.offset?n?this.offset.clone().multiply(n):this.offset:n;if(V){let n=V(e,r,t);if(!n)return;e=n}yield*Re(e,r,this.bucket(t))}add(e,t,n,r,i=35){this.put(Me(e,t,i),n,r)}box(e,t,n,r,i,a,o,s=0,c){let[l,u]=[Math.min(e,t),Math.max(e,t)],[d,f]=[Math.min(n,r),Math.max(n,r)],[p,m]=[Math.min(i,a),Math.max(i,a)],h=Be((l+u)/2,(d+f)/2,(p+m)/2);this.put(Qe(u-l,f-d,m-p,s),o,c?c.clone().multiply(h):h)}cyl(e,t,n,r,i=12,a,o=!0){let s=L(t).sub(L(e)),c=s.length();if(c<1e-9)return;let l=a??n,u=o?[[0,0],[n,0],[l,c],[0,c]]:[[n,0],[l,c]];this.put(rt(u,i,!1,0,40),r,R(e,s.toArray()))}sweep(e,t,n,r={}){this.put(U(e,{prof:t,closed:r.closedPath,up:r.up,caps:r.caps??!0}),n)}plate(e,t,n,r,i,a,o,s=!0){this.put(ht(t,n,r,i,a,o,s),e)}cylB(e,t,n,r,i=24,a=.003,o=2,s){let c=L(t).sub(L(e)),l=c.length();if(l<1e-9)return;let u=s===void 0?st(n,l,a,o):ot([[0,0],[n,0],[s,l],[0,l]],Math.min(a,n*.4,s*.4),o);this.put(rt(u,i),r,R(e,c.toArray()))}solid(e,t,n,r,i=32,a){this.put(rt(n,i),r,R(e,t,a))}bxx(e,t,n,r,i,a,o,s=.004){this.put(Qe(t-e,r-n,a-i,s),o,Be((e+t)/2,(n+r)/2,(i+a)/2))}bxm(e,t,n,r,i,a=.004){this.put(Qe(t,n,r,a),i,e)}tube(e,t,n,r=16,i,a=8,o=!0){let s=e.length>2?qe(e,i??t*3,a):e;return this.put(U(s,{r:t,seg:r,caps:o}),n),s}weld(e,t,n,r=.005,i=160,a=8){this.put(gt(e,t,r,i,a),n)}loom(e,t,n,r=[`kablo_siyah`],i,a=.25,o=1,s=0,c=`siyah_plastik`){let l=bt(o),u=e.length>2?qe(e,n*6,8):e,d=vt(u),p=Math.max(2,Math.floor(d/.04)),m=Array.from({length:p+1},(e,t)=>yt(u,d*t/p)),h=i??n*1.15;for(let e=0;e<t;e++){let i=N*e/t+l.uniform(-.3,.3),a=t>1?h:0,o=m.map(([t,n],r)=>{let o=(Math.abs(n.z)<.9?new f(0,0,1):new f(1,0,0)).clone().cross(n).normalize(),c=n.clone().cross(o),l=i+r*.06+.15*Math.sin(r*.37+e),u=Math.sin(Math.PI*r/p)*s,d=t.clone().add(o.multiplyScalar(Math.cos(l)*a)).add(c.multiplyScalar(Math.sin(l)*a));return d.z-=u,d.toArray()});this.put(U(o,{r:n,seg:8}),r[e%r.length])}let g=Math.floor(d/a);for(let e=1;e<=g;e++){let[t,r]=yt(u,d*e/(g+1));this.put(lt(h+n+.0015,.0018,16,4),c,R(t.toArray(),r.toArray()))}}template(e,t){if(this.inst.has(e))return;let n=new St;t(n),this.inst.set(e,{tpl:n.parts,mats:[]})}instance(e,t){let n=this.inst.get(e);if(!n)throw Error(`unknown template `+e);n.mats.push(this.offset?this.offset.clone().multiply(t):t.clone())}object(e){this.labels.push(e)}build(e){return Ie(this.buildAdim(e))}*buildAdim(e){let t=new s;t.name=this.name;let r=0;for(let[n,i]of this.buckets){if(!i.pos.length)continue;let a=new D;yield*Le(i,a,this.cut),yield,a.computeBoundingSphere(),a.computeBoundingBox();let o=new _(a,e(n,{cut:this.cut}));o.name=`${this.name}:${n}`,o.castShadow=!0,o.receiveShadow=!0,o.userData.mat=n,t.add(o),r+=i.pos.length/9,yield}for(let[i,a]of this.inst)if(a.mats.length)for(let[o,s]of a.tpl){let c=Fe();yield*Re(s,void 0,c);let l=new D;yield*Le(c,l,this.cut);let u=new n(l,e(o,{cut:this.cut}),a.mats.length);a.mats.forEach((e,t)=>u.setMatrixAt(t,e)),u.instanceMatrix.needsUpdate=!0,u.computeBoundingSphere(),u.name=`${this.name}:inst:${i}:${o}`,u.castShadow=!0,u.receiveShadow=!0,u.userData.mat=o,t.add(u),r+=c.pos.length/9*a.mats.length,yield}for(let e of this.labels)t.add(e);return t.userData.tris=r,this.buckets.clear(),t}},St=class{parts=new Map;put(e,t,n){let r=this.parts.get(t);r||(r=new P,r.crease=e.crease,this.parts.set(t,r));let i=new P;i.v=[...e.v],i.e=[...e.e],i.f=e.f.map(e=>[...e]),i.crease=e.crease,n&&i.transform(n),r.crease=Math.max(r.crease,e.crease),r.merge(i)}},Ct=new WeakSet;function wt(){Ct.add(this)}function Tt(){this.array=null}var Et=e=>[...Object.values(e.attributes),e.index].filter(e=>!!e?.isBufferAttribute);function Dt(e){e.traverse(e=>{let t=e.geometry;if(t?.isBufferGeometry)for(let e of Et(t))e.onUpload(wt)})}function*Ot(e,t=[],n=new Set){if(Ce===`ayir`||Ce===`kaynak`)return;let r=new Set(t),i=new Set,a=e=>{if(r.has(e))return;let t=e.geometry;t?.isBufferGeometry&&!n.has(t)&&i.add(t);for(let t of e.children)a(t)};a(e);let o=0;for(let e of i){++o&63||(yield),e.boundingBox||e.computeBoundingBox(),e.boundingSphere||e.computeBoundingSphere();for(let t of Et(e))Ct.has(t)?Tt.call(t):t.onUpload(Tt)}}var kt=[-36,-24,-4.333,14.333,33],W={x0:-44,x1:-25.2,z0:2.75,y:6.45},At={value:Array.from({length:7},()=>new f)},G=Math.fround,jt=kt.map(G),Mt=G(W.x0),Nt=G(W.x1),Pt=G(W.z0),Ft=G(W.y);function It(e,t,n){if(e>Mt&&e<Nt&&n>Pt&&Math.abs(t)<Ft)return 6;let r=0;for(let t of jt)e>t&&r++;return r}var K=e=>e.toFixed(4),Lt=`
uniform vec3 uBlk[7];
vec3 blokOff(vec3 p) {
  if (p.x > ${K(W.x0)} && p.x < ${K(W.x1)} && p.z > ${K(W.z0)} && abs(p.y) < ${K(W.y)}) return uBlk[6];
  int k = ${kt.map(e=>`int(p.x > ${K(e)})`).join(` + `)};
  return uBlk[k];
}
// object-space offset (meshes are in ship coords; an instance moves whole, with its origin's part)
vec3 blokLocal(vec3 t) {
#ifdef USE_INSTANCING
  return inverse(mat3(instanceMatrix)) * blokOff(instanceMatrix[3].xyz);
#else
  return blokOff(t);
#endif
}
`,Rt=`transformed += blokLocal(transformed);`,q={x0:-23.3,x1:33.6,y:6.4,z:4.6505,ilk:-23,L:56/12},zt=Array.from({length:11},(e,t)=>+(q.ilk+(t+1)*q.L).toFixed(4)),Bt=[5.19,7.79,10.39],Vt={x0:-39.4,x1:-33.9,y:1.9,z:13.006},Ht={x0:-31,x1:-27.6,y:1.5,z:16.006};[q.x0,q.x1,q.y,q.z,...zt,...Bt,...Object.values(Vt),...Object.values(Ht)];var J={kx0:G(q.x0),kx1:G(q.x1),ky:G(q.y),kz:G(q.z),KX:zt.map(G),KZ:Bt.map(G)},Ut=(e,t,n,r)=>n>G(r.z)&&e>G(r.x0)&&e<G(r.x1)&&Math.abs(t)<G(r.y);function Wt(e,t,n){if(n>J.kz&&e>J.kx0&&e<J.kx1&&Math.abs(t)<J.ky){let t=0;for(let n of J.KX)e>n&&t++;return 77+t}if(e>Mt&&e<Nt&&n>Pt&&Math.abs(t)<Ft){if(Ut(e,t,n,Vt))return 93;if(Ut(e,t,n,Ht))return 94;let r=0;for(let e of J.KZ)n>e&&r++;return 89+r}return-1}var Gt=e=>`p.z > ${K(e.z)} && p.x > ${K(e.x0)} && p.x < ${K(e.x1)} && abs(p.y) < ${K(e.y)}`,Kt=`
uniform float uParcaK;
uniform vec3 uKonum[18];
#define PARCA_K
int konumId(vec3 p) {
  if (${Gt({x0:q.x0,x1:q.x1,y:q.y,z:q.z})}) return 77 + ${zt.map(e=>`int(p.x > ${K(e)})`).join(` + `)};
  if (p.x > ${K(W.x0)} && p.x < ${K(W.x1)} && p.z > ${K(W.z0)} && abs(p.y) < ${K(W.y)}) {
    if (${Gt(Vt)}) return 93;
    if (${Gt(Ht)}) return 94;
    return 89 + ${Bt.map(e=>`int(p.z > ${K(e)})`).join(` + `)};
  }
  return -1;
}
`,qt=he?(e=>e.replace(`vec3 blokOff(vec3 p) {`,Kt+`vec3 blokOff0(vec3 p) {`).replace(`// object-space offset`,`vec3 blokOff(vec3 p) { int i = konumId(p); vec3 o = blokOff0(p); return i < 0 || uParcaK <= 0.0 ? o : o + uKonum[i - 77]; }
// object-space offset`))(Lt):Lt,Jt={uParcaK:{value:0},uKonum:{value:new Float32Array(54)}};function Yt(e){if(e.userData.blok)return e;e.userData.blok=!0;let t=e.onBeforeCompile,n=e.customProgramCacheKey();return e.onBeforeCompile=(n,r)=>{t.call(e,n,r),n.uniforms.uBlk=At,he&&Object.assign(n.uniforms,Jt),n.vertexShader=n.vertexShader.replace(`#include <common>`,`#include <common>
`+qt).replace(`#include <begin_vertex>`,`#include <begin_vertex>
transformed += blokLocal(transformed);`)},e.customProgramCacheKey=()=>n+`|blok`,e.needsUpdate=!0,e}var Xt=Yt(new m({depthPacking:C})),Zt=.001;function*Qt(e,t,n=me,r=he){if(t||e.groups.length>1)return 0;let i=e.getAttribute(`position`);if(!i)return 0;let a=i.count,o=n&&r,s=o?(e,t,n)=>It(e,t,n)*128+Wt(e,t,n)+1:It,c=new Int32Array(a);for(let e=0;e<a;e++)c[e]=s(i.getX(e),i.getY(e),i.getZ(e));let l=e.index?e.index.array:null,u=(l?l.length:a)/3,d=(e,t)=>l?l[e*3+t]:e*3+t,f=[];for(let e=0;e<u;e++){let t=c[d(e,0)];(t!==c[d(e,1)]||t!==c[d(e,2)])&&f.push(e)}if(!f.length)return 0;yield;let p=Object.keys(e.attributes),m=p.map(t=>e.getAttribute(t)),h=m.map(e=>e.itemSize),g=h.reduce((e,t)=>e+t,0),_=e=>{let t=[];return m.forEach((n,r)=>{for(let i=0;i<h[r];i++)t.push(n.getComponent(e,i))}),t},v=(e,t,n)=>e.map((e,r)=>e+(t[r]-e)*n),y=0;for(let e=0;e<p.length&&p[e]!==`position`;e++)y+=h[e];let b=[...jt.map(e=>[0,e]),[0,Mt],[0,Nt],[2,Pt],[1,Ft],[1,-Ft],...o?$t:[]],x=(e,t,n)=>{let r=e.map(e=>e[y+t]-n);if(r.every(e=>e>=0)||r.every(e=>e<=0))return[e];let i=[],a=[];for(let t=0;t<e.length;t++){let n=e[t],o=e[(t+1)%e.length],s=r[t],c=r[(t+1)%e.length];if(s>=0&&i.push(n),s<=0&&a.push(n),s>0&&c<0||s<0&&c>0){let e=v(n,o,s/(s-c));i.push(e),a.push(e.slice())}}return[i,a].filter(e=>e.length>=3)},S=e=>{let t=s(e[0][y],e[0][y+1],e[0][y+2]);return e.every(e=>s(e[y],e[y+1],e[y+2])===t)},C=new I,w=a,T=[];for(let e=0;e<f.length;e++){(e&1023)==1023&&(yield);let t=f[e],r=[[_(d(t,0)),_(d(t,1)),_(d(t,2))]];for(let[e,t]of b)r=r.flatMap(r=>n&&S(r)?[r]:x(r,e,t));for(let e of r){let t=[0,1,2].map(t=>e.reduce((e,n)=>e+n[y+t],0)/e.length),r=s(t[0],t[1],t[2]),i=e.map(e=>{let i=n?e.slice():e;if(n)for(let e=0;e<3;e++)i[y+e]=Math.fround(i[y+e]);if(s(i[y],i[y+1],i[y+2])!==r)for(let[e,n]of b)Math.abs(i[y+e]-n)<1e-4&&Math.abs(t[e]-n)>1e-6&&(i[y+e]=n+Math.sign(t[e]-n)*Zt);for(let e of i)C.push1(e);return w++});for(let e=1;e+1<i.length;e++)T.push(i[0],i[e],i[e+1])}}let E=w;m.forEach((t,n)=>{let r=new t.array.constructor(E*h[n]);r.set(t.array.subarray(0,a*h[n]));let i=0;for(let e=0;e<n;e++)i+=h[e];for(let e=0;e<E-a;e++)for(let t=0;t<h[n];t++)r[(a+e)*h[n]+t]=C.a[e*g+i+t];e.setAttribute(p[n],new A(r,h[n],t.normalized))});let D=new Set(f),O=new Uint32Array((u-f.length)*3+T.length),k=0;for(let e=0;e<u;e++)D.has(e)||(O[k++]=d(e,0),O[k++]=d(e,1),O[k++]=d(e,2));return O.set(T,k),e.setIndex(new A(O,1)),e.computeBoundingSphere(),e.computeBoundingBox(),f.length}var $t=[[2,J.kz],[0,J.kx0],[0,J.kx1],[1,J.ky],[1,-J.ky],...J.KX.map(e=>[0,e]),...J.KZ.map(e=>[2,e]),...[Vt,Ht].flatMap(e=>[[2,G(e.z)],[0,G(e.x0)],[0,G(e.x1)],[1,G(e.y)],[1,-G(e.y)]])];function*en(e){let t=0,n=new Set,r=[];e.traverse(e=>{e.isMesh&&r.push(e)});for(let e of r)if(!n.has(e.geometry)){if(n.add(e.geometry),e.geometry.groups.length>1&&console.warn(`blocks: grouped geometry not split`,e.name),e.isInstancedMesh){e.geometry.computeBoundingBox();let t=e.geometry.boundingBox.getSize(new f);Math.max(t.x,t.y,t.z)>2&&console.warn(`blocks: long instance`,e.name,t.toArray().map(e=>e.toFixed(1)).join(` `))}t+=yield*Qt(e.geometry,!!e.isInstancedMesh),yield}return t}var tn=_e(),Y={uTime:{value:0},uCutX:{value:-24},uCutLo:{value:new f(-36,-10.1,-4.75)},uCutHi:{value:new f(-24,.1,2.55)},uSeaZ:{value:-1.2},tNoise3:{value:tn},uBlk:At,...he?Jt:{}},nn=new b(.3,.3,.285),rn=`/kod-gercek/tex/`,an=e=>new pe().setOptions({imageOrientation:`flipY`,premultiplyAlpha:`none`,colorSpaceConversion:e}),on=an(`default`),sn=an(`none`),cn=new Map,ln=new Map,un=[],dn=[];function fn(e,t=!1){let n=cn.get(e);if(n)return n;let r;dn.push(new Promise(e=>r=e));let i=n=new a;i.flipY=!1;let o=!1,s=()=>{o||(o=!0,(t?on:sn).load(rn+e+`.jpg`,e=>{o=!1,c(e)},void 0,()=>{o=!1,r(null)}))};i.onUpdate=()=>pn(i,s);let c=t=>{if(i.image=t,i.needsUpdate=!0,ln.has(e))return;let n=document.createElement(`canvas`);n.width=n.height=32;let a=n.getContext(`2d`);a.drawImage(t,0,0,32,32);let o=a.getImageData(0,0,32,32).data,s=0,c=e=>(e/=255,e<=.04045?e/12.92:((e+.055)/1.055)**2.4);for(let e=0;e<o.length;e+=4)s+=.2126*c(o[e])+.7152*c(o[e+1])+.0722*c(o[e+2]);ln.set(e,s/1024);for(let[t,n]of un)t===e&&(n.value=s/1024);r(null)};return s(),n.wrapS=n.wrapT=E,n.colorSpace=t?le:``,n.anisotropy=8,cn.set(e,n),n}function pn(e,t,n){let r=e.image,i=n??r?.close?.bind(r);if(!r||!i)return;let{width:a,height:o}=r;e.image={width:a,height:o,get complete(){return t(),!1}},i()}var mn={green:`green_metal_rust`,plate:`blue_metal_plate`,white:`rusty_metal_02`,chequer:`metal_plate`,rust:`rust_coarse_01`},hn=e=>(e/=255,e<=.04045?e/12.92:((e+.055)/1.055)**2.4),gn=(e,t,n)=>[hn(e),hn(t),hn(n)],_n=new Map;function vn(e){for(let[t,n]of Object.entries(e))_n.set(t,n)}var yn=`
${qt}
attribute float edge;
varying float vEdge;
varying vec3 vSP;
varying vec3 vSN;
`,bn=`
  vEdge = edge;
  {
    vec4 wp4 = vec4(transformed, 1.0);
    vec3 wn = objectNormal;
    #ifdef USE_INSTANCING
      wp4 = instanceMatrix * wp4;
      wn = mat3(instanceMatrix) * wn;
    #endif
    wp4 = modelMatrix * wp4;
    wn = normalize(mat3(modelMatrix) * wn);
    vSP = vec3(wp4.x, -wp4.z, wp4.y);
    vSN = vec3(wn.x, -wn.z, wn.y);
  }
  ${Rt}
`,xn=`
varying float vEdge;
varying vec3 vSP;
varying vec3 vSN;
uniform float uTime;
uniform float uCutX;
uniform vec3 uCutLo;
uniform vec3 uCutHi;
uniform float uSeaZ;
uniform float uTexMean;
uniform sampler2D tDiff;
uniform sampler2D tArm;
uniform sampler2D tNor;
uniform sampler2D tRust;
uniform sampler2D tAux;
uniform vec3 cWear;
uniform vec3 cGrime;
uniform vec4 uP0; // rough, rvar, metal, scale
uniform vec4 uP1; // wear, grime, rust, streaks
uniform vec4 uP2; // oil, dust, peel, dish
uniform vec4 uP3; // tsize, tamount, trust, tnorm
uniform vec4 uP4; // cast, lowFrom, lowTo, walk(1 deck)
uniform vec4 uF;  // hasTex, lowOn, 0, 0
${ye}
${be}
vec3 bumpH(vec3 n, vec3 viewPos, float h) {
  vec3 dpx = dFdx(viewPos), dpy = dFdy(viewPos);
  float dhx = dFdx(h), dhy = dFdy(h);
  vec3 r1 = cross(dpy, n), r2 = cross(n, dpx);
  float det = dot(dpx, r1);
  vec3 g = sign(det) * (dhx * r1 + dhy * r2);
  return normalize(abs(det) * n - g);
}
`,Sn=`
  vec3 P = vSP;
  vec3 N = normalize(vSN);
  vec3 tw = triW(N);
  float sc = uP0.w;
  vec3 wcol = diffuseColor.rgb;
  float wrough = uP0.x;
  float wmet = uP0.z;
  float wh = 0.0;
  vec3 wnS = N;
  float nLow = fbm3(P * 0.35 * sc);
  float nMid = fbm3(P * 2.2 * sc);
  float tmix = smoothstep(0.38, 0.62, fbm2(P * 0.09));
  float curv = clamp((length(fwidth(N)) - 0.12) * 2.5, 0.0, 1.0);
  float edgeM = clamp(max(vEdge, curv * 0.6), 0.0, 1.0);
  vec3 td = vec3(0.5);
  float trustM = 0.0;
  if (uF.x > 0.5) {
    td = triTex2(tDiff, P, tw, uP3.x, tmix).rgb;
    vec3 ta = triTex2(tArm, P, tw, uP3.x, tmix).rgb;
    float tl = lum3(td) / max(uTexMean, 0.02);
    wcol *= mix(1.0 - uP3.y, 1.0 + 1.5 * uP3.y, clamp(tl / 2.5, 0.0, 1.0));
    wcol *= mix(1.0, 0.55, (1.0 - ta.r) * 0.6);
    wrough = mix(wrough, ta.g * uP0.x * 1.9, 0.45);
    trustM = smoothstep(-0.012, 0.035, td.r - td.g);
    wnS = triNormal(tNor, P, N, tw, uP3.x, uP3.w);
  }
`,Cn=`
  wcol *= mix(0.90, 1.07, smoothstep(0.3, 0.7, nLow));
  wrough += mix(-uP0.y, uP0.y, smoothstep(0.25, 0.75, nMid));
  // cavity / low grime (stand-in for Blender's AO grime; GTAO darkens the occlusion itself)
  float lowG = uF.y > 0.5 ? smoothstep(uP4.z, uP4.y, P.z) : 0.0;
  float grimeM = clamp((smoothstep(0.5, 0.78, nMid) * 0.55 + lowG * 0.6) * uP1.y * 1.2, 0.0, 1.0);
  wcol = mix(wcol, cGrime, grimeM * 0.75);
  wrough += grimeM * 0.2;
  if (uP1.w > 0.0) {
    float st = smoothstep(0.58, 0.75, fbm3(P * vec3(13.5, 13.5, 0.5))) * uP1.w * (1.0 - abs(N.z));
    wcol = mix(wcol, vec3(0.10, 0.055, 0.03) * mix(0.6, 1.2, nLow), st);
  }
  if (uP1.x > 0.0) {
    float chip = smoothstep(0.62, 0.9, edgeM * (0.55 + 0.9 * fbm4(P * 14.0 * sc))) * min(1.0, uP1.x * 1.2);
    wcol = mix(wcol, cWear, chip);
    wrough = mix(wrough, 0.5, chip * 0.6);
  }
  if (uP1.z > 0.0) {
    float nR = fbm4(P * 3.0 * sc);
    float rs = smoothstep(0.70 - 0.08 * uP1.z, 0.76 - 0.08 * uP1.z, nR) * min(1.0, uP1.z * 6.0);
    rs = max(rs, trustM * clamp((grimeM + edgeM) * 1.5 + 0.03, 0.0, 1.0) * uP3.z * 0.7);
    vec3 rc = triTex(tRust, P, tw, 0.9).rgb * vec3(0.42, 0.36, 0.30);
    wcol = mix(wcol, rc, clamp(rs, 0.0, 1.0));
    wrough += rs * 0.25;
  }
  if (uP2.x > 0.0) {
    float oilM = smoothstep(0.62, 0.74, fbm3(P * vec3(3.2, 3.2, 0.4))) * uP2.x;
    oilM = max(oilM, (1.0 - abs(N.z)) * smoothstep(0.64, 0.8, fbm3(P * vec3(10.0, 10.0, 0.5))) * uP2.x * 0.6);
    wcol = mix(wcol, wcol * vec3(0.38, 0.33, 0.26), oilM);
    wrough = mix(wrough, 0.1, oilM);
  }
  if (uP2.y > 0.0) {
    float dustM = smoothstep(0.55, 0.95, N.z) * smoothstep(0.4, 0.7, fbm3(P * 1.5)) * uP2.y;
    wcol = mix(wcol, vec3(0.19, 0.175, 0.15), dustM * 0.55);
    wrough = mix(wrough, 0.85, dustM);
  }
  if (uP4.w > 0.5) {
    float ay = abs(P.y);
    float band = smoothstep(5.75, 5.95, ay) * (1.0 - smoothstep(6.35, 6.6, ay));
    float wk = band * mix(0.2, 0.85, smoothstep(0.35, 0.6, fbm3(P * vec3(1.2, 7.5, 3.0)))) * step(0.6, N.z);
    wcol = mix(wcol, vec3(0.055, 0.045, 0.04), wk);
    wrough -= wk * 0.2;
  }
  if (uP2.w > 0.0) wh += (abs(sin(P.x * 5.236)) + abs(sin(P.y * 5.236))) * uP2.w * (1.0 - abs(N.z)) * 0.004;
  wh += (fbm2(P * 70.0 * sc * (uP4.x > 0.5 ? 0.6 : 1.0)) - 0.5) * uP2.z * (uP4.x > 0.5 ? 0.0012 : 0.0005);
`,wn=`
  wcol *= mix(0.9, 1.0, smoothstep(0.3, 0.7, fbm2(P * 1.5)));
  wrough += mix(-uP0.y, uP0.y, smoothstep(0.3, 0.7, fbm2(P * 40.0 * sc)));
  float cav = smoothstep(0.55, 0.8, fbm3(P * 6.0 * sc)) * uP1.y;
  wcol = mix(wcol, wcol * vec3(0.24, 0.21, 0.17), cav * 0.6);
  wrough = mix(wrough, 0.6, cav);
  if (uP2.x > 0.0) { float om = smoothstep(0.6, 0.7, fbm3(P * vec3(24.0, 24.0, 3.0))) * uP2.x; wcol = mix(wcol, wcol * vec3(0.24, 0.2, 0.14), om); wrough = mix(wrough, 0.12, om); }
  wh += (vnoise(P * 600.0) - 0.5) * 0.0002;
#ifdef KIND_HEAT
  wcol = mix(vec3(0.06, 0.055, 0.05), vec3(0.19, 0.12, 0.06), smoothstep(0.3, 0.7, fbm3(P * 4.0)));
#endif
`,Tn=`
  float spg = vnoise(P * 22.0);
  wcol = mix(vec3(0.216, 0.227, 0.235), vec3(0.392, 0.402, 0.407), spg);
  wrough = mix(uP0.x - 0.12, uP0.x + 0.1, spg);
  float dm = smoothstep(0.1, 0.5, (fbm3(P * 6.0) + 0.3) * 0.5 + edgeM * 0.2) * uP1.y;
  wcol = mix(wcol, wcol * vec3(0.107, 0.093, 0.068) * 3.0, dm);
  wrough = mix(wrough, 0.75, dm); wmet = mix(1.0, 0.3, dm);
  float twr = smoothstep(0.9, 0.99, N.z) * smoothstep(0.3, 0.7, fbm2(P * 2.0)) * uP1.x;
  wcol = mix(wcol, vec3(0.43), twr); wrough = mix(wrough, 0.24, twr);
  wh += (vnoise(P * 300.0) - 0.5) * 0.0003;
`,En=`
  vec3 cd = triTex2(tDiff, P, tw, 0.9, tmix).rgb;
  vec3 ca = triTex2(tArm, P, tw, 0.9, tmix).rgb;
  float cl = cd.r + cd.g + cd.b;
  vec3 grey = vec3(mr(cl, 0.02, 0.3, 0.06, 0.32));
  wcol = mix(grey, cd, 0.22) * vec3(0.402, 0.423, 0.445) * 0.62;
  wrough = mr(ca.g, 0.0, 1.0, 0.22, 0.6);
  wcol *= mix(1.0, 0.04, (1.0 - ca.r) * 0.8);
  float lane = max(mr(abs(P.y + 5.15), 0.45, 0.15, 0.0, 1.0), mr(abs(P.y - 3.3), 0.4, 0.12, 0.0, 1.0));
  float twc = smoothstep(0.45, 0.75, ca.r) * (0.35 + 0.65 * lane) * smoothstep(0.3, 0.6, fbm3(P * 2.0));
  wcol = mix(wcol, vec3(0.43), twc * 0.45);
  wrough = mix(wrough, 0.22, twc * 0.6);
  float grit = smoothstep(0.55, 0.8, fbm3(P * 3.0));
  wcol = mix(wcol, wcol * vec3(0.18, 0.15, 0.11) * 2.5, grit * 0.5);
  wrough = mix(wrough, 0.85, grit * 0.6);
  wmet = 0.6;
  wnS = triNormal(tNor, P, N, tw, 0.9, 1.0);
`,Dn=`
  float n1 = fbm4(P * vec3(2.2, 6.6, 2.2));
  float n2 = fbm3(P * 30.0);
  float worn = smoothstep(0.80 - 0.1 * uP1.x, 0.85 - 0.1 * uP1.x, n1 + n2 * 0.18);
  float lane2 = max(mr(abs(P.y + 5.15), 0.3, 0.1, 0.0, 1.0), mr(abs(P.y - 3.3), 0.26, 0.08, 0.0, 1.0)) * mr(n2 + n1 * 0.6, 0.45, 0.75, 0.0, 1.0);
  worn = max(worn, lane2 * 0.62);
  if (worn > 0.5) discard;
  wcol = mix(wcol, wcol * 0.6, smoothstep(0.3, 0.75, fbm3(P * 4.0)));
  wcol = mix(wcol, wcol * 0.45, mr(n2, 0.5, 0.8, 0.0, 1.0) * 0.5);
  wcol = mix(wcol, wcol * 0.35, smoothstep(0.3, 0.5, worn) * 0.8);
  wrough = mr(n1, 0.3, 0.7, 0.32, 0.62);
  wh += (n2 - 0.5) * 0.0008;
`,On=`
  wrough = mr(fbm3(P * 6.0), 0.4, 0.75, 0.03, 0.14);
`,kn=`
  {
    float W = uSeaZ;
    float Zw = P.z - W;
    float zl = P.z + mix(-0.012, 0.012, vnoise(P * 0.6));
    float afm = step(zl, 0.95);
    vec3 top = vec3(0.02, 0.034, 0.062), af = vec3(0.105, 0.032, 0.022);
    vec3 col = mix(top, af, afm) * mix(0.94, 1.05, smoothstep(0.3, 0.7, fbm3(P * 0.25)));
    // boot-top: a black band over the antifouling, painted with a crisp edge (the line the ship loads down to)
    float boot = step(0.95, zl) * step(zl, 1.32);
    col = mix(col, vec3(0.014, 0.014, 0.016), boot);
    col = mix(col, vec3(0.05, 0.065, 0.085), mr(P.z, 1.0, 2.6, 0.0, 0.18) * (1.0 - afm));
    float n2 = fbm3(P * vec3(1.8, 1.8, 12.0));
    float wlm = mrs(Zw, -0.25, 0.05, 0.0, 1.0) * mrs(Zw, 0.05, 0.45, 1.0, 0.0) * mr(n2, 0.3, 0.7, 0.3, 1.0);
    col = mix(col, vec3(0.02, 0.022, 0.014), wlm * 0.85);
    float salt = mrs(Zw, 0.4, 1.4, 1.0, 0.0) * mr(n2, 0.55, 0.8, 0.0, 0.35);
    col = mix(col, vec3(0.30, 0.30, 0.28), salt);
    float dry = mrs(Zw, 0.3, 0.6, 0.0, 1.0) * mrs(P.z, 0.15, -0.05, 0.0, 1.0);
    col = mix(col, vec3(0.16, 0.085, 0.065), dry * 0.25);
    float tide = mrs(abs(P.z + 0.05), 0.04, 0.16, 1.0, 0.0) * mr(n2, 0.3, 0.7, 0.35, 0.9);
    col = mix(col, vec3(0.035, 0.038, 0.022), tide * 0.55);
    wlm = max(wlm, tide * 0.6);
    vec3 pid = vec3(floor((P.x + 1004.0) / 9.6), floor((P.z + 103.4) / 2.0), step(0.0, P.y));
    float pw = n_hash(pid);
    col = mix(col, col * mix(0.94, 1.06, pw), 1.0 - afm);
    float rx = abs(mod(P.x + 1000.0, 4.0) - 2.0);
    float leak = triTex(tAux, P * vec3(1.0, 1.0, 0.5), tw, 1.3).r;
    float leakA = mrs(leak, 0.985, 0.82, 0.0, 1.0);
    float n3 = fbm3(P * vec3(6.0, 6.0, 0.5)) * fbm3(P * vec3(27.0, 27.0, 1.8));
    float run = mrs(rx, 0.015, 0.14, 1.0, 0.0) * max(leakA, mr(n3, 0.2, 0.42, 0.0, 1.0) * 0.4);
    run *= mrs(P.z, 2.5, 0.2 + 0.6 * W, 1.0, 0.0) * step(P.x, 33.0) * step(-22.0, P.x);
    float fx = abs(mod(P.x + 42.0 + 1.7 + 68.0, 3.4) - 1.7);
    float frun = mrs(fx, 0.15, 0.45, 1.0, 0.0) * leakA * mrs(P.z, 2.7, 1.2, 1.0, 0.0) * step(P.z, 2.75) * step(P.x, -24.5);
    float haw = mrs(abs(P.x - 40.45), 0.15, 0.6, 1.0, 0.0) * mrs(P.z, 3.0, 0.4, 1.0, 0.0) * max(leakA, 0.25);
    float rustH = max(max(run * 0.22, frun * 0.18), haw * 0.3);   // accents only: the hull reads navy, as in Blender
    vec3 rtex = triTex(tRust, P, tw, 1.5).rgb;
    rustH = max(rustH, wlm * smoothstep(0.12, 0.3, lum3(rtex)) * 0.25);
    col = mix(col, rtex * vec3(0.30, 0.25, 0.23), rustH);
    float n4 = fbm3(P * vec3(0.5, 0.5, 10.0));
    float belt = mrs(Zw, 0.3, 0.7, 0.0, 1.0) * mrs(P.z, 2.0, 2.3, 1.0, 0.0);
    float bow = mrs(P.x, 37.0, 43.0, 0.0, 0.6) * mrs(Zw, -0.2, 3.0 - W, 1.0, 0.0);
    float ch = max(belt, bow) * smoothstep(0.6, 0.72, n4);
    col = mix(col, vec3(0.085, 0.07, 0.058), ch * 0.8);
    float pf = lum3(td) / max(uTexMean, 0.02);
    pf = mr(pf, 0.0, 3.0, 0.45, 2.2);
    col *= 1.0 + (pf - 1.0) * (0.3 - afm * 0.15);
    wcol = col;
    float side = mrs(P.z, -3.3, -3.0, 0.0, 1.0) * mrs(P.z, 2.3, 2.5, 1.0, 0.0) * (1.0 - abs(N.z));
    float dsh = sin(mod(P.x + 1000.0, 0.65) * 3.14159 / 0.65) * side;
    float sz = mrs(abs(mod(P.z + 103.4, 2.0) - 1.0), 0.982, 1.0, 0.0, 1.0);
    float sx = mrs(abs(mod(P.x + 1004.0, 9.6) - 4.8), 4.782, 4.8, 0.0, 1.0);
    wh = (-dsh * 0.7 + max(sz, sx) * 1.5) * 0.004 + (vnoise(P * 50.0) - 0.5) * 0.0008;
    wrough = mix(0.58, 0.7, afm) + mix(-0.06, 0.06, smoothstep(0.3, 0.7, nLow)) + mix(-0.07, 0.07, pw);
    wrough += (wlm + rustH + ch) * 0.3;
    wrough = clamp(wrough, 0.05, 1.0);
    float runup = 1.2 * vnoise(P * 0.35) - 0.25;
    float wet = (1.0 - smoothstep(0.0, max(runup, 0.05), Zw)) * 0.85 * step(-0.6, Zw);
    wcol *= mix(vec3(1.0), vec3(0.55, 0.55, 0.57), wet);
    wrough = mix(wrough, 0.18, wet);
    float wsh = mrs(Zw, 0.3, 0.0, 0.0, 1.0) * mr(Zw, -0.08, 0.0, 0.0, 1.0) * smoothstep(0.38, 0.6, fbm3(P * 2.5 + vec3(uTime * 0.6, 0.0, 0.0)));
    wcol = mix(wcol, vec3(0.68, 0.70, 0.71) * 0.6, wsh);
  }
`;function An(e){switch(e){case`hull`:return kn;case`metal`:case`heat`:return wn;case`galv`:return Tn;case`chequer`:return En;case`walkway`:return Dn;case`glass`:return On;default:return Cn}}var jn=e=>e===`rubber`||e===`cloth`||e===`gauge`||e===`stain`?`paint`:e;function Mn(e,t){return`
#include <color_fragment>
${t?`if (all(greaterThan(vSP, uCutLo)) && all(lessThan(vSP, uCutHi)) && vSP.x > uCutX) discard;`:``}
${Sn}
${An(e)}
  diffuseColor.rgb = wcol;
${t?`if (!gl_FrontFacing) { diffuseColor.rgb = vec3(${nn.r}, ${nn.g}, ${nn.b}); wrough = 0.85; wmet = 0.0; wh = 0.0; wnS = N; }`:``}
`}var Nn=`
#include <roughnessmap_fragment>
roughnessFactor = clamp(wrough, 0.04, 1.0);
`,Pn=`
#include <metalnessmap_fragment>
metalnessFactor = clamp(wmet, 0.0, 1.0);
`,Fn=`
#include <normal_fragment_maps>
{
  vec3 dN = wnS - N;
  vec3 dV = (viewMatrix * vec4(dN.x, dN.z, -dN.y, 0.0)).xyz;
  normal = normalize(normal + dV * faceDirection);
  normal = bumpH(normal, -vViewPosition, wh);
}
`,In=new Map;function Ln(e,t={}){let n=!!t.cut,r=e+(n?`|cut`:``),i=In.get(r);if(i)return i;let a=_n.get(e);return a?i=Bn(a,n):(console.warn(`material not defined:`,e),i=new ce({color:0xff00ff})),i.name=e,In.set(r,i),i}var Rn=new de(new Uint8Array([128,128,128,255]),1,1);Rn.needsUpdate=!0;var zn=new de(new Uint8Array([128,128,255,255]),1,1);zn.needsUpdate=!0;function Bn(e,t){let n=e.kind??`paint`,r=new b(e.color[0],e.color[1],e.color[2]),i;if(n===`glass`||(e.coat??0)>0?(i=new w({color:r,roughness:e.rough??.05,metalness:0,clearcoat:e.coat??0,clearcoatRoughness:.25}),n===`glass`&&(i.transparent=!0,i.opacity=e.opacity??.35,i.ior=1.52,i.depthWrite=!1)):i=new ce({color:r,roughness:e.rough??.5,metalness:e.metal??0}),e.emissive&&(i.emissive=new b(...e.emissive),i.emissiveIntensity=e.emissiveIntensity??1,i.userData.baseEmissive=i.emissiveIntensity),e.opacity!==void 0&&n!==`glass`&&(i.transparent=!0,i.opacity=e.opacity,i.depthWrite=!1),(e.double||t)&&(i.side=2),n===`emit`||n===`label`)return t&&(i.onBeforeCompile=e=>{Object.assign(e.uniforms,{uCutX:Y.uCutX,uCutLo:Y.uCutLo,uCutHi:Y.uCutHi}),e.vertexShader=e.vertexShader.replace(`#include <common>`,`#include <common>
varying vec3 vSPe;`).replace(`#include <begin_vertex>`,`#include <begin_vertex>
          { vec4 w = vec4(transformed, 1.0);
            #ifdef USE_INSTANCING
              w = instanceMatrix * w;
            #endif
            w = modelMatrix * w; vSPe = vec3(w.x, -w.z, w.y); }`),e.fragmentShader=e.fragmentShader.replace(`#include <common>`,`#include <common>
uniform float uCutX; uniform vec3 uCutLo; uniform vec3 uCutHi; varying vec3 vSPe;`).replace(`void main() {`,`void main() {
  if (all(greaterThan(vSPe, uCutLo)) && all(lessThan(vSPe, uCutHi)) && vSPe.x > uCutX) discard;`)},i.customProgramCacheKey=()=>`emit-cut`),Yt(i);let a=jn(n),o=n===`chequer`?`chequer`:e.tex??(n===`hull`?`plate`:null),s=o?mn[o]:null,c={value:s?ln.get(s+`_diff`)??.15:.15};s&&un.push([s+`_diff`,c]);let l=e.scale??1,u={...Y,uTexMean:c,tDiff:{value:s?fn(s+`_diff`,!0):Rn},tArm:{value:s?fn(s+`_arm`):Rn},tNor:{value:s?fn(s+`_nor_gl`):zn},tRust:{value:fn(`rust_coarse_01_diff`,!0)},tAux:{value:n===`hull`?fn(`leak012a`):Rn},cWear:{value:new b(...e.wearCol??[.16,.08,.05])},cGrime:{value:new b(...e.grimeCol??[.035,.03,.025])},uP0:{value:new p(e.rough??.5,e.rvar??.08,e.metal??0,l)},uP1:{value:new p(e.wear??0,e.grime??.35,e.rust??0,e.streaks??0)},uP2:{value:new p(e.oil??0,e.dust??0,e.peel??.6,e.dish??0)},uP3:{value:new p(e.tsize??1.5,e.tamount??.5,e.trust??.4,e.tnorm??.8)},uP4:{value:new p(+!!e.cast,e.low?.[0]??0,e.low?.[1]??0,+(e.walk===`deck`))},uF:{value:new p(s&&n!==`chequer`?1:0,+!!e.low,0,0)}};(n===`rubber`||n===`cloth`)&&(u.uP1.value.x=0,u.uP1.value.z=0),i.onBeforeCompile=e=>{Object.assign(e.uniforms,u),e.vertexShader=e.vertexShader.replace(`#include <common>`,`#include <common>
`+yn).replace(`#include <begin_vertex>`,`#include <begin_vertex>
`+bn),e.fragmentShader=e.fragmentShader.replace(`#include <common>`,`#include <common>
`+(n===`heat`?`#define KIND_HEAT 1
`:``)+xn).replace(`#include <color_fragment>`,Mn(a,t)).replace(`#include <roughnessmap_fragment>`,Nn).replace(`#include <metalnessmap_fragment>`,Pn).replace(`#include <normal_fragment_maps>`,Fn)};let d=`w-${a}${n===`heat`?`h`:``}${t?`-cut`:``}`;return i.customProgramCacheKey=()=>d,i.userData.blok=!0,i}var Vn=`
  if (vCutEn > 0.5 && all(greaterThan(vSPc, uCutLo)) && all(lessThan(vSPc, uCutHi)) && vSPc.x > uCutX) discard;
`;function Hn(e){return e.onBeforeCompile=e=>{Object.assign(e.uniforms,{uCutX:Y.uCutX,uCutLo:Y.uCutLo,uCutHi:Y.uCutHi}),e.vertexShader=e.vertexShader.replace(`#include <common>`,`#include <common>
attribute float cutEn;
varying float vCutEn;
varying vec3 vSPc;`).replace(`#include <begin_vertex>`,`#include <begin_vertex>
        vCutEn = cutEn;
        { vec4 w = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            w = instanceMatrix * w;
          #endif
          w = modelMatrix * w; vSPc = vec3(w.x, -w.z, w.y); }`),e.fragmentShader=e.fragmentShader.replace(`#include <common>`,`#include <common>
uniform float uCutX; uniform vec3 uCutLo; uniform vec3 uCutHi;
varying float vCutEn;
varying vec3 vSPc;`).replace(`void main() {`,`void main() {
`+Vn)},e.customProgramCacheKey=()=>`cutpatch-`+e.type,e.needsUpdate=!0,e}var Un=Hn(new m({depthPacking:C})),Wn=Hn(new e),Gn=()=>new Promise(e=>{typeof requestIdleCallback==`function`?requestIdleCallback(()=>e(),{timeout:100}):setTimeout(e,0)});async function Kn(e,t=8,n){for(;;){if(n?.aborted)throw e.return(void 0),n.reason;let r=performance.now();for(;;){let n=e.next();if(n.done)return n.value;if(performance.now()-r>=t)break}await Gn()}}function qn(e){for(;;){let t=e.next();if(t.done)return t.value}}var Jn=[.45,.55,.65,.75,.9,1],Yn=e=>{let t=+(e??NaN);return t>0&&t<=1?t:null};function Xn(e,t=!1){let n=e.get(`dcoz`);if(n===`0`||n===null&&!t)return null;let r=+(n??NaN);return{hedef:r>=4&&r<=100?r:14,alt:Yn(e.get(`dcozalt`)),ust:Yn(e.get(`dcozust`))}}function Zn(e,t,n){let r=Math.min(t??(e?.6:.55),1),i=Jn.filter(e=>e<=Math.max(n,Jn[0])+1e-6),a=i.filter(e=>e>=r-1e-6);return a.length?a:[i[i.length-1]]}function Qn(e,t){let n=t?1:.75,r=e.findIndex(e=>e>=n-1e-6);return{i:r<0?e.length-1:r,w:[],n:0,ceza:0,son:0}}var $n=e=>(e.sort((e,t)=>e-t),e[e.length>>1]),er=(e,t,n)=>$n(e.slice(-t).map(([e,t])=>e+t*(n*n-1)));function tr(e,t,n,r,i,a=!1){e.w.push([t,n]),e.w.length>90&&e.w.shift(),e.n++,e.ceza>0&&e.ceza--;let o=(t,n)=>(n<0&&e.son>0&&e.n<=60&&(e.ceza=a?600:300),e.i=t,e.w.length=0,e.n=0,e.son=n,!0);if(e.w.length>=8&&e.i>0&&er(e.w,8,1)>i){if(a)return o(e.i-1,-1);let t=e.i-1;for(;t>0&&er(e.w,8,r[t]/r[e.i])>i;)t--;return o(t,-1)}if(e.i<r.length-1&&e.ceza===0){if(a){let t=e.w.slice(-60).map(([e])=>e);if(t.length>=60&&t.sort((e,t)=>e-t)[53]<=i)return o(e.i+1,1)}else if(e.w.length>=30&&er(e.w,30,r[e.i+1]/r[e.i])<.85*i)return o(e.i+1,1)}return!1}var X=+(new URLSearchParams(location.search).get(`a9`)??1),nr=+(new URLSearchParams(location.search).get(`a11`)??3),Z=Xn(new URLSearchParams(location.search)),rr=new URLSearchParams(location.search).get(`olc`)===`1`;{let e=ie,t=[],n=(e,n,r,i)=>{t.push([e,n,r,i])};n(`shadowmap_pars_fragment`,/texture\( shadowMap, (vec3\( shadowCoord\.xy \+ vogelDiskSample\( \d, 5, phi \) \* radius, shadowCoord\.z \)) \)/g,`textureLod( shadowMap, $1, 0.0 )`,5);let r=`RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );`;n(`lights_fragment_begin`,`		#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_SPOT_LIGHT_SHADOWS )
		spotLightShadow = spotLightShadows[ i ];
		directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( spotShadowMap[ i ], spotLightShadow.shadowMapSize, spotLightShadow.shadowIntensity, spotLightShadow.shadowBias, spotLightShadow.shadowRadius, vSpotLightCoord[ i ] ) : 1.0;
		#endif
		${r}`,`		if ( directLight.visible ) {
		#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_SPOT_LIGHT_SHADOWS )
		spotLightShadow = spotLightShadows[ i ];
		directLight.color *= receiveShadow ? getShadow( spotShadowMap[ i ], spotLightShadow.shadowMapSize, spotLightShadow.shadowIntensity, spotLightShadow.shadowBias, spotLightShadow.shadowRadius, SPOT_COORD( vSpotLightCoord[ i ], spotLightMatrix[ i ], spotLightShadow.shadowNormalBias ) ) : 1.0;
		#endif
		${r}
		}`,1),n(`shadowmap_pars_vertex`,`	varying vec4 vSpotLightCoord[ NUM_SPOT_LIGHT_COORDS ];
`,`#if NUM_SPOT_LIGHT_MAPS > 0
	varying vec4 vSpotLightCoord[ NUM_SPOT_LIGHT_COORDS ];
#else
	varying vec3 vSpotWP;
	varying vec3 vSpotWN;
#endif
`,1),n(`shadowmap_vertex`,`#if NUM_SPOT_LIGHT_COORDS > 0
	#pragma unroll_loop_start`,`#if NUM_SPOT_LIGHT_COORDS > 0 && NUM_SPOT_LIGHT_MAPS == 0
	vSpotWP = worldPosition.xyz;
	vSpotWN = shadowWorldNormal;
#elif NUM_SPOT_LIGHT_COORDS > 0
	#pragma unroll_loop_start`,1),n(`shadowmap_pars_fragment`,`	varying vec4 vSpotLightCoord[ NUM_SPOT_LIGHT_COORDS ];
`,`#if NUM_SPOT_LIGHT_MAPS > 0
	varying vec4 vSpotLightCoord[ NUM_SPOT_LIGHT_COORDS ];
	#define SPOT_COORD( v, M, b ) v
#else
	uniform mat4 spotLightMatrix[ NUM_SPOT_LIGHT_COORDS ];
	varying vec3 vSpotWP;
	varying vec3 vSpotWN;
	#define SPOT_COORD( v, M, b ) ( M * vec4( vSpotWP + vSpotWN * b, 1.0 ) )
#endif
`,1),n(`shadowmask_pars_fragment`,`spotLight.shadowRadius, vSpotLightCoord[ i ] ) : 1.0;`,`spotLight.shadowRadius, SPOT_COORD( vSpotLightCoord[ i ], spotLightMatrix[ i ], spotLight.shadowNormalBias ) ) : 1.0;`,1);let i=t.map(([t,n,,r])=>[t,typeof n==`string`?e[t].split(n).length-1:(e[t].match(n)??[]).length,r]).filter(([,e,t])=>e!==t);if(console.assert(!i.length,`shadow patch skipped, chunk text changed:`,i),!i.length)for(let[n,r,i]of t)e[n]=e[n].replace(r,i)}var ir=[1,4],ar=[[28,1,1,0],[29,1,1,2],[26,2,5,0],[27,2,5,2]].map(([e,t,n,r])=>[e,new m({side:r,polygonOffset:!0,polygonOffsetFactor:t,polygonOffsetUnits:n})]),or=new y({colorWrite:!1,side:2}),sr=ar.reduce((e,[t])=>e|1<<t,0),cr=0,lr=se.standard.fragmentShader,ur=se.standard.vertexShader;function dr(e){let t=new Map,n=e=>{let t=e.polygonOffset&&(e.polygonOffsetFactor!==ir[0]||e.polygonOffsetUnits!==ir[1]);if(e.transparent||e.alphaTest>0||e.alphaHash||t||e.side===1||!e.depthWrite||!e.depthTest||!e.colorWrite||e.alphaMap||e.fragmentShader?.includes(`discard`))return!1;let n={uniforms:{},defines:{},vertexShader:ur,fragmentShader:lr};try{e.onBeforeCompile(n,void 0)}catch{return!1}return!n.fragmentShader.includes(`discard`)};e.traverse(e=>{if(e.isLight)for(let[t]of ar)e.layers.enable(t);let r=e.material;if(!e.isMesh||!r||Array.isArray(r)||(t.has(r)||t.set(r,n(r)),!t.get(r)))return;let i=r.side===2?r.polygonOffset?27:29:r.polygonOffset?26:28;e.layers.enable(i),cr|=1<<i})}function fr(e){let n=e.shadow,i=n.getFrameExtents;n.getFrameExtents=function(){if(!n.map){let{x:i,y:a}=n.mapSize;n.map=new o(i,a,{format:O});let s=n.map.depthTexture=new h(i,a,nr&2?ee:t);s.name=e.name+`.shadowMap`,s.format=r,s.compareFunction=515,s.minFilter=g,s.magFilter=g,n.camera.updateProjectionMatrix()}return i.call(this)}}var pr=typeof location>`u`?0:ge(location.search,globalThis.document?.documentElement?.hasAttribute(`data-ana`)===!0),mr=`varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,hr=`float h12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }`,gr=`float aoUp(float z0) {
  vec2 S = vec2(textureSize(tAO, 0)), p = vUv * S - 0.5, f = p - floor(p);
  ivec2 b = ivec2(floor(p)), hi = textureSize(tAO, 0) - 1;
  float s = 0.0, ws = 0.0;
  for (int i = 0; i < 4; i++) {
    ivec2 o = ivec2(i & 1, i >> 1), t = clamp(b + o, ivec2(0), hi);
    vec2 uv = (vec2(t) + 0.5) / S;   // GTAO's own uv for that texel: the same (nearest) depth texel
    float w = (o.x == 1 ? f.x : 1.0 - f.x) * (o.y == 1 ? f.y : 1.0 - f.y) / (0.01 + abs(vpos(uv, textureLod(tDepth, uv, 0.0).r).z / z0 - 1.0));
    s += texelFetch(tAO, t, 0).r * w; ws += w;
  }
  return s / ws;
}
`,_r=(e,t)=>{let n=1,r=0;for(;e>0;)n/=t,r+=e%t*n,e=Math.floor(e/t);return r};function Q(e,t,n={}){return new oe(new S({uniforms:t,vertexShader:mr,fragmentShader:e,depthTest:!1,depthWrite:!1,...n}))}var $=(e=1,t=1,n={})=>new o(e,t,{type:l,depthBuffer:!1,minFilter:g,magFilter:g,...n}),vr=class e{renderer;low;grade={exposure:0,sat:1,contrast:1,wb:new f(1,1,1),lift:0,ao:.8,bloom:.05,vignette:.18,sharpen:.3};soft=[];contact=null;probe=[];probeVis=[];probeRT=new o(8,1,{type:te,depthBuffer:!1});probeBuf=new Uint8Array(32);probeBusy=!1;PU;probeQ;samples=0;converged=!1;maxSamples;gpuMs=[];w=1;h=1;dpr=1;forcedDpr;sceneRT;get hdrRT(){return this.sceneRT}fastRT;static MOVE=.75;pxK=1;hareketK=e.MOVE;kucukHareket=!1;lad=[];ladK=[];dz=null;dcozSerbest=!1;dcozGecmis=[];frameK=0;pendingK=[];sonMov=0;sonMovK=0;kareT=[];olcEl=null;histN=6;lowT=!1;moving=null;cssW=1;cssH=1;lightRT;dofRT;hist;hi=0;mips=[];gtao=null;gtaoM=null;lightQ;dofQ;taaQ;downQ;upQ;finQ;LU;DU;TU;BU;UU;FU;prevVP=new v;curVP=new v;lastCam=null;frameNo=0;history=!1;aoFresh=!1;aoTut=0;aoN=0;aoPos=new f;aoDir=new f;aoTmp=new f;fadeRT=new o(1,1,{depthBuffer:!1});fadeAt=-1e9;static FADE=.45;get fading(){return performance.now()-this.fadeAt<e.FADE*1e3}portal=null;clip=[];lateDepth=null;fences=[];preMat=new Set;pre=!1;portalTam=!1;portalRT=null;portalFastRT=null;compQ;softBase=new Map;softActive=!1;gl;tq;gpuPass={};pendingQ=[];frameQ=null;constructor(e,t={}){this.low=!!t.low,this.forcedDpr=t.dpr??null,this.maxSamples=this.low?32:64;let n=this.renderer=new ne({canvas:e,antialias:!1,powerPreference:`high-performance`,stencil:!1,alpha:!1});n.outputColorSpace=c,n.toneMapping=0,n.shadowMap.enabled=!0,n.shadowMap.type=1,n.shadowMap.autoUpdate=!1,n.info.autoReset=!1,n.setClearColor(0,1),this.gl=n.getContext(),this.tq=this.gl.getExtension(`EXT_disjoint_timer_query_webgl2`);let r=new h(1,1);r.type=d,r.format=ue,this.sceneRT=new o(1,1,{type:l,samples:this.low?0:4,depthTexture:r,stencilBuffer:!0,resolveStencilBuffer:!1}),this.fastRT=this.hedefYap(),this.lightRT=$(),this.dofRT=$(),this.hist=[$(),$()];for(let e=0;e<(this.low?5:7);e++)this.mips.push($());this.low||([this.gtao,this.gtaoM]=[0,1].map(()=>this.aoYap())),this.compQ=Q(`
uniform sampler2D tC, tD;
varying vec2 vUv;
void main() { gl_FragColor = texture2D(tC, vUv); gl_FragDepth = texture2D(tD, vUv).r; }`,{tC:{value:null},tD:{value:null}},{depthTest:!0,depthFunc:1,depthWrite:!0,stencilWrite:!0,stencilFunc:514,stencilRef:1,stencilWriteMask:0}),this.PU={tDepth:{value:r},uP:{value:Array.from({length:8},()=>new p)},uNear:{value:.1},uFar:{value:1e3}},this.probeQ=Q(`
uniform sampler2D tDepth;
uniform vec4 uP[8];
uniform float uNear, uFar;
float linZ(float d) { float z = d * 2.0 - 1.0; return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear)); }
void main() {
  // (picked with constant indices: a dynamic vec4 index is an uninitialised-variable warning on D3D, X4000)
  int k = int(gl_FragCoord.x);
  vec4 p = uP[0];
  for (int i = 1; i < 8; i++) if (i == k) p = uP[i];
  float vis = 0.0;
  // the nearest surface in a 3x3 pixel neighbourhood must not be clearly in front of the anchor
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    float z = linZ(texture2D(tDepth, p.xy + vec2(x, y) * p.w).r);
    vis += step(p.z * 0.97 - 0.03, z);
  }
  gl_FragColor = vec4(step(4.5, vis), 0.0, 0.0, 1.0);
}`,this.PU),this.LU={tColor:{value:this.sceneRT.texture},tDepth:{value:r},tAO:{value:null},uAO:{value:0},uProj:{value:new v},uInvProj:{value:new v},uL:{value:new f(0,1,0)},uCS:{value:0},uCSLen:{value:.3},uFrame:{value:0}},this.lightQ=Q(`
uniform sampler2D tColor, tDepth, tAO;
uniform float uAO, uCS, uCSLen, uFrame;
uniform mat4 uProj, uInvProj;
uniform vec3 uL;
varying vec2 vUv;
${hr}
vec3 vpos(vec2 uv, float d) { vec4 p = uInvProj * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0); return p.xyz / p.w; }
${X?gr:``}void main() {
  vec4 c = texture2D(tColor, vUv);
  float d = texture2D(tDepth, vUv).r;
  if (d >= 1.0) { gl_FragColor = c; return; }
  if (uAO > 0.0) {
    float ao = ${X?`aoUp(vpos(vUv, d).z)`:`texture2D(tAO, vUv).r`};
    // multi-bounce (Jimenez et al. 2016) with the pixel's chroma as the albedo: crevices keep their colour, not grey
    vec3 alb = clamp(c.rgb / max(max(c.r, max(c.g, c.b)), 1e-5) * 0.55, 0.0, 0.9);
    vec3 a = 2.0404 * alb - 0.3324, b = -4.7951 * alb + 0.6417, k = 2.7552 * alb + 0.6903;
    vec3 aoM = max(vec3(ao), ((ao * a + b) * ao + k) * ao);
    c.rgb *= mix(vec3(1.0), aoM, uAO);
  }
  // not on the water (alpha 0, the sea's flag): with a low sun the march found the swell's own crests in the depth
  // and laid large dark cells across the far sea
  if (uCS > 0.0 && c.a > 0.12) {
    vec3 P = vpos(vUv, d);
    float dist = -P.z;
    float len = uCSLen * (1.0 + dist * 0.01);
    float j = h12(gl_FragCoord.xy + fract(uFrame * 0.618) * 97.0);
    float occ = 0.0;
    for (int i = 0; i < 14; i++) {
      float t = (float(i) + j) / 14.0;
      vec3 Q = P + uL * (t * len) + uL * dist * 0.002;
      vec4 cq = uProj * vec4(Q, 1.0);
      // off screen the march goes on against the border pixels: a ray that stopped there left a lit strip
      // along the edge the light comes from (seen at x 0..3 px on the far sea, sun on the left)
      vec2 uv = clamp(cq.xy / cq.w * 0.5 + 0.5, 0.0, 1.0);
      float dq = textureLod(tDepth, uv, 0.0).r;   // (no gradients in a loop that breaks: D3D X3595)
      float dz = vpos(uv, dq).z - Q.z;          // > 0: something is in front of the ray point
      if (dz > dist * 0.0015 && dz < 0.15 + dist * 0.02) { occ = 1.0 - t * t; break; }
    }
    c.rgb *= 1.0 - uCS * occ;
  }
  gl_FragColor = c;
}`,this.LU),this.DU={tColor:{value:this.lightRT.texture},tDepth:{value:r},uNear:{value:.1},uFar:{value:1e3},uFocus:{value:10},uAperture:{value:0},uLens:{value:50},uRes:{value:new u(1,1)},uMaxR:{value:16},uRot:{value:0},uRJ:{value:.5}};let i=this.low?16:40;this.dofQ=Q(`
uniform sampler2D tColor, tDepth;
uniform float uNear, uFar, uFocus, uAperture, uLens, uMaxR, uRot, uRJ;
uniform vec2 uRes;
varying vec2 vUv;
float linZ(float d) { float z = d * 2.0 - 1.0; return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear)); }
float coc(float z) {
  float f = uLens * 0.001, S = uFocus;
  float c = uAperture * f * abs(z - S) / (z * max(S - f, 1e-3));
  return min(c / 0.036 * uRes.x * 0.5, uMaxR);
}
void main() {
  vec4 c0 = texture2D(tColor, vUv);
  float z0 = linZ(texture2D(tDepth, vUv).r);
  float r0 = coc(z0);
  if (uAperture <= 0.0 || r0 < 0.5 || abs(c0.a - 0.25) < 0.12) { gl_FragColor = c0; return; }
  vec3 acc = c0.rgb; float ws = 1.0;
  for (int i = 1; i < ${i}; i++) {
    float fi = float(i);
    float rr = sqrt((fi - 1.0 + uRJ) / float(${i-1})) * r0;
    float a = fi * 2.39996 + uRot;
    vec2 uv = vUv + vec2(cos(a), sin(a)) * rr / uRes;
    // (lod 0, the targets have no mips: gradients in this loop were a D3D warning, X3595)
    float zi = linZ(textureLod(tDepth, uv, 0.0).r);
    float ri = coc(zi);
    float w = zi < z0 ? smoothstep(rr - 1.0, rr + 1.0, ri) : smoothstep(rr - 1.0, rr + 1.0, min(ri, r0) + 0.5);
    vec4 ci = textureLod(tColor, uv, 0.0);
    w *= step(0.12, abs(ci.a - 0.25));            // the phone is sharp and does not bleed into the blur
    acc += ci.rgb * w; ws += w;
  }
  gl_FragColor = vec4(acc / ws, c0.a);
}`,this.DU),this.TU={tCur:{value:this.dofRT.texture},tHist:{value:null},tDepth:{value:r},uInvVP:{value:new v},uPrevVP:{value:new v},uRes:{value:new u(1,1)},uMode:{value:0},uW:{value:1},uReset:{value:1}},this.taaQ=Q(`
uniform sampler2D tCur, tHist, tDepth;
uniform mat4 uInvVP, uPrevVP;
uniform vec2 uRes;
uniform float uMode, uW, uReset;
varying vec2 vUv;
vec3 toY(vec3 c) { return vec3(dot(c, vec3(0.25, 0.5, 0.25)), dot(c, vec3(0.5, 0.0, -0.5)), dot(c, vec3(-0.25, 0.5, -0.25))); }
vec3 fromY(vec3 y) { return vec3(y.x + y.y - y.z, y.x + y.z, y.x - y.y - y.z); }
vec3 tm(vec3 c) { return c / (1.0 + max(c.r, max(c.g, c.b))); }
vec3 itm(vec3 c) { return c / max(1.0 - max(c.r, max(c.g, c.b)), 1e-4); }
// a NaN/Inf texel would spread through the 3x3 box and the bloom chain and black the whole frame for good
vec3 ok(vec3 c) { return c.r + c.g + c.b < 3e5 ? c : vec3(0.0); }
vec3 H(vec2 uv) { return ok(texture2D(tHist, uv).rgb); }
// in the tonemapped range: on HDR values the filter's negative lobes cut a dark ring round every lamp
vec3 histCR(vec2 uv) {
  vec2 sp = uv * uRes, tp = floor(sp - 0.5) + 0.5, f = sp - tp;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2, t12 = (tp + w2 / w12) / uRes, t0 = (tp - 1.0) / uRes, t3 = (tp + 2.0) / uRes;
  vec3 r = tm(H(vec2(t12.x, t0.y))) * w12.x * w0.y + tm(H(vec2(t0.x, t12.y))) * w0.x * w12.y + tm(H(t12)) * w12.x * w12.y
         + tm(H(vec2(t3.x, t12.y))) * w3.x * w12.y + tm(H(vec2(t12.x, t3.y))) * w12.x * w3.y;
  float ws = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
  return max(r / ws, 0.0);
}
void main() {
  vec4 c4 = texture2D(tCur, vUv);
  c4.rgb = ok(c4.rgb);
  if (uReset > 0.5) { gl_FragColor = vec4(c4.rgb, 1.0); return; }
  if (uMode > 0.5) { gl_FragColor = vec4(mix(H(vUv), c4.rgb, uW), 1.0); return; }
  float d = texture2D(tDepth, vUv).r;
  vec4 wp = uInvVP * vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  wp /= wp.w;
  vec4 pc = uPrevVP * wp;
  vec2 puv = pc.xy / pc.w * 0.5 + 0.5;
  if (abs(c4.a - 0.25) < 0.12) puv = vUv;          // held in camera space: it stays on its pixels
  vec2 px = 1.0 / uRes;
  vec3 m1 = vec3(0.0), m2 = vec3(0.0), cY = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec3 s = toY(tm(ok(texture2D(tCur, vUv + vec2(x, y) * px).rgb)));
    if (x == 0 && y == 0) cY = s;
    m1 += s; m2 += s * s;
  }
  m1 /= 9.0; m2 /= 9.0;
  float dyn = step(c4.a, 0.5);
  vec3 sig = sqrt(max(m2 - m1 * m1, 0.0)) * mix(1.25, 0.9, dyn);
  vec3 hY = toY(histCR(puv));
  // clip towards the mean (variance box)
  vec3 dd = hY - m1, e = sig + 1e-5;
  vec3 u = abs(dd / e);
  float mx = max(u.x, max(u.y, u.z));
  if (mx > 1.0) hY = m1 + dd / mx;
  float a = mix(0.1, 0.22, dyn);
  if (puv.x < 0.0 || puv.y < 0.0 || puv.x > 1.0 || puv.y > 1.0) a = 1.0;
  gl_FragColor = vec4(itm(fromY(mix(hY, cY, a))), 1.0);
}`,this.TU),this.BU={tSrc:{value:null},uTexel:{value:new u},uFirst:{value:0},uK:{value:1}},this.downQ=Q(`
uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uFirst, uK;
varying vec2 vUv;
vec3 s(float x, float y) { return texture2D(tSrc, vUv + vec2(x, y) * uTexel).rgb; }
float kw(vec3 c) { return 1.0 / (1.0 + max(c.r, max(c.g, c.b)) * uK); }
void main() {
  vec3 a = s(-2., 2.), b = s(0., 2.), c = s(2., 2.), d = s(-2., 0.), e = s(0., 0.), f = s(2., 0.), g = s(-2., -2.), h = s(0., -2.), i = s(2., -2.);
  vec3 j = s(-1., 1.), k = s(1., 1.), l = s(-1., -1.), m = s(1., -1.);
  vec3 g0 = (j + k + l + m) * 0.25, g1 = (a + b + d + e) * 0.25, g2 = (b + c + e + f) * 0.25, g3 = (d + e + g + h) * 0.25, g4 = (e + f + h + i) * 0.25;
  vec3 o;
  if (uFirst > 0.5) {
    float w0 = kw(g0) * 0.5, w1 = kw(g1) * 0.125, w2 = kw(g2) * 0.125, w3 = kw(g3) * 0.125, w4 = kw(g4) * 0.125;
    o = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4);
  } else o = g0 * 0.5 + (g1 + g2 + g3 + g4) * 0.125;
  gl_FragColor = vec4(o, 1.0);
}`,this.BU),this.UU={tSrc:{value:null},uTexel:{value:new u}},this.upQ=Q(`
uniform sampler2D tSrc; uniform vec2 uTexel;
varying vec2 vUv;
vec3 s(float x, float y) { return texture2D(tSrc, vUv + vec2(x, y) * uTexel).rgb; }
void main() {
  vec3 o = s(0., 0.) * 4.0 + (s(-1., 0.) + s(1., 0.) + s(0., -1.) + s(0., 1.)) * 2.0 + s(-1., -1.) + s(1., -1.) + s(-1., 1.) + s(1., 1.);
  gl_FragColor = vec4(o / 16.0, 1.0);
}`,this.UU,{blending:2,transparent:!0}),this.FU={tColor:{value:null},tBloom:{value:this.mips[0].texture},uBloom:{value:0},uBloomN:{value:this.mips.length},uExposure:{value:1},uSat:{value:1},uContrast:{value:1},uWB:{value:new f(1,1,1)},uLift:{value:0},uVig:{value:0},uAspect:{value:1},uSharp:{value:0},uPx:{value:new u(1,1)},tFade:{value:this.fadeRT.texture},uFade:{value:0},uBir:{value:pr}},this.finQ=Q(`
uniform sampler2D tColor, tBloom, tFade;
uniform float uFade, uBloom, uBloomN, uExposure, uSat, uContrast, uLift, uVig, uAspect, uSharp, uBir;
uniform vec3 uWB;
uniform vec2 uPx;
varying vec2 vUv;
${hr}
const mat3 AGX_IN = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051,
                         0.0784335999999992, 0.878468636469772, 0.0784336,
                         0.0792237451477643, 0.0791661274605434, 0.879142973793104);
const mat3 AGX_OUT = mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438,
                          -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
                          -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
// one film (?yeni=1), in display space after the curve, luma kept (the frame's light and contrast do not change):
// - the warm-to-olive cast of shadows and mid-tones turns to steel (warm hues) or teal (olive and green), with its amount
//   kept; near-neutral greys (chroma under 0.03, the grating and bulkheads) are not cast, highlights keep their warmth.
//   The cast goes through grey (the warmth fades out, then the steel fades in), not round the colour wheel: a part-way
//   turn between near-opposite hues came out green-teal or pink at full chroma where a soft gradient crossed the gates
//   (a lamp's glare on white paint, the sun's halo), a band. Every gate is now monotone along such a gradient, and
//   the cast stops by luma 0.55 (bright white paint and the sky's halo are left alone);
// - saturated warm paint (the orange bench, yellow rails: hues ~0.03..0.14) goes to rust: chroma over 0.06 is kept at a
//   tenth (more in never gives less out), up to 15 % darker; bright warm light (luma over 0.45-0.6) is light, not paint;
//   the blue cabinets lose 20 %; red (fire gear) and teal are outside the bands;
// - bright, saturated pixels (lamps, a status amber) are left as they are.
// k is a straight mix of the frame and the full step, so 0.5 is halfway in what is seen.
// Tuned on captured frames.
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
float hueBand(float h, float m, float full, float zero) { float d = abs(h - m); return 1.0 - smoothstep(full, zero, min(d, 1.0 - d)); }
vec3 hueDir(float h) {
  vec3 t = clamp(abs(fract(h + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
  return normalize(t - dot(t, LUMA));
}
vec3 bir(vec3 c, float k) {
  float l = dot(c, LUMA), mx = max(c.r, max(c.g, c.b)), ch = mx - min(c.r, min(c.g, c.b));
  if (ch < 0.03) return c;
  float h = (mx == c.r ? mod((c.g - c.b) / ch, 6.0) : mx == c.g ? (c.b - c.r) / ch + 2.0 : (c.r - c.g) / ch + 4.0) / 6.0;
  float keep = 1.0 - smoothstep(0.75, 0.9, mx) * smoothstep(0.4, 0.55, ch);
  vec3 d = c - l;
  float a = keep * hueBand(h, 0.16, 0.13, 0.2) * smoothstep(0.03, 0.045, ch) * (1.0 - smoothstep(0.08, 0.2, ch)) * (1.0 - smoothstep(0.35, 0.55, l));
  // fully cast, the steel has the cast's amount, so the room does not go grey; half cast is grey, never a third hue
  d = d * max(1.0 - 2.0 * a, 0.0) + hueDir(mix(0.55, 0.5, smoothstep(0.17, 0.26, h))) * length(d) * max(2.0 * a - 1.0, 0.0);
  float p = keep * hueBand(h, 0.085, 0.055, 0.08) * (1.0 - smoothstep(0.45, 0.6, l));
  d *= 1.0 - 0.9 * p * max(ch - 0.06, 0.0) / ch - 0.2 * keep * hueBand(h, 0.6, 0.03, 0.065) * smoothstep(0.1, 0.2, ch);
  return mix(c, clamp((l + d) * (1.0 - 0.15 * p * smoothstep(0.12, 0.22, ch)), 0.0, 1.0), k);
}
vec3 agxCurve(vec3 x) {
  vec3 x2 = x * x, x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
void main() {
  vec3 c = texture2D(tColor, vUv).rgb;
  if (uSharp > 0.0) {
    // CAS-style: a negative-lobe cross whose weight falls where the local contrast is already high (no halos).
    // Worked in x/(1+x): on scene values a lamp's 100 beside a wall's 0.05 cut a black ring round every lamp
    vec3 tn = c / (1.0 + c);
    vec3 n = texture2D(tColor, vUv + vec2(0.0, uPx.y)).rgb, s2 = texture2D(tColor, vUv - vec2(0.0, uPx.y)).rgb;
    vec3 e = texture2D(tColor, vUv + vec2(uPx.x, 0.0)).rgb, w = texture2D(tColor, vUv - vec2(uPx.x, 0.0)).rgb;
    n /= 1.0 + n; s2 /= 1.0 + s2; e /= 1.0 + e; w /= 1.0 + w;
    vec3 mn = min(tn, min(min(n, s2), min(e, w))), mx = max(tn, max(max(n, s2), max(e, w)));
    vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, 1e-4), 0.0, 1.0));
    vec3 wt = -amp * uSharp * 0.2;
    tn = clamp((tn + (n + s2 + e + w) * wt) / (1.0 + 4.0 * wt), 0.0, 0.999);
    c = tn / (1.0 - tn);
  }
  if (uBloom > 0.0) c = mix(c, texture2D(tBloom, vUv).rgb / uBloomN, uBloom);
  vec2 q = (vUv - 0.5) * vec2(uAspect, 1.0);
  c *= 1.0 - uVig * smoothstep(0.2, 1.1, dot(q, q) * 1.6);   // lens fall-off, applied before the curve like a real lens
  c *= uExposure * uWB;
  // AgX base (Sobotka), log2 range -12.47 .. +4.03
  c = AGX_IN * max(c, 1e-10);
  c = clamp((log2(c) + 12.47393) / 16.5, 0.0, 1.0);
  c = agxCurve(c);
  // punchy look: power 1.35, saturation 1.4 (x uSat)
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = pow(max(c, 0.0), vec3(1.35));
  float l2 = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = l2 + 1.4 * uSat * (c - l2);
  c = AGX_OUT * c;
  c = clamp(c, 0.0, 1.0);
  // display-space contrast around 0.45, and a hint of lifted blacks (print-like, not foggy)
  c = clamp(mix(c, c * c * (3.0 - 2.0 * c), uContrast - 1.0), 0.0, 1.0);
  c = uLift + c * (1.0 - uLift);
  if (uBir > 0.0) c = bir(c, uBir);
  c += (h12(gl_FragCoord.xy) - 0.5) / 255.0;   // 8-bit dither against banding in the sky (static, sub-LSB: not grain)
  if (uFade > 0.0) c = mix(c, texture2D(tFade, vUv).rgb, uFade);   // the other world's last frame, graded
  gl_FragColor = vec4(c, 1.0);
}`,this.FU),(Z||rr)&&this.olcKur()}hedefYap(){let e=new h(1,1);return e.type=d,e.format=ue,new o(1,1,{type:l,samples:0,depthTexture:e,stencilBuffer:!0,resolveStencilBuffer:!1})}aoYap(){let e=new re(new fe,new k,1,1);e.setGBuffer(this.sceneRT.depthTexture),e.output=re.OUTPUT.Off,e.updateGtaoMaterial({radius:.9,distanceExponent:1.6,thickness:1.2,scale:1,samples:16,distanceFallOff:1}),e.updatePdMaterial({lumaPhi:10,depthPhi:2,normalPhi:3,radius:X?2.5:5,rings:2,samples:10});let t=e.pdMaterial;return t.fragmentShader=t.fragmentShader.replaceAll(`noiseTexel[index % 4]`,`dot(noiseTexel, vec4(equal(ivec4(index % 4), ivec4(0, 1, 2, 3))))`),t.needsUpdate=!0,e}ladKur(e,t){let n=this.lowTier,r=Zn(n,Z.alt,Z.ust??(n?1:this.hareketK)),i=this.lad,a=this.renderer;this.lad=r.map(r=>{let o=n&&r===1,s=i.findIndex(e=>e.k===r&&e.rt===this.sceneRT===o),c=s>=0?i.splice(s,1)[0]:{k:r,rt:o?this.sceneRT:this.hedefYap(),ao:null,portal:null};if(o)return c;let l=Math.max(1,Math.round(e*r)),u=Math.max(1,Math.round(t*r));if(c.rt.setSize(l,u),a.initRenderTarget(c.rt),c.portal?.setSize(l,u),n||!this.gtao)c.ao?.dispose(),c.ao=null;else{let t=c.ao??=this.aoYap();t.setSize(X?Math.ceil(l/2):l,X?Math.ceil(u/2):u),t.pdMaterial.uniforms.radius.value=(X?2.5:5)*l/e,a.initRenderTarget(t.gtaoRenderTarget),a.initRenderTarget(t.pdRenderTarget)}return c});for(let e of i)e.rt!==this.sceneRT&&e.rt.dispose(),e.portal?.dispose(),e.ao?.dispose();this.ladK=r,this.dz=Qn(r,n)}dcozOrnek(e,t,n,r=!1){let i=this.dz;i&&this.ladK[i.i]===n&&tr(i,e,t,this.ladK,r?1250/60:Z.hedef,r)&&(this.dcozGecmis.push({t:Math.round(performance.now()),k:this.ladK[i.i],ms:Math.round(e*10)/10}),this.dcozGecmis.length>50&&this.dcozGecmis.shift())}hareketOlcek(){return Z&&this.dz?this.ladK[this.dz.i]:this.lowTier&&!this.kucukHareket?1:this.hareketK}olcKur(){let e=this,t=e=>{let t=[...e].sort((e,t)=>e-t);return t.length?Math.round(t[t.length>>1]*10)/10:null},n={get fps(){let t=e.kareT;return t.length>1?Math.round((t.length-1)*1e4/(t[t.length-1]-t[0]))/10:0},get k(){return e.hareketOlcek()},get tier(){return e.lowTier?`low`:`high`},get gpu(){return t(e.gpuMs.slice(-30))},get gpuHareket(){return e.dz?t(e.dz.w.map(([e])=>e)):null},get kor(){return!e.tq},hedef:Z?.hedef??null,get merdiven(){return e.ladK},get gecmis(){return e.dcozGecmis}};if(window.__dcoz=n,!rr)return;let r=this.olcEl=document.getElementById(`olc`)??document.body.appendChild(Object.assign(document.createElement(`div`),{id:`olc`}));r.setAttribute(`aria-hidden`,`true`),r.style.cssText=`position:fixed;left:6px;bottom:6px;z-index:2147483647;pointer-events:none;font:11px/1.4 ui-monospace,monospace;color:#fff;background:rgba(0,0,0,.6);padding:2px 6px`,this.olcYaz=()=>{r.textContent=`${n.fps} fps · ${n.k} · ${n.tier} · ${n.gpu??`-`} ms${n.kor?` (raf)`:``}`}}olcYaz=null;warmPost(){let e=new fe,t=[this.probeQ,this.lightQ,this.dofQ,this.taaQ,this.downQ,this.upQ,this.finQ,this.compQ].map(e=>e.material);this.gtao&&t.push(this.gtao.gtaoMaterial,this.gtao.pdMaterial);let n=this.lightQ._mesh.geometry;for(let r of t)e.add(new _(n,r));return this.renderer.compileAsync(e,new k)}warmShadows(e,t){let r=new fe,i=new Set;r.fog=e.fog;let a=new m({depthPacking:C}),o={0:1,1:0,2:2};return e.traverse(e=>{let t=e;if(!t.isMesh||!t.castShadow)return;let s=!!t.isInstancedMesh;for(let e of Array.isArray(t.material)?t.material:[t.material]){let c=t.customDepthMaterial??a,l=e.shadowSide??o[e.side],u=[c.uuid,l,!!e.map,!!e.alphaMap,e.alphaTest>0,!!e.displacementMap,s,Object.keys(t.geometry.attributes).join()].join(`|`);if(i.has(u))continue;i.add(u);let d=c.clone();d.onBeforeCompile=c.onBeforeCompile,d.customProgramCacheKey=c.customProgramCacheKey,d.side=l,d.map=e.map??null,d.alphaMap=e.alphaMap??null,d.alphaTest=e.alphaTest,d.displacementMap=e.displacementMap??null,d.displacementScale=e.displacementScale??1,r.add(s?new n(t.geometry,d,1):new _(t.geometry,d))}}),this.renderer.compileAsync(r,t,e)}setSize(e,t){this.cssW=e,this.cssH=t,this.aoFresh=!1;let n=this.low||this.lowT,r=n?45e4:26e5;this.dpr=this.forcedDpr??Math.max(n?.45:.6,Math.min(window.devicePixelRatio||1,1.5,Math.sqrt(r/(e*t)))*Math.sqrt(this.pxK)),this.renderer.setPixelRatio(this.dpr),this.renderer.setSize(e,t,!1);let i=this.w=Math.max(1,Math.floor(e*this.dpr)),a=this.h=Math.max(1,Math.floor(t*this.dpr));this.sceneRT.setSize(i,a);let o=this.hareketK,s=Math.max(1,Math.round(i*o)),c=Math.max(1,Math.round(a*o));this.fastRT.setSize(s,c),this.fadeRT.setSize(i,a),this.portalRT?.setSize(i,a),this.portalFastRT?.setSize(s,c),this.lightRT.setSize(i,a),this.dofRT.setSize(i,a);for(let e of this.hist)e.setSize(i,a);this.mips.forEach((e,t)=>e.setSize(Math.max(1,i>>t+1),Math.max(1,a>>t+1))),this.gtao?.setSize(X?Math.ceil(i/2):i,X?Math.ceil(a/2):a),this.gtaoM?.setSize(X?Math.ceil(s/2):s,X?Math.ceil(c/2):c),this.gtaoM&&(this.gtaoM.pdMaterial.uniforms.radius.value=(X?2.5:5)*s/i),this.DU.uRes.value.set(i,a),this.TU.uRes.value.set(i,a),this.FU.uAspect.value=i/a,Z&&this.ladKur(i,a),this.reset()}portalTarget(e){let t=()=>{let t=new h(e.width,e.height);return t.type=d,new o(e.width,e.height,{type:l,samples:e.samples,depthTexture:t})},n=e===this.sceneRT?void 0:this.lad.find(t=>t.rt===e);return n?n.portal??=t():e===this.fastRT?this.portalFastRT??=t():this.portalRT??=t()}preDepth(e,t){let n=this.renderer,r=n.state.buffers,i=n.shadowMap,a=i.needsUpdate,o=t.layers.mask,s=e.overrideMaterial,c=e.background;i.needsUpdate=!1,e.background=null,n.autoClear=!1,r.color.setMask(!1),r.color.setLocked(!0);for(let[r,i]of ar)cr&1<<r&&(t.layers.set(r),e.overrideMaterial=i,n.render(e,t));r.color.setLocked(!1),r.color.setMask(!0),t.layers.mask=o,e.overrideMaterial=s,e.background=c,i.needsUpdate=a,n.autoClear=!0,n.autoClearDepth=!1}maskDepth(e){let t=this.renderer,n=this.portal.mask,r=n.overrideMaterial,i=t.shadowMap,a=i.needsUpdate;i.needsUpdate=!1,t.autoClear=!1,n.overrideMaterial=or,t.render(n,e),n.overrideMaterial=r,i.needsUpdate=a,t.autoClear=!0,t.autoClearDepth=!1}warmPre(e,t,n){let r=this.renderer,i=new Map,a=[];e.traverse(e=>{let t=e,n=t.layers.isEnabled(29)||t.layers.isEnabled(27);t.isMesh&&t.layers.mask&sr&&i.set(`${!!t.isInstancedMesh}${!!t.instanceColor}${n}`,t)});let o=r.getRenderTarget(),s=r.clippingPlanes,c=t.layers.mask;r.setRenderTarget(this.lowT?this.lad[0]?.rt??this.fastRT:this.sceneRT);for(let o of n){r.clippingPlanes=o;for(let n of i.values()){let i=n.material,[o,s]=ar[n.layers.isEnabled(29)||n.layers.isEnabled(27)?1:0];n.material=s,t.layers.set(o),a.push(r.compileAsync({fog:e.fog,traverse:e=>e(n),traverseVisible(){}},t,e)),n.material=i}}return t.layers.mask=c,r.clippingPlanes=s,r.setRenderTarget(o),Promise.all(a)}portalHedef(e){if(!e){this.portalFastRT?.dispose(),this.portalRT?.dispose(),this.portalFastRT=this.portalRT=null;for(let e of this.lad)e.portal?.dispose(),e.portal=null;return!1}for(let e of Z?[...this.lad.map(e=>e.rt),this.sceneRT]:[this.fastRT,this.sceneRT])if(!(e===this.sceneRT?this.portalRT:e===this.fastRT?this.portalFastRT:this.lad.find(t=>t.rt===e).portal))return this.renderer.initRenderTarget(this.portalTarget(e)),!0;return!1}warmPortal(e,t,n){e.draw(t,this.portalTarget(n?Z&&this.dz?this.lad[this.dz.i].rt:this.fastRT:this.sceneRT)),this.renderer.setRenderTarget(null)}drawPortal(e,t){let n=this.renderer,r=this.portalTarget(t);this.portal.draw(e,r),n.setRenderTarget(t),n.autoClear=!1,n.render(this.portal.mask,e);let i=this.compQ.material.uniforms;i.tC.value=r.texture,i.tD.value=r.depthTexture,this.compQ.render(n),n.autoClear=!0}swapFade(){let e=this.FU;e.uFade.value=0,e.tFade.value=null,this.renderer.setRenderTarget(this.fadeRT),this.finQ.render(this.renderer),this.renderer.setRenderTarget(null),e.tFade.value=this.fadeRT.texture,this.fadeAt=performance.now()}get lowTier(){return this.low||this.lowT}dropTier(){this.low||this.lowT||(this.lowT=!0,this.sceneRT.dispose(),this.sceneRT.samples=0,this.maxSamples=Math.min(this.maxSamples,32),this.setSize(this.cssW,this.cssH))}reset(){this.history=!1,this.samples=0,this.converged=!1,this.aoFresh=!1}rebase(e){this.prevVP.multiply(e),this.lastCam=null,this.samples=0,this.converged=!1,this.aoFresh=!1}frame(t,n,r,i){n.updateMatrixWorld(),this.curVP.multiplyMatrices(n.projectionMatrix,n.matrixWorldInverse);let a=this.lastCam===n&&this.curVP.equals(this.prevVP),o=r&&a&&this.history,s=1-ae.smoothstep((performance.now()-this.fadeAt)/1e3,0,e.FADE);if(!o)this.samples=0,this.converged=!1;else if(this.samples>=this.maxSamples&&s<=0)return this.converged=!0,!1;let c=this.renderer;this.gpuBegin(`mirror`),c.info.reset(),this.frameNo++;let l=o?this.samples+9:this.frameNo%8+1,u=_r(l,2)-.5,d=_r(l,3)-.5;this.jitterLights(o,l),this.portal&&this.portalTam||i?.();let f=n.projectionMatrix.elements,p=f[8],m=f[9];f[8]+=2*u/this.w,f[9]+=2*d/this.h,n.projectionMatrixInverse.copy(n.projectionMatrix).invert(),this.gpuMark(`scene`);let h=this.moving??!a,g=Z&&h&&this.dz?this.lad[this.dz.i]:void 0,_=g?g.rt:h&&(!(this.low||this.lowT)||this.kucukHareket)?this.fastRT:this.sceneRT,v=_.depthTexture;this.LU.tColor.value=_.texture,this.LU.tDepth.value=this.PU.tDepth.value=this.DU.tDepth.value=this.TU.tDepth.value=v;let y=g&&g.rt!==this.sceneRT?g.ao:_===this.fastRT?this.gtaoM:this.gtao;if(this.frameK=g&&this.dcozSerbest?g.k:0,g&&this.frameK&&!this.tq){let e=performance.now(),t=e-this.sonMov;this.sonMovK===g.k&&t>4&&t<200&&this.dcozOrnek(t,t,g.k,!0),this.sonMov=e,this.sonMovK=g.k}if(y&&(y.gtaoMaterial.uniforms.tDepth.value=y.pdMaterial.uniforms.tDepth.value=v),c.setRenderTarget(_),c.clear(),c.clippingPlanes=this.clip,this.portal&&this.portalTam)c.shadowMap.needsUpdate=!1;else{this.pre?this.preDepth(t,n):this.portal&&this.maskDepth(n),this.pre&&this.clip.length&&this.lowTier&&t.traverseVisible(e=>{e.isMesh&&e.layers.mask&sr&&this.preMat.add(e.material)});for(let e of this.preMat)e.depthWrite=!1;c.render(t,n);for(let e of this.preMat)e.depthWrite=!0;this.preMat.clear()}c.autoClearDepth=!0,c.clippingPlanes=[],this.portal&&(this.gpuMark(`portal`),this.drawPortal(n,_)),this.gpuMark(`probe`),this.runProbe(n),this.gpuMark(`gtao`);let b=this.grade,x=!!y&&b.ao>0&&!this.lowT,S=this.aoTut>0&&this.aoFresh&&_===this.sceneRT&&++this.aoN<this.aoTut&&n.position.distanceToSquared(this.aoPos)<.25&&n.getWorldDirection(this.aoTmp).dot(this.aoDir)>.9999;x&&!(a&&this.aoFresh)&&!S&&(y.camera=n,y.render(c,this.lightRT,_,0,!1),this.aoN=0,this.aoPos.copy(n.position),n.getWorldDirection(this.aoDir)),this.aoFresh=x&&_===this.sceneRT,this.gpuMark(`light`);let C=this.LU;if(C.uAO.value=x?b.ao:0,C.tAO.value=y?.pdRenderTarget.texture??null,C.uProj.value.copy(n.projectionMatrix),C.uInvProj.value.copy(n.projectionMatrixInverse),C.uFrame.value=this.frameNo,this.contact&&!this.low&&!this.lowT?(C.uCS.value=this.contact.strength,C.uCSLen.value=this.contact.length,C.uL.value.copy(this.contact.dir).transformDirection(n.matrixWorldInverse)):C.uCS.value=0,c.setRenderTarget(this.lightRT),this.lightQ.render(c),this.lateDepth?.visible){let e=c.state.buffers;c.setRenderTarget(_),c.autoClear=!1,e.color.setMask(!1),e.color.setLocked(!0),e.depth.setMask(!0),e.depth.setLocked(!0),c.clippingPlanes=this.clip,c.render(this.lateDepth,n),c.clippingPlanes=[],e.color.setLocked(!1),e.depth.setLocked(!1),e.color.setMask(!0),c.autoClear=!0}this.gpuMark(`dof`);let w=this.DU;w.uNear.value=n.near,w.uFar.value=n.far;let T=n.userData.lens??35;w.uFocus.value=n.userData.focus??10,w.uLens.value=T,w.uAperture.value=n.userData.fstop?T*.001/n.userData.fstop:0,w.uRot.value=l*2.39996*.37%6.2832,w.uRJ.value=_r(l,5),c.setRenderTarget(this.dofRT),this.dofQ.render(c),this.gpuMark(`taa`);let E=this.TU;E.uInvVP.value.multiplyMatrices(n.projectionMatrix,n.matrixWorldInverse).invert(),E.uPrevVP.value.copy(this.prevVP),E.uReset.value=+!this.history,E.uMode.value=+!!o,h&&!o&&(this.histN=g?6*Math.min(1,(g.k/.75)**2):6),E.uW.value=1/(this.samples+1+this.histN),E.tHist.value=this.hist[this.hi].texture;let D=this.hist[1-this.hi];if(c.setRenderTarget(D),this.taaQ.render(c),this.hi=1-this.hi,f[8]=p,f[9]=m,n.projectionMatrixInverse.copy(n.projectionMatrix).invert(),this.prevVP.copy(this.curVP),this.lastCam=n,this.history=!0,o&&this.samples++,this.gpuMark(`bloom`),b.bloom>0){this.BU.uK.value=1/(1+(b.knee??0));let e=D.texture,t=this.w,n=this.h;this.mips.forEach((r,i)=>{this.BU.tSrc.value=e,this.BU.uTexel.value.set(1/t,1/n),this.BU.uFirst.value=+(i===0),c.setRenderTarget(r),this.downQ.render(c),e=r.texture,t=r.width,n=r.height});for(let e=this.mips.length-1;e>0;e--){let t=this.mips[e];this.UU.tSrc.value=t.texture,this.UU.uTexel.value.set(1/t.width,1/t.height),c.setRenderTarget(this.mips[e-1]),this.upQ.render(c)}}this.gpuMark(`grade`);let O=this.FU;O.tColor.value=D.texture,O.uBloom.value=b.bloom,O.uExposure.value=2**b.exposure,O.uSharp.value=b.sharpen,O.uPx.value.set(1/this.w,1/this.h),O.uSat.value=b.sat,O.uContrast.value=b.contrast,O.uLift.value=b.lift,O.uVig.value=b.vignette,O.uWB.value.copy(b.wb),O.uFade.value=s,c.setRenderTarget(null),this.finQ.render(c),(Z||rr)&&(this.kareT.push(performance.now()),this.kareT.length>60&&this.kareT.shift(),this.frameNo%15==0&&this.olcYaz?.()),this.gpuEnd(),this.gpuBehind();let k=this.gl.fenceSync(this.gl.SYNC_GPU_COMMANDS_COMPLETE,0);return k&&this.fences.push(k),this.gl.flush(),!0}gpuBehind(){let e=this.gl,t=this.fences;for(;t.length&&e.getSyncParameter(t[0],e.SYNC_STATUS)!==e.UNSIGNALED;)e.deleteSync(t.shift());return t.length}runProbe(e){if(!this.probe.length||this.probeBusy)return;let t=this.PU,n=t.uP.value,r=this.probe.slice(0,8);r.forEach((e,t)=>n[t].set(e.x,e.y,e.dist,1/this.w)),t.uNear.value=e.near,t.uFar.value=e.far;let i=this.renderer;i.setRenderTarget(this.probeRT),this.probeQ.render(i),this.probeBusy=!0,i.readRenderTargetPixelsAsync(this.probeRT,0,0,8,1,this.probeBuf).then(()=>{this.probeVis=r.map((e,t)=>this.probeBuf[t*4]>127)},()=>{}).finally(()=>{this.probeBusy=!1})}jitterLights(e,t){if(!this.soft.length)return;if(!e){if(this.softActive){for(let e of this.soft){let t=this.softBase.get(e.light);t&&e.light.position.copy(t),e.light.updateMatrixWorld()}this.renderer.shadowMap.needsUpdate=!0,this.softActive=!1}return}let n=_r(t,7)*Math.PI*2,r=Math.sqrt(_r(t,11));for(let e of this.soft){let t=e.light,i=this.softBase.get(t);i&&this.softActive||(i=t.position.clone(),this.softBase.set(t,i));let a=t.target?.position??new f,o=i.clone().sub(a).normalize(),s=new f(0,1,0).cross(o);s.lengthSq()<1e-6&&s.set(1,0,0),s.normalize();let c=o.clone().cross(s);t.position.copy(i).addScaledVector(s,Math.cos(n)*r*e.radius).addScaledVector(c,Math.sin(n)*r*e.radius),t.updateMatrixWorld()}this.softActive=!0,this.renderer.shadowMap.needsUpdate=!0}gpuBegin(e){this.tq&&(this.frameQ=[],this.gpuMark(e))}gpuMark(e){if(!this.frameQ)return;let t=this.gl;this.frameQ.length&&t.endQuery(this.tq.TIME_ELAPSED_EXT);let n=t.createQuery();n?(t.beginQuery(this.tq.TIME_ELAPSED_EXT,n),this.frameQ.push([e,n])):this.frameQ=null}gpuEnd(){if(!this.frameQ)return;let e=this.gl;for(e.endQuery(this.tq.TIME_ELAPSED_EXT),this.pendingQ.push(this.frameQ),this.pendingK.push(this.frameK),this.frameQ=null;this.pendingQ.length&&e.getQueryParameter(this.pendingQ[0][this.pendingQ[0].length-1][1],e.QUERY_RESULT_AVAILABLE);){let t=this.pendingQ.shift(),n=this.pendingK.shift(),r=!e.getParameter(this.tq.GPU_DISJOINT_EXT),i=0,a=0;for(let[n,o]of t){if(r){let t=e.getQueryParameter(o,e.QUERY_RESULT)/1e6;i+=t,(n===`scene`||n===`portal`||n===`gtao`)&&(a+=t);let r=this.gpuPass[n]??=[];r.push(t),r.length>600&&r.shift()}e.deleteQuery(o)}r&&(this.gpuMs.push(i),this.gpuMs.length>600&&this.gpuMs.shift(),n&&this.dcozOrnek(i,a,n))}}};export{ht as $,Ve as A,mt as B,Jt as C,xt as D,Yt as E,B as F,R as G,st as H,N as I,Dt as J,pt as K,z as L,Ue as M,We as N,I as O,Be as P,vt as Q,Ot as R,At as S,en as T,ot as U,Ye as V,qe as W,tt as X,rt as Y,Ge as Z,Xt as _,je as _t,dr as a,Ke as at,W as b,Un as c,U as ct,Y as d,De as dt,yt as et,vn as f,Ce as ft,dn as g,Oe as gt,gn as h,Ee as ht,fr as i,bt as it,He as j,P as k,Wn as l,lt,pn as m,Te as mt,sr as n,ct as nt,Kn as o,Je as ot,Ln as p,we as pt,Ze as q,vr as r,Xe as rt,qn as s,nt as st,nr as t,Me as tt,nn as u,gt as ut,qt as v,ke as vt,Wt as w,kt as x,Rt as y,ye as yt,Qe as z};